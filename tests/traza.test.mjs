/**
 * Pruebas de la traza del agente.
 *
 * La traza es lo que se muestra en pantalla como evidencia de que el sistema
 * hace lo que dice hacer. Por eso se prueba como se prueba un contrato y no
 * como se prueba una vista: si cambia de forma, la pantalla deja de demostrar
 * lo que tiene que demostrar y nadie se entera hasta que alguien la mira.
 *
 * Tres cosas se anclan aqui:
 *
 *   1. La traza sale de la auditoria append-only, no de un log paralelo.
 *   2. La secuencia de herramientas del emparejamiento es la declarada.
 *   3. Ni la entrada, ni las llamadas, ni la salida llevan datos personales.
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import * as sesion from '../src/api/sesion.mjs';

/** Procesa el primer cupo recuperable y devuelve su traza. */
async function trazaDeUnCupo() {
  sesion.reiniciar({ pacientes: 900 });
  const cupo = sesion.estado().cupos.find((c) => c.estado === 'LIBERADO' && c.horas_aviso >= 24);
  assert.ok(cupo, 'la ronda tiene que traer al menos un cupo recuperable');

  await sesion.procesarCupo(cupo.id);
  const estado = sesion.estado();
  assert.ok(estado.traza, 'procesar un cupo tiene que dejar traza');
  return { traza: estado.traza, estado, cupo };
}

// -- Entrada ------------------------------------------------------------------

test('la entrada declara el evento, el cupo y el objetivo', async () => {
  const { traza, cupo } = await trazaDeUnCupo();
  const e = traza.entrada;

  assert.equal(e.evento, 'CUPO_CANCELADO');
  assert.equal(e.cupoId, cupo.id);
  assert.equal(e.especialidad, cupo.especialidad);
  assert.equal(e.objetivo, 'intentar reasignar');
  assert.equal(typeof e.horasDeAviso, 'number');
  // La hora concreta del cupo: sin ella el agente no puede razonar sobre franjas.
  assert.match(e.hora ?? '', /^\d{2}:\d{2}$/);
});

test('la traza declara con que proveedor y modelo se produjo', async () => {
  const { traza } = await trazaDeUnCupo();
  assert.ok(traza.proveedor, 'sin proveedor la traza no es verificable contra la consola');
  assert.ok(traza.modelo, 'sin modelo tampoco');
});

// -- Actividad ----------------------------------------------------------------

test('el emparejamiento recorre las cinco herramientas declaradas, en orden', async () => {
  const { traza } = await trazaDeUnCupo();
  const pedidas = traza.llamadas.map((l) => l.herramienta);

  const esperadas = [
    'obtener_cupo',
    'buscar_candidatos',
    'verificar_elegibilidad',
    'consultar_requisitos',
    'solicitar_aprobacion',
  ];

  // Se comprueba el ORDEN RELATIVO, no la igualdad: antes del emparejamiento
  // corre el agente de capacidad, y sus llamadas tambien estan en la traza.
  let desde = -1;
  for (const herramienta of esperadas) {
    const i = pedidas.indexOf(herramienta, desde + 1);
    assert.notEqual(i, -1, `falta ${herramienta} en la traza: ${pedidas.join(' → ')}`);
    assert.ok(i > desde, `${herramienta} aparece fuera de orden`);
    desde = i;
  }
});

test('cada llamada trae la entrada exacta que se valido contra el esquema', async () => {
  const { traza } = await trazaDeUnCupo();

  for (const l of traza.llamadas) {
    assert.equal(typeof l.orden, 'number');
    assert.ok(l.herramienta, 'una llamada sin nombre de herramienta no es auditable');
    assert.equal(typeof l.entrada, 'object');
    assert.ok(l.agente, 'la auditoria dice que AGENTE pidio que cosa, no "la IA"');
  }

  // La llamada que la pantalla expande por defecto: es la que demuestra que se
  // verifico al candidato concreto antes de proponerlo.
  const requisitos = traza.llamadas.find((l) => l.herramienta === 'consultar_requisitos');
  assert.ok(requisitos, 'tiene que existir la consulta de requisitos');
  assert.equal(requisitos.entrada.cupoId, traza.entrada.cupoId);
  assert.match(requisitos.entrada.pacienteId, /^P-/);
});

test('la traza se reconstruye desde la auditoria, no desde un log aparte', async () => {
  const { traza, estado } = await trazaDeUnCupo();

  // Cada llamada de la traza tiene que existir como evento de auditoria con la
  // misma herramienta. Si alguien alimentara la pantalla desde otra fuente,
  // esta prueba se cae.
  const enAuditoria = estado.auditoria
    .filter((x) => x.tipo === 'HERRAMIENTA_SOLICITADA')
    .map((x) => x.detalle.herramienta);

  for (const l of traza.llamadas) {
    assert.ok(enAuditoria.includes(l.herramienta), `${l.herramienta} no aparece en la auditoria`);
  }
});

// -- Salida -------------------------------------------------------------------

test('la salida trae los campos que la persona necesita para decidir', async () => {
  const { traza } = await trazaDeUnCupo();
  const s = traza.salida;
  assert.ok(s, 'el recorrido tiene que terminar en una propuesta');

  assert.match(s.candidatoPropuesto, /^P-/);
  assert.equal(s.ordenInstitucional, 1, 'siempre se propone al primero del orden determinista');
  assert.ok(['URGENTE', 'ALTA', 'MEDIA', 'BAJA'].includes(s.prioridadRecibida));
  assert.equal(typeof s.antiguedadDias, 'number');
  assert.ok(s.requisitos, 'los requisitos se resumen para que se lean de un vistazo');
  assert.match(s.huella, /^sha256:/);
});

test('la accion propuesta es una propuesta, y no hay efecto ejecutado', async () => {
  const { traza, estado, cupo } = await trazaDeUnCupo();

  assert.equal(traza.salida.accionPropuesta, 'autorizar OFFER_WORKFLOW');

  // Y que sea propuesta no es una etiqueta: se verifica contra el estado real.
  assert.equal(estado.cupos.find((c) => c.id === cupo.id).estado, 'EN_BOLSA');
  assert.equal(estado.ofertaAbierta, null, 'no puede haber oferta antes de la autorizacion');
  assert.equal(estado.metricas.ofertasAceptadas, 0);
});

test('la prioridad se declara como recibida, nunca como calculada', async () => {
  const { traza } = await trazaDeUnCupo();
  // El texto que acompaña a la prioridad importa: es lo que impide que alguien
  // lea la pantalla y crea que el modelo prioriza pacientes. Tiene que atribuir
  // la prioridad al prestador Y negar explicitamente al modelo — decir solo lo
  // primero deja la duda abierta.
  assert.match(traza.salida.origenPrioridad, /prestador/i);
  assert.match(traza.salida.origenPrioridad, /no (la fija |lo fija )?el modelo/i);
});

// -- Minimizacion -------------------------------------------------------------

test('la traza completa no lleva ningun dato personal', async () => {
  const { traza } = await trazaDeUnCupo();
  const texto = JSON.stringify(traza);

  // Los pacientes son codigos internos. Si apareciera un RUT, un telefono o un
  // nombre, la pantalla que se muestra al jurado estaria filtrando datos que el
  // sistema promete no tratar.
  assert.ok(!/\b\d{1,2}\.\d{3}\.\d{3}-[\dkK]\b/.test(texto), 'hay algo con forma de RUT');
  assert.ok(!/\+?56\s?9\s?\d{4}\s?\d{4}/.test(texto), 'hay algo con forma de telefono');
  for (const clave of ['nombre', 'rut', 'telefono', 'direccion', 'correo']) {
    assert.ok(!texto.toLowerCase().includes(`"${clave}"`), `la traza expone el campo ${clave}`);
  }
});

test('reiniciar la ronda limpia la traza', async () => {
  await trazaDeUnCupo();
  sesion.reiniciar({ pacientes: 200 });
  assert.equal(sesion.estado().traza, null, 'una traza vieja sobre una ronda nueva induce a error');
});
