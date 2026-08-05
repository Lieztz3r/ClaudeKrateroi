# Dependencias y librerías

Inventario completo de lo que el proyecto necesita para correr. La lista corta:
**Node.js 24 y un solo paquete de npm.** Todo lo demás son módulos internos de Node.

---

## 1. Runtime

| Requisito | Versión | Por qué esa versión |
|---|---|---|
| **Node.js** | **>= 24.0.0** | `node:sqlite` es estable desde Node 24. En Node 22 existe pero es experimental y la API puede cambiar. |
| npm | >= 10 | Solo para instalar el único paquete. |

Verificado en Node `v24.13.0`, npm `11.6.2`, Windows 11.

```bash
node -v    # debe decir v24.x o superior
```

---

## 2. Dependencias de npm

Una sola, y se carga de forma diferida.

| Paquete | Versión | Uso | ¿Obligatorio? |
|---|---|---|---|
| `@anthropic-ai/sdk` | `^0.115.0` | Cliente oficial de la API de Claude. Se importa con `await import()` únicamente cuando hay que hacer una llamada real. | **No** para el modo MOCK |

```bash
npm install
```

**El modo MOCK no necesita esta dependencia ni red.** Es deliberado: la demo tiene
que correr aunque falle la conexión del recinto, y las pruebas no deben gastar
tokens. El SDK solo se carga si hay `ANTHROPIC_API_KEY`.

### Dependencias transitivas

Las trae `@anthropic-ai/sdk`; no se usan directamente:

```
@anthropic-ai/sdk@0.115.0
├── json-schema-to-ts@3.1.1
│   ├── @babel/runtime@7.29.7
│   └── ts-algebra@2.0.0
├── standardwebhooks@1.0.0
│   ├── @stablelib/base64@1.0.1
│   └── fast-sha256@1.3.0
└── zod (opcional, no instalada)
```

### Sin dependencias de desarrollo

No hay bundler, transpilador, linter ni framework de pruebas. Se usa el
ejecutor de pruebas propio de Node (`node --test`).

---

## 3. Módulos internos de Node

Todo el resto del sistema se apoya en la biblioteca estándar. Ninguno se instala.

| Módulo | Dónde | Para qué |
|---|---|---|
| `node:sqlite` | `src/motor/orquestador.mjs` | Base transaccional en memoria. Es lo que sostiene los invariantes: bloqueo con `begin immediate`, índices únicos parciales y auditoría append-only. |
| `node:crypto` | `src/dominio/reglas.mjs`, `src/motor/orquestador.mjs`, `scripts/` | `sha256` de la huella de evidencia y del PDF; `randomUUID` para identificadores. |
| `node:zlib` | `scripts/extraer-glosa.mjs` | `inflateSync` para descomprimir los streams FlateDecode del PDF oficial. Es lo que evita depender de un parser de PDF externo. |
| `node:http` | `src/api/servidor.mjs` | Servidor del panel. Sin Express ni equivalente. |
| `node:fs`, `node:fs/promises` | varios | Lectura del PDF y de los JSON procesados. |
| `node:path`, `node:url` | varios | Rutas relativas al módulo. |
| `node:test`, `node:assert/strict` | `tests/` | 37 pruebas. |

---

## 4. Frontend

**Cero dependencias.** `web/index.html` es un solo archivo: HTML, CSS y JavaScript
sin framework, sin build y sin ningún recurso externo.

- No se descarga ninguna fuente. Las familias tipográficas se declaran con
  respaldo de sistema, así que el panel se ve igual sin red.
- No hay imágenes, iconos remotos, CDN ni hojas de estilo externas.
- El único enlace saliente es a la fuente oficial del MINSAL, y es informativo.

Esto no es minimalismo por gusto: es la misma razón del modo MOCK. Un panel que
depende de un CDN se cae cuando se cae el wifi del recinto.

---

## 5. Datos

| Recurso | Origen | Tamaño |
|---|---|---|
| `datos/crudos/glosa-06-2026-t1.pdf` | Informe oficial Glosa 06, MINSAL, 1er trimestre 2026 | 1,4 MB |
| `datos/procesados/*.json` | Generados por `npm run datos` desde el PDF | 10 archivos |

El PDF está versionado en el repositorio. `npm run datos` lo reprocesa entero y
debe dejar **cero diff**: si el resultado cambia, cambió el extractor o cambió el
documento, y en ambos casos hay que mirarlo.

```bash
npm run datos          # regenera los 10 JSON
npm run datos:texto    # vuelca el texto plano del PDF para auditar una cifra
```

---

## 6. Variables de entorno

Ninguna es obligatoria: sin configurar nada, el sistema arranca en modo MOCK.

| Variable | Por defecto | Para qué |
|---|---|---|
| `ANTHROPIC_API_KEY` | — | Sin ella, modo MOCK. **Con ella se hacen llamadas reales y facturables.** |
| `CLAUDE_MODEL` | `claude-opus-5` | Modelo. Vive en una sola variable, no replicado por el código. |
| `CLAUDE_ESFUERZO` | `medium` | `low` a `max`. |
| `MODO_MOCK` | `false` | `true` fuerza MOCK aunque haya API key. |
| `REGION` | `Region Metropolitana` | Etiqueta del escenario. |
| `SERVICIOS_SALUD` | los 6 metropolitanos | Lista separada por comas. |
| `SEMILLA` | `20260806` | Misma semilla, misma cohorte. |
| `PUERTO` | `8080` | Panel. |
| `AGENTE_MAX_PASOS` | `8` | Techo de pasos por agente. |
| `AGENTE_MAX_TOKENS` | `2000` | Techo de tokens de salida. |
| `AGENTE_TIMEOUT_EJECUCION_MS` | `60000` | Techo de tiempo por agente. |

> ⚠️ `ANTHROPIC_API_KEY` es un secreto. Nunca se expone al navegador y no debe
> quedar en el repositorio: `.env` está en `.gitignore`.

---

## 7. Opcional: automatización con n8n

Solo si se usa el agente de vigilancia (`n8n/`). No es necesario para el panel,
la demo ni las pruebas.

| Requisito | Notas |
|---|---|
| Docker Desktop | n8n corre en contenedor |
| n8n | `http://localhost:5678` |

El flujo llama a la API del panel por HTTP; no comparte proceso ni base de datos.

---

## 8. Instalación completa desde cero

```bash
git clone https://github.com/Lieztz3r/ClaudeKrateroi.git
cd ClaudeKrateroi
npm install            # 1 paquete
npm test               # 37 pruebas
npm run demo           # ronda completa comparada
npm run panel          # dashboard en http://localhost:8080
```

Para llamadas reales a Claude:

```bash
export ANTHROPIC_API_KEY=sk-ant-...    # PowerShell: $env:ANTHROPIC_API_KEY="sk-ant-..."
npm run panel
```

El panel indica el modo en que está corriendo con una etiqueta en la cabecera:
`MOCK · sin red` o `CLAUDE · claude-opus-5`.
