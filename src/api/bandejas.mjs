/**
 * Bandejas por persona: a quien le toca cada ticket.
 *
 * El sistema ya sabia detectar trabajo y sabia detenerse en la compuerta
 * humana. Lo que no sabia era *de quien* es cada caso. En un servicio real eso
 * no es un detalle de comodidad: un ticket sin dueño es un ticket que todos
 * suponen que esta viendo otro, y a las 19:00 de un viernes no lo vio nadie.
 *
 * Este modulo reparte. Nada mas que eso:
 *
 *   · asigna cada ticket a la persona que atiende ese Servicio de Salud
 *   · deja que alguien lo TOME, con reserva temporal, para que dos personas no
 *     trabajen el mismo caso
 *   · marca los que llevan demasiado tiempo sin dueño para que escalen
 *
 * LIMITE, y es el mismo de todo el sistema:
 *
 *   Repartir no es autorizar. Tomar un ticket no aprueba nada, no bloquea el
 *   cupo y no emite ninguna oferta. Solo declara "yo me hago cargo de mirar
 *   esto". La compuerta humana sigue intacta despues de la reserva.
 *
 * Por eso aqui no existe ninguna funcion que apruebe, y hay una prueba que
 * verifica que este modulo no exporte nada que lo parezca.
 */

import { createHash } from 'node:crypto';

import { CONFIG } from '../config.mjs';

/** Reservas vivas: ticketId -> { funcionarioId, expiraEn, tomadoEn }. */
const reservas = new Map();

/** Primera vez que se vio cada ticket, para medir cuanto lleva sin dueño. */
const vistos = new Map();

/**
 * Identificador estable de un ticket.
 *
 * Estable = el mismo caso produce el mismo id en dos barridos seguidos. Es lo
 * que permite que n8n deduplique y no avise cinco veces por el mismo cupo, y lo
 * que hace que una reserva sobreviva al siguiente sondeo.
 *
 * @param {object} ticket
 * @returns {string}
 */
export function idTicket(ticket) {
  const material = [ticket.tipo, ticket.cupoId ?? '', ticket.servicioSalud ?? '', ticket.tipo === 'CAPACIDAD_PERDIDA_POR_AVISO_TARDIO' ? '' : (ticket.pacienteId ?? '')].join('|');
  return `T-${createHash('sha256').update(material).digest('hex').slice(0, 10)}`;
}

/** Personas disponibles para operar, tal como vienen de la configuracion. */
export const funcionarios = () => CONFIG.funcionarios;

/** Busca una persona por su id. */
export const funcionario = (id) => CONFIG.funcionarios.find((f) => f.id === id) ?? null;

/**
 * Elige a quien le corresponde un ticket.
 *
 * El reparto es DETERMINISTA y explicable, no un round-robin que depende del
 * orden en que llegaron las cosas:
 *
 *  1. Solo compiten quienes atienden el Servicio de Salud del ticket. Un cupo
 *     de M. Norte no puede caerle a quien no opera M. Norte.
 *  2. Entre ellos gana quien tenga menos casos tomados en ese momento. Repartir
 *     por carga es la unica forma de que la bandeja no se apile en una persona.
 *  3. Si empatan, decide el hash del ticket. Es arbitrario pero reproducible:
 *     el mismo ticket cae siempre en la misma persona mientras la carga no
 *     cambie, asi que el agente no lo reasigna de un barrido a otro.
 *
 * Un ticket que no es de ningun Servicio en particular —una alerta de equidad,
 * por ejemplo— va a quienes cubren toda la red.
 *
 * @param {object} ticket
 * @returns {{id: string, nombre: string, rol: string} | null}
 */
export function destinatario(ticket) {
  const todos = funcionarios();
  if (todos.length === 0) return null;

  const delServicio = ticket.servicioSalud
    ? todos.filter((f) => f.serviciosSalud.includes(ticket.servicioSalud))
    : [];

  const cobertura = delServicio.length > 0
    ? delServicio
    : todos.filter((f) => f.serviciosSalud.length >= CONFIG.serviciosSalud.length);

  const elegibles = cobertura.length > 0 ? cobertura : todos;
  const carga = cargaPorFuncionario();
  const id = idTicket(ticket);
  const desempate = parseInt(id.slice(2, 8), 16);

  const ordenados = [...elegibles].sort((a, b) => {
    const porCarga = (carga.get(a.id) ?? 0) - (carga.get(b.id) ?? 0);
    if (porCarga !== 0) return porCarga;
    return a.id.localeCompare(b.id);
  });

  const minimo = carga.get(ordenados[0].id) ?? 0;
  const empatados = ordenados.filter((f) => (carga.get(f.id) ?? 0) === minimo);
  const elegido = empatados[desempate % empatados.length];

  return { id: elegido.id, nombre: elegido.nombre, rol: elegido.rol };
}

/** Casos tomados y no vencidos, por persona. */
function cargaPorFuncionario() {
  purgarVencidas();
  const carga = new Map(funcionarios().map((f) => [f.id, 0]));
  for (const r of reservas.values()) {
    carga.set(r.funcionarioId, (carga.get(r.funcionarioId) ?? 0) + 1);
  }
  return carga;
}

/** Elimina reservas expiradas. Una reserva vencida devuelve el caso a la bolsa. */
function purgarVencidas() {
  const ahora = Date.now();
  for (const [id, r] of reservas) {
    if (r.expiraEn <= ahora) reservas.delete(id);
  }
}

/**
 * Enriquece un ticket con su destinatario, su reserva y su antiguedad.
 *
 * Se llama en cada barrido. La primera vez que se ve un ticket se anota la
 * hora: es lo que despues permite decir "este caso critico lleva 12 minutos sin
 * que nadie lo tome" en vez de repetir la misma alerta indefinidamente.
 *
 * @param {object} ticket
 * @returns {object} el mismo ticket con id, asignadoA, reserva y minutosSinTomar
 */
export function repartir(ticket) {
  purgarVencidas();

  const id = idTicket(ticket);
  const ahora = Date.now();
  if (!vistos.has(id)) vistos.set(id, ahora);

  const reserva = reservas.get(id) ?? null;
  const asignado = reserva ? funcionario(reserva.funcionarioId) : destinatario(ticket);
  const minutosSinTomar = reserva ? 0 : Math.round((ahora - vistos.get(id)) / 60000);

  return {
    ...ticket,
    id,
    asignadoA: asignado ? { id: asignado.id, nombre: asignado.nombre, rol: asignado.rol } : null,
    // `tomadoPor` distingue lo asignado de lo aceptado. Un ticket asignado es
    // una propuesta de reparto; uno tomado tiene a alguien mirandolo ahora.
    tomadoPor: reserva?.funcionarioId ?? null,
    reservaExpiraEn: reserva?.expiraEn ?? null,
    minutosSinTomar,
    // Un critico sin dueño despues del umbral deja de ser un aviso a una
    // persona y pasa a ser un problema de la jefatura de turno.
    debeEscalar: !reserva && ticket.severidad === 'CRITICO' && minutosSinTomar >= CONFIG.minutosParaEscalarTicket,
  };
}

/**
 * Una persona se hace cargo de un ticket.
 *
 * NO aprueba, NO bloquea el cupo y NO emite oferta. Reserva el caso para que
 * dos funcionarios no trabajen el mismo, y nada mas. La reserva vence sola:
 * quien toma un caso y se va a almorzar no lo deja congelado.
 *
 * @param {string} ticketId
 * @param {string} funcionarioId
 * @returns {{ok: boolean, error?: string, reserva?: object}}
 */
export function tomar(ticketId, funcionarioId) {
  purgarVencidas();

  const persona = funcionario(funcionarioId);
  if (!persona) return { ok: false, error: 'FUNCIONARIO_DESCONOCIDO' };

  const actual = reservas.get(ticketId);
  if (actual && actual.funcionarioId !== funcionarioId) {
    return { ok: false, error: 'TICKET_YA_TOMADO', tomadoPor: actual.funcionarioId };
  }

  const reserva = {
    funcionarioId,
    tomadoEn: Date.now(),
    expiraEn: Date.now() + CONFIG.minutosReservaTicket * 60000,
  };
  reservas.set(ticketId, reserva);
  return { ok: true, reserva: { ticketId, ...reserva, nombre: persona.nombre } };
}

/**
 * Devuelve un ticket a la bolsa comun.
 *
 * @param {string} ticketId
 * @param {string} funcionarioId
 */
export function soltar(ticketId, funcionarioId) {
  const actual = reservas.get(ticketId);
  if (!actual) return { ok: true, liberado: false };
  if (actual.funcionarioId !== funcionarioId) return { ok: false, error: 'NO_ES_TU_TICKET' };
  reservas.delete(ticketId);
  return { ok: true, liberado: true };
}

/**
 * Fotografia del reparto, para la pestaña de bandejas y para el agente.
 *
 * @param {Array<object>} ticketsRepartidos  Salida de repartir() por ticket
 */
export function panorama(ticketsRepartidos) {
  const porPersona = new Map(
    funcionarios().map((f) => [
      f.id,
      { id: f.id, nombre: f.nombre, rol: f.rol, serviciosSalud: f.serviciosSalud, asignados: 0, tomados: 0, criticos: 0, requierenPersona: 0 },
    ]),
  );

  for (const t of ticketsRepartidos) {
    const fila = porPersona.get(t.asignadoA?.id);
    if (!fila) continue;
    fila.asignados += 1;
    if (t.tomadoPor === fila.id) fila.tomados += 1;
    if (t.severidad === 'CRITICO') fila.criticos += 1;
    if (!t.accionAutomatizable) fila.requierenPersona += 1;
  }

  return {
    personas: [...porPersona.values()],
    sinTomar: ticketsRepartidos.filter((t) => !t.tomadoPor).length,
    porEscalar: ticketsRepartidos.filter((t) => t.debeEscalar).length,
  };
}

/** Limpia el estado del reparto. Solo lo usan las pruebas y el reinicio. */
export function reiniciarReparto() {
  reservas.clear();
  vistos.clear();
}
