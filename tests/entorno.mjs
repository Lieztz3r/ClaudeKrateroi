/**
 * Entorno de la suite de pruebas. Se precarga con `--import` antes que
 * cualquier archivo de prueba.
 *
 * Existe por un fallo concreto y facil de no ver: `src/config.mjs` carga el
 * `.env` del desarrollador. En cuanto alguien pone una clave real ahi, la suite
 * deja de correr en MOCK y empieza a hacer llamadas facturables — una por cada
 * turno de cada agente de cada prueba. Se descubre de una de dos formas: la
 * cuenta sin creditos hace fallar 40 pruebas por un motivo que no tiene nada
 * que ver con el codigo, o la cuenta CON creditos no falla nada y la factura
 * aparece a fin de mes.
 *
 * Las dos son malas. Aqui se corta de raiz:
 *
 *   · se ignora el `.env` local, para que la suite dependa solo de si misma;
 *   · se fuerza el modo MOCK, para que ninguna prueba toque la red.
 *
 * Se usa `??=`: una prueba que necesite otra cosa —`proveedores.test.mjs`
 * levanta un servidor falso y necesita `MODO_MOCK=false`— lo declara por su
 * cuenta antes de importar la configuracion, y esto no se lo pisa.
 */

process.env.ARCHIVO_ENV ??= 'no-existe.env';
process.env.MODO_MOCK ??= 'true';
