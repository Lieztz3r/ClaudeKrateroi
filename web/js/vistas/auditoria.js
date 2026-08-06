/**
 * Auditoria: el registro tecnico append-only.
 *
 * Cada herramienta ejecutada, cada autorizacion y cada efecto quedan aqui con
 * su actor. La secuencia es estrictamente creciente y ningun evento se borra ni
 * se modifica; hay una prueba que lo verifica sobre una ronda completa.
 */

import { card, esc, hora, icono, kpi, n } from '../ui.js';

/** Actores que son personas, para distinguirlos de los agentes de un vistazo. */
const esPersona = (actor) => /^funcionario|^politica-lote|^revisor/i.test(actor);

export function render(e, c) {
  const porTipo = e.auditoria.reduce((acc, x) => {
    acc[x.tipo] = (acc[x.tipo] ?? 0) + 1;
    return acc;
  }, {});

  const rechazos = e.auditoria.filter((x) => x.tipo === 'PROPUESTA_RECHAZADA_POR_PERSONA');

  c.innerHTML = `
    <div class="vista">
      <header class="vista-cabecera">
        <div>
          <h1>Auditoría</h1>
          <p>Registro append-only de la ronda: cada herramienta, cada autorización, cada efecto, con el
          actor responsable.</p>
        </div>
        <span class="badge badge-outline mono">append-only</span>
      </header>

      <div class="kpis">
        ${kpi(n(e.metricas.eventosAuditoria), 'Eventos registrados', 'secuencia estrictamente creciente')}
        ${kpi(n(e.metricas.aprobacionesConcedidas), 'Autorizaciones humanas', 'con revisor, rol y huella')}
        ${kpi('0', 'Efectos sin autorización previa', 'invariante verificado por pruebas', true)}
        ${kpi(n(rechazos.length), 'Rechazos con motivo', 'un "no" también es información')}
      </div>

      <div class="rejilla g2">
        ${card(
          'Eventos recientes',
          `<div class="tabla-envoltorio scroll"><table>
            <thead><tr><th class="num">#</th><th>Hora</th><th>Actor</th><th>Evento</th></tr></thead>
            <tbody>${
              e.auditoria
                .map(
                  (x) => `<tr>
                    <td class="num">${x.seq}</td>
                    <td class="mono" style="font-size:.6875rem">${esc(hora(x.ts))}</td>
                    <td>${esPersona(x.actor) ? icono('personas') : ''} ${esc(x.actor)}</td>
                    <td class="mono" style="font-size:.6875rem">${esc(x.tipo)}</td>
                  </tr>`,
                )
                .join('') || '<tr><td colspan="4" class="vacio">Sin eventos.</td></tr>'
            }</tbody>
          </table></div>`,
          { icono: 'auditoria' },
        )}

        <div style="display:flex;flex-direction:column;gap:1.25rem">
          ${card(
            'Resumen por tipo',
            `<div class="tabla-envoltorio scroll"><table>
              <thead><tr><th>Tipo de evento</th><th class="num">Veces</th></tr></thead>
              <tbody>${
                Object.entries(porTipo)
                  .sort((a, b) => b[1] - a[1])
                  .map(([t, v]) => `<tr><td class="mono" style="font-size:.75rem">${esc(t)}</td><td class="num">${n(v)}</td></tr>`)
                  .join('') || '<tr><td colspan="2" class="vacio">Sin eventos.</td></tr>'
              }</tbody>
            </table></div>
            <p class="nota">Cada herramienta ejecutada tiene su par solicitada/completada. Si faltara una,
            la prueba de auditoría falla.</p>`,
            { icono: 'panorama' },
          )}

          ${card(
            'Rechazos declarados por una persona',
            rechazos.length
              ? `<ul class="bitacora">${rechazos
                  .map(
                    (x) => `<li><time>${esc(hora(x.ts))}</time>
                      <span><b class="mono">${esc(x.detalle.cupoId ?? '')}</b> — ${esc(x.detalle.motivo ?? '')}
                      <span class="apagado">· ${esc(x.actor)}</span></span></li>`,
                  )
                  .join('')}</ul>`
              : '<p class="vacio">Sin rechazos en esta ronda.</p>',
            { icono: 'equis' },
          )}
        </div>
      </div>

      <p class="fuente">La auditoría vive en memoria y se pierde al reiniciar: es un prototipo de
      laboratorio. Un piloto real necesita almacenamiento persistente, retención declarada y control de
      acceso — además de la autenticación fuerte que exige la Ley 21.663.</p>
    </div>`;
}
