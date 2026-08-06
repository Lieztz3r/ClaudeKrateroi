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
 *   - Servicio de Salud emisor -> volumen y mediana oficial de cada uno (T12)
 *   - fallas de contacto     -> proporciones reales de causal de egreso (T24)
 *   - cupos que se caen      -> tasa real de suspension de electivas (T32/T33)
 *
 * Lo unico sin anclaje publico es la prioridad clinica: el modelo de riesgo del
 * MINSAL existe y esta en produccion, pero su salida por caso no es publica.
 * Va marcada como `origenPrioridad: 'SINTETICA'` en cada registro y no se
 * presenta como estimacion de nada.
 */

import { CONFIG } from '../config.mjs';
import { especialidadesCne, egresos, serviciosDelEscenario, suspensiones } from './fuentes.mjs';
import { generador, elegirPonderado } from './azar.mjs';
import { construirAgenda, anclarCupos, inscribirEnCola } from '../dominio/agenda.mjs';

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
  const nombres = opciones.serviciosSalud ?? CONFIG.serviciosSalud;
  const cantidad = opciones.pacientes ?? 240;
  const azar = generador(opciones.semilla ?? CONFIG.semilla);

  const servicios = serviciosDelEscenario(nombres);
  const perfil = perfilConducta();

  // La ronda se concentra en las especialidades de mayor volumen real. No es un
  // recorte por conveniencia de demo: las ocho primeras concentran ~64% de toda
  // la CNE medica del pais, y una bolsa de cupos se opera por especialidad, no
  // sobre las 67 a la vez.
  const espec = especialidadesCne()
    .especialidades.slice(0, opciones.especialidades ?? 8);

  // Cada Servicio trae su propio histograma de antiguedad (Tabla 17), su propia
  // mediana (Tabla 12) y su propia tasa de suspension (Tabla 32). Un paciente
  // del Metropolitano Norte no espera lo mismo que uno del Oriente, y la
  // simulacion no puede promediarlos: esa diferencia es justamente el objeto de
  // la auditoria de equidad.
  const conTramos = servicios.map((s) => ({
    ...s,
    tramos: TRAMOS.map((t) => ({ ...t, peso: s.antiguedad[t.clave] ?? 0 })),
  }));

  // -- Pacientes ------------------------------------------------------------
  const pacientes = [];
  for (let i = 0; i < cantidad; i += 1) {
    // El Servicio se sortea por su volumen real de registros en espera.
    const ss = elegirPonderado(conTramos, (s) => s.cne.registros, azar);
    const tramo = elegirPonderado(ss.tramos, (t) => t.peso, azar);
    const diasEspera = tramo.desde + Math.floor(azar() * (tramo.hasta - tramo.desde + 1));
    const especialidad = elegirPonderado(espec, (e) => e.registros, azar).especialidad;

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
        servicioSalud: ss.nombre,
        medianaOficialServicio: ss.cne.medianaDias,

        // Atributos operativos, todos sinteticos.
        contactoVerificado: azar() > perfil.probContactoFalla,
        disponibilidadInmediata: azar() > 0.32,
        /**
         * Franja horaria en que la persona puede efectivamente asistir.
         *
         * No es una preferencia: es la diferencia entre quien puede tomar una
         * hora a las 09:00 y quien depende de que un familiar lo lleve despues
         * del trabajo. Sin este campo, un cupo de las 08:30 y uno de las 16:00
         * son intercambiables para el motor, y en la realidad no lo son.
         *
         * Reparto sintetico: mas de la mitad puede a cualquier hora, y el resto
         * se divide entre mañana y tarde con leve sesgo a la mañana, que es el
         * patron habitual de la consulta ambulatoria publica.
         */
        franjaPreferida: (() => {
          const u = azar();
          return u < 0.56 ? 'CUALQUIERA' : u < 0.81 ? 'MANANA' : 'TARDE';
        })(),
        derivacionVigente: azar() > 0.11,
        // Completitud del dataset minimo de la interconsulta. Es un atributo de
        // la RED QUE LA EMITE, no de la persona. Se modela como tal a proposito:
        // es el nucleo de la auditoria de equidad.
        datasetCompleto: azar() > penalizacionEmisor(ss),
        aceptaOfertaSiContactado: azar() > perfil.probRechazaOferta,
      }),
    );
  }

  // -- Cupos que se liberan -------------------------------------------------
  //
  // El volumen sale de la tasa real de suspension de cada Servicio aplicada a
  // su programacion simulada, y el motivo se sortea con la distribucion
  // nacional real de causales.
  const causales = suspensionesPonderadas();
  const cupos = [];
  let contadorCupo = 0;

  for (const ss of conTramos) {
    const cuota = Math.round((cantidad * ss.cne.registros) / totalRegistros(conTramos));
    const tasaSuspension = (ss.suspensiones?.porcentaje ?? 6.81) / 100;
    const suspendidas = Math.max(1, Math.round(cuota * 0.5 * tasaSuspension * 4));

    for (let i = 0; i < suspendidas; i += 1) {
      const causa = elegirPonderado(causales, (c) => c.suspensiones, azar);
      const especialidad = elegirPonderado(espec, (e) => e.registros, azar).especialidad;

      cupos.push(
        Object.freeze({
          id: `C-${String(8000 + contadorCupo++)}`,
          especialidad,
          servicioSalud: ss.nombre,
          medianaOficialServicio: ss.cne.medianaDias,
          causaLiberacion: causa.causa,
          // Las causas con aviso se conocen entre 1 y 11 dias antes; las del
          // mismo dia caen entre 0 y 23 h. El rango llega hasta 23 y no hasta 5
          // para que el umbral sea una palanca real: mover el corte entre 6 y 24
          // horas tiene que cambiar cuantos cupos son recuperables, o el
          // parametro del modo debug no sirve para nada.
          horasDeAviso: causa.avisoUtil ? 24 + Math.floor(azar() * 240) : Math.floor(azar() * 24),
          reasignable: causa.avisoUtil,
        }),
      );
    }
  }

  // -- Agenda por bloques horarios ------------------------------------------
  //
  // Hasta aqui los cupos no tienen hora. La agenda se construye primero, cada
  // cupo se ancla a un bloque real coherente con sus horas de aviso, y despues
  // se inscribe la cola de suplencia de cada bloque. El orden importa: sin
  // agenda no hay bloque al que anclar, y sin cupos anclados la cola no sabe
  // que bloques quedaron con capacidad recuperable.
  const { bloques } = construirAgenda({
    servicios,
    especialidades: espec,
    dias: opciones.diasAgenda,
    semilla: opciones.semilla ?? CONFIG.semilla,
  });
  const cuposConHora = anclarCupos(cupos, bloques, opciones.semilla ?? CONFIG.semilla);
  inscribirEnCola(bloques, pacientes);

  return {
    servicios,
    perfil,
    pacientes,
    cupos: cuposConHora,
    agenda: { bloques },
    calibracion: {
      region: opciones.region ?? CONFIG.region,
      serviciosSalud: servicios.map((s) => ({
        nombre: s.nombre,
        registrosOficiales: s.cne.registros,
        medianaOficialDias: s.cne.medianaDias,
        promedioOficialDias: s.cne.promedioDias,
        tasaSuspensionOficial: s.suspensiones?.porcentaje ?? null,
      })),
      pacientes: pacientes.length,
      cuposLiberados: cupos.length,
      registrosOficialesEscenario: totalRegistros(servicios),
      // Histograma oficial agregado del escenario: la suma real de los 7 tramos
      // de antiguedad de los Servicios incluidos (Tabla 17).
      histogramaAntiguedad: TRAMOS.map((t) => ({
        tramo: t.clave,
        desdeDias: t.desde,
        hastaDias: t.hasta,
        registros: servicios.reduce((a, s) => a + (s.antiguedad[t.clave] ?? 0), 0),
      })),
      medianaOficialMin: Math.min(...servicios.map((s) => s.cne.medianaDias)),
      medianaOficialMax: Math.max(...servicios.map((s) => s.cne.medianaDias)),
      semilla: opciones.semilla ?? CONFIG.semilla,
    },
  };
}

const totalRegistros = (servicios) => servicios.reduce((a, s) => a + s.cne.registros, 0);

/**
 * Probabilidad de que la red de un Servicio emita una interconsulta incompleta.
 *
 * SINTETICO, pero anclado a una variable publicada: se usa la razon entre el
 * promedio y la mediana oficial de espera (Tabla 12) como proxy de control de
 * proceso. Un Servicio cuyo promedio se despega mucho de su mediana tiene una
 * cola larga de casos mal gestionados, y esa misma debilidad administrativa es
 * la que produce interconsultas incompletas.
 *
 * Es un proxy y queda declarado como proxy. Lo que NO es sintetico es la
 * consecuencia que importa: la completitud es un atributo de la red emisora,
 * no de la persona que espera.
 */
function penalizacionEmisor(ss) {
  const razon = ss.cne.promedioDias / Math.max(1, ss.cne.medianaDias);
  return Math.min(0.55, Math.max(0.08, (razon - 1) * 0.75));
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
