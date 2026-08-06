/**
 * Bus de eventos del panel: tiempo real hacia adentro y hacia afuera.
 *
 * El panel original era de sondeo: pintaba lo que traia `GET /api/estado` y no
 * se enteraba de nada hasta que alguien apretaba un boton. Con dos personas
 * operando la misma bolsa eso se rompe solo — la segunda ve un cupo que la
 * primera ya tomo.
 *
 * Aqui hay dos salidas, y la diferencia entre ambas es deliberada:
 *
 *   · SSE (`GET /api/eventos`)  → al panel, mismo origen, sesion del prestador.
 *   · Webhook (`N8N_WEBHOOK_URL`) → al agente de vigilancia, fuera del proceso.
 *
 * Lo que sale por el webhook va MINIMIZADO: se eliminan de raiz las claves que
 * puedan identificar a una persona. No es una convencion de estilo, es la misma
 * minimizacion que se aplica al contexto que recibe el modelo, y hay una prueba
 * que la verifica.
 *
 * Ningun evento de este bus ejecuta nada. Notifica. Cruzar la compuerta humana
 * sigue requiriendo una persona.
 */

import { CONFIG } from '../config.mjs';

/** Claves que jamas salen del proceso hacia un sistema externo. */
const CLAVES_SENSIBLES = /paciente|rut|nombre|telefono|tel[eé]fono|correo|email|direccion|direcci[oó]n|lectura|preconsulta/i;

/** Suscriptores SSE vivos. */
const clientes = new Set();

let secuencia = 0;

/**
 * Copia profunda sin las claves que identifican a una persona.
 *
 * Se filtra por nombre de clave y no por contenido a proposito: es la unica
 * forma de que agregar un campo nuevo al estado no abra una fuga silenciosa.
 * Un campo que deba viajar tiene que llamarse de otro modo, y eso obliga a
 * pensarlo.
 *
 * @param {unknown} valor
 * @returns {unknown} estructura equivalente sin datos personales
 */
export function minimizar(valor) {
  if (Array.isArray(valor)) return valor.map(minimizar);
  if (valor && typeof valor === 'object') {
    const salida = {};
    for (const [clave, v] of Object.entries(valor)) {
      if (CLAVES_SENSIBLES.test(clave)) continue;
      salida[clave] = minimizar(v);
    }
    return salida;
  }
  return valor;
}

/**
 * Registra un cliente SSE.
 *
 * @param {import('node:http').ServerResponse} res
 * @returns {boolean} false si se alcanzo el techo de conexiones
 */
export function suscribir(res) {
  if (clientes.size >= CONFIG.maxClientesEventos) return false;

  res.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-store',
    connection: 'keep-alive',
    'x-accel-buffering': 'no',
  });
  res.write(`retry: 3000\n\n`);

  clientes.add(res);
  res.on('close', () => clientes.delete(res));
  return true;
}

/** Cantidad de paneles conectados. Se publica en el estado, para que se vea. */
export const clientesConectados = () => clientes.size;

/**
 * Emite un evento a los paneles conectados y, si esta configurado, al agente.
 *
 * Nunca lanza: un fallo de notificacion no puede tumbar la operacion que lo
 * origino. Un cupo se recupera igual aunque el webhook de n8n este caido.
 *
 * @param {string} tipo   Codigo estable, en mayusculas
 * @param {object} datos  Cuerpo del evento
 * @param {{empujar?: boolean}} [opciones]  `empujar: true` lo manda tambien a n8n
 */
export function publicar(tipo, datos = {}, opciones = {}) {
  const evento = { seq: ++secuencia, tipo, ts: Date.now(), ...datos };
  const texto = `event: ${tipo}\ndata: ${JSON.stringify(evento)}\n\n`;

  for (const res of clientes) {
    try {
      res.write(texto);
    } catch {
      clientes.delete(res);
    }
  }

  if (opciones.empujar) empujarAAgente(evento);
  return evento;
}

/**
 * Empuja el evento al webhook del agente de vigilancia.
 *
 * Esto es lo que convierte el agente de n8n de "revisa cada 5 minutos" a
 * "reacciona cuando pasa". El sondeo se conserva igual como red de seguridad:
 * si el panel estuvo caido, el barrido siguiente encuentra lo que se perdio.
 *
 * @param {object} evento
 */
async function empujarAAgente(evento) {
  if (!CONFIG.n8nWebhookUrl) return;

  const cuerpo = JSON.stringify({
    origen: 'panel-lista-de-espera',
    ...minimizar(evento),
  });

  try {
    await fetch(CONFIG.n8nWebhookUrl, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(CONFIG.n8nWebhookToken ? { 'x-webhook-token': CONFIG.n8nWebhookToken } : {}),
      },
      body: cuerpo,
      signal: AbortSignal.timeout(5000),
    });
  } catch {
    // Silencio deliberado. El agente sondea cada 5 minutos; un webhook perdido
    // retrasa un ticket, no lo pierde. Fallar ruidosamente aqui solo lograria
    // ensuciar la consola del recinto.
  }
}

/** Cierra todas las conexiones. Solo lo usan las pruebas. */
export function cerrarTodo() {
  for (const res of clientes) {
    try {
      res.end();
    } catch {
      /* ya estaba cerrada */
    }
  }
  clientes.clear();
}
