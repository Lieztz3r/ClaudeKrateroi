/**
 * Panorama: por que existe este sistema, con las cifras oficiales que lo
 * justifican. Ninguna cifra de salud esta escrita a mano: todas vienen de los
 * JSON que `npm run datos` regenera desde el PDF del MINSAL.
 */

import { activarTablas, card, esc, kpi, n } from '../ui.js';
import { anillo, barrasH, columnas } from '../graficos.js';

const TRAMOS = {
  menos3m: '<3m', de3a6m: '3-6m', de6a12m: '6-12m', de12a18m: '12-18m',
  de18a24m: '18-24m', de24a36m: '2-3a', mas3a: '>3a',
};

export function render(e, c) {
  const i = e.indicadores;

  c.innerHTML = `
    <div class="vista">
      <header class="vista-cabecera">
        <div>
          <h1>Panorama</h1>
          <p>Dos problemas a la vez: gente esperando años y capacidad ya pagada que se pierde.
          Todas las cifras salen del informe Glosa 06 del MINSAL, primer trimestre 2026.</p>
        </div>
      </header>

      <div class="kpis">
        ${kpi(n(i.demanda.personasCne), 'Personas esperando especialidad', 'consulta nueva, No GES')}
        ${kpi(i.demanda.medianaCneDias + ' d', 'Mediana nacional de espera', 'corte 31-03-2026')}
        ${kpi(n(i.demanda.personasIq), 'Personas esperando cirugía', 'intervención quirúrgica')}
        ${kpi(n(i.ofertaPerdida.suspendidas), 'Cirugías suspendidas', `${i.ofertaPerdida.porcentaje}% de las programadas`, true)}
      </div>

      <div class="rejilla g2">
        ${card(
          'Capacidad ya pagada que se pierde',
          `<dl class="datos">
            <dt>Cirugías mayores programadas</dt><dd>${n(i.ofertaPerdida.programadas)}</dd>
            <dt>Suspendidas</dt><dd>${n(i.ofertaPerdida.suspendidas)} (${i.ofertaPerdida.porcentaje}%)</dd>
            <dt>Con aviso suficiente para reasignar</dt><dd class="t-ok">${n(i.ofertaPerdida.reprogramablesConAviso)}</dd>
          </dl>
          ${barrasH(
            'causas',
            [...i.ofertaPerdida.causales]
              .sort((a, b) => b.suspensiones - a.suspensiones)
              .map((x) => ({ etiqueta: x.causa, valor: x.suspensiones })),
            { anchoEtiqueta: 172 },
          )}
          <p class="nota">Las causas que <b>no</b> son atribuibles al paciente se conocen con horas o
          días de anticipación. Ahí hay una ventana real para reasignar.</p>`,
          { icono: 'recinto' },
        )}

        ${card(
          'Lo que ningún tablero de "mediana" muestra',
          `<div class="kpis">
            ${kpi(i.egresos.porcentajeAtencionRealizada + '%', 'Egresos que sí son atención')}
            ${kpi(i.egresos.porcentajeSinAtencion + '%', 'Salen SIN atención', null, true)}
          </div>
          ${anillo(
            'egresos',
            [
              { etiqueta: 'Atención realizada', valor: i.egresos.atencionRealizada, color: 'var(--viz-ctx)' },
              { etiqueta: 'Sale SIN atención', valor: i.egresos.sinAtencion.total, color: 'var(--viz-1)' },
              {
                etiqueta: 'Otras causales',
                valor: Math.max(0, i.egresos.total - i.egresos.atencionRealizada - i.egresos.sinAtencion.total),
                color: 'var(--viz-ctx)',
              },
            ],
            { centro: i.egresos.porcentajeSinAtencion + '%', subtitulo: 'sale sin atención' },
          )}
          ${barrasH(
            'sinatencion',
            [
              { etiqueta: 'Renuncia o rechazo', valor: i.egresos.sinAtencion.renunciaORechazo },
              { etiqueta: 'Dos inasistencias', valor: i.egresos.sinAtencion.dosInasistencias },
              { etiqueta: 'Contacto no corresponde', valor: i.egresos.sinAtencion.contactoNoCorresponde },
            ],
            { anchoEtiqueta: 168, alto: 20 },
          )}
          <p class="nota">Uno de cada tres egresos no es una atención. <b>No falta solo oferta: también se
          pierde a la persona antes de atenderla.</b> Esa es la razón de que exista un agente dedicado a
          interpretar lo que el paciente contesta.</p>`,
          { icono: 'panorama' },
        )}
      </div>

      ${card(
        'Antigüedad de la espera en el escenario (histograma oficial)',
        `${columnas(
          'antiguedad',
          e.calibracion.histogramaAntiguedad.map((t) => ({
            etiqueta: TRAMOS[t.tramo] ?? t.tramo,
            titulo: `${t.desdeDias}-${t.hastaDias} días`,
            valor: t.registros,
          })),
        )}
        <p class="nota">Un solo color a propósito: el alto ya codifica la magnitud, y una rampa de 7 pasos
        no pasa la separación mínima de luminosidad — colorear cada barra según su largo sería codificar
        dos veces lo mismo.</p>`,
        { icono: 'panorama' },
      )}

      ${card(
        'Escenario simulado',
        `<dl class="datos">
          <dt>Escenario</dt><dd>${esc(e.region)} · ${e.calibracion.serviciosSalud.length} Servicios de Salud</dd>
          <dt>Cohorte</dt><dd>${n(e.calibracion.pacientes)} interconsultas sintéticas</dd>
          <dt>Cupos liberados en la ronda</dt><dd>${n(e.calibracion.cuposLiberados)}</dd>
          <dt>Registros oficiales del escenario</dt><dd>${n(e.calibracion.registrosOficialesEscenario)}</dd>
          <dt>Medianas oficiales</dt><dd>${e.calibracion.medianaOficialMin} a ${e.calibracion.medianaOficialMax} días
            (${(e.calibracion.medianaOficialMax / e.calibracion.medianaOficialMin).toFixed(2)}×)</dd>
          <dt>Semilla</dt><dd class="mono">${esc(e.calibracion.semilla)}</dd>
        </dl>
        <p class="nota"><b>Personas: 100 % sintéticas</b> — la ley no deja otra opción y las bases del Lab
        lo prohíben. <b>Distribuciones: reales</b> — antigüedad, especialidad, Servicio de Salud emisor,
        fallas de contacto y tasa de suspensión salen todas del informe oficial.</p>`,
        { icono: 'escudo' },
      )}
    </div>`;

  activarTablas(c);
}
