/**
 * Cliente de Claude para el equipo de agentes.
 *
 * Dos modos, misma interfaz:
 *
 *   CLAUDE  - SDK oficial de Anthropic, cargado de forma diferida.
 *   MOCK    - respuestas deterministas, sin red y sin dependencias.
 *
 * El modo MOCK no es un adorno. Es la contingencia de la demo (si la red del
 * recinto falla, el flujo completo sigue funcionando) y es lo que permite que
 * la suite de pruebas ejercite el ciclo agentivo entero sin gastar tokens ni
 * depender de que el modelo responda igual dos veces.
 */

import { CONFIG } from '../config.mjs';

let clienteSdk = null;

/** Carga el SDK solo cuando de verdad se va a llamar a la API. */
async function sdk() {
  if (!clienteSdk) {
    const { default: Anthropic } = await import('@anthropic-ai/sdk');
    clienteSdk = new Anthropic({ apiKey: CONFIG.apiKey, baseURL: CONFIG.urlApi });
  }
  return clienteSdk;
}

export class ErrorRechazo extends Error {
  constructor(detalle) {
    super(`Claude rechazo la solicitud (${detalle?.category ?? 'sin categoria'})`);
    this.name = 'ErrorRechazo';
    this.detalle = detalle;
  }
}

/**
 * Un turno de conversacion.
 *
 * @param {object} params
 * @param {string} params.sistema        Prompt de sistema del agente
 * @param {Array<object>} params.mensajes
 * @param {Array<object>} params.herramientas  Esquemas de tools
 * @param {string} params.agente         Id del agente, para trazabilidad y mock
 * @returns {Promise<{contenido: Array<object>, stopReason: string, modelo: string, uso: object}>}
 */
export async function conversar({ sistema, mensajes, herramientas, agente }) {
  if (CONFIG.modoMock) return respuestaMock({ mensajes, herramientas, agente });

  const cliente = await sdk();

  const respuesta = await cliente.beta.messages.create({
    model: CONFIG.modelo,
    max_tokens: CONFIG.maxTokensSalida,
    system: [{ type: 'text', text: sistema, cache_control: { type: 'ephemeral' } }],
    tools: herramientas,
    messages: mensajes,
    thinking: { type: 'adaptive' },
    output_config: { effort: CONFIG.esfuerzo },

    // Los clasificadores de seguridad pueden declinar una solicitud. En un
    // sistema de salud eso no puede traducirse en "la ronda se cayo": el
    // reintento server-side devuelve la respuesta de un modelo de respaldo
    // dentro de la misma llamada.
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default',
  });

  // Se comprueba ANTES de leer contenido: en un rechazo el arreglo viene vacio
  // o parcial, y un acceso directo a content[0] revienta.
  if (respuesta.stop_reason === 'refusal') {
    throw new ErrorRechazo(respuesta.stop_details);
  }

  return {
    contenido: respuesta.content,
    stopReason: respuesta.stop_reason,
    modelo: respuesta.model,
    uso: {
      entrada: respuesta.usage?.input_tokens ?? 0,
      salida: respuesta.usage?.output_tokens ?? 0,
      cacheLectura: respuesta.usage?.cache_read_input_tokens ?? 0,
    },
  };
}

// -- Modo MOCK ----------------------------------------------------------------

/**
 * Guiones deterministas por agente.
 *
 * Cada agente declara la secuencia de herramientas que invocaria. El motor de
 * reglas y la base de datos hacen el trabajo real igual que en modo CLAUDE, asi
 * que el resultado de la ronda es el mismo; lo unico que se sustituye es la
 * eleccion de la siguiente herramienta y la redaccion de los textos.
 */
const GUIONES = {
  capacidad: [
    { herramienta: 'clasificar_cupo', entrada: (c) => ({ cupoId: c.cupoId }) },
    { herramienta: 'publicar_en_bolsa', entrada: (c) => ({ cupoId: c.cupoId }) },
  ],
  emparejamiento: [
    { herramienta: 'obtener_cupo', entrada: (c) => ({ cupoId: c.cupoId }) },
    { herramienta: 'evaluar_bolsa', entrada: (c) => ({ cupoId: c.cupoId }) },
    {
      herramienta: 'solicitar_aprobacion',
      entrada: (c) => ({
        cupoId: c.cupoId,
        pacienteId: c.pacienteId,
        huella: c.huella,
        justificacion:
          'Primer lugar del orden determinista para este cupo; evidencia y pendientes adjuntos para revision humana.',
      }),
    },
  ],
  barreras: [
    {
      herramienta: 'interpretar_respuesta',
      entrada: (c) => ({ ...clasificarTexto(c.textoPaciente ?? ''), pacienteId: c.pacienteId }),
    },
  ],
  preconsulta: [
    {
      herramienta: 'registrar_preconsulta',
      entrada: (c) => ({
        pacienteId: c.pacienteId,
        campos: [
          { campo: 'motivoDerivacion', valor: c.especialidad ?? 'No informado', procedencia: 'DOCUMENTO' },
          { campo: 'cambiosDesdeDerivacion', valor: 'Refiere mayor dificultad para caminar.', procedencia: 'DECLARADO' },
          { campo: 'medicamentos', valor: 'No informado', procedencia: 'FALTANTE' },
          { campo: 'examenesPrevios', valor: 'No informado', procedencia: 'FALTANTE' },
        ],
      }),
    },
  ],
  equidad: [{ herramienta: 'auditar_ronda', entrada: () => ({}) }],
  supervisor: [],
};

/**
 * Sustituto determinista del agente de barreras para el modo MOCK.
 *
 * Reglas de palabra clave, no comprension del lenguaje: existe para que el
 * panel sea interactivo sin red, y para dejar en evidencia exactamente lo que
 * Claude aporta. "Si podria ir, pero mi hija me lleva" es disponibilidad
 * CONDICIONADA para ambos; "puedo despues de las once porque antes tengo
 * dialisis" tambien. La diferencia aparece con cualquier frase fuera del
 * repertorio, donde este clasificador cae a OTRA y el modelo no.
 */
function clasificarTexto(texto) {
  const t = texto.toLowerCase();
  const tiene = (...ks) => ks.some((k) => t.includes(k));

  if (tiene('ya me operaron', 'ya me atendieron', 'ya fui atendid')) {
    return {
      disponibilidad: 'RECHAZA', barrera: 'NINGUNA',
      detalleBarrera: 'Refiere que la prestacion ya fue resuelta en otro prestador.',
      dependeDeTercero: false, siguienteAccion: 'SIGUIENTE_CANDIDATO', textoOriginal: texto,
    };
  }
  if (tiene('no puedo', 'no tengo como', 'estoy en cama', 'no voy', 'no me interesa')) {
    return {
      disponibilidad: 'INCOMPATIBLE', barrera: tiene('llegar', 'como') ? 'TRANSPORTE' : 'SALUD',
      detalleBarrera: 'Declara imposibilidad de asistir a este cupo.',
      dependeDeTercero: false, siguienteAccion: 'SIGUIENTE_CANDIDATO', textoOriginal: texto,
    };
  }
  if (tiene('mi hija', 'mi hijo', 'mi señora', 'mi marido', 'me lleva', 'me acompaña', 'cuidador')) {
    return {
      disponibilidad: 'CONDICIONADA', barrera: 'ACOMPANANTE',
      detalleBarrera: 'El traslado depende de un tercero cuya disponibilidad no esta confirmada.',
      dependeDeTercero: true, siguienteAccion: 'CONSULTAR_ACOMPANANTE', textoOriginal: texto,
    };
  }
  if (tiene('despues de las', 'antes de las', 'en la tarde', 'en la mañana', 'dialisis', 'trabajo hasta')) {
    return {
      disponibilidad: 'CONDICIONADA', barrera: 'HORARIO',
      detalleBarrera: 'Declara una restriccion horaria compatible solo con parte del dia.',
      dependeDeTercero: false, siguienteAccion: 'REAGENDAR_EN_FRANJA', textoOriginal: texto,
    };
  }
  if (tiene('si', 'sí', 'puedo', 'acepto', 'de acuerdo', 'ya')) {
    return {
      disponibilidad: 'PLENA', barrera: 'NINGUNA', detalleBarrera: '',
      dependeDeTercero: false, siguienteAccion: 'OFERTAR', textoOriginal: texto,
    };
  }
  return {
    disponibilidad: 'CONDICIONADA', barrera: 'OTRA',
    detalleBarrera: 'Respuesta fuera del repertorio del clasificador determinista.',
    dependeDeTercero: false, siguienteAccion: 'CONSULTAR_ACOMPANANTE', textoOriginal: texto,
  };
}

const contadores = new Map();

/**
 * Contexto que el guion determinista necesita para producir entradas validas.
 * El orquestador lo actualiza antes de invocar a cada agente.
 */
let contextoMock = {};
export function fijarContextoMock(parcial) {
  contextoMock = { ...contextoMock, ...parcial };
}

function respuestaMock({ herramientas, agente }) {
  const paso = contadores.get(agente) ?? 0;
  contadores.set(agente, paso + 1);

  const guion = GUIONES[agente] ?? [];
  const permitidas = new Set(herramientas.map((h) => h.name));
  const siguiente = guion.slice(paso).find((g) => permitidas.has(g.herramienta));

  if (!siguiente) {
    return {
      contenido: [{ type: 'text', text: `[MOCK ${agente}] Sin mas acciones pendientes.` }],
      stopReason: 'end_turn',
      modelo: 'mock-determinista',
      uso: { entrada: 0, salida: 0, cacheLectura: 0 },
    };
  }

  return {
    contenido: [
      { type: 'text', text: `[MOCK ${agente}] Ejecutando ${siguiente.herramienta}.` },
      {
        type: 'tool_use',
        id: `mock_${agente}_${paso}`,
        name: siguiente.herramienta,
        input: siguiente.entrada(contextoMock),
      },
    ],
    stopReason: 'tool_use',
    modelo: 'mock-determinista',
    uso: { entrada: 0, salida: 0, cacheLectura: 0 },
  };
}

/** Reinicia el estado del mock. Solo lo usan las pruebas y cada ronda nueva. */
export function reiniciarMock() {
  contadores.clear();
  contextoMock = {};
}

/**
 * Reinicia el guion de un agente al empezar una invocacion.
 *
 * Sin esto, el segundo cupo de la ronda encontraria el guion del agente ya
 * consumido y el agente no haria nada, en silencio. Cada invocacion es una
 * conversacion nueva y debe empezar en el paso cero, igual que en modo CLAUDE.
 */
export function reiniciarAgenteMock(agenteId) {
  contadores.delete(agenteId);
}
