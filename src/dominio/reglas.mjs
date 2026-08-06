/**
 * Motor determinista. Funciones puras, versionadas y probadas.
 *
 * Reparto de poder del sistema, y es deliberado:
 *
 *   El motor de reglas decide QUIEN es elegible y en QUE ORDEN.
 *   Claude conversa, interpreta y explica.
 *   La persona funcionaria autoriza los efectos.
 *
 * Ninguna de esas tres capas puede hacer el trabajo de otra. En particular el
 * modelo no puede alterar el orden: si pudiera, la prioridad clinica pasaria a
 * depender de una salida no reproducible, y eso ademas de ser mala ingenieria
 * chocaria con el derecho a no ser objeto de decisiones automatizadas que la
 * Ley 21.719 reconoce desde el 01-12-2026.
 */

import { createHash } from 'node:crypto';

import { franjaCompatible, FRANJAS } from './agenda.mjs';

/**
 * Version de cada regla. No son adorno: entran al hash de `huellaCandidato`, o
 * sea que una autorizacion firmada bajo una version deja de validar cuando la
 * regla cambia. Eso es deliberado — aprobar bajo un criterio y ejecutar bajo
 * otro es exactamente lo que la compuerta existe para impedir.
 *
 * Regla practica: si cambia QUIEN es elegible, sube la primera. Si cambia EN
 * QUE ORDEN, sube la segunda. Cambiar el comportamiento sin subir la version
 * deja al registro de auditoria afirmando algo falso.
 */
export const VERSION_ELEGIBILIDAD = 'elegibilidad-v1.4.0';
export const VERSION_ORDEN = 'orden-v1.2.0';

/**
 * Peso institucional de cada banda de prioridad. Lo define el prestador.
 *
 * SIN_PRIORIDAD no es un relleno defensivo: es el valor que trae la mayoria de
 * los registros reales. La norma tecnica del RNLE define `PrioridadDestino` con
 * cuatro valores —0 Sin Prioridad, 1 Alta, 2 Media, 3 Baja— y la declara
 * obligatoria en 1/2/3 solo al AGENDAR. Al ingresar, "el valor por defecto es
 * 0". O sea: en una carga real desde el registro, el caso mas comun no trae
 * banda, y ordenar como si siempre la trajera es ordenar sobre un supuesto que
 * la propia norma contradice.
 *
 * Ver docs/de-prototipo-a-piloto.md para el mapeo completo contra la norma.
 */
const RANGO_PRIORIDAD = Object.freeze({ URGENTE: 4, ALTA: 3, MEDIA: 2, BAJA: 1, SIN_PRIORIDAD: 0 });

/**
 * Correspondencia con los codigos numericos del registro nacional.
 *
 * Se declara aqui, junto a la tabla de pesos, porque son dos mitades de la
 * misma decision: si alguien agrega una banda, tiene que decir con que se
 * corresponde en el registro, o el dia de la integracion no va a saberlo nadie.
 * URGENTE no aparece: el registro no tiene esa banda, es una categoria interna
 * del prestador que al exportar colapsa a 1 (Alta).
 */
export const PRIORIDAD_RNLE = Object.freeze({ 0: 'SIN_PRIORIDAD', 1: 'ALTA', 2: 'MEDIA', 3: 'BAJA' });

/**
 * Peso de una banda, o `null` si la banda no pertenece al vocabulario.
 *
 * Devolver `null` en vez de `undefined` es lo que impide el fallo real que esto
 * corrige: `undefined - undefined` es NaN, un comparador que devuelve NaN se
 * comporta como si dijera "son iguales", y el orden resultante deja de ser
 * reproducible. En un sistema cuyo argumento entero es que el orden se puede
 * auditar, un comparador que devuelve NaN no es un detalle.
 */
export function rangoDe(prioridad) {
  return Object.hasOwn(RANGO_PRIORIDAD, prioridad) ? RANGO_PRIORIDAD[prioridad] : null;
}

export const ESTADO_ELEGIBILIDAD = Object.freeze({
  ELEGIBLE: 'ELEGIBLE',
  REVISION_REQUERIDA: 'REVISION_REQUERIDA',
  NO_ELEGIBLE: 'NO_ELEGIBLE',
});

/**
 * Evalua si un paciente puede ocupar un cupo concreto.
 *
 * Las causales estan codificadas para que cada descarte sea explicable ante el
 * paciente y auditable por la Contraloria. No existe la categoria "el sistema
 * lo descarto": todo descarte tiene un codigo y un texto.
 *
 * @param {object} cupo
 * @param {object} paciente
 * @returns {{estado: string, motivos: Array<{codigo: string, texto: string}>,
 *   pendientes: Array<{codigo: string, texto: string}>, version: string}}
 */
export function evaluarElegibilidad(cupo, paciente, opciones = {}) {
  const motivos = [];
  const pendientes = [];
  const descartes = [];

  if (paciente.especialidad !== cupo.especialidad) {
    descartes.push({
      codigo: 'ESPECIALIDAD_DISTINTA',
      texto: `La interconsulta es de ${paciente.especialidad} y el cupo es de ${cupo.especialidad}.`,
    });
  } else {
    motivos.push({ codigo: 'ESPECIALIDAD_COINCIDE', texto: `Misma prestacion: ${cupo.especialidad}.` });
  }

  // Bolsa por Servicio (por defecto) vs bolsa regional.
  //
  // Esto no es un detalle de configuracion, es LA decision de diseño del
  // mecanismo, y tiene una consecuencia que no se ve hasta que se mide:
  //
  //  - Bolsa por Servicio: un cupo de M. Norte solo puede ir a un paciente de
  //    M. Norte. No hay competencia entre territorios, asi que NINGUN filtro
  //    puede ser territorialmente regresivo. Tambien significa que un cupo se
  //    pierde aunque haya alguien esperando lo mismo a veinte minutos.
  //  - Bolsa regional: el cupo se ofrece a toda la Region Metropolitana. Es
  //    mas eficiente, y por eso mismo abre la puerta al sesgo territorial: si
  //    ademas se filtra por completitud de la interconsulta, los Servicios con
  //    peor gestion administrativa pierden sistematicamente frente a los otros.
  //
  // Es decir: la eficiencia y el riesgo de inequidad vienen del mismo cambio.
  if (!opciones.bolsaRegional && paciente.servicioSalud !== cupo.servicioSalud) {
    descartes.push({
      codigo: 'FUERA_DE_RED',
      texto: 'El paciente pertenece a otro Servicio de Salud y la bolsa opera por Servicio.',
    });
  }

  if (!paciente.derivacionVigente) {
    // Descarte para ESTE cupo, no salida de la lista. La derivacion vencida se
    // renueva; el reloj de espera de la persona no se reinicia nunca.
    descartes.push({
      codigo: 'DERIVACION_VENCIDA',
      texto: 'La derivacion perdio vigencia y debe renovarse antes de agendar. El paciente conserva su antiguedad.',
    });
  } else {
    motivos.push({ codigo: 'DERIVACION_VIGENTE', texto: 'Derivacion vigente.' });
  }

  // Un cupo que se libera con pocas horas de aviso solo sirve para quien puede
  // moverse de inmediato. Esto no es una virtud del paciente: es una
  // restriccion fisica del cupo, y por eso no penaliza en el orden general.
  if (cupo.horasDeAviso < 24 && !paciente.disponibilidadInmediata) {
    descartes.push({
      codigo: 'SIN_DISPONIBILIDAD_INMEDIATA',
      texto: `El cupo se libero con ${cupo.horasDeAviso} h de aviso y el paciente no declara disponibilidad inmediata.`,
    });
  }

  // Franja horaria. Un cupo tiene HORA, y una persona que depende de un tercero
  // para trasladarse tiene franja. Ofrecer una hora fuera de su franja no es
  // "que decida ella": es gastar el cupo en un rechazo previsible mientras la
  // ventana se cierra.
  //
  // Descarta para ESTE bloque, nunca de la lista, y la franja es un dato que la
  // propia persona declara y puede cambiar — el agente de barreras la registra
  // cuando alguien dice "puedo despues de las once porque antes tengo dialisis".
  if (cupo.hora !== undefined && !franjaCompatible(paciente.franjaPreferida, cupo.hora)) {
    descartes.push({
      codigo: 'FRANJA_INCOMPATIBLE',
      texto:
        `El cupo es a las ${cupo.etiqueta ?? `${cupo.hora}:00`} y la persona declaro ` +
        `"${FRANJAS[paciente.franjaPreferida]?.etiqueta ?? paciente.franjaPreferida}". Conserva su lugar en la lista.`,
    });
  }

  // MODO COPIA LITERAL. Reproduce el filtro de pertinencia tal como viene de
  // los sistemas de referencia, y existe unicamente para poder demostrar el
  // contraste en la simulacion. No debe usarse en produccion: ver la nota que
  // sigue y src/dominio/equidad.mjs.
  if (opciones.bloquearIncompletas && !paciente.datasetCompleto) {
    descartes.push({
      codigo: 'DATASET_INCOMPLETO_LITERAL',
      texto: 'Dataset minimo incompleto. [MODO LITERAL] Excluye al paciente de la ronda.',
    });
  }

  if (descartes.length > 0) {
    return { estado: ESTADO_ELEGIBILIDAD.NO_ELEGIBLE, motivos: descartes, pendientes: [], version: VERSION_ELEGIBILIDAD };
  }

  // ---------------------------------------------------------------------
  // Lo que sigue NO descarta. Genera pendientes.
  //
  // La primera version de este motor trataba el dataset incompleto como causal
  // de no elegibilidad, copiando el filtro de pertinencia tal como viene de los
  // sistemas de referencia. Al medir el resultado por establecimiento emisor
  // aparecio el problema: la completitud de una interconsulta es un atributo
  // del CESFAM que la emite, no de la persona que espera. Filtrar por
  // completitud es filtrar por territorio, y no se ve auditando las variables
  // del modelo (no hay ningun campo "comuna" en el filtro) sino unicamente
  // midiendo el resultado por territorio.
  //
  // Correccion: la exigencia recae sobre el establecimiento. El paciente entra
  // igual, y lo que se emite es una tarea de completitud al emisor mas un
  // indicador publicable de su tasa. Ver src/dominio/equidad.mjs.
  // ---------------------------------------------------------------------
  if (!paciente.datasetCompleto) {
    pendientes.push({
      codigo: 'DATASET_INCOMPLETO',
      texto: 'Faltan antecedentes en la interconsulta. Se emite tarea al establecimiento emisor; no afecta el lugar del paciente.',
    });
  }

  if (!paciente.contactoVerificado) {
    pendientes.push({
      codigo: 'CONTACTO_NO_VERIFICADO',
      texto: 'Los datos de contacto no estan confirmados. Requiere verificacion antes de ofertar.',
    });
  }

  // Prioridad no normada. No descarta —el paciente no tiene la culpa de como
  // llego su interconsulta— pero tampoco se agenda a ciegas: pesa 0 en el orden
  // y aparece en la bandeja para que alguien la clasifique.
  if (rangoDe(paciente.prioridad) === null) {
    pendientes.push({
      codigo: 'PRIORIDAD_NO_NORMADA',
      texto:
        `La banda de prioridad "${paciente.prioridad}" no corresponde a ninguna de las del registro ` +
        '(0 Sin Prioridad, 1 Alta, 2 Media, 3 Baja). Se ordena al final hasta que se clasifique.',
    });
  }

  // El registro admite explicitamente llegar sin banda: es el valor por defecto
  // al ingresar. No es un error de datos, pero si una decision pendiente, y la
  // norma la exige resuelta (1, 2 o 3) justo en el momento de agendar — que es
  // exactamente lo que este sistema esta a punto de hacer.
  if (paciente.prioridad === 'SIN_PRIORIDAD') {
    pendientes.push({
      codigo: 'PRIORIDAD_PENDIENTE',
      texto:
        'La interconsulta ingreso sin prioridad de destino. La norma la exige asignada (Alta, Media o Baja) ' +
        'al momento de agendar. Conserva su antiguedad.',
    });
  }

  motivos.push({
    codigo: 'ANTIGUEDAD',
    texto: `${paciente.diasEspera} dias acumulados en lista de espera.`,
  });

  return {
    estado: pendientes.length > 0 ? ESTADO_ELEGIBILIDAD.REVISION_REQUERIDA : ESTADO_ELEGIBILIDAD.ELEGIBLE,
    motivos,
    pendientes,
    version: VERSION_ELEGIBILIDAD,
  };
}

/**
 * Ordena candidatos elegibles.
 *
 * Tuplas, no puntaje. Un puntaje unico permite que una ventaja administrativa
 * compense una desventaja clinica sin que nadie lo note; una tupla obliga a que
 * la prioridad institucional gane siempre, y solo desempate por antiguedad.
 *
 * Orden: prioridad institucional desc, luego antiguedad desc, luego id asc
 * (desempate estable y reproducible).
 *
 * @param {Array<{paciente: object}>} candidatos
 */
export function ordenar(candidatos) {
  return [...candidatos].sort((a, b) => {
    // Una banda fuera del vocabulario pesa 0, igual que "Sin Prioridad": queda
    // detras de cualquier banda declarada, nunca delante. Lo que NO puede pasar
    // es que se cuele como NaN y desordene el resto — el dato malo tiene que
    // perjudicar solo a su propio registro. `evaluarElegibilidad` ademas lo
    // marca como pendiente, asi que nadie lo agenda sin que una persona lo vea.
    const porPrioridad = (rangoDe(b.paciente.prioridad) ?? 0) - (rangoDe(a.paciente.prioridad) ?? 0);
    if (porPrioridad !== 0) return porPrioridad;

    const porEspera = b.paciente.diasEspera - a.paciente.diasEspera;
    if (porEspera !== 0) return porEspera;

    return a.paciente.id.localeCompare(b.paciente.id);
  });
}

/**
 * Pasaporte de Preparacion.
 *
 * Copia directa de lo que hacen las plataformas hospitalarias chinas antes de
 * entregar un cupo de suplencia: no basta con que el paciente sea el siguiente
 * en la cola, tiene que poder ocuparlo. Un cupo entregado a alguien que no
 * puede llegar, o que llega sin el examen exigido, se pierde dos veces.
 *
 * El pasaporte es puramente descriptivo. No ordena ni excluye: le dice al
 * funcionario que falta y a que agente hay que pedirselo.
 *
 * @param {object} paciente
 * @returns {{estado: string, items: Array<object>, faltantes: Array<string>}}
 */
export function pasaporte(paciente) {
  const items = [
    { clave: 'contacto', etiqueta: 'Datos de contacto confirmados', ok: paciente.contactoVerificado, responsable: 'agente-barreras' },
    { clave: 'derivacion', etiqueta: 'Derivacion vigente', ok: paciente.derivacionVigente, responsable: 'establecimiento-emisor' },
    { clave: 'antecedentes', etiqueta: 'Dataset minimo de la interconsulta', ok: paciente.datasetCompleto, responsable: 'establecimiento-emisor' },
    { clave: 'traslado', etiqueta: 'Puede asistir con aviso corto', ok: paciente.disponibilidadInmediata, responsable: 'agente-barreras' },
    { clave: 'preconsulta', etiqueta: 'Preconsulta estructurada', ok: Boolean(paciente.preconsulta), responsable: 'agente-preconsulta' },
  ];

  const faltantes = items.filter((i) => !i.ok).map((i) => i.clave);
  const bloqueantes = faltantes.filter((f) => f === 'contacto' || f === 'derivacion');

  return {
    estado: bloqueantes.length > 0 ? 'NO_PREPARADO' : faltantes.length > 0 ? 'PREPARADO_CON_PENDIENTES' : 'PREPARADO',
    items,
    faltantes,
  };
}

/**
 * Huella de la evidencia revisada por la persona que autoriza.
 *
 * Sin esto, una aprobacion es un cheque en blanco: se podria aprobar al
 * candidato A y ejecutar sobre el candidato B. El backend recalcula este hash
 * antes de cada escritura sensible y rechaza si no coincide.
 */
export function huellaCandidato({ cupo, paciente, elegibilidad, rango }) {
  const material = JSON.stringify({
    cupo: cupo.id,
    paciente: paciente.id,
    especialidad: cupo.especialidad,
    prioridad: paciente.prioridad,
    diasEspera: paciente.diasEspera,
    estado: elegibilidad.estado,
    pendientes: elegibilidad.pendientes.map((p) => p.codigo).sort(),
    rango,
    versionElegibilidad: VERSION_ELEGIBILIDAD,
    versionOrden: VERSION_ORDEN,
  });
  return `sha256:${createHash('sha256').update(material).digest('hex')}`;
}

/**
 * Ejecuta el motor completo sobre una bolsa de pacientes para un cupo.
 * Es la unica funcion que las herramientas del agente pueden invocar.
 */
export function evaluarBolsa(cupo, pacientes, { maxCandidatos = 6, bloquearIncompletas = false, bolsaRegional = false } = {}) {
  const evaluados = pacientes.map((paciente) => ({
    paciente,
    elegibilidad: evaluarElegibilidad(cupo, paciente, { bloquearIncompletas, bolsaRegional }),
  }));

  const descartados = evaluados.filter((e) => e.elegibilidad.estado === ESTADO_ELEGIBILIDAD.NO_ELEGIBLE);
  const admitidos = evaluados.filter((e) => e.elegibilidad.estado !== ESTADO_ELEGIBILIDAD.NO_ELEGIBLE);

  const ordenados = ordenar(admitidos).slice(0, maxCandidatos).map((c, i) => ({
    ...c,
    rango: i + 1,
    pasaporte: pasaporte(c.paciente),
    huella: huellaCandidato({ cupo, paciente: c.paciente, elegibilidad: c.elegibilidad, rango: i + 1 }),
  }));

  return {
    candidatos: ordenados,
    descartados: descartados.map((d) => ({
      pacienteId: d.paciente.id,
      motivos: d.elegibilidad.motivos,
    })),
    versionElegibilidad: VERSION_ELEGIBILIDAD,
    versionOrden: VERSION_ORDEN,
  };
}
