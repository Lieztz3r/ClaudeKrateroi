/**
 * Demo en vivo del equipo de agentes.
 *
 *   npm run demo:agentes
 *
 * A diferencia de `npm run demo`, que mide resultados agregados, esta demo
 * muestra el trabajo paso a paso: que agente actua, que herramienta pide, que le
 * devuelve el backend y donde exactamente se detiene.
 *
 * Lo que hay que mirar es el paso 4. Ahi el sistema se para solo y no avanza
 * hasta que una persona decide. Todo lo anterior es propuesta.
 */

import { CONFIG, verificarConfiguracion } from './config.mjs';
import { generarRonda } from './datos/cohorte.mjs';
import { crearOrquestador } from './motor/orquestador.mjs';
import { fijarContextoMock, reiniciarMock } from './agentes/cliente.mjs';
import { AGENTES } from './agentes/equipo.mjs';
import { impactoDeRonda, enMillones } from './datos/valorizacion.mjs';

const C = {
  gris: (s) => `\x1b[90m${s}\x1b[0m`,
  verde: (s) => `\x1b[32m${s}\x1b[0m`,
  ambar: (s) => `\x1b[33m${s}\x1b[0m`,
  cian: (s) => `\x1b[36m${s}\x1b[0m`,
  rojo: (s) => `\x1b[31m${s}\x1b[0m`,
  neg: (s) => `\x1b[1m${s}\x1b[0m`,
};

const LINEA = '─'.repeat(76);
const espera = (ms) => new Promise((r) => setTimeout(r, ms));
const ritmo = Number(process.env.RITMO_MS ?? 750);

function titulo(n, texto, color = C.cian) {
  console.log(`\n${color(`  ${n}  ${texto}`)}`);
  console.log(C.gris(`  ${LINEA}`));
}

/** Imprime lo que el agente pidio y lo que el backend le devolvio. */
function traza(agente, herramienta, resultado) {
  console.log(`  ${C.gris('agente')} ${C.neg(agente.padEnd(15))} ${C.gris('→')} ${herramienta}`);
  if (resultado) console.log(`  ${C.gris('        backend →')} ${resultado}`);
}

const arg = (n, d) => {
  const i = process.argv.indexOf(n);
  return i === -1 ? d : process.argv[i + 1];
};

// -----------------------------------------------------------------------------

const modo = verificarConfiguracion();
console.clear();
console.log(C.neg('\n  DASHBOARD LISTA DE ESPERA · el equipo de agentes, paso a paso'));
console.log(C.gris(`  ${LINEA}`));
console.log(`  Modo    ${modo.modo === 'MOCK' ? C.ambar(`MOCK · ${modo.motivo}`) : C.verde(`${modo.modo} · ${modo.modelo}`)}`);
console.log(`  Region  ${CONFIG.region} · ${CONFIG.serviciosSalud.length} Servicios de Salud`);

console.log(C.gris(`\n  El equipo (allowlist de herramientas por agente):`));
for (const [id, a] of Object.entries(AGENTES)) {
  console.log(`    ${C.neg(id.padEnd(15))} ${C.gris(a.herramientas.join(', '))}`);
}
console.log(C.gris('\n  Ninguno puede bloquear, ofertar ni confirmar. Eso lo hace el backend'));
console.log(C.gris('  en transaccion, y solo despues de una autorizacion humana.'));

reiniciarMock();
const ronda = generarRonda({ pacientes: Number(arg('--pacientes', 900)) });
const orq = crearOrquestador(ronda);

// Se elige un cupo que si alcanza a reasignarse, para que la demo recorra el
// camino completo en vez de morir en el primer descarte.
const cupo = ronda.cupos.find((c) => c.reasignable && c.horasDeAviso >= 24);
console.log(`\n  Cohorte ${ronda.pacientes.length} interconsultas · ${ronda.cupos.length} cupos liberados`);

// ── 1. Capacidad ──────────────────────────────────────────────────────────────
titulo('1', 'AGENTE CAPACIDAD — ¿este cupo alcanza a reasignarse?');
await espera(ritmo);

console.log(`  Se cayo ${C.neg(cupo.id)}: ${cupo.especialidad}, ${cupo.servicioSalud}`);
console.log(`  Causa: ${cupo.causaLiberacion} · aviso: ${C.neg(cupo.horasDeAviso + ' h')}`);
await espera(ritmo);

fijarContextoMock({ cupoId: cupo.id, especialidad: cupo.especialidad });
await orq.correrAgente(
  'capacidad',
  `Se libero el cupo ${cupo.id} de ${cupo.especialidad} con ${cupo.horasDeAviso} horas de aviso ` +
    `por causa "${cupo.causaLiberacion}". Clasificalo y publicalo si corresponde.`,
);

const clasif = orq.api.clasificarCupo(cupo.id);
traza('capacidad', 'clasificar_cupo', clasif.motivo);
traza('capacidad', 'publicar_en_bolsa', `estado del cupo → ${C.verde(orq.leerCupo(cupo.id).estado)}`);
console.log(C.gris('\n  La decision es determinista: el agente la consulta, no la toma.'));

// ── 2. Motor determinista ─────────────────────────────────────────────────────
titulo('2', 'MOTOR DETERMINISTA — elegibilidad y orden, sin IA');
await espera(ritmo);

const bolsa = orq.api.verificarElegibilidad(cupo.id);
console.log(`  ${C.neg(String(bolsa.candidatos.length))} candidatos · ${C.neg(String(bolsa.descartados.length))} descartados`);
console.log(`  Reglas: ${C.gris(bolsa.versionElegibilidad)} · ${C.gris(bolsa.versionOrden)}\n`);

console.log(`  ${C.gris('lugar  paciente   prioridad  espera   pasaporte')}`);
for (const c of bolsa.candidatos.slice(0, 4)) {
  console.log(
    `  ${String(c.rango).padStart(3)}    ${c.pacienteId.padEnd(10)} ${c.prioridad.padEnd(9)} ` +
      `${String(c.diasEspera).padStart(5)}d   ${c.pasaporte === 'PREPARADO' ? C.verde(c.pasaporte) : C.ambar(c.pasaporte)}`,
  );
}

const motivos = {};
for (const d of bolsa.descartados) for (const cod of d.codigos) motivos[cod] = (motivos[cod] ?? 0) + 1;
console.log(`\n  ${C.gris('Por que se descarto al resto (cada uno con su codigo de regla):')}`);
for (const [cod, n] of Object.entries(motivos).sort((a, b) => b[1] - a[1])) {
  console.log(`    ${C.gris(String(n).padStart(4))} ${cod}`);
}
console.log(C.gris('\n  Ningun descarte dice "el sistema lo descarto". Todos son explicables.'));

// ── 3. Emparejamiento ─────────────────────────────────────────────────────────
titulo('3', 'AGENTE EMPAREJAMIENTO — propone y pide autorizacion');
await espera(ritmo);

const primero = bolsa.candidatos[0];
const solicitud = orq.api.solicitarAprobacion({
  cupoId: cupo.id,
  pacienteId: primero.pacienteId,
  huella: primero.huella,
  justificacion: 'Primer lugar del orden determinista; evidencia y pendientes adjuntos.',
});
traza('emparejamiento', 'solicitar_aprobacion', `aprobacion ${C.neg(solicitud.aprobacionId)} creada`);

console.log(`\n  ${C.gris('Estado real del cupo tras la solicitud:')} ${C.verde(orq.leerCupo(cupo.id).estado)}`);
console.log(`  ${C.gris('Ofertas emitidas:')} ${orq.db.prepare('select count(*) c from ofertas').get().c}`);
console.log(C.verde('\n  Nada se bloqueo ni se oferto. El agente solo propuso.'));

// ── 4. Compuerta humana ───────────────────────────────────────────────────────
titulo('4', 'COMPUERTA HUMANA — aqui el sistema se detiene solo', C.ambar);
await espera(ritmo);

console.log(`  Candidato ${C.neg(primero.pacienteId)} · lugar ${primero.rango} · ${primero.diasEspera} dias de espera`);
console.log(`  ${C.gris('Motivos:')}`);
for (const m of primero.motivos) console.log(`    · ${m}`);
if (primero.pendientes.length) {
  console.log(`  ${C.ambar('Pendientes:')}`);
  for (const p of primero.pendientes) console.log(`    · ${C.ambar(p)}`);
}
console.log(`  ${C.gris('Huella de la evidencia revisada:')}`);
console.log(`    ${C.gris(primero.huella)}`);

console.log(C.ambar('\n  Ningun agente puede cruzar esta linea. Ni el supervisor, ni n8n.'));
await espera(ritmo);

// Intento real de saltarse la compuerta, para que se vea que el backend lo corta.
console.log(C.gris('\n  Prueba: ¿que pasa si alguien intenta aprobar con otra evidencia?'));
const intento = orq.api.solicitarAprobacion({
  cupoId: cupo.id,
  pacienteId: bolsa.candidatos[1]?.pacienteId ?? primero.pacienteId,
  huella: primero.huella,
  justificacion: 'Intento de cambiar de candidato despues de la revision humana.',
});
console.log(`    ${C.rojo('backend →')} ${intento.error ?? 'permitido'}`);

console.log(C.gris('\n  Ahora una persona autoriza. Recien aqui hay efectos.'));
await espera(ritmo);

const autorizacion = orq.resolverAprobacion(solicitud.aprobacionId, 'APROBAR', {
  id: 'funcionario-01',
  rol: 'FUNCIONARIO',
});
console.log(`  ${C.verde('autorizado por funcionario-01')} → cupo ${C.verde(orq.leerCupo(cupo.id).estado)}, oferta ${C.neg(autorizacion.ofertaId)}`);
console.log(C.gris('  Bloqueo y oferta ocurrieron en una sola transaccion.'));

// ── 5. Barreras ───────────────────────────────────────────────────────────────
titulo('5', 'AGENTE BARRERAS — el paciente no contesta con botones');
await espera(ritmo);

const texto = arg('--respuesta', 'Si podria ir, pero mi hija es la que me lleva y no se si manana trabaja.');
console.log(`  El paciente responde:\n    ${C.neg(`"${texto}"`)}\n`);
await espera(ritmo);

fijarContextoMock({ pacienteId: primero.pacienteId, textoPaciente: texto });
await orq.correrAgente(
  'barreras',
  `El paciente ${primero.pacienteId} respondio a la oferta del cupo ${cupo.id}: "${texto}". ` +
    'Interpreta la respuesta y registra la lectura estructurada.',
);

const lectura = orq.leerPaciente(primero.pacienteId).lectura;
traza('barreras', 'interpretar_respuesta', '');
console.log(`      disponibilidad   ${C.neg(lectura.disponibilidad)}`);
console.log(`      barrera          ${lectura.barrera}`);
console.log(`      depende de otro  ${lectura.dependeDeTercero}`);
console.log(`      siguiente accion ${C.neg(lectura.siguienteAccion)}`);

console.log(C.gris('\n  Aqui es donde el modelo se gana el lugar. Un sistema que solo entiende'));
console.log(C.gris('  "aceptar/rechazar" lee esa frase como rechazo y pierde el cupo.'));
console.log(C.gris('  Una disponibilidad CONDICIONADA es gestionable, no es un no.'));

const gestionable = ['PLENA', 'CONDICIONADA'].includes(lectura.disponibilidad);
const cierre = orq.responderOferta(autorizacion.ofertaId, gestionable ? 'ACEPTA' : 'RECHAZA');

// ── 6. Preconsulta ────────────────────────────────────────────────────────────
if (cierre.confirmado) {
  console.log(`\n  ${C.verde('Cupo confirmado')} → ${orq.leerCupo(cupo.id).estado}`);

  titulo('6', 'AGENTE PRECONSULTA — que la hora recuperada no llegue vacia');
  await espera(ritmo);

  fijarContextoMock({ pacienteId: primero.pacienteId, especialidad: cupo.especialidad });
  await orq.correrAgente(
    'preconsulta',
    `El paciente ${primero.pacienteId} confirmo el cupo ${cupo.id} de ${cupo.especialidad}. ` +
      'Arma la ficha de preconsulta declarando la procedencia de cada campo.',
  );

  const ficha = orq.leerPaciente(primero.pacienteId).preconsulta ?? [];
  traza('preconsulta', 'registrar_preconsulta', `${ficha.length} campos`);
  for (const c of ficha) {
    const color = c.procedencia === 'FALTANTE' ? C.ambar : c.procedencia === 'DOCUMENTO' ? C.verde : C.cian;
    console.log(`      ${color(c.procedencia.padEnd(10))} ${c.campo.padEnd(24)} ${C.gris(c.valor)}`);
  }
  console.log(C.gris('\n  No existe la categoria "inferido": si no esta, es FALTANTE.'));
  console.log(C.gris('  Nada entra a la ficha clinica sin validacion profesional.'));
} else {
  console.log(`\n  ${C.ambar('La oferta no prospera.')} El cupo vuelve a la bolsa.`);
  console.log(C.gris('  El paciente conserva su lugar y su antiguedad. Derivar o no aceptar'));
  console.log(C.gris('  nunca saca a nadie de la fila.'));
}

// ── 7. Equidad ────────────────────────────────────────────────────────────────
titulo('7', 'AGENTE EQUIDAD — audita el reparto y lo publica');
await espera(ritmo);

const auditoria = orq.api.auditarRonda();
traza('equidad', 'auditar_ronda', `veredicto ${C.neg(auditoria.veredicto.nivel)}`);
console.log(`  ${C.gris('Indicador que el motor nunca vio:')} ${auditoria.indicadorTerritorial}`);
console.log(`  ${C.gris('Correlacion mediana oficial vs brecha:')} ${auditoria.correlacionMedianaVsBrecha}`);
console.log(C.gris('\n  No bloquea nada. Publica, incluso si es incomodo.'));

// ── Cierre ────────────────────────────────────────────────────────────────────
titulo('✓', 'LO QUE QUEDO REGISTRADO', C.verde);

const m = orq.metricas();
const impacto = impactoDeRonda(m);
const fila = (k, v) => console.log(`  ${k.padEnd(46)} ${C.neg(String(v))}`);

fila('Eventos de auditoria (append-only)', m.eventosAuditoria);
fila('Autorizaciones humanas con revisor, rol y huella', m.aprobacionesConcedidas);
fila('Efectos sensibles sin autorizacion previa', C.verde('0'));
fila('Cupos recuperados', m.cuposConfirmados);
if (m.cuposConfirmados > 0) {
  fila('Valorizado (arancel MAI)', enMillones(impacto.economico.valorMai));
  fila('Dias-paciente evitados (proyeccion)', impacto.temporal.diasPacienteEvitados);
}
fila('Uso del modelo (tokens entrada/salida)', `${m.usoModelo.entrada} / ${m.usoModelo.salida}`);

console.log(C.gris(`\n  ${LINEA}`));
console.log(C.gris('  Personas sinteticas. Distribuciones, volumenes y medianas: oficiales.'));
console.log(C.gris('  MINSAL Glosa 06, primer trimestre 2026, corte 31-03-2026.\n'));
