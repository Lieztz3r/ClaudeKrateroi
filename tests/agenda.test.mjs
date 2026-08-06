/**
 * Pruebas de la agenda por bloques horarios.
 *
 * Varias de estas no comprueban que el codigo funcione: comprueban que una
 * decision no se revierta por accidente. Si alguien vuelve a resolver la cola
 * por orden de llegada, o hace que una franja incompatible saque a la persona
 * de la lista, la suite falla.
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  construirAgenda,
  anclarCupos,
  inscribirEnCola,
  calendario,
  rejillaDelDia,
  resumirAgenda,
  franjaCompatible,
  MINUTOS_BLOQUE,
  COLACION,
  TASA_INASISTENCIA,
} from '../src/dominio/agenda.mjs';
import { evaluarElegibilidad, ESTADO_ELEGIBILIDAD } from '../src/dominio/reglas.mjs';
import { generarRonda } from '../src/datos/cohorte.mjs';

const SERVICIOS = [{ nombre: 'M. Norte' }, { nombre: 'M. Sur' }];
const ESPECIALIDADES = [
  { especialidad: 'Traumatología', registros: 300 },
  { especialidad: 'Oftalmología', registros: 200 },
];

const agendaBase = (extra = {}) =>
  construirAgenda({ servicios: SERVICIOS, especialidades: ESPECIALIDADES, dias: 5, semilla: 99, ...extra });

// -- Estructura del calendario ------------------------------------------------

test('los bloques duran 30 minutos, que es la precision de la norma que se copia', () => {
  const { bloques } = agendaBase();
  assert.equal(MINUTOS_BLOQUE, 30);
  for (const b of bloques) {
    assert.equal(b.duracionMin, 30);
    assert.ok(b.minuto === 0 || b.minuto === 30, `bloque fuera de la grilla: ${b.etiqueta}`);
  }
});

test('no se programa nada durante la colacion ni en fin de semana', () => {
  const { bloques } = agendaBase();
  for (const b of bloques) {
    assert.notEqual(b.hora, COLACION, 'hay un bloque en la hora de colacion');
    const dia = new Date(b.inicio).getDay();
    assert.ok(dia !== 0 && dia !== 6, `hay un bloque en fin de semana: ${b.dia}`);
  }
});

test('la misma semilla produce exactamente la misma agenda', () => {
  const a = resumirAgenda(agendaBase().bloques);
  const b = resumirAgenda(agendaBase().bloques);
  assert.deepEqual(a, b);
});

test('la ocupacion no satura en 100 %: tiene que poder verse un hueco', () => {
  // El bug que esto ancla: `round(capacidad * ocupacion)` con capacidades de 2 y
  // 3 da lleno para cualquier ocupacion sobre 0,84. Una agenda que nunca tiene
  // un hueco no puede mostrar el hueco, que es todo el punto de la vista.
  const { bloques } = agendaBase({ ocupacion: 0.9 });
  const resumen = resumirAgenda(bloques);

  assert.ok(resumen.libres > 0, 'ningun bloque quedo con capacidad libre');
  assert.ok(resumen.ocupacion < 1, `ocupacion saturada en ${resumen.ocupacion}`);
  assert.ok(resumen.ocupacion > 0.7, 'la agenda simulada tiene que estar cerca de llena');
});

test('la inasistencia prevista se redondea sobre el agregado, no por bloque', () => {
  // Con 2 o 3 personas citadas, `round(reservados * 0,1528)` da cero en cada
  // bloque. Sumar ceros oculta el 15 % de capacidad que no se presenta.
  const { bloques } = agendaBase();
  const resumen = resumirAgenda(bloques);

  assert.ok(resumen.reservados > 100, 'la muestra tiene que ser suficiente para que se note');
  assert.ok(resumen.inasistenciaPrevista > 0, 'la inasistencia prevista no puede dar cero');
  assert.equal(resumen.inasistenciaPrevista, Math.round(resumen.reservados * TASA_INASISTENCIA));
});

// -- Anclaje de cupos ---------------------------------------------------------

test('un cupo se ancla a un bloque de su misma especialidad y Servicio', () => {
  const { bloques } = agendaBase();
  const cupos = [
    { id: 'C-1', especialidad: 'Traumatología', servicioSalud: 'M. Norte', horasDeAviso: 48 },
    { id: 'C-2', especialidad: 'Oftalmología', servicioSalud: 'M. Sur', horasDeAviso: 72 },
  ];

  for (const c of anclarCupos(cupos, bloques, 7)) {
    const bloque = bloques.find((b) => b.id === c.bloqueId);
    assert.ok(bloque, `${c.id} no quedo anclado`);
    assert.equal(bloque.especialidad, c.especialidad);
    assert.equal(bloque.servicioSalud, c.servicioSalud);
  }
});

test('el bloque respeta las horas de aviso declaradas del cupo', () => {
  // Un cupo avisado con 72 h no puede caer mañana a primera hora: entonces las
  // horas de aviso serian ficcion. Si la agenda no llega tan lejos, el cupo se
  // marca `anclajeExacto: false` en vez de mentir.
  const { bloques } = agendaBase({ dias: 10 });
  const ahora = Date.now();
  const cupos = [{ id: 'C-1', especialidad: 'Traumatología', servicioSalud: 'M. Norte', horasDeAviso: 72 }];

  const [cupo] = anclarCupos(cupos, bloques, 7, ahora);
  if (cupo.anclajeExacto) {
    assert.ok(cupo.inicio >= ahora + 72 * 3600_000, 'el bloque cae antes del aviso declarado');
  }
});

test('anclar un cupo libera un asiento del bloque y lo reabre', () => {
  const { bloques } = agendaBase();
  const objetivo = bloques.find((b) => b.especialidad === 'Traumatología' && b.servicioSalud === 'M. Norte' && b.reservados > 0);
  const antes = objetivo.reservados;

  anclarCupos([{ id: 'C-1', especialidad: 'Traumatología', servicioSalud: 'M. Norte', horasDeAviso: 0 }], bloques, 7);

  const tocado = bloques.filter((b) => b.liberados.length > 0);
  assert.equal(tocado.length, 1);
  assert.equal(tocado[0].estado, 'LIBERADO');
  assert.ok(tocado[0].reservados < tocado[0].capacidad, 'un cupo anulado tiene que dejar un asiento libre');
  assert.ok(antes >= 0);
});

// -- Franjas ------------------------------------------------------------------

test('una franja declarada restringe la hora, y su ausencia no restringe nada', () => {
  assert.equal(franjaCompatible('MANANA', 9), true);
  assert.equal(franjaCompatible('MANANA', 15), false);
  assert.equal(franjaCompatible('TARDE', 15), true);
  assert.equal(franjaCompatible('TARDE', 9), false);
  assert.equal(franjaCompatible('CUALQUIERA', 9), true);
  // Sin dato declarado no hay restriccion: la ausencia de dato no es un limite.
  assert.equal(franjaCompatible(undefined, 9), true);
  assert.equal(franjaCompatible(null, 16), true);
});

test('una franja incompatible descarta para ESE bloque, nunca de la lista', () => {
  const paciente = {
    id: 'P-1',
    especialidad: 'Traumatología',
    servicioSalud: 'M. Norte',
    prioridad: 'ALTA',
    diasEspera: 400,
    contactoVerificado: true,
    disponibilidadInmediata: true,
    derivacionVigente: true,
    datasetCompleto: true,
    franjaPreferida: 'TARDE',
  };
  const cupo = { id: 'C-1', especialidad: 'Traumatología', servicioSalud: 'M. Norte', horasDeAviso: 72 };

  const temprano = evaluarElegibilidad({ ...cupo, hora: 9, etiqueta: '09:00' }, paciente);
  assert.equal(temprano.estado, ESTADO_ELEGIBILIDAD.NO_ELEGIBLE);
  assert.ok(temprano.motivos.some((m) => m.codigo === 'FRANJA_INCOMPATIBLE'));
  // El texto tiene que decirlo: un descarte que se lee como "no le interesa"
  // termina convertido en una inasistencia imputada a la persona.
  assert.match(temprano.motivos.find((m) => m.codigo === 'FRANJA_INCOMPATIBLE').texto, /conserva su lugar/i);

  // El mismo paciente, el mismo cupo, otra hora: elegible.
  const tarde = evaluarElegibilidad({ ...cupo, hora: 15, etiqueta: '15:00' }, paciente);
  assert.equal(tarde.estado, ESTADO_ELEGIBILIDAD.ELEGIBLE);
});

test('un cupo sin hora no aplica la regla de franja', () => {
  // Compatibilidad hacia atras: un cupo sin bloque anclado no puede descartar a
  // nadie por un horario que no tiene.
  const paciente = {
    id: 'P-1', especialidad: 'Traumatología', servicioSalud: 'M. Norte', prioridad: 'ALTA', diasEspera: 400,
    contactoVerificado: true, disponibilidadInmediata: true, derivacionVigente: true, datasetCompleto: true,
    franjaPreferida: 'TARDE',
  };
  const r = evaluarElegibilidad({ id: 'C-1', especialidad: 'Traumatología', servicioSalud: 'M. Norte', horasDeAviso: 72 }, paciente);
  assert.equal(r.estado, ESTADO_ELEGIBILIDAD.ELEGIBLE);
});

// -- Cola de suplencia --------------------------------------------------------

test('la cola respeta el tope de solicitudes activas por persona', () => {
  // Sin tope, quien tiene tiempo y datos moviles se inscribe en toda la agenda y
  // la cola deja de medir demanda para medir disponibilidad de celular.
  const { bloques } = agendaBase();
  const pacientes = Array.from({ length: 30 }, (_, i) => ({
    id: `P-${i}`,
    especialidad: 'Traumatología',
    servicioSalud: 'M. Norte',
    franjaPreferida: 'CUALQUIERA',
  }));

  inscribirEnCola(bloques, pacientes, { maxPorPaciente: 2 });

  const veces = new Map();
  for (const b of bloques) for (const id of b.cola) veces.set(id, (veces.get(id) ?? 0) + 1);
  for (const [id, n] of veces) assert.ok(n <= 2, `${id} quedo inscrito en ${n} bloques`);
});

test('la cola no supera el tope proporcional a la capacidad del bloque', () => {
  const { bloques } = agendaBase();
  const pacientes = Array.from({ length: 200 }, (_, i) => ({
    id: `P-${i}`, especialidad: 'Traumatología', servicioSalud: 'M. Norte', franjaPreferida: 'CUALQUIERA',
  }));

  inscribirEnCola(bloques, pacientes, { maxPorPaciente: 3, colaPorAsiento: 3 });

  for (const b of bloques) {
    assert.ok(b.cola.length <= b.capacidad * 3, `${b.id} tiene una cola de ${b.cola.length} para ${b.capacidad} asientos`);
  }
});

test('nadie entra a la cola de un bloque fuera de su franja', () => {
  const { bloques } = agendaBase();
  const pacientes = [
    { id: 'P-manana', especialidad: 'Traumatología', servicioSalud: 'M. Norte', franjaPreferida: 'MANANA' },
    { id: 'P-tarde', especialidad: 'Traumatología', servicioSalud: 'M. Norte', franjaPreferida: 'TARDE' },
  ];

  inscribirEnCola(bloques, pacientes, { maxPorPaciente: 20 });

  for (const b of bloques) {
    if (b.cola.includes('P-manana')) assert.ok(b.hora < COLACION, `P-manana quedo en un bloque de las ${b.etiqueta}`);
    if (b.cola.includes('P-tarde')) assert.ok(b.hora >= COLACION, `P-tarde quedo en un bloque de las ${b.etiqueta}`);
  }
});

test('la cola no cruza especialidad ni Servicio de Salud', () => {
  const { bloques } = agendaBase();
  const pacientes = [{ id: 'P-1', especialidad: 'Traumatología', servicioSalud: 'M. Norte', franjaPreferida: 'CUALQUIERA' }];

  inscribirEnCola(bloques, pacientes, { maxPorPaciente: 50 });

  for (const b of bloques) {
    if (b.cola.length === 0) continue;
    assert.equal(b.especialidad, 'Traumatología');
    assert.equal(b.servicioSalud, 'M. Norte');
  }
});

test('reinscribir no duplica: la cola se reconstruye desde cero', () => {
  const { bloques } = agendaBase();
  const pacientes = [{ id: 'P-1', especialidad: 'Traumatología', servicioSalud: 'M. Norte', franjaPreferida: 'CUALQUIERA' }];

  inscribirEnCola(bloques, pacientes, { maxPorPaciente: 3 });
  const primera = resumirAgenda(bloques).enCola;
  inscribirEnCola(bloques, pacientes, { maxPorPaciente: 3 });

  assert.equal(resumirAgenda(bloques).enCola, primera);
});

// -- Vistas -------------------------------------------------------------------

test('el calendario por dia suma exactamente lo mismo que el resumen', () => {
  const { bloques } = agendaBase();
  const resumen = resumirAgenda(bloques);
  const dias = calendario(bloques);

  assert.equal(dias.reduce((a, d) => a + d.capacidad, 0), resumen.capacidad);
  assert.equal(dias.reduce((a, d) => a + d.reservados, 0), resumen.reservados);
  assert.equal(dias.reduce((a, d) => a + d.bloques, 0), resumen.bloques);
});

test('la rejilla de un dia suma lo mismo que ese dia del calendario', () => {
  const { bloques } = agendaBase();
  const dia = calendario(bloques)[0];
  const rejilla = rejillaDelDia(bloques, dia.dia);

  assert.equal(rejilla.reduce((a, h) => a + h.capacidad, 0), dia.capacidad);
  assert.equal(rejilla.reduce((a, h) => a + h.reservados, 0), dia.reservados);
});

test('los filtros de la vista no inventan ni pierden bloques', () => {
  const { bloques } = agendaBase();
  const total = calendario(bloques).reduce((a, d) => a + d.bloques, 0);
  const porServicio = SERVICIOS.reduce(
    (a, s) => a + calendario(bloques, { servicioSalud: s.nombre }).reduce((b, d) => b + d.bloques, 0),
    0,
  );
  assert.equal(porServicio, total);
});

// -- Integracion con la ronda -------------------------------------------------

test('la ronda entrega cupos con hora y una agenda coherente', () => {
  const ronda = generarRonda({ pacientes: 300, semilla: 4242 });

  assert.ok(ronda.agenda.bloques.length > 0, 'la ronda tiene que traer agenda');
  const anclados = ronda.cupos.filter((c) => c.bloqueId);
  assert.ok(anclados.length > 0, 'ningun cupo quedo con hora');

  for (const c of anclados) {
    assert.ok(c.dia && c.etiqueta && Number.isInteger(c.hora), `${c.id} quedo sin hora completa`);
  }

  // Los cupos liberados que registra la agenda son los mismos que trae la ronda.
  const enAgenda = ronda.agenda.bloques.reduce((a, b) => a + b.liberados.length, 0);
  assert.equal(enAgenda, anclados.length);
});

test('cada paciente de la cohorte declara una franja valida', () => {
  const ronda = generarRonda({ pacientes: 200, semilla: 11 });
  const validas = new Set(['MANANA', 'TARDE', 'CUALQUIERA']);
  for (const p of ronda.pacientes) assert.ok(validas.has(p.franjaPreferida), `${p.id}: franja "${p.franjaPreferida}"`);
});
