/**
 * Servidor del panel. Sin dependencias: solo node:http.
 *
 *   npm run panel   ->   http://localhost:8080
 *
 * ADVERTENCIA: prototipo de laboratorio. No apto para produccion.
 *  - sin autenticacion de profesional (la Ley 21.663 exige autenticacion fuerte)
 *  - sin TLS
 *  - la auditoria vive en memoria y se pierde al reiniciar
 *  - opera exclusivamente sobre datos sinteticos
 */

import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import { CONFIG, verificarConfiguracion } from '../config.mjs';
import * as sesion from './sesion.mjs';
import * as debug from '../debug.mjs';
import * as vigilancia from './vigilancia.mjs';

const RAIZ = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

const json = (res, cuerpo, codigo = 200) => {
  const texto = JSON.stringify(cuerpo);
  res.writeHead(codigo, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(texto),
    'cache-control': 'no-store',
  });
  res.end(texto);
};

async function cuerpoJson(req) {
  const trozos = [];
  let bytes = 0;
  for await (const t of req) {
    bytes += t.length;
    if (bytes > 64 * 1024) throw new Error('CUERPO_DEMASIADO_GRANDE');
    trozos.push(t);
  }
  if (bytes === 0) return {};
  return JSON.parse(Buffer.concat(trozos).toString('utf8'));
}

const RUTAS = {
  'GET /api/estado': () => sesion.estado(),
  'POST /api/reiniciar': async (req) => {
    const { pacientes } = await cuerpoJson(req);
    return sesion.reiniciar({ pacientes: Number(pacientes) || 900 });
  },
  'POST /api/procesar': async (req) => {
    const { cupoId } = await cuerpoJson(req);
    const r = await sesion.procesarCupo(String(cupoId));
    return { ...r, estado: sesion.estado() };
  },
  'POST /api/procesar-todo': async () => sesion.procesarTodo(),
  'POST /api/aprobacion': async (req) => {
    const { decision, revisor } = await cuerpoJson(req);
    const r = sesion.resolverAprobacion(decision === 'APROBAR' ? 'APROBAR' : 'RECHAZAR', {
      id: revisor?.id ?? 'funcionario-01',
      rol: revisor?.rol ?? 'FUNCIONARIO',
    });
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
  // clasifica, prioriza y empuja el flujo hasta la compuerta humana; cruzarla
  // sigue siendo un acto de una persona. Ver src/api/vigilancia.mjs.
  'GET /api/vigilancia': () => vigilancia.tickets(sesion.estado(), sesion.ultimaEquidad()),
  'POST /api/vigilancia/barrer': async (req) => {
    const { limite } = await cuerpoJson(req);
    return sesion.barrerCuposPendientes(Number(limite) || 5);
  },
};

const servidor = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const clave = `${req.method} ${url.pathname}`;

  try {
    if (clave === 'GET /' || clave === 'GET /index.html') {
      const html = await readFile(join(RAIZ, 'web', 'index.html'));
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      return res.end(html);
    }

    const manejador = RUTAS[clave];
    if (!manejador) return json(res, { error: 'RUTA_NO_ENCONTRADA', ruta: clave }, 404);

    return json(res, await manejador(req));
  } catch (error) {
    return json(res, { error: error.message }, 500);
  }
});

servidor.listen(CONFIG.puerto, () => {
  const modo = verificarConfiguracion();
  console.log('');
  console.log('  Dashboard Lista de Espera  ·  panel de operacion');
  console.log(`  http://localhost:${CONFIG.puerto}`);
  console.log(`  Modo: ${modo.modo}${modo.modelo ? ` (${modo.modelo})` : ` — ${modo.motivo}`}`);
  console.log('  Datos de personas sinteticos. Distribuciones oficiales MINSAL Glosa 06 1T-2026.');
  console.log('');
  sesion.reiniciar({ pacientes: 900 });
});
