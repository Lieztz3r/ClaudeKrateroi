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
  rangoDe,
  PRIORIDAD_RNLE,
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

// -- Prioridad contra la norma del registro nacional --------------------------
//
// La norma tecnica del RNLE define PrioridadDestino con cuatro valores y declara
// que al INGRESAR el valor por defecto es 0 ("Sin Prioridad"). O sea: en una
// carga real, el caso mas frecuente llega sin banda. Estas pruebas fijan que el
// sistema lo trate como lo que es —un dato pendiente— y no como un accidente.

test('el vocabulario de prioridad cubre los cuatro valores del registro', () => {
  for (const banda of Object.values(PRIORIDAD_RNLE)) {
    assert.notEqual(rangoDe(banda), null, `la banda ${banda} del registro no tiene peso asignado`);
  }
  assert.equal(rangoDe('SIN_PRIORIDAD'), 0, 'Sin Prioridad pesa 0, detras de cualquier banda declarada');
});

test('una banda fuera del vocabulario no rompe el orden', () => {
  // El fallo que esto corrige: `undefined - undefined` es NaN, un comparador que
  // devuelve NaN se comporta como "son iguales" y el orden deja de ser
  // reproducible. Un dato malo puede perjudicar a su propio registro; no puede
  // desordenar los demas.
  const candidatos = [
    { paciente: { id: 'P-mala', prioridad: 'PRIORITARIO_AAA', diasEspera: 900 } },
    { paciente: { id: 'P-baja', prioridad: 'BAJA', diasEspera: 10 } },
    { paciente: { id: 'P-alta', prioridad: 'ALTA', diasEspera: 10 } },
  ];

  const orden = ordenar(candidatos).map((c) => c.paciente.id);
  assert.deepEqual(orden, ['P-alta', 'P-baja', 'P-mala'], 'la banda desconocida va al final, no al medio ni al azar');

  // Reproducible: el mismo conjunto en otro orden de entrada da el mismo
  // resultado. Con el comparador roto esto no se sostenia.
  const revuelto = ordenar([candidatos[2], candidatos[0], candidatos[1]]).map((c) => c.paciente.id);
  assert.deepEqual(revuelto, orden, 'el orden tiene que depender de los datos, no del orden de llegada');
});

test('llegar sin prioridad no descarta, pero deja pendiente', () => {
  const r = evaluarElegibilidad(CUPO, base({ prioridad: 'SIN_PRIORIDAD' }));

  assert.equal(r.estado, ESTADO_ELEGIBILIDAD.REVISION_REQUERIDA);
  assert.ok(
    r.pendientes.some((p) => p.codigo === 'PRIORIDAD_PENDIENTE'),
    'la norma exige la prioridad asignada al agendar, que es justo lo que se esta por hacer',
  );
  assert.equal(r.motivos.length > 0, true, 'sigue siendo candidato: conserva su antiguedad');
});

test('una banda no normada se marca para que alguien la clasifique', () => {
  const r = evaluarElegibilidad(CUPO, base({ prioridad: 'URGENTISIMO' }));

  assert.equal(r.estado, ESTADO_ELEGIBILIDAD.REVISION_REQUERIDA);
  assert.ok(r.pendientes.some((p) => p.codigo === 'PRIORIDAD_NO_NORMADA'));
});
