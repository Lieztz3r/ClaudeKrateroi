/**
 * Piezas de interfaz compartidas: formato, iconos, avisos y dialogos.
 *
 * Todo se construye con HTML plano y `innerHTML`, sin framework y sin build.
 * La contrapartida de esa decision es que TODO texto que venga del backend pasa
 * por `esc()` antes de entrar al DOM. La politica de seguridad del servidor
 * bloquea la ejecucion de scripts en linea, asi que un texto inyectado no puede
 * convertirse en codigo; escapar igual es la segunda capa.
 *
 * Los iconos son SVG en linea. No se descarga ninguna libreria: el panel tiene
 * que verse igual sin red, que es la misma razon por la que existe el modo MOCK.
 */

export const $ = (s, r = document) => r.querySelector(s);
export const $$ = (s, r = document) => [...r.querySelectorAll(s)];

export const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

export const n = (v) => Number(v ?? 0).toLocaleString('es-CL');
export const pct1 = (v) => Number(v ?? 0).toFixed(1);
export const mm = (v) => '$' + (Number(v ?? 0) / 1e6).toLocaleString('es-CL', { maximumFractionDigits: 1 }) + ' M';
export const clp = (v) => Number(v ?? 0).toLocaleString('es-CL', { style: 'currency', currency: 'CLP', maximumFractionDigits: 0 });
export const hora = (ts) => new Date(ts).toLocaleTimeString('es-CL', { hour12: false });

/** Iniciales de un nombre, para el avatar. */
export const iniciales = (nombre) =>
  String(nombre ?? '')
    .split(/[\s·]+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0]?.toUpperCase() ?? '')
    .join('') || '··';

// ── Iconos ───────────────────────────────────────────────────────────────────

const TRAZOS = {
  bandeja: ['M22 12h-6l-2 3h-4l-2-3H2', 'M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z'],
  panorama: ['M3 3v18h18', 'M18 17V9', 'M13 17V5', 'M8 17v-3'],
  equidad: ['M12 3v18', 'M5 7h14', 'm5 7-3 6h6z', 'm19 7-3 6h6z'],
  impacto: ['M12 2v20', 'M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6'],
  auditoria: ['M15 12h-5', 'M15 8h-5', 'M19 17V5a2 2 0 0 0-2-2H4', 'M8 21h12a2 2 0 0 0 2-2v-1a1 1 0 0 0-1-1H11a1 1 0 0 0-1 1v1a2 2 0 1 1-4 0V5a2 2 0 1 0-4 0v2a1 1 0 0 0 1 1h3'],
  debug: ['M10 2v7.31', 'M14 9.3V1.99', 'M8.5 2h7', 'M14 9.3a6.5 6.5 0 1 1-4 0', 'M5.52 16h12.96'],
  personas: ['M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2', 'M22 21v-2a4 4 0 0 0-3-3.87', 'M16 3.13a4 4 0 0 1 0 7.75'],
  reloj: ['M12 6v6l4 2'],
  calendario: ['M8 2v4', 'M16 2v4', 'M3 10h18', 'M5 4h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z'],
  chispa: ['m12 3-1.9 5.8a2 2 0 0 1-1.287 1.288L3 12l5.8 1.9a2 2 0 0 1 1.288 1.287L12 21l1.9-5.8a2 2 0 0 1 1.287-1.288L21 12l-5.8-1.9a2 2 0 0 1-1.288-1.287z'],
  check: ['M20 6 9 17l-5-5'],
  equis: ['M18 6 6 18', 'm6 6 12 12'],
  alerta: ['m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3', 'M12 9v4', 'M12 17h.01'],
  recinto: ['M12 6v4', 'M14 14h-4', 'M14 18h-4', 'M14 8h-4', 'M18 12h2a2 2 0 0 1 2 2v6a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2v-6a2 2 0 0 1 2-2h2', 'M18 22V4a2 2 0 0 0-2-2H8a2 2 0 0 0-2 2v18'],
  lugar: ['M20 10c0 4.993-5.539 10.193-7.399 11.799a1 1 0 0 1-1.202 0C9.539 20.193 4 14.993 4 10a8 8 0 0 1 16 0'],
  telefono: ['M13.832 16.568a1 1 0 0 0 1.213-.303l.355-.465A2 2 0 0 1 17 15h3a2 2 0 0 1 2 2v3a2 2 0 0 1-2 2A18 18 0 0 1 2 4a2 2 0 0 1 2-2h3a2 2 0 0 1 2 2v3a2 2 0 0 1-.8 1.6l-.468.351a1 1 0 0 0-.292 1.233 14 14 0 0 0 6.392 6.384'],
  descarte: ['m4.9 4.9 14.2 14.2'],
  pulso: ['M22 12h-2.48a2 2 0 0 0-1.93 1.46l-2.35 8.36a.25.25 0 0 1-.48 0L9.24 2.18a.25.25 0 0 0-.48 0l-2.35 8.36A2 2 0 0 1 4.49 12H2'],
  flecha: ['M5 12h14', 'm12 5 7 7-7 7'],
  chevron: ['m9 18 6-6-6-6'],
  escudo: ['M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z', 'm9 12 2 2 4-4'],
  mano: ['M18 11V6a2 2 0 0 0-2-2a2 2 0 0 0-2 2', 'M14 10V4a2 2 0 0 0-2-2a2 2 0 0 0-2 2v2', 'M10 10.5V6a2 2 0 0 0-2-2a2 2 0 0 0-2 2v8', 'M18 8a2 2 0 1 1 4 0v6a8 8 0 0 1-8 8h-2c-2.8 0-4.5-.86-5.99-2.34l-3.6-3.6a2 2 0 0 1 2.83-2.82L7 15'],
};

const CIRCULOS = { reloj: [12, 12, 10], descarte: [12, 12, 10], lugar: [12, 10, 3], personas: [9, 7, 4] };

/**
 * Devuelve un icono SVG en linea.
 *
 * @param {keyof TRAZOS} nombre
 * @param {string} [clase]
 */
export function icono(nombre, clase = 'icono') {
  const trazos = TRAZOS[nombre] ?? [];
  const circulo = CIRCULOS[nombre];
  return `<svg class="${esc(clase)}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"
    stroke-linecap="round" stroke-linejoin="round" width="16" height="16" aria-hidden="true">${
    circulo ? `<circle cx="${circulo[0]}" cy="${circulo[1]}" r="${circulo[2]}"></circle>` : ''
  }${trazos.map((d) => `<path d="${d}"></path>`).join('')}</svg>`;
}

// ── Bloques ──────────────────────────────────────────────────────────────────

/** Tarjeta de indicador. */
export const kpi = (valor, rotulo, detalle, destacado) => `
  <div class="kpi ${destacado ? 'destacado' : ''}">
    <span class="rotulo">${esc(rotulo)}</span>
    <span class="valor">${esc(valor)}</span>
    ${detalle ? `<span class="detalle">${esc(detalle)}</span>` : ''}
  </div>`;

/** Tarjeta con cabecera opcional. */
export const card = (titulo, contenido, opciones = {}) => `
  <section class="card ${opciones.clase ?? ''}">
    ${titulo ? `<header><h3>${opciones.icono ? icono(opciones.icono) : ''}${esc(titulo)}</h3>
      ${opciones.descripcion ? `<p>${esc(opciones.descripcion)}</p>` : ''}</header>` : ''}
    <div class="contenido">${contenido}</div>
  </section>`;

export const badge = (texto, variante = 'secondary') =>
  `<span class="badge badge-${variante}">${esc(texto)}</span>`;

export const progreso = (porcentaje, etiqueta) => `
  <div class="progreso" role="img" aria-label="${esc(etiqueta ?? `${Math.round(porcentaje)}%`)}">
    <span style="width:${Math.max(0, Math.min(100, porcentaje))}%"></span>
  </div>`;

/**
 * Urgencia por horas de aviso. Menos horas = la ventana se cierra antes.
 * El corte de 12 h no es estetico: bajo eso no alcanza a contactarse,
 * verificarse y trasladarse a nadie sin que el cupo se pierda.
 */
export function etiquetaHoras(horas) {
  const nivel = horas < 12 ? 'critica' : horas < 24 ? 'alta' : 'normal';
  return `<span class="horas horas-${nivel}">${icono('reloj')}${n(horas)} h de aviso</span>`;
}

export const vacio = (titulo, detalle) => `
  <div class="vacio-caja">
    <span class="icono">${icono('check')}</span>
    <strong>${esc(titulo)}</strong>
    <p>${esc(detalle)}</p>
  </div>`;

// ── Avisos flotantes ─────────────────────────────────────────────────────────

/**
 * Aviso efimero. Patron de sonner, sin la libreria.
 *
 * @param {'ok'|'error'|'aviso'|'info'} tono
 * @param {string} titulo
 * @param {string} [detalle]
 */
export function aviso(tono, titulo, detalle) {
  const caja = $('#avisos');
  if (!caja) return;

  const el = document.createElement('div');
  el.className = `aviso aviso-${tono}`;
  el.innerHTML = `<strong>${esc(titulo)}</strong>${detalle ? `<span>${esc(detalle)}</span>` : ''}`;
  caja.append(el);

  setTimeout(() => {
    el.style.opacity = '0';
    setTimeout(() => el.remove(), 200);
  }, tono === 'error' ? 8000 : 5000);
}

/** Region viva para lectores de pantalla. */
export const anunciar = (texto) => {
  const el = $('#anuncio');
  if (el) el.textContent = texto;
};

// ── Dialogo ──────────────────────────────────────────────────────────────────

/**
 * Abre el dialogo modal con contenido propio.
 *
 * @param {string} html  Contenido interior
 * @param {(raiz: HTMLElement, cerrar: () => void) => void} [alMontar]
 */
export function dialogo(html, alMontar) {
  const d = $('#dialogo');
  if (!d) return;

  d.innerHTML = `<div class="dialogo">${html}</div>`;
  const cerrar = () => d.close();
  alMontar?.(d, cerrar);
  d.showModal();
}

// ── Tablas gemelas de los graficos ───────────────────────────────────────────

/** Conecta los botones de "Ver tabla" que emite cada figura. */
export function activarTablas(raiz) {
  for (const b of $$('[data-tabla]', raiz)) {
    b.onclick = () => {
      const t = $('#tabla-' + b.dataset.tabla, raiz);
      if (!t) return;
      const abierto = !t.hidden;
      t.hidden = abierto;
      b.setAttribute('aria-expanded', String(!abierto));
      b.textContent = abierto ? 'Ver tabla' : 'Ocultar tabla';
    };
  }
}

/**
 * Recurso remoto que sobrevive al repintado del panel.
 *
 * El panel repinta entero cada vez que el servidor emite un evento: `pintar()`
 * vacia `#principal` y vuelve a llamar al `render` de la vista activa. Una vista
 * que pide sus datos dentro de `render` queda entonces atrapada en un ciclo —
 * se borra, muestra "cargando", y cuando la respuesta llega ya viene el
 * siguiente evento. Durante una ronda del agente eso es un parpadeo continuo y
 * una peticion redundante por evento.
 *
 * El arreglo es guardar el ultimo valor FUERA del DOM. La vista se repinta al
 * instante con lo que ya tenia y la peticion nueva solo reemplaza el contenido
 * cuando llega. Es el mismo problema que tuvo la vista de Equidad, cuyo
 * resultado vivia unicamente en el DOM y desaparecia en el primer repintado.
 *
 * Ademas resuelve la carrera: si dos peticiones se solapan, la que responde
 * tarde se descarta aunque conteste ultima. Sin esto, la respuesta lenta de una
 * consulta vieja puede sobrescribir a la rapida de la consulta actual, y la
 * vista termina mostrando el resultado de un filtro que ya nadie tiene puesto.
 *
 * @param {(...args: any[]) => Promise<any>} cargador
 */
export function recurso(cargador) {
  let valor = null;
  let generacion = 0;

  return {
    /** Lo ultimo que se cargo con exito, o `null` si nunca hubo nada. */
    get valor() {
      return valor;
    },

    /** `true` si ya hay algo que pintar sin esperar a la red. */
    get listo() {
      return valor !== null;
    },

    /**
     * Pide de nuevo. Devuelve el valor si esta peticion sigue siendo la vigente,
     * o `null` si otra la adelanto — en ese caso quien llama no debe pintar.
     */
    async refrescar(...args) {
      const mia = ++generacion;
      const nuevo = await cargador(...args);
      if (mia !== generacion) return null;
      valor = nuevo;
      return valor;
    },
  };
}
