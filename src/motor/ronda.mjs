/**
 * Recorrido completo de una ronda de recuperacion de cupos.
 *
 * Es la traduccion chilena, paso por paso, del mecanismo de suplencia
 * hospitalaria chino: se cae una hora, entra a una cola, el sistema bloquea,
 * ofrece con plazo, y si nadie acepta pasa al siguiente. Lo unico que se agrega
 * es lo que ese mecanismo no resuelve y aqui si importa: que la persona pueda
 * contestar como habla, y que la hora recuperada llegue preparada.
 *
 *   cupo liberado
 *     -> agente capacidad     decide si alcanza a reasignarse
 *     -> motor determinista   elegibilidad y orden
 *     -> agente emparejamiento propone y pide autorizacion
 *     -> PERSONA FUNCIONARIA  autoriza (aqui se detiene todo)
 *     -> backend              bloquea y oferta, en transaccion
 *     -> agente barreras      interpreta la respuesta en lenguaje natural
 *     -> backend              confirma o libera y sigue con el siguiente
 *     -> agente preconsulta   arma la ficha previa a la atencion
 *   fin de ronda
 *     -> agente equidad       audita el reparto y lo publica
 */

import { crearOrquestador } from './orquestador.mjs';
import { fijarContextoMock, reiniciarMock } from '../agentes/cliente.mjs';
import { CONFIG } from '../config.mjs';

/**
 * Respuestas en lenguaje natural que se usan para simular al paciente.
 *
 * Ninguna es un "acepto" o un "rechazo" limpio, a proposito: si el sistema solo
 * sabe leer botones, el 100% de estas se pierde. Son la razon de existir del
 * agente de barreras.
 */
const RESPUESTAS_SIMULADAS = [
  'Si podria ir, pero mi hija es la que me lleva y no se si manana trabaja.',
  'Puedo despues de las once, porque antes tengo dialisis.',
  'No tengo como llegar tan temprano, vivo en Calama.',
  'Ya me operaron en otro lado el mes pasado.',
  'Si, puedo ir sin problema.',
  'Estoy en cama, no puedo salir todavia.',
];

/**
 * Corre una ronda completa.
 *
 * @param {object} ronda   Salida de generarRonda()
 * @param {object} [opciones]
 * @param {(propuesta: object) => Promise<boolean>|boolean} [opciones.aprobador]
 *   Politica de la persona que autoriza. Por defecto aprueba todo candidato
 *   cuyo pasaporte no este bloqueado. NUNCA se aprueba solo por venir de la IA.
 * @param {(evento: object) => void} [opciones.alAvanzar]
 */
export async function correrRonda(ronda, opciones = {}) {
  reiniciarMock();
  const orq = crearOrquestador(ronda, { bloquearIncompletas: opciones.bloquearIncompletas === true });
  const avisar = opciones.alAvanzar ?? (() => {});

  const aprobador =
    opciones.aprobador ??
    ((propuesta) => propuesta.pasaporte.estado !== 'NO_PREPARADO');

  const revisor = opciones.revisor ?? { id: 'funcionario-01', rol: 'FUNCIONARIO' };
  const bitacora = [];
  let simulacion = 0;

  for (const cupo of ronda.cupos) {
    fijarContextoMock({ cupoId: cupo.id, especialidad: cupo.especialidad });

    // 1. Capacidad -----------------------------------------------------------
    const capacidad = await orq.correrAgente(
      'capacidad',
      `Se libero el cupo ${cupo.id} de ${cupo.especialidad} en ${cupo.establecimiento}, ` +
        `con ${cupo.horasDeAviso} horas de aviso, por causa "${cupo.causaLiberacion}". ` +
        'Clasificalo y, si alcanza a reasignarse, publicalo en la bolsa.',
    );

    if (orq.leerCupo(cupo.id).estado !== 'EN_BOLSA') {
      bitacora.push({ cupo: cupo.id, resultado: 'NO_RECUPERABLE', horasDeAviso: cupo.horasDeAviso });
      avisar({ cupo: cupo.id, etapa: 'DESCARTADO', motivo: 'aviso insuficiente' });
      continue;
    }
    void capacidad;

    // 2 a 6. Se intenta con candidatos sucesivos hasta confirmar o agotar -----
    let confirmado = false;

    for (let intento = 0; intento < 3 && !confirmado; intento += 1) {
      const emparejamiento = await orq.correrAgente(
        'emparejamiento',
        `Evalua la bolsa para el cupo ${cupo.id} y propone al primer candidato del orden ` +
          'determinista. Solicita autorizacion humana con su huella de evidencia.',
      );

      if (emparejamiento.estado !== 'ESPERANDO_AUTORIZACION_HUMANA' || !orq.estado.aprobacionPendiente) {
        bitacora.push({ cupo: cupo.id, resultado: 'SIN_CANDIDATOS' });
        break;
      }

      const aprobacionId = orq.estado.aprobacionPendiente;
      const ap = orq.db.prepare('select * from aprobaciones where id = ?').get(aprobacionId);
      const candidato = orq.estado.candidatos.find((c) => c.paciente.id === ap.paciente_id);

      // 3. Compuerta humana. Nada ocurrio todavia.
      const propuesta = {
        cupoId: cupo.id,
        pacienteId: ap.paciente_id,
        rango: candidato.rango,
        prioridad: candidato.paciente.prioridad,
        diasEspera: candidato.paciente.diasEspera,
        pasaporte: candidato.pasaporte,
        pendientes: candidato.elegibilidad.pendientes.map((p) => p.texto),
      };

      const autoriza = await aprobador(propuesta);
      avisar({ cupo: cupo.id, etapa: 'AUTORIZACION', propuesta, autoriza });

      const resolucion = orq.resolverAprobacion(aprobacionId, autoriza ? 'APROBAR' : 'RECHAZAR', revisor);
      if (!resolucion.ok || !resolucion.ofertaId) {
        bitacora.push({ cupo: cupo.id, resultado: 'NO_AUTORIZADO', detalle: resolucion.error ?? 'rechazo humano' });
        break;
      }

      // 4. El paciente responde como habla, no con botones.
      const paciente = orq.leerPaciente(ap.paciente_id);
      const texto = RESPUESTAS_SIMULADAS[simulacion++ % RESPUESTAS_SIMULADAS.length];
      fijarContextoMock({ pacienteId: ap.paciente_id, textoPaciente: texto });

      await orq.correrAgente(
        'barreras',
        `El paciente ${ap.paciente_id} respondio a la oferta del cupo ${cupo.id}: "${texto}". ` +
          'Interpreta la respuesta y registra la lectura estructurada.',
      );

      // 5. Decision de la oferta. La toma el backend leyendo la estructura que
      //    dejo el agente: una disponibilidad CONDICIONADA es gestionable y por
      //    eso puede terminar en atencion; una INCOMPATIBLE o un RECHAZA no.
      //    Tratar la condicionada como rechazo es exactamente el error que hace
      //    perder cupos, y es lo que hace un sistema que solo entiende botones.
      const lectura = orq.leerPaciente(ap.paciente_id).lectura;
      const gestionable = Boolean(lectura) && ['PLENA', 'CONDICIONADA'].includes(lectura.disponibilidad);
      const acepta = gestionable && paciente.contactoVerificado && paciente.aceptaOfertaSiContactado;
      const cierre = orq.responderOferta(resolucion.ofertaId, acepta ? 'ACEPTA' : 'RECHAZA');
      confirmado = Boolean(cierre.confirmado);

      avisar({ cupo: cupo.id, etapa: 'RESPUESTA', pacienteId: ap.paciente_id, texto, confirmado });

      if (confirmado) {
        // 6. Preconsulta: que la hora recuperada no se pierda por venir vacia.
        await orq.correrAgente(
          'preconsulta',
          `El paciente ${ap.paciente_id} confirmo el cupo ${cupo.id} de ${cupo.especialidad}. ` +
            'Arma la ficha de preconsulta declarando la procedencia de cada campo.',
        );
        bitacora.push({ cupo: cupo.id, resultado: 'RECUPERADO', pacienteId: ap.paciente_id, intentos: intento + 1 });
      }
    }

    if (!confirmado && !bitacora.some((b) => b.cupo === cupo.id)) {
      bitacora.push({ cupo: cupo.id, resultado: 'NO_RECUPERADO' });
    }
  }

  // 7. Auditoria de equidad. No bloquea; publica.
  await orq.correrAgente(
    'equidad',
    'Audita el reparto de esta ronda contra la mediana oficial de espera por establecimiento y publica el veredicto.',
  );
  const auditoriaEquidad = orq.api.auditarRonda();

  return {
    modo: CONFIG.modoMock ? 'MOCK' : 'CLAUDE',
    bitacora,
    metricas: orq.metricas(),
    equidad: auditoriaEquidad,
    auditoria: orq.auditoria(),
    orquestador: orq,
  };
}
