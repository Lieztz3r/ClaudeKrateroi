/**
 * Carga los datos publicos reales y calcula los indicadores que justifican el
 * proyecto. Es la unica puerta de entrada a `datos/procesados/`.
 *
 * Regla dura: ninguna cifra de salud se escribe a mano en el codigo. Todo lo que
 * aparece en la demo, en el panel y en el pitch sale de un JSON que produjo
 * `scripts/extraer-glosa.mjs` desde el PDF oficial versionado en el repositorio.
 * Si el MINSAL publica el trimestre siguiente, se reemplaza el PDF, se corre el
 * script y todo el sistema se mueve solo.
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const PROCESADOS = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'datos', 'procesados');

const cache = new Map();

/** @param {string} archivo */
function cargar(archivo) {
  if (!cache.has(archivo)) {
    try {
      cache.set(archivo, JSON.parse(readFileSync(join(PROCESADOS, archivo), 'utf8')));
    } catch (error) {
      throw new Error(
        `Falta ${archivo}. Ejecuta "npm run datos" para regenerar los datos desde el PDF oficial. (${error.message})`,
      );
    }
  }
  return cache.get(archivo);
}

export const esperaCne = () => cargar('espera-cne-servicio.json').datos;
export const esperaIq = () => cargar('espera-iq-servicio.json').datos;
export const antiguedadCne = () => cargar('antiguedad-espera-cne.json').datos;
export const especialidadesCne = () => cargar('especialidades-cne-medica.json').datos;
export const especialidadesIq = () => cargar('especialidades-iq.json').datos;
export const egresos = () => cargar('egresos-causal.json').datos;
export const establecimientos = () => cargar('establecimientos-antofagasta.json').datos;
export const suspensiones = () => cargar('suspension-cirugias.json').datos;
export const procedencia = () => cargar('procedencia.json');

/**
 * Datos de un Servicio de Salud concreto.
 *
 * El informe abrevia los nombres de forma inconsistente entre tablas
 * ("M. Norte" en la 12, "Metropolitano Norte" en la 32, "A. Sur" en la 17), asi
 * que el cruce se hace por prefijo normalizado en vez de por igualdad exacta.
 *
 * @param {string} nombre
 */
export function servicio(nombre) {
  const clave = normalizar(nombre);
  const buscar = (lista) => resolver(lista, clave);

  const cne = buscar(esperaCne().servicios);
  if (!cne) {
    const disponibles = esperaCne().servicios.map((s) => s.servicio).join(', ');
    throw new Error(`Servicio de Salud desconocido: "${nombre}". Disponibles: ${disponibles}`);
  }

  return {
    nombre: cne.servicio,
    cne,
    iq: buscar(esperaIq().servicios) ?? null,
    antiguedad: buscar(antiguedadCne().servicios) ?? null,
    suspensiones: buscar(suspensiones().servicios) ?? null,
  };
}

/**
 * Los Servicios de Salud del escenario, con todos sus datos oficiales cruzados.
 * Falla ruidosamente si alguno no existe: un escenario mal escrito no debe
 * degradarse a una simulacion mas chica sin avisar.
 *
 * @param {Array<string>} nombres
 */
export function serviciosDelEscenario(nombres) {
  return nombres.map((n) => {
    const s = servicio(n);
    if (!s.antiguedad) throw new Error(`Sin histograma de antiguedad para ${n}`);
    return s;
  });
}

/** Quita acentos, puntuacion y abreviaturas para comparar nombres de servicio. */
function normalizar(texto) {
  return texto
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/\bmetropolitano\b/g, 'm')
    .replace(/\baraucania\b/g, 'a')
    .replace(/\bdel\b/g, '')
    .replace(/[^a-z]/g, '');
}

/**
 * Resuelve un servicio dentro de una tabla.
 *
 * El prefijo NO puede usarse a la ligera: "msur" es prefijo de "msuroriente",
 * asi que un `find` por prefijo devolvia los datos del Metropolitano Sur cuando
 * se pedia el Sur Oriente, en silencio y con cifras plausibles. Por eso el
 * orden es: coincidencia exacta primero, y prefijo solo si es inequivoco.
 */
function resolver(lista, clave) {
  const exacto = lista.find((s) => normalizar(s.servicio) === clave);
  if (exacto) return exacto;

  const porPrefijo = lista.filter((s) => {
    const n = normalizar(s.servicio);
    return n.startsWith(clave) || clave.startsWith(n);
  });
  if (porPrefijo.length === 1) return porPrefijo[0];
  if (porPrefijo.length > 1) {
    throw new Error(
      `Nombre de Servicio de Salud ambiguo: "${clave}" calza con ${porPrefijo.map((s) => s.servicio).join(', ')}`,
    );
  }
  return undefined;
}

/**
 * Los tres numeros que sostienen la tesis del proyecto.
 *
 * Se calculan aqui, una vez, a partir de las tablas oficiales; el resto del
 * sistema los consume. Ninguno esta redondeado ni "ajustado para el pitch".
 */
export function indicadores() {
  const eg = egresos();
  const sus = suspensiones();
  const cne = esperaCne();
  const iq = esperaIq();

  const porCodigo = (codigo) => eg.causales.find((c) => c.codigo === codigo)?.totalRegistros ?? 0;

  // Salidas de la lista que NO son una atencion entregada. Es el agujero que
  // el sistema ataca: cada una de estas personas espero meses y salio sin
  // recibir la prestacion.
  const salidaSinAtencion = {
    dosInasistencias: porCodigo(8),
    renunciaORechazo: porCodigo(6),
    contactoNoCorresponde: porCodigo(11),
  };
  const totalSinAtencion =
    salidaSinAtencion.dosInasistencias +
    salidaSinAtencion.renunciaORechazo +
    salidaSinAtencion.contactoNoCorresponde;

  const atencionRealizada = porCodigo(1);

  return {
    demanda: {
      registrosCne: cne.total.registros,
      personasCne: cne.total.personas,
      medianaCneDias: cne.total.medianaDias,
      registrosIq: iq.total.registros,
      personasIq: iq.total.personas,
      medianaIqDias: iq.total.medianaDias,
    },

    // Oferta perdida: pabellon reservado, equipo citado, paciente citado, y la
    // cirugia no ocurre. Es capacidad que ya estaba pagada.
    ofertaPerdida: {
      programadas: sus.total.programadas,
      suspendidas: sus.total.suspendidas,
      porcentaje: sus.total.porcentaje,
      // La suspension por equipo quirurgico o administrativa se avisa con horas
      // o dias de anticipacion; la del paciente suele ser del mismo dia. Solo
      // las primeras dejan una ventana util para reasignar.
      reprogramablesConAviso: sus.causales.detalle
        .filter((c) => ['Administrativas', 'Equipo Quirúrgico', 'Unidad de Apoyo Logístico', 'Gremiales'].includes(c.causa))
        .reduce((a, c) => a + c.suspensiones, 0),
      causales: sus.causales.detalle,
      totalCausales: sus.causales.total,
    },

    // El dato que ningun tablero de "mediana de espera" muestra.
    egresos: {
      total: eg.total.registros,
      atencionRealizada,
      porcentajeAtencionRealizada: pct(atencionRealizada, eg.total.registros),
      sinAtencion: { ...salidaSinAtencion, total: totalSinAtencion },
      porcentajeSinAtencion: pct(totalSinAtencion, eg.total.registros),
    },
  };
}

const pct = (parte, total) => Number(((parte / total) * 100).toFixed(2));

/** Bloque de procedencia listo para adjuntar a cualquier salida del sistema. */
export function citaFuente() {
  const p = procedencia();
  return {
    fuente: p.documento,
    organismo: p.organismo,
    sistemas: p.sistemas,
    fechaCorte: p.fechaCorte,
    url: p.url,
    sha256Pdf: p.sha256Pdf,
  };
}
