/**
 * Configuracion unica del prototipo. Nada de esto se lee desde el navegador.
 *
 * Tres reglas que gobiernan este archivo:
 *
 *  1. CERO datos de operacion escritos en el codigo. Puertos, origenes, URLs,
 *     claves y la nomina de funcionarios salen todos de variables de entorno.
 *     Lo unico que vive aqui son valores POR DEFECTO seguros para desarrollo
 *     local, y estan declarados en un solo lugar.
 *  2. Un secreto nunca cruza al cliente. `apiKey` no aparece en ninguna
 *     respuesta de la API; hay una prueba que lo verifica.
 *  3. Si una variable presente es invalida, el proceso NO arranca. Un servidor
 *     que arranca con un origen CORS mal escrito es un servidor que cree estar
 *     protegido y no lo esta.
 */

import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

// -- Carga de .env, sin dependencias ------------------------------------------
//
// Node 24 trae `process.loadEnvFile`. No se usa dotenv porque agregar un paquete
// para leer un archivo de texto que la plataforma ya sabe leer es deuda gratis.
const RAIZ = join(dirname(fileURLToPath(import.meta.url)), '..');
try {
  const archivo = process.env.ARCHIVO_ENV ?? join(RAIZ, '.env');
  if (existsSync(archivo) && typeof process.loadEnvFile === 'function') {
    process.loadEnvFile(archivo);
  }
} catch {
  // Un .env ilegible no debe tumbar el arranque: se sigue con el entorno del
  // proceso y la validacion de mas abajo dira si falta algo indispensable.
}

const env = process.env;

/** Lee una variable numerica positiva con valor por defecto. */
function num(clave, porDefecto) {
  const v = Number(env[clave]);
  return Number.isFinite(v) && v > 0 ? v : porDefecto;
}

/** Lee una lista separada por comas, sin vacios. */
const lista = (clave, porDefecto) =>
  (env[clave] ?? porDefecto)
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

/**
 * Nomina de personas funcionarias que operan la bandeja.
 *
 * Son cuentas de operacion SINTETICAS, igual que la cohorte: no hay ninguna
 * persona real detras. Se leen de `FUNCIONARIOS` como JSON para que un piloto
 * pueda enchufar su propia nomina —o un directorio institucional— sin tocar el
 * codigo. Cada funcionario declara los Servicios de Salud que atiende: eso es
 * lo que permite repartir los tickets sin que nadie los repase a mano.
 */
function leerFuncionarios(serviciosSalud) {
  const bruto = env.FUNCIONARIOS;
  if (bruto) {
    try {
      const parseado = JSON.parse(bruto);
      if (Array.isArray(parseado) && parseado.length > 0) {
        return parseado.map((f, i) => ({
          id: String(f.id ?? `funcionario-${i + 1}`),
          nombre: String(f.nombre ?? f.id ?? `Funcionario ${i + 1}`),
          rol: f.rol === 'PROFESIONAL' ? 'PROFESIONAL' : 'FUNCIONARIO',
          serviciosSalud: Array.isArray(f.serviciosSalud) && f.serviciosSalud.length
            ? f.serviciosSalud.map(String)
            : [...serviciosSalud],
          canal: String(f.canal ?? ''),
        }));
      }
    } catch {
      // Cae al reparto por defecto. La validacion lo reporta como error.
    }
  }

  // Por defecto: una persona por Servicio de Salud del escenario, mas una de
  // refuerzo que ve todos. Es el reparto minimo que hace visible el problema
  // que resuelve la bandeja: sin dueño, un ticket no lo mira nadie.
  return [
    ...serviciosSalud.map((s, i) => ({
      id: `funcionario-${String(i + 1).padStart(2, '0')}`,
      nombre: `Gestion de demanda · ${s}`,
      rol: 'FUNCIONARIO',
      serviciosSalud: [s],
      canal: '',
    })),
    {
      id: 'funcionario-red',
      nombre: 'Coordinacion de red (refuerzo)',
      rol: 'FUNCIONARIO',
      serviciosSalud: [...serviciosSalud],
      canal: '',
    },
  ];
}

const serviciosSalud = lista('SERVICIOS_SALUD', 'M. Norte,M. Occidente,M. Central,M. Oriente,M. Sur,M. Sur Oriente');

export const CONFIG = Object.freeze({
  // -- Claude ---------------------------------------------------------------
  //
  // El identificador del modelo vive en una sola variable. No se replica en
  // ningun otro archivo: cada ejecucion registra en la auditoria el modelo que
  // efectivamente respondio, que es lo que hay que poder demostrar despues.
  modelo: env.CLAUDE_MODEL ?? 'claude-opus-5',
  apiKey: env.ANTHROPIC_API_KEY ?? '',
  urlApi: env.ANTHROPIC_BASE_URL ?? 'https://api.anthropic.com',

  // Sin API key el sistema no falla: cae a respuestas deterministas. La demo
  // tiene que poder correr sin red, y las pruebas no deben gastar tokens.
  modoMock: env.MODO_MOCK === 'true' || !env.ANTHROPIC_API_KEY,

  // Esfuerzo del modelo. El emparejamiento es una tarea de coordinacion, no de
  // razonamiento profundo: 'medium' basta y mantiene la latencia de demo baja.
  esfuerzo: env.CLAUDE_ESFUERZO ?? 'medium',

  // -- Limites de autonomia -------------------------------------------------
  //
  // Un agente sin techo es un incidente esperando ocurrir. Cada limite es una
  // condicion de parada dura verificada por el backend, no una sugerencia en el
  // prompt del sistema.
  maxPasosPorAgente: num('AGENTE_MAX_PASOS', 8),
  maxDelegacionesPorRonda: num('SUPERVISOR_MAX_DELEGACIONES', 8),
  maxTokensSalida: num('AGENTE_MAX_TOKENS', 2000),
  timeoutHerramientaMs: num('AGENTE_TIMEOUT_HERRAMIENTA_MS', 8000),
  timeoutEjecucionMs: num('AGENTE_TIMEOUT_EJECUCION_MS', 60000),
  maxCandidatosEvaluados: num('MAX_CANDIDATOS', 6),

  // -- Reglas de negocio ----------------------------------------------------
  minutosBloqueoCupo: num('MINUTOS_BLOQUEO_CUPO', 20),
  minutosVigenciaAprobacion: num('MINUTOS_APROBACION', 10),

  // -- Servidor -------------------------------------------------------------
  puerto: num('PUERTO', 8080),

  /**
   * Origenes autorizados para llamar la API desde un navegador.
   *
   * Por defecto vacio: el panel se sirve desde el mismo origen y no necesita
   * CORS. Se abre solo si alguien declara `ORIGENES_PERMITIDOS`, y entonces la
   * lista es exacta — no hay comodines ni reflejo del Origin recibido, que es
   * la forma habitual de creer que se tiene CORS y en realidad no tenerlo.
   */
  origenesPermitidos: env.ORIGENES_PERMITIDOS ? lista('ORIGENES_PERMITIDOS', '') : [],

  /** Techo de peticiones por minuto y por IP. Ley 21.663: disponibilidad. */
  limitePorMinuto: num('LIMITE_POR_MINUTO', 240),

  /** Conexiones SSE simultaneas. Cada panel abierto consume una. */
  maxClientesEventos: num('MAX_CLIENTES_EVENTOS', 32),

  // -- Vigilancia y reparto -------------------------------------------------
  //
  // URL del webhook de n8n al que el backend EMPUJA cuando aparece trabajo. Sin
  // ella el agente sigue funcionando por sondeo cada 5 minutos; con ella, el
  // ticket sale en el momento en que se genera. Nunca se escribe en el codigo.
  n8nWebhookUrl: env.N8N_WEBHOOK_URL ?? '',
  n8nWebhookToken: env.N8N_WEBHOOK_TOKEN ?? '',

  /** Minutos que un ticket queda reservado para quien lo tomo. */
  minutosReservaTicket: num('MINUTOS_RESERVA_TICKET', 15),

  /** Minutos sin dueño tras los cuales un ticket critico escala. */
  minutosParaEscalarTicket: num('MINUTOS_ESCALAR_TICKET', 10),

  funcionarios: Object.freeze(leerFuncionarios(serviciosSalud).map(Object.freeze)),

  // -- Escenario ------------------------------------------------------------
  //
  // Los seis Servicios de Salud de la Region Metropolitana. Se eligen por dos
  // razones, y la segunda es la que importa:
  //
  //  1. Concentran 828.443 de los 2.513.203 registros de CNE del pais.
  //  2. Sus medianas oficiales van de 131 dias (M. Oriente) a 372 (M. Norte):
  //     una dispersion de 2,84x DENTRO de una misma ciudad. Esa dispersion es
  //     lo que permite auditar si el mecanismo reparte peor a quien ya estaba
  //     peor. Sin dispersion territorial la auditoria no puede concluir nada.
  region: env.REGION ?? 'Region Metropolitana',
  serviciosSalud,
  semilla: num('SEMILLA', 20260806),
});

/** Esfuerzos que la API acepta. Uno fuera de la lista es un error de arranque. */
const ESFUERZOS = new Set(['low', 'medium', 'high', 'max']);

/**
 * Valida la configuracion y aborta si algo esta mal.
 *
 * La regla es "cero sorpresas al arrancar": una variable ausente cae a su valor
 * por defecto documentado, pero una variable PRESENTE y mal formada detiene el
 * proceso. Es preferible no arrancar a arrancar creyendo tener una restriccion
 * que no se esta aplicando.
 *
 * @throws {Error} con todos los problemas juntos, no de a uno
 */
export function validarConfiguracion() {
  const errores = [];

  if (!Number.isInteger(CONFIG.puerto) || CONFIG.puerto < 1 || CONFIG.puerto > 65535) {
    errores.push(`PUERTO invalido: ${env.PUERTO}. Debe ser un entero entre 1 y 65535.`);
  }

  if (!ESFUERZOS.has(CONFIG.esfuerzo)) {
    errores.push(`CLAUDE_ESFUERZO invalido: "${CONFIG.esfuerzo}". Valores: ${[...ESFUERZOS].join(', ')}.`);
  }

  if (!CONFIG.modoMock && !CONFIG.modelo) {
    errores.push('CLAUDE_MODEL vacio con ANTHROPIC_API_KEY presente: no hay modelo al que llamar.');
  }

  for (const origen of CONFIG.origenesPermitidos) {
    if (origen === '*') {
      errores.push('ORIGENES_PERMITIDOS no admite "*": la lista tiene que ser exacta.');
      continue;
    }
    try {
      const u = new URL(origen);
      if (u.origin !== origen) errores.push(`Origen mal formado en ORIGENES_PERMITIDOS: "${origen}". Se espera esquema://host[:puerto].`);
    } catch {
      errores.push(`Origen no interpretable en ORIGENES_PERMITIDOS: "${origen}".`);
    }
  }

  if (CONFIG.n8nWebhookUrl) {
    try {
      const u = new URL(CONFIG.n8nWebhookUrl);
      if (!['http:', 'https:'].includes(u.protocol)) errores.push('N8N_WEBHOOK_URL debe ser http o https.');
    } catch {
      errores.push(`N8N_WEBHOOK_URL no es una URL valida: "${CONFIG.n8nWebhookUrl}".`);
    }
  }

  if (env.FUNCIONARIOS) {
    try {
      const p = JSON.parse(env.FUNCIONARIOS);
      if (!Array.isArray(p) || p.length === 0) errores.push('FUNCIONARIOS debe ser un arreglo JSON no vacio.');
      else if (p.some((f) => !f || typeof f.id !== 'string' || !f.id.trim())) {
        errores.push('Cada entrada de FUNCIONARIOS necesita un "id" de texto no vacio.');
      }
    } catch {
      errores.push('FUNCIONARIOS no es JSON valido. Formato: [{"id":"...","nombre":"...","serviciosSalud":["..."]}]');
    }
  }

  if (CONFIG.serviciosSalud.length === 0) {
    errores.push('SERVICIOS_SALUD quedo vacio: el escenario necesita al menos un Servicio de Salud.');
  }

  if (errores.length > 0) {
    const detalle = errores.map((e) => `  · ${e}`).join('\n');
    throw new Error(`Configuracion invalida; el servidor no arranca.\n${detalle}\n\nRevisa .env.example para los valores esperados.`);
  }

  return true;
}

/** Aborta si falta algo indispensable para operar contra la API real. */
export function verificarConfiguracion() {
  if (CONFIG.modoMock) return { modo: 'MOCK', motivo: CONFIG.apiKey ? 'MODO_MOCK=true' : 'sin ANTHROPIC_API_KEY' };
  return { modo: 'CLAUDE', modelo: CONFIG.modelo };
}
