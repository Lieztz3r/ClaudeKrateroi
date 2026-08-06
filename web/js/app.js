/**
 * Armado del panel: registro de modulos, cabecera, navegacion y tiempo real.
 *
 * Escalable por diseño: agregar una seccion es una entrada en `MODULOS` y nada
 * mas — la navegacion, los contadores, el `aria` y el teclado se derivan de esa
 * lista. Es la misma idea del registro de pestañas original, ahora sobre la
 * maqueta de aplicacion (cabecera + lateral) que aporta CUPO-K.
 */

import { api, conectarEventos, fijarFuncionario, funcionarioActivo, funcionarioGuardado } from './api.js';
import { $, $$, anunciar, aviso, esc, icono, iniciales, n } from './ui.js';

import * as operacion from './vistas/operacion.js';
import * as traza from './vistas/traza.js';
import * as agenda from './vistas/agenda.js';
import * as bandeja from './vistas/bandeja.js';
import * as panorama from './vistas/panorama.js';
import * as equidad from './vistas/equidad.js';
import * as impacto from './vistas/impacto.js';
import * as auditoria from './vistas/auditoria.js';
import * as debug from './vistas/debug.js';

/** Registro de modulos. Una entrada aqui basta para que exista la sección. */
const MODULOS = [
  {
    id: 'operacion',
    nombre: 'Bandeja de operación',
    descripcion: 'Procesar cupos liberados',
    icono: 'bandeja',
    render: operacion.render,
    cuenta: (e) => e.cupos.filter((c) => c.estado === 'EN_BOLSA' || c.estado === 'LIBERADO').length,
  },
  {
    id: 'traza',
    nombre: 'Traza del agente',
    descripcion: 'Input, herramientas, output',
    icono: 'chispa',
    render: traza.render,
    cuenta: (e) => e.traza?.llamadas.length || null,
  },
  {
    id: 'agenda',
    nombre: 'Agenda',
    descripcion: 'Calendario y cola por bloque',
    icono: 'calendario',
    render: agenda.render,
    cuenta: (e) => e.agenda?.liberados || null,
  },
  {
    id: 'bandeja',
    nombre: 'Mis tickets',
    descripcion: 'Reparto del agente vigía',
    icono: 'personas',
    render: bandeja.render,
    cuenta: () => contadorBandeja,
  },
  {
    id: 'panorama',
    nombre: 'Panorama',
    descripcion: 'Cifras oficiales Glosa 06',
    icono: 'panorama',
    render: panorama.render,
  },
  {
    id: 'equidad',
    nombre: 'Equidad',
    descripcion: 'Auditoría del reparto',
    icono: 'equidad',
    render: equidad.render,
  },
  {
    id: 'impacto',
    nombre: 'Impacto',
    descripcion: 'Dinero, tiempo y acceso',
    icono: 'impacto',
    render: impacto.render,
  },
  {
    id: 'auditoria',
    nombre: 'Auditoría',
    descripcion: 'Registro append-only',
    icono: 'auditoria',
    render: auditoria.render,
    cuenta: (e) => e.metricas.eventosAuditoria || null,
  },
  {
    id: 'debug',
    nombre: 'Cuarto de máquinas',
    descripcion: 'Calibración del escenario',
    icono: 'debug',
    render: debug.render,
    soloAdmin: true,
  },
];

/** Recorrido del cupo. La compuerta humana va marcada en otro color. */
const PASOS = [
  { t: 'Cupo liberado', d: 'capacidad' },
  { t: 'Orden', d: 'motor determinista' },
  { t: 'Propuesta', d: 'emparejamiento' },
  { t: 'Autorización', d: 'persona funcionaria', humano: true },
  { t: 'Oferta', d: 'backend, transacción' },
  { t: 'Respuesta', d: 'barreras' },
  { t: 'Preconsulta', d: 'preconsulta' },
];

let E = null;
let activo = 'operacion';
let vista = 'admin';
let contadorBandeja = null;

const visibles = () => MODULOS.filter((m) => !m.soloAdmin || vista === 'admin');

const ctx = {
  repintar: (estado) => pintar(estado ?? E),
  repintarSilencioso: (estado) => {
    E = estado ?? E;
    pintarFlujo(E);
    pintarContadores(E);
  },
  ir: (id) => activar(id),
};

// ── Navegacion ───────────────────────────────────────────────────────────────

function montarNavegacion() {
  const lista = visibles();
  if (!lista.some((m) => m.id === activo)) activo = lista[0].id;

  $('#navegacion').innerHTML = lista
    .map(
      (m) => `<li>
        <button type="button" class="nav-item" data-modulo="${m.id}" ${m.id === activo ? 'aria-current="page"' : ''}>
          ${icono(m.icono)}
          <span class="etiqueta">
            <span>${esc(m.nombre)}</span>
            <small>${esc(m.descripcion)}</small>
          </span>
          <span class="cuenta" id="cuenta-${m.id}" hidden></span>
        </button>
      </li>`,
    )
    .join('');

  const botones = $$('[data-modulo]');
  botones.forEach((b, i) => {
    b.onclick = () => activar(b.dataset.modulo);
    // Flechas, Inicio y Fin: navegacion estandar de lista.
    b.onkeydown = (ev) => {
      const salto = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[ev.key];
      let destino = null;
      if (salto) destino = (i + salto + botones.length) % botones.length;
      else if (ev.key === 'Home') destino = 0;
      else if (ev.key === 'End') destino = botones.length - 1;
      if (destino === null) return;
      ev.preventDefault();
      botones[destino].focus();
      activar(botones[destino].dataset.modulo);
    };
  });
}

function activar(id) {
  const modulo = visibles().find((m) => m.id === id);
  if (!modulo) return;

  activo = id;
  // La sección vive en el hash: recargar mantiene donde estabas y se puede
  // enlazar directo a la compuerta desde un aviso del agente.
  if (location.hash.slice(1) !== id) history.replaceState(null, '', '#' + id);
  for (const b of $$('[data-modulo]')) {
    if (b.dataset.modulo === id) b.setAttribute('aria-current', 'page');
    else b.removeAttribute('aria-current');
  }

  const principal = $('#principal');
  principal.innerHTML = '';
  if (E) modulo.render(E, principal, ctx);
  anunciar('Sección ' + modulo.nombre);
}

// ── Pintado ──────────────────────────────────────────────────────────────────

function etapaActual(e) {
  if (e.pendiente) return 3;
  if (e.ofertaAbierta) return 5;
  if (e.ultimaLectura) return 6;
  return 0;
}

function pintarFlujo(e) {
  const ahora = etapaActual(e);
  $('#flujo').innerHTML = PASOS.map(
    (p, i) => `
    <div class="paso ${i === ahora ? 'on' : i < ahora ? 'hecho' : ''} ${p.humano ? 'humano' : ''}">
      <span class="n">${i + 1}</span><b>${esc(p.t)}</b>
      <span class="apagado">${esc(p.d)}</span>
    </div>`,
  ).join('');
}

function pintarContadores(e) {
  for (const m of MODULOS) {
    const el = $('#cuenta-' + m.id);
    if (!el) continue;
    const v = m.cuenta ? m.cuenta(e) : null;
    el.hidden = !v;
    if (v) el.textContent = n(v);
  }
}

function pintar(e) {
  E = e;

  $('#marcaSub').textContent = `${e.region} · ${e.calibracion.serviciosSalud.length} Servicios de Salud`;
  $('#badgeCorte').textContent = `corte ${e.fuente.fechaCorte}`;

  const modo = $('#badgeModo');
  modo.className = 'badge ' + (e.modo === 'MOCK' ? 'badge-warning' : 'badge-ok');
  modo.lastElementChild.textContent = e.modo === 'MOCK' ? 'MOCK · sin red' : e.modo + ' · ' + e.modelo;

  pintarFlujo(e);
  montarNavegacion();
  pintarContadores(e);
  pintarPersona(e);

  const modulo = visibles().find((m) => m.id === activo) ?? visibles()[0];
  const principal = $('#principal');
  principal.innerHTML = '';
  modulo.render(e, principal, ctx);

  $('#pie').innerHTML =
    `Personas <b>100 % sintéticas</b>; distribuciones, volúmenes y medianas <b>oficiales</b>. ` +
    `${esc(e.fuente.fuente)} — ${esc(e.fuente.organismo)}. ` +
    `Sistemas: ${e.fuente.sistemas.map(esc).join(', ')}. ` +
    `PDF <span class="mono">${esc(e.fuente.sha256Pdf.slice(0, 20))}…</span> · ` +
    `<a href="${esc(e.fuente.url)}" target="_blank" rel="noopener noreferrer">fuente oficial</a><br>` +
    `Prototipo de laboratorio: la identidad del funcionario se declara, no se autentica; sin TLS y con ` +
    `auditoría en memoria. No apto para producción ni para datos reales.`;
}

// ── Perfil de quien opera ────────────────────────────────────────────────────

function pintarPersona(e) {
  const yo = e.funcionarios.find((f) => f.id === funcionarioActivo()) ?? e.funcionarios[0];
  if (yo && yo.id !== funcionarioActivo()) fijarFuncionario(yo.id);

  $('#personaIniciales').textContent = iniciales(yo?.nombre ?? '');
  $('#personaNombre').innerHTML = `<span style="display:block;font-size:.75rem;font-weight:500">${esc(
    (yo?.nombre ?? '—').split('·').pop().trim(),
  )}</span><span style="display:block;font-size:.6875rem" class="apagado">${esc(
    vista === 'admin' ? 'Administrador / ingeniero' : 'Clínico / administrativo',
  )}</span>`;

  $('#menuPersona').innerHTML = `
    <p class="rotulo">Perfil activo</p>
    ${e.funcionarios
      .map(
        (f) => `<button type="button" role="menuitemradio" data-persona="${esc(f.id)}"
          aria-checked="${f.id === yo?.id}">
          ${esc(f.nombre)}
          <small>${esc(f.serviciosSalud.length > 2 ? `${f.serviciosSalud.length} Servicios de Salud` : f.serviciosSalud.join(', '))}</small>
        </button>`,
      )
      .join('')}
    <hr>
    <p class="rotulo">Vista</p>
    <button type="button" role="menuitemradio" data-vista="clinico" aria-checked="${vista === 'clinico'}">
      Clínico / administrativo <small>Opera cupos y lee impacto</small>
    </button>
    <button type="button" role="menuitemradio" data-vista="admin" aria-checked="${vista === 'admin'}">
      Administrador / ingeniero <small>Acceso al cuarto de máquinas</small>
    </button>`;

  for (const b of $$('[data-persona]')) {
    b.onclick = () => {
      fijarFuncionario(b.dataset.persona);
      cerrarMenu();
      pintar(E);
      aviso('info', 'Perfil cambiado', 'La bandeja y las autorizaciones quedan a nombre de este perfil.');
      refrescarContadorBandeja();
    };
  }

  for (const b of $$('[data-vista]')) {
    b.onclick = () => {
      vista = b.dataset.vista;
      try {
        localStorage.setItem('dle-vista', vista);
      } catch {
        /* sin almacenamiento: la vista no se recuerda entre sesiones */
      }
      cerrarMenu();
      pintar(E);
    };
  }
}

const cerrarMenu = () => {
  $('#menuPersona').hidden = true;
  $('#btnPersona').setAttribute('aria-expanded', 'false');
};

// ── Tiempo real ──────────────────────────────────────────────────────────────

let temporizador = null;

/**
 * Refresca el estado tras un evento del servidor.
 *
 * Con retardo corto y agrupado: un barrido del agente puede publicar varios
 * eventos seguidos y no tiene sentido pedir el estado una vez por cada uno.
 */
function refrescar() {
  clearTimeout(temporizador);
  temporizador = setTimeout(async () => {
    try {
      pintar(await api('/api/estado'));
      refrescarContadorBandeja();
    } catch {
      /* el reintento llega con el evento siguiente */
    }
  }, 350);
}

/** Contador de la bandeja propia, para el numerito de la navegacion. */
async function refrescarContadorBandeja() {
  try {
    const yo = funcionarioActivo();
    if (!yo) return;
    const r = await api(`/api/bandeja?funcionario=${encodeURIComponent(yo)}`);
    contadorBandeja = r.resumen.total || null;
    if (E) pintarContadores(E);
  } catch {
    contadorBandeja = null;
  }
}

function conectar() {
  const insignia = $('#badgeVivo');

  conectarEventos(
    (evento) => {
      if (evento.tipo === 'COMPUERTA_ABIERTA') {
        aviso('aviso', `Compuerta abierta · ${evento.cupoId}`, 'Un cupo espera autorización humana. Ningún proceso automático puede resolverlo.');
      }
      if (evento.tipo === 'EQUIDAD_AUDITADA' && evento.veredicto === 'REGRESIVO') {
        aviso('error', 'Veredicto de equidad REGRESIVO', 'Escala a comité: el reparto perjudica a quien ya estaba peor.');
      }
      refrescar();
    },
    (vivo) => {
      insignia.className = 'badge ' + (vivo ? 'badge-ok' : 'badge-outline');
      insignia.lastElementChild.textContent = vivo ? 'en vivo' : 'sin conexión';
    },
  );
}

// ── Arranque ─────────────────────────────────────────────────────────────────

function iniciarTema() {
  try {
    const guardado = localStorage.getItem('dle-tema');
    if (guardado) document.documentElement.dataset.theme = guardado;
    const v = localStorage.getItem('dle-vista');
    if (v === 'clinico' || v === 'admin') vista = v;
  } catch {
    /* sin almacenamiento: se usa el tema del sistema */
  }

  $('#btnTema').onclick = () => {
    const actual = document.documentElement.dataset.theme;
    const oscuro = actual
      ? actual === 'dark'
      : window.matchMedia('(prefers-color-scheme: dark)').matches;
    const nuevo = oscuro ? 'light' : 'dark';
    document.documentElement.dataset.theme = nuevo;
    try {
      localStorage.setItem('dle-tema', nuevo);
    } catch {
      /* idem */
    }
  };
}

function iniciarCabecera() {
  $('#btnPersona').onclick = () => {
    const panel = $('#menuPersona');
    const abierto = !panel.hidden;
    panel.hidden = abierto;
    $('#btnPersona').setAttribute('aria-expanded', String(!abierto));
  };

  document.addEventListener('click', (ev) => {
    if (!ev.target.closest('.menu')) cerrarMenu();
  });
  document.addEventListener('keydown', (ev) => {
    if (ev.key === 'Escape') cerrarMenu();
  });

  $('#btnLote').onclick = async (ev) => {
    const b = ev.currentTarget;
    b.disabled = true;
    b.textContent = 'Procesando…';
    try {
      pintar(await api('/api/procesar-todo', {}));
      aviso('ok', 'Lote procesado', 'Ronda completa con la política de autorización fija, declarada como tal en la auditoría.');
      anunciar('Lote procesado');
    } catch (error) {
      aviso('error', 'No se pudo procesar el lote', error.mensaje ?? error.message);
    } finally {
      b.disabled = false;
      b.textContent = 'Procesar lote';
    }
  };

  $('#btnReiniciar').onclick = async () => {
    pintar(await api('/api/reiniciar', {}));
    aviso('info', 'Ronda reiniciada', 'Cohorte y cupos regenerados con la misma calibración oficial.');
    anunciar('Ronda reiniciada');
  };
}

async function arrancar() {
  iniciarTema();
  iniciarCabecera();

  const seccion = location.hash.slice(1);
  if (MODULOS.some((m) => m.id === seccion)) activo = seccion;
  window.addEventListener('hashchange', () => {
    const id = location.hash.slice(1);
    if (id && id !== activo) activar(id);
  });

  const guardado = funcionarioGuardado();
  if (guardado) fijarFuncionario(guardado);

  try {
    const estado = await api('/api/estado');
    if (!funcionarioActivo() && estado.funcionarios[0]) fijarFuncionario(estado.funcionarios[0].id);
    pintar(estado);
    conectar();
    refrescarContadorBandeja();
  } catch (error) {
    $('#principal').innerHTML = `<div class="vista"><div class="alerta alerta-destructive">
      <span class="icono">${icono('alerta')}</span>
      <div>
        <strong>No se pudo contactar al servidor</strong>
        <p>${esc(error.mensaje ?? error.message)}. Ejecuta <span class="mono">npm run panel</span> y recarga.</p>
      </div></div></div>`;
  }
}

arrancar();
