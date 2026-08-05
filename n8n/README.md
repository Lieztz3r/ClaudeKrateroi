# Agente de vigilancia en n8n

El panel es reactivo: alguien tiene que estar mirandolo. Una bolsa de cupos no
espera — un cupo liberado a las 19:00 de un viernes, si nadie lo mira, se pierde.

Este flujo cierra ese hueco. Cada 5 minutos revisa la bolsa, clasifica lo que
encuentra en tickets, empuja solo lo que es legitimo automatizar y avisa cuando
hace falta una persona.

## El limite, que es lo importante

```
detectar  →  clasificar  →  priorizar  →  empujar hasta la compuerta  │  AUTORIZAR
        el agente de n8n hace todo esto                               │  una persona
```

**No existe ninguna ruta que apruebe.** No es que el flujo "decida no usarla":
`src/api/vigilancia.mjs` no exporta nada que resuelva una aprobacion, y el
endpoint `POST /api/vigilancia/barrer` se detiene en cuanto abre una
autorizacion pendiente. Cruzar esa linea chocaria con el derecho a no ser objeto
de decisiones automatizadas que la Ley 21.719 reconoce desde el 01-12-2026.

## Tickets que genera

| Tipo | Severidad | ¿Automatizable? |
|---|---|---|
| `CUPO_SIN_PROCESAR` | CRITICO / ALTO | Si — lo barre hasta la compuerta |
| `AUTORIZACION_PENDIENTE` | CRITICO | **No** — avisa a una persona |
| `OFERTA_ABIERTA` | ALTO | No — espera al paciente |
| `CAPACIDAD_PERDIDA_POR_AVISO_TARDIO` | MEDIO | No — alimenta el caso de confirmacion anticipada |
| `COMPLETITUD_BAJA` | MEDIO | No — tarea a la red emisora, nunca al paciente |
| `EQUIDAD_REGRESIVA` | CRITICO | No — escala a comite, no se matiza |

## Levantarlo

Usa la instancia que ya existe en `Desktop\VSC\n8n-local`, no una nueva:

```bash
npm run n8n:levantar          # docker compose de n8n-local
npm run panel                 # el dashboard, en otra terminal
```

Luego en `http://localhost:5678`: **Workflows → Import from File →**
`n8n/flujo-vigia-cupos.json` → activar.

## Por que `host.docker.internal`

n8n corre en un contenedor y el panel en el host. Desde dentro del contenedor,
`localhost` es el propio contenedor, no tu maquina. Por eso los nodos HTTP
apuntan a `http://host.docker.internal:8080`.

## Datos personales

El nodo de aviso arma el mensaje solo con codigos internos y el motivo. No
incluye nombre, RUT ni telefono de nadie: es la misma minimizacion que se aplica
al contexto que recibe el modelo.
