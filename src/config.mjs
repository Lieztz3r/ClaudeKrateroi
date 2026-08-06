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

// -- Proveedor del modelo -----------------------------------------------------
//
// Un solo lugar decide quien atiende las llamadas de los agentes. Cambiar de
// proveedor es cambiar una variable de entorno; no se toca ni una linea de
// `equipo.mjs`, ni las herramientas, ni el motor de reglas.
//
// Cada proveedor declara su clave, su modelo por defecto y su URL base. La
// clave nunca sale de este proceso: no viaja al navegador ni a n8n, y hay una
// prueba que verifica que el estado del panel no la exponga.
export const PROVEEDORES = Object.freeze({
  anthropic: {
    nombre: 'ANTHROPIC',
    variableClave: 'ANTHROPIC_API_KEY',
    modeloPorDefecto: 'claude-haiku-4-5',
    urlPorDefecto: 'https://api.anthropic.com',
    variableModelo: 'CLAUDE_MODEL',
    variableUrl: 'ANTHROPIC_BASE_URL',
  },
  ollama: {
    nombre: 'OLLAMA',
    variableClave: 'OLLAMA_API_KEY',
    // gpt-oss:120b es el equilibrio razonable para esta carga: llamadas a
    // herramientas con esquema estricto y textos cortos de justificacion. Para
    // razonamiento mas exigente, `qwen3.5:397b` o `kimi-k2.6` en la misma nube.
    modeloPorDefecto: 'gpt-oss:120b',
    urlPorDefecto: 'https://ollama.com',
    variableModelo: 'OLLAMA_MODEL',
    variableUrl: 'OLLAMA_BASE_URL',
  },
});

// Por defecto ANTHROPIC. La postulacion al Claude Impact Lab exige una captura
// de la consola de Anthropic con modelo, fecha, solicitudes y tokens: con otro
// proveedor las llamadas son igual de reales, pero en esa consola no aparece
// nada que capturar. El adaptador de Ollama sigue disponible con PROVEEDOR=ollama.
const proveedorPedido = (env.PROVEEDOR ?? 'anthropic').trim().toLowerCase();
const proveedorActivo = proveedorPedido in PROVEEDORES ? proveedorPedido : 'anthropic';
const definicion = PROVEEDORES[proveedorActivo];

const claveActiva = (env[definicion.variableClave] ?? '').trim();
const modeloActivo = (env[definicion.variableModelo] ?? definicion.modeloPorDefecto).trim();
const urlActiva = (env[definicion.variableUrl] ?? definicion.urlPorDefecto).trim();

/**
 * Modelo por agente.
 *
 * Los cinco agentes no hacen el mismo trabajo. `barreras` convierte una frase
 * en estructura; `emparejamiento` reune evidencia de cinco herramientas y
 * redacta una justificacion que una persona va a leer antes de autorizar. Un
 * solo modelo para ambos obliga a elegir entre pagar de mas por el primero o
 * quedarse corto en el segundo.
 *
 * Hay ademas una consecuencia que no se ve hasta que se mide: el minimo
 * cacheable depende del modelo y NO es monotono entre generaciones —512 tokens
 * en Opus 5, 1.024 en Sonnet 5, 4.096 en Haiku 4.5—. Un agente cuyo prefijo
 * (`tools` + `system`) queda bajo el umbral de su modelo no cachea, sin error y
 * sin aviso. Poder mover un solo agente de modelo es lo que permite recuperar
 * el cache donde importa sin pagar el modelo caro en todos.
 *
 * Formato: JSON de agente a modelo. Lo que no se declare usa `CLAUDE_MODEL`.
 *   CLAUDE_MODELO_POR_AGENTE={"emparejamiento":"claude-sonnet-5"}
 */

/**
 * Ids del equipo de agentes.
 *
 * Es una copia de las claves de `AGENTES` (src/agentes/equipo.mjs), y esta aqui
 * y no importada porque `equipo.mjs` importa CONFIG de este archivo: importar
 * de vuelta cerraria el ciclo y romperia el arranque.
 *
 * Una copia que puede divergir en silencio es exactamente el tipo de defecto
 * que este proyecto se toma en serio, asi que la vigila una prueba que falla en
 * cuanto las dos listas dejen de coincidir.
 */
export const AGENTES_CONOCIDOS = Object.freeze([
  'supervisor',
  'capacidad',
  'emparejamiento',
  'barreras',
  'preconsulta',
  'equidad',
]);

function leerModelosPorAgente() {
  const bruto = env.CLAUDE_MODELO_POR_AGENTE;
  if (!bruto?.trim()) return {};
  try {
    const p = JSON.parse(bruto);
    if (!p || typeof p !== 'object' || Array.isArray(p)) return {};
    return Object.fromEntries(
      Object.entries(p)
        .filter(([, m]) => typeof m === 'string' && m.trim())
        .map(([a, m]) => [a, m.trim()]),
    );
  } catch {
    return {}; // La validacion de arranque lo reporta como error.
  }
}

const modelosPorAgente = Object.freeze(leerModelosPorAgente());

export const CONFIG = Object.freeze({
  // -- Proveedor del modelo -------------------------------------------------
  //
  // El equipo de agentes no depende de un proveedor concreto. `PROVEEDOR`
  // elige quien atiende las llamadas y el resto del sistema no cambia: mismas
  // herramientas, misma allowlist, misma validacion de entradas, misma
  // compuerta humana. Lo unico que varia es el adaptador de `src/agentes/
  // proveedores/`.
  //
  // Por defecto OLLAMA, contra la nube de ollama.com. Sin clave el sistema no
  // falla: cae a guiones deterministas, porque la demo tiene que poder correr
  // sin red y las pruebas no deben gastar tokens.
  proveedor: proveedorActivo,
  /** Etiqueta del modo de operacion: MOCK, OLLAMA o ANTHROPIC. */
  modo: env.MODO_MOCK === 'true' || !claveActiva ? 'MOCK' : definicion.nombre,
  modelo: modeloActivo,
  modelosPorAgente,

  /**
   * Modelo que atiende a un agente concreto. La auditoria registra el que
   * efectivamente respondio, asi que una mezcla de modelos sigue siendo
   * demostrable despues.
   */
  modeloDe: (agenteId) => modelosPorAgente[agenteId] ?? modeloActivo,

  apiKey: claveActiva,
  urlApi: urlActiva,
  modoMock: env.MODO_MOCK === 'true' || !claveActiva,

  /**
   * Pensamiento explicito del modelo.
   *
   * En Anthropic es el nivel de esfuerzo (`low|medium|high|max`). En Ollama es
   * el parametro `think`, que solo aceptan los modelos de razonamiento: por eso
   * NO se envia salvo que se declare `OLLAMA_PENSAR`. Mandarselo a un modelo
   * que no lo soporta es un 400, no una degradacion silenciosa.
   */
  esfuerzo: env.CLAUDE_ESFUERZO ?? 'medium',
  pensar: (env.OLLAMA_PENSAR ?? '').trim().toLowerCase(),

  /**
   * Temperatura de los agentes. Cero por decision, no por gusto: dos rondas con
   * la misma entrada deben producir la misma propuesta, porque la auditoria
   * tiene que poder reproducirse. La creatividad del modelo aqui no es una
   * ventaja, es una fuente de variacion no explicable.
   */
  temperatura: Number.isFinite(Number(env.OLLAMA_TEMPERATURA)) ? Number(env.OLLAMA_TEMPERATURA) : 0,

  // -- Limites de autonomia -------------------------------------------------
  //
  // Un agente sin techo es un incidente esperando ocurrir. Cada limite es una
  // condicion de parada dura verificada por el backend, no una sugerencia en el
  // prompt del sistema.
  maxPasosPorAgente: num('AGENTE_MAX_PASOS', 8),

  /**
   * Techo de herramientas que un agente puede pedir en un solo turno.
   *
   * Acota el fan-out sin castigar el paralelismo legitimo: un modelo que pide
   * tres lecturas a la vez esta siendo eficiente, no descontrolado. El piso
   * efectivo es el tamaño de la allowlist del agente — no puede pedir mas
   * herramientas distintas de las que tiene.
   */
  maxHerramientasPorTurno: num('AGENTE_MAX_HERRAMIENTAS_TURNO', 6),
  maxDelegacionesPorRonda: num('SUPERVISOR_MAX_DELEGACIONES', 8),
  maxTokensSalida: num('AGENTE_MAX_TOKENS', 2000),
  timeoutHerramientaMs: num('AGENTE_TIMEOUT_HERRAMIENTA_MS', 8000),

  /**
   * Techo de tiempo por invocacion de agente.
   *
   * 300 s y no 60: un modelo de razonamiento tarda entre quince y treinta
   * segundos por turno, y el agente de emparejamiento necesita seis. Con 60 s
   * —el valor anterior, calibrado contra un modelo rapido— la ronda se caia por
   * reloj a mitad de camino aunque todo funcionara.
   *
   * Subirlo no relaja el control de gasto: el techo de tokens lo fijan
   * `maxPasosPorAgente` x `maxTokensSalida`, no el cronometro. Este limite
   * existe para que un agente colgado no bloquee la sesion, no para acotar la
   * factura.
   */
  timeoutEjecucionMs: num('AGENTE_TIMEOUT_EJECUCION_MS', 300000),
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

/** Valores admitidos por el parametro `think` de Ollama. Vacio = no se envia. */
const PENSAMIENTOS = new Set(['', 'false', 'true', 'low', 'medium', 'high']);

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

  if (env.PROVEEDOR && !(env.PROVEEDOR.trim().toLowerCase() in PROVEEDORES)) {
    errores.push(`PROVEEDOR invalido: "${env.PROVEEDOR}". Valores: ${Object.keys(PROVEEDORES).join(', ')}.`);
  }

  if (env.CLAUDE_MODELO_POR_AGENTE?.trim()) {
    try {
      const p = JSON.parse(env.CLAUDE_MODELO_POR_AGENTE);
      if (!p || typeof p !== 'object' || Array.isArray(p)) {
        errores.push('CLAUDE_MODELO_POR_AGENTE debe ser un objeto JSON de agente a modelo.');
      } else {
        // Copia deliberada de las claves de AGENTES (src/agentes/equipo.mjs).
        // No se importa de alla porque `equipo.mjs` importa CONFIG de aqui, y
        // el ciclo romperia el arranque. La copia la vigila una prueba —
        // "los agentes que valida la configuracion son los que existen" en
        // tests/proveedores.test.mjs— que falla en cuanto las dos diverjan.
        const conocidos = new Set(AGENTES_CONOCIDOS);
        for (const agente of Object.keys(p)) {
          // Un id mal escrito no falla: simplemente no se aplica nunca, y el
          // agente sigue con el modelo por defecto sin que nadie lo note.
          if (!conocidos.has(agente)) {
            errores.push(`CLAUDE_MODELO_POR_AGENTE nombra un agente inexistente: "${agente}". Agentes: ${[...conocidos].join(', ')}.`);
          }
        }
      }
    } catch {
      errores.push('CLAUDE_MODELO_POR_AGENTE no es JSON valido. Formato: {"emparejamiento":"claude-sonnet-5"}');
    }
  }

  if (!PENSAMIENTOS.has(CONFIG.pensar)) {
    errores.push(`OLLAMA_PENSAR invalido: "${CONFIG.pensar}". Valores: false, true, low, medium, high, o sin declarar.`);
  }

  if (!Number.isFinite(CONFIG.temperatura) || CONFIG.temperatura < 0 || CONFIG.temperatura > 2) {
    errores.push(`OLLAMA_TEMPERATURA invalida: "${env.OLLAMA_TEMPERATURA}". Debe estar entre 0 y 2.`);
  }

  if (!CONFIG.modoMock && !CONFIG.modelo) {
    const d = PROVEEDORES[CONFIG.proveedor];
    errores.push(`${d.variableModelo} vacio con ${d.variableClave} presente: no hay modelo al que llamar.`);
  }

  try {
    const u = new URL(CONFIG.urlApi);
    if (!['http:', 'https:'].includes(u.protocol)) {
      errores.push(`${PROVEEDORES[CONFIG.proveedor].variableUrl} debe ser http o https: "${CONFIG.urlApi}".`);
    }
  } catch {
    errores.push(`${PROVEEDORES[CONFIG.proveedor].variableUrl} no es una URL valida: "${CONFIG.urlApi}".`);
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

/** Describe con que proveedor y modelo va a operar el equipo de agentes. */
export function verificarConfiguracion() {
  const d = PROVEEDORES[CONFIG.proveedor];
  if (CONFIG.modoMock) {
    return { modo: 'MOCK', motivo: CONFIG.apiKey ? 'MODO_MOCK=true' : `sin ${d.variableClave}` };
  }
  return { modo: d.nombre, modelo: CONFIG.modelo, url: CONFIG.urlApi };
}
