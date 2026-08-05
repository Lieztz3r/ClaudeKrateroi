/**
 * Pruebas del motor determinista.
 *
 * Varias de estas no comprueban que el codigo funcione sino que una decision de
 * diseño no se revierta por accidente. Si alguien vuelve a excluir pacientes por
 * completitud, o deja que el orden dependa de algo que no sea prioridad y
 * antiguedad, la suite falla.
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  evaluarElegibilidad,
  evaluarBolsa,
  ordenar,
  pasaporte,
  huellaCandidato,
  ESTADO_ELEGIBILIDAD,
} from '../src/dominio/reglas.mjs';

const CUPO = {
  id: 'C-1',
  especialidad: 'Cardiología',
  servicioSalud: 'Antofagasta',
  horasDeAviso: 72,
};

const base = (extra = {}) => ({
  id: 'P-1',
  especialidad: 'Cardiología',
  servicioSalud: 'Antofagasta',
  prioridad: 'ALTA',
  diasEspera: 200,
  contactoVerificado: true,
  disponibilidadInmediata: true,
  derivacionVigente: true,
  datasetCompleto: true,
  establecimientoOrigen: 'Hospital de Mejillones',
  ...extra,
});

test('otra especialidad queda fuera de este cupo', () => {
  const r = evaluarElegibilidad(CUPO, base({ especialidad: 'Oftalmología' }));
  assert.equal(r.estado, ESTADO_ELEGIBILIDAD.NO_ELEGIBLE);
  assert.ok(r.motivos.some((m) => m.codigo === 'ESPECIALIDAD_DISTINTA'));
});

test('derivacion vencida descarta para este cupo, no de la lista', () => {
  const r = evaluarElegibilidad(CUPO, base({ derivacionVigente: false }));
  assert.equal(r.estado, ESTADO_ELEGIBILIDAD.NO_ELEGIBLE);
  const motivo = r.motivos.find((m) => m.codigo === 'DERIVACION_VENCIDA');
  assert.ok(motivo.texto.includes('conserva su antiguedad'));
});

test('un cupo con menos de 24 h exige disponibilidad inmediata', () => {
  const urgente = { ...CUPO, horasDeAviso: 5 };
  assert.equal(
    evaluarElegibilidad(urgente, base({ disponibilidadInmediata: false })).estado,
    ESTADO_ELEGIBILIDAD.NO_ELEGIBLE,
  );
  assert.notEqual(
    evaluarElegibilidad(urgente, base({ disponibilidadInmediata: true })).estado,
    ESTADO_ELEGIBILIDAD.NO_ELEGIBLE,
  );
});

// -- Salvaguarda de equidad ---------------------------------------------------

test('EQUIDAD: un dataset incompleto NO excluye al paciente', () => {
  const r = evaluarElegibilidad(CUPO, base({ datasetCompleto: false }));
  assert.equal(r.estado, ESTADO_ELEGIBILIDAD.REVISION_REQUERIDA);
  assert.notEqual(r.estado, ESTADO_ELEGIBILIDAD.NO_ELEGIBLE);
  assert.ok(r.pendientes.some((p) => p.codigo === 'DATASET_INCOMPLETO'));
});

test('EQUIDAD: la exigencia de completitud apunta al establecimiento emisor', () => {
  const p = pasaporte(base({ datasetCompleto: false }));
  const item = p.items.find((i) => i.clave === 'antecedentes');
  assert.equal(item.ok, false);
  assert.equal(item.responsable, 'establecimiento-emisor');
});

test('EQUIDAD: el modo literal solo existe para contrastar y esta apagado por defecto', () => {
  const paciente = base({ datasetCompleto: false });
  assert.equal(evaluarElegibilidad(CUPO, paciente).estado, ESTADO_ELEGIBILIDAD.REVISION_REQUERIDA);
  assert.equal(
    evaluarElegibilidad(CUPO, paciente, { bloquearIncompletas: true }).estado,
    ESTADO_ELEGIBILIDAD.NO_ELEGIBLE,
  );
});

// -- Orden --------------------------------------------------------------------

test('el orden respeta prioridad y luego antiguedad', () => {
  const candidatos = [
    { paciente: base({ id: 'P-A', prioridad: 'MEDIA', diasEspera: 900 }) },
    { paciente: base({ id: 'P-B', prioridad: 'URGENTE', diasEspera: 10 }) },
    { paciente: base({ id: 'P-C', prioridad: 'MEDIA', diasEspera: 950 }) },
  ];
  assert.deepEqual(
    ordenar(candidatos).map((c) => c.paciente.id),
    ['P-B', 'P-C', 'P-A'],
  );
});

test('el orden es estable y reproducible ante empate total', () => {
  const empatados = ['P-3', 'P-1', 'P-2'].map((id) => ({ paciente: base({ id }) }));
  const a = ordenar(empatados).map((c) => c.paciente.id);
  const b = ordenar([...empatados].reverse()).map((c) => c.paciente.id);
  assert.deepEqual(a, b);
  assert.deepEqual(a, ['P-1', 'P-2', 'P-3']);
});

test('la misma entrada produce siempre el mismo resultado', () => {
  const pacientes = Array.from({ length: 20 }, (_, i) =>
    base({ id: `P-${i}`, diasEspera: 100 + i, prioridad: i % 2 ? 'ALTA' : 'MEDIA' }),
  );
  const uno = evaluarBolsa(CUPO, pacientes);
  const dos = evaluarBolsa(CUPO, pacientes);
  assert.deepEqual(
    uno.candidatos.map((c) => c.huella),
    dos.candidatos.map((c) => c.huella),
  );
});

// -- Huella de evidencia ------------------------------------------------------

test('la huella cambia si cambia el candidato', () => {
  const elegibilidad = evaluarElegibilidad(CUPO, base());
  const a = huellaCandidato({ cupo: CUPO, paciente: base({ id: 'P-1' }), elegibilidad, rango: 1 });
  const b = huellaCandidato({ cupo: CUPO, paciente: base({ id: 'P-2' }), elegibilidad, rango: 1 });
  assert.notEqual(a, b);
});

test('la huella cambia si cambia el lugar en la cola', () => {
  const elegibilidad = evaluarElegibilidad(CUPO, base());
  const a = huellaCandidato({ cupo: CUPO, paciente: base(), elegibilidad, rango: 1 });
  const b = huellaCandidato({ cupo: CUPO, paciente: base(), elegibilidad, rango: 2 });
  assert.notEqual(a, b);
});

// -- Pasaporte de Preparacion -------------------------------------------------

test('sin contacto verificado el pasaporte bloquea', () => {
  assert.equal(pasaporte(base({ contactoVerificado: false })).estado, 'NO_PREPARADO');
});

test('con antecedentes incompletos el pasaporte avisa pero no bloquea', () => {
  assert.equal(pasaporte(base({ datasetCompleto: false })).estado, 'PREPARADO_CON_PENDIENTES');
});
