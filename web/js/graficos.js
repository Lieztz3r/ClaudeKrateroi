/**
 * Graficos: SVG en linea, sin librerias.
 *
 * Reglas que se siguen, y por que:
 *  · la forma la elige el trabajo del dato, no el gusto
 *  · marcas finas, extremo redondeado 4px anclado a la linea base
 *  · separacion de 2px entre rellenos contiguos, nunca un borde
 *  · grilla y ejes en trazo fino recesivo, jamas punteado
 *  · leyenda siempre con 2+ series; etiquetas directas selectivas
 *  · toda visualizacion tiene su gemela en tabla
 *
 * La paleta esta validada contra las superficies reales del panel —tarjeta
 * blanca en claro, #1c232b en oscuro— con el script del skill de dataviz. El
 * verde en modo claro queda bajo 3:1 y por eso lleva relieve obligatorio:
 * etiqueta de valor visible y tabla gemela. Ver web/estilos.css.
 */

import { esc, mm, n } from './ui.js';

/** Envuelve el grafico con su vista de tabla equivalente. */
function figura(id, svg, filas, encabezados, leyenda) {
  return `
    <figure>
      ${svg}
      ${leyenda || ''}
      <div class="viz-pie">
        <button type="button" class="btn btn-outline btn-sm" data-tabla="${esc(id)}" aria-expanded="false">Ver tabla</button>
      </div>
      <div class="viz-tabla" id="tabla-${esc(id)}" hidden>
        <div class="tabla-envoltorio">
          <table>
            <thead><tr>${encabezados.map((h, i) => `<th${i ? ' class="num"' : ''}>${esc(h)}</th>`).join('')}</tr></thead>
            <tbody>${filas.map((f) => `<tr>${f.map((c, i) => `<td${i ? ' class="num"' : ''}>${esc(c)}</td>`).join('')}</tr>`).join('')}</tbody>
          </table>
        </div>
      </div>
    </figure>`;
}

/**
 * Barras horizontales. Una sola serie, un solo color: colorear cada barra
 * segun su largo seria codificar dos veces lo mismo y gastar el unico canal
 * libre que queda.
 */
export function barrasH(id, datos, opciones = {}) {
  const color = opciones.color || 'var(--viz-1)';
  const unidad = opciones.unidad || '';
  const alto = opciones.alto || 22;
  const max = Math.max(...datos.map((d) => d.valor), 1);
  const etiq = opciones.anchoEtiqueta || 150;
  const W = 520;
  const H = datos.length * (alto + 8) + 8;

  const marcas = datos
    .map((d, i) => {
      const y = i * (alto + 8);
      const w = Math.max(2, ((W - etiq - 66) * d.valor) / max);
      return `
      <text x="${etiq - 8}" y="${y + alto / 2 + 4}" text-anchor="end" font-size="11.5">${esc(d.etiqueta)}</text>
      <g class="marca">
        <rect x="${etiq}" y="${y}" width="${w}" height="${alto}" rx="4" fill="${color}"></rect>
        <text class="val" x="${etiq + w + 7}" y="${y + alto / 2 + 4}" font-size="11.5">${n(d.valor)}${unidad}</text>
        <title>${esc(d.etiqueta)}: ${n(d.valor)}${unidad}</title>
      </g>`;
    })
    .join('');

  const svg = `<svg class="viz" viewBox="0 0 ${W} ${H}" role="img" aria-label="Gráfico de barras">
      <line class="eje" x1="${etiq}" y1="0" x2="${etiq}" y2="${H - 8}"></line>${marcas}</svg>`;

  return figura(id, svg, datos.map((d) => [d.etiqueta, n(d.valor) + unidad]), ['Categoría', 'Valor']);
}

/**
 * Columnas para categorias ordenadas. Un solo color y el alto encode: una
 * rampa ordinal de 7 pasos no pasa la separacion minima de luminosidad, asi
 * que meterla seria decorar, no informar.
 */
export function columnas(id, datos, opciones = {}) {
  const color = opciones.color || 'var(--viz-1)';
  const max = Math.max(...datos.map((d) => d.valor), 1);
  const W = 520, H = 190, base = 148, x0 = 40;
  const ancho = (W - x0 - 12) / datos.length;

  const grilla = [0, 0.5, 1]
    .map((f) => {
      const y = base - f * (base - 16);
      return `<line class="grid" x1="${x0}" y1="${y}" x2="${W - 6}" y2="${y}"></line>
            <text x="${x0 - 6}" y="${y + 4}" text-anchor="end" font-size="10">${n(Math.round(max * f))}</text>`;
    })
    .join('');

  const marcas = datos
    .map((d, i) => {
      const h = Math.max(2, ((base - 16) * d.valor) / max);
      const x = x0 + i * ancho + 2;
      const w = ancho - 4;
      return `<g class="marca">
        <rect x="${x}" y="${base - h}" width="${w}" height="${h}" rx="4" fill="${color}"></rect>
        <text x="${x + w / 2}" y="${base + 14}" text-anchor="middle" font-size="9.5">${esc(d.etiqueta)}</text>
        <title>${esc(d.titulo || d.etiqueta)}: ${n(d.valor)}</title>
      </g>`;
    })
    .join('');

  const svg = `<svg class="viz" viewBox="0 0 ${W} ${H}" role="img" aria-label="Histograma">
      ${grilla}<line class="eje" x1="${x0}" y1="${base}" x2="${W - 6}" y2="${base}"></line>${marcas}</svg>`;

  return figura(id, svg, datos.map((d) => [d.titulo || d.etiqueta, n(d.valor)]), ['Tramo', 'Registros']);
}

/**
 * Anillo. Parte-de-un-todo de un vistazo, maximo 6 segmentos y solo cuando las
 * magnitudes son claramente distintas. El segmento de contexto va en gris: la
 * historia es el resto.
 */
export function anillo(id, datos, opciones = {}) {
  const total = datos.reduce((a, d) => a + d.valor, 0) || 1;
  const S = 200, R = 82, r = 52, cx = S / 2, cy = S / 2;
  let ang = -Math.PI / 2;

  const punto = (a, rad) => [cx + rad * Math.cos(a), cy + rad * Math.sin(a)];
  const arco = (a0, a1) => {
    const [x1, y1] = punto(a0, R), [x2, y2] = punto(a1, R);
    const [x3, y3] = punto(a1, r), [x4, y4] = punto(a0, r);
    const grande = a1 - a0 > Math.PI ? 1 : 0;
    return `M${x1} ${y1}A${R} ${R} 0 ${grande} 1 ${x2} ${y2}L${x3} ${y3}A${r} ${r} 0 ${grande} 0 ${x4} ${y4}Z`;
  };

  const segs = datos
    .map((d) => {
      // Separacion de superficie entre segmentos, en vez de dibujar un borde.
      const brecha = 0.03;
      const a0 = ang + brecha / 2;
      ang += (d.valor / total) * Math.PI * 2;
      const a1 = Math.max(a0 + 0.004, ang - brecha / 2);
      return `<g class="marca"><path d="${arco(a0, a1)}" fill="${d.color}"></path>
      <title>${esc(d.etiqueta)}: ${n(d.valor)} (${((d.valor / total) * 100).toFixed(1)}%)</title></g>`;
    })
    .join('');

  const svg = `<svg class="viz" viewBox="0 0 ${S} ${S}" style="max-width:200px" role="img" aria-label="Gráfico de anillo">${segs}
      <text x="${cx}" y="${cy - 1}" text-anchor="middle" class="val" font-size="22" font-weight="700">${esc(opciones.centro || '')}</text>
      <text x="${cx}" y="${cy + 16}" text-anchor="middle" font-size="9.5">${esc(opciones.subtitulo || '')}</text></svg>`;

  const leyenda = `<div class="leyenda">${datos
    .map((d) => `<span><i style="background:${d.color}"></i>${esc(d.etiqueta)} · ${((d.valor / total) * 100).toFixed(1)}%</span>`)
    .join('')}</div>`;

  return figura(
    id,
    svg,
    datos.map((d) => [d.etiqueta, n(d.valor), ((d.valor / total) * 100).toFixed(2) + '%']),
    ['Causal', 'Registros', 'Participación'],
    leyenda,
  );
}

/** Barras divergentes: por sobre o por debajo del reparto proporcional. */
export function divergente(id, datos, opciones = {}) {
  const unidad = opciones.unidad || '';
  const max = Math.max(...datos.map((d) => Math.abs(d.valor)), 1);
  const W = 520, alto = 24, etiq = 128;
  const medio = etiq + (W - etiq - 66) / 2;
  const H = datos.length * (alto + 6) + 14;
  const escala = (W - etiq - 66) / 2 / max;

  const marcas = datos
    .map((d, i) => {
      const y = i * (alto + 6);
      const w = Math.max(2, Math.abs(d.valor) * escala);
      const x = d.valor >= 0 ? medio : medio - w;
      const color = d.valor >= 0 ? 'var(--viz-1)' : 'var(--viz-neg)';
      return `
      <text x="${etiq - 8}" y="${y + alto / 2 + 4}" text-anchor="end" font-size="11">${esc(d.etiqueta)}</text>
      <g class="marca">
        <rect x="${x}" y="${y + 2}" width="${w}" height="${alto - 4}" rx="4" fill="${color}"></rect>
        <text class="val" x="${d.valor >= 0 ? x + w + 6 : x - 6}" y="${y + alto / 2 + 4}"
              text-anchor="${d.valor >= 0 ? 'start' : 'end'}" font-size="11">${d.valor > 0 ? '+' : ''}${d.valor}${unidad}</text>
        <title>${esc(d.etiqueta)}: ${d.valor > 0 ? '+' : ''}${d.valor}${unidad} · ${esc(d.nota || '')}</title>
      </g>`;
    })
    .join('');

  const svg = `<svg class="viz" viewBox="0 0 ${W} ${H}" role="img" aria-label="Barras divergentes">
      <line class="eje" x1="${medio}" y1="0" x2="${medio}" y2="${H - 12}"></line>${marcas}</svg>`;

  const leyenda = `<div class="leyenda">
      <span><i style="background:var(--viz-1)"></i>recibe más de lo proporcional</span>
      <span><i style="background:var(--viz-neg)"></i>recibe menos</span></div>`;

  return figura(
    id,
    svg,
    datos.map((d) => [d.etiqueta, (d.valor > 0 ? '+' : '') + d.valor, d.nota || '']),
    ['Servicio de Salud', 'Brecha', 'Mediana oficial'],
    leyenda,
  );
}

/** Embudo de tres etapas, con la rampa ordinal validada. */
export function embudo(id, etapas) {
  const max = Math.max(...etapas.map((e) => e.valor), 1);
  const W = 520, alto = 34;
  const H = etapas.length * (alto + 14);
  const tonos = ['var(--viz-o1)', 'var(--viz-o2)', 'var(--viz-o3)'];

  const marcas = etapas
    .map((e, i) => {
      const w = Math.max(3, ((W - 250) * e.valor) / max);
      const y = i * (alto + 14);
      const pct = ((e.valor / max) * 100).toFixed(0);
      return `
      <text x="164" y="${y + alto / 2 + 4}" text-anchor="end" font-size="11.5">${esc(e.etiqueta)}</text>
      <g class="marca">
        <rect x="172" y="${y}" width="${w}" height="${alto}" rx="4" fill="${tonos[i] || tonos[2]}"></rect>
        <text class="val" x="${172 + w + 8}" y="${y + alto / 2}" font-size="12.5" font-weight="600">${n(e.valor)}</text>
        <text x="${172 + w + 8}" y="${y + alto / 2 + 14}" font-size="9.5">${pct}% de los liberados</text>
        <title>${esc(e.etiqueta)}: ${n(e.valor)}</title>
      </g>`;
    })
    .join('');

  const svg = `<svg class="viz" viewBox="0 0 ${W} ${H}" role="img" aria-label="Embudo">${marcas}</svg>`;
  return figura(id, svg, etapas.map((e) => [e.etiqueta, n(e.valor)]), ['Etapa', 'Cupos']);
}

/** Barras agrupadas: dos series, leyenda obligatoria. */
export function agrupadas(id, grupos, series) {
  const max = Math.max(...grupos.flatMap((g) => series.map((s) => g[s.clave])), 1);
  const W = 520, H = 180, base = 138, x0 = 46;
  const anchoG = (W - x0 - 12) / grupos.length;
  const anchoB = (anchoG - 16) / series.length;

  const grilla = [0, 0.5, 1]
    .map((f) => {
      const y = base - f * (base - 16);
      return `<line class="grid" x1="${x0}" y1="${y}" x2="${W - 6}" y2="${y}"></line>
            <text x="${x0 - 6}" y="${y + 4}" text-anchor="end" font-size="10">$${((max * f) / 1e6).toFixed(0)}M</text>`;
    })
    .join('');

  const marcas = grupos
    .map(
      (g, i) =>
        series
          .map((s, j) => {
            const v = g[s.clave];
            const h = Math.max(2, ((base - 16) * v) / max);
            const x = x0 + i * anchoG + 8 + j * anchoB + 1;
            return `<g class="marca">
        <rect x="${x}" y="${base - h}" width="${anchoB - 2}" height="${h}" rx="4" fill="${s.color}"></rect>
        <title>${esc(g.etiqueta)} · ${esc(s.nombre)}: ${mm(v)}</title>
      </g>`;
          })
          .join('') +
        `<text x="${x0 + i * anchoG + anchoG / 2}" y="${base + 14}" text-anchor="middle" font-size="10.5">${esc(g.etiqueta)}</text>`,
    )
    .join('');

  const svg = `<svg class="viz" viewBox="0 0 ${W} ${H}" role="img" aria-label="Barras agrupadas">
      ${grilla}<line class="eje" x1="${x0}" y1="${base}" x2="${W - 6}" y2="${base}"></line>${marcas}</svg>`;

  const leyenda = `<div class="leyenda">${series
    .map((s) => `<span><i style="background:${s.color}"></i>${esc(s.nombre)}</span>`)
    .join('')}</div>`;

  return figura(
    id,
    svg,
    grupos.map((g) => [g.etiqueta].concat(series.map((s) => mm(g[s.clave])))),
    ['Escenario'].concat(series.map((s) => s.nombre)),
    leyenda,
  );
}
