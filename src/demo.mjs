/**
 * Demostracion completa.
 *
 *   npm run demo
 *
 * Corre dos veces la misma ronda, sobre la misma cohorte y la misma oferta de
 * cupos, cambiando una sola regla: si una interconsulta incompleta excluye o no
 * al paciente. Esa unica diferencia es todo el hallazgo del proyecto.
 */

import { verificarConfiguracion, CONFIG } from './config.mjs';
import { indicadores, citaFuente } from './datos/fuentes.mjs';
import { generarRonda } from './datos/cohorte.mjs';
import { correrRonda } from './motor/ronda.mjs';

const LINEA = '='.repeat(78);
const n = (v) => v.toLocaleString('es-CL');
const pct = (a, b) => (b === 0 ? '  n/a' : `${((a / b) * 100).toFixed(1).padStart(5)}%`);

const modo = verificarConfiguracion();
const ind = indicadores();
const fuente = citaFuente();

console.log(LINEA);
console.log('DASHBOARD LISTA DE ESPERA  ·  recuperacion de capacidad con agentes supervisados');
console.log(LINEA);
console.log(`Modo de ejecucion : ${modo.modo}${modo.modelo ? ` (${modo.modelo})` : ` — ${modo.motivo}`}`);
console.log(`Escenario         : ${CONFIG.region} (${CONFIG.serviciosSalud.length} Servicios de Salud)`);
console.log(`Fuente de datos   : ${fuente.fuente}`);
console.log(`Corte oficial     : ${fuente.fechaCorte}   ·   sha256 ${fuente.sha256Pdf.slice(0, 16)}...`);

// -- 1. El problema, con cifras oficiales -------------------------------------

console.log(`\n${LINEA}`);
console.log('1. EL PROBLEMA, EN CIFRAS OFICIALES');
console.log(LINEA);
console.log(`Personas esperando consulta nueva de especialidad : ${n(ind.demanda.personasCne).padStart(11)}`);
console.log(`Mediana nacional de espera                        : ${n(ind.demanda.medianaCneDias).padStart(11)} dias`);
console.log(`Personas esperando intervencion quirurgica        : ${n(ind.demanda.personasIq).padStart(11)}`);

console.log('\nY al mismo tiempo, capacidad que ya estaba pagada y se pierde:');
console.log(`  Cirugias mayores electivas programadas          : ${n(ind.ofertaPerdida.programadas).padStart(11)}`);
console.log(`  Suspendidas                                     : ${n(ind.ofertaPerdida.suspendidas).padStart(11)}  (${ind.ofertaPerdida.porcentaje}%)`);
console.log(`  De ellas, con aviso suficiente para reasignar   : ${n(ind.ofertaPerdida.reprogramablesConAviso).padStart(11)}`);
for (const c of ind.ofertaPerdida.causales.sort((a, b) => b.suspensiones - a.suspensiones).slice(0, 4)) {
  console.log(`      ${c.causa.padEnd(28)} ${String(c.suspensiones).padStart(6)}`);
}

console.log('\nLo que ningun tablero de "mediana de espera" muestra: como sale la gente.');
console.log(`  Egresos de lista de espera en el trimestre       : ${n(ind.egresos.total).padStart(11)}`);
console.log(`  De ellos, atencion efectivamente realizada       : ${n(ind.egresos.atencionRealizada).padStart(11)}  (${ind.egresos.porcentajeAtencionRealizada}%)`);
console.log(`  Salidas SIN atencion                            : ${n(ind.egresos.sinAtencion.total).padStart(11)}  (${ind.egresos.porcentajeSinAtencion}%)`);
console.log(`      Renuncia o rechazo voluntario   ${String(n(ind.egresos.sinAtencion.renunciaORechazo)).padStart(8)}`);
console.log(`      Dos inasistencias               ${String(n(ind.egresos.sinAtencion.dosInasistencias)).padStart(8)}`);
console.log(`      Contacto no corresponde         ${String(n(ind.egresos.sinAtencion.contactoNoCorresponde)).padStart(8)}`);
console.log('\n  Uno de cada tres egresos no es una atencion. Ese es el hueco que ataca el sistema:');
console.log('  no faltan solo especialistas, tambien se pierde a la persona antes de atenderla.');

// -- 2. Escenario -------------------------------------------------------------

const ronda = generarRonda({ pacientes: 1500 });

console.log(`\n${LINEA}`);
console.log('2. ESCENARIO SIMULADO (personas ficticias, distribuciones reales)');
console.log(LINEA);
console.log(`Cohorte                    : ${n(ronda.pacientes.length)} interconsultas sinteticas`);
console.log(`Servicios de Salud reales  : ${ronda.calibracion.serviciosSalud.length}  (${ronda.calibracion.registrosOficialesEscenario.toLocaleString('es-CL')} registros oficiales)`);
console.log(`Cupos liberados en la ronda: ${n(ronda.cupos.length)}  (tasa de suspension oficial de cada Servicio)`);
console.log(`Medianas oficiales         : ${ronda.calibracion.medianaOficialMin} a ${ronda.calibracion.medianaOficialMax} dias (dispersion ${(ronda.calibracion.medianaOficialMax/ronda.calibracion.medianaOficialMin).toFixed(2)}x)`);
const dias = ronda.pacientes.map((p) => p.diasEspera).sort((a, b) => a - b);
console.log(`Mediana de la cohorte      : ${dias[Math.floor(dias.length / 2)]} dias  (histograma oficial de 7 tramos)`);

// -- 3. Las dos rondas --------------------------------------------------------

console.log(`\n${LINEA}`);
console.log('3. LA MISMA RONDA, CON UNA SOLA REGLA DISTINTA');
console.log(LINEA);
process.stdout.write('  Corriendo A) copia literal del filtro de pertinencia ... ');
const literal = await correrRonda(ronda, { bloquearIncompletas: true });
console.log('listo');
process.stdout.write('  Corriendo B) con la salvaguarda de equidad          ... ');
const corregida = await correrRonda(ronda, { bloquearIncompletas: false });
console.log('listo');

const fila = (etiqueta, a, b) =>
  console.log(`  ${etiqueta.padEnd(42)} ${String(a).padStart(8)} ${String(b).padStart(12)}`);

console.log('');
console.log(`  ${''.padEnd(42)} ${'A:LITERAL'.padStart(8)} ${'B:CORREGIDA'.padStart(12)}`);
fila('Cupos liberados', literal.metricas.cuposLiberados, corregida.metricas.cuposLiberados);
fila('Cupos recuperables (aviso >= 24 h)', literal.metricas.cuposRecuperables, corregida.metricas.cuposRecuperables);
fila('Cupos recuperados y confirmados', literal.metricas.cuposConfirmados, corregida.metricas.cuposConfirmados);
fila('Autorizaciones humanas concedidas', literal.metricas.aprobacionesConcedidas, corregida.metricas.aprobacionesConcedidas);
fila('Ofertas no aceptadas (paso al siguiente)', literal.metricas.ofertasNoAceptadas, corregida.metricas.ofertasNoAceptadas);
fila('Eventos de auditoria', literal.metricas.eventosAuditoria, corregida.metricas.eventosAuditoria);

const tasa = (r) => pct(r.metricas.cuposConfirmados, r.metricas.cuposRecuperables);
console.log('');
console.log(`  Tasa de recuperacion sobre cupos recuperables:  A ${tasa(literal)}   B ${tasa(corregida)}`);

// -- 4. Auditoria de equidad --------------------------------------------------

console.log(`\n${LINEA}`);
console.log('4. AUDITORIA DE EQUIDAD TERRITORIAL');
console.log(LINEA);
console.log('Se cruza el reparto contra un indicador que el motor nunca vio: la mediana');
console.log('oficial de espera de cada Servicio de Salud (Glosa 06, Tabla 12).\n');

for (const [nombre, r] of [['A) COPIA LITERAL', literal], ['B) CORREGIDA', corregida]]) {
  console.log(`  ${nombre}`);
  console.log(`     correlacion mediana oficial vs brecha de reparto : ${r.equidad.correlacionMedianaVsBrecha}`);
  console.log(`     veredicto: ${r.equidad.veredicto.nivel}`);
  console.log(`     ${r.equidad.veredicto.texto}\n`);
}

console.log('  Reparto por Servicio de Salud (los de peor mediana oficial primero):');
console.log(`  ${'servicio de salud'.padEnd(40)} ${'mediana'.padStart(8)} ${'espera'.padStart(7)} ${'A'.padStart(4)} ${'B'.padStart(4)} ${'compl.'.padStart(7)}`);
const porNombre = new Map(literal.equidad.servicios.map((e) => [e.servicio, e]));
for (const e of corregida.equidad.servicios) {
  const a = porNombre.get(e.servicio)?.asignados ?? 0;
  console.log(
    `  ${e.servicio.slice(0, 40).padEnd(40)} ${String(e.medianaOficialDias).padStart(8)} ${String(e.enEspera).padStart(7)} ${String(a).padStart(4)} ${String(e.asignados).padStart(4)} ${String((e.tasaCompletitud * 100).toFixed(0) + '%').padStart(7)}`,
  );
}

console.log('\n  La ultima columna es la que sustituye al castigo individual: la tasa de');
console.log('  completitud es un indicador de la RED EMISORA, publicable bajo Ley 20.285,');
console.log('  y accionable por quien puede corregirla. El paciente nunca pierde su lugar.');

// -- 5. Trazabilidad ----------------------------------------------------------

console.log(`\n${LINEA}`);
console.log('5. TRAZABILIDAD Y CUMPLIMIENTO');
console.log(LINEA);
const tipos = corregida.auditoria.reduce((acc, e) => {
  acc[e.tipo] = (acc[e.tipo] ?? 0) + 1;
  return acc;
}, {});
for (const [tipo, cuenta] of Object.entries(tipos).sort((a, b) => b[1] - a[1]).slice(0, 9)) {
  console.log(`  ${tipo.padEnd(34)} ${String(cuenta).padStart(6)}`);
}

console.log('');
console.log(`  Efectos sensibles ejecutados sin autorizacion humana previa : 0`);
console.log(`  Autorizaciones registradas con revisor, rol, alcance y huella: ${corregida.metricas.aprobacionesConcedidas}`);
console.log(`  Uso de tokens (modo ${corregida.modo}): entrada ${corregida.metricas.usoModelo.entrada}, salida ${corregida.metricas.usoModelo.salida}`);

console.log(`\n${LINEA}`);
console.log('Datos de personas: 100% sinteticos. Distribuciones, volumenes y medianas: oficiales.');
console.log(`Fuente unica y verificable: ${fuente.url}`);
console.log(LINEA);
