/**
 * Adaptador de la API de Anthropic para el equipo de agentes.
 *
 * Se conserva por dos razones concretas, no por nostalgia:
 *
 *  1. Es la referencia contra la que se comprueba que el sistema no depende de
 *     un proveedor. Si una prueba pasa con OLLAMA y con ANTHROPIC sin tocar
 *     `equipo.mjs`, la separacion entre "quien razona" y "quien decide" es real.
 *  2. `PROVEEDOR=anthropic` deja el prototipo operable con Claude sin revertir
 *     nada, que es lo que exige la postulacion al Claude Impact Lab.
 *
 * El SDK se carga de forma diferida: si nadie selecciona este proveedor, el
 * paquete no se importa y no pesa en el arranque.
 */

import { CONFIG } from '../../config.mjs';
import { ErrorProveedor } from './ollama.mjs';

export const NOMBRE = 'ANTHROPIC';

/**
 * Capacidades por modelo.
 *
 * No todos los modelos de Anthropic aceptan la misma peticion, y las
 * diferencias no degradan: devuelven 400. Mandarle `output_config.effort` o
 * `thinking: {type:'adaptive'}` a Haiku 4.5 rompe la llamada entera.
 *
 * Lo que hay aqui son las tres diferencias que este cliente necesita conocer.
 * Un modelo que no este en la lista recibe la forma CONSERVADORA: la que
 * funciona en cualquier modelo. Es preferible una llamada que funciona sin
 * pensamiento a una que no funciona — pero se avisa por consola, para que un
 * modelo nuevo no se quede sin razonar en silencio.
 */
const MODELOS = Object.freeze({
  // Familia 4.6 en adelante: pensamiento adaptativo y `effort`.
  'claude-fable-5': { adaptativo: true, esfuerzo: true, fallbacks: true, minimoCache: 512 },
  'claude-mythos-5': { adaptativo: true, esfuerzo: true, fallbacks: true, minimoCache: 512 },
  'claude-opus-5': { adaptativo: true, esfuerzo: true, fallbacks: true, minimoCache: 512 },
  'claude-opus-4-8': { adaptativo: true, esfuerzo: true, fallbacks: false, minimoCache: 1024 },
  'claude-opus-4-7': { adaptativo: true, esfuerzo: true, fallbacks: false, minimoCache: 2048 },
  'claude-opus-4-6': { adaptativo: true, esfuerzo: true, fallbacks: false, minimoCache: 4096 },
  'claude-sonnet-5': { adaptativo: true, esfuerzo: true, fallbacks: false, minimoCache: 1024 },
  'claude-sonnet-4-6': { adaptativo: true, esfuerzo: true, fallbacks: false, minimoCache: 1024 },

  // Generacion anterior: `effort` da 400 y el pensamiento adaptativo no existe.
  // Para estas tareas —coordinacion administrativa y eleccion de herramienta,
  // no razonamiento profundo— se omite el pensamiento en vez de configurar un
  // `budget_tokens`, que ademas competiria con `max_tokens` por el mismo techo.
  'claude-haiku-4-5': { adaptativo: false, esfuerzo: false, fallbacks: false, minimoCache: 4096 },
  'claude-sonnet-4-5': { adaptativo: false, esfuerzo: false, fallbacks: false, minimoCache: 1024 },
});

const CONSERVADOR = Object.freeze({ adaptativo: false, esfuerzo: false, fallbacks: false, minimoCache: 4096 });

let avisado = false;

/** Capacidades declaradas del modelo activo. */
export function capacidadesDe(modelo) {
  const conocido = MODELOS[modelo];
  if (conocido) return conocido;

  if (!avisado) {
    avisado = true;
    console.warn(
      `[agentes] Modelo "${modelo}" no esta en la tabla de capacidades: se usa la forma conservadora ` +
        '(sin pensamiento adaptativo ni effort). Agregalo en src/agentes/proveedores/anthropic.mjs.',
    );
  }
  return CONSERVADOR;
}

let clienteSdk = null;

async function sdk() {
  if (!clienteSdk) {
    const { default: Anthropic } = await import('@anthropic-ai/sdk');
    clienteSdk = new Anthropic({ apiKey: CONFIG.apiKey, baseURL: CONFIG.urlApi });
  }
  return clienteSdk;
}

/**
 * Traduce la transcripcion neutral a mensajes de Anthropic.
 *
 * Los turnos del asistente se reenvian con sus bloques originales (`crudo`)
 * cuando existen: eso preserva los bloques de pensamiento y sus firmas, que la
 * API exige devolver intactos en el turno siguiente.
 */
function traducirMensajes(transcripcion) {
  const mensajes = [];

  for (const turno of transcripcion) {
    if (turno.rol === 'usuario') {
      mensajes.push({ role: 'user', content: turno.texto });
      continue;
    }

    if (turno.rol === 'asistente') {
      mensajes.push({
        role: 'assistant',
        content:
          turno.crudo ??
          [
            ...(turno.texto ? [{ type: 'text', text: turno.texto }] : []),
            ...(turno.llamadas ?? []).map((l) => ({ type: 'tool_use', id: l.id, name: l.nombre, input: l.entrada })),
          ],
      });
      continue;
    }

    mensajes.push({
      role: 'user',
      content: (turno.resultados ?? []).map((r) => ({
        type: 'tool_result',
        tool_use_id: r.id,
        ...(r.error ? { is_error: true } : {}),
        content: typeof r.contenido === 'string' ? r.contenido : JSON.stringify(r.contenido),
      })),
    });
  }

  return mensajes;
}

/**
 * Un turno contra la API de Anthropic.
 *
 * @param {object} params
 * @param {string} params.sistema
 * @param {Array<object>} params.transcripcion
 * @param {Array<object>} params.herramientas
 * @param {string} params.agente
 */
/**
 * Traduce un error del SDK a un codigo estable.
 *
 * Sin esto, "la cuenta no tiene creditos" llega al panel como
 * `ERROR_INTERNO` y quien opera no tiene forma de saber que el problema es de
 * facturacion y no del sistema. Un error de proveedor que no se distingue de un
 * fallo propio es media hora de diagnostico en el peor momento posible.
 */
function traducirError(error, agente) {
  const estado = error?.status;
  const mensaje = error?.error?.error?.message ?? error?.message ?? String(error);

  const codigo =
    estado === 401 || estado === 403
      ? 'CREDENCIAL_RECHAZADA'
      : /credit balance|billing|quota/i.test(mensaje)
        ? 'SIN_CREDITOS'
        : estado === 429
          ? 'LIMITE_DE_TASA'
          : estado >= 500
            ? 'PROVEEDOR_CAIDO'
            : error?.name === 'APIConnectionTimeoutError'
              ? 'TIMEOUT_PROVEEDOR'
              : 'ERROR_PROVEEDOR';

  // Se recorta: un mensaje del proveedor puede traer de vuelta parte del
  // prompt, y eso terminaria en la auditoria y en los logs.
  return new ErrorProveedor(codigo, `${codigo} al llamar a Claude para el agente ${agente}: ${mensaje.slice(0, 300)}`);
}

export async function conversar({ sistema, transcripcion, herramientas, agente }) {
  const cliente = await sdk();

  // El modelo puede variar por agente: uno barato para las tareas simples y
  // otro mas capaz donde la explicacion la va a leer una persona antes de
  // autorizar. La forma de la peticion se adapta al modelo que toque.
  const modelo = CONFIG.modeloDe(agente);
  const puede = capacidadesDe(modelo);

  const peticion = {
    model: modelo,
    max_tokens: CONFIG.maxTokensSalida,
    // El prompt de sistema es identico en todos los turnos de un agente: se
    // marca para cache y deja de facturarse a precio completo en cada paso.
    //
    // El marcador es inofensivo aunque el prefijo no alcance el minimo del
    // modelo: no da error, simplemente no cachea. Lo que si hace falta es que
    // ese cero se pueda explicar, y de eso se encarga `npm run evidencia`.
    system: [{ type: 'text', text: sistema, cache_control: { type: 'ephemeral' } }],
    tools: herramientas,
    messages: traducirMensajes(transcripcion),
  };

  // Cada uno de estos tres campos devuelve 400 en los modelos que no lo
  // soportan. Se agregan solo donde corresponde en vez de mandarlos siempre.
  if (puede.adaptativo) peticion.thinking = { type: 'adaptive' };
  if (puede.esfuerzo) peticion.output_config = { effort: CONFIG.esfuerzo };

  // Los clasificadores de seguridad pueden declinar una solicitud. En un
  // sistema de salud eso no puede traducirse en "la ronda se cayo": el
  // reintento server-side devuelve la respuesta de un modelo de respaldo
  // dentro de la misma llamada. Solo aplica a los modelos que lo publican.
  if (puede.fallbacks) {
    peticion.betas = ['server-side-fallback-2026-07-01'];
    peticion.fallbacks = 'default';
  }

  let respuesta;
  try {
    respuesta = await cliente.beta.messages.create(peticion);
  } catch (error) {
    throw traducirError(error, agente);
  }

  // Se comprueba ANTES de leer contenido: en un rechazo el arreglo viene vacio
  // o parcial, y un acceso directo a content[0] revienta.
  if (respuesta.stop_reason === 'refusal') {
    throw new ErrorProveedor('RECHAZO_PROVEEDOR', `Claude declino la solicitud del agente ${agente}.`);
  }

  return {
    texto: respuesta.content
      .filter((b) => b.type === 'text')
      .map((b) => b.text)
      .join('\n')
      .trim(),
    llamadas: respuesta.content
      .filter((b) => b.type === 'tool_use')
      .map((b) => ({ id: b.id, nombre: b.name, entrada: b.input ?? {} })),
    razonFin: respuesta.stop_reason,
    modelo: respuesta.model,
    crudo: respuesta.content,
    uso: {
      entrada: respuesta.usage?.input_tokens ?? 0,
      salida: respuesta.usage?.output_tokens ?? 0,
      // Se separan escritura y lectura de cache porque miden cosas distintas:
      // la primera es lo que costo sembrar el prefijo, la segunda lo que se
      // ahorro despues. Una sin la otra no permite afirmar nada sobre el ahorro.
      cacheEscritura: respuesta.usage?.cache_creation_input_tokens ?? 0,
      cacheLectura: respuesta.usage?.cache_read_input_tokens ?? 0,
    },
  };
}
