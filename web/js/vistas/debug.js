/**
 * Cuarto de maquinas: parametros del escenario.
 *
 * La regla que gobierna esta pestaña, y que esta escrita en el backend:
 *
 *   Se puede mover lo que cambia el ESCENARIO. No se puede mover lo que
 *   sostiene el SERVICIO.
 *
 * Un modo debug que puede apagar la compuerta humana no es un modo debug, es
 * una puerta trasera. Los invariantes no estan expuestos en ninguna ruta y hay
 * una prueba que lo verifica.
 */

import { api } from '../api.js';
import { $, $$, anunciar, aviso, card, esc, icono, n } from '../ui.js';

export function render(e, c, ctx) {
  c.innerHTML = `
    <div class="vista">
      <header class="vista-cabecera">
        <div>
          <div class="filas">
            <h1>Cuarto de máquinas</h1>
            <span class="badge badge-outline">${icono('debug')} Entorno de simulación</span>
          </div>
          <p>Calibración sobre demanda sintética. Ningún cambio aquí afecta datos reales ni toca los
          invariantes del servicio.</p>
        </div>
        <button type="button" class="btn btn-ghost btn-sm" id="btnRestablecer">Restablecer</button>
      </header>

      <div class="alerta alerta-warning">
        <span class="icono">${icono('alerta')}</span>
        <div>
          <strong>Los parámetros cambian el escenario, no las reglas</strong>
          <p>Las claves desconocidas se rechazan y los valores fuera de rango se recortan, para que el
          panel no pueda dejar el sistema en un estado inválido.</p>
        </div>
      </div>

      <div class="rejilla g2">
        ${card(
          'Parámetros del escenario',
          `${e.parametros
            .map(
              (p) => `<div style="margin-bottom:.875rem">
                <label class="campo" ${p.tipo !== 'booleano' ? `for="p-${esc(p.clave)}"` : ''}>
                  ${esc(p.etiqueta)}
                  ${p.tipo !== 'booleano' ? `<span class="apagado" style="font-weight:400">(${p.min}–${p.max})</span>` : ''}
                </label>
                ${
                  p.tipo === 'booleano'
                    ? `<button type="button" class="btn btn-sm ${p.valor ? '' : 'btn-outline'}" data-tog="${esc(p.clave)}"
                         data-val="${p.valor}" aria-pressed="${p.valor}">${p.valor ? 'ACTIVA' : 'inactiva'}</button>`
                    : `<input type="number" id="p-${esc(p.clave)}" data-par="${esc(p.clave)}" value="${p.valor}"
                         min="${p.min}" max="${p.max}" step="${p.tipo === 'entero' ? 1 : 0.1}">`
                }
                <div class="ayuda">${esc(p.ayuda)}</div>
              </div>`,
            )
            .join('')}
          <div class="filas">
            <button type="button" class="btn" id="btnAplicar">Aplicar parámetros</button>
          </div>`,
          { icono: 'debug' },
        )}

        <div style="display:flex;flex-direction:column;gap:1.25rem">
          ${card(
            'Cohorte en caliente',
            `<label class="campo" for="cuantos">Agregar pacientes sin reiniciar</label>
            <div class="filas">
              <input type="number" id="cuantos" value="200" min="1" max="2000">
              <button type="button" class="btn btn-outline" id="btnPacientes">Agregar a la cohorte</button>
            </div>
            <div class="ayuda">Amplía la bolsa de demanda con la misma calibración oficial. Los cupos
            confirmados, las aprobaciones y la auditoría se conservan intactos.</div>
            <hr class="separador">
            <dl class="datos">
              <dt>Cohorte actual</dt><dd>${n(e.calibracion.pacientes)} interconsultas</dd>
              <dt>Cupos de la ronda</dt><dd>${n(e.calibracion.cuposLiberados)}</dd>
              <dt>Paneles conectados</dt><dd>${n(e.panelesConectados)}</dd>
              <dt>Modo</dt><dd>${esc(e.modo)} · ${esc(e.modelo)}</dd>
            </dl>`,
            { icono: 'personas' },
          )}

          ${card(
            'No ajustable desde ninguna ruta',
            `<ul class="lista" id="noAjustables"><li class="apagado">consultando…</li></ul>
            <p class="fuente">Cada una de estas está anclada en una prueba automatizada. Si alguien las
            expusiera como parámetro, la suite se cae.</p>`,
            { icono: 'escudo' },
          )}
        </div>
      </div>
    </div>`;

  api('/api/debug')
    .then((d) => {
      const ul = $('#noAjustables');
      if (ul) ul.innerHTML = d.noAjustables.map((x) => `<li class="t-ok">${esc(x)}</li>`).join('');
    })
    .catch(() => {});

  for (const b of $$('[data-tog]', c)) {
    b.onclick = async () => {
      try {
        const r = await api('/api/debug', { [b.dataset.tog]: b.dataset.val !== 'true' });
        ctx.repintar(r.estado);
      } catch (error) {
        aviso('error', 'No se pudo aplicar', error.mensaje ?? error.message);
      }
    };
  }

  $('#btnAplicar').onclick = async () => {
    const cambios = {};
    for (const i of $$('[data-par]', c)) cambios[i.dataset.par] = i.value;
    try {
      const r = await api('/api/debug', cambios);
      ctx.repintar(r.estado);
      aviso('ok', 'Parámetros aplicados', Object.keys(r.aplicados).join(', '));
      anunciar('Parámetros aplicados');
    } catch (error) {
      aviso('error', 'No se pudo aplicar', error.mensaje ?? error.message);
    }
  };

  $('#btnRestablecer').onclick = async () => {
    const r = await api('/api/debug/restablecer', {});
    ctx.repintar(r.estado);
    aviso('info', 'Parámetros restablecidos', 'Vuelven los valores por defecto documentados.');
  };

  $('#btnPacientes').onclick = async () => {
    const boton = $('#btnPacientes');
    boton.disabled = true;
    try {
      const r = await api('/api/debug/pacientes', { cuantos: $('#cuantos').value });
      ctx.repintar(r.estado);
      aviso('ok', `${n(r.agregados)} pacientes agregados`, `Cohorte ahora en ${n(r.total)}.`);
    } catch (error) {
      aviso('error', 'No se pudo agregar', error.mensaje ?? error.message);
    } finally {
      boton.disabled = false;
    }
  };
}
