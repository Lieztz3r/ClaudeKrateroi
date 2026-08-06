/**
 * Pruebas del panel que no necesitan navegador.
 *
 * El panel repinta entero con cada evento del servidor: `pintar()` vacia
 * `#principal` y vuelve a llamar al `render` de la vista activa. Una vista que
 * pide sus datos dentro de `render` queda atrapada — se borra, muestra
 * "cargando", y cuando la respuesta llega ya viene el siguiente evento.
 *
 * Eso ya se manifesto una vez en produccion: el resultado de la auditoria de
 * equidad aparecia un segundo y desaparecia. La causa era la misma que aqui se
 * fija, y por eso conviene tenerla anclada y no solo corregida.
 *
 * `recurso()` no toca el DOM, asi que su comportamiento —incluida la carrera
 * entre respuestas— se puede comprobar en Node.
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import { recurso } from '../web/js/ui.js';

const luego = (ms, valor) => new Promise((r) => setTimeout(() => r(valor), ms));

test('antes de la primera carga no hay nada que pintar', () => {
  const r = recurso(async () => 'algo');
  assert.equal(r.listo, false);
  assert.equal(r.valor, null);
});

test('lo cargado sobrevive para el repintado siguiente', async () => {
  const r = recurso(async () => ({ tickets: 3 }));

  await r.refrescar();

  assert.equal(r.listo, true, 'el repintado tiene que encontrar algo que pintar sin esperar a la red');
  assert.deepEqual(r.valor, { tickets: 3 });
});

test('la respuesta que llega tarde no pisa a la que llego despues', async () => {
  // El caso real: alguien cambia el filtro mientras la consulta anterior sigue
  // en vuelo. Si la vieja responde ultima y se pinta, la vista termina
  // mostrando el resultado de un filtro que ya nadie tiene puesto.
  const demoras = [60, 5];
  let i = 0;
  const r = recurso(async (etiqueta) => luego(demoras[i++], etiqueta));

  const vieja = r.refrescar('filtro-viejo');
  const nueva = r.refrescar('filtro-nuevo');

  assert.equal(await nueva, 'filtro-nuevo', 'la consulta vigente si pinta');
  assert.equal(await vieja, null, 'la adelantada devuelve null para que quien llama no pinte');
  assert.equal(r.valor, 'filtro-nuevo', 'y el valor guardado es el de la consulta vigente');
});

test('un fallo no borra lo que ya se habia cargado', async () => {
  let fallar = false;
  const r = recurso(async () => {
    if (fallar) throw new Error('sin red');
    return 'contenido bueno';
  });

  await r.refrescar();
  fallar = true;
  await assert.rejects(() => r.refrescar(), /sin red/);

  // Un corte de red deja la pantalla desactualizada, no en blanco. Borrar los
  // tickets que alguien esta leyendo es peor que mostrarlos un momento viejos.
  assert.equal(r.valor, 'contenido bueno');
  assert.equal(r.listo, true);
});
