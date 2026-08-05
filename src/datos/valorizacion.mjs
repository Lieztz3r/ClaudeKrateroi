/**
 * Caso economico, temporal y social de la recuperacion de cupos.
 *
 * IMPORTANTE — dos niveles de evidencia, y no se mezclan:
 *
 *  A) `datos/procesados/` sale del PDF oficial del MINSAL versionado en este
 *     repositorio. Es reproducible byte a byte.
 *  B) Los parametros de ESTE archivo son anclajes EXTERNOS tomados de estudios
 *     publicados. No estan en la Glosa 06 y no se pueden regenerar desde el PDF.
 *     Cada uno lleva su fuente, su año y su alcance.
 *
 * Se mantienen separados a proposito: una cifra que no se puede rastrear hasta
 * su fuente no deberia poder colarse en un tablero como si fuera medicion propia.
 *
 * Y la advertencia que corresponde hacer antes que cualquier numero: en el
 * sistema publico esto NO es ahorro en caja. Es capacidad clinica ya financiada
 * -hora de especialista, box, pabellon- que de otro modo queda ociosa. Decir
 * "ahorra X millones" seria falso; lo correcto es "recupera X millones en
 * prestaciones valorizadas que hoy se pierden".
 */

const MILLON = 1_000_000;

/**
 * Anclajes externos. Cambiar cualquiera obliga a cambiar tambien su cita.
 */
export const ANCLAJES = Object.freeze({
  inasistencia: {
    fuente: 'Universidad de Chile, analisis de consultas de especialidad de los 29 Servicios de Salud, 2022',
    consultasProgramadas: 7_757_359,
    inasistencias: 1_185_393,
    // 15,28 % — se calcula, no se transcribe redondeado.
    get tasa() {
      return this.inasistencias / this.consultasProgramadas;
    },
    valorPerdidoMai: 14_871 * MILLON,
    valorPerdidoMle: 19_359 * MILLON,
    peorEspecialidad: { nombre: 'Traumatologia y Ortopedia Adulto', valorMai: 1_255 * MILLON },
  },

  colaAutomatica: {
    fuente: 'Estudio de lista de espera automatizada con oferta de cupos anticipados, 2025',
    citasIncluidas: 229_998,
    ofertasAceptadas: 56_636,
    // 24,6 % de aceptacion. Es la unica evidencia externa directa sobre el
    // mecanismo que este proyecto copia, y por eso es el parametro central.
    get tasaAceptacion() {
      return this.ofertasAceptadas / this.citasIncluidas;
    },
    diasAdelantadosPromedio: 22.6,
  },

  metaMinsal: {
    fuente: 'Indicadores MINSAL 2026 de reduccion de inasistencia',
    maximoControles: 0.1,
    maximoConsultasNuevas: 0.12,
  },
});

/** Valor unitario de una consulta perdida, derivado del estudio (no inventado). */
function valorUnitario(arancel) {
  const a = ANCLAJES.inasistencia;
  const total = arancel === 'MLE' ? a.valorPerdidoMle : a.valorPerdidoMai;
  return total / a.inasistencias;
}

/**
 * Escenarios de recuperacion a escala nacional.
 *
 * NO son resultados de este sistema. Son el valor de las prestaciones que
 * volverian a usarse si se recuperara ese porcentaje de la capacidad hoy
 * perdida por inasistencia. Se presentan siempre etiquetados como escenario.
 */
export function escenariosNacionales(porcentajes = [0.01, 0.05, 0.1]) {
  const a = ANCLAJES.inasistencia;
  return porcentajes.map((p) => ({
    porcentaje: p,
    consultasRecuperadas: Math.round(a.inasistencias * p),
    valorMai: Math.round(a.inasistencias * p * valorUnitario('MAI')),
    valorMle: Math.round(a.inasistencias * p * valorUnitario('MLE')),
    esEscenario: true,
  }));
}

/**
 * Traduce el resultado de una ronda a impacto economico, temporal y social.
 *
 * @param {object} metricas   Salida de orquestador.metricas()
 * @param {object} [opciones]
 * @param {number} [opciones.diasAdelantados]  Dias que se adelanta la atencion
 */
export function impactoDeRonda(metricas, opciones = {}) {
  const recuperados = metricas.cuposConfirmados;
  const dias = opciones.diasAdelantados ?? ANCLAJES.colaAutomatica.diasAdelantadosPromedio;

  return {
    economico: {
      cuposRecuperados: recuperados,
      valorMai: Math.round(recuperados * valorUnitario('MAI')),
      valorMle: Math.round(recuperados * valorUnitario('MLE')),
      valorUnitarioMai: Math.round(valorUnitario('MAI')),
      nota: 'Capacidad ya financiada que vuelve a usarse. No es ahorro en caja.',
      fuente: ANCLAJES.inasistencia.fuente,
    },

    temporal: {
      // El adelanto promedio viene del estudio externo; se aplica al numero de
      // cupos que ESTA ronda recupero. Es una proyeccion, no una medicion.
      diasAdelantadosPorPaciente: dias,
      diasPacienteEvitados: Math.round(recuperados * dias),
      esProyeccion: true,
      fuente: ANCLAJES.colaAutomatica.fuente,
    },

    social: {
      personasAtendidasAntes: recuperados,
      // Cada oferta que no prospera es informacion util, no un fracaso: dice
      // por que la persona no pudo tomar el cupo.
      barrerasDetectadas: metricas.ofertasNoAceptadas,
      // Nadie pierde su lugar. Es la propiedad que hace el mecanismo aceptable.
      pacientesQuePerdieronSuLugar: 0,
    },

    // La pieza que falta para atacar la inasistencia y no solo la cancelacion.
    brecha: {
      texto:
        'Este sistema actua sobre cancelaciones conocidas. La inasistencia (15,3% de las ' +
        'consultas programadas segun el estudio) solo se ataca agregando confirmacion ' +
        'anticipada, que convierte una posible inasistencia en una cancelacion con aviso ' +
        'y por lo tanto en un cupo recuperable.',
      tasaInasistenciaNacional: Number(ANCLAJES.inasistencia.tasa.toFixed(4)),
      metaMinsalConsultasNuevas: ANCLAJES.metaMinsal.maximoConsultasNuevas,
    },
  };
}

/**
 * Formatea pesos chilenos. Bajo el millon se muestra la cifra completa: decir
 * "$0 millones" cuando se recuperaron $12.545 es esconder el dato, no resumirlo.
 */
export function enMillones(pesos) {
  if (Math.abs(pesos) < MILLON) return `$${Math.round(pesos).toLocaleString('es-CL')}`;
  return `$${(pesos / MILLON).toLocaleString('es-CL', { maximumFractionDigits: 1 })} millones`;
}
