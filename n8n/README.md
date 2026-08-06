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
una aprobacion, `POST /api/agente` devuelve
`requiereAutorizacionHumana: true` y se detiene, y `POST /api/vigilancia/barrer`
para en cuanto abre una autorizacion pendiente. Cruzar esa linea chocaria con el
derecho a no ser objeto de decisiones automatizadas que la Ley 21.719 reconoce
desde el 01-12-2026.

En el flujo de emparejamiento ese limite tiene un nodo con nombre propio —
**AQUI TERMINA LO AUTOMATIZABLE**— que no hace nada, y esa es su funcion.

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

## Un flujo por agente

El vigía detecta y reparte. El trabajo lo hacen seis flujos mas, y cada uno es
importable y ejecutable por separado.

```
flujo-vigia-cupos                    detecta · clasifica · reparte · escala
  └─ agentes/flujo-orquestador-cupo  uno por cupo liberado
       ├─ agentes/flujo-agente-capacidad       ¿alcanza a reasignarse?
       └─ agentes/flujo-agente-emparejamiento  propone y SE DETIENE
  └─ agentes/flujo-agente-equidad    audita el reparto, escala si sale REGRESIVO

agentes/flujo-agente-barreras        respuesta del paciente → API de Claude
agentes/flujo-agente-preconsulta     tras confirmar, ficha para el profesional
```

Barreras y preconsulta no cuelgan del vigia, y no es un olvido: se disparan con
hechos que ocurren **despues** de que una persona autorizo —la respuesta del
paciente y su confirmacion—. Encadenarlos al barrido seria simular esos hechos.

### Por que cada agente tiene su propio flujo

Un solo flujo gigante habria sido mas corto de escribir y peor de auditar. Con
un flujo por agente, la traza de ejecucion de n8n responde sola la pregunta que
importa: **que agente hizo que cosa, sobre que cupo, y donde se detuvo.**

Ninguno de estos flujos ve las herramientas de su agente. Llaman a
`POST /api/agente` y el backend corre el ciclo completo con la allowlist, la
validacion de cada entrada contra su esquema y los topes de pasos. n8n no puede
ampliar los permisos de un agente porque no es n8n quien se los da.

### El unico que llama al modelo directo: barreras

`flujo-agente-barreras` llama a `https://api.anthropic.com/v1/messages` desde
n8n. Claude recibe **una sola herramienta**, `registrar_lectura`, que **no
existe en el backend**: es un esquema de salida, y `tool_choice` lo obliga a
usarla. Temperatura 0.

Eso es lo que hace seguro pasarle texto libre escrito por una persona: aunque la
respuesta contenga instrucciones dirigidas al sistema, **no hay ninguna
herramienta real que invocar**. Hay una prueba en `tests/n8n.test.mjs` que
compara los nombres ofrecidos contra el catalogo real del backend y falla si
coinciden, si aparece una segunda herramienta, o si desaparece el `tool_choice`.

Su funcion en el flujo es de compuerta de seguridad: si la respuesta deja de ser
administrativa —dolor en el pecho, deterioro desde la derivacion, una pregunta
clinica— **corta la gestion del cupo** y deriva a una persona, con un mensaje
fijo que no redacta el modelo. Si sigue siendo administrativa, el registro lo
hace el backend en la auditoria append-only.

## Levantarlo

Usa la instancia que ya existe en `Desktop\VSC\n8n-local`, no una nueva:

```bash
npm run n8n:levantar          # docker compose de n8n-local
npm run panel                 # el dashboard, en otra terminal
```

Luego en `http://localhost:5678`, **Workflows → Import from File**, en este
orden (los sub-flujos primero, para que el orquestador los encuentre):

```
1. n8n/agentes/flujo-agente-capacidad.json
2. n8n/agentes/flujo-agente-emparejamiento.json
3. n8n/agentes/flujo-agente-barreras.json
4. n8n/agentes/flujo-agente-preconsulta.json
5. n8n/agentes/flujo-agente-equidad.json
6. n8n/agentes/flujo-orquestador-cupo.json
7. n8n/flujo-vigia-cupos.json
```

Activa el vigia, el orquestador y los cinco agentes.

> **Si n8n reasigna algun id al importar**, los nodos `Execute Workflow` quedan
> apuntando a un flujo que no encuentra. Se arregla abriendo el nodo y volviendo
> a elegir el flujo en la lista. Son tres nodos: dos en el orquestador y uno en
> el vigia. Es el unico recableado manual.

### La credencial de Claude

El nodo **Clasificar con Claude** usa **Header Auth**, no la credencial Anthropic
de n8n. Es a proposito: Header Auth se comporta igual en cualquier version de
n8n, y las credenciales de proveedor han cambiado de forma entre versiones.

**Credentials → New → Header Auth**

```
Name:  x-api-key
Value: <tu ANTHROPIC_API_KEY>
```

La cabecera `anthropic-version: 2023-06-01` ya viaja declarada en el nodo, asi
que no hay que agregarla a la credencial.

La clave se crea en <https://console.anthropic.com/settings/keys>.

Para volver a Ollama: cambia la URL a `https://ollama.com/api/chat`, la
credencial a `Authorization: Bearer <OLLAMA_API_KEY>`, y en el cuerpo usa
`format` en vez de `tools` + `tool_choice`. El nodo que valida la respuesta ya
lee las dos formas.

## Comprobarlo sin levantar n8n

```bash
npm test                      # incluye tests/n8n.test.mjs
```

Un flujo de n8n es JSON, y un JSON valido se importa sin quejarse aunque apunte
a un endpoint inexistente o deje un nodo huerfano. Eso no falla al importar:
falla en la demo, delante de quien la esta mirando. Las pruebas verifican
conexiones integras, alcanzabilidad desde un disparador, que cada sub-flujo
exista, que cada URL corresponda a una ruta declarada de la API, que ningun
flujo llame a una ruta que apruebe y que ninguna clave viaje escrita en el JSON.

## Probar un agente suelto

Cada flujo trae su propio webhook. Con el flujo activo:

```bash
# Agente 1 — clasificar un cupo
curl -X POST http://localhost:5678/webhook/agente-capacidad \
  -H 'content-type: application/json' \
  -d '{"cupoId":"C-8000"}'

# Agente 3 — interpretar lo que responde una persona
curl -X POST http://localhost:5678/webhook/respuesta-paciente \
  -H 'content-type: application/json' \
  -d '{"pacienteId":"P-1042","texto":"si podria ir pero mi hija es la que me lleva"}'

# Un cupo completo, de punta a compuerta
curl -X POST http://localhost:5678/webhook/orquestar-cupo \
  -H 'content-type: application/json' \
  -d '{"cupoId":"C-8000"}'
```

## Por que `host.docker.internal`

n8n corre en un contenedor y el panel en el host. Desde dentro del contenedor,
`localhost` es el propio contenedor, no tu maquina. Por eso los nodos HTTP
apuntan a `http://host.docker.internal:8080`.

Si ademas activas el webhook, la direccion viaja en el sentido contrario: el
panel llama a n8n en `http://localhost:5678`, porque ahi el panel es el que corre
en el host.
