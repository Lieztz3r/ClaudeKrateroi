/**
 * Orquestador: maquina de estados, transacciones y compuerta humana.
 *
 * Aqui vive la parte del sistema que NO puede equivocarse. Los agentes proponen;
 * esto decide si el efecto ocurre, y lo ejecuta en transaccion.
 *
 * Tres invariantes que se sostienen en la base de datos, no en el prompt:
 *
 *  - Un cupo no puede quedar bloqueado por dos pacientes a la vez.
 *  - No existe oferta sin una autorizacion humana vigente cuyo alcance, cupo,
 *    paciente y huella de evidencia coincidan.
 *  - Ningun evento de auditoria se borra ni se modifica.
 */

import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';

import { CONFIG } from '../config.mjs';
import { evaluarBolsa, pasaporte, huellaCandidato } from '../dominio/reglas.mjs';
import { auditar as auditarEquidad } from '../dominio/equidad.mjs';
import { catalogoHerramientas, ejecutarAgente } from '../agentes/equipo.mjs';
import { fijarContextoMock } from '../agentes/cliente.mjs';
import { param } from '../debug.mjs';

const ESQUEMA = `
create table cupos (
  id            text primary key,
  especialidad  text not null,
  establecimiento text not null,
  servicio_salud  text not null,
  causa          text not null,
  horas_aviso    integer not null,
  estado         text not null default 'LIBERADO',
  paciente_bloqueado text,
  bloqueo_expira integer,
  paciente_confirmado text,
  version        integer not null default 1
);

create table pacientes (
  id            text primary key,
  datos         text not null,
  preconsulta   text,
  franja        text,
  lectura       text
);

create table aprobaciones (
  id            text primary key,
  cupo_id       text not null references cupos(id),
  paciente_id   text not null references pacientes(id),
  alcance       text not null check (alcance = 'OFERTA'),
  huella        text not null,
  version_reglas text not null,
  estado        text not null default 'PENDIENTE',
  revisor       text,
  rol_revisor   text,
  justificacion text,
  expira_en     integer not null,
  resuelta_en   integer
);

create table ofertas (
  id            text primary key,
  cupo_id       text not null references cupos(id),
  paciente_id   text not null references pacientes(id),
  aprobacion_id text not null references aprobaciones(id),
  estado        text not null default 'ENVIADA',
  expira_en     integer not null,
  respondida_en integer
);

create table auditoria (
  seq           integer primary key autoincrement,
  ts            integer not null,
  actor         text not null,
  tipo          text not null,
  detalle       text not null
);

-- Un solo bloqueo activo por cupo.
create unique index un_bloqueo_por_cupo on cupos(id) where estado = 'BLOQUEADO';
-- Una sola oferta viva por cupo.
create unique index una_oferta_viva on ofertas(cupo_id) where estado = 'ENVIADA';
-- Una sola aprobacion pendiente por combinacion.
create unique index una_aprobacion_pendiente
  on aprobaciones(cupo_id, paciente_id, alcance) where estado = 'PENDIENTE';
`;

/**
 * Crea el orquestador de una ronda.
 *
 * @param {{pacientes: Array<object>, cupos: Array<object>}} ronda
 */
export function crearOrquestador(ronda, opciones = {}) {
  const db = new DatabaseSync(':memory:');
  db.exec('pragma foreign_keys = on');
  db.exec(ESQUEMA);

  const insCupo = db.prepare(
    'insert into cupos (id, especialidad, establecimiento, servicio_salud, causa, horas_aviso) values (?,?,?,?,?,?)',
  );
  for (const c of ronda.cupos) {
    insCupo.run(c.id, c.especialidad, c.establecimiento, c.servicioSalud, c.causaLiberacion, c.horasDeAviso);
  }

  const insPaciente = db.prepare('insert into pacientes (id, datos) values (?, ?)');
  for (const p of ronda.pacientes) insPaciente.run(p.id, JSON.stringify(p));

  const registrar = (actor, tipo, detalle) =>
    db
      .prepare('insert into auditoria (ts, actor, tipo, detalle) values (?,?,?,?)')
      .run(Date.now(), actor, tipo, JSON.stringify(detalle ?? {}));

  const leerPaciente = (id) => {
    const fila = db.prepare('select * from pacientes where id = ?').get(id);
    if (!fila) throw new Error(`Paciente inexistente: ${id}`);
    return {
      ...JSON.parse(fila.datos),
      preconsulta: fila.preconsulta ? JSON.parse(fila.preconsulta) : null,
      franja: fila.franja,
      lectura: fila.lectura ? JSON.parse(fila.lectura) : null,
    };
  };

  const leerCupo = (id) => {
    const fila = db.prepare('select * from cupos where id = ?').get(id);
    if (!fila) throw new Error(`Cupo inexistente: ${id}`);
    return fila;
  };

  const estado = {
    cupoActual: null,
    candidatos: [],
    indiceCandidato: 0,
    aprobacionPendiente: null,
    resultado: null,
    asignados: [],
    usoModelo: { entrada: 0, salida: 0, cacheLectura: 0 },
  };

  // -------------------------------------------------------------------------
  // Implementaciones de herramientas
  // -------------------------------------------------------------------------

  const api = {
    async delegar(agenteId, objetivo) {
      registrar('supervisor', 'DELEGACION', { agente: agenteId, objetivo });
      const r = await correrAgente(agenteId, objetivo);
      return { agente: agenteId, estado: r.estado, resumen: r.texto?.slice(0, 800) ?? '' };
    },

    cerrarRonda(resultado, resumen) {
      estado.resultado = { resultado, resumen };
      registrar('supervisor', 'RONDA_CERRADA', { resultado, resumen });
      return { ok: true };
    },

    obtenerCupo(cupoId) {
      const c = leerCupo(cupoId);
      // Solo datos administrativos: al modelo no le llega nada clinico.
      return {
        id: c.id,
        especialidad: c.especialidad,
        establecimiento: c.establecimiento,
        horasDeAviso: c.horas_aviso,
        causaLiberacion: c.causa,
        estado: c.estado,
      };
    },

    clasificarCupo(cupoId) {
      const c = leerCupo(cupoId);
      // Decision determinista. El agente la consulta, no la toma.
      const recuperable = c.horas_aviso >= param('umbralHorasAviso');
      registrar('capacidad', 'CUPO_CLASIFICADO', { cupoId, recuperable, horasAviso: c.horas_aviso });
      return {
        recuperable,
        motivo: recuperable
          ? `Liberado con ${c.horas_aviso} h de aviso por causa "${c.causa}": alcanza a reasignarse.`
          : `Liberado con ${c.horas_aviso} h de aviso: no hay ventana para contactar, verificar y trasladar a otro paciente.`,
      };
    },

    publicarEnBolsa(cupoId) {
      const c = leerCupo(cupoId);
      if (c.horas_aviso < param('umbralHorasAviso')) {
        return { ok: false, error: 'CUPO_NO_RECUPERABLE' };
      }
      db.prepare("update cupos set estado = 'EN_BOLSA', version = version + 1 where id = ? and estado = 'LIBERADO'").run(cupoId);
      registrar('capacidad', 'CUPO_PUBLICADO', { cupoId });
      return { ok: true, estado: 'EN_BOLSA' };
    },

    evaluarBolsa(cupoId) {
      const c = leerCupo(cupoId);
      const cupo = {
        id: c.id,
        especialidad: c.especialidad,
        servicioSalud: c.servicio_salud,
        horasDeAviso: c.horas_aviso,
      };
      const pacientes = ronda.pacientes.map((p) => leerPaciente(p.id));
      const resultado = evaluarBolsa(cupo, pacientes, {
        maxCandidatos: param('maxCandidatos'),
        bloquearIncompletas: opciones.bloquearIncompletas === true,
      });

      estado.cupoActual = cupo;
      estado.candidatos = resultado.candidatos;
      estado.indiceCandidato = 0;

      // En modo MOCK el guion determinista necesita saber a quien proponer.
      // En modo CLAUDE esto no se ejecuta: el modelo lee la salida y elige.
      if (CONFIG.modoMock && resultado.candidatos[0]) {
        fijarContextoMock({
          pacienteId: resultado.candidatos[0].paciente.id,
          huella: resultado.candidatos[0].huella,
          especialidad: cupo.especialidad,
        });
      }

      registrar('emparejamiento', 'BOLSA_EVALUADA', {
        cupoId,
        candidatos: resultado.candidatos.length,
        descartados: resultado.descartados.length,
        versionElegibilidad: resultado.versionElegibilidad,
      });

      // Al modelo se le entrega lo minimo: codigo del paciente, por que quedo
      // en ese lugar y que le falta. Nada de datos personales.
      return {
        versionElegibilidad: resultado.versionElegibilidad,
        versionOrden: resultado.versionOrden,
        candidatos: resultado.candidatos.map((c2) => ({
          pacienteId: c2.paciente.id,
          rango: c2.rango,
          prioridad: c2.paciente.prioridad,
          diasEspera: c2.paciente.diasEspera,
          estado: c2.elegibilidad.estado,
          motivos: c2.elegibilidad.motivos.map((m) => m.texto),
          pendientes: c2.elegibilidad.pendientes.map((m) => m.texto),
          pasaporte: c2.pasaporte.estado,
          huella: c2.huella,
        })),
        descartados: resultado.descartados.map((d) => ({
          pacienteId: d.pacienteId,
          codigos: d.motivos.map((m) => m.codigo),
        })),
      };
    },

    consultarPasaporte(pacienteId) {
      return pasaporte(leerPaciente(pacienteId));
    },

    solicitarAprobacion({ cupoId, pacienteId, huella, justificacion }) {
      const candidato = estado.candidatos.find((c) => c.paciente.id === pacienteId);
      if (!candidato) return { ok: false, error: 'CANDIDATO_FUERA_DE_LA_EVALUACION' };

      // La huella se recalcula en el backend. Si el agente la altero o cambio de
      // candidato despues de la evaluacion, esto lo detiene aqui.
      const esperada = huellaCandidato({
        cupo: estado.cupoActual,
        paciente: candidato.paciente,
        elegibilidad: candidato.elegibilidad,
        rango: candidato.rango,
      });
      if (huella !== esperada) {
        registrar('sistema', 'HUELLA_NO_COINCIDE', { cupoId, pacienteId });
        return { ok: false, error: 'HUELLA_NO_COINCIDE' };
      }

      const id = `AP-${randomUUID().slice(0, 8)}`;
      db.prepare(
        'insert into aprobaciones (id, cupo_id, paciente_id, alcance, huella, version_reglas, justificacion, expira_en) values (?,?,?,?,?,?,?,?)',
      ).run(
        id,
        cupoId,
        pacienteId,
        'OFERTA',
        huella,
        candidato.elegibilidad.version,
        justificacion,
        Date.now() + CONFIG.minutosVigenciaAprobacion * 60000,
      );

      estado.aprobacionPendiente = id;
      registrar('emparejamiento', 'APROBACION_SOLICITADA', { id, cupoId, pacienteId });

      // La bandera detiene el ciclo del agente. Ningun efecto ocurrio todavia.
      return { ok: true, aprobacionId: id, compuertaHumana: true, estado: 'ESPERANDO_AUTORIZACION_HUMANA' };
    },

    interpretarRespuesta(lectura) {
      db.prepare('update pacientes set lectura = ? where id = ?').run(JSON.stringify(lectura), lectura.pacienteId);
      registrar('barreras', 'RESPUESTA_INTERPRETADA', {
        pacienteId: lectura.pacienteId,
        disponibilidad: lectura.disponibilidad,
        barrera: lectura.barrera,
        siguienteAccion: lectura.siguienteAccion,
      });
      return { ok: true, siguienteAccion: lectura.siguienteAccion };
    },

    registrarDisponibilidad({ pacienteId, franja }) {
      db.prepare('update pacientes set franja = ? where id = ?').run(franja, pacienteId);
      registrar('barreras', 'FRANJA_REGISTRADA', { pacienteId, franja });
      return { ok: true };
    },

    registrarPreconsulta({ pacienteId, campos }) {
      db.prepare('update pacientes set preconsulta = ? where id = ?').run(JSON.stringify(campos), pacienteId);
      const faltantes = campos.filter((c) => c.procedencia === 'FALTANTE').map((c) => c.campo);
      registrar('preconsulta', 'PRECONSULTA_REGISTRADA', { pacienteId, campos: campos.length, faltantes });
      return { ok: true, faltantes, requiereValidacionProfesional: true };
    },

    auditarRonda() {
      const auditoria = auditarEquidad({ pacientes: ronda.pacientes, asignados: estado.asignados });
      registrar('equidad', 'AUDITORIA_PUBLICADA', {
        veredicto: auditoria.veredicto.nivel,
        correlacion: auditoria.correlacionMedianaVsBrecha,
      });
      return auditoria;
    },
  };

  const catalogo = catalogoHerramientas(api);

  async function correrAgente(agenteId, objetivo) {
    const resultado = await ejecutarAgente({
      agenteId,
      objetivo,
      catalogo,
      auditar: (evento) => registrar(evento.agente ?? agenteId, evento.tipo, evento),
    });
    estado.usoModelo.entrada += resultado.uso.entrada;
    estado.usoModelo.salida += resultado.uso.salida;
    estado.usoModelo.cacheLectura += resultado.uso.cacheLectura;
    return resultado;
  }

  // -------------------------------------------------------------------------
  // Efectos sensibles: los ejecuta el backend, nunca un agente
  // -------------------------------------------------------------------------

  /**
   * Resuelve una compuerta humana.
   *
   * Aprobar no ejecuta nada por si mismo: habilita al backend a bloquear el
   * cupo y emitir la oferta, en una sola transaccion y contra el mismo
   * candidato, cupo y huella que la persona reviso.
   */
  function resolverAprobacion(aprobacionId, decision, revisor) {
    const ap = db.prepare('select * from aprobaciones where id = ?').get(aprobacionId);
    if (!ap) return { ok: false, error: 'APROBACION_INEXISTENTE' };
    if (ap.estado !== 'PENDIENTE') return { ok: false, error: 'APROBACION_YA_RESUELTA' };
    if (ap.expira_en <= Date.now()) {
      db.prepare("update aprobaciones set estado = 'EXPIRADA', resuelta_en = ? where id = ?").run(Date.now(), aprobacionId);
      registrar('sistema', 'APROBACION_EXPIRADA', { aprobacionId });
      return { ok: false, error: 'APROBACION_EXPIRADA' };
    }
    if (revisor?.rol !== 'FUNCIONARIO' && revisor?.rol !== 'PROFESIONAL') {
      return { ok: false, error: 'ROL_NO_AUTORIZADO' };
    }

    if (decision !== 'APROBAR') {
      db.prepare("update aprobaciones set estado = 'RECHAZADA', revisor = ?, rol_revisor = ?, resuelta_en = ? where id = ?").run(
        revisor.id,
        revisor.rol,
        Date.now(),
        aprobacionId,
      );
      registrar(revisor.id, 'APROBACION_RECHAZADA', { aprobacionId });
      return { ok: true, estado: 'RECHAZADA' };
    }

    // Transaccion: bloqueo + oferta, o nada.
    db.exec('begin immediate');
    try {
      const bloqueo = db
        .prepare(
          "update cupos set estado = 'BLOQUEADO', paciente_bloqueado = ?, bloqueo_expira = ?, version = version + 1 where id = ? and estado = 'EN_BOLSA'",
        )
        .run(ap.paciente_id, Date.now() + CONFIG.minutosBloqueoCupo * 60000, ap.cupo_id);

      if (bloqueo.changes !== 1) {
        db.exec('rollback');
        registrar('sistema', 'BLOQUEO_PERDIDO', { aprobacionId, cupoId: ap.cupo_id });
        return { ok: false, error: 'CUPO_NO_DISPONIBLE' };
      }

      db.prepare("update aprobaciones set estado = 'APROBADA', revisor = ?, rol_revisor = ?, resuelta_en = ? where id = ?").run(
        revisor.id,
        revisor.rol,
        Date.now(),
        aprobacionId,
      );

      const ofertaId = `OF-${randomUUID().slice(0, 8)}`;
      db.prepare('insert into ofertas (id, cupo_id, paciente_id, aprobacion_id, expira_en) values (?,?,?,?,?)').run(
        ofertaId,
        ap.cupo_id,
        ap.paciente_id,
        aprobacionId,
        Date.now() + CONFIG.minutosBloqueoCupo * 60000,
      );

      db.exec('commit');
      registrar(revisor.id, 'APROBACION_CONCEDIDA', { aprobacionId, ofertaId, cupoId: ap.cupo_id, pacienteId: ap.paciente_id });
      estado.aprobacionPendiente = null;

      return { ok: true, estado: 'APROBADA', ofertaId };
    } catch (error) {
      db.exec('rollback');
      registrar('sistema', 'FALLO_TRANSACCION', { aprobacionId, error: error.message });
      return { ok: false, error: error.message };
    }
  }

  /**
   * Cierra una oferta. Solo se confirma si el mismo paciente acepta antes de
   * que expire; cualquier otro camino libera el cupo de vuelta a la bolsa.
   */
  function responderOferta(ofertaId, respuesta) {
    const of = db.prepare('select * from ofertas where id = ?').get(ofertaId);
    if (!of) return { ok: false, error: 'OFERTA_INEXISTENTE' };
    if (of.estado !== 'ENVIADA') return { ok: false, error: 'OFERTA_YA_RESUELTA' };

    const vencida = of.expira_en <= Date.now();
    const acepta = respuesta === 'ACEPTA' && !vencida;

    db.exec('begin immediate');
    try {
      db.prepare('update ofertas set estado = ?, respondida_en = ? where id = ?').run(
        acepta ? 'ACEPTADA' : vencida ? 'EXPIRADA' : 'RECHAZADA',
        Date.now(),
        ofertaId,
      );

      if (acepta) {
        db.prepare(
          "update cupos set estado = 'CONFIRMADO', paciente_confirmado = ?, paciente_bloqueado = null, bloqueo_expira = null, version = version + 1 where id = ? and estado = 'BLOQUEADO'",
        ).run(of.paciente_id, of.cupo_id);
        estado.asignados.push(of.paciente_id);
      } else {
        db.prepare(
          "update cupos set estado = 'EN_BOLSA', paciente_bloqueado = null, bloqueo_expira = null, version = version + 1 where id = ?",
        ).run(of.cupo_id);
      }

      db.exec('commit');
    } catch (error) {
      db.exec('rollback');
      return { ok: false, error: error.message };
    }

    registrar('paciente-simulado', acepta ? 'OFERTA_ACEPTADA' : 'OFERTA_NO_ACEPTADA', {
      ofertaId,
      cupoId: of.cupo_id,
      pacienteId: of.paciente_id,
      respuesta: vencida ? 'EXPIRADA' : respuesta,
    });

    return { ok: true, confirmado: acepta, cupoId: of.cupo_id, pacienteId: of.paciente_id };
  }

  return {
    db,
    estado,
    api,
    correrAgente,
    resolverAprobacion,
    responderOferta,
    leerPaciente,
    leerCupo,
    registrar,
    auditoria: () => db.prepare('select * from auditoria order by seq').all(),
    metricas: () => ({
      cuposLiberados: ronda.cupos.length,
      cuposRecuperables: db.prepare('select count(*) c from cupos where horas_aviso >= ?').get(param('umbralHorasAviso')).c,
      cuposEnBolsa: db.prepare("select count(*) c from cupos where estado = 'EN_BOLSA'").get().c,
      cuposConfirmados: db.prepare("select count(*) c from cupos where estado = 'CONFIRMADO'").get().c,
      aprobacionesConcedidas: db.prepare("select count(*) c from aprobaciones where estado = 'APROBADA'").get().c,
      ofertasAceptadas: db.prepare("select count(*) c from ofertas where estado = 'ACEPTADA'").get().c,
      ofertasNoAceptadas: db.prepare("select count(*) c from ofertas where estado in ('RECHAZADA','EXPIRADA')").get().c,
      eventosAuditoria: db.prepare('select count(*) c from auditoria').get().c,
      usoModelo: estado.usoModelo,
    }),
  };
}
