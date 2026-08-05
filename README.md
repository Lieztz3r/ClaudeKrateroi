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
cupo liberado
  → agente CAPACIDAD        ¿alcanza a reasignarse? (horas de aviso + causa)
  → motor determinista      elegibilidad y orden. Sin IA.
  → agente EMPAREJAMIENTO   propone candidato y pide autorización
  → PERSONA FUNCIONARIA     autoriza  ← aquí se detiene todo
  → backend                 bloquea y oferta, en una transacción
  → agente BARRERAS         interpreta la respuesta en lenguaje natural
  → backend                 confirma, o libera y sigue con el siguiente
  → agente PRECONSULTA      arma la ficha previa a la atención
fin de ronda
  → agente EQUIDAD          audita el reparto y lo publica
```

### Por qué se necesita Claude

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

### Por qué varios agentes y no uno solo

| Agente | Herramientas | Puede escribir |
|---|---|---|
| `supervisor` | delegar, cerrar_ronda | no |
| `capacidad` | obtener_cupo, clasificar_cupo, publicar_en_bolsa | bolsa |
| `emparejamiento` | obtener_cupo, evaluar_bolsa, consultar_pasaporte, solicitar_aprobacion | compuerta |
| `barreras` | interpretar_respuesta, registrar_disponibilidad | lectura del paciente |
| `preconsulta` | registrar_preconsulta | ficha previa |
| `equidad` | auditar_ronda | nada |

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
npm install          # solo @anthropic-ai/sdk
npm run datos        # regenera los JSON desde el PDF oficial
npm test             # 40 pruebas, incluidas las de cumplimiento y las de debug
npm run demo         # ronda completa, dos veces, con la comparación
npm run panel        # dashboard en http://localhost:8080
```

Sin `ANTHROPIC_API_KEY` el sistema corre en **modo MOCK**: guiones deterministas, sin
red y sin gastar tokens. El motor de reglas, la base de datos y la compuerta humana
hacen el trabajo real igual que en modo CLAUDE, así que el resultado de la ronda es el
mismo. Es la contingencia de la demo y lo que permite que las pruebas ejerciten el ciclo
agentivo completo.

Con la clave puesta usa `claude-opus-5` con pensamiento adaptativo, `effort` configurable
y respaldo server-side ante rechazo del clasificador de seguridad.

```
CLAUDE_MODEL=claude-opus-5     ANTHROPIC_API_KEY=...
CLAUDE_ESFUERZO=medium         SERVICIO_SALUD=Antofagasta
MODO_MOCK=true                 SEMILLA=20260806
```

---

## Agente de vigilancia (n8n)

El panel es reactivo: alguien tiene que estar mirándolo. Una bolsa de cupos no espera —un
cupo liberado a las 19:00 de un viernes, si nadie lo mira, se pierde.

El flujo de `n8n/flujo-vigia-cupos.json` revisa la bolsa cada 5 minutos, la convierte en
tickets clasificados por severidad, barre automáticamente lo que es legítimo automatizar y
avisa cuando hace falta una persona.

```
detectar → clasificar → priorizar → empujar hasta la compuerta  │  AUTORIZAR
              el agente de n8n hace todo esto                    │  una persona
```

**No existe ninguna ruta que apruebe.** No es que el flujo "decida no usarla":
`src/api/vigilancia.mjs` no exporta nada que resuelva una aprobación, y
`POST /api/vigilancia/barrer` se detiene apenas abre una autorización pendiente. Tres
pruebas lo verifican.

```bash
npm run n8n:levantar    # usa la instancia de Desktop\VSC
8n-local
npm run panel
# http://localhost:5678 → Import from File → n8n/flujo-vigia-cupos.json → activar
```

Ver [`n8n/README.md`](n8n/README.md) y [`REQUIREMENTS.md`](REQUIREMENTS.md).

---

**Gráficos:** SVG en línea, sin librerías. La paleta se validó con el script del skill de
dataviz **contra las superficies reales de este panel** (`#f6f6f6` claro / `#090909` oscuro),
no contra las del ejemplo: categórica 1-3 en todos los pares, rampa ordinal de 3 pasos y
divergente azul/rojo pasan todos los checks en ambos modos.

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
| **Ley 21.719** (vig. 01-12-2026) — derecho a no ser objeto de decisiones automatizadas | El sistema propone; una persona autoriza. Prueba automatizada que falla si se introduce auto-ejecución. |
| **Ley 20.584** — ficha clínica | La preconsulta no entra a la ficha sin validación profesional. Al modelo no le llega ningún dato clínico. |
| **Ley 19.628** (régimen vigente) | Datos 100 % sintéticos; ningún RUT, nombre, teléfono ni documento real. |
| **Ley 21.663** — ciberseguridad | Allowlist fija de herramientas, validación de entradas en el backend, auditoría append-only, secretos solo del lado servidor. |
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
src/datos/           carga de fuentes reales + generador de cohorte calibrada
src/dominio/         motor determinista: elegibilidad, orden, pasaporte, equidad
src/agentes/         cliente de Claude (+ modo MOCK), equipo y ciclo agentivo
src/motor/           orquestador transaccional, compuerta humana, ronda
src/api/             servidor sin dependencias + sesión interactiva del panel
src/debug.mjs        parámetros acotados del modo debug
n8n/                 agente de vigilancia (flujo importable + guía)
web/index.html       dashboard
tests/               40 pruebas: reglas, cumplimiento, modo debug y límite de n8n
```

---

## Estado

Construido y verificado: pipeline de datos reales, motor determinista, equipo de 6
agentes con allowlist por agente, orquestador transaccional en SQLite con compuerta
humana, auditoría append-only, auditoría de equidad, valorización económica con anclajes
citados, modo debug acotado, dashboard web operativo, agente de vigilancia en n8n, demo
comparada y 40 pruebas.

### Interfaz

El panel tiene seis pestañas —Panorama, Operación, Equidad, Impacto, Auditoría y Debug—
más una tira de recorrido que muestra en qué etapa del flujo está la ronda, con la
compuerta humana marcada en otro color.

El sistema de diseño reúne patrones de proyectos propios, **solo maquetación y tokens,
sin logos ni imágenes**:

| Patrón reutilizado | Origen |
|---|---|
| Escala de color, radios, tipografía y tema claro/oscuro | `KrateroiPagina` |
| Control segmentado y nota de fuente junto al dato | `MapaChileTodo` |
| Secciones con `aria-label` + `hidden`, foco visible | `GaWD` |

**Cero recursos externos:** ninguna fuente ni imagen se descarga, así que el panel se ve
igual sin red — que es exactamente la razón de existir del modo MOCK.

**Escalable:** agregar una pestaña es una entrada en el registro `PESTANAS` y nada más;
el tablist, los paneles, el `aria` y la navegación por teclado se derivan de esa lista.

**Accesible:** roles `tablist` / `tab` / `tabpanel`, navegación con flechas, Inicio y Fin,
región `aria-live` para anunciar cambios, salto al contenido, foco visible y respeto por
`prefers-reduced-motion`.

**Pendiente:** la corrida nacional de la auditoría de equidad sobre los 29 Servicios de
Salud, donde sí hay dispersión territorial suficiente.
