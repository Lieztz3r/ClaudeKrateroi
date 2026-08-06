# Agente de vigilancia en n8n

El panel es reactivo: alguien tiene que estar mirandolo. Una bolsa de cupos no
espera — un cupo liberado a las 19:00 de un viernes, si nadie lo mira, se pierde.

Y hay un problema anterior, mas aburrido y mas grave: una bolsa que **todos**
pueden ver no es responsabilidad de **nadie**.

Este flujo cierra los dos huecos. Detecta lo que aparece, lo clasifica en
tickets, **lo reparte a la persona que atiende ese Servicio de Salud**, barre
solo lo que es legitimo automatizar y avisa —a quien le toca, no a un canal
general— cuando hace falta una persona.

## El limite, que es lo importante

```
detectar → clasificar → priorizar → REPARTIR → empujar hasta la compuerta │ AUTORIZAR
                   el agente de n8n hace todo esto                        │ una persona
```

**No existe ninguna ruta que apruebe.** No es que el flujo "decida no usarla":
`src/api/vigilancia.mjs` y `src/api/bandejas.mjs` no exportan nada que resuelva
una aprobacion, y el endpoint `POST /api/vigilancia/barrer` se detiene en cuanto
abre una autorizacion pendiente. Cruzar esa linea chocaria con el derecho a no
ser objeto de decisiones automatizadas que la Ley 21.719 reconoce desde el
01-12-2026.

**Tomar un ticket tampoco autoriza.** Reserva el caso para que dos personas no
trabajen el mismo, y nada mas: el cupo no se mueve y la compuerta sigue cerrada.

## Los dos disparadores

| Disparador | Cuando | Para que |
|---|---|---|
| **Empujon del panel** (webhook) | en el instante en que se abre una compuerta o la equidad sale REGRESIVA | tiempo real: el aviso sale cuando pasa, no en el sondeo siguiente |
| **Cada 5 minutos** (schedule) | siempre | red de seguridad: si el panel estuvo caido y se perdio un webhook, el barrido lo recupera |

Para activar el empujon, configura en el panel:

```bash
N8N_WEBHOOK_URL=http://localhost:5678/webhook/cupo-liberado
# opcional, viaja como cabecera x-webhook-token
N8N_WEBHOOK_TOKEN=un-secreto-compartido
```

Sin esa variable el flujo sigue funcionando solo por sondeo. El backend nunca
falla si el webhook esta caido: un aviso perdido retrasa un ticket, no lo pierde.

## Tickets que genera

| Tipo | Severidad | ¿Automatizable? |
|---|---|---|
| `CUPO_SIN_PROCESAR` | CRITICO / ALTO | Si — lo barre hasta la compuerta |
| `AUTORIZACION_PENDIENTE` | CRITICO | **No** — avisa a la persona asignada |
| `OFERTA_ABIERTA` | ALTO | No — espera al paciente |
| `CAPACIDAD_PERDIDA_POR_AVISO_TARDIO` | MEDIO | No — alimenta el caso de confirmacion anticipada |
| `COMPLETITUD_BAJA` | MEDIO | No — tarea a la red emisora, nunca al paciente |
| `EQUIDAD_REGRESIVA` | CRITICO | No — escala a comite, no se matiza |

Cada ticket sale con:

```json
{
  "id": "T-2cca309d96",
  "asignadoA": { "id": "funcionario-01", "nombre": "Gestion de demanda · M. Norte" },
  "tomadoPor": null,
  "minutosSinTomar": 6,
  "debeEscalar": false
}
```

- **`id` estable** — el mismo caso produce el mismo id en dos barridos seguidos.
  El nodo de triage lo usa para no avisar cinco veces por lo mismo; una alerta
  que se repite es una alerta que la gente aprende a ignorar.
- **`asignadoA`** — reparto determinista: primero por Servicio de Salud, despues
  por carga, y el empate lo decide el hash del ticket.
- **`debeEscalar`** — un critico que nadie tomo despues del umbral
  (`MINUTOS_ESCALAR_TICKET`) deja de ser un aviso a una persona y pasa a ser un
  problema de la jefatura de turno.

## Conectar el canal real

El nodo **Avisar a quien le toca** es el punto de integracion. Reemplazalo por el
nodo del canal del prestador —correo institucional, Slack/Teams del SOME, o un
ticket en la mesa de ayuda— y mapea `destinatario` a la direccion real de esa
persona. El cuerpo del mensaje ya viene armado, y el enlace apunta directo a la
bandeja del panel.

## Datos personales

El mensaje se arma solo con codigos internos y el motivo. No incluye nombre, RUT
ni telefono de nadie.

Eso no depende de la disciplina de quien edite el flujo: lo que el backend empuja
por webhook pasa antes por un filtro que elimina de raiz las claves que puedan
identificar a una persona (`paciente*`, `rut`, `nombre`, `telefono`, `lectura`,
`preconsulta`). Hay una prueba que lo verifica con un evento cargado de datos
sensibles.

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

Si ademas activas el webhook, la direccion viaja en el sentido contrario: el
panel llama a n8n en `http://localhost:5678`, porque ahi el panel es el que corre
en el host.
