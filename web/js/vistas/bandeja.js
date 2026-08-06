/**
 * Bandejas: a quien le toca cada ticket, y quien lo esta mirando ahora.
 *
 * Esta vista existe porque el panel era reactivo y anonimo: mostraba una bolsa
 * que todos podian ver y que, por lo mismo, no era responsabilidad de nadie. El
 * agente de n8n reparte cada ticket al Servicio de Salud que corresponde; aqui
 * esa asignacion se hace visible y se puede tomar.
 *
 * Tomar un ticket NO autoriza nada. Reserva el caso —para que dos personas no
 * trabajen el mismo— y nada mas. La compuerta humana sigue igual de cerrada
 * despues de tomarlo: hay que ir a Operación y decidir.
 */

import { api, funcionarioActivo } from '../api.js';
import { $, $$, anunciar, aviso, badge, card, esc, icono, kpi, n, recurso, vacio } from '../ui.js';

/**
 * La vigilancia, guardada fuera del DOM.
 *
 * Es la vista desde la que se opera, y la que mas sufria el repintado: cada
 * evento del servidor la devolvia a "Consultando la vigilancia…" y disparaba
 * otra peticion. Durante una ronda del agente eso es un parpadeo constante
 * justo encima de los tickets que alguien esta leyendo.
 */
const vigilancia = recurso(() => api('/api/vigilancia'));

const TONO = { CRITICO: 'destructive', ALTO: 'warning', MEDIO: 'secondary', INFO: 'outline' };

const TITULOS = {
  CUPO_SIN_PROCESAR: 'Cupo sin procesar',
  AUTORIZACION_PENDIENTE: 'Autorización pendiente',
  OFERTA_ABIERTA: 'Oferta esperando respuesta',
  CAPACIDAD_PERDIDA_POR_AVISO_TARDIO: 'Capacidad perdida por aviso tardío',
  COMPLETITUD_BAJA: 'Red emisora con baja completitud',
  EQUIDAD_REGRESIVA: 'Veredicto de equidad regresivo',
};

export async function render(e, c, ctx) {
  c.innerHTML = `
    <div class="vista">
      <header class="vista-cabecera">
        <div>
          <h1>Bandejas de la red</h1>
          <p>El agente de vigilancia reparte cada ticket al Servicio que corresponde y avisa a quien
          le toca. Lo que <b>no</b> puede hacer es cruzarlo por ti.</p>
        </div>
        <button type="button" class="btn btn-outline btn-sm" id="btnRefrescar">${icono('pulso')} Actualizar</button>
      </header>
      <div id="contenidoBandeja">
        ${vigilancia.listo ? '' : '<p class="vacio">Consultando la vigilancia…</p>'}
      </div>
    </div>`;

  $('#btnRefrescar').onclick = () => render(e, c, ctx);

  // Lo ya conocido se pinta al instante; la consulta nueva lo reemplaza cuando
  // llega. Quien esta leyendo un ticket no lo pierde de vista a media lectura.
  if (vigilancia.listo) pintar(vigilancia.valor, e, ctx);

  await cargar(e, ctx);
}

async function cargar(e, ctx) {
  const destino = $('#contenidoBandeja');
  if (!destino) return;

  let datos;
  try {
    datos = await vigilancia.refrescar();
    if (datos === null) return; // otra consulta la adelanto
  } catch (error) {
    // Con datos previos en pantalla el fallo se anuncia y no se destruye la
    // vista: borrar los tickets por un corte de red es peor que mostrarlos
    // un momento desactualizados.
    const mensaje = `No se pudo leer la vigilancia: ${esc(error.mensaje ?? error.message)}`;
    if (vigilancia.listo) anunciar(mensaje);
    else {
      destino.innerHTML = `<div class="alerta alerta-destructive"><span class="icono">${icono('alerta')}</span>
        <div><strong>No se pudo leer la vigilancia</strong><p>${esc(error.mensaje ?? error.message)}</p></div></div>`;
    }
    return;
  }

  pintar(datos, e, ctx);
}

function pintar(datos, e, ctx) {
  const destino = $('#contenidoBandeja');
  if (!destino) return;

  const yo = funcionarioActivo();
  const mios = datos.tickets.filter((t) => t.asignadoA?.id === yo || t.tomadoPor === yo);
  const otros = datos.tickets.filter((t) => !mios.includes(t));

  destino.innerHTML = `
    <div class="kpis">
      ${kpi(n(mios.length), 'En mi bandeja', 'asignados a mi perfil', mios.length > 0)}
      ${kpi(n(datos.resumen.criticos), 'Críticos en la red', 'la ventana se cierra antes')}
      ${kpi(n(datos.resumen.requierenPersona), 'Requieren una persona', 'ningún proceso puede resolverlos')}
      ${kpi(n(datos.resumen.sinTomar), 'Sin dueño', `${n(datos.resumen.porEscalar)} para escalar`)}
    </div>

    <div class="rejilla g2">
      <div style="display:flex;flex-direction:column;gap:1.25rem">
        ${card(
          'Mi bandeja',
          mios.length
            ? `<div style="display:flex;flex-direction:column;gap:.75rem">${mios.map((t) => ficha(t, true)).join('')}</div>`
            : vacio('Bandeja al día', 'No tienes tickets asignados. El agente te avisará en cuanto se libere un cupo de tu Servicio.'),
          { icono: 'bandeja' },
        )}
      </div>

      <div style="display:flex;flex-direction:column;gap:1.25rem">
        ${card(
          'Reparto del equipo',
          `<div class="tabla-envoltorio"><table>
            <thead><tr><th>Persona</th><th>Servicios</th><th class="num">Asignados</th><th class="num">Tomados</th><th class="num">Críticos</th></tr></thead>
            <tbody>${datos.bandejas
              .map(
                (b) => `<tr>
                  <td>${esc(b.nombre)}${b.id === yo ? ' ' + badge('tú', 'ok') : ''}</td>
                  <td class="apagado" style="font-size:.75rem">${esc(b.serviciosSalud.length > 2 ? `${b.serviciosSalud.length} servicios` : b.serviciosSalud.join(', '))}</td>
                  <td class="num">${n(b.asignados)}</td>
                  <td class="num">${n(b.tomados)}</td>
                  <td class="num ${b.criticos ? 't-error' : ''}">${n(b.criticos)}</td>
                </tr>`,
              )
              .join('')}</tbody>
          </table></div>
          <p class="nota">El reparto es determinista: primero por Servicio de Salud, después por carga,
          y el empate lo decide el identificador del ticket. El mismo caso cae siempre en la misma
          persona mientras la carga no cambie, así que el agente no lo reasigna de un barrido a otro.</p>`,
          { icono: 'personas' },
        )}

        ${card(
          'Resto de la red',
          otros.length
            ? `<div style="display:flex;flex-direction:column;gap:.75rem">${otros.slice(0, 12).map((t) => ficha(t, false)).join('')}</div>`
            : '<p class="vacio">Nada más abierto en la red.</p>',
          { icono: 'panorama' },
        )}
      </div>
    </div>

    <p class="fuente">Generado ${esc(new Date(datos.generadoEn).toLocaleString('es-CL'))} ·
    ${n(datos.resumen.automatizables)} de ${n(datos.resumen.total)} tickets son automatizables;
    el resto exige una persona. <b>No existe ninguna ruta que apruebe</b>: ni en el panel, ni en el
    flujo de n8n, ni en la API.</p>`;

  conectarAcciones(destino, e, ctx);
}

/** Una tarjeta de ticket. */
function ficha(t, propio) {
  const escalado = t.debeEscalar;
  return `
    <article class="card ${escalado ? 'alerta' : ''}" data-ticket="${esc(t.id)}">
      <div class="contenido" style="gap:.625rem">
        <div class="filas">
          ${badge(t.severidad, TONO[t.severidad] ?? 'secondary')}
          <strong style="font-size:.875rem">${esc(TITULOS[t.tipo] ?? t.tipo)}</strong>
          ${t.cupoId ? `<span class="mono apagado" style="font-size:.75rem">${esc(t.cupoId)}</span>` : ''}
          <span style="margin-left:auto">${
            t.accionAutomatizable ? badge('automatizable', 'ok') : badge('requiere persona', 'warning')
          }</span>
        </div>

        <p style="font-size:.8125rem;line-height:1.5">${esc(t.detalle)}</p>

        <div class="filas apagado" style="font-size:.6875rem">
          ${t.asignadoA ? `<span class="apagado">${icono('personas')} ${esc(t.asignadoA.nombre)}</span>` : ''}
          ${t.tomadoPor ? badge('en trabajo', 'secondary') : `<span class="apagado">sin tomar hace ${n(t.minutosSinTomar)} min</span>`}
          ${escalado ? badge('escalar a jefatura', 'destructive') : ''}
        </div>

        ${
          propio
            ? `<div class="filas">
                ${
                  t.tomadoPor === null
                    ? `<button type="button" class="btn btn-outline btn-sm" data-tomar="${esc(t.id)}">${icono('mano')} Tomar</button>`
                    : `<button type="button" class="btn btn-ghost btn-sm" data-soltar="${esc(t.id)}">Soltar</button>`
                }
                ${
                  t.tipo === 'AUTORIZACION_PENDIENTE'
                    ? `<button type="button" class="btn btn-sm" data-ir="operacion">${icono('flecha')} Ir a la compuerta</button>`
                    : ''
                }
                ${
                  t.tipo === 'CUPO_SIN_PROCESAR'
                    ? `<button type="button" class="btn btn-sm" data-procesar="${esc(t.cupoId)}">${icono('flecha')} Procesar ahora</button>`
                    : ''
                }
                ${
                  t.tipo === 'EQUIDAD_REGRESIVA' || t.tipo === 'COMPLETITUD_BAJA'
                    ? `<button type="button" class="btn btn-outline btn-sm" data-ir="equidad">Ver equidad</button>`
                    : ''
                }
              </div>`
            : ''
        }
      </div>
    </article>`;
}

function conectarAcciones(raiz, e, ctx) {
  for (const b of $$('[data-tomar]', raiz)) {
    b.onclick = async () => {
      b.disabled = true;
      try {
        await api('/api/bandeja/tomar', { ticketId: b.dataset.tomar, funcionario: funcionarioActivo() });
        aviso('ok', 'Ticket tomado', 'Queda reservado a tu nombre. Tomarlo no autoriza nada.');
        anunciar('Ticket tomado');
        await cargar(e, ctx);
      } catch (error) {
        aviso('error', 'No se pudo tomar el ticket', error.codigo === 'TICKET_YA_TOMADO' ? 'Otra persona lo tomó primero.' : (error.mensaje ?? error.message));
        b.disabled = false;
      }
    };
  }

  for (const b of $$('[data-soltar]', raiz)) {
    b.onclick = async () => {
      b.disabled = true;
      try {
        await api('/api/bandeja/soltar', { ticketId: b.dataset.soltar, funcionario: funcionarioActivo() });
        aviso('info', 'Ticket liberado', 'Vuelve a la bolsa común del Servicio.');
        await cargar(e, ctx);
      } catch (error) {
        aviso('error', 'No se pudo liberar', error.mensaje ?? error.message);
        b.disabled = false;
      }
    };
  }

  for (const b of $$('[data-ir]', raiz)) b.onclick = () => ctx.ir(b.dataset.ir);

  for (const b of $$('[data-procesar]', raiz)) {
    b.onclick = async () => {
      b.disabled = true;
      try {
        const r = await api('/api/procesar', { cupoId: b.dataset.procesar });
        if (r.resultado === 'ESPERANDO_AUTORIZACION_HUMANA') {
          aviso('aviso', 'Compuerta abierta', 'El motor propuso un candidato. Requiere tu autorización en Operación.');
          ctx.repintar(r.estado);
          ctx.ir('operacion');
          return;
        }
        aviso('info', `Cupo ${b.dataset.procesar}: ${r.resultado}`, 'Sin candidatos o sin ventana útil para reasignar.');
        ctx.repintar(r.estado);
        await cargar(e, ctx);
      } catch (error) {
        aviso('error', 'No se pudo procesar', error.mensaje ?? error.message);
        b.disabled = false;
      }
    };
  }
}
