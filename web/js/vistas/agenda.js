/**
 * Agenda: el calendario por bloques horarios.
 *
 * Esta vista existe para poner juntas tres cifras que hoy nadie ve juntas:
 *
 *   cuanta capacidad hay programada en ese bloque
 *   cuantas personas tienen hora reservada en el
 *   cuantas personas declararon querer exactamente ese horario
 *
 * Un SOME ve hoy la primera y, con suerte, la segunda. La tercera no existe en
 * ninguna pantalla, y es la que convierte una anulacion de las 11:30 en una
 * reasignacion de treinta segundos en vez de en una busqueda.
 *
 * La cuarta cifra —la inasistencia prevista— no es del sistema: es la tasa
 * publicada de 15,28 % aplicada a las horas reservadas. Va aparte y etiquetada,
 * porque es una proyeccion y no un hecho de esta agenda.
 */

import { api } from '../api.js';
import { $, $$, anunciar, aviso, badge, card, esc, icono, kpi, n, pct1, progreso, recurso } from '../ui.js';

/** Filtros vivos de la vista. Sobreviven a un repintado del panel. */
let filtros = { dia: null, servicio: '', especialidad: '' };

/**
 * El calendario, guardado fuera del DOM.
 *
 * El panel repinta entero con cada evento del servidor. Sin esta cache, la
 * agenda volvia a "Cargando calendario…" varias veces por ronda y pedia
 * `/api/agenda` de nuevo cada vez.
 */
const agenda = recurso(async () => {
  const parametros = new URLSearchParams();
  if (filtros.dia) parametros.set('dia', filtros.dia);
  if (filtros.servicio) parametros.set('servicio', filtros.servicio);
  if (filtros.especialidad) parametros.set('especialidad', filtros.especialidad);
  return api(`/api/agenda?${parametros}`);
});

export function render(e, c, ctx) {
  c.innerHTML = `
    <div class="vista">
      <header class="vista-cabecera">
        <div>
          <h1>Agenda por bloques horarios</h1>
          <p>Bloques de <b>30 minutos</b>, la precisión que exige la normativa de agendamiento por
          tramos que este proyecto copia. Cada bloque declara su capacidad, cuántas personas tienen
          hora reservada y cuántas están en <b>cola de suplencia</b> esperando exactamente ese horario.</p>
        </div>
      </header>
      <div id="agendaCuerpo">
        ${agenda.listo ? '' : '<p class="vacio">Cargando calendario…</p>'}
      </div>
    </div>`;

  // Si ya hubo una carga, la vista aparece completa de inmediato y la peticion
  // nueva solo la reemplaza cuando llega. El aviso de carga se ve una vez, la
  // primera, que es cuando de verdad no hay nada que mostrar.
  if (agenda.listo) pintar($('#agendaCuerpo'), ctx);

  cargar(ctx);
}

async function cargar(ctx) {
  const destino = $('#agendaCuerpo');
  try {
    const nuevo = await agenda.refrescar();
    if (nuevo === null) return; // otra peticion la adelanto: pintar seria retroceder

    filtros.dia = nuevo.filtros.dia;
    pintar(destino, ctx);
  } catch (error) {
    // Un fallo de red no borra lo que ya se estaba mostrando: se avisa sin
    // dejar a quien opera con la pantalla en blanco.
    if (!destino) return;
    const mensaje = `No se pudo actualizar la agenda: ${esc(error.mensaje ?? error.message)}`;
    if (agenda.listo) anunciar(mensaje);
    else destino.innerHTML = `<p class="vacio">${mensaje}</p>`;
  }
}

function pintar(destino, ctx) {
  const r = agenda.valor.resumen;

  destino.innerHTML = `
    <div class="kpis">
      ${kpi(n(r.bloques), 'Bloques programados', `${agenda.valor.minutosPorBloque ?? 30} min cada uno · ${agenda.valor.dias.length} días`)}
      ${kpi(n(r.capacidad), 'Capacidad total', 'horas de atención programadas')}
      ${kpi(n(r.reservados), 'Personas con hora', `${pct1(r.ocupacion * 100)} % de ocupación`, true)}
      ${kpi(n(r.libres), 'Horas sin reservar', 'capacidad programada sin usar')}
      ${kpi(n(r.liberados), 'Cupos liberados', 'anulaciones que la bolsa puede recuperar')}
      ${kpi(n(r.enCola), 'En cola de suplencia', 'inscripciones activas por bloque', true)}
    </div>

    ${card(
      'Lo que la agenda oculta hoy',
      `<p class="nota">De las <b>${n(r.reservados)}</b> horas reservadas, la tasa oficial de inasistencia
      (<b>${pct1(r.tasaInasistencia * 100)} %</b>) proyecta <b>${n(r.inasistenciaPrevista)}</b> que no se
      presentarán. Una agenda al ${pct1(r.ocupacion * 100)} % de ocupación no es una agenda al
      ${pct1(r.ocupacion * 100)} % de <b>uso</b>, y esa diferencia es capacidad que ya está pagada.</p>
      <p class="fuente">Proyección, no resultado. Tasa derivada de 1.185.393 inasistencias sobre 7.757.359
      consultas programadas en los 29 Servicios de Salud (Universidad de Chile, 2022).</p>`,
      { icono: 'reloj' },
    )}

    <div class="rejilla g2">
      ${card('Calendario', calendarioHtml(), { icono: 'calendario', descripcion: 'Elige un día para abrir su rejilla horaria' })}
      ${card(`Rejilla del ${esc(filtros.dia ?? '—')}`, rejillaHtml(), { icono: 'reloj', descripcion: 'Una fila por bloque de 30 minutos' })}
    </div>

    ${card(`Cupos liberados del ${esc(filtros.dia ?? '—')}`, cuposHtml(), { icono: 'bandeja' })}`;

  conectar(destino, ctx);
}

// ── Calendario ───────────────────────────────────────────────────────────────

function calendarioHtml() {
  const filtroHtml = `
    <div class="filas" style="margin-bottom:.75rem">
      <label class="campo" style="flex:1;min-width:160px">Servicio de Salud
        <select id="filtroServicio">
          <option value="">Todos</option>
          ${agenda.valor.serviciosSalud.map((s) => `<option ${s === filtros.servicio ? 'selected' : ''}>${esc(s)}</option>`).join('')}
        </select>
      </label>
      <label class="campo" style="flex:1;min-width:160px">Especialidad
        <select id="filtroEspecialidad">
          <option value="">Todas</option>
          ${agenda.valor.especialidades.map((s) => `<option ${s === filtros.especialidad ? 'selected' : ''}>${esc(s)}</option>`).join('')}
        </select>
      </label>
    </div>`;

  if (agenda.valor.dias.length === 0) return `${filtroHtml}<p class="vacio">Sin bloques para este filtro.</p>`;

  return `${filtroHtml}
    <div class="calendario">
      ${agenda.valor.dias
        .map((d) => {
          const fecha = new Date(d.inicio);
          const nombreDia = fecha.toLocaleDateString('es-CL', { weekday: 'short' });
          return `
          <button type="button" class="dia" data-dia="${esc(d.dia)}" aria-pressed="${d.dia === filtros.dia}">
            <span class="dia-nombre">${esc(nombreDia)}</span>
            <span class="dia-num">${fecha.getDate()}</span>
            ${progreso(d.ocupacion * 100, `${pct1(d.ocupacion * 100)} % de ocupación`)}
            <span class="dia-cifras">
              <span title="personas con hora reservada">${icono('personas')}${n(d.reservados)}</span>
              ${d.liberados > 0 ? `<span class="t-gate" title="cupos liberados">${icono('chispa')}${n(d.liberados)}</span>` : ''}
            </span>
            ${d.enCola > 0 ? `<span class="dia-cola" title="en cola de suplencia">${n(d.enCola)} en cola</span>` : ''}
          </button>`;
        })
        .join('')}
    </div>`;
}

// ── Rejilla horaria del dia ──────────────────────────────────────────────────

function rejillaHtml() {
  if (agenda.valor.rejilla.length === 0) return '<p class="vacio">Sin bloques ese día para este filtro.</p>';

  return `
    <div class="tabla-envoltorio scroll">
      <table>
        <thead>
          <tr>
            <th scope="col">Bloque</th>
            <th scope="col">Capacidad</th>
            <th scope="col">Con hora</th>
            <th scope="col">Libres</th>
            <th scope="col">Liberados</th>
            <th scope="col">En cola</th>
          </tr>
        </thead>
        <tbody>
          ${agenda.valor.rejilla
            .map(
              (h) => `
            <tr class="${h.liberados.length > 0 ? 'bloque-liberado' : ''}">
              <th scope="row" class="mono">${esc(h.etiqueta)}
                <small class="apagado" style="display:block;font-weight:400">${esc(h.especialidades.slice(0, 2).join(', '))}${
                  h.especialidades.length > 2 ? ` +${h.especialidades.length - 2}` : ''
                }</small>
              </th>
              <td class="tabular">${n(h.capacidad)}</td>
              <td class="tabular">${n(h.reservados)}</td>
              <td class="tabular">${h.libres > 0 ? badge(n(h.libres), 'ok') : '0'}</td>
              <td class="tabular">${h.liberados.length > 0 ? badge(n(h.liberados.length), 'warning') : '—'}</td>
              <td class="tabular">${h.enCola > 0 ? `<b>${n(h.enCola)}</b>` : '—'}</td>
            </tr>`,
            )
            .join('')}
        </tbody>
      </table>
    </div>
    <p class="fuente" style="margin-top:.75rem">"En cola" son personas de la misma especialidad y Servicio que
    declararon poder asistir en esa franja. El orden en que se les ofrece un cupo <b>no</b> es el de esta
    columna: lo fija el motor determinista por prioridad institucional y antigüedad.</p>`;
}

// ── Cupos del dia ────────────────────────────────────────────────────────────

function cuposHtml() {
  if (agenda.valor.cuposDelDia.length === 0) return '<p class="vacio">Ningún cupo se liberó ese día.</p>';

  return `
    <div class="tabla-envoltorio scroll">
      <table>
        <thead>
          <tr>
            <th scope="col">Cupo</th><th scope="col">Hora</th><th scope="col">Especialidad</th>
            <th scope="col">Servicio</th><th scope="col">Aviso</th><th scope="col">Estado</th>
          </tr>
        </thead>
        <tbody>
          ${agenda.valor.cuposDelDia
            .map(
              (c) => `
            <tr>
              <th scope="row" class="mono">${esc(c.id)}</th>
              <td class="mono">${esc(c.etiqueta ?? '—')}</td>
              <td>${esc(c.especialidad)}</td>
              <td>${esc(c.servicio_salud)}</td>
              <td class="tabular">${n(c.horas_aviso)} h</td>
              <td><span class="estado e-${esc(c.estado)}">${esc(c.estado)}</span></td>
            </tr>`,
            )
            .join('')}
        </tbody>
      </table>
    </div>`;
}

// ── Interaccion ──────────────────────────────────────────────────────────────

function conectar(destino, ctx) {
  for (const boton of $$('[data-dia]', destino)) {
    boton.onclick = () => {
      filtros.dia = boton.dataset.dia;
      anunciar('Día ' + filtros.dia);
      cargar(ctx);
    };
  }

  const servicio = $('#filtroServicio', destino);
  const especialidad = $('#filtroEspecialidad', destino);

  if (servicio) {
    servicio.onchange = () => {
      filtros.servicio = servicio.value;
      cargar(ctx);
    };
  }
  if (especialidad) {
    especialidad.onchange = () => {
      filtros.especialidad = especialidad.value;
      // Un filtro puede dejar el día elegido sin bloques; el backend reelige.
      filtros.dia = null;
      cargar(ctx);
    };
  }

  if (agenda.valor.resumen.liberados === 0) {
    aviso('info', 'Sin cupos liberados', 'Reinicia la ronda para generar una nueva agenda con anulaciones.');
  }
}
