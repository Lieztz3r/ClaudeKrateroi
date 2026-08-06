/**
 * Equidad: auditar el RESULTADO, no el modelo.
 *
 * Un motor de asignacion puede ser regresivo sin contener una sola variable
 * territorial. Auditar variable por variable no lo detecta; cruzar el reparto
 * contra un indicador publicado que el motor nunca vio, si.
 */

import { api } from '../api.js';
import { $, activarTablas, anunciar, aviso, card, esc, icono, kpi, n } from '../ui.js';
import { divergente } from '../graficos.js';

export function render(e, c, ctx) {
  c.innerHTML = `
    <div class="vista">
      <header class="vista-cabecera">
        <div>
          <h1>Auditoría de equidad territorial</h1>
          <p>Cruza el reparto contra un indicador que el motor <b>nunca vio</b>: la mediana oficial de
          espera de cada Servicio de Salud (Glosa 06, Tabla 12).</p>
        </div>
        <button type="button" class="btn" id="btnAuditar">${icono('equidad')} Ejecutar auditoría</button>
      </header>
      <div id="resEquidad">
        ${card(
          'Por qué se audita el resultado y no las variables',
          `<p class="nota">Un motor puede repartir peor a quien ya estaba peor sin contener ningún campo
          "comuna". Eso no se detecta auditando las variables del modelo — solo midiendo el resultado por
          territorio, contra una cifra oficial externa.</p>
          <p class="fuente">Ejecuta la auditoría para ver el veredicto de la ronda actual.</p>`,
          { icono: 'escudo' },
        )}
      </div>
    </div>`;

  // El veredicto se repinta desde el ESTADO, no desde el DOM. El panel se
  // repinta entero ante cualquier evento en tiempo real —incluido el que emite
  // la propia auditoría—, así que un resultado que solo viviera en el DOM
  // duraría hasta el siguiente repintado. Derivarlo del estado también lo hace
  // sobrevivir a una recarga de la página.
  if (e.equidad) pintar(e.equidad);

  $('#btnAuditar').onclick = async () => {
    const boton = $('#btnAuditar');
    boton.disabled = true;
    boton.textContent = 'Auditando…';
    try {
      const r = await api('/api/equidad', {});
      ctx.repintarSilencioso(r.estado);
      pintar(r.equidad);
      anunciar('Auditoría de equidad: ' + r.equidad.veredicto.nivel);
      aviso(
        r.equidad.veredicto.nivel === 'REGRESIVO' ? 'error' : 'ok',
        `Veredicto: ${r.equidad.veredicto.nivel}`,
        r.equidad.veredicto.texto,
      );
    } catch (error) {
      aviso('error', 'No se pudo auditar', error.mensaje ?? error.message);
    } finally {
      boton.disabled = false;
      boton.innerHTML = `${icono('equidad')} Ejecutar auditoría`;
    }
  };
}

function pintar(a) {
  const destino = $('#resEquidad');
  if (!destino) return;
  const tono = a.veredicto.nivel === 'REGRESIVO' ? 'error' : a.veredicto.nivel === 'PROGRESIVO' ? 'ok' : 'info';

  destino.innerHTML = `
    <div class="kpis">
      ${kpi(a.veredicto.nivel, 'Veredicto', 'correlación de Spearman', a.veredicto.nivel === 'REGRESIVO')}
      ${kpi(String(a.correlacionMedianaVsBrecha), 'Mediana oficial vs brecha', 'signo negativo = regresivo')}
      ${kpi(String(a.servicios.length), 'Servicios auditados', 'con al menos 3 personas en espera')}
    </div>

    ${card(
      'Reparto por Servicio de Salud',
      `<p class="t-${tono}" style="font-size:.875rem">${esc(a.veredicto.texto)}</p>
      ${divergente(
        'equidad',
        a.servicios.map((x) => ({
          etiqueta: x.servicio,
          valor: x.brecha,
          nota: `mediana oficial ${x.medianaOficialDias} días`,
        })),
      )}
      <p class="nota">Ordenados de peor a mejor mediana oficial. Si las barras rojas se concentraran
      arriba, el mecanismo sería regresivo.</p>

      <div class="tabla-envoltorio scroll"><table>
        <thead><tr><th>Servicio de Salud</th><th class="num">Mediana of.</th><th class="num">En espera</th>
        <th class="num">Asignados</th><th class="num">Brecha</th><th class="num">Completitud</th></tr></thead>
        <tbody>${a.servicios
          .map(
            (x) => `<tr>
              <td>${esc(x.servicio)}</td>
              <td class="num">${n(x.medianaOficialDias)} d</td>
              <td class="num">${n(x.enEspera)}</td>
              <td class="num">${n(x.asignados)}</td>
              <td class="num ${x.brecha < 0 ? 't-aviso' : ''}">${x.brecha}</td>
              <td class="num">${Math.round(x.tasaCompletitud * 100)}%</td>
            </tr>`,
          )
          .join('')}</tbody>
      </table></div>

      <p class="nota">La última columna sustituye al castigo individual: la completitud es un atributo de
      la <b>red emisora</b>, publicable bajo Ley 20.285 y accionable por quien puede corregirla.
      <b>El paciente nunca pierde su lugar.</b></p>

      <p class="fuente"><b>Hallazgo:</b> con la <b>bolsa por Servicio</b> (por defecto) el filtro de
      completitud no puede ser territorialmente regresivo, porque un cupo de M. Norte solo compite entre
      pacientes de M. Norte. Al activar <b>bolsa regional</b> en Debug se recuperan más cupos y recién ahí
      aparece el sesgo: el M. Norte —372 días de mediana, la peor del país— pierde cupos frente a
      Servicios con mejor gestión administrativa. Eficiencia y riesgo vienen del mismo cambio.</p>`,
      { icono: 'equidad' },
    )}`;

  activarTablas(destino);
}
