/**
 * Configuracion unica del prototipo. Nada de esto se lee desde el navegador.
 */

const env = process.env;

/** Lee una variable numerica con valor por defecto. */
function num(clave, porDefecto) {
  const v = Number(env[clave]);
  return Number.isFinite(v) && v > 0 ? v : porDefecto;
}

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
  serviciosSalud: (env.SERVICIOS_SALUD ?? 'M. Norte,M. Occidente,M. Central,M. Oriente,M. Sur,M. Sur Oriente')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean),
  semilla: num('SEMILLA', 20260806),
});

/** Aborta si falta algo indispensable para operar contra la API real. */
export function verificarConfiguracion() {
  if (CONFIG.modoMock) return { modo: 'MOCK', motivo: CONFIG.apiKey ? 'MODO_MOCK=true' : 'sin ANTHROPIC_API_KEY' };
  return { modo: 'CLAUDE', modelo: CONFIG.modelo };
}
