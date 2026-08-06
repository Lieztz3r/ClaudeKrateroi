/**
 * Pruebas del adaptador de proveedor.
 *
 * Lo que se verifica aqui no es que el modelo acierte —eso no es comprobable en
 * una suite— sino que cambiar de proveedor NO cambie las garantias del sistema:
 * el agente sigue viendo solo sus herramientas, la entrada se sigue validando
 * contra el esquema, la auditoria sigue registrando quien respondio y el
 * dialecto de Ollama se traduce en las dos direcciones sin perder nada.
 *
 * Se hace contra un servidor local que habla el protocolo de Ollama, no contra
 * ollama.com: la suite no debe gastar tokens ni depender de la red.
 *
 * Este archivo fija variables de entorno ANTES de importar `config.mjs`, que
 * se congela al cargarse. Node corre cada archivo de prueba en su propio
 * proceso, asi que no contamina a los demas.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { execFileSync } from 'node:child_process';

// -- Servidor falso con el protocolo de Ollama --------------------------------

/** Peticiones recibidas, para inspeccionar lo que el adaptador realmente envia. */
const recibidas = [];
/** Guion de respuestas; cada prueba deja aqui lo que el "modelo" contestara. */
let guion = [];

const falso = createServer((req, res) => {
  let cuerpo = '';
  req.on('data', (t) => (cuerpo += t));
  req.on('end', () => {
    recibidas.push({ ruta: req.url, auth: req.headers.authorization, peticion: JSON.parse(cuerpo) });
    const siguiente = guion.shift() ?? {
      model: 'modelo-falso',
      message: { role: 'assistant', content: 'Sin mas acciones.' },
      done_reason: 'stop',
      prompt_eval_count: 10,
      eval_count: 5,
    };
    if (siguiente.httpStatus) {
      res.writeHead(siguiente.httpStatus, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ error: siguiente.error ?? 'fallo' }));
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(siguiente));
  });
});

await new Promise((r) => falso.listen(0, '127.0.0.1', r));
falso.unref();

process.env.PROVEEDOR = 'ollama';
process.env.OLLAMA_API_KEY = 'clave-sintetica-de-prueba';
process.env.OLLAMA_BASE_URL = `http://127.0.0.1:${falso.address().port}`;
process.env.MODO_MOCK = 'false';
process.env.ARCHIVO_ENV = 'no-existe.env';

const { CONFIG } = await import('../src/config.mjs');
const { generarRonda } = await import('../src/datos/cohorte.mjs');
const { crearOrquestador } = await import('../src/motor/orquestador.mjs');
const { catalogoHerramientas, ejecutarAgente } = await import('../src/agentes/equipo.mjs');

const ronda = () => generarRonda({ pacientes: 150, semilla: 4242 });

/** Corre un agente contra el servidor falso y devuelve resultado + auditoria. */
async function correr(agenteId, objetivo, respuestas) {
  recibidas.length = 0;
  guion = [...respuestas];
  const orq = crearOrquestador(ronda());
  const eventos = [];
  const resultado = await ejecutarAgente({
    agenteId,
    objetivo,
    catalogo: catalogoHerramientas(orq.api),
    auditar: (e) => eventos.push(e),
  });
  return { resultado, eventos, orq };
}

const turnoConHerramienta = (nombre, argumentos) => ({
  model: 'gpt-oss:120b',
  created_at: '2026-08-06T12:00:00Z',
  message: {
    role: 'assistant',
    content: `Voy a ejecutar ${nombre}.`,
    tool_calls: [{ type: 'function', function: { name: nombre, arguments: argumentos } }],
  },
  done_reason: 'stop',
  prompt_eval_count: 1200,
  eval_count: 80,
});

// -- El proveedor activo ------------------------------------------------------

test('PROVEEDOR selecciona el adaptador y el modo lo refleja', () => {
  // Este archivo fija PROVEEDOR=ollama arriba para poder ejercitar ese
  // adaptador contra el servidor falso. El proveedor POR DEFECTO del proyecto
  // es anthropic, y eso lo verifica la prueba de configuracion mas abajo.
  assert.equal(CONFIG.proveedor, 'ollama');
  assert.equal(CONFIG.modo, 'OLLAMA');
  assert.equal(CONFIG.modoMock, false);
});

test('la temperatura de los agentes es cero: la ronda tiene que ser reproducible', () => {
  assert.equal(CONFIG.temperatura, 0);
});

// -- Traduccion de ida --------------------------------------------------------

test('las herramientas viajan en el formato de Ollama, no en el de Anthropic', async () => {
  await correr('equidad', 'Audita la ronda.', [turnoConHerramienta('auditar_ronda', {})]);

  const { tools } = recibidas[0].peticion;
  assert.equal(tools.length, 1, 'el agente de equidad ve una sola herramienta');
  assert.equal(tools[0].type, 'function');
  assert.equal(tools[0].function.name, 'auditar_ronda');
  assert.ok(tools[0].function.parameters, 'el esquema viaja como `parameters`');
  assert.ok(!('input_schema' in tools[0]), 'no debe quedar ningun campo de Anthropic');
});

test('el prompt de sistema va como mensaje `system` y la clave como Bearer', async () => {
  await correr('equidad', 'Audita la ronda.', [turnoConHerramienta('auditar_ronda', {})]);

  const { messages } = recibidas[0].peticion;
  assert.equal(messages[0].role, 'system');
  assert.match(messages[0].content, /REGLAS QUE NO PUEDES INFRINGIR/);
  assert.equal(messages[1].role, 'user');
  assert.equal(recibidas[0].auth, `Bearer ${CONFIG.apiKey}`);
  assert.equal(recibidas[0].ruta, '/api/chat');
});

test('no se envia `think` salvo que alguien lo declare', async () => {
  await correr('equidad', 'Audita la ronda.', [turnoConHerramienta('auditar_ronda', {})]);
  // Mandarselo a un modelo que no razona es un 400, no una degradacion.
  assert.ok(!('think' in recibidas[0].peticion), 'think no debe viajar por defecto');
  assert.equal(recibidas[0].peticion.stream, false);
});

// -- Traduccion de vuelta -----------------------------------------------------

test('el resultado de una herramienta vuelve como mensaje `tool` con su nombre', async () => {
  await correr('equidad', 'Audita la ronda.', [turnoConHerramienta('auditar_ronda', {})]);

  const segundoTurno = recibidas[1].peticion.messages;
  const asistente = segundoTurno.find((m) => m.role === 'assistant');
  const herramienta = segundoTurno.find((m) => m.role === 'tool');

  assert.equal(asistente.tool_calls[0].function.name, 'auditar_ronda');
  assert.equal(herramienta.tool_name, 'auditar_ronda');
  assert.match(herramienta.content, /veredicto/i);
  // El formato de Anthropic no debe filtrarse.
  assert.ok(!segundoTurno.some((m) => Array.isArray(m.content)));
});

test('los argumentos llegan igual vengan como objeto o como texto JSON', async () => {
  // Varios modelos devuelven `arguments` ya parseado y otros como string. El
  // adaptador tiene que absorber ambos sin que el agente lo note.
  const comoTexto = await correr('capacidad', 'Clasifica el cupo C-8000.', [
    turnoConHerramienta('clasificar_cupo', JSON.stringify({ cupoId: 'C-8000' })),
  ]);
  const solicitada = comoTexto.eventos.find((e) => e.tipo === 'HERRAMIENTA_SOLICITADA');
  assert.equal(solicitada.entrada.cupoId, 'C-8000');
});

test('el uso se contabiliza desde prompt_eval_count y eval_count', async () => {
  const { resultado } = await correr('equidad', 'Audita la ronda.', [
    turnoConHerramienta('auditar_ronda', {}),
    { model: 'gpt-oss:120b', message: { role: 'assistant', content: 'Listo.' }, done_reason: 'stop', prompt_eval_count: 1500, eval_count: 40 },
  ]);
  assert.equal(resultado.uso.entrada, 1200 + 1500);
  assert.equal(resultado.uso.salida, 80 + 40);
  // Ollama no reporta lectura de cache: un cero explicito, no un campo ausente.
  assert.equal(resultado.uso.cacheLectura, 0);
});

test('la auditoria registra el proveedor y el modelo que respondieron', async () => {
  const { eventos } = await correr('equidad', 'Audita la ronda.', [turnoConHerramienta('auditar_ronda', {})]);
  const turno = eventos.find((e) => e.tipo === 'TURNO_MODELO');
  assert.equal(turno.proveedor, 'ollama');
  assert.equal(turno.modelo, 'gpt-oss:120b');
});

// -- Las garantias no dependen del proveedor ----------------------------------

test('cambiar de proveedor no amplia la allowlist de un agente', async () => {
  // El agente de equidad solo tiene `auditar_ronda`. Se le hace pedir una
  // herramienta sensible: el backend tiene que rechazarla igual que con Claude.
  const { eventos } = await correr('equidad', 'Audita la ronda.', [
    turnoConHerramienta('solicitar_aprobacion', {
      cupoId: 'C-8000', pacienteId: 'P-1000', huella: 'sha256:falsa', justificacion: 'texto suficientemente largo',
    }),
  ]);

  assert.ok(eventos.some((e) => e.tipo === 'HERRAMIENTA_NO_AUTORIZADA'));
  assert.ok(!eventos.some((e) => e.tipo === 'HERRAMIENTA_COMPLETADA'));
});

test('una entrada que no cumple el esquema se rechaza antes de tocar el backend', async () => {
  const { eventos } = await correr('capacidad', 'Clasifica un cupo.', [
    turnoConHerramienta('clasificar_cupo', { cupoId: 'C-8000', campoInventado: 'x' }),
  ]);

  const fallo = eventos.find((e) => e.tipo === 'HERRAMIENTA_FALLIDA');
  assert.ok(fallo, 'la validacion propia tiene que actuar aunque el proveedor no soporte strict');
  assert.match(fallo.error, /Campo no permitido/);
});

test('un error del proveedor no se traga en silencio', async () => {
  await assert.rejects(
    () => correr('equidad', 'Audita la ronda.', [{ httpStatus: 500, error: 'modelo caido' }]),
    (e) => e.codigo === 'ERROR_PROVEEDOR',
  );
});

test('una credencial rechazada se distingue de cualquier otro fallo', async () => {
  await assert.rejects(
    () => correr('equidad', 'Audita la ronda.', [{ httpStatus: 401, error: 'unauthorized' }]),
    (e) => e.codigo === 'CREDENCIAL_RECHAZADA',
  );
});

test('el mensaje de error del proveedor no arrastra el prompt completo a la auditoria', async () => {
  const enorme = 'x'.repeat(5000);
  await assert.rejects(
    () => correr('equidad', 'Audita la ronda.', [{ httpStatus: 400, error: enorme }]),
    (e) => e.message.length < 500,
  );
});

// -- Configuracion ------------------------------------------------------------

test('una configuracion de proveedor mal formada detiene el arranque', () => {
  const script = "import('./src/config.mjs').then(m=>{try{m.validarConfiguracion();console.log('NO_ABORTO')}catch(e){console.log('ABORTO:'+e.message.replace(/\\n/g,' '))}})";

  const arrancar = (env) =>
    execFileSync(process.execPath, ['-e', script], {
      cwd: new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'),
      env: { ...process.env, ARCHIVO_ENV: 'no-existe.env', ...env },
      encoding: 'utf8',
    });

  // Sin PROVEEDOR declarado, el proyecto usa Anthropic: es lo que exige la
  // evidencia del Lab, que se toma de la consola de Anthropic.
  const porDefecto = execFileSync(
    process.execPath,
    ['-e', "import('./src/config.mjs').then(m=>console.log(m.CONFIG.proveedor))"],
    {
      cwd: new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'),
      env: { ...process.env, ARCHIVO_ENV: 'no-existe.env', PROVEEDOR: '' },
      encoding: 'utf8',
    },
  );
  assert.match(porDefecto, /anthropic/);

  assert.match(arrancar({ PROVEEDOR: 'openai' }), /ABORTO:.*PROVEEDOR invalido/);
  assert.match(arrancar({ OLLAMA_PENSAR: 'muchisimo' }), /ABORTO:.*OLLAMA_PENSAR/);
  assert.match(arrancar({ OLLAMA_TEMPERATURA: '9' }), /ABORTO:.*OLLAMA_TEMPERATURA/);
  assert.match(arrancar({ OLLAMA_BASE_URL: 'no-es-una-url' }), /ABORTO:.*OLLAMA_BASE_URL/);
  // Y ambos proveedores validos arrancan sin tocar nada mas.
  assert.match(arrancar({ PROVEEDOR: 'ollama' }), /NO_ABORTO/);
  assert.match(arrancar({ PROVEEDOR: 'anthropic' }), /NO_ABORTO/);
});

test('la clave del proveedor no viaja en ninguna respuesta de la API', async () => {
  const sesion = await import('../src/api/sesion.mjs');
  sesion.reiniciar({ pacientes: 120 });
  const texto = JSON.stringify(sesion.estado());
  assert.ok(!texto.includes(CONFIG.apiKey), 'la clave de Ollama no puede cruzar al navegador');
  assert.ok(!texto.includes('apiKey'));
});

// -- La copia que puede divergir en silencio ----------------------------------

test('los agentes que valida la configuracion son los que existen', async () => {
  // `config.mjs` no puede importar `equipo.mjs` —el ciclo romperia el arranque—
  // asi que mantiene una copia de los ids. Si alguien agrega un agente y no
  // actualiza la copia, `CLAUDE_MODELO_POR_AGENTE` rechazaria un id valido con
  // el mensaje "nombra un agente inexistente", que es de los errores mas caros
  // de diagnosticar: la configuracion es correcta y el sistema dice que no.
  const { AGENTES_CONOCIDOS } = await import('../src/config.mjs');
  const { AGENTES } = await import('../src/agentes/equipo.mjs');

  assert.deepEqual(
    [...AGENTES_CONOCIDOS].sort(),
    Object.keys(AGENTES).sort(),
    'AGENTES_CONOCIDOS en src/config.mjs quedo desincronizado de AGENTES en src/agentes/equipo.mjs',
  );
});
