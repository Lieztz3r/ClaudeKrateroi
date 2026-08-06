/**
 * Azar reproducible.
 *
 * Toda la simulacion —cohorte, agenda y cupos— sale de aqui. La misma semilla
 * produce el mismo escenario, siempre, en cualquier maquina. No es una comodidad
 * de desarrollo: una demo que cambia de resultado entre dos ejecuciones no se
 * puede auditar, y una auditoria que no se puede reproducir no es una auditoria.
 */

/** PRNG determinista (mulberry32). */
export function generador(semilla) {
  let s = semilla >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Elige un elemento con probabilidad proporcional a `peso`. */
export function elegirPonderado(items, peso, azar) {
  const total = items.reduce((a, it) => a + peso(it), 0);
  let r = azar() * total;
  for (const it of items) {
    r -= peso(it);
    if (r <= 0) return it;
  }
  return items.at(-1);
}
