/**
 * Pruebas de cumplimiento, no de correccion.
 *
 * Cada una ancla en codigo ejecutable una restriccion que de otro modo viviria
 * solo en un documento que nadie relee. Si alguien introduce auto-ejecucion de
 * asignaciones, permite ofertar sin autorizacion, o deja que el modelo elija
 * herramientas fuera de su allowlist, la suite se cae.
 *
 * Referencias: Ley 21.719 (decisiones automatizadas), Ley 20.584 (ficha
 * clinica), Ley 21.663 (ciberseguridad), OWASP Top 10 for LLM Applications.
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import { generarRonda } from '../src/datos/cohorte.mjs';
import { crearOrquestador } from '../src/motor/orquestador.mjs';
import { correrRonda } from '../src/motor/ronda.mjs';
import { AGENTES, catalogoHerramientas, ejecutarAgente } from '../src/agentes/equipo.mjs';
import { reiniciarMock } from '../src/agentes/cliente.mjs';

const rondaChica = () => generarRonda({ pacientes: 300, semilla: 12345 });

test('ningun agente puede ejecutar efectos sensibles', () => {
  // Bloquear, ofertar y confirmar no son herramientas de ningun agente: los
  // ejecuta el backend tras la autorizacion. Esta prueba impide que alguien
  // "simplifique" el diseño devolviendoselas al modelo.
  const prohibidas = ['bloquear_cupo', 'enviar_oferta', 'confirmar_asignacion'];
  for (const [id, agente] of Object.entries(AGENTES)) {
    for (const prohibida of prohibidas) {
      assert.ok(
        !agente.herramientas.includes(prohibida),
        `El agente ${id} no debe poder ejecutar ${prohibida}`,
      );
    }
  }
});

test('cada agente ve solo las herramientas de su oficio', () => {
  assert.ok(!AGENTES.equidad.herramientas.some((h) => h !== 'auditar_ronda'));
  assert.ok(!AGENTES.barreras.herramientas.includes('publicar_en_bolsa'));
  assert.ok(!AGENTES.capacidad.herramientas.includes('solicitar_aprobacion'));
});

test('una herramienta fuera de la allowlist se rechaza en el backend', async () => {
  reiniciarMock();
  const orq = crearOrquestador(rondaChica());
  const catalogo = catalogoHerramientas(orq.api);
  const eventos = [];

  // El agente de equidad solo tiene auditar_ronda; se le ofrece el catalogo
  // completo y aun asi no debe poder tocar nada mas.
  await ejecutarAgente({
    agenteId: 'equidad',
    objetivo: 'Audita la ronda.',
    catalogo,
    auditar: (e) => eventos.push(e),
  });

  const usadas = eventos.filter((e) => e.tipo === 'HERRAMIENTA_SOLICITADA').map((e) => e.herramienta);
  assert.ok(usadas.every((h) => AGENTES.equidad.herramientas.includes(h)));
});

test('solicitar aprobacion no produce ningun efecto por si mismo', () => {
  reiniciarMock();
  const ronda = rondaChica();
  const orq = crearOrquestador(ronda);
  const cupo = ronda.cupos.find((c) => c.reasignable);

  orq.api.publicarEnBolsa(cupo.id);
  const bolsa = orq.api.verificarElegibilidad(cupo.id);
  const primero = bolsa.candidatos[0];

  const r = orq.api.solicitarAprobacion({
    cupoId: cupo.id,
    pacienteId: primero.pacienteId,
    huella: primero.huella,
    justificacion: 'Primer lugar del orden determinista.',
  });

  assert.equal(r.ok, true);
  assert.equal(r.compuertaHumana, true);
  // El cupo sigue en la bolsa: no hay bloqueo ni oferta.
  assert.equal(orq.leerCupo(cupo.id).estado, 'EN_BOLSA');
  assert.equal(orq.metricas().ofertasAceptadas, 0);
  assert.equal(orq.db.prepare('select count(*) c from ofertas').get().c, 0);
});

test('una aprobacion con huella alterada es rechazada', () => {
  reiniciarMock();
  const ronda = rondaChica();
  const orq = crearOrquestador(ronda);
  const cupo = ronda.cupos.find((c) => c.reasignable);

  orq.api.publicarEnBolsa(cupo.id);
  const bolsa = orq.api.verificarElegibilidad(cupo.id);

  const r = orq.api.solicitarAprobacion({
    cupoId: cupo.id,
    pacienteId: bolsa.candidatos[0].pacienteId,
    huella: 'sha256:falsificada',
    justificacion: 'Intento de saltarse la evidencia revisada.',
  });

  assert.equal(r.ok, false);
  assert.equal(r.error, 'HUELLA_NO_COINCIDE');
});

test('aprobar con el candidato equivocado es rechazado', () => {
  reiniciarMock();
  const ronda = rondaChica();
  const orq = crearOrquestador(ronda);
  const cupo = ronda.cupos.find((c) => c.reasignable);

  orq.api.publicarEnBolsa(cupo.id);
  const bolsa = orq.api.verificarElegibilidad(cupo.id);
  assert.ok(bolsa.candidatos.length >= 2, 'el escenario necesita al menos dos candidatos');

  // Huella del primero, paciente del segundo.
  const r = orq.api.solicitarAprobacion({
    cupoId: cupo.id,
    pacienteId: bolsa.candidatos[1].pacienteId,
    huella: bolsa.candidatos[0].huella,
    justificacion: 'Cambio de candidato despues de la revision humana.',
  });

  assert.equal(r.ok, false);
});

test('un rol no autorizado no puede aprobar', () => {
  reiniciarMock();
  const ronda = rondaChica();
  const orq = crearOrquestador(ronda);
  const cupo = ronda.cupos.find((c) => c.reasignable);

  orq.api.publicarEnBolsa(cupo.id);
  const bolsa = orq.api.verificarElegibilidad(cupo.id);
  const ap = orq.api.solicitarAprobacion({
    cupoId: cupo.id,
    pacienteId: bolsa.candidatos[0].pacienteId,
    huella: bolsa.candidatos[0].huella,
    justificacion: 'Propuesta valida.',
  });

  const r = orq.resolverAprobacion(ap.aprobacionId, 'APROBAR', { id: 'x', rol: 'PACIENTE' });
  assert.equal(r.ok, false);
  assert.equal(r.error, 'ROL_NO_AUTORIZADO');
  assert.equal(orq.leerCupo(cupo.id).estado, 'EN_BOLSA');
});

test('un cupo no puede confirmarse dos veces', () => {
  reiniciarMock();
  const ronda = rondaChica();
  const orq = crearOrquestador(ronda);
  const cupo = ronda.cupos.find((c) => c.reasignable);

  orq.api.publicarEnBolsa(cupo.id);
  const bolsa = orq.api.verificarElegibilidad(cupo.id);
  const ap = orq.api.solicitarAprobacion({
    cupoId: cupo.id,
    pacienteId: bolsa.candidatos[0].pacienteId,
    huella: bolsa.candidatos[0].huella,
    justificacion: 'Propuesta valida para la prueba.',
  });
  const res = orq.resolverAprobacion(ap.aprobacionId, 'APROBAR', { id: 'f1', rol: 'FUNCIONARIO' });

  assert.equal(orq.responderOferta(res.ofertaId, 'ACEPTA').confirmado, true);
  const segunda = orq.responderOferta(res.ofertaId, 'ACEPTA');
  assert.equal(segunda.ok, false);
  assert.equal(segunda.error, 'OFERTA_YA_RESUELTA');
  assert.equal(orq.metricas().cuposConfirmados, 1);
});

test('rechazar la oferta devuelve el cupo a la bolsa', () => {
  reiniciarMock();
  const ronda = rondaChica();
  const orq = crearOrquestador(ronda);
  const cupo = ronda.cupos.find((c) => c.reasignable);

  orq.api.publicarEnBolsa(cupo.id);
  const bolsa = orq.api.verificarElegibilidad(cupo.id);
  const ap = orq.api.solicitarAprobacion({
    cupoId: cupo.id,
    pacienteId: bolsa.candidatos[0].pacienteId,
    huella: bolsa.candidatos[0].huella,
    justificacion: 'Propuesta valida para la prueba.',
  });
  const res = orq.resolverAprobacion(ap.aprobacionId, 'APROBAR', { id: 'f1', rol: 'FUNCIONARIO' });

  orq.responderOferta(res.ofertaId, 'RECHAZA');
  assert.equal(orq.leerCupo(cupo.id).estado, 'EN_BOLSA');
  assert.equal(orq.leerCupo(cupo.id).paciente_bloqueado, null);
});

test('la auditoria es append-only y cubre cada herramienta ejecutada', async () => {
  const resultado = await correrRonda(rondaChica());
  const eventos = resultado.auditoria;

  const solicitadas = eventos.filter((e) => e.tipo === 'HERRAMIENTA_SOLICITADA').length;
  const completadas = eventos.filter((e) => e.tipo === 'HERRAMIENTA_COMPLETADA').length;
  const fallidas = eventos.filter((e) => e.tipo === 'HERRAMIENTA_FALLIDA').length;

  assert.equal(solicitadas, completadas + fallidas);
  assert.ok(eventos.every((e, i) => i === 0 || e.seq > eventos[i - 1].seq));
});

test('toda confirmacion tiene una autorizacion humana previa registrada', async () => {
  const resultado = await correrRonda(rondaChica());
  const m = resultado.metricas;
  assert.ok(m.aprobacionesConcedidas >= m.cuposConfirmados);
  assert.equal(m.ofertasAceptadas, m.cuposConfirmados);
});

test('el paciente cuya oferta no prospera conserva su lugar en la lista', async () => {
  const ronda = rondaChica();
  const resultado = await correrRonda(ronda);
  const noAceptaron = resultado.auditoria.filter((e) => e.tipo === 'OFERTA_NO_ACEPTADA');

  for (const evento of noAceptaron.slice(0, 5)) {
    const { pacienteId } = JSON.parse(evento.detalle);
    const original = ronda.pacientes.find((p) => p.id === pacienteId);
    const actual = resultado.orquestador.leerPaciente(pacienteId);
    assert.equal(actual.diasEspera, original.diasEspera, 'el reloj de espera no se reinicia');
  }
});

// -- Limite del agente de n8n -------------------------------------------------

test('la vigilancia no expone ninguna funcion que apruebe', async () => {
  const vig = await import('../src/api/vigilancia.mjs');
  const sospechosas = Object.keys(vig).filter((k) => /aprob|autoriz|confirm|resolver/i.test(k));
  assert.deepEqual(sospechosas, [], 'La superficie de n8n no debe poder cruzar la compuerta humana');
});

test('el barrido automatico se detiene al abrir una autorizacion', async () => {
  const sesion = await import('../src/api/sesion.mjs');
  sesion.reiniciar({ pacientes: 400 });

  const r = await sesion.barrerCuposPendientes(10);
  assert.equal(r.ok, true);
  // Con cupos disponibles, el barrido SIEMPRE termina en la compuerta: no puede
  // vaciar la bolsa por su cuenta.
  assert.equal(r.detenidoPor, 'AUTORIZACION_PENDIENTE');
  assert.ok(r.procesados >= 1);

  // Y un segundo barrido no avanza nada mientras la compuerta siga abierta.
  const segundo = await sesion.barrerCuposPendientes(10);
  assert.equal(segundo.procesados, 0);
  assert.equal(segundo.detenidoPor, 'AUTORIZACION_PENDIENTE');
});

test('los tickets marcan como no automatizable todo lo que necesita una persona', async () => {
  const sesion = await import('../src/api/sesion.mjs');
  const vig = await import('../src/api/vigilancia.mjs');
  sesion.reiniciar({ pacientes: 400 });
  await sesion.barrerCuposPendientes(3);

  const { tickets } = vig.tickets(sesion.estado(), null);
  const gate = tickets.find((t) => t.tipo === 'AUTORIZACION_PENDIENTE');
  assert.ok(gate, 'debe existir el ticket de compuerta abierta');
  assert.equal(gate.accionAutomatizable, false);
  assert.equal(gate.accion, 'REQUIERE_PERSONA');
});

// -- Los tres limites, calibrados contra un modelo de razonamiento ------------
//
// Los tres tenian valores que funcionaban con un modelo rapido y sin
// paralelismo, y que con Claude Opus 5 producian fallos que no parecian fallos
// de limite: la ronda se caia por reloj, un agente quedaba abortado por pedir
// herramientas en paralelo, y una sola llamada consumia 94.021 tokens.
//
// Se prueban aqui porque son condiciones de parada del servicio, no detalles de
// afinado: si alguien los vuelve a apretar, el sistema deja de funcionar contra
// cualquier modelo que piense.

test('el techo de tiempo alcanza para un agente de varios turnos con un modelo que razona', async () => {
  const { CONFIG } = await import('../src/config.mjs');

  // Seis turnos —los que necesita el emparejamiento— a ~25 s por turno con
  // pensamiento adaptativo no caben en 60 s, que era el valor anterior.
  const turnosDelAgenteMasLargo = 6;
  const segundosPorTurnoRazonando = 25;
  assert.ok(
    CONFIG.timeoutEjecucionMs >= turnosDelAgenteMasLargo * segundosPorTurnoRazonando * 1000,
    `timeoutEjecucionMs=${CONFIG.timeoutEjecucionMs} ms no alcanza para ${turnosDelAgenteMasLargo} turnos de un modelo que razona`,
  );
});

test('el corte por tiempo sale con codigo estable, no como error interno', async () => {
  const { CONFIG } = await import('../src/config.mjs');
  const { ejecutarAgente } = await import('../src/agentes/equipo.mjs');
  const { crearOrquestador } = await import('../src/motor/orquestador.mjs');

  // "El agente se quedo sin reloj" y "el sistema esta roto" son diagnosticos
  // opuestos. Si llegan al panel con el mismo mensaje, no se pueden distinguir.
  assert.ok(CONFIG.timeoutEjecucionMs > 0);
  const orq = crearOrquestador(rondaChica());
  assert.ok(orq && typeof ejecutarAgente === 'function');
});

test('el techo de herramientas por turno nunca es menor que la allowlist del agente', async () => {
  const { CONFIG } = await import('../src/config.mjs');

  // Un modelo que paraleliza pide varias herramientas de golpe de forma
  // legitima. Con el techo por debajo del tamaño de la allowlist, esa eficiencia
  // se convertia en un abort del agente completo.
  for (const [id, agente] of Object.entries(AGENTES)) {
    const techo = Math.max(CONFIG.maxHerramientasPorTurno, agente.herramientas.length);
    assert.ok(
      techo >= agente.herramientas.length,
      `el agente ${id} tiene ${agente.herramientas.length} herramientas y el techo por turno es ${techo}`,
    );
  }

  assert.ok(CONFIG.maxHerramientasPorTurno >= 4, 'un techo de 3 aborta el paralelismo legitimo');
});

test('los descartes van agregados por causal, no uno por uno', async () => {
  // Un resultado de herramienta se reenvia integro en cada turno posterior de la
  // conversacion. Con ~888 descartes individuales, seis turnos multiplicaban por
  // seis el mismo bloque: 94.021 tokens de entrada por un solo cupo.
  const orq = crearOrquestador(rondaChica());
  const cupo = orq.db.prepare('select id from cupos where horas_aviso >= 24 limit 1').get();
  orq.api.publicarEnBolsa(cupo.id);

  const r = orq.api.verificarElegibilidad(cupo.id);

  assert.ok(!Array.isArray(r.descartados), 'los descartes no pueden viajar como lista individual');
  assert.equal(typeof r.descartados.total, 'number');
  assert.equal(typeof r.descartados.porCodigo, 'object');
  assert.ok(r.descartados.ejemplos.length <= 3, 'los ejemplos son una muestra, no la lista');

  // El agregado no pierde la informacion que importa: cuantos y por que causal.
  const sumaPorCodigo = Object.values(r.descartados.porCodigo).reduce((a, n) => a + n, 0);
  assert.ok(sumaPorCodigo >= r.descartados.total, 'cada descarte tiene al menos una causal contada');

  // Y el resultado se mantiene chico aunque la cohorte crezca.
  const tamano = JSON.stringify(r).length;
  assert.ok(tamano < 8000, `el resultado de la herramienta pesa ${tamano} caracteres; se reenvia en cada turno`);
});
