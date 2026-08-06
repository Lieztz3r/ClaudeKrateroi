# Referentes internacionales: qué se extrajo y qué se descartó

Este documento registra de dónde viene cada pieza del sistema. No es una lista
de inspiraciones: cada entrada dice qué se copió, qué archivo del repositorio lo
implementa, y por qué las piezas que se dejaron fuera se dejaron fuera.

## Alcance y límite de la búsqueda

Se revisaron fuentes públicas de China, Japón y Alemania: normativa sanitaria,
comunicados de comisiones de salud, especificaciones técnicas abiertas,
documentación de producto y prensa especializada.

**No es demostrable que algo "no existe en Chile".** Puede haber pilotos
internos, desarrollos hospitalarios no publicados o empresas en etapa privada.
Lo que sí se puede afirmar es que, en fuentes públicas, no se encontró un
despliegue chileno que combine agenda por bloques de 30 minutos, cola de
suplencia por bloque, orden por prioridad clínica y compuerta humana explícita.
Piezas sueltas sí existen; el circuito completo no apareció.

---

## China

### 1. 分时段预约 — cita por tramo horario

La normativa de Beijing para agendamiento ambulatorio exige que las
instituciones de nivel 2 y superior entreguen el cupo con **precisión menor o
igual a 30 minutos**, no "por la mañana".

Esto parece un detalle administrativo y es la decisión estructural de todo el
sistema. Sin hora concreta, un cupo es intercambiable con cualquier otro de la
misma especialidad, la franja del paciente no significa nada y una cola por
bloque no puede existir.

**Se extrajo tal cual.** `src/dominio/agenda.mjs`, constante `MINUTOS_BLOQUE`.

### 2. 统一号源池 — pozo unificado de cupos

Los cupos no son del médico ni del canal que los entregó: pertenecen a un pozo
común que se reparte por reglas y **se recupera cuando alguien anula**. Beijing
reporta más de 200 hospitales de nivel 2 y 3 con sus cupos conectados
directamente a la plataforma única de la ciudad, y 299 hospitales con horario
unificado de liberación.

Además —y esto es lo más transferible— **la mitad de los cupos de los hospitales
públicos de nivel 3 se libera anticipadamente hacia la atención primaria**. Es
decir: el nivel primario tiene cupos reservados que puede agendar directamente,
en vez de emitir una derivación que cae en una lista.

**Se extrajo el pozo.** La bolsa de cupos (`estado = 'EN_BOLSA'`) es esto.
**No se extrajo la reserva para primaria**: exige acuerdos de red que un
prototipo no puede simular sin inventarlos. Queda anotado como la extensión de
mayor impacto potencial.

### 3. 候补挂号 — inscripción en lista de suplencia

Cuando un bloque está lleno, la persona no se va con las manos vacías: queda
inscrita en la cola de ese bloque, y si alguien anula, el sistema la considera.
El caso mejor documentado es el servicio de la app oficial del Primer Hospital
Afiliado de la Universidad Sun Yat-sen, con 257.000 agendamientos exitosos por
esta vía y una tasa de éxito sobre 80 %.

**Se extrajo con una modificación deliberada y central.**

En el original, la cola se resuelve **por orden de llegada**. Aquí no.

En un sistema con prioridad clínica y con personas que llevan tres años
esperando, el orden de llegada premia a quien tiene datos móviles, tiempo libre
y costumbre de revisar una app. Es un filtro socioeconómico disfrazado de
neutralidad procesal. El orden lo da el motor determinista por prioridad
institucional y luego antigüedad — `src/dominio/reglas.mjs`, función `ordenar`.

Lo que sí se conserva del original es lo que hace útil la cola: **demanda
declarada por bloque**. Saber que catorce personas quieren esa hora del jueves
es lo que convierte una anulación en una reasignación de treinta segundos en
vez de en una búsqueda. `inscribirEnCola` en `src/dominio/agenda.mjs`.

También se copió el **tope de solicitudes activas por persona**. Sin tope, quien
tiene tiempo se inscribe en toda la agenda y la cola deja de medir demanda para
medir disponibilidad de celular.

### 4. AI预问诊 — preconsulta conversacional

Después de conseguir la cita, el paciente responde una entrevista breve y el
sistema genera una ficha estructurada que llega al puesto del profesional.

**Se extrajo, con una regla que el original no declara**: cada campo arrastra su
procedencia — `DOCUMENTO`, `DECLARADO` o `FALTANTE`. No existe la categoría
"inferido". `src/agentes/equipo.mjs`, agente `preconsulta`.

### Lo que se descartó de China

- **Tótems de autodiagnóstico.** Hardware, mantención, y el problema que
  resuelven no es el chileno.
- **Cola por orden de llegada.** Ver arriba.
- **Asistente conversacional de recorrido completo.** Hacer que un agente
  responda cualquier cosa sobre cualquier trámite es la forma más rápida de que
  responda una pregunta clínica que no le corresponde.

---

## Japón

### 5. 順番受付 con posición en vivo — el modelo i-Ticket

Los sistemas japoneses de turno remoto (i-Ticket declara más de 2,5 millones de
usuarios mensuales) permiten al paciente tomar número desde el teléfono y ver
**cuántas personas van antes que él, en tiempo real**, con aviso cuando se
acerca su turno. La consecuencia operativa es que la gente espera en su casa y
llega poco antes.

**Se extrajo el principio, no el producto.** El principio es: *una cola cuya
posición no se ve produce ansiedad y produce inasistencia.* En el panel, cada
bloque publica su cola y el paciente propuesto recibe su lugar en el orden.
`web/js/vistas/agenda.js`, columna "En cola".

Lo que **no** se copió es la posición individual publicada al paciente. En un
sistema donde el orden depende de prioridad clínica, decirle a alguien "usted es
el 7º" invita a la pregunta "¿por qué el 6º pasó antes que yo?", cuya respuesta
honesta es información clínica de otra persona.

### 6. 空き枠通知 — aviso de hueco liberado

Las clínicas japonesas permiten inscribirse para recibir aviso automático cuando
se libera un hueco en una fecha deseada. Es la versión ligera de 候补挂号 y
funciona sobre agendas privadas.

**Se extrajo el disparador.** El evento "se liberó un cupo" empuja de inmediato
al agente de vigilancia en vez de esperar al sondeo siguiente: `publicar(...,
{ empujar: true })` en `src/api/sesion.mjs`.

---

## Alemania

### 7. ISiK Terminplanung — el estándar, y es código abierto de verdad

El módulo de agendamiento del estándar ISiK, publicado por **gematik** (la
agencia de la infraestructura telemática alemana), está en GitHub bajo **Apache
2.0**: `gematik/spec-ISiK-Terminplanung`. Define en FHIR R4 la consulta de
disponibilidad, la reserva, la gestión de citas y la notificación de cambios.

Esto no es una inspiración conceptual: es una especificación reutilizable, con
guía de implementación y ejemplos, que Chile podría adoptar sin negociar
licencias.

**Se extrajo el modelo de datos.** Los nombres de `src/dominio/agenda.mjs` mapean
uno a uno:

| Este repositorio | FHIR / ISiK |
|---|---|
| agenda del prestador | `Schedule` |
| bloque de 30 min | `Slot` |
| `estado: LIBRE / COMPLETO / LIBERADO` | `Slot.status: free / busy / free-busy-unavailable` |
| hora confirmada de un paciente | `Appointment` |

La consecuencia práctica: migrar este prototipo a FHIR es traducción, no
rediseño. Para un piloto con un prestador real, esa diferencia son meses.

### 8. Terminservicestelle 116117 — la garantía de plazo

Alemania opera desde 2016 un servicio nacional de intermediación de horas. El
médico de cabecera emite una derivación con **código de urgencia**
(`Dringlichkeitscode`), y con ese código el servicio está obligado a conseguir
una hora de especialista dentro de un plazo — cuatro semanas, con la mediación
en un máximo de 35 días. El paciente accede por teléfono 24/7, web o app.

**No se extrajo como funcionalidad**, porque una garantía de plazo es una
decisión de política pública y no algo que un prototipo pueda implementar.

**Sí se extrajo la idea de fondo**: la urgencia viaja **con la derivación**, la
declara un profesional y el sistema de agendamiento la obedece — no la calcula.
Es exactamente la regla que aquí impide que el modelo toque la prioridad:
`prioridad` llega como dato de entrada y `origenPrioridad` queda registrado.

### Lo que se descartó de Alemania

**La lista de espera de Doctolib.** Su mecanismo es: un algoritmo revisa cada
diez minutos si hubo anulaciones y avisa a **las ocho primeras personas
simultáneamente**, ordenadas por hora de inscripción; el cupo no queda reservado
para nadie y gana quien reaccione primero.

Es un buen diseño para una agenda privada y sería un mal diseño para el sistema
público chileno, por dos razones:

1. **Es una carrera.** Ocho personas compiten por una hora. Quien tiene mejor
   conexión y está mirando el teléfono gana. La antigüedad en lista y la
   prioridad clínica no participan.
2. **Sobre-notifica.** Siete de las ocho reciben un aviso que no conduce a nada.
   Repetido, entrena a la gente a ignorar los avisos del sistema de salud.

Aquí el cupo se **bloquea** para un solo candidato mientras dura la oferta
(`MINUTOS_BLOQUE_CUPO`), con un índice único en la base que hace imposible que
dos personas lo tengan a la vez, y si no prospera pasa al siguiente. Una oferta
a la vez, sin carrera.

---

## Resumen: pieza por pieza

| Pieza | Origen | ¿Existe en Chile? | Dónde está aquí |
|---|---|---|---|
| Bloque de 30 min | 分时段预约 (CN) | No como estándar exigido | `dominio/agenda.mjs` |
| Pozo unificado de cupos | 统一号源池 (CN) | Parcial, por establecimiento | bolsa `EN_BOLSA` |
| Cola de suplencia por bloque | 候补挂号 (CN) | No encontrado | `inscribirEnCola` |
| Tope de solicitudes por persona | 候补挂号 (CN) | No aplica | `maxPorPaciente` |
| Preconsulta estructurada | AI预问诊 (CN) | No encontrado | agente `preconsulta` |
| Cola con posición visible | i-Ticket (JP) | Parcial (Portal del Paciente) | vista Agenda |
| Aviso inmediato de hueco | 空き枠通知 (JP) | Sí, por WhatsApp en algunos recintos | webhook a n8n |
| `Schedule` / `Slot` / `Appointment` | ISiK, gematik (DE) | No adoptado | `dominio/agenda.mjs` |
| Urgencia que viaja con la derivación | TSVG / 116117 (DE) | Sí, priorización MINSAL | `prioridad` de entrada |
| Orden por llegada | 候补挂号 / Doctolib | — | **descartado** |
| Aviso simultáneo a 8 personas | Doctolib (DE) | — | **descartado** |
| Tótem de autodiagnóstico | varios (CN) | — | **descartado** |

---

## Viabilidad jurídica en Chile

Las tres piezas nuevas —agenda por bloques, cola de suplencia y flujos en n8n—
no cambian el análisis de fondo, pero mueven dos cosas.

**1. La cola de suplencia es una lista de personas identificables asociadas a
una especialidad.** Eso es dato personal relativo a la salud, es decir, dato
sensible. En este prototipo la cola guarda **sólo el código sintético** del
paciente y no viaja al modelo ni al canal de avisos. En un piloto real:
consentimiento específico para la inscripción, vigencia, revocación en un paso y
registro de accesos.

**2. La automatización avanzó, y por eso el corte importa más.** Los flujos de
n8n ahora encadenan agentes solos. Lo que **no** hacen —y hay una prueba que
falla si alguien lo intenta— es cruzar la compuerta: no existe ruta que apruebe,
que bloquee un cupo o que confirme una asignación desde un proceso automático.

Ese corte no es una preferencia de diseño. La **Ley 21.719**, publicada el 13 de
diciembre de 2024 y **vigente desde el 1 de diciembre de 2026**, crea la Agencia
de Protección de Datos Personales y reconoce el derecho a no ser objeto de
decisiones basadas únicamente en tratamiento automatizado que produzcan efectos
jurídicos o afecten significativamente. Reasignar la hora de atención de una
persona que lleva 400 días esperando afecta significativamente.

El resto del análisis —Ley 20.584 y su modificación por la Ley 21.541 sobre
salud digital, Ley 21.663 sobre ciberseguridad, y la clasificación de software
como dispositivo médico ante el ISP— está en [`REQUIREMENTS.md`](../REQUIREMENTS.md).

**Sobre ISiK específicamente:** adoptar un perfil FHIR alemán no tiene obstáculo
legal. Apache 2.0 permite uso, modificación y redistribución. Lo que sí exige
trabajo es la adaptación de vocabularios: identificadores de paciente, catálogo
de prestaciones y códigos de establecimiento son chilenos y no alemanes.

---

## Lo que falta para un piloto

En orden de dependencia, no de dificultad:

1. **Autenticación fuerte del profesional.** Hoy la identidad se declara, no se
   verifica. La Ley 21.663 lo exige antes de cualquier dato real.
2. **Persistencia y auditoría fuera de memoria.** Hoy la auditoría se pierde al
   reiniciar. Un registro append-only que no sobrevive a un reinicio no es un
   registro.
3. **Consentimiento y revocación de la inscripción en cola.**
4. **Traducción a FHIR usando ISiK como base**, con vocabularios chilenos.
5. **Convenio con un prestador** que fije quién es responsable del tratamiento y
   quién encargado, antes de que un solo dato real entre al sistema.

---

## Fuentes

**China**
- [Beijing · Norma de gestión del servicio de cita ambulatoria](https://www.beijing.gov.cn/zhengce/zhengcefagui/202301/t20230131_2909194.html) — precisión de 30 minutos por tramo
- [Beijing · Plan 2024 de mejora del servicio médico](https://www.beijing.gov.cn/zhengce/zcjd/202403/t20240325_3599382.html) — más de 200 hospitales con cupos conectados a la plataforma única
- [Comisión de Salud de Beijing · 299 hospitales con horario unificado](https://wjw.beijing.gov.cn/xwzx_20031/mtjj/202502/t20250213_4009773.html) — mecanismo de suplencia por devolución de cupo
- [HIT专家网 · diseño del sistema de agendamiento y del pozo de cupos](https://www.hit180.com/31234.html)

**Japón**
- [CLIUS · i-Ticket: funciones, tarifas e integración](https://clius.jp/mag/2020/12/08/reserve-system-iticket/) — turno remoto y posición en vivo
- [DOC WEB · sistemas de turno y espera para clínicas](https://doctokyo.jp/clinic/listicle/reservation_waiting/)
- [Square · gestión de lista de espera en sistemas de reserva](https://squareup.com/jp/ja/townsquare/wait-list-management) — aviso automático de hueco liberado

**Alemania**
- [gematik/spec-ISiK-Terminplanung](https://github.com/gematik/spec-ISiK-Terminplanung) — Apache 2.0, FHIR R4
- [Guía de implementación ISiK Terminplanung](https://simplifier.net/guide/isik-terminplanung-v4/ImplementationGuide-markdown-Datenobjekte-Operations?version=current)
- [Perfiles base alemanes · Terminplanung (Appointment, Schedule, Slot)](https://ig.fhir.de/basisprofile-de/1.5.0/ig-markdown-Ressourcen-Extern-Terminplanung.html)
- [KBV · intermediación de horas 116117](https://www.kbv.de/praxis/praxisfuehrung/terminvermittlung)
- [Verbraucherzentrale · hora de especialista en 4 semanas y código de urgencia](https://www.verbraucherzentrale.de/wissen/gesundheit-pflege/aerztinnen-und-kliniken/termin-beim-facharzt-nach-4-wochen-so-vermittelt-sie-die-nummer-116-117-12494)
- [Doctolib · funcionamiento de la lista de espera](https://doctolib.zendesk.com/hc/de/articles/210663826-Die-Warteliste-f%C3%BCr-Ihre-Patient-innen) — descartado, ver arriba

**Chile**
- [Thomson Reuters · Ley 21.719 y la reconstrucción del derecho chileno de protección de datos](https://www.thomsonreuters.cl/es-cl/soluciones-juridicas/biblioteca-contenido-legal/ley-21719-y-la-reconstruccion-del-derecho-chileno-de-proteccion-de-datos-personales)
