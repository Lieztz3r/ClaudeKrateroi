/**
 * Sesion interactiva del panel.
 *
 * La ronda por lotes (`src/motor/ronda.mjs`) aprueba con una politica
 * automatica porque su objetivo es medir. El panel hace lo contrario: se
 * detiene en la compuerta humana y no avanza hasta que una persona decide.
 *
 * Esa es la diferencia que el panel tiene que hacer visible. Todo lo que ocurre
 * antes de la autorizacion es propuesta; todo lo que ocurre despues lo ejecuta
 * el backend en transaccion.
 */

import { generarRonda } from '../datos/cohorte.mjs';
import { crearOrquestador } from '../motor/orquestador.mjs';
import { fijarContextoMock, reiniciarMock } from '../agentes/cliente.mjs';
import { indicadores, citaFuente } from '../datos/fuentes.mjs';
import { CONFIG } from '../config.mjs';
import { param, parametros, cuposRescatadosPorConfirmacion } from '../debug.mjs';
import { impactoDeRonda, escenariosNacionales, ANCLAJES } from '../datos/valorizacion.mjs';
import { clientesConectados, publicar } from './eventos.mjs';
import { funcionarios, reiniciarReparto } from './bandejas.mjs';

let sesion = null;

/** Crea o reinicia la sesion del panel. */
export function reiniciar({ pacientes } = {}) {
  reiniciarMock();
  reiniciarReparto();
  const ronda = generarRonda({ pacientes: pacientes ?? param('pacientes') });
  sesion = {
    ronda,
    orq: crearOrquestador(ronda),
    pendiente: null,
    ofertaAbierta: null,
    ultimaLectura: null,
    bitacora: [],
  };
  publicar('RONDA_REINICIADA', { pacientes: ronda.pacientes.length, cupos: ronda.cupos.length });
  return estado();
}

const activa = () => sesion ?? reiniciar() ?? sesion;

/** Fotografia completa que consume el panel. */
export function estado() {
  const s = activa();
  const cupos = s.orq.db
    .prepare('select id, especialidad, servicio_salud, causa, horas_aviso, estado, paciente_confirmado from cupos order by id')
    .all();

  return {
    modo: CONFIG.modoMock ? 'MOCK' : 'CLAUDE',
    modelo: CONFIG.modoMock ? 'guion determinista' : CONFIG.modelo,
    region: CONFIG.region,
    fuente: citaFuente(),
    indicadores: indicadores(),
    calibracion: s.ronda.calibracion,
    metricas: s.orq.metricas(),

    // Modo debug y caso economico. Se sirven juntos porque una metrica
    // ajustable sin su parametro a la vista es una metrica que engaña.
    parametros: parametros(),
    impacto: impactoDeRonda(s.orq.metricas(), { diasAdelantados: param('diasAdelantados') }),
    escenarios: escenariosNacionales(),
    confirmacionAnticipada: cuposRescatadosPorConfirmacion(s.ronda.cupos, ANCLAJES.inasistencia.tasa),
    anclajes: {
      inasistencia: {
        fuente: ANCLAJES.inasistencia.fuente,
        tasa: Number(ANCLAJES.inasistencia.tasa.toFixed(4)),
        inasistencias: ANCLAJES.inasistencia.inasistencias,
      },
      colaAutomatica: {
        fuente: ANCLAJES.colaAutomatica.fuente,
        tasaAceptacion: Number(ANCLAJES.colaAutomatica.tasaAceptacion.toFixed(4)),
        diasAdelantadosPromedio: ANCLAJES.colaAutomatica.diasAdelantadosPromedio,
      },
    },
    cupos,
    pendiente: s.pendiente,
    ofertaAbierta: s.ofertaAbierta,
    ultimaLectura: s.ultimaLectura,

    // Quienes pueden operar la bandeja. Cuentas sinteticas, sin ningun dato
    // personal real: el panel las usa para saber a nombre de quien autoriza.
    // La API key jamas viaja aqui; hay una prueba que lo verifica.
    funcionarios: funcionarios().map((f) => ({
      id: f.id,
      nombre: f.nombre,
      rol: f.rol,
      serviciosSalud: f.serviciosSalud,
    })),
    panelesConectados: clientesConectados(),
    bitacora: s.bitacora.slice(-40).reverse(),
    auditoria: s.orq
      .auditoria()
      .slice(-60)
      .reverse()
      .map((e) => ({ seq: e.seq, ts: e.ts, actor: e.actor, tipo: e.tipo, detalle: JSON.parse(e.detalle) })),
  };
}

const anotar = (texto, tono = 'info') => activa().bitacora.push({ ts: Date.now(), texto, tono });

/**
 * Paso 1 y 2: clasifica el cupo y, si es recuperable, arma la propuesta.
 * Termina SIEMPRE en la compuerta humana. No produce ningun efecto externo.
 */
export async function procesarCupo(cupoId) {
  const s = activa();
  if (s.pendiente) return { ok: false, error: 'HAY_UNA_AUTORIZACION_PENDIENTE' };

  fijarContextoMock({ cupoId });
  const cupo = s.orq.leerCupo(cupoId);

  await s.orq.correrAgente(
    'capacidad',
    `Se libero el cupo ${cupoId} de ${cupo.especialidad} en ${cupo.servicio_salud}, con ` +
      `${cupo.horas_aviso} horas de aviso, por causa "${cupo.causa}". Clasificalo y publicalo si corresponde.`,
  );

  if (s.orq.leerCupo(cupoId).estado !== 'EN_BOLSA') {
    anotar(`Cupo ${cupoId} descartado: ${cupo.horas_aviso} h de aviso, sin ventana para reasignar.`, 'aviso');
    return { ok: true, resultado: 'NO_RECUPERABLE' };
  }
  anotar(`Cupo ${cupoId} publicado en la bolsa (${cupo.horas_aviso} h de aviso).`, 'ok');
  publicar('CUPO_EN_BOLSA', {
    cupoId,
    especialidad: cupo.especialidad,
    servicioSalud: cupo.servicio_salud,
    horasDeAviso: cupo.horas_aviso,
  });

  const r = await s.orq.correrAgente(
    'emparejamiento',
    `Evalua la bolsa para el cupo ${cupoId} y propone al primer candidato del orden determinista. ` +
      'Solicita autorizacion humana con su huella de evidencia.',
  );

  if (r.estado !== 'ESPERANDO_AUTORIZACION_HUMANA' || !s.orq.estado.aprobacionPendiente) {
    anotar(`Cupo ${cupoId}: sin candidatos elegibles.`, 'aviso');
    return { ok: true, resultado: 'SIN_CANDIDATOS' };
  }

  const ap = s.orq.db.prepare('select * from aprobaciones where id = ?').get(s.orq.estado.aprobacionPendiente);
  const cand = s.orq.estado.candidatos.find((c) => c.paciente.id === ap.paciente_id);

  s.pendiente = {
    aprobacionId: ap.id,
    cupoId,
    especialidad: cupo.especialidad,
    servicioCupo: cupo.servicio_salud,
    pacienteId: cand.paciente.id,
    rango: cand.rango,
    prioridad: cand.paciente.prioridad,
    diasEspera: cand.paciente.diasEspera,
    servicioOrigen: cand.paciente.servicioSalud,
    pasaporte: cand.pasaporte,
    motivos: cand.elegibilidad.motivos.map((m) => m.texto),
    pendientes: cand.elegibilidad.pendientes.map((m) => m.texto),
    huella: cand.huella,
    versionReglas: cand.elegibilidad.version,
    descartados: s.orq.estado.candidatos.length,
    explicacionAgente: r.texto,
  };

  anotar(`Propuesta lista para el cupo ${cupoId}: ${cand.paciente.id}, lugar ${cand.rango}. Requiere autorizacion.`, 'gate');

  // Este es el unico evento que se EMPUJA al agente de vigilancia. Es tambien
  // el unico que ningun proceso automatico puede resolver: la compuerta esta
  // abierta y solo una persona la cruza. Avisar rapido es justamente lo que
  // evita que el cupo se pierda esperando el sondeo siguiente.
  publicar(
    'COMPUERTA_ABIERTA',
    {
      cupoId,
      especialidad: cupo.especialidad,
      servicioSalud: cupo.servicio_salud,
      horasDeAviso: cupo.horas_aviso,
      requierePersona: true,
    },
    { empujar: true },
  );

  return { ok: true, resultado: 'ESPERANDO_AUTORIZACION_HUMANA' };
}

/**
 * Paso 3: la persona decide. Aprobar bloquea y oferta, en una transaccion.
 *
 * El motivo del rechazo no es decorativo: es lo que convierte un "no" en
 * informacion auditable sobre por que el motor propuso mal. Queda en la
 * auditoria append-only junto al revisor que lo declaro.
 *
 * @param {'APROBAR'|'RECHAZAR'} decision
 * @param {{id: string, rol: string}} revisor
 * @param {string} [motivo]  Obligatorio en la practica al rechazar
 */
export function resolverAprobacion(decision, revisor, motivo) {
  const s = activa();
  if (!s.pendiente) return { ok: false, error: 'SIN_APROBACION_PENDIENTE' };

  const cupoId = s.pendiente.cupoId;
  const r = s.orq.resolverAprobacion(s.pendiente.aprobacionId, decision, revisor);
  if (!r.ok) {
    anotar(`Autorizacion rechazada por el backend: ${r.error}`, 'error');
    return r;
  }

  if (decision !== 'APROBAR') {
    const razon = String(motivo ?? '').slice(0, 200);
    s.orq.registrar(revisor.id, 'PROPUESTA_RECHAZADA_POR_PERSONA', {
      cupoId,
      aprobacionId: s.pendiente.aprobacionId,
      motivo: razon || 'sin motivo declarado',
    });
    anotar(
      `${revisor.id} rechazo la propuesta del cupo ${cupoId}${razon ? `: ${razon}` : ''}. El cupo vuelve a la bolsa.`,
      'aviso',
    );
    s.pendiente = null;
    publicar('PROPUESTA_RECHAZADA', { cupoId, revisor: revisor.id, motivo: razon });
    return { ok: true, estado: 'RECHAZADA', motivo: razon };
  }

  s.ofertaAbierta = {
    ofertaId: r.ofertaId,
    cupoId,
    pacienteId: s.pendiente.pacienteId,
    especialidad: s.pendiente.especialidad,
  };
  anotar(`${revisor.id} autorizo. Cupo ${cupoId} bloqueado y oferta ${r.ofertaId} emitida.`, 'ok');
  s.pendiente = null;
  publicar('OFERTA_EMITIDA', { cupoId, ofertaId: r.ofertaId, revisor: revisor.id });
  return { ok: true, estado: 'APROBADA', ofertaId: r.ofertaId };
}

/**
 * Paso 4 y 5: el paciente contesta con sus palabras. El agente de barreras la
 * estructura y el backend decide segun esa estructura, no segun el texto.
 */
export async function responderOferta(texto) {
  const s = activa();
  if (!s.ofertaAbierta) return { ok: false, error: 'SIN_OFERTA_ABIERTA' };

  const { ofertaId, pacienteId, cupoId, especialidad } = s.ofertaAbierta;
  fijarContextoMock({ pacienteId, textoPaciente: texto, especialidad });

  await s.orq.correrAgente(
    'barreras',
    `El paciente ${pacienteId} respondio a la oferta del cupo ${cupoId}: "${texto}". ` +
      'Interpreta la respuesta y registra la lectura estructurada.',
  );

  const paciente = s.orq.leerPaciente(pacienteId);
  const lectura = paciente.lectura;
  s.ultimaLectura = lectura;

  const gestionable = Boolean(lectura) && ['PLENA', 'CONDICIONADA'].includes(lectura.disponibilidad);
  const cierre = s.orq.responderOferta(ofertaId, gestionable ? 'ACEPTA' : 'RECHAZA');
  s.ofertaAbierta = null;

  if (cierre.confirmado) {
    await s.orq.correrAgente(
      'preconsulta',
      `El paciente ${pacienteId} confirmo el cupo ${cupoId} de ${especialidad}. ` +
        'Arma la ficha de preconsulta declarando la procedencia de cada campo.',
    );
    anotar(`Cupo ${cupoId} recuperado y confirmado para ${pacienteId}. Preconsulta generada.`, 'ok');
    publicar('CUPO_CONFIRMADO', { cupoId, especialidad });
  } else {
    anotar(`${pacienteId} no puede tomar el cupo ${cupoId} (${lectura?.disponibilidad}). Vuelve a la bolsa; conserva su lugar.`, 'aviso');
    publicar('OFERTA_NO_PROSPERA', { cupoId, disponibilidad: lectura?.disponibilidad ?? null, barrera: lectura?.barrera ?? null });
  }

  return {
    ok: true,
    confirmado: cierre.confirmado,
    lectura,
    preconsulta: s.orq.leerPaciente(pacienteId).preconsulta,
  };
}

/**
 * Agrega pacientes a la sesion en curso, sin reiniciarla.
 *
 * Se generan con la misma calibracion oficial y con una semilla distinta, y se
 * insertan tanto en el arreglo de la ronda como en la base. Todo lo ya ocurrido
 * -cupos confirmados, aprobaciones, auditoria- se conserva intacto: esto amplia
 * la bolsa de demanda, no rehace el escenario.
 *
 * @param {number} cuantos
 */
export function agregarPacientes(cuantos) {
  const s = activa();
  const n = Math.min(2000, Math.max(1, Math.round(Number(cuantos) || 0)));

  const extra = generarRonda({ pacientes: n, semilla: Date.now() % 2 ** 31 });
  const existentes = new Set(s.ronda.pacientes.map((p) => p.id));
  const sufijo = `X${s.ronda.pacientes.length}`;

  const ins = s.orq.db.prepare('insert into pacientes (id, datos) values (?, ?)');
  let agregados = 0;

  for (const p of extra.pacientes) {
    // Los ids se reindexan para no colisionar con la cohorte original.
    const nuevo = Object.freeze({ ...p, id: existentes.has(p.id) ? `${p.id}-${sufijo}` : p.id });
    if (existentes.has(nuevo.id)) continue;
    existentes.add(nuevo.id);
    ins.run(nuevo.id, JSON.stringify(nuevo));
    s.ronda.pacientes.push(nuevo);
    agregados += 1;
  }

  s.orq.registrar('debug', 'PACIENTES_AGREGADOS', { agregados, total: s.ronda.pacientes.length });
  anotar(`Modo debug: ${agregados} pacientes agregados. Cohorte ahora en ${s.ronda.pacientes.length}.`, 'info');
  return { ok: true, agregados, total: s.ronda.pacientes.length };
}

/** Ultima auditoria de equidad calculada, para la vigilancia. */
export function ultimaEquidad() {
  return activa().equidad ?? null;
}

/**
 * Procesa cupos liberados hasta la compuerta humana y se detiene ahi.
 *
 * Es lo que el agente de n8n invoca en cada barrido. Nunca aprueba: en cuanto
 * un cupo abre una autorizacion pendiente, el barrido termina y queda esperando
 * a una persona. Ese corte es el que hace que automatizar esto sea legitimo.
 *
 * @param {number} limite
 */
export async function barrerCuposPendientes(limite = 5) {
  const s = activa();
  if (s.pendiente || s.ofertaAbierta) {
    return { ok: true, procesados: 0, detenidoPor: s.pendiente ? 'AUTORIZACION_PENDIENTE' : 'OFERTA_ABIERTA' };
  }

  const umbral = param('umbralHorasAviso');
  const candidatos = s.orq.db
    .prepare("select id from cupos where estado = 'LIBERADO' and horas_aviso >= ? order by horas_aviso asc limit ?")
    .all(umbral, Math.min(20, Math.max(1, limite)));

  const hechos = [];
  for (const { id } of candidatos) {
    const r = await procesarCupo(id);
    hechos.push({ cupoId: id, resultado: r.resultado ?? 'ERROR' });
    if (r.resultado === 'ESPERANDO_AUTORIZACION_HUMANA') {
      return { ok: true, procesados: hechos.length, detenidoPor: 'AUTORIZACION_PENDIENTE', hechos };
    }
  }
  return { ok: true, procesados: hechos.length, detenidoPor: null, hechos };
}

/** Corre la auditoria de equidad sobre lo asignado hasta ahora. */
export async function auditarEquidad() {
  const s = activa();
  await s.orq.correrAgente(
    'equidad',
    'Audita el reparto de esta ronda contra la mediana oficial por Servicio de Salud y publica el veredicto.',
  );
  const auditoria = s.orq.api.auditarRonda();
  s.equidad = auditoria;
  anotar(`Auditoria de equidad publicada: ${auditoria.veredicto.nivel}.`, auditoria.veredicto.nivel === 'REGRESIVO' ? 'error' : 'ok');

  // Un veredicto regresivo escala solo: se empuja al agente para que abra el
  // aviso al comite sin esperar a que alguien entre al panel a mirarlo.
  publicar(
    'EQUIDAD_AUDITADA',
    { veredicto: auditoria.veredicto.nivel, correlacion: auditoria.correlacionMedianaVsBrecha },
    { empujar: auditoria.veredicto.nivel === 'REGRESIVO' },
  );
  return auditoria;
}

/** Procesa en lote todos los cupos pendientes, aprobando con una politica fija. */
export async function procesarTodo() {
  const s = activa();
  let procesados = 0;
  for (const cupo of s.ronda.cupos) {
    if (s.orq.leerCupo(cupo.id).estado !== 'LIBERADO') continue;
    const r = await procesarCupo(cupo.id);
    if (r.resultado === 'ESPERANDO_AUTORIZACION_HUMANA') {
      // Politica explicita, registrada como tal: se autoriza salvo pasaporte
      // bloqueado. No es "la IA decidiendo": es una regla del prestador.
      const autoriza = s.pendiente.pasaporte.estado !== 'NO_PREPARADO';
      resolverAprobacion(autoriza ? 'APROBAR' : 'RECHAZAR', { id: 'politica-lote', rol: 'FUNCIONARIO' });
      if (s.ofertaAbierta) await responderOferta('Si, puedo ir sin problema.');
    }
    procesados += 1;
    if (procesados >= 40) break;
  }
  return estado();
}
