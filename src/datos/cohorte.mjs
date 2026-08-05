/**
 * Generador de cohorte sintetica calibrada contra los datos publicos reales.
 *
 * ¿Por que sintetica? Porque la ley no deja otra opcion y las bases del Lab lo
 * prohiben expresamente: la lista de espera individualizada es dato sensible de
 * salud (Ley 19.628 hoy, Ley 21.719 desde el 01-12-2026) y el MINSAL no publica
 * registros por persona. Inventar pacientes es obligatorio.
 *
 * ¿Por que calibrada? Porque inventar pacientes *y* inventar sus distribuciones
 * produce una demo que no demuestra nada. Aqui cada persona es ficticia pero la
 * forma del conjunto es real:
 *
 *   - antiguedad de espera  -> histograma oficial de 7 tramos del Servicio (T17)
 *   - mezcla de especialidad -> participacion nacional por especialidad (T15)
 *   - establecimiento emisor -> establecimientos reales y su volumen (T28)
 *   - fallas de contacto     -> proporciones reales de causal de egreso (T24)
 *   - cupos que se caen      -> tasa real de suspension de electivas (T32/T33)
 *
 * Lo unico sin anclaje publico es la prioridad clinica: el modelo de riesgo del
 * MINSAL existe y esta en produccion, pero su salida por caso no es publica.
 * Va marcada como `origenPrioridad: 'SINTETICA'` en cada registro y no se
 * presenta como estimacion de nada.
 */

import { CONFIG } from '../config.mjs';
import {
  antiguedadCne,
  especialidadesCne,
  establecimientos,
  egresos,
  servicio,
  suspensiones,
} from './fuentes.mjs';

/** Limites en dias de los siete tramos de antiguedad que publica el informe. */
const TRAMOS = Object.freeze([
  { clave: 'menos3m', desde: 1, hasta: 89 },
  { clave: 'de3a6m', desde: 90, hasta: 179 },
  { clave: 'de6a12m', desde: 180, hasta: 364 },
  { clave: 'de12a18m', desde: 365, hasta: 546 },
  { clave: 'de18a24m', desde: 547, hasta: 729 },
  { clave: 'de24a36m', desde: 730, hasta: 1094 },
  { clave: 'mas3a', desde: 1095, hasta: 2200 },
]);

const PRIORIDADES = Object.freeze(['URGENTE', 'ALTA', 'MEDIA', 'BAJA']);

/** PRNG determinista: la misma semilla reproduce la misma cohorte, siempre. */
function generador(semilla) {
  let s = semilla >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Elige un elemento con probabilidad proporcional a `peso`. */
function elegirPonderado(items, peso, azar) {
  const total = items.reduce((a, it) => a + peso(it), 0);
  let r = azar() * total;
  for (const it of items) {
    r -= peso(it);
    if (r <= 0) return it;
  }
  return items.at(-1);
}

/**
 * Probabilidades de comportamiento derivadas de las causales reales de egreso.
 *
 * De cada 100 salidas de la lista de espera No GES, solo 66,25 son una atencion
 * efectivamente realizada. El resto son personas que esperaron meses y salieron
 * sin la prestacion: 5,76 renunciaron, 2,91 acumularon dos inasistencias y 1,90
 * tenian un contacto que ya no corresponde.
 *
 * Esas tres ultimas son precisamente las que un sistema de reasignacion puede
 * mover, y son la razon de que exista un agente dedicado al contacto.
 */
function perfilConducta() {
  const eg = egresos();
  const total = eg.total.registros;
  const tasa = (codigo) => (eg.causales.find((c) => c.codigo === codigo)?.totalRegistros ?? 0) / total;

  const contactoInvalido = tasa(11);
  const inasistente = tasa(8);
  const renunciante = tasa(6);

  return {
    contactoInvalido,
    inasistente,
    renunciante,
    // Normalizadas al universo de personas *aun en espera*, no al de egresos.
    // Reasignar un cupo es una oferta puntual, no un ciclo completo de atencion.
    probContactoFalla: contactoInvalido / (contactoInvalido + inasistente + renunciante + tasa(1)),
    probRechazaOferta: renunciante / (renunciante + tasa(1)),
  };
}

/**
 * Construye la cohorte y la oferta de cupos de una ronda.
 *
 * @param {object} [opciones]
 * @param {string} [opciones.servicioSalud]
 * @param {number} [opciones.pacientes]   Tamaño de la cohorte simulada
 * @param {number} [opciones.semilla]
 * @returns {{
 *   servicio: object,
 *   perfil: object,
 *   pacientes: Array<object>,
 *   cupos: Array<object>,
 *   calibracion: object
 * }}
 */
export function generarRonda(opciones = {}) {
  const nombreServicio = opciones.servicioSalud ?? CONFIG.servicioSalud;
  const cantidad = opciones.pacientes ?? 240;
  const azar = generador(opciones.semilla ?? CONFIG.semilla);

  const ss = servicio(nombreServicio);
  if (!ss.antiguedad) throw new Error(`Sin histograma de antiguedad para ${nombreServicio}`);

  const perfil = perfilConducta();

  // La ronda se concentra en las especialidades de mayor volumen real. No es un
  // recorte por conveniencia de demo: las ocho primeras concentran ~64% de toda
  // la CNE medica del pais, y una bolsa de cupos se opera por especialidad, no
  // sobre las 67 a la vez.
  const espec = especialidadesCne()
    .especialidades.slice(0, opciones.especialidades ?? 8);
  const establs = establecimientos().establecimientos;
  const tramos = TRAMOS.map((t) => ({ ...t, peso: ss.antiguedad[t.clave] ?? 0 }));

  // -- Pacientes ------------------------------------------------------------
  const pacientes = [];
  for (let i = 0; i < cantidad; i += 1) {
    const tramo = elegirPonderado(tramos, (t) => t.peso, azar);
    const diasEspera = tramo.desde + Math.floor(azar() * (tramo.hasta - tramo.desde + 1));
    const especialidad = elegirPonderado(espec, (e) => e.registros, azar).especialidad;
    const establecimiento = elegirPonderado(establs, (e) => e.registros, azar);

    // Prioridad clinica: SINTETICA. Se sesga levemente hacia arriba con la
    // antiguedad porque un caso que lleva tres años esperando suele haber sido
    // repriorizado, pero esto es un supuesto de simulacion, no un dato.
    const sesgo = Math.min(diasEspera / 1400, 0.55);
    const u = azar() * (1 - sesgo * 0.5);
    const prioridad =
      u < 0.06 ? 'URGENTE' : u < 0.28 ? 'ALTA' : u < 0.68 ? 'MEDIA' : 'BAJA';

    pacientes.push(
      Object.freeze({
        id: `P-${String(1000 + i)}`,
        especialidad,
        prioridad,
        origenPrioridad: 'SINTETICA',
        diasEspera,
        tramoAntiguedad: tramo.clave,
        establecimientoOrigen: establecimiento.establecimiento,
        medianaOficialEstablecimiento: establecimiento.medianaDias,
        servicioSalud: ss.nombre,

        // Atributos operativos, todos sinteticos.
        contactoVerificado: azar() > perfil.probContactoFalla,
        disponibilidadInmediata: azar() > 0.32,
        derivacionVigente: azar() > 0.11,
        // Completitud del dataset minimo de la interconsulta. Es un atributo
        // del ESTABLECIMIENTO que la emite, no de la persona. Se modela como
        // tal a proposito: es el nucleo de la auditoria de equidad.
        datasetCompleto: azar() > penalizacionEmisor(establecimiento),
        aceptaOfertaSiContactado: azar() > perfil.probRechazaOferta,
      }),
    );
  }

  // -- Cupos que se liberan -------------------------------------------------
  //
  // El volumen sale de la tasa real de suspension del Servicio aplicada a la
  // programacion simulada, y el motivo de cada cupo se sortea con la
  // distribucion nacional real de causales.
  const tasaSuspension = (ss.suspensiones?.porcentaje ?? 6.81) / 100;
  const programadas = Math.round(cantidad * 0.5);
  const suspendidas = Math.max(1, Math.round(programadas * tasaSuspension * 4));

  const causales = suspensionesPonderadas();
  const cupos = [];
  for (let i = 0; i < suspendidas; i += 1) {
    const causa = elegirPonderado(causales, (c) => c.suspensiones, azar);
    const especialidad = elegirPonderado(espec, (e) => e.registros, azar).especialidad;
    const establecimiento = elegirPonderado(
      establs.filter((e) => e.establecimiento.startsWith('Hospital')),
      (e) => e.registros,
      azar,
    );

    cupos.push(
      Object.freeze({
        id: `C-${String(8000 + i)}`,
        especialidad,
        establecimiento: establecimiento.establecimiento,
        servicioSalud: ss.nombre,
        causaLiberacion: causa.causa,
        // Solo las causas que se conocen con anticipacion dejan ventana util
        // para reasignar. Una suspension atribuible al paciente suele avisarse
        // el mismo dia y no alcanza a recolocarse.
        // Las causas con aviso se conocen entre 1 y 11 dias antes; las del mismo
        // dia caen entre 0 y 23 h. El rango llega hasta 23 y no hasta 5 para que
        // el umbral sea una palanca real: mover el corte entre 6 y 24 h tiene
        // que cambiar cuantos cupos son recuperables, o el parametro no sirve.
        horasDeAviso: causa.avisoUtil ? 24 + Math.floor(azar() * 240) : Math.floor(azar() * 24),
        reasignable: causa.avisoUtil,
      }),
    );
  }

  return {
    servicio: ss,
    perfil,
    pacientes,
    cupos,
    calibracion: {
      pacientes: pacientes.length,
      cuposLiberados: cupos.length,
      histogramaAntiguedad: Object.fromEntries(tramos.map((t) => [t.clave, t.peso])),
      medianaOficialDias: ss.cne.medianaDias,
      promedioOficialDias: ss.cne.promedioDias,
      tasaSuspensionOficial: ss.suspensiones?.porcentaje ?? null,
      establecimientosReales: establs.length,
      semilla: opciones.semilla ?? CONFIG.semilla,
    },
  };
}

/**
 * Probabilidad de que un establecimiento emita una interconsulta incompleta.
 *
 * SINTETICO, pero anclado a una variable publicada: los establecimientos con
 * mayor dispersion entre p10 y p90 de espera (Tabla 28) son los que peor
 * controlan su proceso de derivacion. Se usa esa dispersion como proxy del
 * estado de la ficha, y queda declarado como proxy en la documentacion.
 */
function penalizacionEmisor(est) {
  const dispersion = est.p90 > 0 ? (est.p90 - est.p10) / est.p90 : 0.5;
  return Math.min(0.55, Math.max(0.05, dispersion * 0.6));
}

/**
 * Causales reales de suspension, marcando cuales dejan ventana para reasignar.
 *
 * El corte no es arbitrario: una suspension por equipo quirurgico, gremial,
 * administrativa o de una unidad de apoyo se conoce con horas o dias de
 * anticipacion. La atribuible al paciente y la emergencia se conocen el mismo
 * dia, cuando ya no hay tiempo de contactar, verificar y trasladar a nadie.
 */
const CAUSAS_CON_AVISO = new Set([
  'Administrativas',
  'Equipo Quirúrgico',
  'Unidad de Apoyo Logístico',
  'Unidad de Apoyo Clínico',
  'Gremiales',
]);

function suspensionesPonderadas() {
  return suspensiones().causales.detalle.map((c) => ({
    ...c,
    avisoUtil: CAUSAS_CON_AVISO.has(c.causa),
  }));
}
