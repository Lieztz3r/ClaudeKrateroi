/**
 * Bandeja de operacion: la cola a la izquierda, la decision a la derecha.
 *
 * Es el modulo donde el sistema se detiene. Todo lo que aparece a la derecha es
 * una PROPUESTA: nada se bloqueo ni se oferto todavia. El backend ejecuta el
 * efecto recien cuando una persona autoriza, en una transaccion y contra la
 * misma huella de evidencia que se muestra en pantalla.
 *
 * Una diferencia deliberada con cualquier bandeja comercial: aqui no hay
 * nombres ni RUT. El candidato se identifica por su codigo interno porque al
 * panel —igual que al modelo— no le llega ningun dato personal. No es una
 * limitacion de la demo: es como tiene que verse un sistema que minimiza datos.
 */

import { api, funcionarioActivo } from '../api.js';
import {
  $, $$, activarTablas, anunciar, aviso, badge, card, dialogo, esc, etiquetaHoras,
  hora, icono, kpi, n, progreso, vacio,
} from '../ui.js';
import { embudo } from '../graficos.js';

/** Motivos de rechazo. Quedan en la auditoria junto al revisor que los declaro. */
const MOTIVOS_RECHAZO = [
  'Ficha clínica incompleta para esta prestación',
  'Paciente ya atendido en otro recinto',
  'Contraindicación clínica registrada',
  'Datos de contacto no válidos',
  'La prestación no corresponde a la especialidad del cupo',
  'Prefiero revisar al siguiente candidato del orden',
];

const SUGERENCIAS = [
  'Sí podría ir, pero mi hija es la que me lleva y no sé si mañana trabaja.',
  'Puedo después de las once, porque antes tengo diálisis.',
  'No tengo cómo llegar tan temprano, vivo lejos del recinto.',
  'Ya me operaron en otro lado el mes pasado.',
  'Sí, puedo ir sin problema.',
];

/** Estado local de la vista: filtro y cupo seleccionado. */
const local = { filtro: 'todos', seleccion: null };

const FILTROS = [
  { id: 'todos', texto: 'Todos' },
  { id: 'urgentes', texto: 'Urgentes' },
  { id: 'bolsa', texto: 'En bolsa' },
  { id: 'confirmados', texto: 'Recuperados' },
];

function filtrar(cupos, filtro) {
  if (filtro === 'urgentes') return cupos.filter((c) => c.estado !== 'CONFIRMADO' && c.horas_aviso < 24);
  if (filtro === 'bolsa') return cupos.filter((c) => c.estado === 'EN_BOLSA' || c.estado === 'BLOQUEADO');
  if (filtro === 'confirmados') return cupos.filter((c) => c.estado === 'CONFIRMADO');
  return cupos;
}

export function render(e, c, ctx) {
  const repintar = ctx.repintar;
  const m = e.metricas;

  // Con una compuerta abierta la seleccion la manda el backend: mostrar otro
  // cupo mientras hay una decision esperando seria invitar a decidir a ciegas.
  if (e.pendiente) local.seleccion = e.pendiente.cupoId;
  else if (e.ofertaAbierta) local.seleccion = e.ofertaAbierta.cupoId;

  const lista = filtrar(e.cupos, local.filtro);
  if (!lista.some((x) => x.id === local.seleccion)) local.seleccion = lista[0]?.id ?? null;
  const cupo = e.cupos.find((x) => x.id === local.seleccion) ?? null;

  c.innerHTML = `
    <div class="vista" style="padding-bottom:0">
      <div class="kpis">
        ${kpi(n(m.cuposConfirmados), 'Cupos recuperados', 'confirmados por el paciente', true)}
        ${kpi(n(m.cuposRecuperables), 'Recuperables en la ronda', `de ${n(m.cuposLiberados)} liberados`)}
        ${kpi(n(m.aprobacionesConcedidas), 'Autorizaciones humanas', 'cada una con revisor y huella')}
        ${kpi(n(m.ofertasNoAceptadas), 'Ofertas que no prosperaron', 'nadie perdió su lugar')}
      </div>
    </div>

    <div class="bandeja">
      <section class="cola" aria-label="Cupos de la ronda">
        <div class="cola-cabecera">
          <div class="titulo">
            <h2>Cupos liberados</h2>
            <span class="mono tabular apagado" style="font-size:.75rem">${lista.length} de ${e.cupos.length}</span>
          </div>
          <div class="segmentado" role="group" aria-label="Filtros rápidos">
            ${FILTROS.map(
              (f) => `<button type="button" data-filtro="${f.id}" aria-pressed="${f.id === local.filtro}">${esc(f.texto)}</button>`,
            ).join('')}
          </div>
        </div>
        <div class="cola-lista" id="colaLista"></div>
      </section>

      <section class="decision" aria-label="Panel de decisión">
        <div class="decision-scroll" id="zonaDecision"></div>
        <div id="zonaAcciones"></div>
      </section>
    </div>

    <div class="vista">
      <div class="rejilla g2">
        ${card(
          'De cupo liberado a cupo recuperado',
          `${embudo('embudo', [
            { etiqueta: 'Liberados', valor: m.cuposLiberados },
            { etiqueta: 'Recuperables', valor: m.cuposRecuperables },
            { etiqueta: 'Confirmados', valor: m.cuposConfirmados },
          ])}
          <p class="nota">La caída entre <b>liberados</b> y <b>recuperables</b> es capacidad que se avisó
          demasiado tarde: es exactamente lo que la confirmación anticipada recuperaría.</p>`,
          { icono: 'impacto' },
        )}
        ${card(
          'Bitácora de la ronda',
          `<div class="scroll"><ul class="bitacora" id="bitacora"></ul></div>`,
          { icono: 'auditoria' },
        )}
      </div>
    </div>`;

  pintarLista(lista, e, repintar);
  pintarDecision(e, repintar);

  $('#bitacora').innerHTML =
    e.bitacora
      .map(
        (l) => `<li><time>${esc(hora(l.ts))}</time><span class="t-${esc(l.tono)}">${esc(l.texto)}</span></li>`,
      )
      .join('') || '<li class="vacio">Sin actividad todavía.</li>';

  for (const b of $$('[data-filtro]', c)) {
    b.onclick = () => {
      local.filtro = b.dataset.filtro;
      render(e, c, ctx);
    };
  }

  activarTablas(c);
}

function pintarLista(lista, e, repintar) {
  const destino = $('#colaLista');
  if (lista.length === 0) {
    destino.innerHTML = `<div style="padding:1rem">${vacio(
      'Nada con este filtro',
      'Cambia el filtro o espera a que el agente publique un cupo nuevo en la bolsa.',
    )}</div>`;
    return;
  }

  destino.innerHTML = `<ul>${lista
    .slice(0, 120)
    .map((x) => {
      const activo = x.id === local.seleccion;
      return `<li>
        <button type="button" class="item-cupo" data-cupo="${esc(x.id)}" aria-current="${activo}">
          <span class="marcador" aria-hidden="true"></span>
          <span class="cuerpo">
            <span class="linea">
              <span class="codigo">${esc(x.id)}</span>
              <span class="estado e-${esc(x.estado)}">${esc(x.estado)}</span>
            </span>
            <span class="titulo">${esc(x.especialidad)}</span>
            <span class="sub">${esc(x.servicio_salud)}</span>
            ${etiquetaHoras(x.horas_aviso)}
          </span>
          ${icono('chevron', 'icono apagado')}
        </button>
      </li>`;
    })
    .join('')}</ul>`;

  for (const b of $$('[data-cupo]', destino)) {
    b.onclick = () => {
      local.seleccion = b.dataset.cupo;
      repintar();
    };
  }

  // Cuando el backend abre una compuerta, el cupo en cuestion puede estar veinte
  // filas mas abajo. Traerlo a la vista evita la sensacion de que el panel de la
  // derecha muestra algo que no tiene que ver con lo que se ve a la izquierda.
  const activo = $('[aria-current="true"]', destino);
  activo?.scrollIntoView({ block: 'nearest' });
}

// ── Panel de decision ────────────────────────────────────────────────────────

function pintarDecision(e, repintar) {
  const zona = $('#zonaDecision');
  const acciones = $('#zonaAcciones');
  acciones.innerHTML = '';

  if (e.pendiente) return compuerta(e, zona, acciones, repintar);
  if (e.ofertaAbierta) return oferta(e, zona, repintar);
  return reposo(e, zona, repintar);
}

/** Paso 4: la compuerta humana. Lo unico que produce un efecto sensible. */
function compuerta(e, zona, acciones, repintar) {
  const p = e.pendiente;
  const cupo = e.cupos.find((x) => x.id === p.cupoId);
  const servicio = e.calibracion.serviciosSalud.find((s) => s.nombre === p.servicioOrigen);
  const mediana = servicio?.medianaOficialDias ?? null;
  const preparado = p.pasaporte.items.filter((i) => i.ok).length;
  const total = p.pasaporte.items.length;

  zona.innerHTML = `
    <header class="vista-cabecera">
      <div>
        <div class="filas">
          <h1 class="mono">${esc(p.cupoId)}</h1>
          ${badge(p.especialidad, 'secondary')}
        </div>
        <p>${esc(p.servicioCupo)} · ${esc(cupo?.causa ?? 'causa no registrada')}</p>
      </div>
      ${cupo ? etiquetaHoras(cupo.horas_aviso) : ''}
    </header>

    ${
      cupo && cupo.horas_aviso < 24
        ? `<div class="alerta alerta-destructive">
            <span class="icono">${icono('alerta')}</span>
            <div>
              <strong>Ventana de contacto crítica</strong>
              <p>Quedan menos de 24 horas de aviso. Si no se autoriza en esta sesión, el cupo se pierde
              y la hora de especialista queda ociosa.</p>
            </div>
          </div>`
        : ''
    }

    ${card(
      'Contexto del cupo',
      `<dl class="campos">
        <div><dt>Servicio del cupo</dt><dd>${esc(p.servicioCupo)}</dd></div>
        <div><dt>Especialidad</dt><dd>${esc(p.especialidad)}</dd></div>
        <div><dt>Motivo de liberación</dt><dd>${esc(cupo?.causa ?? '—')}</dd></div>
        <div><dt>Horas de aviso</dt><dd class="tabular">${n(cupo?.horas_aviso ?? 0)} h</dd></div>
      </dl>`,
      { icono: 'recinto' },
    )}

    ${card(
      'Candidato propuesto por el motor determinista',
      `<div class="candidato-cabeza">
        <span class="avatar">${icono('personas')}</span>
        <div style="min-width:0">
          <p class="mono" style="font-weight:600;font-size:1rem">${esc(p.pacienteId)}</p>
          <p class="apagado" style="font-size:.75rem">Identificador interno · el panel no muestra datos personales</p>
        </div>
        <span style="margin-left:auto" class="filas">
          ${badge(`Lugar ${p.rango} del orden`, 'outline')}
          ${badge(`Prioridad ${p.prioridad}`, p.prioridad === 'URGENTE' || p.prioridad === 'ALTA' ? 'warning' : 'secondary')}
        </span>
      </div>

      <hr class="separador">

      <div class="metricas-candidato">
        <div>
          <p class="rotulo">Días de espera</p>
          <p class="valor">${n(p.diasEspera)}</p>
          <p class="pie">${mediana ? `Mediana oficial de ${esc(p.servicioOrigen)}: ${n(mediana)} días` : 'Sin mediana oficial de referencia'}</p>
        </div>
        <div>
          <p class="rotulo">Servicio de origen</p>
          <p class="valor" style="font-size:1rem;line-height:1.3">${esc(p.servicioOrigen)}</p>
          <p class="pie">${icono('lugar')} bolsa por Servicio</p>
        </div>
        <div>
          <p class="rotulo">Pasaporte de preparación</p>
          <p class="valor">${preparado}<span class="apagado" style="font-size:.875rem">/${total}</span></p>
          ${progreso((preparado / total) * 100, 'Ítems de preparación cumplidos')}
        </div>
      </div>

      <div class="filas">
        ${badge(p.pasaporte.estado.replaceAll('_', ' '), p.pasaporte.estado === 'PREPARADO' ? 'ok' : p.pasaporte.estado === 'NO_PREPARADO' ? 'destructive' : 'warning')}
        ${p.pasaporte.items
          .filter((i) => !i.ok)
          .map((i) => badge(`falta: ${i.etiqueta.toLowerCase()}`, 'outline'))
          .join('')}
      </div>

      <div class="traza">
        <span>${icono('chispa')}</span>
        <div>
          <p class="rotulo">Traza de decisión</p>
          <p>${esc(p.explicacionAgente || 'El motor ordenó por prioridad institucional y luego por antigüedad.')}</p>
        </div>
      </div>

      <ul class="lista">
        ${p.motivos.map((x) => `<li>${esc(x)}</li>`).join('')}
        ${p.pendientes.map((x) => `<li class="t-aviso">Pendiente: ${esc(x)}</li>`).join('')}
      </ul>

      <p class="fuente">${icono('descarte')} ${n(p.descartados)} candidatos preparados por el motor ·
      orden determinista, sin intervención del modelo</p>

      <div class="huella">${esc(p.versionReglas)} · ${esc(p.huella)}</div>

      <p class="nota">Nada se ha bloqueado ni ofertado todavía: el agente solo propuso. Al autorizar, el
      backend ejecuta bloqueo y oferta <b>en una transacción</b>, contra este mismo candidato y esta misma
      huella de evidencia.</p>`,
      { clase: 'destacada' },
    )}`;

  acciones.innerHTML = `
    <div class="decision-acciones">
      <p class="aviso">Al autorizar, el cupo se bloquea y se emite la oferta. Decide una persona, no el sistema.</p>
      <button type="button" class="btn btn-outline" id="btnRechazar">${icono('equis')} Rechazar propuesta</button>
      <button type="button" class="btn" id="btnAprobar">${icono('check')} Autorizar oferta</button>
    </div>`;

  $('#btnAprobar').onclick = async () => {
    const boton = $('#btnAprobar');
    boton.disabled = true;
    try {
      const r = await api('/api/aprobacion', { decision: 'APROBAR', revisor: { id: funcionarioActivo() } });
      if (r.ok === false) throw new Error(r.error);
      aviso('ok', `Cupo ${p.cupoId} autorizado`, `Oferta ${r.ofertaId} emitida y cupo bloqueado en base de datos.`);
      anunciar(`Cupo ${p.cupoId} autorizado`);
      repintar(r.estado);
    } catch (error) {
      aviso('error', 'No se pudo autorizar', error.mensaje ?? error.message);
      boton.disabled = false;
    }
  };

  $('#btnRechazar').onclick = () => abrirRechazo(p, repintar);
}

/** Rechazar exige motivo: un "no" sin razon no es auditable. */
function abrirRechazo(p, repintar) {
  dialogo(
    `<h2>Rechazar propuesta del motor</h2>
     <p class="descripcion">Registra el motivo para la auditoría append-only. El cupo vuelve a la bolsa
     y el paciente <b>conserva su lugar</b> en la lista de espera.</p>
     <fieldset>
       <legend>Motivo del rechazo · cupo ${esc(p.cupoId)}</legend>
       ${MOTIVOS_RECHAZO.map(
         (m, i) => `<label class="opcion">
            <input type="radio" name="motivo" value="${esc(m)}" ${i === 0 ? '' : ''}>
            <span>${esc(m)}</span>
          </label>`,
       ).join('')}
     </fieldset>
     <div class="acciones">
       <button type="button" class="btn btn-outline" data-cerrar>Cancelar</button>
       <button type="button" class="btn btn-destructive" id="btnConfirmarRechazo" disabled>Confirmar rechazo</button>
     </div>`,
    (raiz, cerrar) => {
      const confirmar = $('#btnConfirmarRechazo', raiz);
      for (const r of $$('input[name="motivo"]', raiz)) {
        r.onchange = () => {
          confirmar.disabled = false;
        };
      }
      $('[data-cerrar]', raiz).onclick = cerrar;

      confirmar.onclick = async () => {
        const motivo = $$('input[name="motivo"]', raiz).find((x) => x.checked)?.value ?? '';
        confirmar.disabled = true;
        try {
          const r = await api('/api/aprobacion', {
            decision: 'RECHAZAR',
            revisor: { id: funcionarioActivo() },
            motivo,
          });
          cerrar();
          aviso('aviso', `Propuesta rechazada en ${p.cupoId}`, `Motivo registrado: ${motivo}`);
          repintar(r.estado);
        } catch (error) {
          aviso('error', 'No se pudo registrar el rechazo', error.mensaje ?? error.message);
          confirmar.disabled = false;
        }
      };
    },
  );
}

/** Paso 5 y 6: el paciente contesta con sus palabras. */
function oferta(e, zona, repintar) {
  const o = e.ofertaAbierta;
  zona.innerHTML = `
    <header class="vista-cabecera">
      <div>
        <div class="filas"><h1 class="mono">${esc(o.cupoId)}</h1>${badge(o.especialidad, 'secondary')}</div>
        <p>Oferta <b class="mono">${esc(o.ofertaId)}</b> enviada a <b class="mono">${esc(o.pacienteId)}</b>.
        El cupo está bloqueado hasta que responda o expire.</p>
      </div>
    </header>

    ${card(
      'El paciente responde',
      `<p class="nota">Responde con sus palabras, no con botones: ahí es donde un sistema que solo
      entiende "aceptar / rechazar" pierde el cupo. Una disponibilidad <b>condicionada</b> no es un rechazo.</p>
      <label class="campo" for="txtResp">Respuesta del paciente</label>
      <textarea id="txtResp" placeholder="Escribe como hablaría una persona…"></textarea>
      <div class="filas">
        ${SUGERENCIAS.map((s, k) => `<button type="button" class="btn btn-outline btn-sm" data-sug="${k}">${esc(s.slice(0, 32))}…</button>`).join('')}
      </div>
      <div class="filas">
        <button type="button" class="btn" id="btnResp">${icono('chispa')} Interpretar respuesta</button>
      </div>`,
      { icono: 'personas' },
    )}
    <div id="zonaLectura"></div>`;

  for (const b of $$('[data-sug]', zona)) {
    b.onclick = () => {
      const t = $('#txtResp');
      t.value = SUGERENCIAS[b.dataset.sug];
      t.focus();
    };
  }

  $('#btnResp').onclick = async () => {
    const boton = $('#btnResp');
    boton.disabled = true;
    try {
      const r = await api('/api/responder', { texto: $('#txtResp').value });
      mostrarLectura(r);
      if (r.confirmado) aviso('ok', `Cupo ${o.cupoId} recuperado`, 'Confirmado y preconsulta generada.');
      else aviso('aviso', 'La oferta no prosperó', 'El paciente conserva su lugar en la lista.');
      repintar(r.estado);
    } catch (error) {
      aviso('error', 'No se pudo interpretar la respuesta', error.mensaje ?? error.message);
      boton.disabled = false;
    }
  };
}

/** Sin decision pendiente: la guia del recorrido y la ultima lectura. */
function reposo(e, zona, repintar) {
  const cupo = e.cupos.find((x) => x.id === local.seleccion) ?? null;
  const procesable = cupo && cupo.estado === 'LIBERADO' && !e.pendiente && !e.ofertaAbierta;

  zona.innerHTML = `
    ${
      cupo
        ? `<header class="vista-cabecera">
            <div>
              <div class="filas"><h1 class="mono">${esc(cupo.id)}</h1>
                <span class="estado e-${esc(cupo.estado)}">${esc(cupo.estado)}</span></div>
              <p>${esc(cupo.especialidad)} · ${esc(cupo.servicio_salud)} · ${esc(cupo.causa)}</p>
            </div>
            ${etiquetaHoras(cupo.horas_aviso)}
          </header>`
        : ''
    }

    ${
      procesable
        ? `<div class="filas">
            <button type="button" class="btn" id="btnProcesar">${icono('flecha')} Procesar este cupo</button>
            <span class="fuente">Clasifica, evalúa la bolsa y se detiene en la compuerta humana.</span>
          </div>`
        : ''
    }

    ${card(
      'Cómo funciona el recorrido',
      `<ol class="lista" style="counter-reset:paso">
        <li><b>Capacidad</b> decide si el cupo alcanza a reasignarse (horas de aviso + causa).</li>
        <li>El <b>motor determinista</b> filtra y ordena. Sin IA, reproducible.</li>
        <li><b>Emparejamiento</b> propone y pide autorización.</li>
        <li class="t-aviso"><b>Una persona autoriza. Aquí se detiene todo.</b></li>
        <li>El <b>backend</b> bloquea y oferta, en transacción.</li>
        <li><b>Barreras</b> interpreta la respuesta en lenguaje natural.</li>
        <li><b>Preconsulta</b> prepara la atención declarando la procedencia de cada campo.</li>
      </ol>
      <p class="fuente">Ningún agente ejecuta efectos sensibles: bloquear, ofertar y confirmar los hace
      el backend tras la autorización, y hay una prueba automatizada que falla si alguien devuelve esas
      herramientas al modelo.</p>`,
      { icono: 'escudo' },
    )}
    <div id="zonaLectura"></div>`;

  if (procesable) {
    $('#btnProcesar').onclick = async () => {
      const boton = $('#btnProcesar');
      boton.disabled = true;
      anunciar(`Procesando cupo ${cupo.id}`);
      try {
        const r = await api('/api/procesar', { cupoId: cupo.id });
        if (r.resultado === 'NO_RECUPERABLE') aviso('aviso', `Cupo ${cupo.id} sin ventana útil`, `${cupo.horas_aviso} h de aviso: no alcanza a reasignarse.`);
        if (r.resultado === 'SIN_CANDIDATOS') aviso('aviso', `Cupo ${cupo.id} sin candidatos elegibles`, 'Nadie de ese Servicio cumple los requisitos de esta prestación.');
        repintar(r.estado);
      } catch (error) {
        aviso('error', 'No se pudo procesar el cupo', error.mensaje ?? error.message);
        boton.disabled = false;
      }
    };
  }

  if (e.ultimaLectura) mostrarLectura({ lectura: e.ultimaLectura });
}

/** Lectura estructurada del agente de barreras. */
export function mostrarLectura(r) {
  const destino = $('#zonaLectura');
  if (!destino || !r.lectura) return;
  const l = r.lectura;
  const pre = r.preconsulta;

  destino.innerHTML = `
    <div class="lectura">
      <p class="rotulo apagado" style="font-size:.6875rem;text-transform:uppercase;letter-spacing:.04em">
        Lectura estructurada · agente de barreras</p>
      <p class="cita">“${esc(l.textoOriginal)}”</p>
      <div class="chips">
        <span class="chip">disponibilidad: ${esc(l.disponibilidad)}</span>
        <span class="chip">barrera: ${esc(l.barrera)}</span>
        <span class="chip">tercero: ${esc(String(l.dependeDeTercero))}</span>
        <span class="chip">→ ${esc(l.siguienteAccion)}</span>
      </div>
      ${l.detalleBarrera ? `<p class="fuente">${esc(l.detalleBarrera)}</p>` : ''}
      ${r.confirmado === true ? '<p class="t-ok"><b>Cupo recuperado y confirmado.</b></p>' : ''}
      ${r.confirmado === false ? '<p class="t-aviso">No prospera. El paciente <b>conserva su lugar</b> en la lista.</p>' : ''}
      ${
        pre
          ? `<p class="fuente"><b>Preconsulta generada:</b> ${pre.length} campos,
             ${pre.filter((x) => x.procedencia === 'FALTANTE').length} marcados FALTANTE.
             No entra a la ficha clínica sin validación profesional (Ley 20.584).</p>`
          : ''
      }
    </div>`;
}
