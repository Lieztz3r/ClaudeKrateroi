/**
 * Corrida de evidencia: llamadas REALES al modelo y el informe para cotejarlas.
 *
 *   npm run evidencia
 *
 * Existe por una razon puntual. La postulacion pide una captura de la consola
 * del proveedor con fecha, modelo, numero de solicitudes y tokens de entrada,
 * salida y cache. Una captura sin nada con que contrastarla no prueba de que
 * corrida salio; este script imprime exactamente los mismos campos, contados
 * del lado del cliente, para que ambos numeros se puedan poner uno al lado del
 * otro.
 *
 * Si no cuadran, o hay llamadas que no pasan por `src/agentes/cliente.mjs`, o
 * la captura corresponde a otra ejecucion. Las dos cosas hay que saberlas antes
 * de subir la imagen, no despues.
 *
 * ADVERTENCIA: esto GASTA TOKENS. Es lo unico del repositorio que lo hace a
 * proposito. Todo lo demas —pruebas, demos, panel— corre en modo MOCK.
 */

import { CONFIG, PROVEEDORES, validarConfiguracion, verificarConfiguracion } from './config.mjs';
import { usoAcumulado } from './agentes/cliente.mjs';
import { AGENTES, catalogoHerramientas } from './agentes/equipo.mjs';
import * as sesion from './api/sesion.mjs';

const C = {
  gris: (s) => `\x1b[90m${s}\x1b[0m`,
  verde: (s) => `\x1b[32m${s}\x1b[0m`,
  ambar: (s) => `\x1b[33m${s}\x1b[0m`,
  rojo: (s) => `\x1b[31m${s}\x1b[0m`,
  neg: (s) => `\x1b[1m${s}\x1b[0m`,
};

const LINEA = '─'.repeat(78);
const num = (v) => Number(v ?? 0).toLocaleString('es-CL');

const arg = (nombre, porDefecto) => {
  const i = process.argv.indexOf(nombre);
  return i === -1 ? porDefecto : process.argv[i + 1];
};

// -- Puerta de entrada --------------------------------------------------------

validarConfiguracion();
const modo = verificarConfiguracion();

console.log(C.neg('\n  CORRIDA DE EVIDENCIA · llamadas reales al modelo'));
console.log(C.gris(`  ${LINEA}`));

if (CONFIG.modoMock) {
  const d = PROVEEDORES[CONFIG.proveedor];
  console.error(`
  ${C.rojo('No hay con que hacer llamadas reales: el sistema esta en modo MOCK.')}

  Motivo: ${modo.motivo}

  Para la evidencia del Lab hacen falta llamadas a Claude. Configura:

      ${C.neg('PROVEEDOR=anthropic')}
      ${C.neg('ANTHROPIC_API_KEY=sk-ant-...')}

  en tu ${C.neg('.env')}, o en la terminal:

      PowerShell   $env:PROVEEDOR="anthropic"; $env:ANTHROPIC_API_KEY="sk-ant-..."
      bash         export PROVEEDOR=anthropic ANTHROPIC_API_KEY=sk-ant-...

  Proveedor activo ahora: ${C.neg(CONFIG.proveedor)} (esperaba ${d.variableClave}).
`);
  process.exit(1);
}

if (CONFIG.proveedor !== 'anthropic') {
  console.log(`
  ${C.ambar('AVISO: el proveedor activo no es Anthropic.')}

  Esta corrida va a llamar a ${C.neg(CONFIG.proveedor)} (${CONFIG.modelo}), y en la consola de
  Anthropic ${C.neg('no va a aparecer nada')}. La postulacion pide una captura de esa
  consola: para eso hay que correr con PROVEEDOR=anthropic.

  Continuo igual, porque el informe de uso sirve para cualquier proveedor.
`);
}

const cupos = Math.max(1, Math.min(20, Number(arg('--cupos', 3))));
const pacientes = Math.max(100, Math.min(3000, Number(arg('--pacientes', 900))));

// -- Preflight de cache -------------------------------------------------------
//
// El minimo cacheable depende del modelo y NO es monotono entre generaciones:
// 512 tokens en Opus 5, 1.024 en Sonnet 5, 4.096 en Haiku 4.5. Un prefijo por
// debajo del umbral no cachea, y no hay error: el campo vuelve en cero.
//
// Como la postulacion pide una captura con tokens de cache, descubrirlo DESPUES
// de gastar es descubrirlo tarde. Esto lo dice antes, midiendo el prefijo real
// —`tools` + `system`, que es lo que entra al hash— de cada agente.
async function preflightCache() {
  if (CONFIG.proveedor !== 'anthropic') return null;

  const { capacidadesDe } = await import('./agentes/proveedores/anthropic.mjs');
  // Catalogo con implementaciones vacias: aqui solo se miden los esquemas.
  const catalogo = catalogoHerramientas({});

  return Object.entries(AGENTES)
    .filter(([id]) => id !== 'supervisor')
    .map(([id, agente]) => {
      const esquemas = agente.herramientas.filter((h) => h in catalogo).map((h) => catalogo[h].esquema);

      // Estimacion por caracteres, no una llamada a count_tokens: este preflight
      // corre ANTES de decidir si se gasta, y no deberia gastar el mismo. El
      // divisor es conservador para castellano con JSON; el veredicto solo
      // importa cuando el margen es amplio, y se marca cuando no lo es.
      const caracteres = agente.sistema.length + JSON.stringify(esquemas).length;
      const tokens = Math.round(caracteres / 3.4);
      const modelo = CONFIG.modeloDe(id);
      const minimo = capacidadesDe(modelo).minimoCache;

      return { id, modelo, tokens, minimo, cachea: tokens >= minimo, margen: tokens / minimo };
    });
}

const cache = await preflightCache();

console.log(`  Proveedor  ${C.verde(modo.modo)}`);
console.log(`  Modelo     ${C.neg(CONFIG.modelo)}`);
if (Object.keys(CONFIG.modelosPorAgente).length > 0) {
  console.log(`  Por agente ${C.neg(JSON.stringify(CONFIG.modelosPorAgente))}`);
}
console.log(`  Fecha      ${C.neg(new Date().toLocaleString('es-CL', { timeZone: 'America/Santiago' }))} (America/Santiago)`);
console.log(`  Cupos      ${cupos} · cohorte de ${num(pacientes)} interconsultas sinteticas`);

// -- Veredicto del cache, ANTES de gastar -------------------------------------

if (cache) {
  const cachean = cache.filter((a) => a.cachea);
  console.log(C.neg(`\n  PROMPT CACHING · prefijo (tools + system) contra el minimo del modelo`));
  console.log(C.gris(`  ${LINEA}`));

  for (const a of cache) {
    const marca = a.cachea ? C.verde('si') : C.rojo('NO');
    const ajustado = a.cachea && a.margen < 1.25 ? C.ambar('  (margen estrecho)') : '';
    console.log(
      `  ${a.id.padEnd(16)} ${a.modelo.padEnd(20)} ~${String(a.tokens).padStart(5)} tok  ` +
        `min ${String(a.minimo).padStart(5)}  cachea: ${marca}${ajustado}`,
    );
  }

  if (cachean.length === 0) {
    console.log(`
  ${C.rojo('NINGUN agente va a cachear con esta configuracion.')}

  La captura de la consola mostrara cero tokens de cache. No es un error del
  sistema: el prefijo no alcanza el minimo del modelo y la API sencillamente no
  cachea. Si vas a declarar Prompt Caching como herramienta usada, esta corrida
  no lo demuestra.

  ${C.neg('La solucion no es cambiar todo el sistema de modelo.')} Basta mover el agente
  que mas corre a uno con umbral mas bajo:

      ${C.neg('CLAUDE_MODELO_POR_AGENTE={"emparejamiento":"claude-sonnet-5"}')}

  Sonnet 5 cachea desde 1.024 tokens y ademas acepta effort y pensamiento
  adaptativo. El resto de los agentes se queda en Haiku.
`);
  } else if (cachean.length < cache.length) {
    console.log(
      C.gris(
        `\n  ${cachean.length} de ${cache.length} agentes van a cachear. Los que no, apareceran en cero` +
          '\n  y eso es correcto: su prefijo no alcanza el minimo de su modelo.\n',
      ),
    );
  } else {
    console.log(C.verde(`\n  Los ${cache.length} agentes cachean con esta configuracion.\n`));
  }

  console.log(
    C.gris('  Los tokens son una estimacion por caracteres, no una medicion: este preflight\n') +
      C.gris('  corre antes de decidir si se gasta y no deberia gastar el mismo. El numero que\n') +
      C.gris('  manda es el `cacheLectura` del informe de mas abajo.\n'),
  );
}

console.log(C.gris(`  Esto gasta tokens. Ctrl+C ahora si no era la intencion.\n`));

// -- La corrida ---------------------------------------------------------------

sesion.reiniciar({ pacientes });
const estadoInicial = sesion.estado();

const candidatos = estadoInicial.cupos
  .filter((c) => c.estado === 'LIBERADO' && c.horas_aviso >= 24)
  .slice(0, cupos);

if (candidatos.length === 0) {
  console.error(C.rojo('  No hay cupos recuperables en esta ronda. Prueba con --pacientes 1200.\n'));
  process.exit(1);
}

const recorridos = [];

for (const cupo of candidatos) {
  process.stdout.write(`  ${C.gris('procesando')} ${cupo.id} ${C.gris(cupo.especialidad)}… `);
  const t0 = Date.now();

  const r = await sesion.procesarCupo(cupo.id);
  const traza = sesion.estado().traza;

  // Se resuelve la compuerta para que la corrida ejercite tambien barreras y
  // preconsulta: son dos agentes mas, con su propio prompt de sistema, y sin
  // ellos la evidencia solo cubriria la mitad del sistema.
  if (r.resultado === 'ESPERANDO_AUTORIZACION_HUMANA') {
    sesion.resolverAprobacion('APROBAR', { id: 'evidencia', rol: 'FUNCIONARIO' });
    await sesion.responderOferta('Si podria ir, pero mi hija es la que me lleva y no se si manana trabaja.');
  }

  recorridos.push({
    cupoId: cupo.id,
    resultado: r.resultado,
    llamadasDeHerramienta: traza?.llamadas.length ?? 0,
    candidato: traza?.salida?.candidatoPropuesto ?? null,
    ms: Date.now() - t0,
  });

  console.log(`${C.verde(r.resultado)} ${C.gris(`${Date.now() - t0} ms`)}`);
}

await sesion.auditarEquidad();

// -- El informe ---------------------------------------------------------------

const uso = usoAcumulado();
const metricas = sesion.estado().metricas;

console.log(C.neg(`\n\n  LO QUE TIENE QUE COINCIDIR CON LA CONSOLA`));
console.log(C.gris(`  ${LINEA}`));
console.log(`  Fecha (America/Santiago)   ${C.neg(new Date().toLocaleDateString('es-CL'))}`);
console.log(`  Modelo                     ${C.neg(Object.keys(uso.porModelo).join(', ') || CONFIG.modelo)}`);
console.log(`  Numero de solicitudes      ${C.neg(num(uso.llamadas))}`);
console.log(`  Tokens de entrada          ${C.neg(num(uso.entrada))}`);
console.log(`  Tokens de salida           ${C.neg(num(uso.salida))}`);
console.log(`  Tokens escritos en cache   ${C.neg(num(uso.cacheEscritura))}`);
console.log(`  Tokens leidos de cache     ${C.neg(num(uso.cacheLectura))}`);

console.log(C.gris(`\n  Solicitudes por agente:`));
for (const [agente, veces] of Object.entries(uso.porAgente).sort((a, b) => b[1] - a[1])) {
  console.log(`    ${agente.padEnd(16)} ${String(veces).padStart(4)}`);
}

// El ahorro solo se puede afirmar si hubo lectura de cache. Si no la hubo, se
// dice por que en vez de dejar un cero sin explicacion.
console.log(C.gris(`\n  Prompt caching:`));
if (uso.cacheLectura > 0) {
  const ahorro = uso.cacheLectura / Math.max(1, uso.entrada + uso.cacheLectura + uso.cacheEscritura);
  console.log(
    `    ${C.verde('activo')} · ${num(uso.cacheLectura)} tokens reutilizados ` +
      `(${(ahorro * 100).toFixed(1)} % del contexto total de entrada)`,
  );
  console.log(C.gris(`    Es el prefijo tools + prompt de sistema, identico en cada turno de un agente.`));
} else if (CONFIG.proveedor !== 'anthropic') {
  console.log(`    ${C.gris('no aplica: este proveedor no reporta cache de prompt.')}`);
} else {
  console.log(`    ${C.ambar('sin lecturas de cache en esta corrida.')}`);
  console.log(C.gris(`    Causa habitual: el prefijo tools + sistema no alcanza el minimo cacheable`));
  console.log(C.gris(`    (1.024 tokens en Opus y Sonnet, 2.048 en Haiku), o cada agente se invoco`));
  console.log(C.gris(`    una sola vez y no hubo un segundo turno que reutilizara el prefijo.`));
  console.log(C.gris(`    Prueba con mas cupos: npm run evidencia -- --cupos 5`));
}

console.log(C.neg(`\n  LO QUE HIZO EL SISTEMA`));
console.log(C.gris(`  ${LINEA}`));
for (const r of recorridos) {
  console.log(
    `  ${r.cupoId.padEnd(9)} ${r.resultado.padEnd(30)} ` +
      `${String(r.llamadasDeHerramienta).padStart(2)} herramientas  ${r.candidato ?? '—'}`,
  );
}
console.log(`\n  Cupos recuperados y confirmados      ${C.neg(num(metricas.cuposConfirmados))}`);
console.log(`  Autorizaciones humanas registradas   ${C.neg(num(metricas.aprobacionesConcedidas))}`);
console.log(`  Eventos en la auditoria append-only  ${C.neg(num(metricas.eventosAuditoria))}`);

console.log(C.neg(`\n  ANTES DE SUBIR LA CAPTURA`));
console.log(C.gris(`  ${LINEA}`));
console.log(`  Consola:  ${C.neg('https://console.anthropic.com/settings/usage')}`);
console.log(`
  ${C.verde('Se muestra')}   modelo · fecha · numero de solicitudes · tokens de entrada,
              salida y cache. Son los numeros de arriba.

  ${C.rojo('Se oculta')}    la clave de API, el correo, cualquier dato de facturacion y
              los prompts que contengan informacion sensible.

  ${C.gris('En este proyecto ningun prompt lleva datos personales: al modelo solo le')}
  ${C.gris('llegan codigos internos y atributos administrativos. Aun asi, revisa la')}
  ${C.gris('captura antes de subirla — el navegador puede tener otra pestaña abierta.')}
`);
