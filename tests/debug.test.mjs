/**
 * Pruebas del modo debug y de la valorizacion.
 *
 * La prueba central de este archivo es negativa: verifica que el modo debug
 * NO pueda tocar ninguno de los invariantes del servicio. Un modo debug que
 * puede apagar la compuerta humana no es un modo debug, es una puerta trasera.
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import { ajustar, restablecer, parametros, param, DEFINICIONES, INVARIANTES_NO_AJUSTABLES, cuposRescatadosPorConfirmacion } from '../src/debug.mjs';
import { impactoDeRonda, escenariosNacionales, ANCLAJES } from '../src/datos/valorizacion.mjs';

test.beforeEach(() => restablecer());

// -- Lo que el modo debug NO puede hacer --------------------------------------

test('DEBUG: no existe ningun parametro que toque un invariante del servicio', () => {
  const claves = Object.keys(DEFINICIONES).join(' ').toLowerCase();
  for (const prohibido of ['compuerta', 'aprobacion', 'autorizacion', 'humano', 'huella',
                           'auditoria', 'allowlist', 'equidad', 'incompleta']) {
    assert.ok(!claves.includes(prohibido), `El modo debug no debe exponer "${prohibido}"`);
  }
  assert.equal(INVARIANTES_NO_AJUSTABLES.length, 5);
});

test('DEBUG: una clave desconocida se rechaza en vez de crearse', () => {
  const r = ajustar({ desactivarCompuertaHumana: true, bloquearIncompletas: true });
  assert.deepEqual(r.aplicados, {});
  assert.deepEqual(r.rechazados.sort(), ['bloquearIncompletas', 'desactivarCompuertaHumana']);
});

test('DEBUG: los valores se recortan a sus limites en vez de fallar', () => {
  ajustar({ pacientes: 999999, umbralHorasAviso: -50, maxCandidatos: 0 });
  assert.equal(param('pacientes'), DEFINICIONES.pacientes.max);
  assert.equal(param('umbralHorasAviso'), DEFINICIONES.umbralHorasAviso.min);
  assert.equal(param('maxCandidatos'), DEFINICIONES.maxCandidatos.min);
});

test('DEBUG: un valor no numerico se rechaza y no deja el sistema en estado invalido', () => {
  const antes = param('pacientes');
  const r = ajustar({ pacientes: 'muchos' });
  assert.deepEqual(r.rechazados, ['pacientes']);
  assert.equal(param('pacientes'), antes);
});

test('DEBUG: restablecer devuelve todo a los valores por defecto', () => {
  ajustar({ pacientes: 5000, umbralHorasAviso: 100, confirmacionAnticipada: true });
  restablecer();
  for (const p of parametros()) assert.equal(p.valor, DEFINICIONES[p.clave].porDefecto);
});

// -- Confirmacion anticipada --------------------------------------------------

test('la confirmacion anticipada esta apagada por defecto', () => {
  const cupos = [{ horasDeAviso: 2 }, { horasDeAviso: 100 }];
  assert.equal(cuposRescatadosPorConfirmacion(cupos, 0.15).activa, false);
});

test('activada, rescata cupos solo de los que no tenian ventana util', () => {
  ajustar({ confirmacionAnticipada: true, umbralHorasAviso: 24, tasaConversionConfirmacion: 1 });
  const cupos = [...Array(100)].map((_, i) => ({ horasDeAviso: i < 40 ? 2 : 100 }));
  const r = cuposRescatadosPorConfirmacion(cupos, 0.5);
  assert.equal(r.activa, true);
  assert.equal(r.noRecuperables, 40);
  assert.equal(r.adicionales, 20);
});

// -- Valorizacion -------------------------------------------------------------

test('los anclajes externos derivan sus tasas, no las transcriben', () => {
  // 1.185.393 / 7.757.359 = 15,28 %
  assert.ok(Math.abs(ANCLAJES.inasistencia.tasa - 0.1528) < 0.001);
  // 56.636 / 229.998 = 24,6 %
  assert.ok(Math.abs(ANCLAJES.colaAutomatica.tasaAceptacion - 0.246) < 0.001);
});

test('el impacto escala linealmente con los cupos recuperados', () => {
  const uno = impactoDeRonda({ cuposConfirmados: 1, ofertasNoAceptadas: 0 });
  const cien = impactoDeRonda({ cuposConfirmados: 100, ofertasNoAceptadas: 0 });
  // Tolerancia de 100 pesos: cada extremo se redondea por separado.
  assert.ok(Math.abs(cien.economico.valorMai - uno.economico.valorMai * 100) < 100);
  assert.equal(cien.temporal.diasPacienteEvitados, Math.round(100 * 22.6));
});

test('el impacto declara siempre que no es ahorro en caja', () => {
  const i = impactoDeRonda({ cuposConfirmados: 10, ofertasNoAceptadas: 3 });
  assert.match(i.economico.nota, /No es ahorro en caja/);
  assert.ok(i.economico.fuente.length > 0);
  assert.equal(i.temporal.esProyeccion, true);
  assert.equal(i.social.pacientesQuePerdieronSuLugar, 0);
});

test('los escenarios nacionales van marcados como escenario, no como resultado', () => {
  const e = escenariosNacionales();
  assert.equal(e.length, 3);
  assert.ok(e.every((x) => x.esEscenario === true));
  // 10 % de 1.185.393 inasistencias
  assert.equal(e[2].consultasRecuperadas, Math.round(ANCLAJES.inasistencia.inasistencias * 0.1));
});

test('el valor MLE siempre supera al MAI, como en el estudio', () => {
  for (const e of escenariosNacionales()) assert.ok(e.valorMle > e.valorMai);
});
