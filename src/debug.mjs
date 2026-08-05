/**
 * Modo debug: parametros ajustables en caliente y carga de pacientes.
 *
 * La regla que gobierna este archivo:
 *
 *   Se puede mover lo que cambia el ESCENARIO. No se puede mover lo que
 *   sostiene el SERVICIO.
 *
 * Es ajustable el tamaño de la cohorte, el umbral de horas de aviso, cuantos
 * candidatos se evaluan, el adelanto promedio con que se valoriza el impacto y
 * si opera la confirmacion anticipada. Todo con minimo y maximo.
 *
 * NO es ajustable, por diseño y con una prueba que lo verifica: la compuerta de
 * autorizacion humana, la validacion de la huella de evidencia, la auditoria
 * append-only, la allowlist de herramientas por agente y la salvaguarda de
 * equidad. Un modo debug que puede apagar la compuerta humana no es un modo
 * debug, es una puerta trasera.
 */

const DEFINICIONES = Object.freeze({
  pacientes: {
    etiqueta: 'Tamaño de la cohorte',
    tipo: 'entero',
    min: 50,
    max: 6000,
    porDefecto: 900,
    ayuda: 'Interconsultas sinteticas de la ronda. No altera las distribuciones oficiales.',
  },
  umbralHorasAviso: {
    etiqueta: 'Umbral de horas de aviso',
    tipo: 'entero',
    min: 1,
    max: 168,
    porDefecto: 24,
    ayuda: 'Bajo este umbral no hay ventana para contactar, verificar y trasladar. Es una regla del prestador.',
  },
  maxCandidatos: {
    etiqueta: 'Candidatos evaluados por cupo',
    tipo: 'entero',
    min: 1,
    max: 20,
    porDefecto: 6,
    ayuda: 'Cuantos candidatos del orden determinista se preparan por cupo.',
  },
  diasAdelantados: {
    etiqueta: 'Dias que se adelanta la atencion',
    tipo: 'decimal',
    min: 1,
    max: 180,
    porDefecto: 22.6,
    ayuda: 'Parametro de valorizacion. Por defecto, el promedio del estudio externo de cola automatica (2025).',
  },
  bolsaRegional: {
    etiqueta: 'Bolsa regional (no por Servicio)',
    tipo: 'booleano',
    porDefecto: false,
    ayuda:
      'Con la bolsa por Servicio un cupo solo puede ir a un paciente del mismo Servicio y no hay ' +
      'competencia territorial. Al abrirla a toda la region se recuperan mas cupos, pero recien ahi ' +
      'un filtro de completitud puede volverse territorialmente regresivo. Eficiencia y riesgo vienen ' +
      'del mismo cambio.',
  },
  confirmacionAnticipada: {
    etiqueta: 'Confirmacion anticipada activa',
    tipo: 'booleano',
    porDefecto: false,
    ayuda:
      'Convierte una parte de las inasistencias en cancelaciones con aviso, que si son recuperables. ' +
      'Es la pieza que falta para atacar el 15,3% de inasistencia y no solo la cancelacion notificada.',
  },
  tasaConversionConfirmacion: {
    etiqueta: 'Conversion de la confirmacion anticipada',
    tipo: 'decimal',
    min: 0,
    max: 1,
    porDefecto: 0.5,
    ayuda: 'Fraccion de posibles inasistencias que la confirmacion logra convertir en cancelacion avisada.',
  },
});

/** Invariantes que ningun parametro puede tocar. La prueba lo verifica. */
export const INVARIANTES_NO_AJUSTABLES = Object.freeze([
  'compuerta de autorizacion humana',
  'validacion de la huella de evidencia',
  'auditoria append-only',
  'allowlist de herramientas por agente',
  'salvaguarda de equidad (completitud nunca excluye al paciente)',
]);

const valores = new Map(Object.entries(DEFINICIONES).map(([k, d]) => [k, d.porDefecto]));

/** Lectura de un parametro. */
export const param = (clave) => valores.get(clave);

/** Estado completo, listo para el panel. */
export function parametros() {
  return Object.entries(DEFINICIONES).map(([clave, d]) => ({
    clave,
    valor: valores.get(clave),
    ...d,
  }));
}

/**
 * Aplica cambios. Rechaza claves desconocidas y recorta a los limites en vez de
 * fallar, para que el panel no pueda dejar el sistema en un estado invalido.
 *
 * @returns {{aplicados: object, rechazados: Array<string>}}
 */
export function ajustar(cambios) {
  const aplicados = {};
  const rechazados = [];

  for (const [clave, bruto] of Object.entries(cambios ?? {})) {
    const def = DEFINICIONES[clave];
    if (!def) {
      rechazados.push(clave);
      continue;
    }

    if (def.tipo === 'booleano') {
      valores.set(clave, Boolean(bruto));
    } else {
      const num = Number(bruto);
      if (!Number.isFinite(num)) {
        rechazados.push(clave);
        continue;
      }
      const acotado = Math.min(def.max, Math.max(def.min, def.tipo === 'entero' ? Math.round(num) : num));
      valores.set(clave, acotado);
    }
    aplicados[clave] = valores.get(clave);
  }

  return { aplicados, rechazados };
}

/** Vuelve todo a los valores por defecto. */
export function restablecer() {
  for (const [clave, def] of Object.entries(DEFINICIONES)) valores.set(clave, def.porDefecto);
  return parametros();
}

/**
 * Cupos adicionales que la confirmacion anticipada rescata.
 *
 * El estudio chileno mide inasistencia, no cancelacion: una hora que se pierde
 * sin aviso no es recuperable porque nadie se entera a tiempo. Confirmar antes
 * la convierte en cancelacion con aviso, y recien ahi entra a la bolsa.
 *
 * @param {Array<object>} cupos  Cupos de la ronda
 * @param {number} tasaInasistencia  Anclaje externo (0..1)
 */
export function cuposRescatadosPorConfirmacion(cupos, tasaInasistencia) {
  if (!param('confirmacionAnticipada')) return { activa: false, adicionales: 0 };

  const noRecuperables = cupos.filter((c) => c.horasDeAviso < param('umbralHorasAviso')).length;
  const adicionales = Math.round(noRecuperables * tasaInasistencia * param('tasaConversionConfirmacion'));

  return {
    activa: true,
    noRecuperables,
    adicionales,
    explicacion:
      `De ${noRecuperables} cupos sin ventana util, la confirmacion anticipada convertiria ` +
      `${adicionales} en cancelaciones con aviso suficiente para reasignar.`,
  };
}

export { DEFINICIONES };
