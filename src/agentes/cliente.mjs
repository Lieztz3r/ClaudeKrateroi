/**
 * Cliente de modelo del equipo de agentes.
 *
 * Este archivo es un enrutador, no un cliente. Elige el adaptador segun
 * `PROVEEDOR` y devuelve siempre la MISMA forma, para que `equipo.mjs` no sepa
 * —ni pueda saber— con quien esta hablando:
 *
 *   OLLAMA     - ollama.com, `POST /api/chat`, tool calling nativo
 *   ANTHROPIC  - SDK oficial, cargado de forma diferida
 *   MOCK       - guiones deterministas, sin red y sin dependencias
 *
 * El modo MOCK no es un adorno. Es la contingencia de la demo (si la red del
 * recinto falla, el flujo completo sigue funcionando) y es lo que permite que
 * la suite de pruebas ejercite el ciclo agentivo entero sin gastar tokens ni
 * depender de que un modelo responda igual dos veces.
 *
 * ── La transcripcion neutral ─────────────────────────────────────────────────
 *
 * Cada proveedor representa una conversacion con herramientas de forma
 * distinta. En vez de convertir de un formato a otro —lo que obliga a elegir un
 * proveedor como "el verdadero"— el ciclo del agente mantiene una
 * transcripcion propia y cada adaptador la traduce a su dialecto:
 *
 *   { rol: 'usuario',    texto }
 *   { rol: 'asistente',  texto, llamadas: [{id, nombre, entrada}], crudo? }
 *   { rol: 'resultados', resultados: [{id, nombre, contenido, error}] }
 *
 * `crudo` lo usa Anthropic para devolver intactos los bloques de pensamiento
 * con su firma. Ollama lo ignora.
 */

import { CONFIG } from '../config.mjs';
import * as ollama from './proveedores/ollama.mjs';
import * as anthropic from './proveedores/anthropic.mjs';

export { ErrorProveedor } from './proveedores/ollama.mjs';

const ADAPTADORES = Object.freeze({ ollama, anthropic });

/**
 * Contador de facturacion del proceso.
 *
 * Existe para una cosa concreta: poder cotejar lo que hizo esta ejecucion
 * contra lo que muestra la consola del proveedor. Si el numero de solicitudes o
 * los tokens no cuadran, o hay llamadas que no pasan por aqui, o la captura no
 * corresponde a esta corrida. Un informe de uso que no se puede verificar
 * contra su fuente no es evidencia.
 *
 * Cuenta solo llamadas REALES: el modo MOCK no toca la red y no suma.
 */
const contador = {
  llamadas: 0,
  porAgente: {},
  porModelo: {},
  entrada: 0,
  salida: 0,
  cacheEscritura: 0,
  cacheLectura: 0,
  desde: null,
};

function contabilizar(agente, respuesta) {
  contador.desde ??= new Date().toISOString();
  contador.llamadas += 1;
  contador.porAgente[agente] = (contador.porAgente[agente] ?? 0) + 1;
  contador.porModelo[respuesta.modelo] = (contador.porModelo[respuesta.modelo] ?? 0) + 1;
  contador.entrada += respuesta.uso.entrada ?? 0;
  contador.salida += respuesta.uso.salida ?? 0;
  contador.cacheEscritura += respuesta.uso.cacheEscritura ?? 0;
  contador.cacheLectura += respuesta.uso.cacheLectura ?? 0;
}

/** Fotografia del uso acumulado. La consume `npm run evidencia`. */
export const usoAcumulado = () => ({ ...contador, porAgente: { ...contador.porAgente }, porModelo: { ...contador.porModelo } });

/**
 * Un turno de conversacion, con el proveedor que corresponda.
 *
 * @param {object} params
 * @param {string} params.sistema        Prompt de sistema del agente
 * @param {Array<object>} params.transcripcion
 * @param {Array<object>} params.herramientas  Esquemas de tools, formato canonico
 * @param {string} params.agente         Id del agente, para trazabilidad y mock
 * @returns {Promise<{texto: string, llamadas: Array<object>, razonFin: string,
 *   modelo: string, uso: object, crudo?: unknown}>}
 */
export async function conversar({ sistema, transcripcion, herramientas, agente }) {
  if (CONFIG.modoMock) return respuestaMock({ herramientas, agente });

  const adaptador = ADAPTADORES[CONFIG.proveedor];
  if (!adaptador) throw new Error(`Proveedor sin adaptador: ${CONFIG.proveedor}`);

  const respuesta = await adaptador.conversar({ sistema, transcripcion, herramientas, agente });
  contabilizar(agente, respuesta);
  return respuesta;
}

// -- Modo MOCK ----------------------------------------------------------------

/**
 * Guiones deterministas por agente.
 *
 * Cada agente declara la secuencia de herramientas que invocaria. El motor de
 * reglas y la base de datos hacen el trabajo real igual que con un modelo, asi
 * que el resultado de la ronda es el mismo; lo unico que se sustituye es la
 * eleccion de la siguiente herramienta y la redaccion de los textos.
 */
const GUIONES = {
  capacidad: [
    { herramienta: 'clasificar_cupo', entrada: (c) => ({ cupoId: c.cupoId }) },
    { herramienta: 'publicar_en_bolsa', entrada: (c) => ({ cupoId: c.cupoId }) },
  ],
  // La secuencia del emparejamiento es la misma con guion o con modelo, y ese
  // es el punto: la traza que ve el jurado no cambia de forma segun si hay red.
  emparejamiento: [
    { herramienta: 'obtener_cupo', entrada: (c) => ({ cupoId: c.cupoId }) },
    { herramienta: 'buscar_candidatos', entrada: (c) => ({ cupoId: c.cupoId }) },
    { herramienta: 'verificar_elegibilidad', entrada: (c) => ({ cupoId: c.cupoId }) },
    // Este paso ya conoce al primero del orden: `verificar_elegibilidad` dejo
    // el pacienteId en el contexto del guion.
    { herramienta: 'consultar_requisitos', entrada: (c) => ({ cupoId: c.cupoId, pacienteId: c.pacienteId }) },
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
 * aporta el modelo. "Si podria ir, pero mi hija me lleva" es disponibilidad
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
      texto: `[MOCK ${agente}] Sin mas acciones pendientes.`,
      llamadas: [],
      razonFin: 'end_turn',
      modelo: 'mock-determinista',
      uso: { entrada: 0, salida: 0, cacheLectura: 0 },
    };
  }

  return {
    texto: `[MOCK ${agente}] Ejecutando ${siguiente.herramienta}.`,
    llamadas: [
      { id: `mock_${agente}_${paso}`, nombre: siguiente.herramienta, entrada: siguiente.entrada(contextoMock) },
    ],
    razonFin: 'tool_use',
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
 * conversacion nueva y debe empezar en el paso cero, igual que con un modelo.
 */
export function reiniciarAgenteMock(agenteId) {
  contadores.delete(agenteId);
}
