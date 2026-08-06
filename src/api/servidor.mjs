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

/**
 * Agentes que se pueden invocar desde fuera del panel.
 *
 * El supervisor queda fuera: su unica herramienta util es `delegar`, y dejar
 * que un proceso externo encadene agentes por dentro del modelo esconde
 * justamente lo que el flujo de n8n existe para hacer visible.
 */
const AGENTES_EXPUESTOS = new Set(['capacidad', 'emparejamiento', 'barreras', 'preconsulta', 'equidad']);

/**
 * Contexto opcional que acompaña a una invocacion de agente.
 *
 * Lista blanca de cuatro campos de texto, todos recortados. No es un canal de
 * datos: es el puente minimo para que el modo MOCK sepa sobre que cupo actua.
 * Aceptar el objeto tal como llega convertiria este endpoint en una via para
 * inyectar cualquier clave al guion del agente.
 */
function contextoDeAgente(bruto) {
  if (!bruto || typeof bruto !== 'object' || Array.isArray(bruto)) return {};
  const limpio = {};
  for (const clave of ['cupoId', 'pacienteId', 'especialidad', 'textoPaciente']) {
    if (typeof bruto[clave] === 'string' && bruto[clave].trim()) limpio[clave] = bruto[clave].trim().slice(0, 500);
  }
  return limpio;
}

const RUTAS = {
  /** Sonda de vida, para n8n y para cualquier supervisor de procesos. */
  'GET /api/salud': () => ({ ok: true, modo: CONFIG.modo, modelo: CONFIG.modoMock ? null : CONFIG.modelo, ts: Date.now() }),

  'GET /api/estado': () => sesion.estado(),
  'GET /api/funcionarios': () => ({ funcionarios: bandejas.funcionarios() }),

  /**
   * Un cupo, solo con sus datos administrativos.
   *
   * Existe para que un flujo pueda decidir su siguiente nodo sin descargar el
   * estado completo del panel —que son cientos de kilobytes— en cada paso.
   */
  'GET /api/cupo': (req, url) => {
    const id = String(url.searchParams.get('id') ?? '').trim();
    if (!id) throw new ErrorApi('CUPO_REQUERIDO', 'Falta el parametro id.', 400);
    const cupo = sesion.cupo(id);
    if (!cupo) throw new ErrorApi('CUPO_INEXISTENTE', `No existe el cupo ${id}.`, 404);
    return cupo;
  },

  /**
   * Calendario por bloques horarios.
   *
   * Va aparte de /api/estado a proposito: son ~1.300 bloques y no tienen por
   * que viajar en cada sondeo del panel.
   */
  'GET /api/agenda': (req, url) =>
    sesion.agenda({
      dia: url.searchParams.get('dia') ?? undefined,
      servicioSalud: url.searchParams.get('servicio') ?? undefined,
      especialidad: url.searchParams.get('especialidad') ?? undefined,
    }),

  /**
   * Ejecuta UN agente y devuelve lo que produjo.
   *
   * Es la superficie que consume cada flujo de n8n. Tres cosas que no cambian
   * por venir de aqui, y que hay pruebas que lo verifican:
   *
   *  · el agente sigue viendo solo su allowlist de herramientas;
   *  · toda entrada que proponga se valida contra su esquema;
   *  · si abre una compuerta, la ejecucion se detiene y devuelve
   *    ESPERANDO_AUTORIZACION_HUMANA. No existe aqui —ni en ninguna otra ruta—
   *    forma de aprobar desde un proceso automatico.
   *
   * El supervisor no se expone: delega en otros agentes, y encadenar agentes es
   * justamente lo que hace el flujo de n8n de forma visible y auditable.
   */
  'POST /api/agente': async (req) => {
    const { agente, objetivo, contexto } = await cuerpoJson(req);
    const id = String(agente ?? '').trim();

    if (!AGENTES_EXPUESTOS.has(id)) {
      throw new ErrorApi('AGENTE_DESCONOCIDO', `Agentes disponibles: ${[...AGENTES_EXPUESTOS].join(', ')}.`, 400);
    }
    const tarea = String(objetivo ?? '').trim();
    if (tarea.length < 10) throw new ErrorApi('OBJETIVO_REQUERIDO', 'Falta un objetivo de al menos 10 caracteres.', 400);

    return sesion.correrAgente(id, tarea.slice(0, 2000), contextoDeAgente(contexto));
  },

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

/**
 * Rutas declaradas, como `METODO /ruta`.
 *
 * Se exporta para que una prueba compruebe que ningun flujo de n8n apunte a un
 * endpoint que no existe. Un flujo que llama a una ruta inexistente no falla al
 * importarse: falla en la demo.
 */
export const rutas = () => [...Object.keys(RUTAS), 'GET /api/eventos'];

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
            // `no-store`, no `no-cache`. Este panel no tiene build ni nombres
            // de archivo con hash, asi que un JS servido desde la cache del
            // navegador es codigo viejo corriendo contra un backend nuevo — y
            // se manifiesta como un fallo de comportamiento que no existe en el
            // repositorio. Ya paso una vez con la vista de equidad: el arreglo
            // estaba puesto y la pestaña seguia ejecutando la version anterior.
            //
            // `no-cache` obliga a revalidar, pero sin ETag ni Last-Modified la
            // revalidacion depende de la heuristica del navegador. En localhost,
            // con archivos de kilobytes, no almacenar no cuesta nada.
            'cache-control': 'no-store',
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
    //
    // Un fallo del PROVEEDOR del modelo se distingue de un fallo propio y sale
    // como 502 con su codigo. Que "la cuenta no tiene creditos" llegue al panel
    // como "Error interno del servidor" es media hora de diagnostico en el peor
    // momento posible, y ademas es falso: el sistema funciona, el que no
    // responde es un tercero.
    const esperado = error instanceof ErrorApi;
    const deProveedor = error?.name === 'ErrorProveedor';
    if (!esperado && !deProveedor) console.error('[panel] error no controlado:', error);
    else if (deProveedor) console.error(`[panel] ${error.codigo}: ${error.message}`);

    return json(
      res,
      {
        ok: false,
        error: esperado ? error.codigo : deProveedor ? error.codigo : 'ERROR_INTERNO',
        mensaje: esperado || deProveedor ? error.message : 'Error interno del servidor.',
        ruta: clave,
        ts: Date.now(),
      },
      esperado ? error.http : deProveedor ? 502 : 500,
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
