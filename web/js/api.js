/**
 * Cliente HTTP y canal de tiempo real.
 *
 * Dos cosas viven aqui y en ningun otro lugar del panel: como se llama al
 * backend y quien dice ser quien llama. Que la identidad del funcionario viaje
 * en una sola cabecera, puesta en un solo sitio, es lo que permite que la
 * auditoria del backend registre siempre un responsable.
 */

/** Persona que opera. La fija el panel al elegir perfil. */
let funcionarioActual = null;

export const fijarFuncionario = (id) => {
  funcionarioActual = id ?? null;
  try {
    if (id) localStorage.setItem('dle-funcionario', id);
  } catch {
    /* almacenamiento no disponible: se sigue sin recordar el perfil */
  }
};

export const funcionarioGuardado = () => {
  try {
    return localStorage.getItem('dle-funcionario');
  } catch {
    return null;
  }
};

export const funcionarioActivo = () => funcionarioActual;

/**
 * Error de API con el codigo estable que devuelve el backend.
 * El panel decide que hacer mirando `codigo`, nunca el texto.
 */
export class ErrorApi extends Error {
  constructor(codigo, mensaje, http) {
    super(mensaje || codigo);
    this.codigo = codigo;
    this.http = http;
  }
}

/**
 * Llama a la API.
 *
 * @param {string} ruta
 * @param {object} [cuerpo]  Si se pasa, la peticion es POST
 * @returns {Promise<object>}
 */
export async function api(ruta, cuerpo) {
  const cabeceras = {};
  if (funcionarioActual) cabeceras['x-funcionario-id'] = funcionarioActual;

  const opciones =
    cuerpo === undefined
      ? { method: 'GET', headers: cabeceras }
      : { method: 'POST', headers: { ...cabeceras, 'content-type': 'application/json' }, body: JSON.stringify(cuerpo) };

  const res = await fetch(ruta, opciones);
  let datos = null;
  try {
    datos = await res.json();
  } catch {
    datos = null;
  }

  if (!res.ok) {
    throw new ErrorApi(datos?.error ?? 'ERROR_HTTP', datos?.mensaje ?? `HTTP ${res.status}`, res.status);
  }
  return datos;
}

/**
 * Abre el canal de eventos del servidor.
 *
 * Es lo que convierte el panel de "lo que vi cuando cargue" a "lo que esta
 * pasando". Importa con mas de una persona operando: sin esto, la segunda ve
 * una bolsa que ya no existe y trabaja sobre un cupo que otro tomo.
 *
 * Reconecta sola: EventSource reintenta, y si el navegador se rinde se vuelve a
 * crear. Un panel que se queda mudo sin avisar es peor que uno que sondea.
 *
 * @param {(evento: object) => void} alRecibir
 * @param {(vivo: boolean) => void} alCambiarConexion
 */
export function conectarEventos(alRecibir, alCambiarConexion) {
  let fuente = null;
  let reintento = null;

  const abrir = () => {
    try {
      fuente = new EventSource('/api/eventos');
    } catch {
      return programarReintento();
    }

    fuente.onopen = () => alCambiarConexion(true);

    fuente.onmessage = (ev) => {
      try {
        alRecibir(JSON.parse(ev.data));
      } catch {
        /* un evento ilegible no puede romper el panel */
      }
    };

    // Los eventos con nombre no llegan por onmessage; se escuchan por tipo.
    for (const tipo of TIPOS) {
      fuente.addEventListener(tipo, (ev) => {
        try {
          alRecibir(JSON.parse(ev.data));
        } catch {
          /* idem */
        }
      });
    }

    fuente.onerror = () => {
      alCambiarConexion(false);
      if (fuente.readyState === EventSource.CLOSED) {
        fuente.close();
        programarReintento();
      }
    };
    return undefined;
  };

  const programarReintento = () => {
    clearTimeout(reintento);
    reintento = setTimeout(abrir, 5000);
  };

  abrir();
  return () => {
    clearTimeout(reintento);
    fuente?.close();
  };
}

/** Tipos que emite el backend. Agregar uno aqui basta para que llegue al panel. */
export const TIPOS = [
  'RONDA_REINICIADA',
  'CUPO_EN_BOLSA',
  'COMPUERTA_ABIERTA',
  'PROPUESTA_RECHAZADA',
  'OFERTA_EMITIDA',
  'CUPO_CONFIRMADO',
  'OFERTA_NO_PROSPERA',
  'EQUIDAD_AUDITADA',
  'TICKET_TOMADO',
  'TICKET_LIBERADO',
];
