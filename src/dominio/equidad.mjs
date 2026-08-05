/**
 * Auditoria de equidad territorial.
 *
 * Un motor de asignacion puede ser regresivo sin contener una sola variable
 * territorial. Eso es lo incomodo del asunto: se puede auditar el modelo
 * variable por variable, no encontrar nada, y estar repartiendo peor a quien
 * ya estaba peor.
 *
 * La unica forma de detectarlo es no auditar el modelo sino el RESULTADO,
 * cruzado contra un indicador territorial publicado que el modelo nunca vio.
 * Aqui ese indicador es la mediana oficial de espera por establecimiento
 * (Tabla 28 del informe Glosa 06), que existe solo para la Region de
 * Antofagasta y es la razon de que el escenario se situe ahi.
 *
 * Esta auditoria no bloquea nada. Publica.
 */

import { establecimientos } from '../datos/fuentes.mjs';

/**
 * Correlacion de Spearman entre dos series. Se usa rangos y no valores porque
 * la pregunta no es "cuanto" sino "en que direccion": ¿los establecimientos con
 * peor mediana oficial reciben mas o menos cupos de los que les tocarian?
 */
function spearman(xs, ys) {
  const n = xs.length;
  if (n < 3) return null;

  const rangos = (v) => {
    const idx = v.map((valor, i) => ({ valor, i })).sort((a, b) => a.valor - b.valor);
    const r = new Array(n);
    for (let i = 0; i < n; ) {
      let j = i;
      while (j + 1 < n && idx[j + 1].valor === idx[i].valor) j += 1;
      const promedio = (i + j) / 2 + 1;
      for (let k = i; k <= j; k += 1) r[idx[k].i] = promedio;
      i = j + 1;
    }
    return r;
  };

  const rx = rangos(xs);
  const ry = rangos(ys);
  const suma = rx.reduce((acc, v, i) => acc + (v - ry[i]) ** 2, 0);
  return Number((1 - (6 * suma) / (n * (n * n - 1))).toFixed(3));
}

/**
 * Audita una ronda de asignaciones.
 *
 * @param {object} params
 * @param {Array<object>} params.pacientes    Cohorte completa de la ronda
 * @param {Array<string>} params.asignados    Ids de pacientes que recibieron cupo
 * @returns {object}
 */
export function auditar({ pacientes, asignados }) {
  const recibio = new Set(asignados);
  const oficiales = new Map(
    establecimientos().establecimientos.map((e) => [e.establecimiento, e]),
  );

  const porEstablecimiento = new Map();
  for (const p of pacientes) {
    const actual = porEstablecimiento.get(p.establecimientoOrigen) ?? {
      establecimiento: p.establecimientoOrigen,
      medianaOficialDias: oficiales.get(p.establecimientoOrigen)?.medianaDias ?? null,
      enEspera: 0,
      asignados: 0,
      datasetCompleto: 0,
    };
    actual.enEspera += 1;
    if (recibio.has(p.id)) actual.asignados += 1;
    if (p.datasetCompleto) actual.datasetCompleto += 1;
    porEstablecimiento.set(p.establecimientoOrigen, actual);
  }

  const totalAsignados = asignados.length;
  const totalEspera = pacientes.length;

  const filas = [...porEstablecimiento.values()]
    .filter((f) => f.medianaOficialDias !== null && f.enEspera >= 3)
    .map((f) => {
      // Cupos que le tocarian si el reparto fuese estrictamente proporcional a
      // cuanta gente aporta a la espera.
      const esperado = (f.enEspera / totalEspera) * totalAsignados;
      return {
        ...f,
        tasaCompletitud: Number((f.datasetCompleto / f.enEspera).toFixed(2)),
        asignadosEsperados: Number(esperado.toFixed(2)),
        // Positivo = recibe mas de lo proporcional. Negativo = recibe menos.
        brecha: Number((f.asignados - esperado).toFixed(2)),
      };
    })
    .sort((a, b) => b.medianaOficialDias - a.medianaOficialDias);

  const correlacion = spearman(
    filas.map((f) => f.medianaOficialDias),
    filas.map((f) => f.brecha),
  );

  return {
    indicadorTerritorial: 'mediana oficial de dias de espera por establecimiento (Glosa 06, Tabla 28)',
    establecimientos: filas,
    correlacionMedianaVsBrecha: correlacion,
    veredicto: veredicto(correlacion),
    // Este es el indicador que se publica en vez de castigar al paciente.
    completitudPorEstablecimiento: filas
      .map((f) => ({ establecimiento: f.establecimiento, tasaCompletitud: f.tasaCompletitud, emitidas: f.enEspera }))
      .sort((a, b) => a.tasaCompletitud - b.tasaCompletitud),
  };
}

/**
 * Traduce la correlacion a lenguaje que un comite de etica pueda usar.
 *
 * Signo negativo significa: a peor mediana oficial, peor reparto. Eso es
 * regresivo y hay que corregir el mecanismo, no explicarlo.
 */
function veredicto(rho) {
  if (rho === null) return { nivel: 'INSUFICIENTE', texto: 'Muy pocos establecimientos para concluir.' };
  if (rho <= -0.4) {
    return {
      nivel: 'REGRESIVO',
      texto: `Correlacion ${rho}: los establecimientos con peor mediana oficial reciben sistematicamente menos cupos de los proporcionales. El mecanismo amplifica la desigualdad que dice combatir.`,
    };
  }
  if (rho >= 0.4) {
    return {
      nivel: 'PROGRESIVO',
      texto: `Correlacion ${rho}: los establecimientos con peor mediana oficial reciben mas cupos de los proporcionales.`,
    };
  }
  return {
    nivel: 'NEUTRO',
    texto: `Correlacion ${rho}: el reparto no muestra sesgo territorial sistematico frente a la mediana oficial.`,
  };
}
