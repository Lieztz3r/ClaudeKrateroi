/**
 * Pruebas estructurales de los flujos de n8n.
 *
 * Un flujo de n8n es JSON, y un JSON valido se importa sin quejarse aunque
 * apunte a un endpoint inexistente, deje un nodo huerfano o llame a un
 * sub-flujo que no esta. Eso no falla al importar: falla en la demo, delante de
 * quien la esta mirando.
 *
 * Estas pruebas comprueban lo que se puede comprobar sin levantar n8n:
 * integridad de las conexiones, alcanzabilidad desde un disparador,
 * correspondencia de los sub-flujos por id, que cada URL del backend exista
 * como ruta declarada, y que el limite del sistema siga en pie — ningun flujo
 * puede tener una ruta que apruebe.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

import { rutas } from '../src/api/servidor.mjs';

const RAIZ = new URL('../n8n/', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');

/** Todos los flujos del repositorio, con su ruta relativa. */
function flujos() {
  const encontrados = [];
  const recorrer = (carpeta, prefijo = '') => {
    for (const entrada of readdirSync(carpeta, { withFileTypes: true })) {
      if (entrada.isDirectory()) recorrer(join(carpeta, entrada.name), `${prefijo}${entrada.name}/`);
      else if (entrada.name.endsWith('.json')) {
        encontrados.push({
          archivo: `${prefijo}${entrada.name}`,
          flujo: JSON.parse(readFileSync(join(carpeta, entrada.name), 'utf8')),
        });
      }
    }
  };
  recorrer(RAIZ);
  return encontrados;
}

const TODOS = flujos();

/**
 * Tipos de nodo que pueden iniciar una ejecucion.
 *
 * La lista incluye disparadores de canal (`*Trigger`) porque un flujo que
 * arranca con un mensaje de WhatsApp o de Telegram es tan valido como uno que
 * arranca por webhook. Reconocer solo cuatro tipos hacia que cualquier flujo
 * nuevo pareciera no tener entrada, y arrastraba la prueba de nodos huerfanos.
 */
const DISPARADORES = new Set([
  'n8n-nodes-base.webhook',
  'n8n-nodes-base.scheduleTrigger',
  'n8n-nodes-base.executeWorkflowTrigger',
  'n8n-nodes-base.manualTrigger',
  'n8n-nodes-base.whatsAppTrigger',
  'n8n-nodes-base.telegramTrigger',
  'n8n-nodes-base.emailReadImap',
  'n8n-nodes-base.formTrigger',
  '@n8n/n8n-nodes-langchain.chatTrigger',
]);

test('estan los flujos que el sistema necesita', () => {
  // Se comprueba que ESTEN los requeridos, no que no haya otros. La version
  // anterior fijaba la lista exacta y convertia agregar un flujo —cosa que se
  // espera que pase— en una prueba en rojo. Lo que importa es que el conjunto
  // minimo exista; los demas se validan igual por las pruebas estructurales.
  const nombres = new Set(TODOS.map((f) => f.archivo));
  const requeridos = [
    'agentes/flujo-agente-barreras.json',
    'agentes/flujo-agente-capacidad.json',
    'agentes/flujo-agente-emparejamiento.json',
    'agentes/flujo-agente-equidad.json',
    'agentes/flujo-agente-preconsulta.json',
    'agentes/flujo-orquestador-cupo.json',
    'flujo-vigia-cupos.json',
  ];

  for (const r of requeridos) assert.ok(nombres.has(r), `falta el flujo ${r}`);
});

test('cada flujo declara id, nombre y al menos un disparador', () => {
  for (const { archivo, flujo } of TODOS) {
    assert.ok(flujo.id, `${archivo}: falta id`);
    assert.ok(flujo.name, `${archivo}: falta name`);
    assert.ok(Array.isArray(flujo.nodes) && flujo.nodes.length > 0, `${archivo}: sin nodos`);
    assert.ok(
      flujo.nodes.some((nodo) => DISPARADORES.has(nodo.type)),
      `${archivo}: ningun nodo puede iniciar la ejecucion`,
    );
  }
});

test('los ids de flujo son unicos', () => {
  const ids = TODOS.map((f) => f.flujo.id);
  assert.equal(new Set(ids).size, ids.length, 'dos flujos con el mismo id se pisan al importar');
});

test('dentro de cada flujo, nombres e ids de nodo son unicos', () => {
  for (const { archivo, flujo } of TODOS) {
    const nombres = flujo.nodes.map((nodo) => nodo.name);
    const ids = flujo.nodes.map((nodo) => nodo.id);
    assert.equal(new Set(nombres).size, nombres.length, `${archivo}: nombres de nodo repetidos`);
    assert.equal(new Set(ids).size, ids.length, `${archivo}: ids de nodo repetidos`);
  }
});

test('toda conexion apunta a nodos que existen', () => {
  for (const { archivo, flujo } of TODOS) {
    const existentes = new Set(flujo.nodes.map((nodo) => nodo.name));

    for (const [origen, salidas] of Object.entries(flujo.connections ?? {})) {
      assert.ok(existentes.has(origen), `${archivo}: la conexion sale de "${origen}", que no existe`);
      for (const rama of salidas.main ?? []) {
        for (const destino of rama ?? []) {
          assert.ok(existentes.has(destino.node), `${archivo}: "${origen}" apunta a "${destino.node}", que no existe`);
        }
      }
    }
  }
});

test('ningun nodo queda huerfano: todo se alcanza desde un disparador', () => {
  for (const { archivo, flujo } of TODOS) {
    const alcanzados = new Set(flujo.nodes.filter((nodo) => DISPARADORES.has(nodo.type)).map((nodo) => nodo.name));

    // Punto fijo: se recorre hasta que no se agregue nadie nuevo.
    //
    // Dos clases de arista, y no se recorren igual:
    //
    //   `main`      es el flujo de ejecucion y va hacia adelante.
    //   `ai_*`      ata un sub-nodo de LangChain —modelo, memoria, herramienta—
    //               a su agente, y el sub-nodo es el ORIGEN: la arista apunta
    //               en sentido contrario al de la ejecucion. Siguiendo solo
    //               `main` hacia adelante, un modelo de lenguaje perfectamente
    //               conectado parece huerfano.
    //
    // Por eso las `ai_*` se tratan como adyacencia sin direccion: si uno de los
    // dos extremos se alcanza, el otro tambien.
    let creciendo = true;
    while (creciendo) {
      creciendo = false;
      const marcar = (nombre) => {
        if (nombre && !alcanzados.has(nombre)) {
          alcanzados.add(nombre);
          creciendo = true;
        }
      };

      for (const [origen, salidas] of Object.entries(flujo.connections ?? {})) {
        for (const [tipo, ramas] of Object.entries(salidas)) {
          for (const rama of ramas ?? []) {
            for (const destino of rama ?? []) {
              if (tipo === 'main') {
                if (alcanzados.has(origen)) marcar(destino.node);
              } else if (alcanzados.has(origen) || alcanzados.has(destino.node)) {
                marcar(origen);
                marcar(destino.node);
              }
            }
          }
        }
      }
    }

    for (const nodo of flujo.nodes) {
      assert.ok(alcanzados.has(nodo.name), `${archivo}: el nodo "${nodo.name}" no se alcanza desde ningun disparador`);
    }
  }
});

test('cada sub-flujo invocado existe en el repositorio', () => {
  const ids = new Set(TODOS.map((f) => f.flujo.id));

  for (const { archivo, flujo } of TODOS) {
    for (const nodo of flujo.nodes) {
      if (nodo.type !== 'n8n-nodes-base.executeWorkflow') continue;
      const destino = nodo.parameters?.workflowId?.value;
      assert.ok(destino, `${archivo}: el nodo "${nodo.name}" no declara sub-flujo`);
      assert.ok(ids.has(destino), `${archivo}: "${nodo.name}" llama al flujo "${destino}", que no esta en el repositorio`);
    }
  }
});

test('toda URL del backend corresponde a una ruta declarada', () => {
  const declaradas = new Set(rutas());

  for (const { archivo, flujo } of TODOS) {
    for (const nodo of flujo.nodes) {
      const url = nodo.parameters?.url;
      if (typeof url !== 'string' || !url.includes('host.docker.internal:8080')) continue;

      const ruta = new URL(url.replace('host.docker.internal', 'localhost')).pathname;
      const metodo = (nodo.parameters?.method ?? 'GET').toUpperCase();
      assert.ok(
        declaradas.has(`${metodo} ${ruta}`),
        `${archivo}: "${nodo.name}" llama a ${metodo} ${ruta}, que no existe en la API`,
      );
    }
  }
});

test('el panel se llama por host.docker.internal, nunca por localhost', () => {
  // n8n corre en un contenedor: ahi `localhost` es el propio contenedor y no la
  // maquina donde vive el panel. Es el error de configuracion mas comun y el
  // mas dificil de diagnosticar en vivo, porque el nodo simplemente se cuelga.
  for (const { archivo, flujo } of TODOS) {
    for (const nodo of flujo.nodes) {
      const url = nodo.parameters?.url;
      if (typeof url !== 'string') continue;
      assert.ok(
        !url.includes('localhost:8080'),
        `${archivo}: "${nodo.name}" apunta a localhost:8080; desde el contenedor eso no es el panel`,
      );
    }
  }
});

test('los nodos Code no usan $json, que no existe en su modo por defecto', () => {
  // Un nodo Code corre en modo "Run Once for All Items" salvo que se declare lo
  // contrario, y ahi `$json` no esta definido: la entrada se lee con
  // `$input.first().json` o `$input.all()`. Es un fallo que no aparece al
  // importar el flujo — aparece al ejecutarlo, en vivo.
  //
  // En nodos que NO son Code (HTTP Request, IF, Switch) `$json` si es correcto:
  // esos evaluan por elemento.
  for (const { archivo, flujo } of TODOS) {
    for (const nodo of flujo.nodes) {
      if (nodo.type !== 'n8n-nodes-base.code') continue;
      const usos = nodo.parameters.jsCode.match(/\$json\b/g) ?? [];
      assert.equal(
        usos.length,
        0,
        `${archivo}: el nodo Code "${nodo.name}" usa $json; usa $input.first().json`,
      );
    }
  }
});

test('los nodos Code no usan .item, que solo existe en el modo por elemento', () => {
  for (const { archivo, flujo } of TODOS) {
    for (const nodo of flujo.nodes) {
      if (nodo.type !== 'n8n-nodes-base.code') continue;
      assert.ok(
        !/\)\.item\b/.test(nodo.parameters.jsCode),
        `${archivo}: el nodo Code "${nodo.name}" usa $('...').item; usa .first()`,
      );
    }
  }
});

test('ningun flujo puede aprobar ni ejecutar un efecto sensible', () => {
  // El limite del sistema, anclado tambien del lado de n8n. Aunque alguien
  // editara un flujo para intentarlo, la ruta no existe — pero que la prueba
  // falle antes es mas barato que descubrirlo en la demo.
  const prohibidas = ['/api/aprobacion', '/api/procesar-todo'];

  for (const { archivo, flujo } of TODOS) {
    for (const nodo of flujo.nodes) {
      const url = String(nodo.parameters?.url ?? '');
      for (const prohibida of prohibidas) {
        assert.ok(!url.includes(prohibida), `${archivo}: "${nodo.name}" llama a ${prohibida}. Ningun proceso automatico cruza la compuerta.`);
      }
    }
  }
});

test('ninguna clave de API viaja escrita en un flujo', () => {
  for (const { archivo, flujo } of TODOS) {
    const texto = JSON.stringify(flujo);
    assert.ok(!/sk-ant-[A-Za-z0-9]/.test(texto), `${archivo}: hay una clave de Anthropic escrita en el flujo`);
    assert.ok(!/Bearer\s+[A-Za-z0-9_-]{16,}/.test(texto), `${archivo}: hay un token escrito en el flujo`);
  }
});

test('el modelo que lee texto libre del paciente no recibe ninguna herramienta ejecutable', async () => {
  // Este es el invariante que hace seguro pasarle a un modelo lo que escribio
  // una persona: la unica herramienta que ve es un ESQUEMA DE SALIDA que no
  // existe en el backend, y `tool_choice` lo obliga a usarla. Aunque el texto
  // del paciente contenga ordenes dirigidas al sistema, no hay nada que
  // invocar.
  //
  // Se comprueba la propiedad, no una palabra: que haya exactamente una
  // herramienta, que este forzada, y que su nombre NO sea ninguna del catalogo
  // real del backend.
  const { catalogoHerramientas } = await import('../src/agentes/equipo.mjs');
  const delBackend = new Set(Object.keys(catalogoHerramientas({})));

  const barreras = TODOS.find((f) => f.archivo.endsWith('flujo-agente-barreras.json')).flujo;
  const nodo = barreras.nodes.find(
    (x) => x.type === 'n8n-nodes-base.httpRequest' && /anthropic\.com|ollama\.com/.test(String(x.parameters?.url ?? '')),
  );
  assert.ok(nodo, 'el flujo de barreras tiene que llamar a un modelo');

  const cuerpo = nodo.parameters.jsonBody;
  const nombres = [...cuerpo.matchAll(/name: '([a-z_]+)'/g)].map((m) => m[1]);

  for (const nombre of nombres) {
    assert.ok(
      !delBackend.has(nombre),
      `el nodo ofrece "${nombre}", que es una herramienta real del backend. Ese nodo lee texto libre de una persona.`,
    );
  }

  assert.match(cuerpo, /tool_choice: \{ type: 'tool', name: '([a-z_]+)' \}/, 'la salida tiene que estar forzada a la herramienta de esquema');
  assert.equal(new Set(nombres).size, 1, 'una sola herramienta: mas de una vuelve a abrir la eleccion al modelo');
  assert.match(cuerpo, /temperature: 0/, 'la clasificacion tiene que ser reproducible');
});
