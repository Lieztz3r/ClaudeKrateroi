/**
 * Pruebas del reparto, del tiempo real y del endurecimiento del servidor.
 *
 * La linea que todas defienden es la misma del resto del sistema: se puede
 * automatizar detectar, clasificar, priorizar y REPARTIR. No se puede
 * automatizar autorizar. Repartir un caso y tomarlo no mueve un solo cupo.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';

import * as bandejas from '../src/api/bandejas.mjs';
import * as vigilancia from '../src/api/vigilancia.mjs';
import * as sesion from '../src/api/sesion.mjs';
import { minimizar } from '../src/api/eventos.mjs';
import { cabecerasSeguridad, dentroDelLimite, resolverCors, rutaSegura } from '../src/api/servidor.mjs';
import { CONFIG } from '../src/config.mjs';

const ticketDe = (servicio, cupoId = 'C-9001') => ({
  tipo: 'CUPO_SIN_PROCESAR',
  severidad: 'CRITICO',
  cupoId,
  servicioSalud: servicio,
  accionAutomatizable: true,
  detalle: 'ticket de prueba',
});

// -- Limite del reparto -------------------------------------------------------

test('el reparto no expone ninguna funcion que apruebe', async () => {
  const mod = await import('../src/api/bandejas.mjs');
  const sospechosas = Object.keys(mod).filter((k) => /aprob|autoriz|confirm|resolver|ofertar|bloquear/i.test(k));
  assert.deepEqual(sospechosas, [], 'Repartir no puede convertirse en autorizar');
});

test('tomar un ticket no mueve el cupo ni cruza la compuerta', async () => {
  bandejas.reiniciarReparto();
  sesion.reiniciar({ pacientes: 400 });

  const barrido = await sesion.barrerCuposPendientes(10);
  assert.equal(barrido.detenidoPor, 'AUTORIZACION_PENDIENTE');

  const antes = sesion.estado();
  const gate = vigilancia.tickets(antes, null).tickets.find((t) => t.tipo === 'AUTORIZACION_PENDIENTE');
  assert.ok(gate, 'debe existir el ticket de compuerta abierta');

  const r = bandejas.tomar(gate.id, CONFIG.funcionarios[0].id);
  assert.equal(r.ok, true);

  // Lo unico que cambio es quien lo esta mirando.
  const despues = sesion.estado();
  assert.equal(despues.pendiente.cupoId, antes.pendiente.cupoId, 'la compuerta sigue abierta');
  assert.equal(despues.metricas.cuposConfirmados, antes.metricas.cuposConfirmados);
  assert.equal(despues.metricas.aprobacionesConcedidas, antes.metricas.aprobacionesConcedidas);
  assert.equal(
    despues.cupos.find((c) => c.id === antes.pendiente.cupoId).estado,
    antes.cupos.find((c) => c.id === antes.pendiente.cupoId).estado,
    'el estado del cupo no cambia por tomar el ticket',
  );
});

// -- Reparto ------------------------------------------------------------------

test('un ticket solo puede caer en quien atiende ese Servicio de Salud', () => {
  bandejas.reiniciarReparto();
  const servicio = CONFIG.serviciosSalud[0];
  const elegido = bandejas.destinatario(ticketDe(servicio));

  const persona = bandejas.funcionario(elegido.id);
  assert.ok(persona.serviciosSalud.includes(servicio), `${persona.id} no atiende ${servicio}`);
});

test('el reparto es determinista: el mismo ticket cae siempre en la misma persona', () => {
  bandejas.reiniciarReparto();
  const t = ticketDe(CONFIG.serviciosSalud[1], 'C-9042');
  const primero = bandejas.destinatario(t).id;
  for (let i = 0; i < 5; i += 1) assert.equal(bandejas.destinatario(t).id, primero);
});

test('el identificador del ticket es estable entre barridos', () => {
  const t = ticketDe(CONFIG.serviciosSalud[0], 'C-9007');
  assert.equal(bandejas.idTicket(t), bandejas.idTicket({ ...t, detalle: 'texto distinto' }));
  assert.notEqual(bandejas.idTicket(t), bandejas.idTicket({ ...t, cupoId: 'C-9008' }));
});

test('dos personas no pueden trabajar el mismo caso', () => {
  bandejas.reiniciarReparto();
  const [a, b] = CONFIG.funcionarios;

  assert.equal(bandejas.tomar('T-prueba', a.id).ok, true);
  const choque = bandejas.tomar('T-prueba', b.id);
  assert.equal(choque.ok, false);
  assert.equal(choque.error, 'TICKET_YA_TOMADO');

  // Y no se puede soltar lo que no es tuyo.
  assert.equal(bandejas.soltar('T-prueba', b.id).error, 'NO_ES_TU_TICKET');
  assert.equal(bandejas.soltar('T-prueba', a.id).liberado, true);
  assert.equal(bandejas.tomar('T-prueba', b.id).ok, true);
});

test('un id de funcionario que no esta en la nomina se rechaza', () => {
  assert.equal(bandejas.tomar('T-x', 'intruso').error, 'FUNCIONARIO_DESCONOCIDO');
  assert.equal(bandejas.funcionario('intruso'), null);
});

test('la bandeja de una persona solo trae sus casos', async () => {
  bandejas.reiniciarReparto();
  sesion.reiniciar({ pacientes: 400 });
  await sesion.barrerCuposPendientes(3);

  const estado = sesion.estado();
  const quien = CONFIG.funcionarios[0].id;
  const mia = vigilancia.bandejaDe(estado, null, quien);

  assert.equal(mia.funcionarioId, quien);
  for (const t of mia.tickets) {
    assert.ok(t.asignadoA?.id === quien || t.tomadoPor === quien, `${t.id} no es de ${quien}`);
  }
});

test('todo ticket sale con dueño y con identificador', async () => {
  bandejas.reiniciarReparto();
  sesion.reiniciar({ pacientes: 400 });

  const { tickets, bandejas: reparto } = vigilancia.tickets(sesion.estado(), null);
  assert.ok(tickets.length > 0);
  for (const t of tickets) {
    assert.match(t.id, /^T-[0-9a-f]{10}$/);
    assert.ok(t.asignadoA?.id, `${t.tipo} salio sin dueño`);
  }
  assert.equal(
    reparto.reduce((a, p) => a + p.asignados, 0),
    tickets.length,
    'cada ticket cuenta en exactamente una bandeja',
  );
});

// -- Minimizacion de lo que sale del proceso ---------------------------------

test('lo que se empuja fuera del proceso no lleva datos de personas', () => {
  const evento = {
    tipo: 'COMPUERTA_ABIERTA',
    cupoId: 'C-8000',
    pacienteId: 'P-1042',
    servicioSalud: 'M. Norte',
    revisor: 'funcionario-01',
    lectura: { textoOriginal: 'mi hija me lleva' },
    preconsulta: [{ campo: 'motivo', valor: 'dolor' }],
    anidado: { pacienteId: 'P-99', telefono: '+56 9 1234 5678', cupoId: 'C-1' },
  };

  const salida = minimizar(evento);

  const texto = JSON.stringify(salida);
  for (const prohibido of ['P-1042', 'P-99', 'mi hija me lleva', '1234 5678', 'dolor']) {
    assert.ok(!texto.includes(prohibido), `se filtro "${prohibido}" hacia afuera`);
  }
  // Lo que si tiene que viajar, viaja: sin esto el agente no puede enrutar.
  assert.equal(salida.cupoId, 'C-8000');
  assert.equal(salida.servicioSalud, 'M. Norte');
  assert.equal(salida.anidado.cupoId, 'C-1');
});

test('el veredicto de equidad viaja en el estado, no solo en su propia respuesta', async () => {
  // Regresion de un fallo que no se ve en el codigo, solo en pantalla: el panel
  // se repinta entero ante cualquier evento en tiempo real —incluido el que
  // publica la propia auditoria—, asi que un resultado que viviera unicamente
  // en el DOM aparecia y se borraba medio segundo despues.
  //
  // La condicion que lo impide es que el veredicto sea DERIVABLE DEL ESTADO.
  sesion.reiniciar({ pacientes: 300 });
  assert.equal(sesion.estado().equidad, null, 'una ronda nueva no arrastra el veredicto de la anterior');

  const auditoria = await sesion.auditarEquidad();
  const enEstado = sesion.estado().equidad;

  assert.ok(enEstado, 'tras auditar, el estado tiene que traer el veredicto');
  assert.equal(enEstado.veredicto.nivel, auditoria.veredicto.nivel);
  assert.equal(enEstado.correlacionMedianaVsBrecha, auditoria.correlacionMedianaVsBrecha);
  assert.ok(Array.isArray(enEstado.servicios) && enEstado.servicios.length > 0);

  // Y sobrevive a releer el estado, que es lo que hace cada repintado.
  assert.equal(sesion.estado().equidad.veredicto.nivel, auditoria.veredicto.nivel);
});

test('el estado que consume el panel no incluye ningun secreto', () => {
  sesion.reiniciar({ pacientes: 200 });
  const texto = JSON.stringify(sesion.estado());
  assert.ok(!texto.includes('apiKey'), 'el estado no puede exponer la clave de API');
  assert.ok(!/sk-ant-/.test(texto), 'ninguna clave de Anthropic puede viajar al navegador');
});

// -- Endurecimiento del servidor ---------------------------------------------

test('toda respuesta lleva cabeceras de seguridad y CSP sin scripts en linea', () => {
  const c = cabecerasSeguridad();
  assert.match(c['content-security-policy'], /script-src 'self'/);
  assert.ok(!c['content-security-policy'].includes("script-src 'self' 'unsafe-inline'"));
  assert.match(c['content-security-policy'], /frame-ancestors 'none'/);
  assert.equal(c['x-content-type-options'], 'nosniff');
  assert.equal(c['x-frame-options'], 'DENY');
  assert.equal(c['referrer-policy'], 'no-referrer');
});

test('CORS no refleja el origen recibido ni admite comodines', () => {
  // Con la lista vacia (por defecto) no se emite ninguna cabecera: mismo origen.
  assert.deepEqual(resolverCors('https://cualquier-cosa.cl'), {});
  assert.deepEqual(resolverCors(undefined), {});
});

test('los archivos estaticos no pueden salir de /web', () => {
  assert.equal(rutaSegura('/../package.json'), null);
  assert.equal(rutaSegura('/js/../../src/config.mjs'), null);
  assert.equal(rutaSegura('/../../.env'), null);
  // Y solo se sirven extensiones de la lista blanca.
  assert.equal(rutaSegura('/datos.json'), null);
  assert.ok(rutaSegura('/estilos.css').tipo.startsWith('text/css'));
  assert.ok(rutaSegura('/').tipo.startsWith('text/html'));
});

test('una configuracion mal formada detiene el arranque', () => {
  // Se ejecuta en un proceso aparte porque CONFIG se congela al importar. Es
  // preferible no arrancar a arrancar creyendo tener una restriccion que no se
  // esta aplicando: un CORS con comodin es exactamente ese caso.
  const guion = "import('./src/config.mjs').then(m=>{try{m.validarConfiguracion();console.log('NO_ABORTO')}catch(e){console.log('ABORTO:'+e.message.replace(/\\n/g,' '))}})";

  const correr = (env) =>
    execFileSync(process.execPath, ['-e', guion], {
      cwd: new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'),
      env: { ...process.env, ARCHIVO_ENV: 'no-existe.env', ...env },
      encoding: 'utf8',
    });

  assert.match(correr({ ORIGENES_PERMITIDOS: '*' }), /ABORTO:.*no admite/);
  assert.match(correr({ PUERTO: '99999' }), /ABORTO:.*PUERTO invalido/);
  assert.match(correr({ CLAUDE_ESFUERZO: 'turbo' }), /ABORTO:.*CLAUDE_ESFUERZO/);
  assert.match(correr({ FUNCIONARIOS: '{no es json}' }), /ABORTO:.*FUNCIONARIOS/);
  assert.match(correr({ N8N_WEBHOOK_URL: 'no-es-una-url' }), /ABORTO:.*N8N_WEBHOOK_URL/);
  // Y la configuracion por defecto sí arranca: la validación no puede ser un muro.
  assert.match(correr({}), /NO_ABORTO/);
});

test('el techo de peticiones por minuto corta el exceso', () => {
  const ip = 'prueba-limite';
  const ahora = Date.now();
  for (let i = 0; i < CONFIG.limitePorMinuto; i += 1) {
    assert.equal(dentroDelLimite(ip, ahora), true, `la peticion ${i + 1} deberia pasar`);
  }
  assert.equal(dentroDelLimite(ip, ahora), false, 'la que supera el techo se rechaza');
  // La ventana siguiente vuelve a abrir.
  assert.equal(dentroDelLimite(ip, ahora + 61000), true);
});
