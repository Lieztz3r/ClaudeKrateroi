/**
 * Impacto: que recupera esto en dinero, tiempo y acceso — y que no.
 *
 * La distincion que sostiene toda la pestaña: esto NO es ahorro en caja. Es
 * capacidad clinica ya financiada que de otro modo queda ociosa. Decir "ahorra
 * X millones" seria falso.
 */

import { activarTablas, card, clp, esc, kpi, mm, n, pct1, progreso } from '../ui.js';
import { agrupadas } from '../graficos.js';

export function render(e, c) {
  const i = e.impacto;
  const a = e.anclajes;
  const cf = e.confirmacionAnticipada;
  const m = e.metricas;
  const tasaAceptacion = m.aprobacionesConcedidas > 0 ? m.ofertasAceptadas / m.aprobacionesConcedidas : 0;

  c.innerHTML = `
    <div class="vista">
      <header class="vista-cabecera">
        <div>
          <h1>Impacto económico, temporal y social</h1>
          <p>Rendición de cuentas de la ronda en curso, con los anclajes citados y la brecha dicha
          explícitamente.</p>
        </div>
      </header>

      <div class="kpis">
        ${kpi(n(i.economico.cuposRecuperados), 'Cupos recuperados', 'confirmados en esta ronda', true)}
        ${kpi(mm(i.economico.valorMai), 'Valorizado (arancel MAI)', 'prestaciones que hoy se pierden')}
        ${kpi(n(i.temporal.diasPacienteEvitados), 'Días-paciente evitados', 'espera anticipada acumulada')}
        ${kpi(String(i.social.pacientesQuePerdieronSuLugar), 'Perdieron su lugar', 'ninguna oferta reinicia el reloj')}
      </div>

      <div class="rejilla g2">
        ${card(
          'Económico',
          `<p class="nota"><b>No es ahorro en caja.</b> Es capacidad clínica ya financiada —hora de
          especialista, box, pabellón— que de otro modo queda ociosa. Lo correcto es "recupera X millones
          en prestaciones valorizadas que hoy se pierden".</p>
          <dl class="datos">
            <dt>Valor unitario por consulta (MAI)</dt><dd>${clp(i.economico.valorUnitarioMai)}</dd>
            <dt>Recuperado esta ronda (MAI)</dt><dd>${mm(i.economico.valorMai)}</dd>
            <dt>Recuperado esta ronda (MLE)</dt><dd>${mm(i.economico.valorMle)}</dd>
          </dl>
          <p class="fuente">Fuente: ${esc(i.economico.fuente)}</p>`,
          { icono: 'impacto' },
        )}

        ${card(
          'Temporal y social',
          `<dl class="datos">
            <dt>Adelanto por paciente</dt><dd>${i.temporal.diasAdelantadosPorPaciente} días</dd>
            <dt>Días-paciente evitados</dt><dd>${n(i.temporal.diasPacienteEvitados)}</dd>
            <dt>Personas atendidas antes</dt><dd>${n(i.social.personasAtendidasAntes)}</dd>
            <dt>Barreras de acceso detectadas</dt><dd>${n(i.social.barrerasDetectadas)}</dd>
            <dt>Pacientes que perdieron su lugar</dt><dd class="t-ok">${i.social.pacientesQuePerdieronSuLugar}</dd>
          </dl>
          <p class="nota">Cada oferta que no prospera <b>no es un fracaso</b>: es información sobre por qué
          esa persona no pudo tomar el cupo.</p>
          <p class="fuente">Proyección basada en: ${esc(i.temporal.fuente)}</p>`,
          { icono: 'personas' },
        )}
      </div>

      <div class="rejilla g2">
        ${card(
          'Rendimiento del mecanismo',
          `<div style="display:flex;flex-direction:column;gap:1rem">
            ${barra('Ofertas que terminaron en atención confirmada', tasaAceptacion * 100)}
            ${barra('Cupos liberados que resultaron recuperables', m.cuposLiberados ? (m.cuposRecuperables / m.cuposLiberados) * 100 : 0)}
            ${barra('Recuperables que llegaron a confirmarse', m.cuposRecuperables ? (m.cuposConfirmados / m.cuposRecuperables) * 100 : 0)}
          </div>
          <p class="nota">Las tres se leen juntas: la primera mide la calidad de la propuesta, la segunda
          cuánta capacidad se avisa a tiempo, y la tercera cuánto de eso alcanza a cerrarse dentro de la
          ventana.</p>`,
          { icono: 'pulso' },
        )}

        ${card(
          'La brecha, dicha explícitamente',
          `<p class="nota">${esc(i.brecha.texto)}</p>
          <p class="${cf.activa ? 't-ok' : 't-aviso'}" style="font-size:.8125rem">
            ${
              cf.activa
                ? `<b>Confirmación anticipada activa:</b> ${esc(cf.explicacion)}`
                : '<b>Confirmación anticipada desactivada</b> — actívala en Debug para ver su efecto sobre la capacidad que hoy se avisa demasiado tarde.'
            }</p>`,
          { icono: 'alerta' },
        )}
      </div>

      ${card(
        'Escenarios nacionales — no son resultados de este sistema',
        `${agrupadas(
          'escenarios',
          e.escenarios.map((s) => ({
            etiqueta: Math.round(s.porcentaje * 100) + '% · ' + n(s.consultasRecuperadas) + ' consultas',
            valorMai: s.valorMai,
            valorMle: s.valorMle,
          })),
          [
            { clave: 'valorMai', nombre: 'Arancel MAI', color: 'var(--viz-1)' },
            { clave: 'valorMle', nombre: 'Arancel MLE', color: 'var(--viz-2)' },
          ],
        )}
        <p class="fuente"><b>Anclajes externos</b> (no salen de la Glosa 06 y no se pueden regenerar desde
        el PDF; viven aparte en <span class="mono">src/datos/valorizacion.mjs</span>):<br>
        · ${esc(a.inasistencia.fuente)} — ${n(a.inasistencia.inasistencias)} inasistencias,
        tasa ${pct1(a.inasistencia.tasa * 100)} %<br>
        · ${esc(a.colaAutomatica.fuente)} — aceptación ${pct1(a.colaAutomatica.tasaAceptacion * 100)} %,
        adelanto ${a.colaAutomatica.diasAdelantadosPromedio} días</p>`,
        { icono: 'impacto' },
      )}
    </div>`;

  activarTablas(c);
}

const barra = (etiqueta, porcentaje) => `
  <div style="display:flex;flex-direction:column;gap:.375rem">
    <div style="display:flex;justify-content:space-between;gap:.5rem;align-items:baseline">
      <span style="font-size:.8125rem">${esc(etiqueta)}</span>
      <span class="mono tabular" style="font-size:.8125rem;font-weight:600">${Math.round(porcentaje)}%</span>
    </div>
    ${progreso(porcentaje, `${etiqueta}: ${Math.round(porcentaje)}%`)}
  </div>`;
