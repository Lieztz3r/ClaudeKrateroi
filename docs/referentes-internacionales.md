# Referentes internacionales: qué se extrajo y qué se descartó

Este documento registra de dónde viene cada pieza del sistema. No es una lista
de inspiraciones: cada entrada dice qué se copió, qué archivo del repositorio lo
implementa, y por qué las piezas que se dejaron fuera se dejaron fuera.

## Alcance y límite de la búsqueda

Se revisaron fuentes públicas de China, Japón, Alemania, Reino Unido y Portugal:
normativa sanitaria, comunicados de comisiones de salud, especificaciones
técnicas abiertas, evaluaciones de servicios de salud, documentación de producto
y prensa especializada.

Los dos últimos países se incorporaron en una segunda vuelta, buscando
específicamente lo que a los tres primeros les faltaba: **evidencia medida** de
qué reduce la inasistencia, y **modelos de garantía de plazo** para atención no
urgente.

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

## Reino Unido

Se incorporó en una segunda vuelta de la búsqueda, y aporta lo que a China,
Japón y Alemania les faltaba: **evidencia medida de qué funciona y advertencia
explícita de cómo se falsea el resultado**.

### 9. Partial booking — no agendar con meses de anticipación

Introducido por el Department of Health en 1999 en los *trusts* con esperas
superiores a 13 semanas. La idea: en vez de asignar una fecha lejana el día del
ingreso a la lista, se contacta al paciente **cuando el cupo está próximo** y se
acuerda la fecha con él.

El razonamiento es el mismo que sostiene este proyecto: una fecha asignada con
cinco meses de anticipación se desactualiza sola. La vida del paciente cambia,
el teléfono cambia, y la inasistencia que sigue no es negligencia — es la fecha
que envejeció.

**Se extrajo el principio.** Aquí el cupo se ofrece en el momento en que existe,
a alguien que declaró disponibilidad, con una ventana corta de aceptación. La
oferta nace y muere cerca de la atención.

**Y se extrajo también el fracaso, que es la parte útil.** La literatura de
evaluación es contundente: ningún *trust* lo implementó según la recomendación
completa. Las piezas que se saltaron fueron siempre las mismas — las cartas
recordatorias y las llamadas del personal administrativo, o sea **el trabajo
humano**. Se quedaron con la parte barata del diseño y luego midieron que el
diseño no rendía.

La lección para un piloto chileno es directa: si el circuito se implementa sin
la persona que llama, se está replicando el fracaso británico, no el diseño
británico.

### 10. Recordatorios, con la advertencia incluida

El NHS reporta que el envío de recordatorios reduce inasistencias **hasta en un
80 %**, con casos publicados: North Lincolnshire de 12,6 % a 1,2 %; Royal
Orthopaedic Hospital 35 % de reducción (10,9 % → 7,1 %) en nueve semanas; Guy's
y St Thomas' de 11,7 % a 10,4 % en seis meses. En 2021/22 la tasa nacional fue
7,6 % sobre 103 millones de citas.

Existe además evidencia experimental sobre **cómo redactar** el mensaje: dos
ensayos controlados aleatorizados en pacientes ambulatorios del Reino Unido
(N = 10.111 y N = 9.848, 2013–2014) compararon recordatorios que **declaran el
costo de la hora perdida** contra el texto habitual. *(El tamaño del efecto no
se pudo verificar contra el artículo original y por eso no se cita una cifra.)*

**Extraído con un límite deliberado.** El recordatorio se usa; declarar el costo
no. Un mensaje que le dice a una persona cuánto le cuesta al Estado su
inasistencia funciona como culpa, y en una población que falta por transporte,
cuidado de terceros o permiso laboral, la culpa no cambia la restricción.

**Y la advertencia, que es lo más valioso de toda la búsqueda.** El propio NHS
lo dice:

> *"low DNA rates are not always indicative of an accessible service design –
> for instance, if a service chooses to discharge patients most likely to DNA."*

Una tasa de inasistencia que baja porque el servicio dio de alta a quienes más
faltaban es una métrica que mejora mientras el sistema empeora. **En Chile ese
mecanismo tiene nombre y código**: la causal de egreso 8, "Dos inasistencias".
Está normada, es legítima, y aplicada sin vigilancia territorial produce
exactamente lo que el NHS describe.

Por eso el egreso por causal 8, desagregado por comuna y tramo FONASA, es una de
las métricas obligatorias del piloto —ver
[de-prototipo-a-piloto.md](de-prototipo-a-piloto.md)— y no un indicador de éxito.

---

## Portugal

### 11. Tempos Máximos de Resposta Garantidos

Portugal garantiza por norma un plazo máximo de respuesta para atención **no
urgente**, revisado en abril de 2026 y adaptado al Sistema Nacional de Acesso a
Consulta e Cirurgia (SINACC): 24 horas para consulta por enfermedad aguda en
atención primaria, 30 días para cirugía prioritaria, 180 para cirugía normal, y
24 horas para que atención primaria derive una sospecha oncológica o cardíaca. La
fiscalización pasó a la dirección ejecutiva del SNS.

**Por qué es el referente correcto para Chile.** El GES ya garantiza plazos, pero
sólo para las patologías cubiertas. La consulta de especialidad no GES —que es
justamente donde vive la lista de espera que este proyecto atiende— no tiene
garantía de plazo. Portugal muestra un modelo donde la garantía es general y la
fiscalización, centralizada.

**No se extrajo ningún mecanismo, y es a propósito.** Una garantía de plazo se
crea por ley, no por software. Lo que sí cambia es qué dato vale la pena exponer:
un sistema que ya calcula días de espera por especialidad y establecimiento está
produciendo, sin costo adicional, la medición que una garantía necesitaría para
ser fiscalizable. Es una capacidad latente, no una funcionalidad ofrecida.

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
| Oferta cercana a la atención | Partial booking (UK) | No encontrado | ventana de oferta |
| Vigilar el egreso por inasistencia | NHS England (UK) | Causal 8, sin vigilancia | métrica de piloto |
| Medición fiscalizable de plazos | TMRG / SINACC (PT) | Sólo GES | capacidad latente |
| Orden por llegada | 候补挂号 / Doctolib | — | **descartado** |
| Aviso simultáneo a 8 personas | Doctolib (DE) | — | **descartado** |
| Tótem de autodiagnóstico | varios (CN) | — | **descartado** |
| Declarar el costo de la inasistencia | ECA, NHS (UK) | — | **descartado** |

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

Esta sección creció hasta merecer documento propio:
**[de-prototipo-a-piloto.md](de-prototipo-a-piloto.md)**, que enumera seis
bloqueadores con norma, responsable y orden de dependencia, y las seis métricas
que un piloto tendría que medir.

Lo que corresponde dejar dicho aquí, porque nace de esta búsqueda:

- **La traducción a FHIR usando ISiK como base es la contribución más
  transferible del proyecto**, porque CL Core —la guía nacional— no define
  `Appointment`, `Slot` ni `Schedule`. El hueco existe y está documentado.
- **Implementar el circuito sin la persona que llama es replicar el fracaso
  británico**, no el diseño británico.
- **El egreso por causal 8 es métrica de vigilancia, no de éxito.**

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

**Reino Unido**
- [NHS England · Reducing did not attends (DNAs) in outpatient services](https://www.england.nhs.uk/long-read/reducing-did-not-attends-dnas-in-outpatient-services/) — cifras nacionales, casos publicados y la advertencia sobre dar de alta a quien más falta
- [Partial booking: is it flawed?](https://www.primescholars.com/articles/partial-booking-is-it-flawed-100257.html) — evaluación del programa de 1999 y de qué piezas se omitieron al implementarlo
- [Stating appointment costs in SMS reminders reduces missed hospital appointments](https://researchportal.ukhsa.gov.uk/en/publications/stating-appointment-costs-in-sms-reminders-reduces-missed-hospita/) — dos ensayos controlados aleatorizados; mecanismo descartado, ver arriba

**Portugal**
- [SNS24 · Tempos Máximos de Resposta Garantidos](https://www.sns24.gov.pt/guia/direitos-e-deveres-do-utente/tempos-maximos-de-resposta-garantidos-tmrg-no-acesso-a-cuidados-de-saude-no-servico-nacional-de-saude/)
- [ERS · TMRG, preguntas frecuentes](https://www.ers.pt/pt/utentes/perguntas-frequentes/faq/tempos-maximos-de-resposta-garantidos-tmrg)
- [ECO · nuevos plazos máximos del SNS adaptados al SINACC (abril 2026)](https://eco.sapo.pt/2026/04/01/sns-tem-novos-tempos-maximos-de-resposta-para-consultas-e-cirurgias/)

**Chile**
- [Thomson Reuters · Ley 21.719 y la reconstrucción del derecho chileno de protección de datos](https://www.thomsonreuters.cl/es-cl/soluciones-juridicas/biblioteca-contenido-legal/ley-21719-y-la-reconstruccion-del-derecho-chileno-de-proteccion-de-datos-personales)
- [Norma Técnica para el Registro de las Listas de Espera, v0.0.11 (SSMSO)](https://www.ssmso.cl/tmpArchivos/SIDRA/NORMA%20TECNICA%20RLE_v0.0.11.pdf) — campos del registro, `PrioridadDestino`, causales de egreso 0–17
- [MINSAL · Repositorio Nacional de Listas de Espera](https://www.minsal.cl/rnle/)
- [HL7 Chile · CL Core (FHIR R4)](https://hl7chile.cl/fhir/ig/clcore/) — no define `Appointment`, `Slot` ni `Schedule`
- [MINSAL · Ley 21.668 de interoperabilidad de fichas clínicas](https://www.minsal.cl/ley-de-interoperabilidad-de-fichas-clinicas-fue-publicada-en-el-diario-oficial/)
