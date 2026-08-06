# Dashboard Lista de Espera — recuperación de capacidad con agentes supervisados

> Adaptación chilena de dos mecanismos que ya operan en hospitales públicos chinos:
> **候补挂号** (cola de suplencia: cuando alguien cancela, el sistema libera, bloquea y
> reasigna la hora al siguiente de la cola con un plazo para aceptar) y **AI预问诊**
> (preconsulta inteligente: antes de entrar, el paciente responde y el sistema entrega
> una ficha estructurada al profesional).
>
> No inventamos un mecanismo. Copiamos uno que funciona, lo conectamos a la lista de
> espera chilena y le agregamos lo que ese mecanismo no resuelve: que la persona
> conteste como habla, y que el reparto no termine castigando a quien ya estaba peor.

**Claude Impact Lab · Longevidad — Santiago, agosto 2026. Línea: Descompresión.**

---

## El problema, con cifras oficiales

Todas las cifras salen del **Informe Glosa 06 del MINSAL, primer trimestre 2026**
(corte 31-03-2026). El PDF está versionado en `datos/crudos/` y `npm run datos` lo
reprocesa entero. No hay una sola cifra de salud escrita a mano en el código.

| | |
|---|---:|
| Personas esperando consulta nueva de especialidad | **2.088.245** |
| Mediana nacional de espera | **236 días** |
| Personas esperando intervención quirúrgica | **398.496** |

Y al mismo tiempo, capacidad ya pagada que se pierde:

| Cirugías mayores electivas, trimestre | |
|---|---:|
| Programadas | 112.325 |
| Suspendidas | **7.644 (6,81 %)** |
| Con aviso suficiente para reasignar | **5.444** |

Las tres causas principales de suspensión —equipo quirúrgico (2.884), paciente (1.932)
y administrativas (1.792)— concentran el 86,6 %. Las que **no** son atribuibles al
paciente se conocen con horas o días de anticipación: ahí hay una ventana real.

### El dato que ningún tablero de "mediana de espera" muestra

De los **764.882 egresos** de lista de espera del trimestre, solo **506.709 (66,25 %)**
son una atención efectivamente realizada. El resto salió sin recibir la prestación:

| Causal de egreso | Registros |
|---|---:|
| Renuncia o rechazo voluntario | 44.026 |
| Dos inasistencias | 22.223 |
| Contacto no corresponde | 14.556 |
| **Total salidas sin atención** | **80.805 (10,56 %)** |

Uno de cada tres egresos no es una atención. **No falta solo oferta: también se pierde
a la persona antes de atenderla.** Esa es la razón de que exista un agente dedicado a
interpretar lo que el paciente contesta.

---

## Qué hace el sistema

```
agenda por bloques de 30 min   capacidad, horas reservadas y cola de suplencia
  → cupo liberado             una hora concreta que se anuló
  → agente CAPACIDAD          ¿alcanza a reasignarse? (horas de aviso + causa)
  → motor determinista        elegibilidad y orden. Sin IA.
  → agente EMPAREJAMIENTO     propone candidato y pide autorización
  → agente VIGÍA (n8n)        levanta el ticket y lo reparte a quien le toca
  → PERSONA FUNCIONARIA       autoriza  ← aquí se detiene todo
  → backend                   bloquea y oferta, en una transacción
  → agente BARRERAS           interpreta la respuesta en lenguaje natural
  → backend                   confirma, o libera y sigue con el siguiente
  → agente PRECONSULTA        arma la ficha previa a la atención
fin de ronda
  → agente EQUIDAD            audita el reparto y lo publica
```

### La agenda: un cupo tiene hora, no solo especialidad

Un cupo sin hora es intercambiable con cualquier otro de la misma especialidad, y en
una agenda real no lo es. La agenda se construye en bloques de **30 minutos** —la
precisión que exige la normativa china de agendamiento por tramos que este proyecto
copia— y cada bloque publica tres cifras que hoy nadie ve juntas:

| Cifra | Qué responde |
|---|---|
| **capacidad** | cuántas personas caben en ese bloque |
| **reservados** | cuántas ya tienen hora ahí |
| **en cola de suplencia** | cuántas declararon querer exactamente ese horario |

Un SOME ve hoy la primera y, con suerte, la segunda. La tercera no existe en ninguna
pantalla, y es la que convierte una anulación de las 11:30 en una reasignación de
treinta segundos en vez de en una búsqueda.

Con la hora aparece además una causal de descarte que antes no podía existir:
`FRANJA_INCOMPATIBLE`. Quien tiene diálisis hasta las once no puede venir a las nueve.
Eso descarta para **ese bloque**, no de la lista, y la persona sigue siendo candidata
para el siguiente bloque de su franja.

El modelo de datos mapea uno a uno contra `Schedule` / `Slot` / `Appointment` de
**ISiK Terminplanung** (gematik, Apache 2.0), para que migrar a FHIR sea traducción y
no rediseño. Eso importa más de lo que parece: **CL Core, la guía nacional chilena de
interoperabilidad, no define ninguno de esos tres perfiles**. Perfilarlos a partir de
ISiK, con RUN, código DEIS y las especialidades de la norma 118, es la contribución de
este proyecto que sobrevive aunque el prototipo no prospere.

De dónde viene cada pieza:
[`docs/referentes-internacionales.md`](docs/referentes-internacionales.md).
Qué falta para un piloto real, con norma y responsable:
[`docs/de-prototipo-a-piloto.md`](docs/de-prototipo-a-piloto.md).

### Por qué se necesita un modelo de lenguaje

Si la elegibilidad y el orden son deterministas —y deben serlo—, la pregunta legítima
del jurado es para qué sirve el modelo. La respuesta está en las dos partes del
problema que ninguna regla puede cubrir:

**1. La gente no contesta "acepto" o "rechazo".** Contesta:

> *"Sí podría ir, pero mi hija es la que me lleva y no sé si mañana trabaja."*
> *"Puedo después de las once, porque antes tengo diálisis."*

Un sistema que solo entiende botones lee ambas como rechazo y pierde el cupo. El agente
de barreras las convierte en `disponibilidad: CONDICIONADA`, `barrera: ACOMPAÑANTE`,
`dependeDeTercero: true`, `siguienteAccion: CONSULTAR_ACOMPAÑANTE`. Una disponibilidad
condicionada no es un rechazo.

**2. La hora recuperada llega vacía.** El agente de preconsulta arma la ficha previa
declarando la procedencia de cada campo: `DOCUMENTO`, `DECLARADO` o `FALTANTE`. No
existe la categoría "inferido": si no está, es faltante. Nada entra a la ficha clínica
sin validación profesional.

### La traza: qué recibió, qué pidió, qué propuso

La sección **Traza del agente** del panel muestra el recorrido completo de un cupo en
tres bloques, y es la pantalla que hay que mirar para juzgar si el sistema hace lo que
dice:

```
INPUT      Evento: CUPO_CANCELADO · Cupo: C-8104 · Especialidad: Otorrinolaringología
           Fecha y hora: 2026-08-10 · 10:00 · Objetivo: intentar reasignar

ACTIVIDAD  1. clasificar_cupo          2. publicar_en_bolsa
           3. obtener_cupo             4. buscar_candidatos
           5. verificar_elegibilidad   6. consultar_requisitos
           7. solicitar_aprobacion

           ▾ {"tool": "consultar_requisitos",
              "input": {"cupoId": "C-8104", "pacienteId": "P-1571"}}

OUTPUT     Candidato propuesto: P-1571 · Orden institucional: 1
           Prioridad recibida: URGENTE (la fija el prestador, no el modelo)
           Antigüedad: 670 días · Requisitos: 2 pendientes
           Acción propuesta: autorizar OFFER_WORKFLOW
```

Cualquier llamada se expande para ver **el JSON exacto** que viajó — el mismo que el
backend validó contra el esquema de esa herramienta antes de ejecutarla.

Dos cosas que no son casualidad. La primera: la traza **no es un log paralelo**, se
reconstruye desde la misma auditoría append-only que sostiene el cumplimiento, acotada
por número de secuencia; hay una prueba que verifica que cada llamada de la pantalla
existe como evento de auditoría. La segunda: `autorizar OFFER_WORKFLOW` es una
**propuesta**, y la prueba lo comprueba contra el estado real — el cupo sigue
`EN_BOLSA`, no hay oferta emitida y `ofertasAceptadas` sigue en cero.

### Por qué varios agentes y no uno solo

| Agente | Herramientas | Puede escribir | Flujo n8n |
|---|---|---|---|
| `supervisor` | delegar, cerrar_ronda | no | — (no se expone) |
| `capacidad` | obtener_cupo, clasificar_cupo, publicar_en_bolsa | bolsa | Agente 1 |
| `emparejamiento` | obtener_cupo, consultar_bloque, buscar_candidatos, verificar_elegibilidad, consultar_requisitos, solicitar_aprobacion | compuerta | Agente 2 |
| `barreras` | interpretar_respuesta, registrar_disponibilidad | lectura del paciente | Agente 3 |
| `preconsulta` | registrar_preconsulta | ficha previa | Agente 4 |
| `equidad` | auditar_ronda | nada | Agente 5 |

Mínimo privilegio: el que conversa con el paciente no puede tocar la bolsa; el que
audita no puede escribir. **Ningún agente ejecuta efectos sensibles.** Bloquear,
ofertar y confirmar los hace el backend, en transacción, después de una autorización
humana con alcance, cupo, paciente y huella de evidencia coincidentes. Hay una prueba
automatizada que falla si alguien devuelve esas herramientas al modelo.

---

## Los datos

**Personas: 100 % sintéticas.** La ley no deja otra opción y las bases del Lab lo
prohíben expresamente. **Distribuciones: reales.**

| Atributo de la cohorte | Anclaje oficial |
|---|---|
| Antigüedad de espera | histograma de 7 tramos del Servicio (Tabla 17) |
| Mezcla de especialidades | participación nacional por especialidad (Tabla 15) |
| Servicio de Salud emisor | volumen, mediana y promedio oficial de cada uno (Tabla 12) |
| Fallas de contacto y renuncia | proporciones reales de causal de egreso (Tabla 24) |
| Cupos que se caen | tasa real de suspensión del Servicio (Tablas 32 y 33) |

Lo único sin anclaje público es la **prioridad clínica**: el modelo de riesgo del MINSAL
existe y está en producción, pero su salida por caso no es pública. Va marcada como
`origenPrioridad: 'SINTETICA'` en cada registro.

El escenario son los **6 Servicios de Salud de la Región Metropolitana**: 828.443 de los
2.513.203 registros del país. Se eligen porque sus medianas oficiales van de **131 días
(M. Oriente) a 372 (M. Norte)** — una dispersión de **2,84× dentro de una misma ciudad**.
Esa dispersión es lo que permite auditar si el mecanismo reparte peor a quien ya estaba
peor; sin ella la auditoría no puede concluir nada.

Cada JSON en `datos/procesados/` lleva su propia procedencia, incluido el sha256 del PDF
de origen. El extractor verifica que cada tabla sume el total que el propio informe
declara, y aborta si no cuadra.

---

## La salvaguarda de equidad

La primera versión del motor copiaba el filtro de pertinencia de forma literal: una
interconsulta con dataset incompleto quedaba fuera de la ronda. Es lo que hacen los
sistemas de referencia.

El problema es estructural: **la completitud de una interconsulta es un atributo de la red
que la emite, no de la persona que espera.** Filtrar por completitud es filtrar por
territorio — y no aparece auditando las variables del modelo, porque no hay ningún campo
"comuna" en el filtro. Solo aparece midiendo el resultado por territorio.

**Corrección, implementada y anclada en pruebas:** la exigencia recae sobre el Servicio de
Salud emisor. El paciente entra igual y conserva su reloj de espera; lo que se
publica es la tasa de completitud del emisor (`equidad.completitudPorServicio`),
que es accionable por quien puede corregirla y publicable bajo Ley 20.285.

El modo literal se conserva bajo `bloquearIncompletas: true` **únicamente** para poder
correr el contraste en la simulación.

> **El hallazgo, medido.** Con la **bolsa por Servicio** (por defecto) el filtro de
> completitud **no puede** ser territorialmente regresivo: un cupo de M. Norte solo compite
> entre pacientes de M. Norte, así que no hay competencia entre territorios. El filtro
> cambia *quién* recibe el cupo en un 26 % de los casos, pero el reparto territorial no se
> mueve ni un cupo.
>
> Al activar **bolsa regional** en modo debug se recuperan más cupos — y recién ahí aparece
> el sesgo: el **M. Norte pierde 53 de 290 cupos (18 %)** bajo el filtro literal. Es el
> Servicio con la peor mediana del país (372 días) y la peor completitud (54 %).
>
> Dicho de otro modo: **la eficiencia y el riesgo de inequidad vienen del mismo cambio.**
> Abrir la bolsa es lo que hace que valga la pena, y es lo que la vuelve peligrosa si además
> se filtra por completitud.

---

## El caso económico, temporal y social

Estos parámetros son **anclajes externos**, no salen de la Glosa 06 y no se pueden
regenerar desde el PDF. Van en `src/datos/valorizacion.mjs`, separados a propósito de
`datos/procesados/`: una cifra que no se puede rastrear hasta su fuente no debería poder
colarse en un tablero como si fuera medición propia.

> **No es ahorro en caja.** Es capacidad clínica ya financiada —hora de especialista,
> box, pabellón— que de otro modo queda ociosa. Decir "ahorra X millones" sería falso; lo
> correcto es "recupera X millones en prestaciones valorizadas que hoy se pierden".

| Anclaje | Fuente |
|---|---|
| 7.757.359 consultas programadas, **1.185.393 inasistencias (15,3 %)**, valorizadas en **$14.871 M** (MAI) y **$19.359 M** (MLE); Traumatología Adulto $1.255 M | Universidad de Chile, 29 Servicios de Salud, 2022 |
| 229.998 citas, **56.636 ofertas aceptadas (24,6 %)**, adelanto promedio **22,6 días** | Estudio de cola automatizada con oferta de cupos anticipados, 2025 |
| Inasistencia máxima ≤ 10 % controles, ≤ 12 % consultas nuevas | Indicadores MINSAL 2026 |

Escenarios nacionales (**escenarios, no resultados de este sistema**):

| Recuperado | Consultas | Valor MAI | Valor MLE |
|---|---:|---:|---:|
| 1 % | 11.854 | $148,7 M | $193,6 M |
| 5 % | 59.270 | $743,6 M | $968,0 M |
| 10 % | 118.539 | $1.487,1 M | $1.935,9 M |

**La brecha, dicha explícitamente:** este sistema actúa sobre *cancelaciones conocidas*.
La inasistencia solo se ataca agregando **confirmación anticipada**, que convierte una
posible inasistencia en una cancelación con aviso y recién ahí en un cupo recuperable.
Está implementada como palanca en modo debug (`confirmacionAnticipada`), no como si ya
estuviera resuelta.

---

## Modo debug

La regla que lo gobierna: **se puede mover lo que cambia el escenario; no se puede mover
lo que sostiene el servicio.**

| Ajustable | Rango |
|---|---|
| Tamaño de la cohorte | 50 – 6.000 |
| Umbral de horas de aviso | 1 – 168 |
| Candidatos evaluados por cupo | 1 – 20 |
| Días que se adelanta la atención (valorización) | 1 – 180 |
| Confirmación anticipada + su tasa de conversión | on/off, 0 – 1 |

Además se pueden **agregar pacientes en caliente** sin reiniciar: la cohorte crece con la
misma calibración oficial y los cupos confirmados, las aprobaciones y la auditoría se
conservan intactos.

**No ajustable, y hay una prueba que lo verifica:** la compuerta de autorización humana,
la validación de la huella de evidencia, la auditoría append-only, la allowlist de
herramientas por agente y la salvaguarda de equidad. Un modo debug que puede apagar la
compuerta humana no es un modo debug, es una puerta trasera. Las claves desconocidas se
rechazan y los valores fuera de rango se recortan en vez de fallar, para que el panel no
pueda dejar el sistema en un estado inválido.

---

## Cómo correrlo

```bash
npm install          # el SDK de Anthropic, solo si se usa ese proveedor
npm run datos        # regenera los JSON desde el PDF oficial
npm test             # 117 pruebas: reglas, agenda, traza, proveedor, cumplimiento, n8n y servidor
npm run demo         # ronda completa, dos veces, con la comparación
npm run panel        # dashboard en http://localhost:8080
```

### El proveedor del modelo

El equipo de agentes no depende de un proveedor. `PROVEEDOR` elige quién atiende las
llamadas y **nada más cambia**: mismas herramientas, misma allowlist por agente, misma
validación de cada entrada contra su esquema, misma compuerta humana.

| `PROVEEDOR` | Endpoint | Modelo por defecto |
|---|---|---|
| `anthropic` (por defecto) | SDK oficial | `claude-haiku-4-5` |
| `ollama` | `https://ollama.com/api/chat` | `gpt-oss:120b` |

**Anthropic es el default** porque la postulación exige una captura de la consola de
Anthropic con modelo, fecha, solicitudes y tokens: con otro proveedor las llamadas son
igual de reales, pero esa consola queda vacía. El adaptador de Ollama se conserva y
sigue probado — es lo que demuestra que el sistema no depende de un proveedor.

Toda la diferencia vive en `src/agentes/proveedores/`. Ollama envuelve el esquema en
`{type:'function', function:{}}`, el prompt de sistema es un mensaje `system`, los
resultados vuelven como `{role:'tool', tool_name}` y el uso se reporta en
`prompt_eval_count` / `eval_count`; Anthropic hace las cuatro cosas distinto. El ciclo
del agente mantiene una **transcripción neutral** y cada adaptador la traduce a su
dialecto, de modo que ningún campo propio de un proveedor aparece en `equipo.mjs`.

Hay una suite (`tests/proveedores.test.mjs`) que corre el ciclo agentivo completo contra
un servidor local que habla el protocolo de Ollama y verifica que cambiar de proveedor
**no** amplíe la allowlist de un agente ni salte la validación de entradas.

Sin clave del proveedor activo el sistema corre en **modo MOCK**: guiones deterministas,
sin red y sin gastar tokens. El motor de reglas, la base de datos y la compuerta humana
hacen el trabajo real igual, así que el resultado de la ronda es el mismo. Es la
contingencia de la demo y lo que permite que las pruebas ejerciten el ciclo completo.

La temperatura de los agentes es **0** por decisión: dos rondas con la misma entrada
deben producir la misma propuesta, porque la auditoría tiene que poder reproducirse.

### Evidencia de uso para la postulación

La postulación al Lab pide una captura de la consola de Anthropic con fecha, modelo,
número de solicitudes y tokens de entrada, salida y caché. Es el proveedor por defecto, así que
basta con poner la clave — con `PROVEEDOR=ollama` las llamadas son igual de reales,
pero en la consola de Anthropic no aparece nada que capturar.

```bash
export ANTHROPIC_API_KEY=sk-ant-...       # PowerShell: $env:ANTHROPIC_API_KEY="sk-ant-..."
npm run evidencia -- --cupos 5
```

Es lo único del repositorio que **gasta tokens a propósito**; todo lo demás corre en
MOCK. El script procesa varios cupos de punta a punta —capacidad, emparejamiento,
barreras y preconsulta, cada uno con su propio prompt de sistema— y al terminar imprime
los mismos campos que muestra la consola:

```
Fecha (America/Santiago)   06-08-2026
Modelo                     claude-haiku-4-5
Numero de solicitudes      27
Tokens de entrada          38.412
Tokens de salida           3.905
Tokens escritos en cache   6.144
Tokens leidos de cache     24.576
```

Sirve para cotejar: si los números no cuadran con la captura, o hay llamadas que no
pasan por `src/agentes/cliente.mjs`, o la imagen es de otra corrida. Las dos cosas hay
que saberlas antes de subirla.

**Sobre el caché — léelo antes de capturar.** El mínimo cacheable depende del modelo, y
**no es monótono entre generaciones**: 512 tokens en Opus 5, 1.024 en Sonnet 5 y Opus 4.8,
y **4.096 en Haiku 4.5**. El prefijo de este proyecto (`tools + system`) ronda los 1.500–2.500
tokens, así que **con Haiku el caché no se activa** y la captura mostrará cero — sin error,
simplemente no cachea. Si vas a declarar Prompt Caching como herramienta usada, corre la
evidencia con `CLAUDE_MODEL=claude-sonnet-5` o `claude-opus-5`. El script lo dice antes de
gastar en vez de dejarte un cero sin explicación.

**Antes de subir la captura:** oculta la clave de API, el correo y cualquier dato de
facturación. **No ocultes** modelo, fecha, tokens ni número de solicitudes — son lo que
se está pidiendo demostrar. En este proyecto ningún prompt lleva datos personales: al
modelo solo le llegan códigos internos y atributos administrativos.

### Configuración

**Cero datos de operación escritos en el código.** Puertos, orígenes, URLs, claves y la
nómina de funcionarios salen todos de variables de entorno; lo único que vive en el código
son valores por defecto seguros para desarrollo local, declarados en un solo archivo
(`src/config.mjs`).

```bash
cp .env.example .env       # ninguna variable es obligatoria
npm run config:validar     # dice si algo está mal antes de arrancar
```

Ninguna variable es obligatoria —sin configurar nada el sistema arranca en MOCK— pero una
variable **presente y mal formada detiene el arranque**: un `ORIGENES_PERMITIDOS` mal escrito
produciría un servidor que cree estar protegido y no lo está, y eso es peor que no arrancar.

```
PROVEEDOR=anthropic            PUERTO=8080
ANTHROPIC_API_KEY=sk-ant-…     ORIGENES_PERMITIDOS=            (vacío = mismo origen)
CLAUDE_MODEL=claude-haiku-4-5  LIMITE_POR_MINUTO=240
CLAUDE_ESFUERZO=medium         N8N_WEBHOOK_URL=                (vacío = solo sondeo)
MODO_MOCK=false                MINUTOS_RESERVA_TICKET=15
OLLAMA_API_KEY=…               SEMILLA=20260806
OLLAMA_MODEL=gpt-oss:120b      SERVICIOS_SALUD=M. Norte,…
OLLAMA_PENSAR=                 FUNCIONARIOS=[{"id":"some-01",…}]
```

Sin `ANTHROPIC_API_KEY` el panel arranca igual, en MOCK, y lo dice en la cabecera.

`OLLAMA_PENSAR` va vacío a propósito: el parámetro `think` solo lo aceptan los modelos
de razonamiento, y mandárselo a uno que no lo soporta devuelve 400 en vez de degradarse
en silencio.

`.env` está en `.gitignore`. La clave de API **nunca** cruza al navegador, y hay una prueba
que revisa el estado completo que consume el panel para verificarlo.

---

## Agente de vigilancia (n8n) y bandejas por persona

El panel es reactivo: alguien tiene que estar mirándolo. Una bolsa de cupos no espera —un
cupo liberado a las 19:00 de un viernes, si nadie lo mira, se pierde.

Y hay un problema anterior, más aburrido y más grave: una bolsa que **todos** pueden ver no
es responsabilidad de **nadie**. Por eso el agente ya no solo detecta: reparte.

```
detectar → clasificar → priorizar → REPARTIR → empujar hasta la compuerta │ AUTORIZAR
                    el agente de n8n hace todo esto                       │ una persona
```

**El reparto es determinista y explicable**, no un round-robin que depende del orden de
llegada: primero por Servicio de Salud —un cupo de M. Norte solo puede caerle a quien opera
M. Norte—, después por carga, y el empate lo decide el identificador del ticket. El mismo
caso cae siempre en la misma persona mientras la carga no cambie, así que el agente no lo
reasigna de un barrido a otro.

| Pieza | Qué aporta |
|---|---|
| `id` estable por ticket | n8n deduplica: no avisa cinco veces por el mismo cupo |
| `asignadoA` | el aviso va a una persona, no a un canal general |
| tomar / soltar, con reserva que vence | dos funcionarios no trabajan el mismo caso |
| `minutosSinTomar` + `debeEscalar` | un crítico sin dueño escala solo a jefatura |

**Tiempo real en las dos direcciones.** El backend publica un canal SSE (`/api/eventos`) que
mantiene el panel al día sin recargar, y empuja al webhook de n8n (`N8N_WEBHOOK_URL`) en el
momento en que se abre una compuerta o la equidad sale regresiva. El sondeo de 5 minutos se
conserva como red de seguridad: si el panel estuvo caído, el barrido siguiente recupera lo
que se perdió.

**Tomar un ticket no autoriza nada.** Reserva el caso para que dos personas no trabajen lo
mismo, y nada más: el cupo no se mueve, no se emite oferta y la compuerta sigue igual de
cerrada. Hay una prueba que lo verifica midiendo el estado antes y después.

**No existe ninguna ruta que apruebe.** No es que el flujo "decida no usarla":
`src/api/vigilancia.mjs` y `src/api/bandejas.mjs` no exportan nada que resuelva una
aprobación, y `POST /api/vigilancia/barrer` se detiene apenas abre una autorización
pendiente. Cinco pruebas lo verifican.

Lo que sale del proceso hacia n8n va **minimizado**: un filtro elimina de raíz las claves que
puedan identificar a una persona (`paciente*`, `rut`, `nombre`, `teléfono`, `lectura`,
`preconsulta`). Viajan códigos internos y el motivo; nada más.

### Un flujo por agente

El vigía detecta y reparte; el trabajo lo hacen cinco flujos, uno por agente, más un
orquestador que encadena los dos primeros. Cada uno es importable y ejecutable por
separado, y cada uno tiene su propio disparador para poder probarlo suelto.

| Flujo | Qué hace | Modelo |
|---|---|---|
| `flujo-vigia-cupos.json` | detecta, clasifica, reparte, escala | no llama |
| `agentes/flujo-orquestador-cupo.json` | encadena capacidad → emparejamiento por cupo | no llama |
| `agentes/flujo-agente-capacidad.json` | ¿alcanza a reasignarse? | vía `POST /api/agente` |
| `agentes/flujo-agente-emparejamiento.json` | propone y **se detiene** en la compuerta | vía `POST /api/agente` |
| `agentes/flujo-agente-barreras.json` | interpreta al paciente | **Ollama Cloud directo** |
| `agentes/flujo-agente-preconsulta.json` | ficha previa a la atención | vía `POST /api/agente` |
| `agentes/flujo-agente-equidad.json` | audita y escala si sale REGRESIVO | vía `POST /api/agente` |

El de barreras es el único que llama a `https://api.anthropic.com/v1/messages` desde n8n,
y lo hace con **una sola herramienta que no existe en el backend**: `registrar_lectura`
es un esquema de salida, y `tool_choice` obliga a Claude a usarla. Es lo que hace seguro
pasarle texto libre de una persona — aunque la respuesta contenga órdenes dirigidas al
sistema, no hay ninguna herramienta real que invocar, y hay una prueba que falla si
alguien le agrega una segunda o le quita el `tool_choice`. Ese nodo actúa como compuerta de seguridad
(si la respuesta deja de ser administrativa, corta la gestión del cupo y deriva), y el
registro autoritativo sigue siendo el backend.

`tests/n8n.test.mjs` valida los siete flujos sin levantar n8n: conexiones íntegras, ningún
nodo huérfano, cada sub-flujo existe, cada URL corresponde a una ruta declarada de la API,
ningún flujo llama a una ruta que apruebe y ninguna clave viaja escrita en el JSON.

```bash
npm run n8n:levantar    # usa la instancia de Desktop\VSC\n8n-local
npm run panel
# http://localhost:5678 → Import from File → los 7 archivos de n8n/ → activar
```

Ver [`n8n/README.md`](n8n/README.md) y [`REQUIREMENTS.md`](REQUIREMENTS.md).

---

**Gráficos:** SVG en línea, sin librerías. La paleta se validó con el script del skill de
dataviz **contra las superficies reales de este panel**, y se volvió a validar al cambiar los
tokens (tarjeta blanca en claro, `#1c232b` en oscuro): categórica 1-3 en todos los pares,
rampa ordinal de 3 pasos y divergente azul/rojo pasan todos los checks en ambos modos. El
único WARN es el verde sobre tarjeta blanca (2,82:1), que exige relieve — y lo tiene: cada
gráfico lleva etiqueta de valor visible y su gemela en tabla.

| Gráfico | Forma | Por qué esa |
|---|---|---|
| Causas de suspensión | barras horizontales, un color | categorías nominales: colorear por largo sería codificar dos veces |
| Cómo sale la gente de la lista | anillo de 3 segmentos + barras del desglose | parte-de-un-todo de un vistazo; las 3 causas van aparte porque como porciones eran astillas |
| Antigüedad de la espera | columnas, un color | una rampa ordinal de **7 pasos falla** la separación mínima de luminosidad |
| De liberado a recuperado | embudo, rampa ordinal de 3 pasos | etapas ordenadas |
| Equidad territorial | barras divergentes azul/rojo | por sobre o por debajo del reparto proporcional |
| Escenarios nacionales | barras agrupadas, 2 series | dos aranceles sobre el mismo eje |

Cada gráfico trae su **gemela en tabla** (botón "Ver tabla"), tooltip por marca y separación de
2 px entre rellenos en vez de bordes. Sin eje doble en ninguno.

---

## Cumplimiento

| Norma | Cómo se aborda |
|---|---|
| **Ley 21.719** (vig. 01-12-2026) — derecho a no ser objeto de decisiones automatizadas | El sistema propone; una persona autoriza. El agente reparte y avisa, pero no cruza la compuerta: repartir no es autorizar, y hay pruebas que lo miden. |
| **Ley 20.584** — ficha clínica | La preconsulta no entra a la ficha sin validación profesional. Al modelo no le llega ningún dato clínico. |
| **Ley 19.628** (régimen vigente) | Datos 100 % sintéticos; ningún RUT, nombre, teléfono ni documento real. Lo que sale hacia n8n va minimizado por filtro de claves, con prueba. |
| **Ley 21.663** — ciberseguridad | Allowlist fija de herramientas, validación de entradas y de configuración al arrancar, CSP sin scripts en línea, CORS por lista exacta sin comodines, techo de peticiones por IP, estáticos con lista blanca y sin salir de `/web`, auditoría append-only, secretos solo del lado servidor. |
| **Ley 20.285** — transparencia activa | La tasa de completitud por establecimiento se publica en vez de castigar al paciente. |
| **OWASP LLM Top 10** | Texto libre tratado como dato y nunca como instrucción; sin SQL ni URLs arbitrarias; techos de pasos, tokens y tiempo. |

⚠️ Esto no es asesoría legal. Antes de cualquier piloto con datos reales se requiere
resolución institucional, base de licitud, DPIA, contrato de encargado y revisión
jurídica del prestador.

---

## Estructura

```
datos/crudos/        PDF oficial del MINSAL (fuente primaria, versionada)
datos/procesados/    10 JSON con procedencia y sha256
scripts/             extractor de PDF a JSON, cero dependencias
src/config.mjs       configuración única, validada al arrancar
src/datos/           carga de fuentes reales + generador de cohorte calibrada
src/dominio/         motor determinista: elegibilidad, orden, pasaporte, equidad
  ├ reglas.mjs       elegibilidad, orden, pasaporte, huella de evidencia
  ├ agenda.mjs       bloques de 30 min, cola de suplencia, calendario
  └ equidad.mjs      auditoría territorial contra un indicador externo
src/agentes/         equipo, ciclo agentivo y adaptadores de proveedor
  ├ cliente.mjs      enrutador de proveedor + modo MOCK determinista
  ├ equipo.mjs       prompts, catálogo de herramientas, allowlist, ciclo
  └ proveedores/     ollama.mjs · anthropic.mjs (misma interfaz, dos dialectos)
src/motor/           orquestador transaccional, compuerta humana, ronda
src/api/             servidor sin dependencias + sesión interactiva del panel
  ├ servidor.mjs     rutas, cabeceras de seguridad, CORS, techo por IP, estáticos
  ├ sesion.mjs       la ronda del panel, que se detiene en la compuerta
  ├ vigilancia.mjs   estado → tickets accionables (superficie del agente)
  ├ bandejas.mjs     reparto por Servicio y carga, reserva y escalamiento
  └ eventos.mjs      bus SSE al panel + empujón minimizado a n8n
src/debug.mjs        parámetros acotados del modo debug
docs/
  ├ referentes-internacionales.md   qué se extrajo de CN/JP/DE/UK/PT y qué se descartó
  └ de-prototipo-a-piloto.md        los seis bloqueadores, con norma y responsable
n8n/                 vigía + un flujo por agente + orquestador (7 importables)
  └ agentes/         capacidad, emparejamiento, barreras, preconsulta, equidad
web/                 panel sin build: 1 CSS + módulos ES, cero recursos externos
  ├ estilos.css      sistema de diseño (tokens portados de CUPO-K)
  ├ js/app.js        registro de módulos, cabecera, navegación, tiempo real
  ├ js/graficos.js   SVG en línea, sin librerías
  └ js/vistas/       una por sección: operación, traza, agenda, bandeja, equidad…
tests/               117 pruebas: reglas, agenda, traza, proveedor, cumplimiento, n8n
```

---

## Estado

Construido y verificado: pipeline de datos reales, motor determinista, equipo de 6
agentes con allowlist por agente, orquestador transaccional en SQLite con compuerta
humana, auditoría append-only, auditoría de equidad, valorización económica con anclajes
citados, modo debug acotado, panel de operación con bandejas por persona, reparto
determinista y tiempo real por SSE, agente de vigilancia en n8n con reparto y
escalamiento, servidor endurecido con configuración validada al arrancar, demo comparada
y 56 pruebas.

⚠️ Sigue siendo un **prototipo de laboratorio**. La identidad del funcionario se *declara* en
el panel y el backend solo verifica que exista en la nómina configurada: eso alcanza para
repartir la bandeja y para dejar un responsable en la auditoría, pero **no es autenticación**.
Antes de un piloto con datos reales hay que resolver autenticación fuerte, TLS y persistencia
de la auditoría, además de la revisión jurídica del prestador.

### Interfaz

El panel es una **aplicación de operación**, no un tablero de lectura: cabecera fija con el
modo y el perfil activo, navegación lateral con contador por sección, y una bandeja de dos
columnas —la cola a la izquierda, la decisión a la derecha— donde el trabajo efectivamente
ocurre. Siete secciones: Bandeja de operación, Mis tickets, Panorama, Equidad, Impacto,
Auditoría y Cuarto de máquinas. La tira de recorrido sigue arriba, con la compuerta humana
marcada en otro color.

El sistema de diseño viene del prototipo de interfaz **CUPO-K**: escala de color en `oklch`,
radios, tipografía IBM Plex, tema claro/oscuro, tarjetas, badges, control segmentado, diálogo
de confirmación y avisos flotantes. Se portó **en valor, no en framework** — el panel sigue
sin build, sin Tailwind y sin descargar un solo byte de terceros.

| Del prototipo CUPO-K | Qué resuelve |
|---|---|
| Maqueta de aplicación (cabecera + lateral + bandeja) | el trabajo ocurre en una vista, no saltando entre pestañas |
| Tarjeta de candidato con métricas grandes y traza | la decisión se toma con la evidencia a la vista |
| Diálogo de rechazo con motivos | un "no" pasa a ser información auditable, no un silencio |
| Avisos flotantes y estados vacíos | el sistema responde a cada acción, incluso cuando no hay nada que hacer |
| Perfil activo en la cabecera | queda claro **a nombre de quién** se autoriza |

**Cero recursos externos:** ninguna fuente ni imagen se descarga —IBM Plex se declara con
respaldo de sistema— así que el panel se ve igual sin red, que es exactamente la razón de
existir del modo MOCK. Los iconos son SVG en línea; el favicon es una marca propia.

**Sin datos personales en pantalla.** El candidato se identifica por su código interno: al
panel, igual que al modelo, no le llega ningún nombre ni RUT. No es una limitación de la
demo, es cómo tiene que verse un sistema que minimiza datos.

**Escalable:** agregar una sección es una entrada en el registro `MODULOS` y un archivo en
`web/js/vistas/`; la navegación, los contadores, el `aria` y el teclado se derivan de esa
lista. La sección vive en el hash, así que recargar mantiene el lugar y un aviso del agente
puede enlazar directo a la compuerta.

**Accesible:** `aria-current` en la navegación, navegación con flechas, Inicio y Fin, región
`aria-live` para anunciar cambios, salto al contenido, foco visible, diálogo modal nativo y
respeto por `prefers-reduced-motion`.

**En vivo:** el canal SSE mantiene el panel al día con lo que hacen las demás personas y el
agente, con una insignia que dice si la conexión está activa. Si se cae, el panel lo muestra
y reconecta solo.

**Pendiente:** la corrida nacional de la auditoría de equidad sobre los 29 Servicios de
Salud, donde sí hay dispersión territorial suficiente.
