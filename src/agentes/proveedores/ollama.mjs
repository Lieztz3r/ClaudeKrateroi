/**
 * Adaptador de Ollama Cloud (ollama.com) para el equipo de agentes.
 *
 * Habla `POST /api/chat` directo con `fetch`. No hay SDK y no hace falta: el
 * contrato son tres campos (`messages`, `tools`, `options`) y agregar una
 * dependencia para armar ese JSON seria deuda gratis, igual que con el resto
 * del proyecto.
 *
 * Lo que este archivo NO hace, y es lo importante:
 *
 *   No decide nada. Traduce. La allowlist de herramientas, la validacion de
 *   cada entrada contra su esquema, los topes de pasos y la compuerta humana
 *   viven en `equipo.mjs` y en el orquestador, del lado de la aplicacion. Un
 *   modelo distinto —o un proveedor distinto— no puede ampliar sus permisos
 *   porque sus permisos no se los da el modelo.
 *
 * Diferencias de formato con Anthropic que este adaptador absorbe:
 *
 *   · el esquema de herramienta va envuelto en `{type:'function', function:{}}`
 *   · el prompt de sistema es un mensaje mas, con rol `system`
 *   · las llamadas no traen id, asi que se sintetiza uno estable por turno
 *   · el resultado de una herramienta es un mensaje `{role:'tool', tool_name}`
 *     y no un bloque dentro de un mensaje de usuario
 *   · el uso se reporta como `prompt_eval_count` / `eval_count`
 */

import { CONFIG } from '../../config.mjs';

export const NOMBRE = 'OLLAMA';

/**
 * Traduce un esquema de herramienta al formato de Ollama.
 *
 * `strict` no viaja: Ollama no lo implementa. Eso no relaja nada, porque la
 * comprobacion que de verdad protege al backend es `validar()` en `equipo.mjs`,
 * que corre siempre y con cualquier proveedor. Depender de que el proveedor
 * respete el esquema seria confiar la seguridad a un tercero.
 */
function traducirHerramienta(esquema) {
  return {
    type: 'function',
    function: {
      name: esquema.name,
      description: esquema.description,
      parameters: esquema.input_schema,
    },
  };
}

/**
 * Traduce la transcripcion neutral del agente a mensajes de Ollama.
 *
 * @param {string} sistema
 * @param {Array<object>} transcripcion
 */
function traducirMensajes(sistema, transcripcion) {
  const mensajes = [{ role: 'system', content: sistema }];

  for (const turno of transcripcion) {
    if (turno.rol === 'usuario') {
      mensajes.push({ role: 'user', content: turno.texto });
      continue;
    }

    if (turno.rol === 'asistente') {
      const mensaje = { role: 'assistant', content: turno.texto ?? '' };
      if (turno.llamadas?.length) {
        mensaje.tool_calls = turno.llamadas.map((l) => ({
          type: 'function',
          function: { name: l.nombre, arguments: l.entrada ?? {} },
        }));
      }
      mensajes.push(mensaje);
      continue;
    }

    // Un mensaje `tool` por resultado, en el mismo orden en que se pidieron.
    for (const r of turno.resultados ?? []) {
      mensajes.push({
        role: 'tool',
        tool_name: r.nombre,
        content: typeof r.contenido === 'string' ? r.contenido : JSON.stringify(r.contenido),
      });
    }
  }

  return mensajes;
}

/**
 * Normaliza los argumentos de una llamada.
 *
 * Algunos modelos devuelven el objeto ya parseado y otros un string JSON. Si no
 * se puede interpretar, se devuelve un objeto vacio a proposito: `validar()` lo
 * rechazara por campos obligatorios ausentes y el agente vera el error, que es
 * el comportamiento correcto. Adivinar la intencion aqui seria inventar datos.
 */
function argumentos(bruto) {
  if (bruto && typeof bruto === 'object' && !Array.isArray(bruto)) return bruto;
  if (typeof bruto === 'string') {
    try {
      const p = JSON.parse(bruto);
      return p && typeof p === 'object' && !Array.isArray(p) ? p : {};
    } catch {
      return {};
    }
  }
  return {};
}

/**
 * Un turno contra Ollama Cloud.
 *
 * @param {object} params
 * @param {string} params.sistema
 * @param {Array<object>} params.transcripcion
 * @param {Array<object>} params.herramientas  Esquemas en formato canonico
 * @param {string} params.agente
 */
export async function conversar({ sistema, transcripcion, herramientas, agente }) {
  const cuerpo = {
    model: CONFIG.modeloDe(agente),
    messages: traducirMensajes(sistema, transcripcion),
    tools: herramientas.map(traducirHerramienta),
    stream: false,
    options: {
      temperature: CONFIG.temperatura,
      num_predict: CONFIG.maxTokensSalida,
    },
  };

  // `think` solo lo aceptan los modelos de razonamiento. Se envia unicamente si
  // alguien lo declaro: mandarselo a un modelo que no lo soporta es un 400.
  if (CONFIG.pensar) {
    cuerpo.think = CONFIG.pensar === 'true' ? true : CONFIG.pensar === 'false' ? false : CONFIG.pensar;
  }

  const cabeceras = { 'content-type': 'application/json' };
  if (CONFIG.apiKey) cabeceras.authorization = `Bearer ${CONFIG.apiKey}`;

  let respuesta;
  try {
    respuesta = await fetch(`${CONFIG.urlApi.replace(/\/+$/, '')}/api/chat`, {
      method: 'POST',
      headers: cabeceras,
      body: JSON.stringify(cuerpo),
      signal: AbortSignal.timeout(CONFIG.timeoutEjecucionMs),
    });
  } catch (error) {
    // Se distingue el corte por tiempo del fallo de red porque el orquestador
    // los trata distinto: uno reintenta, el otro detiene la ronda.
    const causa = error?.name === 'TimeoutError' || error?.name === 'AbortError' ? 'TIMEOUT_PROVEEDOR' : 'RED_PROVEEDOR';
    throw new ErrorProveedor(causa, `${causa} al llamar a Ollama para el agente ${agente}: ${error?.message ?? error}`);
  }

  if (!respuesta.ok) {
    // El cuerpo de error de Ollama es `{"error":"..."}`. Se recorta porque un
    // mensaje del proveedor puede traer de vuelta el prompt completo, y eso
    // terminaria en la auditoria y en los logs.
    const detalle = (await respuesta.text().catch(() => '')).slice(0, 300);
    throw new ErrorProveedor(
      respuesta.status === 401 || respuesta.status === 403 ? 'CREDENCIAL_RECHAZADA' : 'ERROR_PROVEEDOR',
      `Ollama respondio ${respuesta.status} para el agente ${agente}: ${detalle}`,
    );
  }

  const datos = await respuesta.json();
  const mensaje = datos.message ?? {};

  const llamadas = (mensaje.tool_calls ?? []).map((llamada, i) => ({
    // Ollama no emite ids de llamada. Se sintetiza uno estable por agente y
    // turno para que la auditoria pueda enlazar peticion y resultado igual que
    // con Anthropic.
    id: `ol_${agente}_${datos.created_at ?? Date.now()}_${i}`,
    nombre: llamada.function?.name ?? '',
    entrada: argumentos(llamada.function?.arguments),
  }));

  return {
    texto: (mensaje.content ?? '').trim(),
    llamadas,
    // Se normaliza a los mismos valores que usa el resto del sistema para que
    // `equipo.mjs` no tenga que saber de que proveedor viene la respuesta.
    razonFin: llamadas.length > 0 ? 'tool_use' : datos.done_reason === 'length' ? 'max_tokens' : 'end_turn',
    modelo: datos.model ?? CONFIG.modeloDe(agente),
    uso: {
      entrada: datos.prompt_eval_count ?? 0,
      salida: datos.eval_count ?? 0,
      // Ollama no reporta cache de prompt. Se declaran ceros explicitos en vez
      // de omitir los campos: un cero es un dato, un campo ausente es una
      // ambiguedad que despues alguien interpreta como le conviene.
      cacheEscritura: 0,
      cacheLectura: 0,
    },
  };
}

/** Error del proveedor con codigo estable, para que la auditoria no lea prosa. */
export class ErrorProveedor extends Error {
  constructor(codigo, mensaje) {
    super(mensaje);
    this.name = 'ErrorProveedor';
    this.codigo = codigo;
  }
}
