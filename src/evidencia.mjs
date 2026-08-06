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

console.log(`  Proveedor  ${C.verde(modo.modo)}`);
console.log(`  Modelo     ${C.neg(CONFIG.modelo)}`);
console.log(`  Fecha      ${C.neg(new Date().toLocaleString('es-CL', { timeZone: 'America/Santiago' }))} (America/Santiago)`);
console.log(`  Cupos      ${cupos} · cohorte de ${num(pacientes)} interconsultas sinteticas`);
console.log(C.gris(`\n  Esto gasta tokens. Ctrl+C ahora si no era la intencion.\n`));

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
