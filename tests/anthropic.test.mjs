/**
 * Pruebas del adaptador de Anthropic.
 *
 * Lo que se ancla aqui es que la peticion se ADAPTE AL MODELO. No todos los
 * modelos de Anthropic aceptan la misma forma, y las diferencias no degradan:
 * devuelven 400. `output_config.effort` y `thinking: {type:'adaptive'}` rompen
 * la llamada entera en Haiku 4.5, asi que mandarlos siempre no es una
 * simplificacion — es una ruptura silenciosa hasta que alguien cambia de modelo.
 *
 * Se ejercita contra un servidor local que habla el protocolo de Anthropic: la
 * suite no gasta tokens ni depende de la red.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';

/** Peticiones recibidas, para inspeccionar lo que el adaptador realmente envia. */
const recibidas = [];

const falso = createServer((req, res) => {
  let cuerpo = '';
  req.on('data', (t) => (cuerpo += t));
  req.on('end', () => {
    recibidas.push({ ruta: req.url, cabeceras: req.headers, peticion: JSON.parse(cuerpo) });
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(
      JSON.stringify({
        id: 'msg_prueba',
        type: 'message',
        role: 'assistant',
        model: recibidas.at(-1).peticion.model,
        content: [{ type: 'text', text: 'Listo.' }],
        stop_reason: 'end_turn',
        usage: { input_tokens: 100, output_tokens: 20, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
      }),
    );
  });
});

await new Promise((r) => falso.listen(0, '127.0.0.1', r));
falso.unref();

process.env.PROVEEDOR = 'anthropic';
process.env.ANTHROPIC_API_KEY = 'sk-ant-clave-sintetica-de-prueba';
process.env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${falso.address().port}`;
process.env.MODO_MOCK = 'false';
process.env.ARCHIVO_ENV = 'no-existe.env';
// Un agente en otro modelo: es la receta que recupera el prompt caching sin
// pagar el modelo caro en los cinco.
process.env.CLAUDE_MODELO_POR_AGENTE = '{"emparejamiento":"claude-sonnet-5"}';

const { CONFIG } = await import('../src/config.mjs');
const { capacidadesDe } = await import('../src/agentes/proveedores/anthropic.mjs');
const { generarRonda } = await import('../src/datos/cohorte.mjs');
const { crearOrquestador } = await import('../src/motor/orquestador.mjs');
const { catalogoHerramientas, ejecutarAgente } = await import('../src/agentes/equipo.mjs');

/** Corre un agente contra el servidor falso y devuelve la peticion enviada. */
async function peticionDe(agenteId) {
  recibidas.length = 0;
  const orq = crearOrquestador(generarRonda({ pacientes: 120, semilla: 31 }));
  await ejecutarAgente({ agenteId, objetivo: 'Haz tu trabajo.', catalogo: catalogoHerramientas(orq.api), auditar: () => {} });
  assert.ok(recibidas.length > 0, 'el adaptador tiene que haber llamado a la API');
  return recibidas[0].peticion;
}

// -- Tabla de capacidades -----------------------------------------------------

test('Haiku 4.5 no declara pensamiento adaptativo ni effort', () => {
  const h = capacidadesDe('claude-haiku-4-5');
  assert.equal(h.adaptativo, false);
  assert.equal(h.esfuerzo, false);
  assert.equal(h.fallbacks, false);
  // 4.096 tokens: muy por encima del prefijo de este proyecto, asi que el cache
  // no va a activarse. Se declara para poder explicar el cero, no para ocultarlo.
  assert.equal(h.minimoCache, 4096);
});

test('la familia 4.6 en adelante si declara ambos', () => {
  for (const modelo of ['claude-opus-5', 'claude-sonnet-5', 'claude-opus-4-8']) {
    const c = capacidadesDe(modelo);
    assert.equal(c.adaptativo, true, `${modelo} deberia soportar pensamiento adaptativo`);
    assert.equal(c.esfuerzo, true, `${modelo} deberia soportar effort`);
  }
});

test('un modelo desconocido cae a la forma conservadora, no a la moderna', () => {
  // Preferimos una llamada que funciona sin pensamiento a una que da 400.
  const c = capacidadesDe('claude-modelo-que-no-existe-todavia');
  assert.equal(c.adaptativo, false);
  assert.equal(c.esfuerzo, false);
  assert.equal(c.fallbacks, false);
});

// -- Forma real de la peticion ------------------------------------------------

test('el modelo activo es Haiku', () => {
  assert.equal(CONFIG.modelo, 'claude-haiku-4-5');
});

test('con Haiku NO viajan effort ni thinking', async () => {
  const p = await peticionDe('equidad');

  assert.equal(p.model, 'claude-haiku-4-5');
  assert.ok(!('output_config' in p), 'output_config.effort devuelve 400 en Haiku 4.5');
  assert.ok(!('thinking' in p), 'el pensamiento adaptativo no existe en Haiku 4.5');
  assert.ok(!('fallbacks' in p), 'los fallbacks server-side solo aplican a los modelos que los publican');
});

test('lo que si tiene que viajar, viaja', async () => {
  const p = await peticionDe('equidad');

  assert.equal(p.max_tokens, CONFIG.maxTokensSalida);
  assert.ok(Array.isArray(p.tools) && p.tools.length > 0, 'el agente tiene que recibir su allowlist');
  assert.equal(p.system[0].type, 'text');
  // El marcador de cache se manda igual aunque el prefijo no alcance el minimo:
  // no da error, y deja de ser inutil en cuanto se cambie a un modelo con
  // umbral mas bajo.
  assert.deepEqual(p.system[0].cache_control, { type: 'ephemeral' });
});

test('la allowlist del agente llega intacta al modelo', async () => {
  const p = await peticionDe('capacidad');
  const nombres = p.tools.map((t) => t.name).sort();
  assert.deepEqual(nombres, ['clasificar_cupo', 'obtener_cupo', 'publicar_en_bolsa']);
});

// -- Modelo por agente --------------------------------------------------------

test('cada agente sale con el modelo que le corresponde', async () => {
  assert.equal(CONFIG.modeloDe('capacidad'), 'claude-haiku-4-5', 'sin override usa el modelo global');
  assert.equal(CONFIG.modeloDe('emparejamiento'), 'claude-sonnet-5', 'el override manda');
});

test('la forma de la peticion se adapta al modelo DEL AGENTE, no al global', async () => {
  // Este es el punto: dos agentes de la misma corrida reciben peticiones con
  // forma distinta porque corren en modelos con capacidades distintas. Mandar
  // la misma forma a los dos rompe uno de ellos con 400.
  const haiku = await peticionDe('capacidad');
  assert.equal(haiku.model, 'claude-haiku-4-5');
  assert.ok(!('output_config' in haiku), 'Haiku rechaza effort');
  assert.ok(!('thinking' in haiku), 'Haiku no tiene pensamiento adaptativo');

  const sonnet = await peticionDe('emparejamiento');
  assert.equal(sonnet.model, 'claude-sonnet-5');
  assert.deepEqual(sonnet.thinking, { type: 'adaptive' }, 'Sonnet 5 si lo soporta');
  assert.equal(sonnet.output_config.effort, CONFIG.esfuerzo);
});

test('el prefijo del emparejamiento supera el minimo cacheable de su modelo', async () => {
  // La razon de existir del override. Si esta relacion se invierte —porque
  // alguien acorta el prompt o cambia el modelo— el cache deja de activarse sin
  // ningun error, y la captura de la consola sale en cero.
  const { AGENTES, catalogoHerramientas } = await import('../src/agentes/equipo.mjs');
  const catalogo = catalogoHerramientas({});
  const agente = AGENTES.emparejamiento;
  const esquemas = agente.herramientas.filter((h) => h in catalogo).map((h) => catalogo[h].esquema);

  const tokens = Math.round((agente.sistema.length + JSON.stringify(esquemas).length) / 3.4);
  const minimo = capacidadesDe(CONFIG.modeloDe('emparejamiento')).minimoCache;

  assert.ok(tokens >= minimo, `el prefijo del emparejamiento (~${tokens} tok) no alcanza el minimo de ${minimo}`);
});
