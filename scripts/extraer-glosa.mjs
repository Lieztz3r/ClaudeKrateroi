/**
 * Extrae las tablas del informe oficial Glosa 06 (MINSAL) a JSON.
 *
 *   node scripts/extraer-glosa.mjs
 *
 * Entrada : datos/crudos/glosa-06-2026-t1.pdf
 * Salida  : datos/procesados/*.json
 *
 * El PDF es la fuente primaria y queda versionada en el repositorio: cualquiera
 * puede volver a correr este script y reproducir byte a byte los JSON. No hay
 * cifras tipeadas a mano en ninguna parte del proyecto.
 *
 * Cero dependencias: el decodificador de PDF usa solo node:zlib.
 */

import { readFileSync, writeFileSync } from 'node:fs';
import { inflateSync } from 'node:zlib';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const RAIZ = join(dirname(fileURLToPath(import.meta.url)), '..');
const PDF = join(RAIZ, 'datos', 'crudos', 'glosa-06-2026-t1.pdf');
const SALIDA = join(RAIZ, 'datos', 'procesados');

const FUENTE = Object.freeze({
  documento: 'Informe Glosa 06, Ley 21.796 de Presupuestos 2026 - primer trimestre 2026',
  organismo: 'Ministerio de Salud de Chile, Subsecretaria de Redes Asistenciales',
  sistemas: ['SIGTE', 'SIGGES', 'REM A21 (DEIS)'],
  fechaCorte: '2026-03-31',
  url: 'https://www.minsal.cl/wp-content/uploads/2026/07/Glosa-06-letra-a-b-c-i-j-k-comun-a-la-partida-1er-trimestre-1.pdf',
  licencia: 'Documento publico de transparencia activa (Ley 20.285)',
});

// -- Decodificacion del PDF ---------------------------------------------------

const ESCAPE = /\\([()\\])/g;
const OCTAL = /\\([0-7]{1,3})/g;
const TOKEN = /\((?:\\.|[^\\()])*\)|\bTJ\b|\bTj\b|\bTD\b|\bTd\b|\bT\*/g;

/**
 * Devuelve el texto plano de un PDF con streams FlateDecode.
 * No pretende ser un parser completo: basta para documentos de texto generados
 * por procesadores de texto, que es el caso de los informes del MINSAL.
 *
 * @param {string} ruta
 * @returns {string}
 */
function textoDePdf(ruta) {
  const datos = readFileSync(ruta);
  const partes = [];

  for (const m of datos.toString('latin1').matchAll(/stream\r?\n/g)) {
    const inicio = m.index + m[0].length;
    const fin = datos.indexOf('endstream', inicio);
    if (fin === -1) continue;

    let plano;
    try {
      plano = inflateSync(datos.subarray(inicio, fin)).toString('latin1');
    } catch {
      continue;
    }
    if (!plano.includes('Tj') && !plano.includes('TJ')) continue;

    for (const t of plano.matchAll(TOKEN)) {
      const tok = t[0];
      if (tok === 'TJ' || tok === 'Tj') continue;
      if (tok === 'TD' || tok === 'Td' || tok === 'T*') {
        partes.push('\n');
        continue;
      }
      partes.push(
        tok
          .slice(1, -1)
          .replace(OCTAL, (_, o) => String.fromCharCode(parseInt(o, 8) & 0xff))
          .replace(ESCAPE, '$1'),
      );
    }
  }

  // Los marcadores de idioma de Word contaminan cada celda del documento.
  return partes.join('').replaceAll('es-ES', ' ').replaceAll('es-CL', ' ');
}

// -- Utilidades de parseo -----------------------------------------------------

/** Convierte "2.513.203" -> 2513203, "1,16" -> 1.16, "6,81%" -> 6.81, "-" -> null. */
function numero(bruto) {
  // El informe marca algunos totales con asterisco de nota al pie ("7.628*").
  const limpio = bruto.replace('%', '').replace(/\*+$/, '').trim();
  if (limpio === '-' || limpio === '') return null;
  const normal = limpio.includes(',')
    ? limpio.replaceAll('.', '').replace(',', '.')
    : limpio.replaceAll('.', '');
  const n = Number(normal);
  if (!Number.isFinite(n)) throw new Error(`Numero no reconocible: ${JSON.stringify(bruto)}`);
  return n;
}

const ES_NUMERO = /^(?:\d[\d.,]*%?\*?|-)$/;

/**
 * Aisla el cuerpo de una tabla: desde el marcador de fin de cabecera hasta
 * "Fuente:". Falla ruidosamente si el documento cambia de forma.
 *
 * @param {string} texto
 * @param {number} tabla  Numero de tabla del informe
 * @param {string} finCabecera  Ultimo texto de la fila de encabezados
 * @returns {string}
 */
function cuerpoTabla(texto, tabla, finCabecera) {
  const desde = texto.indexOf(`Tabla ${tabla}.`);
  if (desde === -1) throw new Error(`No se encontro la Tabla ${tabla}`);

  const cabecera = texto.indexOf(finCabecera, desde);
  if (cabecera === -1) {
    throw new Error(`Tabla ${tabla}: no se encontro el fin de cabecera ${JSON.stringify(finCabecera)}`);
  }

  const hasta = texto.indexOf('Fuente:', cabecera);
  if (hasta === -1) throw new Error(`Tabla ${tabla}: no se encontro "Fuente:"`);

  return texto.slice(cabecera + finCabecera.length, hasta);
}

/**
 * Lee filas "<etiqueta de varias palabras> <n1> <n2> ... <nK>".
 *
 * El PDF entrega la tabla como un unico flujo de palabras, sin separadores de
 * celda ni de fila, asi que hay que reconstruir la grilla. La regla: una fila
 * cierra cuando aparecen exactamente `columnas` numeros seguidos y lo que viene
 * despues NO es otro numero.
 *
 * Esa mirada hacia adelante es la que permite tres cosas que un tokenizador
 * ingenuo rompe:
 *  - nombres con digitos      ("Hospital 21 de Mayo (Taltal)"),
 *  - nombres con guion        ("Valparaiso - San Antonio"),
 *  - celdas vacias como "-".
 *
 * @param {string} cuerpo
 * @param {number} columnas
 * @returns {Array<{etiqueta: string, valores: Array<number|null>}>}
 */
function filas(cuerpo, columnas) {
  const tokens = cuerpo.split(/\s+/).filter(Boolean);
  const salida = [];
  let etiqueta = [];

  for (let i = 0; i < tokens.length; ) {
    const ventana = tokens.slice(i, i + columnas);
    const siguiente = tokens[i + columnas];
    const cierraFila =
      etiqueta.length > 0 &&
      ventana.length === columnas &&
      ventana.every((t) => ES_NUMERO.test(t)) &&
      (siguiente === undefined || !ES_NUMERO.test(siguiente));

    if (cierraFila) {
      salida.push({
        etiqueta: etiqueta.join(' ').replace(/\s+/g, ' ').trim(),
        valores: ventana.map(numero),
      });
      etiqueta = [];
      i += columnas;
      continue;
    }

    etiqueta.push(tokens[i]);
    i += 1;
  }

  if (etiqueta.length > 0) {
    throw new Error(`La tabla termina con texto sin fila: "${etiqueta.join(' ').slice(0, 60)}"`);
  }
  return salida;
}

/** Igual que `filas`, pero descarta la fila de totales y la devuelve aparte. */
function filasConTotal(cuerpo, columnas, etiquetasTotal = ['Total', 'Total general', 'Total General']) {
  const todas = filas(cuerpo, columnas);
  const idx = todas.findIndex((f) => etiquetasTotal.includes(f.etiqueta));
  if (idx === -1) throw new Error('No se encontro la fila de totales');
  return { detalle: todas.filter((_, i) => i !== idx), total: todas[idx] };
}

/** Verifica que el detalle sume el total declarado por el propio informe. */
function verificarSuma(detalle, total, indice, nombre) {
  const suma = detalle.reduce((acc, f) => acc + (f.valores[indice] ?? 0), 0);
  if (suma !== total) {
    throw new Error(`${nombre}: el detalle suma ${suma} pero el informe declara ${total}`);
  }
}

// -- Extraccion ---------------------------------------------------------------

const texto = textoDePdf(PDF);
const sha256 = createHash('sha256').update(readFileSync(PDF)).digest('hex');

// `node scripts/extraer-glosa.mjs --texto` vuelca el texto plano del informe.
// Sirve para auditar una cifra contra el original sin abrir el PDF y para
// diagnosticar cuando el MINSAL cambia el formato del documento.
if (process.argv.includes('--texto')) {
  const destino = join(SALIDA, 'glosa-texto-plano.txt');
  writeFileSync(destino, texto, 'utf8');
  console.log(`Texto plano escrito en ${destino} (${texto.length} caracteres)`);
  process.exit(0);
}

/** Cada JSON lleva su propia procedencia; ningun consumidor puede perderla. */
function conProcedencia(tabla, descripcion, datos) {
  return { fuente: { ...FUENTE, tabla, descripcion, sha256Pdf: sha256 }, datos };
}

const salidas = new Map();

// Tabla 12 - Consultas Nueva Especialidad por Servicio de Salud.
{
  const cuerpo = cuerpoTabla(texto, 12, 'Mediana días espera');
  const { detalle, total } = filasConTotal(cuerpo, 5);
  verificarSuma(detalle, total.valores[0], 0, 'Tabla 12');

  salidas.set(
    'espera-cne-servicio.json',
    conProcedencia(12, 'Lista de espera de consulta nueva de especialidad por Servicio de Salud', {
      total: {
        registros: total.valores[0],
        personas: total.valores[1],
        promedioDias: total.valores[3],
        medianaDias: total.valores[4],
      },
      servicios: detalle.map((f) => ({
        servicio: f.etiqueta,
        registros: f.valores[0],
        personas: f.valores[1],
        razonRegistrosPersona: f.valores[2],
        promedioDias: f.valores[3],
        medianaDias: f.valores[4],
      })),
    }),
  );
}

// Tabla 15 y 16 - Demanda por especialidad.
for (const [tabla, fin, archivo, clave, descripcion] of [
  [15, 'N° de registros', 'especialidades-cne-medica.json', 'especialidad', 'Registros en espera de CNE medica por especialidad'],
  [16, 'N° de interconsultas', 'especialidades-cne-odontologica.json', 'especialidad', 'Registros en espera de CNE odontologica por especialidad'],
]) {
  const cuerpo = cuerpoTabla(texto, tabla, fin)
    // El salto de pagina intercala el pie de pagina en medio de la tabla.
    .replace(/Ministerio de Salud Informe Glosa 06 Primer Trimestre 2026\s+\d+/g, ' ');

  const { detalle, total } = filasConTotal(cuerpo, 1, ['Total CNE Médica', 'Total CNE Odontología']);
  verificarSuma(detalle, total.valores[0], 0, `Tabla ${tabla}`);

  salidas.set(
    archivo,
    conProcedencia(tabla, descripcion, {
      total: total.valores[0],
      especialidades: detalle.map((f) => ({ [clave]: f.etiqueta, registros: f.valores[0] })),
    }),
  );
}

// Tabla 17 - Antiguedad de la espera por Servicio de Salud.
{
  const cuerpo = cuerpoTabla(texto, 17, 'Mediana de días de Espera');
  // 7 tramos de antiguedad + total + promedio + mediana.
  const { detalle, total } = filasConTotal(cuerpo, 10);
  verificarSuma(detalle, total.valores[7], 7, 'Tabla 17');

  const tramos = ['menos3m', 'de3a6m', 'de6a12m', 'de12a18m', 'de18a24m', 'de24a36m', 'mas3a'];
  const aFila = (f) => ({
    ...Object.fromEntries(tramos.map((t, i) => [t, f.valores[i]])),
    total: f.valores[7],
    promedioDias: f.valores[8],
    medianaDias: f.valores[9],
  });

  salidas.set(
    'antiguedad-espera-cne.json',
    conProcedencia(17, 'Registros en espera de CNE por tramo de antiguedad y Servicio de Salud', {
      tramos,
      total: aFila(total),
      servicios: detalle.map((f) => ({ servicio: f.etiqueta, ...aFila(f) })),
    }),
  );
}

// Tabla 18 - Intervenciones quirurgicas por Servicio de Salud.
{
  const cuerpo = cuerpoTabla(texto, 18, 'Mediana Días espera');
  const { detalle, total } = filasConTotal(cuerpo, 5);
  verificarSuma(detalle, total.valores[0], 0, 'Tabla 18');

  salidas.set(
    'espera-iq-servicio.json',
    conProcedencia(18, 'Lista de espera de intervencion quirurgica por Servicio de Salud', {
      total: {
        registros: total.valores[0],
        personas: total.valores[1],
        promedioDias: total.valores[3],
        medianaDias: total.valores[4],
      },
      servicios: detalle.map((f) => ({
        servicio: f.etiqueta,
        registros: f.valores[0],
        personas: f.valores[1],
        razonRegistrosPersona: f.valores[2],
        promedioDias: f.valores[3],
        medianaDias: f.valores[4],
      })),
    }),
  );
}

// Tabla 21 - Intervenciones quirurgicas por especialidad.
{
  const cuerpo = cuerpoTabla(texto, 21, 'N° Personas');
  const { detalle, total } = filasConTotal(cuerpo, 2);
  verificarSuma(detalle, total.valores[0], 0, 'Tabla 21');

  salidas.set(
    'especialidades-iq.json',
    conProcedencia(21, 'Registros y personas en espera de IQ por especialidad', {
      total: { registros: total.valores[0], personas: total.valores[1] },
      especialidades: detalle.map((f) => ({
        especialidad: f.etiqueta,
        registros: f.valores[0],
        personas: f.valores[1],
      })),
    }),
  );
}

// Tabla 24 - Egresos de lista de espera por causal.
// Estructura distinta: cada fila abre con un codigo numerico.
{
  const cuerpo = cuerpoTabla(texto, 24, 'N° Personas').replace(
    /Ministerio de Salud Informe Glosa 06 Primer Trimestre 2026\s+\d+/g,
    ' ',
  );

  const causales = [];
  const patron = /(\d{1,2})\s+([^\d]+?)\s+((?:[\d.]+|-)(?:\s+(?:[\d.]+|-)){5})(?=\s+(?:\d{1,2}\s+[A-ZÁÉÍÓÚÑ]|Total))/g;
  for (const m of cuerpo.matchAll(patron)) {
    const v = m[3].split(/\s+/).map(numero);
    causales.push({
      codigo: Number(m[1]),
      causal: m[2].replace(/\s+/g, ' ').trim(),
      cneRegistros: v[0],
      cnePersonas: v[1],
      iqRegistros: v[2],
      iqPersonas: v[3],
      totalRegistros: v[4],
      totalPersonas: v[5],
    });
  }
  if (causales.length < 18) throw new Error(`Tabla 24: solo se leyeron ${causales.length} causales`);

  const totalTexto = cuerpo.slice(cuerpo.lastIndexOf('Total'));
  const totales = (totalTexto.match(/[\d.]+/g) ?? []).slice(0, 6).map(numero);
  verificarSuma(
    causales.map((c) => ({ valores: [c.totalRegistros] })),
    totales[4],
    0,
    'Tabla 24',
  );

  salidas.set(
    'egresos-causal.json',
    conProcedencia(24, 'Registros y personas egresadas de lista de espera por causal', {
      total: { registros: totales[4], personas: totales[5] },
      causales,
    }),
  );
}

// Tabla 28 - Establecimientos reales con percentiles de espera (Antofagasta).
{
  const cuerpo = cuerpoTabla(texto, 28, 'p90 de días de espera');
  const { detalle, total } = filasConTotal(cuerpo, 5);
  verificarSuma(detalle, total.valores[0], 0, 'Tabla 28');

  salidas.set(
    'establecimientos-antofagasta.json',
    conProcedencia(28, 'Registros y percentiles de dias de espera por establecimiento, Region de Antofagasta', {
      total: {
        registros: total.valores[0],
        promedioDias: total.valores[1],
        p10: total.valores[2],
        medianaDias: total.valores[3],
        p90: total.valores[4],
      },
      establecimientos: detalle.map((f) => ({
        establecimiento: f.etiqueta,
        registros: f.valores[0],
        promedioDias: f.valores[1],
        p10: f.valores[2],
        medianaDias: f.valores[3],
        p90: f.valores[4],
      })),
    }),
  );
}

// Tabla 32 y 33 - Suspension de cirugias electivas. Esta es la oferta perdida
// que el sistema intenta recuperar, y es la unica cifra del informe que mide
// capacidad desaprovechada en vez de demanda acumulada.
{
  const cuerpo = cuerpoTabla(texto, 32, '% de Suspensiones');
  const { detalle, total } = filasConTotal(cuerpo, 3);
  verificarSuma(detalle, total.valores[0], 0, 'Tabla 32 (programadas)');
  verificarSuma(detalle, total.valores[1], 1, 'Tabla 32 (suspendidas)');

  const causales = filas(cuerpoTabla(texto, 33, 'Total'), 1);
  const totalCausales = causales.find((f) => f.etiqueta === 'Total');
  const detalleCausales = causales.filter((f) => f.etiqueta !== 'Total');

  salidas.set(
    'suspension-cirugias.json',
    conProcedencia(32, 'Suspension de cirugias mayores electivas por Servicio de Salud y por causal', {
      total: {
        programadas: total.valores[0],
        suspendidas: total.valores[1],
        porcentaje: total.valores[2],
      },
      servicios: detalle.map((f) => ({
        servicio: f.etiqueta,
        programadas: f.valores[0],
        suspendidas: f.valores[1],
        porcentaje: f.valores[2],
      })),
      causales: {
        // El informe advierte que 32 y 33 difieren por validacion en curso.
        total: totalCausales?.valores[0] ?? null,
        detalle: detalleCausales.map((f) => ({ causa: f.etiqueta, suspensiones: f.valores[0] })),
      },
    }),
  );
}

// -- Escritura ----------------------------------------------------------------

for (const [archivo, contenido] of salidas) {
  writeFileSync(join(SALIDA, archivo), `${JSON.stringify(contenido, null, 2)}\n`, 'utf8');
  const n = contenido.datos.servicios?.length ?? contenido.datos.especialidades?.length ??
    contenido.datos.causales?.length ?? contenido.datos.establecimientos?.length ?? 0;
  console.log(`  ${archivo.padEnd(38)} ${String(n).padStart(3)} filas`);
}

writeFileSync(
  join(SALIDA, 'procedencia.json'),
  `${JSON.stringify({ ...FUENTE, sha256Pdf: sha256, extraidoPor: 'scripts/extraer-glosa.mjs', archivos: [...salidas.keys()] }, null, 2)}\n`,
  'utf8',
);

console.log(`\n  PDF sha256: ${sha256}`);
console.log(`  ${salidas.size + 1} archivos escritos en datos/procesados/`);
