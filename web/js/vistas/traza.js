/**
 * Traza del agente: qué recibió, qué pidió, qué propuso.
 *
 * Tres bloques y en este orden, porque es el orden en que hay que poder
 * auditarlo:
 *
 *   ENTRADA    el evento y el objetivo con que se invocó al agente
 *   ACTIVIDAD  cada herramienta que solicitó, con su entrada exacta
 *   SALIDA     la propuesta — que no es una decisión
 *
 * Lo que se pinta aquí no es un log paralelo: viene de la MISMA auditoría
 * append-only que sostiene el cumplimiento, acotada por número de secuencia. Si
 * esta pantalla pudiera mostrar algo distinto del registro auditable, dejaría de
 * ser evidencia de nada.
 *
 * La entrada de cada llamada se muestra tal cual la propuso el modelo y tal cual
 * la validó el backend contra su esquema. No se resume ni se embellece: la
 * gracia de expandir una llamada es ver el JSON que realmente viajó.
 */

import { $, $$, badge, card, esc, icono, kpi, n, vacio } from '../ui.js';

/** Qué hace cada herramienta, en una línea. Para leer la traza sin el código. */
const QUE_HACE = {
  obtener_cupo: 'lee los datos administrativos del cupo que se anuló',
  consultar_bloque: 'mira el bloque horario: capacidad, reservados y cola',
  buscar_candidatos: 'trae el universo que espera esa prestación, sin causales',
  verificar_elegibilidad: 'el motor determinista aplica causales y ORDENA',
  consultar_requisitos: 'qué tiene listo el primero del orden y qué le falta',
  solicitar_aprobacion: 'abre la compuerta humana y detiene la ejecución',
  clasificar_cupo: 'compara horas de aviso contra el umbral del prestador',
  publicar_en_bolsa: 'deja el cupo disponible para emparejar',
  interpretar_respuesta: 'convierte lo que dijo la persona en estructura',
  registrar_disponibilidad: 'guarda la franja horaria que declaró',
  registrar_preconsulta: 'arma la ficha previa con procedencia por campo',
  auditar_ronda: 'cruza el reparto contra la mediana oficial por Servicio',
};

/** Índice de la llamada expandida. La última es la que importa. */
let expandida = null;

export function render(e, c) {
  const t = e.traza;

  if (!t) {
    c.innerHTML = `
      <div class="vista">
        ${cabecera()}
        ${vacio(
          'Todavía no hay ninguna traza',
          'Ve a Bandeja de operación, elige un cupo liberado y pulsa “Procesar este cupo”. La traza completa aparece aquí.',
        )}
      </div>`;
    return;
  }

  // Por defecto se expande `consultar_requisitos`: es la llamada que muestra
  // que el agente verificó al candidato concreto antes de proponerlo.
  if (expandida === null) {
    const i = t.llamadas.findIndex((l) => l.herramienta === 'consultar_requisitos');
    expandida = i === -1 ? t.llamadas.length - 1 : i;
  }

  c.innerHTML = `
    <div class="vista">
      ${cabecera(t)}

      <div class="rejilla g2">
        ${card('Input del agente', entradaHtml(t), { icono: 'flecha' })}
        ${card('Output del agente', salidaHtml(t), { icono: 'mano', clase: t.salida ? 'destacada' : '' })}
      </div>

      ${card(
        `Actividad del agente · ${t.llamadas.length} llamadas a herramienta`,
        actividadHtml(t),
        { icono: 'chispa', descripcion: 'Pulsa una llamada para ver la entrada exacta que viajó' },
      )}

      ${
        t.explicacionAgente
          ? card(
              'Justificación del modelo',
              `<p class="nota">${esc(t.explicacionAgente)}</p>
               <p class="fuente">Texto libre del modelo. No decide nada: acompaña a la evidencia para que
               quien autoriza pueda aprobar o rechazar sin abrir otra pantalla.</p>`,
              { icono: 'auditoria' },
            )
          : ''
      }
    </div>`;

  for (const b of $$('[data-llamada]', c)) {
    b.onclick = () => {
      const i = Number(b.dataset.llamada);
      expandida = expandida === i ? null : i;
      render(e, c);
    };
  }
}

function cabecera(t) {
  return `
    <header class="vista-cabecera">
      <div>
        <h1>Traza del agente</h1>
        <p>Qué recibió, qué herramientas solicitó y qué propuso. Reconstruida desde la auditoría
        append-only, no desde un log aparte.</p>
      </div>
      ${
        t
          ? `<div class="filas">
              ${badge(t.proveedor === 'MOCK' ? 'MOCK · sin red' : t.proveedor, t.proveedor === 'MOCK' ? 'warning' : 'ok')}
              <span class="badge badge-outline mono">${esc(t.modelo)}</span>
            </div>`
          : ''
      }
    </header>`;
}

// ── Input ────────────────────────────────────────────────────────────────────

function entradaHtml(t) {
  const i = t.entrada;
  return `
    <dl class="datos">
      <dt>Evento</dt><dd><span class="badge badge-warning mono">${esc(i.evento)}</span></dd>
      <dt>Cupo</dt><dd class="mono">${esc(i.cupoId)}</dd>
      <dt>Especialidad</dt><dd>${esc(i.especialidad)}</dd>
      <dt>Servicio de Salud</dt><dd>${esc(i.servicioSalud)}</dd>
      ${i.dia ? `<dt>Fecha y hora</dt><dd class="mono">${esc(i.dia)} · ${esc(i.hora ?? '—')}</dd>` : ''}
      <dt>Causa</dt><dd>${esc(i.causaLiberacion)}</dd>
      <dt>Aviso</dt><dd class="tabular">${n(i.horasDeAviso)} h</dd>
      <dt>Objetivo</dt><dd><b>${esc(i.objetivo)}</b></dd>
    </dl>
    <p class="fuente">Al agente no le llega ningún dato personal ni clínico: solo el código interno del
    cupo y sus atributos administrativos.</p>`;
}

// ── Actividad ────────────────────────────────────────────────────────────────

function actividadHtml(t) {
  if (t.llamadas.length === 0) return '<p class="vacio">El agente no solicitó ninguna herramienta.</p>';

  return `
    <ol class="traza-llamadas">
      ${t.llamadas
        .map(
          (l, i) => `
        <li>
          <button type="button" class="llamada" data-llamada="${i}" aria-expanded="${i === expandida}">
            <span class="orden mono">${l.orden}</span>
            <span class="cuerpo">
              <span class="linea">
                <b class="mono">${esc(l.herramienta)}</b>
                ${l.completada ? '' : badge('rechazada por el esquema', 'destructive')}
              </span>
              <small class="apagado">${esc(QUE_HACE[l.herramienta] ?? 'herramienta del catálogo')}</small>
            </span>
            <span class="agente apagado mono">${esc(l.agente)}</span>
            ${icono('chevron', 'icono apagado')}
          </button>
          ${
            i === expandida
              ? `<pre class="json"><code>${esc(
                  JSON.stringify({ tool: l.herramienta, input: l.entrada }, null, 2),
                )}</code></pre>`
              : ''
          }
        </li>`,
        )
        .join('')}
    </ol>
    <p class="fuente">Cada entrada se validó contra el esquema declarado de la herramienta <b>antes</b> de
    tocar el backend, y la herramienta tenía que estar en la allowlist de ese agente. El nombre de la
    herramienta nunca se toma de la salida del modelo sin pasar por esa lista.</p>`;
}

// ── Output ───────────────────────────────────────────────────────────────────

function salidaHtml(t) {
  const s = t.salida;
  if (!s) {
    return `<p class="vacio">El agente no llegó a proponer candidato.</p>
      <p class="fuente">No significa que la lista esté vacía: para este bloque y esta hora, nadie de la
      bolsa cumplía las causales. Todos conservan su lugar.</p>`;
  }

  return `
    <dl class="datos">
      <dt>Candidato propuesto</dt><dd class="mono"><b>${esc(s.candidatoPropuesto)}</b></dd>
      <dt>Orden institucional</dt><dd class="tabular">${n(s.ordenInstitucional)}</dd>
      <dt>Prioridad recibida</dt><dd>${esc(s.prioridadRecibida)}
        <small class="apagado" style="display:block">${esc(s.origenPrioridad)}</small></dd>
      <dt>Antigüedad</dt><dd class="tabular">${n(s.antiguedadDias)} días</dd>
      <dt>Requisitos</dt><dd>${
        s.requisitos === 'completos'
          ? badge('completos', 'ok')
          : badge(s.requisitos, 'warning')
      }</dd>
      <dt>Acción propuesta</dt><dd><span class="badge badge-warning mono">${esc(s.accionPropuesta)}</span></dd>
    </dl>

    <div class="huella">${esc(s.versionReglas)} · ${esc(s.huella)}</div>

    <p class="nota"><b>Propuesta, no decisión.</b> El cupo no está bloqueado y no hay oferta emitida. El
    backend ejecuta ambos efectos en una transacción solo después de que una persona autorice, contra
    esta misma huella de evidencia.</p>`;
}
