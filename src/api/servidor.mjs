/**
 * Servidor del panel. Sin dependencias: solo node:http.
 *
 *   npm run panel   ->   http://localhost:8080
 *
 * Lo que este archivo sostiene, ademas de enrutar:
 *
 *  · cabeceras de seguridad equivalentes a helmet, escritas a mano porque son
 *    ocho lineas y agregar un paquete para eso es deuda gratis
 *  · CORS por lista exacta, sin comodines y sin reflejar el Origin recibido
 *  · techo de peticiones por IP, para que un bucle mal escrito no tumbe el panel
 *  · manejo central de errores con respuestas JSON de forma estable
 *  · archivos estaticos con lista blanca de extensiones y sin salir de /web
 *
 * ADVERTENCIA: prototipo de laboratorio. No apto para produccion.
 *  - sin autenticacion de profesional (la Ley 21.663 exige autenticacion fuerte);
 *    la identidad del funcionario se DECLARA en el panel, no se verifica
 *  - sin TLS
 *  - la auditoria vive en memoria y se pierde al reiniciar
 *  - opera exclusivamente sobre datos sinteticos
 */

import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join, normalize, resolve, sep } from 'node:path';

import { CONFIG, validarConfiguracion, verificarConfiguracion } from '../config.mjs';
import * as sesion from './sesion.mjs';
import * as debug from '../debug.mjs';
import * as vigilancia from './vigilancia.mjs';
import * as bandejas from './bandejas.mjs';
import * as eventos from './eventos.mjs';

const RAIZ = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const WEB = join(RAIZ, 'web');

// -- Seguridad ----------------------------------------------------------------

/**
 * Cabeceras de endurecimiento, aplicadas a toda respuesta.
 *
 * `script-src 'self'` es la que hace el trabajo: aunque alguien lograra
 * inyectar texto en el panel, no puede convertirlo en codigo. Por eso el panel
 * no tiene ni una linea de JavaScript en linea — todo vive en /web/js.
 *
 * `style-src` si permite atributos en linea, y esta declarado a proposito: el
 * generador de graficos SVG escribe estilos por marca. Es la excepcion, esta
 * acotada a estilos y no habilita ejecucion de nada.
 */
export function cabecerasSeguridad() {
  return {
    'content-security-policy': [
      "default-src 'self'",
      "script-src 'self'",
      "style-src 'self' 'unsafe-inline'",
      "img-src 'self' data:",
      "connect-src 'self'",
      "font-src 'self'",
      "base-uri 'none'",
      "form-action 'none'",
      "frame-ancestors 'none'",
      "object-src 'none'",
    ].join('; '),
    'x-content-type-options': 'nosniff',
    'x-frame-options': 'DENY',
    'referrer-policy': 'no-referrer',
    'permissions-policy': 'camera=(), microphone=(), geolocation=(), interest-cohort=()',
    'cross-origin-opener-policy': 'same-origin',
    'cross-origin-resource-policy': 'same-origin',
  };
}

/**
 * Resuelve CORS contra la lista exacta de origenes autorizados.
 *
 * Si la lista esta vacia no se emite ninguna cabecera de CORS y el navegador
 * aplica su politica de mismo origen, que es exactamente lo que se quiere
 * cuando el panel se sirve desde este mismo proceso.
 *
 * @param {string|undefined} origen  Cabecera Origin de la peticion
 * @returns {object} cabeceras a agregar (vacio si no corresponde)
 */
export function resolverCors(origen) {
  if (!origen || CONFIG.origenesPermitidos.length === 0) return {};
  if (!CONFIG.origenesPermitidos.includes(origen)) return {};
  return {
    'access-control-allow-origin': origen,
    'access-control-allow-methods': 'GET, POST, OPTIONS',
    'access-control-allow-headers': 'content-type, x-funcionario-id',
    'access-control-max-age': '600',
    vary: 'Origin',
  };
}

/**
 * Traduce una ruta de URL a un archivo dentro de /web, o null.
 *
 * Dos defensas: la ruta resuelta tiene que quedar dentro de /web —lo que mata
 * `../../.env`— y la extension tiene que estar en la lista blanca, para que un
 * archivo que se filtre a la carpeta no quede servible por accidente.
 */
const TIPOS = Object.freeze({
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.webmanifest': 'application/manifest+json',
});

export function rutaSegura(pathname) {
  const limpio = decodeURIComponent(pathname).split('?')[0];
  const relativo = normalize(limpio === '/' ? '/index.html' : limpio).replace(/^[/\\]+/, '');
  const destino = resolve(WEB, relativo);

  if (destino !== WEB && !destino.startsWith(WEB + sep)) return null;

  const punto = destino.lastIndexOf('.');
  const extension = punto === -1 ? '' : destino.slice(punto).toLowerCase();
  if (!TIPOS[extension]) return null;

  return { archivo: destino, tipo: TIPOS[extension] };
}

/**
 * Techo de peticiones por IP y por minuto.
 *
 * Ventana fija, un contador por IP. No pretende frenar un ataque distribuido:
 * frena el caso realista de un flujo de n8n mal configurado sondeando en bucle
 * y dejando sin panel a quien esta operando.
 */
const contadores = new Map();

export function dentroDelLimite(ip, ahora = Date.now()) {
  const ventana = Math.floor(ahora / 60000);
  const actual = contadores.get(ip);

  if (!actual || actual.ventana !== ventana) {
    contadores.set(ip, { ventana, cuenta: 1 });
    if (contadores.size > 5000) {
      for (const [clave, v] of contadores) if (v.ventana !== ventana) contadores.delete(clave);
    }
    return true;
  }

  actual.cuenta += 1;
  return actual.cuenta <= CONFIG.limitePorMinuto;
}

// -- Utilidades de peticion ---------------------------------------------------

const json = (res, cuerpo, codigo = 200, extra = {}) => {
  const texto = JSON.stringify(cuerpo);
  res.writeHead(codigo, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(texto),
    'cache-control': 'no-store',
    ...cabecerasSeguridad(),
    ...extra,
  });
  res.end(texto);
};

/** Error con codigo estable, para que el cliente no tenga que leer prosa. */
class ErrorApi extends Error {
  constructor(codigo, mensaje, http = 400) {
    super(mensaje);
    this.codigo = codigo;
    this.http = http;
  }
}

async function cuerpoJson(req) {
  const trozos = [];
  let bytes = 0;
  for await (const t of req) {
    bytes += t.length;
    if (bytes > 64 * 1024) throw new ErrorApi('CUERPO_DEMASIADO_GRANDE', 'El cuerpo supera 64 KB.', 413);
    trozos.push(t);
  }
  if (bytes === 0) return {};
  try {
    return JSON.parse(Buffer.concat(trozos).toString('utf8'));
  } catch {
    throw new ErrorApi('JSON_INVALIDO', 'El cuerpo no es JSON valido.', 400);
  }
}

/**
 * Identifica a quien opera.
 *
 * No es autenticacion y no se presenta como tal: el panel DECLARA quien es y el
 * backend solo verifica que ese id exista en la nomina configurada. Sirve para
 * repartir la bandeja y para que la auditoria registre un responsable; no
 * sustituye la autenticacion fuerte que exige la Ley 21.663 y que un piloto con
 * datos reales tendria que implementar antes de nada.
 *
 * @throws {ErrorApi} si el id no existe en la nomina
 */
function revisorDe(entrada, req) {
  const id = String(entrada?.id ?? req?.headers['x-funcionario-id'] ?? '').trim();
  if (!id) throw new ErrorApi('FUNCIONARIO_REQUERIDO', 'Falta el id de la persona que opera.', 400);

  const persona = bandejas.funcionario(id);
  if (!persona) throw new ErrorApi('FUNCIONARIO_DESCONOCIDO', `El id "${id}" no esta en la nomina configurada.`, 403);

  return { id: persona.id, rol: persona.rol, nombre: persona.nombre };
}

// -- Rutas --------------------------------------------------------------------

const RUTAS = {
  /** Sonda de vida, para n8n y para cualquier supervisor de procesos. */
  'GET /api/salud': () => ({ ok: true, modo: CONFIG.modoMock ? 'MOCK' : 'CLAUDE', ts: Date.now() }),

  'GET /api/estado': () => sesion.estado(),
  'GET /api/funcionarios': () => ({ funcionarios: bandejas.funcionarios() }),

  'POST /api/reiniciar': async (req) => {
    const { pacientes } = await cuerpoJson(req);
    return sesion.reiniciar({ pacientes: Number(pacientes) || 900 });
  },
  'POST /api/procesar': async (req) => {
    const { cupoId } = await cuerpoJson(req);
    if (!cupoId) throw new ErrorApi('CUPO_REQUERIDO', 'Falta cupoId.', 400);
    const r = await sesion.procesarCupo(String(cupoId));
    return { ...r, estado: sesion.estado() };
  },
  'POST /api/procesar-todo': async () => sesion.procesarTodo(),

  /**
   * La compuerta humana. Unica ruta que produce un efecto sensible, y exige
   * una persona identificada de la nomina: ningun proceso automatico puede
   * llegar aqui con un id inventado.
   */
  'POST /api/aprobacion': async (req) => {
    const { decision, revisor, motivo } = await cuerpoJson(req);
    if (decision !== 'APROBAR' && decision !== 'RECHAZAR') {
      throw new ErrorApi('DECISION_INVALIDA', 'decision debe ser APROBAR o RECHAZAR.', 400);
    }
    const quien = revisorDe(revisor, req);
    const r = sesion.resolverAprobacion(decision, quien, String(motivo ?? '').slice(0, 200));
    return { ...r, estado: sesion.estado() };
  },

  'POST /api/responder': async (req) => {
    const { texto } = await cuerpoJson(req);
    const r = await sesion.responderOferta(String(texto ?? '').slice(0, 500));
    return { ...r, estado: sesion.estado() };
  },
  'POST /api/equidad': async () => ({ equidad: await sesion.auditarEquidad(), estado: sesion.estado() }),

  // -- Modo debug -----------------------------------------------------------
  // Solo toca parametros del escenario. Los invariantes del servicio (compuerta
  // humana, huella, auditoria, allowlists, salvaguarda de equidad) no estan
  // expuestos aqui ni en ninguna otra ruta, y hay una prueba que lo verifica.
  'GET /api/debug': () => ({ parametros: debug.parametros(), noAjustables: debug.INVARIANTES_NO_AJUSTABLES }),
  'POST /api/debug': async (req) => {
    const cambios = await cuerpoJson(req);
    const r = debug.ajustar(cambios);
    return { ...r, estado: sesion.estado() };
  },
  'POST /api/debug/restablecer': () => ({ parametros: debug.restablecer(), estado: sesion.estado() }),
  'POST /api/debug/pacientes': async (req) => {
    const { cuantos } = await cuerpoJson(req);
    const r = sesion.agregarPacientes(cuantos);
    return { ...r, estado: sesion.estado() };
  },

  // -- Vigilancia (superficie del agente de n8n) ----------------------------
  //
  // Deliberadamente NO existe aqui ninguna ruta que apruebe. El agente detecta,
  // clasifica, prioriza, REPARTE y empuja el flujo hasta la compuerta humana;
  // cruzarla sigue siendo un acto de una persona. Ver src/api/vigilancia.mjs.
  'GET /api/vigilancia': () => vigilancia.tickets(sesion.estado(), sesion.ultimaEquidad()),
  'POST /api/vigilancia/barrer': async (req) => {
    const { limite } = await cuerpoJson(req);
    return sesion.barrerCuposPendientes(Number(limite) || 5);
  },

  // -- Bandejas por persona -------------------------------------------------
  //
  // Repartir no es autorizar: tomar un ticket reserva el caso para que dos
  // personas no trabajen lo mismo, y nada mas. La compuerta sigue despues.
  'GET /api/bandeja': (req, url) => {
    const id = url.searchParams.get('funcionario');
    const quien = revisorDe({ id }, req);
    return vigilancia.bandejaDe(sesion.estado(), sesion.ultimaEquidad(), quien.id);
  },
  'POST /api/bandeja/tomar': async (req) => {
    const { ticketId, funcionario } = await cuerpoJson(req);
    if (!ticketId) throw new ErrorApi('TICKET_REQUERIDO', 'Falta ticketId.', 400);
    const quien = revisorDe({ id: funcionario }, req);
    const r = bandejas.tomar(String(ticketId), quien.id);
    if (r.ok) eventos.publicar('TICKET_TOMADO', { ticketId, funcionarioId: quien.id });
    return r;
  },
  'POST /api/bandeja/soltar': async (req) => {
    const { ticketId, funcionario } = await cuerpoJson(req);
    if (!ticketId) throw new ErrorApi('TICKET_REQUERIDO', 'Falta ticketId.', 400);
    const quien = revisorDe({ id: funcionario }, req);
    const r = bandejas.soltar(String(ticketId), quien.id);
    if (r.ok && r.liberado) eventos.publicar('TICKET_LIBERADO', { ticketId, funcionarioId: quien.id });
    return r;
  },
};

// -- Servidor -----------------------------------------------------------------

export const servidor = createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host ?? 'localhost'}`);
  const clave = `${req.method} ${url.pathname}`;
  const cors = resolverCors(req.headers.origin);

  try {
    if (req.method === 'OPTIONS') {
      res.writeHead(204, { ...cabecerasSeguridad(), ...cors });
      return res.end();
    }

    const ip = req.socket.remoteAddress ?? 'desconocida';
    if (!dentroDelLimite(ip)) {
      return json(res, { ok: false, error: 'DEMASIADAS_PETICIONES', mensaje: `Techo de ${CONFIG.limitePorMinuto} por minuto.` }, 429, {
        ...cors,
        'retry-after': '60',
      });
    }

    // Tiempo real hacia el panel. Se queda abierta; no pasa por `json()`.
    if (clave === 'GET /api/eventos') {
      if (!eventos.suscribir(res)) {
        return json(res, { ok: false, error: 'DEMASIADOS_CLIENTES', mensaje: 'Techo de conexiones de eventos alcanzado.' }, 503, cors);
      }
      return undefined;
    }

    const manejador = RUTAS[clave];
    if (manejador) return json(res, await manejador(req, url), 200, cors);

    if (req.method === 'GET') {
      const estatico = rutaSegura(url.pathname);
      if (estatico) {
        try {
          const contenido = await readFile(estatico.archivo);
          res.writeHead(200, {
            'content-type': estatico.tipo,
            'cache-control': 'no-cache',
            ...cabecerasSeguridad(),
          });
          return res.end(contenido);
        } catch {
          /* cae al 404 de mas abajo */
        }
      }
    }

    return json(res, { ok: false, error: 'RUTA_NO_ENCONTRADA', ruta: clave }, 404, cors);
  } catch (error) {
    // Manejo central. Un error esperado sale con su codigo; uno inesperado sale
    // como 500 sin filtrar la traza, que es informacion util para quien ataca.
    const esperado = error instanceof ErrorApi;
    if (!esperado) console.error('[panel] error no controlado:', error);
    return json(
      res,
      {
        ok: false,
        error: esperado ? error.codigo : 'ERROR_INTERNO',
        mensaje: esperado ? error.message : 'Error interno del servidor.',
        ruta: clave,
        ts: Date.now(),
      },
      esperado ? error.http : 500,
      cors,
    );
  }
});

/** Arranca el panel. Se exporta para que las pruebas puedan no arrancarlo. */
export function arrancar() {
  validarConfiguracion();

  servidor.listen(CONFIG.puerto, () => {
    const modo = verificarConfiguracion();
    console.log('');
    console.log('  Dashboard Lista de Espera  ·  panel de operacion');
    console.log(`  http://localhost:${CONFIG.puerto}`);
    console.log(`  Modo: ${modo.modo}${modo.modelo ? ` (${modo.modelo})` : ` — ${modo.motivo}`}`);
    console.log(`  Bandejas: ${CONFIG.funcionarios.length} personas configuradas`);
    console.log(`  Tiempo real: SSE en /api/eventos${CONFIG.n8nWebhookUrl ? ' + webhook a n8n' : ' (sin webhook de n8n)'}`);
    console.log('  Datos de personas sinteticos. Distribuciones oficiales MINSAL Glosa 06 1T-2026.');
    console.log('');
    sesion.reiniciar({ pacientes: 900 });
  });

  return servidor;
}

// Solo arranca si se ejecuta directamente (`npm run panel`). Importarlo desde
// una prueba no debe abrir un puerto.
if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  try {
    arrancar();
  } catch (error) {
    console.error(`\n${error.message}\n`);
    process.exit(1);
  }
}
