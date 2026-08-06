/**
 * Vigilancia de la bolsa: convierte el estado del panel en tickets accionables.
 *
 * Es la superficie que consume el agente de n8n. Existe porque el panel es
 * reactivo —alguien tiene que estar mirandolo— y una bolsa de cupos no espera:
 * un cupo liberado a las 19:00 de un viernes, si nadie lo mira, simplemente se
 * pierde.
 *
 * LIMITE DURO, y es el mismo de todo el sistema:
 *
 *   La vigilancia puede detectar, clasificar, priorizar y empujar el flujo
 *   HASTA la compuerta humana. No puede cruzarla.
 *
 * Por eso aqui no hay ninguna funcion que apruebe. n8n levanta el ticket y
 * avisa; autorizar sigue siendo un acto de una persona con nombre, rol y huella
 * de evidencia. Hay una prueba que verifica que este modulo no exporte nada que
 * resuelva una aprobacion.
 *
 * Lo que si hace, y antes no: cada ticket sale con DUEÑO. Repartirlo por
 * Servicio de Salud y por carga es lo que convierte una lista que todos miran
 * —es decir, que no mira nadie— en la bandeja concreta de una persona. Ver
 * `src/api/bandejas.mjs`.
 */

import { param } from '../debug.mjs';
import { panorama, repartir } from './bandejas.mjs';

/**
 * Severidad, para que el flujo de n8n pueda enrutar sin interpretar texto.
 *
 * El orden de declaracion ES el orden de atencion, de mas grave a menos. No hay
 * una segunda tabla con los pesos: una copia puede quedar desactualizada
 * respecto de esta y nadie se entera hasta que los tickets salen desordenados.
 */
export const SEVERIDAD = Object.freeze({
  CRITICO: 'CRITICO',
  ALTO: 'ALTO',
  MEDIO: 'MEDIO',
  INFO: 'INFO',
});

/** Peso de cada severidad, derivado de la declaracion de arriba. */
const RANGO_SEVERIDAD = Object.freeze(Object.fromEntries(Object.keys(SEVERIDAD).map((s, i) => [s, i])));

/**
 * Deriva la lista de tickets desde una fotografia del estado.
 *
 * @param {object} estado  Salida de sesion.estado()
 * @param {object} [equidad]  Ultima auditoria de equidad, si existe
 * @returns {{generadoEn: string, resumen: object, tickets: Array<object>}}
 */
export function tickets(estado, equidad = null) {
  const t = [];
  const umbral = param('umbralHorasAviso');

  // 1. Cupos recuperables que nadie ha tocado. Es el ticket que justifica que
  //    exista un agente: cada uno es una hora de especialista que se pierde si
  //    nadie la mira a tiempo.
  const sinProcesar = estado.cupos.filter((c) => c.estado === 'LIBERADO' && c.horas_aviso >= umbral);
  for (const c of sinProcesar) {
    t.push({
      tipo: 'CUPO_SIN_PROCESAR',
      // Menos horas de aviso = mas urgente, porque la ventana se cierra antes.
      severidad: c.horas_aviso < umbral * 2 ? SEVERIDAD.CRITICO : SEVERIDAD.ALTO,
      cupoId: c.id,
      especialidad: c.especialidad,
      servicioSalud: c.servicio_salud,
      horasDeAviso: c.horas_aviso,
      accionAutomatizable: true,
      accion: 'POST /api/procesar',
      detalle: `Cupo de ${c.especialidad} en ${c.servicio_salud} con ${c.horas_aviso} h de aviso, sin procesar.`,
    });
  }

  // 2. Compuerta humana abierta. n8n NO la resuelve: avisa y espera.
  if (estado.pendiente) {
    t.push({
      tipo: 'AUTORIZACION_PENDIENTE',
      severidad: SEVERIDAD.CRITICO,
      cupoId: estado.pendiente.cupoId,
      pacienteId: estado.pendiente.pacienteId,
      servicioSalud: estado.pendiente.servicioOrigen,
      accionAutomatizable: false,
      accion: 'REQUIERE_PERSONA',
      detalle:
        `El cupo ${estado.pendiente.cupoId} espera autorizacion para ${estado.pendiente.pacienteId} ` +
        `(lugar ${estado.pendiente.rango}, ${estado.pendiente.diasEspera} dias de espera). ` +
        'Ningun proceso automatico puede resolver esto.',
    });
  }

  // 3. Oferta viva esperando respuesta del paciente.
  if (estado.ofertaAbierta) {
    t.push({
      tipo: 'OFERTA_ABIERTA',
      severidad: SEVERIDAD.ALTO,
      cupoId: estado.ofertaAbierta.cupoId,
      pacienteId: estado.ofertaAbierta.pacienteId,
      accionAutomatizable: false,
      accion: 'ESPERAR_RESPUESTA_PACIENTE',
      detalle: `Oferta ${estado.ofertaAbierta.ofertaId} enviada; el cupo esta bloqueado hasta que expire.`,
    });
  }

  // 4. Capacidad que se pierde por avisarse tarde. No es accionable hoy, pero
  //    es exactamente el volumen que la confirmacion anticipada recuperaria, y
  //    por eso se reporta en vez de descartarse en silencio.
  const perdidos = estado.cupos.filter((c) => c.estado === 'LIBERADO' && c.horas_aviso < umbral).length;
  if (perdidos > 0) {
    t.push({
      tipo: 'CAPACIDAD_PERDIDA_POR_AVISO_TARDIO',
      severidad: SEVERIDAD.MEDIO,
      cantidad: perdidos,
      accionAutomatizable: false,
      accion: 'REVISAR_CONFIRMACION_ANTICIPADA',
      detalle:
        `${perdidos} cupos se liberaron con menos de ${umbral} h de aviso y no alcanzan a reasignarse. ` +
        (estado.confirmacionAnticipada?.activa
          ? estado.confirmacionAnticipada.explicacion
          : 'La confirmacion anticipada esta desactivada: activarla convertiria parte de estos en cupos recuperables.'),
    });
  }

  // 5. Redes emisoras con baja completitud. Este es el ticket que reemplaza al
  //    castigo individual: la tarea va al Servicio, no al paciente.
  const flojos = (equidad?.completitudPorServicio ?? []).filter((s) => s.tasaCompletitud < 0.7);
  for (const s of flojos) {
    t.push({
      tipo: 'COMPLETITUD_BAJA',
      severidad: SEVERIDAD.MEDIO,
      servicioSalud: s.servicio,
      tasaCompletitud: s.tasaCompletitud,
      accionAutomatizable: false,
      accion: 'TAREA_A_RED_EMISORA',
      detalle:
        `${s.servicio} emite ${Math.round(s.tasaCompletitud * 100)}% de interconsultas completas ` +
        `sobre ${s.emitidas} en espera. La tarea es del Servicio; el paciente no pierde su lugar.`,
    });
  }

  // 6. Veredicto regresivo. Escala solo, no se explica ni se matiza.
  if (equidad?.veredicto?.nivel === 'REGRESIVO') {
    t.push({
      tipo: 'EQUIDAD_REGRESIVA',
      severidad: SEVERIDAD.CRITICO,
      correlacion: equidad.correlacionMedianaVsBrecha,
      accionAutomatizable: false,
      accion: 'ESCALAR_A_COMITE',
      detalle: equidad.veredicto.texto,
    });
  }

  // Una severidad fuera de la tabla iria al final, nunca al medio: si se colara
  // como NaN el comparador diria "son iguales" y desordenaria tambien a los
  // demas tickets. Un ticket mal formado puede perderse su lugar; no puede
  // arrastrar a los criticos con el.
  const rango = (s) => RANGO_SEVERIDAD[s] ?? Number.MAX_SAFE_INTEGER;
  t.sort((a, b) => rango(a.severidad) - rango(b.severidad));

  // Reparto. Cada ticket sale con id estable, dueño, reserva y antiguedad. El
  // id estable es lo que permite que n8n deduplique en vez de avisar cinco
  // veces por el mismo cupo, y que una reserva sobreviva al barrido siguiente.
  const repartidos = t.map(repartir);
  const bandejas = panorama(repartidos);

  return {
    generadoEn: new Date().toISOString(),
    resumen: {
      total: repartidos.length,
      criticos: repartidos.filter((x) => x.severidad === SEVERIDAD.CRITICO).length,
      automatizables: repartidos.filter((x) => x.accionAutomatizable).length,
      requierenPersona: repartidos.filter((x) => !x.accionAutomatizable).length,
      cuposSinProcesar: sinProcesar.length,
      cuposConfirmados: estado.metricas.cuposConfirmados,
      sinTomar: bandejas.sinTomar,
      porEscalar: bandejas.porEscalar,
    },
    bandejas: bandejas.personas,
    tickets: repartidos,
  };
}

/**
 * Tickets de una sola persona.
 *
 * Es la vista que consume su bandeja en el panel y la que el agente usa para
 * dirigir el aviso a quien corresponde en vez de mandarlo a un canal general
 * donde se pierde.
 *
 * @param {object} estado
 * @param {object|null} equidad
 * @param {string} funcionarioId
 */
export function bandejaDe(estado, equidad, funcionarioId) {
  const todo = tickets(estado, equidad);
  const mios = todo.tickets.filter((x) => x.asignadoA?.id === funcionarioId || x.tomadoPor === funcionarioId);

  return {
    generadoEn: todo.generadoEn,
    funcionarioId,
    resumen: {
      total: mios.length,
      criticos: mios.filter((x) => x.severidad === SEVERIDAD.CRITICO).length,
      requierenPersona: mios.filter((x) => !x.accionAutomatizable).length,
      tomados: mios.filter((x) => x.tomadoPor === funcionarioId).length,
    },
    tickets: mios,
  };
}
