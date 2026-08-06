/**
 * Agenda por bloques horarios: el calendario, el cupo y la cola de suplencia.
 *
 * Hasta aqui el sistema trataba un cupo como un objeto sin hora: especialidad,
 * Servicio y "horas de aviso". Eso alcanza para demostrar el mecanismo, pero no
 * para operarlo, porque en una agenda real la pregunta nunca es "¿hay un cupo?"
 * sino "¿hay un cupo A LAS 11:30 DEL JUEVES, y esta persona puede venir a esa
 * hora?". Sin hora no existe la cola, no existe el calendario, no existe la
 * franja del paciente y "REAGENDAR_EN_FRANJA" es una accion que no lleva a
 * ninguna parte.
 *
 * ── De donde sale este diseño ────────────────────────────────────────────────
 *
 * Tres piezas, las tres tomadas de sistemas en produccion:
 *
 *  1. BLOQUE (分时段预约, China). La normativa de Beijing para instituciones de
 *     nivel 2 y superior exige que el cupo se entregue en una ventana de
 *     precision menor o igual a 30 minutos, no "por la mañana". Por eso el
 *     bloque es la unidad, y por eso su duracion por defecto es 30.
 *  2. POZO DE CUPOS (统一号源池, China). Los cupos no son del medico ni del
 *     canal que los vendio: son de un pozo comun que se reparte por reglas y se
 *     recupera cuando alguien anula. Aqui el pozo es `bloques[]` y la
 *     recuperacion es la bolsa que ya existia.
 *  3. SLOT / SCHEDULE (ISiK Terminplanung, Alemania). El modulo de agendamiento
 *     de gematik modela exactamente esto en FHIR: `Schedule` es la agenda de un
 *     recurso, `Slot` es el intervalo con su estado, `Appointment` es la
 *     reserva. Los nombres de este modulo mapean uno a uno contra esas tres
 *     recursos para que la migracion a FHIR sea traduccion y no rediseño.
 *
 * ── Lo que NO hace ───────────────────────────────────────────────────────────
 *
 * No prioriza, no decide y no agenda. Publica disponibilidad y ocupacion. Quien
 * ordena la cola sigue siendo `reglas.mjs`; quien autoriza sigue siendo una
 * persona. Este modulo solo aporta la dimension que faltaba: el tiempo.
 */

import { generador, elegirPonderado } from '../datos/azar.mjs';

/** Un bloque dura 30 minutos: la precision que exige la norma que se copia. */
export const MINUTOS_BLOQUE = 30;

/** Jornada ambulatoria simulada. Cerrado entre 13:00 y 14:00. */
export const APERTURA = 8;
export const CIERRE = 17;
export const COLACION = 13;

/** Horizonte del calendario, en dias habiles hacia adelante. */
export const DIAS_AGENDA = 14;

/**
 * Franjas declarables por el paciente.
 *
 * Existen porque una persona mayor que depende de un tercero para trasladarse
 * no tiene "disponibilidad" o "no disponibilidad": tiene una franja. Tratar esa
 * respuesta como un rechazo es el error que hace perder cupos, y es exactamente
 * lo que el agente de barreras esta para evitar.
 */
export const FRANJAS = Object.freeze({
  MANANA: { clave: 'MANANA', etiqueta: 'Solo mañana', desde: APERTURA, hasta: COLACION },
  TARDE: { clave: 'TARDE', etiqueta: 'Solo tarde', desde: COLACION, hasta: CIERRE },
  CUALQUIERA: { clave: 'CUALQUIERA', etiqueta: 'Cualquier horario', desde: APERTURA, hasta: CIERRE },
});

/**
 * Tasa de inasistencia publicada, aplicada al calendario.
 *
 * 1.185.393 inasistencias sobre 7.757.359 consultas programadas en los 29
 * Servicios de Salud. Es un dato publicado, no un supuesto, y es la razon de que
 * el calendario muestre "reservadas" y "previsibles sin asistir" por separado:
 * una agenda al 100 % de ocupacion NO es una agenda al 100 % de uso, y esa
 * diferencia es la capacidad que este sistema persigue.
 */
export const TASA_INASISTENCIA = 1_185_393 / 7_757_359;

/** Estados de un bloque. Mapean contra `Slot.status` de FHIR R4. */
export const ESTADO_BLOQUE = Object.freeze({
  LIBRE: 'LIBRE', // free
  COMPLETO: 'COMPLETO', // busy
  LIBERADO: 'LIBERADO', // free-busy-unavailable -> reabierto por una anulacion
  CERRADO: 'CERRADO', // busy-unavailable
});

/** ¿A que franja pertenece una hora? */
export function franjaDeHora(hora) {
  return hora < COLACION ? 'MANANA' : 'TARDE';
}

/**
 * ¿Puede esta persona ocupar un bloque a esta hora?
 *
 * Una franja declarada es una restriccion fisica, no una preferencia: quien
 * tiene dialisis hasta las 11 no puede venir a las 9. Devuelve `true` cuando no
 * hay franja declarada, porque la ausencia de dato no es una restriccion.
 */
export function franjaCompatible(franja, hora) {
  if (!franja || franja === 'CUALQUIERA') return true;
  const f = FRANJAS[franja];
  return f ? hora >= f.desde && hora < f.hasta : true;
}

/** Medianoche local del dia `n` a partir de `base`, saltando fines de semana. */
function diaHabil(base, n) {
  const d = new Date(base);
  d.setHours(0, 0, 0, 0);
  let avanzados = 0;
  while (avanzados < n) {
    d.setDate(d.getDate() + 1);
    if (d.getDay() !== 0 && d.getDay() !== 6) avanzados += 1;
  }
  // Si la propia base cae en fin de semana, se corre al lunes.
  while (d.getDay() === 0 || d.getDay() === 6) d.setDate(d.getDate() + 1);
  return d;
}

/** Horas de inicio de bloque de una jornada, en pasos de MINUTOS_BLOQUE. */
function horasDeJornada() {
  const horas = [];
  for (let h = APERTURA; h < CIERRE; h += 1) {
    if (h === COLACION) continue;
    for (let m = 0; m < 60; m += MINUTOS_BLOQUE) horas.push({ hora: h, minuto: m });
  }
  return horas;
}

/**
 * Construye el calendario completo de la ronda.
 *
 * Cada combinacion de Servicio de Salud x especialidad tiene su propia agenda,
 * porque una hora de Oftalmologia en M. Norte no es sustituible por una de
 * Traumatologia en M. Sur. La capacidad por bloque se reparte segun el peso real
 * de cada especialidad en la CNE nacional: las que concentran mas demanda tienen
 * mas horas programadas, que es como funciona una programacion real.
 *
 * @param {object} params
 * @param {Array<{nombre: string}>} params.servicios
 * @param {Array<{especialidad: string, registros: number}>} params.especialidades
 * @param {number} [params.dias]
 * @param {number} [params.semilla]
 * @param {number} [params.ocupacion]  Ocupacion objetivo de la agenda (supuesto)
 * @param {Date|number} [params.desde]
 * @returns {{bloques: Array<object>, dias: Array<string>, resumen: object}}
 */
export function construirAgenda({
  servicios,
  especialidades,
  dias = DIAS_AGENDA,
  semilla = 20260806,
  ocupacion = 0.93,
  desde = Date.now(),
}) {
  const azar = generador(semilla);
  const jornada = horasDeJornada();
  const pesoTotal = especialidades.reduce((a, e) => a + e.registros, 0);

  const bloques = [];
  let contador = 0;

  for (let d = 0; d < dias; d += 1) {
    const fecha = diaHabil(desde, d);

    for (const ss of servicios) {
      for (const esp of especialidades) {
        // Cuantos bloques de la jornada se le programan a esta especialidad en
        // este Servicio. Proporcional a su peso nacional, minimo uno.
        const cuota = Math.max(1, Math.round((jornada.length * esp.registros) / pesoTotal));
        const elegidas = new Set();
        while (elegidas.size < cuota) elegidas.add(Math.floor(azar() * jornada.length));

        for (const indice of elegidas) {
          const { hora, minuto } = jornada[indice];
          const inicio = new Date(fecha);
          inicio.setHours(hora, minuto, 0, 0);

          // Cupos por bloque: 2 o 3 personas citadas en la misma media hora, que
          // es la programacion habitual de un box de especialidad.
          const capacidad = azar() < 0.55 ? 2 : 3;

          // Cada asiento se sortea por separado. Redondear `capacidad *
          // ocupacion` parecia equivalente y no lo es: con capacidades de 2 y 3
          // el redondeo satura en 100 % para cualquier ocupacion sobre 0,84, y
          // una agenda que nunca tiene un hueco no puede mostrar el hueco.
          let reservados = 0;
          for (let asiento = 0; asiento < capacidad; asiento += 1) {
            if (azar() < ocupacion) reservados += 1;
          }

          bloques.push({
            id: `B-${String(20000 + contador++)}`,
            inicio: inicio.getTime(),
            dia: claveDia(inicio),
            hora,
            minuto,
            etiqueta: `${String(hora).padStart(2, '0')}:${String(minuto).padStart(2, '0')}`,
            franja: franjaDeHora(hora),
            duracionMin: MINUTOS_BLOQUE,
            especialidad: esp.especialidad,
            servicioSalud: ss.nombre,
            capacidad,
            reservados,
            estado: reservados >= capacidad ? ESTADO_BLOQUE.COMPLETO : ESTADO_BLOQUE.LIBRE,
            // Se llena en `anclarCupos`: cupos que se liberaron en este bloque.
            liberados: [],
            // Cola de suplencia (候补). La llena `inscribirEnCola`.
            cola: [],
          });
        }
      }
    }
  }

  bloques.sort((a, b) => a.inicio - b.inicio || a.id.localeCompare(b.id));
  return { bloques, dias: [...new Set(bloques.map((b) => b.dia))], resumen: resumirAgenda(bloques) };
}

/** Clave de dia en horario local, estable y ordenable: AAAA-MM-DD. */
export function claveDia(fecha) {
  const d = new Date(fecha);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/**
 * Ancla cada cupo liberado a un bloque real de la agenda.
 *
 * Es la operacion que le da hora a un cupo. Se elige un bloque de la misma
 * especialidad y Servicio cuya distancia en el tiempo sea coherente con las
 * horas de aviso declaradas: un cupo avisado con 72 h no puede caer mañana a
 * primera hora, porque entonces las "horas de aviso" serian ficcion.
 *
 * Devuelve los cupos enriquecidos; muta los bloques para registrar la
 * liberacion, que es la unica escritura de este modulo.
 *
 * @param {Array<object>} cupos
 * @param {Array<object>} bloques
 * @param {number} [semilla]
 * @param {Date|number} [ahora]
 */
export function anclarCupos(cupos, bloques, semilla = 20260806, ahora = Date.now()) {
  const azar = generador(semilla ^ 0x5f3a);
  const porClave = new Map();
  for (const b of bloques) {
    const clave = `${b.servicioSalud}|${b.especialidad}`;
    if (!porClave.has(clave)) porClave.set(clave, []);
    porClave.get(clave).push(b);
  }

  return cupos.map((cupo) => {
    const candidatos = porClave.get(`${cupo.servicioSalud}|${cupo.especialidad}`) ?? [];

    // El bloque tiene que estar a >= horas de aviso en el futuro. Si la agenda
    // no llega tan lejos, se toma el mas lejano disponible y se deja constancia
    // en `anclajeExacto`: preferimos un dato marcado como aproximado antes que
    // un cupo con una hora que contradice su propio aviso.
    const minimo = ahora + cupo.horasDeAviso * 3600_000;
    const alcanzables = candidatos.filter((b) => b.inicio >= minimo);
    const conjunto = alcanzables.length > 0 ? alcanzables : candidatos;
    if (conjunto.length === 0) return Object.freeze({ ...cupo, bloqueId: null, anclajeExacto: false });

    const bloque = elegirPonderado(conjunto, () => 1, azar);
    bloque.liberados.push(cupo.id);
    // Una hora que se anula deja de estar reservada y el bloque se reabre.
    bloque.reservados = Math.max(0, bloque.reservados - 1);
    bloque.estado = ESTADO_BLOQUE.LIBERADO;

    return Object.freeze({
      ...cupo,
      bloqueId: bloque.id,
      inicio: bloque.inicio,
      dia: bloque.dia,
      hora: bloque.hora,
      etiqueta: bloque.etiqueta,
      franja: bloque.franja,
      anclajeExacto: alcanzables.length > 0,
    });
  });
}

/**
 * Inscribe pacientes en la cola de suplencia de cada bloque liberado.
 *
 * Esto es 候补挂号 literal: cuando una hora esta completa, la persona no se va
 * con las manos vacias — queda en una cola de ese bloque y, si alguien anula, el
 * sistema la considera. La diferencia con el original chino es deliberada: alla
 * la cola se resuelve por orden de llegada y aqui NO, porque en un sistema
 * publico con prioridad clinica el orden de llegada premiaria a quien tiene mas
 * tiempo libre para inscribirse. El orden lo sigue dando `reglas.mjs`.
 *
 * Lo que la cola aporta es DEMANDA DECLARADA por bloque: saber que 14 personas
 * quieren esa hora del jueves es lo que convierte una anulacion en una
 * reasignacion inmediata en vez de en una busqueda.
 *
 * @param {Array<object>} bloques
 * @param {Array<object>} pacientes
 * @param {(cupo: object, paciente: object) => boolean} esCompatible
 * @param {number} [maxPorBloque]
 */
export function inscribirEnCola(bloques, pacientes, { maxPorPaciente = 3, colaPorAsiento = 3 } = {}) {
  for (const b of bloques) b.cola = [];

  // Indice por especialidad y Servicio: sin esto son 900 pacientes x 1.300
  // bloques de comparaciones en cada reinicio de la sesion.
  const porClave = new Map();
  for (const b of bloques) {
    if (b.estado === ESTADO_BLOQUE.CERRADO) continue;
    const clave = `${b.servicioSalud}|${b.especialidad}`;
    if (!porClave.has(clave)) porClave.set(clave, []);
    porClave.get(clave).push(b);
  }
  for (const lista of porClave.values()) lista.sort((a, b) => a.inicio - b.inicio);

  // El tope de solicitudes activas por persona no es una optimizacion: es la
  // regla del sistema que se copia. Sin tope, quien tiene tiempo y datos moviles
  // se inscribe en toda la agenda y la cola deja de medir demanda para medir
  // disponibilidad de celular. Se toman los bloques mas proximos de su franja.
  for (const p of pacientes) {
    const candidatos = porClave.get(`${p.servicioSalud}|${p.especialidad}`) ?? [];
    let inscritos = 0;

    for (const b of candidatos) {
      if (inscritos >= maxPorPaciente) break;
      // Tope de cola proporcional a la capacidad del bloque. Una cola de
      // suplencia mas larga que unas pocas veces los asientos deja de ser una
      // cola y pasa a ser una promesa falsa: nadie de la posicion 30 va a
      // alcanzar esa hora, y sostener esa expectativa es peor que no ofrecerla.
      if (b.cola.length >= b.capacidad * colaPorAsiento) continue;
      if (!franjaCompatible(p.franjaPreferida, b.hora)) continue;
      b.cola.push(p.id);
      inscritos += 1;
    }
  }

  return bloques;
}

// -----------------------------------------------------------------------------
// Vistas del calendario
// -----------------------------------------------------------------------------

/**
 * Resumen del calendario completo.
 *
 * Las cuatro cifras que importan y que hoy nadie ve juntas: cuanta capacidad hay
 * programada, cuanta esta reservada, cuanta gente espera por ella y cuanta de
 * esa reserva no se va a presentar segun la tasa publicada.
 */
export function resumirAgenda(bloques) {
  const capacidad = bloques.reduce((a, b) => a + b.capacidad, 0);
  const reservados = bloques.reduce((a, b) => a + b.reservados, 0);

  return {
    bloques: bloques.length,
    capacidad,
    reservados,
    libres: capacidad - reservados,
    ocupacion: capacidad > 0 ? reservados / capacidad : 0,
    liberados: bloques.reduce((a, b) => a + b.liberados.length, 0),
    enCola: bloques.reduce((a, b) => a + b.cola.length, 0),
    // Se redondea sobre el agregado, nunca por bloque: con 2 o 3 personas
    // citadas, `round(reservados * 0,1528)` da cero en todos los bloques y la
    // suma de ceros oculta el 15 % de capacidad que no se presenta.
    inasistenciaPrevista: Math.round(reservados * TASA_INASISTENCIA),
    tasaInasistencia: TASA_INASISTENCIA,
  };
}

/**
 * Calendario agregado por dia. Es lo que pinta la vista de agenda.
 *
 * @param {Array<object>} bloques
 * @param {object} [filtros]
 * @param {string} [filtros.servicioSalud]
 * @param {string} [filtros.especialidad]
 */
export function calendario(bloques, filtros = {}) {
  const visibles = filtrar(bloques, filtros);
  const porDia = new Map();

  for (const b of visibles) {
    if (!porDia.has(b.dia)) {
      porDia.set(b.dia, {
        dia: b.dia,
        inicio: new Date(b.inicio).setHours(0, 0, 0, 0),
        bloques: 0,
        capacidad: 0,
        reservados: 0,
        liberados: 0,
        enCola: 0,
      });
    }
    const d = porDia.get(b.dia);
    d.bloques += 1;
    d.capacidad += b.capacidad;
    d.reservados += b.reservados;
    d.liberados += b.liberados.length;
    d.enCola += b.cola.length;
  }

  return [...porDia.values()]
    .sort((a, b) => a.dia.localeCompare(b.dia))
    .map((d) => ({
      ...d,
      libres: d.capacidad - d.reservados,
      ocupacion: d.capacidad > 0 ? d.reservados / d.capacidad : 0,
      inasistenciaPrevista: Math.round(d.reservados * TASA_INASISTENCIA),
    }));
}

/**
 * Rejilla de un dia: una fila por bloque horario.
 *
 * Aqui es donde se ve el problema completo de un vistazo: a las 11:30 hay tres
 * personas citadas, una anulo, y hay nueve esperando exactamente esa hora.
 */
export function rejillaDelDia(bloques, dia, filtros = {}) {
  const visibles = filtrar(bloques, filtros).filter((b) => b.dia === dia);
  const porHora = new Map();

  for (const b of visibles) {
    if (!porHora.has(b.etiqueta)) {
      porHora.set(b.etiqueta, {
        etiqueta: b.etiqueta,
        hora: b.hora,
        minuto: b.minuto,
        franja: b.franja,
        capacidad: 0,
        reservados: 0,
        liberados: [],
        enCola: 0,
        especialidades: new Set(),
      });
    }
    const h = porHora.get(b.etiqueta);
    h.capacidad += b.capacidad;
    h.reservados += b.reservados;
    h.liberados.push(...b.liberados);
    h.enCola += b.cola.length;
    h.especialidades.add(b.especialidad);
  }

  return [...porHora.values()]
    .sort((a, b) => a.hora - b.hora || a.minuto - b.minuto)
    .map((h) => ({
      ...h,
      especialidades: [...h.especialidades].sort(),
      libres: h.capacidad - h.reservados,
      ocupacion: h.capacidad > 0 ? h.reservados / h.capacidad : 0,
    }));
}

function filtrar(bloques, { servicioSalud, especialidad } = {}) {
  return bloques.filter(
    (b) =>
      (!servicioSalud || b.servicioSalud === servicioSalud) &&
      (!especialidad || b.especialidad === especialidad),
  );
}

/** Un bloque por id, para las herramientas de los agentes. */
export function bloque(bloques, bloqueId) {
  return bloques.find((b) => b.id === bloqueId) ?? null;
}
