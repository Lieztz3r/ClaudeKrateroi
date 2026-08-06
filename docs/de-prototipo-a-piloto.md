# De prototipo a piloto: lo que falta, y en qué orden

Este documento no celebra lo construido. Enumera lo que **impide** poner esto
frente a pacientes reales, con nombre, norma y responsable, ordenado por lo que
bloquea a lo demás.

El prototipo corre sobre una cohorte sintética. Todo lo que sigue es la
distancia entre eso y un piloto en un Servicio de Salud.

---

## Resumen: los seis bloqueadores

| # | Bloqueador | Naturaleza | Bloquea a |
|---|---|---|---|
| 1 | El vocabulario de prioridad no era el de la norma | Técnico | 2, 3 |
| 2 | No existe perfil FHIR chileno de agenda | Estándar | 3 |
| 3 | Sin convenio ni acceso al registro real | Institucional | 4, 5, 6 |
| 4 | Ley 21.719 en vigor el 01-12-2026 | Jurídico | 6 |
| 5 | Ley 21.663: salud es servicio esencial | Jurídico | 6 |
| 6 | ¿Es esto un dispositivo médico? | Regulatorio | — |

El 1 ya está corregido en este repositorio. Los otros cinco no se resuelven
escribiendo código.

---

## 1. El vocabulario de prioridad no era el de la norma — CORREGIDO

**Qué pasaba.** El motor ordenaba con cuatro bandas propias —`URGENTE`, `ALTA`,
`MEDIA`, `BAJA`— y `RANGO_PRIORIDAD[banda]` devolvía `undefined` para cualquier
otra cosa. El comparador hacía `undefined - undefined`, o sea `NaN`, y un
comparador que devuelve `NaN` se comporta como si dijera "son iguales": el orden
resultante deja de ser reproducible.

En un sistema cuyo argumento central es que el orden se puede auditar, eso no es
un detalle de implementación.

**Por qué no era hipotético.** La norma técnica del registro nacional de listas
de espera define el campo `PrioridadDestino` con cuatro valores:

```
0  Sin Prioridad
1  Alta
2  Media
3  Baja
```

y dice, literalmente, que es *"Obligatorio (1,2,3) para Agendamiento. Para
Ingresos el valor por defecto es 0"*.

Es decir: **en una carga real desde el registro, el caso más común llega sin
banda**. No es un dato corrupto ni un caso borde — es el estado normal de una
interconsulta recién ingresada. El primer archivo real habría entrado por la
rama rota.

Además, `URGENTE` no existe en el registro. Es una categoría interna del
prestador que, al exportar, colapsa a `1 Alta`. El sistema la usaba como si
fuera parte del vocabulario oficial.

**Qué se hizo.**

- `SIN_PRIORIDAD` se incorporó a la tabla con peso `0`, y se documentó su
  correspondencia con el registro en `PRIORIDAD_RNLE`
  ([src/dominio/reglas.mjs](../src/dominio/reglas.mjs)).
- `rangoDe()` devuelve `null` —no `undefined`— para una banda fuera del
  vocabulario, y `ordenar()` la trata como peso `0`. Un dato malo perjudica a su
  propio registro; ya no desordena los demás.
- Dos pendientes nuevos, ninguno de los cuales descarta al paciente:
  `PRIORIDAD_PENDIENTE` (llegó sin banda, y la norma la exige asignada
  justo al agendar, que es lo que el sistema está por hacer) y
  `PRIORIDAD_NO_NORMADA` (la banda no corresponde a ninguna del registro).
- Cuatro pruebas en [tests/reglas.test.mjs](../tests/reglas.test.mjs), una de
  las cuales ordena el mismo conjunto en dos órdenes de entrada distintos y
  exige el mismo resultado.

**Lo que queda.** El mapeo inverso —de nuestras bandas a los códigos numéricos
al exportar— existe como tabla pero no como escritor. No hay nada que exportar
todavía, y escribir un exportador contra un registro cuyo formato real no hemos
visto sería inventar.

---

## 2. No existe perfil FHIR chileno de agenda

**El hallazgo.** [CL Core](https://hl7chile.cl/fhir/ig/clcore/), la guía nacional
de interoperabilidad basada en FHIR R4, define perfiles para `Patient`
(`CorePacienteCl`), `Practitioner` (`CorePrestadorCl`), `Organization`
(`CoreOrganizacionCl`), `Location` (`CoreLocalizacionCl`), `PractitionerRole`
(`CoreRolClinicoCl`) y `Encounter` (`EncounterCL`).

**No define `Appointment`. No define `Slot`. No define `Schedule`.**

Los tres recursos que este proyecto necesita son exactamente los tres que la
guía nacional todavía no cubre. La Ley 21.668 obliga a la interoperabilidad de
fichas clínicas, y el MINSAL ya tiene FHIR en producción —el NID para el índice
maestro de pacientes, el SNRE para receta electrónica— pero la agenda no está
perfilada.

**Por qué importa.** Sin perfil nacional, cada integración con un HIS chileno se
negocia campo por campo. Es la diferencia entre "conectamos con el sistema del
hospital" como tarea de una semana y como proyecto de seis meses.

**La salida, y es lo más transferible que tiene este proyecto.** Alemania ya
resolvió esto y lo publicó bajo Apache 2.0:
[gematik/spec-ISiK-Terminplanung](https://github.com/gematik/spec-ISiK-Terminplanung),
Stufe 4 (v4.0.3), sobre FHIR 4.0.1. Cubre consulta de disponibilidad, reserva,
notificación de cambios de cita y alta del paciente en el sistema de agenda: el
circuito completo de lo que aquí hace falta.

La propuesta concreta no es "usar ISiK". Es **derivar un perfil chileno de
`Slot`, `Schedule` y `Appointment` a partir de ISiK**, sustituyendo los
identificadores alemanes por los nacionales:

| ISiK (Alemania) | Equivalente chileno |
|---|---|
| Identificador de paciente | RUN, vía `CorePacienteCl` |
| Identificador de establecimiento | Código DEIS, vía `CoreLocalizacionCl` |
| Codificación de prestación | Códigos de especialidad de la norma 118 |
| Identificador de profesional | Registro de la Superintendencia, vía `CorePrestadorCl` |

Es trabajo de especificación, no de programación, y su destinatario natural es
HL7 Chile, no este repositorio. Pero es la contribución que sobrevive aunque el
prototipo no prospere.

---

## 3. Sin convenio ni acceso al registro real

Esto no es un problema técnico y no tiene atajo.

**Lo que hace falta:**

- Un Servicio de Salud dispuesto a firmar. El sistema no manipula la lista de
  espera: la lee, propone y espera autorización. Aun así toca datos sensibles de
  salud y necesita convenio.
- Acceso al registro. El registro nacional de listas de espera se alimenta desde
  los sistemas locales; la integración es contra el HIS o el motor SIDRA del
  establecimiento, no contra un endpoint nacional.
- Un comité de ética, si el piloto va a medir resultados y publicarlos.
- Definición de quién es el responsable del tratamiento de datos y quién el
  encargado. Bajo la Ley 21.719 no es una formalidad: determina quién responde.

**Un dato que ordena las prioridades del piloto.** La Contraloría ha auditado
los egresos de listas de espera en hospitales públicos. El punto sensible no es
cuántos pacientes entran: es **con qué respaldo salen**. La norma exige, para
egresar, que el registro consigne

> *"nombre y run de la persona contactada, día de llamada o entrevista, teléfono
> contactado si corresponde y la respuesta recibida"*

Ese requisito es, casi literalmente, el registro de auditoría que este sistema
ya produce por diseño. Es el argumento más fuerte para convencer a un Servicio:
no le estamos pidiendo que confíe en un algoritmo, le estamos ofreciendo la
trazabilidad que la Contraloría le exige y que hoy vive en planillas.

---

## 4. Ley 21.719 — en vigor el 01-12-2026

Publicada el 13-12-2024, entra en vigencia completa el **01-12-2026** y crea la
Agencia de Protección de Datos Personales. Los datos de salud son datos
sensibles. Las multas llegan a 20.000 UTM y, en reincidencia, a un porcentaje de
los ingresos anuales.

Lo que toca directamente a este sistema es el **derecho a no ser objeto de
decisiones automatizadas** y el derecho a impugnarlas.

**Cómo está resuelto en el diseño, y qué queda pendiente:**

| Exigencia | Estado |
|---|---|
| Ninguna decisión con efecto sin intervención humana | Resuelto: la compuerta de autorización es la única vía a un efecto |
| Explicación de por qué se propuso a esta persona | Resuelto: cada descarte tiene código y texto; no existe "el sistema lo descartó" |
| Trazabilidad de qué se consideró | Resuelto: la auditoría es append-only y la traza se reconstruye desde ahí |
| Derecho a impugnar | **Pendiente**: existe el registro para sostener una impugnación, no el canal para presentarla |
| Evaluación de impacto en protección de datos | **Pendiente**: es documento, no código, y hoy no está escrito |
| Responsable y encargado designados | **Pendiente**: depende del convenio (bloqueador 3) |

Que el modelo no ordene no es una decisión estética. Es lo que permite afirmar
que la priorización clínica no depende de una salida no reproducible.

---

## 5. Ley 21.663 — salud es servicio esencial

La Ley Marco de Ciberseguridad incluye a **salud** entre los sectores de
servicios esenciales. La ANCI opera desde enero de 2025 y 2026 es su primer año
fiscal completo de fiscalización.

Las obligaciones relevantes para un piloto: medidas técnicas y organizativas,
plan de respuesta a incidentes, y reporte a la ANCI con **3 horas** para la
alerta temprana desde la detección y **72 horas** para el reporte completo.

Un sistema que lee la lista de espera de un hospital es superficie de ataque de
ese hospital. Lo que el prototipo no tiene y un piloto necesita: autenticación
fuerte del funcionario que autoriza, cifrado en tránsito y reposo, segregación
de ambientes, y un procedimiento de notificación que cumpla las 3 horas.

Nada de esto es investigación. Es trabajo conocido que todavía no está hecho.

---

## 6. ¿Es esto un dispositivo médico?

**La pregunta sin responder.** El Instituto de Salud Pública regula el software
como dispositivo médico. El criterio internacional habitual es la finalidad
declarada: si el software está destinado a diagnóstico, tratamiento o a informar
decisiones clínicas, cae dentro; si es gestión administrativa, no.

**El argumento de que este sistema queda fuera:** no diagnostica, no trata, no
altera la indicación clínica y no modifica el orden de prioridad —lo aplica tal
como viene definido. Gestiona la asignación de un cupo administrativo que ya
existía.

**El argumento de que podría quedar dentro:** el agente de preconsulta resume
antecedentes que un profesional lee antes de la atención. Ahí la frontera se
vuelve discutible.

**Consecuencia de diseño, ya aplicada.** La preconsulta produce un resumen
descriptivo y explícitamente no emite orientación clínica ni sugiere conducta.
Mantener esa frontera nítida no es cautela decorativa: es lo que sostiene la
respuesta si el ISP pregunta.

**Lo honesto:** no hay pronunciamiento del ISP sobre este caso y no lo vamos a
sustituir con una opinión. Una consulta formal es un paso barato y temprano.

---

## Lo que el piloto tendría que medir

Un piloto que sólo cuente cupos recuperados no prueba lo que importa.

1. **Cupos recuperados** — la métrica obvia, y la que menos dice sola.
2. **Tiempo entre anulación y reasignación** — mide si el circuito es más rápido
   que el teléfono, que es lo único que justifica automatizarlo.
3. **Tasa de aceptación de la oferta** — si es baja, el sistema está ofreciendo
   mal, no los pacientes rechazando.
4. **Distribución territorial de los cupos recuperados** — contra la
   distribución de la lista de espera. Si diverge, el sistema está concentrando
   beneficio.
5. **Egresos por causal 8 ("Dos inasistencias")** — desagregado por comuna y
   tramo FONASA. Es el indicador de captura del sistema, y viene directamente de
   una advertencia del NHS que conviene citar entera:

   > *"low DNA rates are not always indicative of an accessible service design –
   > for instance, if a service chooses to discharge patients most likely to
   > DNA."*

   Una lista que mejora porque expulsa a quien más le cuesta llegar mejora en el
   papel y empeora en la realidad. La causal 8 del registro chileno es
   exactamente ese mecanismo, y por eso hay que vigilarla, no celebrarla.
6. **Tasa de completitud por establecimiento emisor** — ya implementada en el
   módulo de equidad, y publicable.

---

## Orden propuesto

**Ahora, sin convenio y sin costo:**

- Consulta formal al ISP sobre calificación del software. *(bloqueador 6)*
- Borrador del perfil FHIR de agenda derivado de ISiK, presentado a HL7 Chile.
  *(bloqueador 2)*
- Evaluación de impacto en protección de datos. *(bloqueador 4)*

**Con un Servicio de Salud interesado:**

- Convenio, designación de responsable y encargado. *(bloqueador 3)*
- Endurecimiento de seguridad contra Ley 21.663. *(bloqueador 5)*
- Integración contra el HIS o el motor local, no contra el registro nacional.

**Sólo después:**

- Piloto acotado a una especialidad y un establecimiento, con las seis métricas
  de arriba medidas desde el primer día.

---

## Fuentes

- Norma Técnica N° 118, Res. Ex. N° 502 del 20-04-2011, MINSAL — registro y
  gestión de listas de espera; causales de egreso ampliadas por el Ordinario A22
  N° 3.702 de 2014 de la Subsecretaría de Redes Asistenciales.
- [Norma Técnica para el Registro de las Listas de Espera, v0.0.11 (SSMSO)](https://www.ssmso.cl/tmpArchivos/SIDRA/NORMA%20TECNICA%20RLE_v0.0.11.pdf)
  — estructura de campos, `PrioridadEnvio` / `PrioridadDestino`, causales 0–17.
- [Repositorio Nacional de Listas de Espera, MINSAL](https://www.minsal.cl/rnle/)
- [HL7 Chile — CL Core (FHIR R4)](https://hl7chile.cl/fhir/ig/clcore/)
- [gematik/spec-ISiK-Terminplanung](https://github.com/gematik/spec-ISiK-Terminplanung)
  — Apache 2.0, Stufe 4.
- [MINSAL — Ley 21.668 de interoperabilidad de fichas clínicas](https://www.minsal.cl/ley-de-interoperabilidad-de-fichas-clinicas-fue-publicada-en-el-diario-oficial/)
- Ley 21.719, publicada 13-12-2024, vigencia 01-12-2026.
- Ley 21.663, Marco de Ciberseguridad; ANCI operativa desde enero 2025.
- [NHS England — Reducing did not attends (DNAs) in outpatient services](https://www.england.nhs.uk/long-read/reducing-did-not-attends-dnas-in-outpatient-services/)
