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
| `@anthropic-ai/sdk` | `^0.115.0` | Cliente oficial de la API de Anthropic. Se importa con `await import()` únicamente si `PROVEEDOR=anthropic` y hay que hacer una llamada real. | **No** |

```bash
npm install
```

**El proveedor por defecto es Anthropic**, y su SDK es la única dependencia del
proyecto. El adaptador alternativo —Ollama Cloud— no usa ninguna: habla
`POST /api/chat` directo con `fetch`, porque el contrato son tres campos
(`messages`, `tools`, `options`) y agregar un paquete para armar ese JSON sería
deuda gratis.

**El modo MOCK tampoco necesita dependencias ni red.** Es deliberado: la demo
tiene que correr aunque falle la conexión del recinto, y las pruebas no deben
gastar tokens.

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
| `node:crypto` | `src/dominio/reglas.mjs`, `src/motor/orquestador.mjs`, `src/api/bandejas.mjs`, `scripts/` | `sha256` de la huella de evidencia, del PDF y del identificador estable de cada ticket; `randomUUID` para identificadores. |
| `node:zlib` | `scripts/extraer-glosa.mjs` | `inflateSync` para descomprimir los streams FlateDecode del PDF oficial. Es lo que evita depender de un parser de PDF externo. |
| `node:http` | `src/api/servidor.mjs` | Servidor del panel, estáticos y canal SSE. Sin Express ni equivalente. |
| `fetch` global | `src/api/eventos.mjs`, `src/agentes/proveedores/ollama.mjs` | Empujón al webhook de n8n y llamadas a Ollama Cloud (Anthropic va por su SDK). Nativo desde Node 18; no se usa axios ni node-fetch. |
| `process.loadEnvFile` | `src/config.mjs` | Carga de `.env`. Nativo en Node 24; no se usa dotenv. |
| `node:fs`, `node:fs/promises` | varios | Lectura del PDF, de los JSON procesados y de los estáticos del panel. |
| `node:path`, `node:url` | varios | Rutas relativas al módulo y defensa contra path traversal. |
| `node:test`, `node:assert/strict` | `tests/` | 117 pruebas. |

### Lo que deliberadamente NO se instaló

| Paquete habitual | Por qué no |
|---|---|
| `express` | `node:http` cubre siete rutas y un canal SSE en 300 líneas legibles. |
| `helmet` | Las cabeceras de seguridad son ocho líneas en `cabecerasSeguridad()`, y así se ve exactamente qué política se está aplicando. |
| `cors` | La política es una lista exacta sin comodines; el paquete invita a reflejar el `Origin`, que es la forma habitual de creer que se tiene CORS y no tenerlo. |
| `dotenv` | `process.loadEnvFile` ya está en la plataforma. |
| `express-rate-limit` | Ventana fija por IP, veinte líneas, probada. |
| React / Next / Tailwind | Obligarían a un paso de build y a `node_modules` en el frontend. El panel tiene que poder abrirse sin red y sin compilar: es la misma razón por la que existe el modo MOCK. El sistema de diseño de CUPO-K se portó en valores (tokens `oklch`, radios, tipografía, componentes) sobre CSS y módulos ES nativos. |

---

## 4. Frontend

**Cero dependencias y cero build.** El panel son archivos que el navegador
entiende tal cual:

```
web/index.html      el armazón
web/estilos.css     el sistema de diseño (tokens oklch portados de CUPO-K)
web/js/*.js         módulos ES nativos (import/export), sin bundler
web/icono.svg       marca propia del panel
```

- No se descarga ninguna fuente. IBM Plex se declara con respaldo de sistema, así
  que el panel se ve igual sin red — con la tipografía del sistema si no está.
- No hay imágenes remotas, CDN, hojas de estilo externas ni librerías de gráficos:
  los SVG se generan en línea.
- Los iconos son trazos SVG en línea, no una tipografía de iconos.
- El único enlace saliente es a la fuente oficial del MINSAL, y es informativo.
- La CSP del servidor prohíbe scripts en línea (`script-src 'self'`), así que no
  hay una sola línea de JavaScript dentro del HTML.

Esto no es minimalismo por gusto: es la misma razón del modo MOCK. Un panel que
depende de un CDN se cae cuando se cae el wifi del recinto.

**Navegador:** cualquiera con `oklch()` y `color-mix()` — Chrome/Edge 111+,
Safari 16.4+, Firefox 113+ (2023 en adelante). El canal en vivo usa `EventSource`,
soportado desde mucho antes; si falla, el panel sigue funcionando y muestra "sin
conexión" en la cabecera.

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
Pero una variable **presente y mal formada detiene el arranque** — ver
`validarConfiguracion()` en `src/config.mjs` y `npm run config:validar`.

`.env.example` trae todas con sus valores por defecto y una explicación:

```bash
cp .env.example .env
npm run config:validar
```

| Variable | Por defecto | Para qué |
|---|---|---|
| `PROVEEDOR` | `anthropic` | `anthropic` u `ollama`. Otro valor aborta el arranque. |
| `ANTHROPIC_API_KEY` | — | Sin ella, modo MOCK. **Con ella se hacen llamadas reales y facturables.** |
| `OLLAMA_MODEL` | `gpt-oss:120b` | Modelo de la nube de ollama.com. |
| `OLLAMA_BASE_URL` | `https://ollama.com` | `http://localhost:11434` para un Ollama local. |
| `OLLAMA_PENSAR` | vacío | `false`, `true`, `low`, `medium` o `high`. Vacío = no se envía `think`. |
| `OLLAMA_TEMPERATURA` | `0` | Cero por decisión: la ronda tiene que ser reproducible. |
| `OLLAMA_API_KEY` | — | Solo si `PROVEEDOR=ollama`. |
| `CLAUDE_MODEL` | `claude-haiku-4-5` | Modelo. Vive en una sola variable. La forma de la petición se adapta a lo que el modelo soporta: `effort` y el pensamiento adaptativo devuelven 400 en Haiku 4.5 y no se envían. |
| `CLAUDE_ESFUERZO` | `medium` | `low` a `max`. Un valor fuera de la lista aborta el arranque. |
| `MODO_MOCK` | `false` | `true` fuerza MOCK aunque haya API key. |
| `REGION` | `Region Metropolitana` | Etiqueta del escenario. |
| `SERVICIOS_SALUD` | los 6 metropolitanos | Lista separada por comas. |
| `SEMILLA` | `20260806` | Misma semilla, misma cohorte. |
| `PUERTO` | `8080` | Panel. Fuera de 1–65535 aborta el arranque. |
| `ORIGENES_PERMITIDOS` | vacío | Lista exacta de orígenes CORS. Vacío = solo mismo origen. **No admite `*`.** |
| `LIMITE_POR_MINUTO` | `240` | Techo de peticiones por IP. |
| `MAX_CLIENTES_EVENTOS` | `32` | Conexiones SSE simultáneas (una por panel abierto). |
| `N8N_WEBHOOK_URL` | vacío | Empujón en tiempo real al agente. Vacío = solo sondeo cada 5 min. |
| `N8N_WEBHOOK_TOKEN` | vacío | Secreto compartido, viaja como `x-webhook-token`. |
| `FUNCIONARIOS` | 1 por Servicio + refuerzo | Nómina de operación, como JSON. **No es autenticación.** |
| `MINUTOS_RESERVA_TICKET` | `15` | Cuánto queda reservado un ticket tomado. |
| `MINUTOS_ESCALAR_TICKET` | `10` | Sin dueño más de esto, un crítico escala. |
| `AGENTE_MAX_PASOS` | `8` | Techo de pasos por agente. |
| `AGENTE_MAX_TOKENS` | `2000` | Techo de tokens de salida. |
| `AGENTE_TIMEOUT_EJECUCION_MS` | `60000` | Techo de tiempo por agente. |

> ⚠️ La clave del proveedor activo es un secreto. Nunca se expone al navegador
> —hay una prueba que revisa el estado completo que consume el panel, para
> ambos proveedores— y no debe quedar en el repositorio: `.env` está en
> `.gitignore`. Tampoco viaja a n8n: el flujo que llama a Ollama usa su propia
> credencial de n8n, y hay una prueba que verifica que ningún token esté escrito
> dentro de un JSON de flujo.

---

## 7. Opcional: automatización con n8n

Solo si se usa el agente de vigilancia (`n8n/`). No es necesario para el panel,
la demo ni las pruebas.

| Requisito | Notas |
|---|---|
| Docker Desktop | n8n corre en contenedor |
| n8n | `http://localhost:5678` |

El flujo llama a la API del panel por HTTP; no comparte proceso ni base de datos.
Si además se configura `N8N_WEBHOOK_URL`, el panel llama a n8n en la dirección
contraria para avisar en el momento en que aparece trabajo que requiere una
persona. Ambos sentidos son HTTP simple, sin cola ni broker.

Sin n8n el panel no pierde nada de lo que hace: solo deja de repartir los avisos
fuera de la pantalla. El reparto en sí lo calcula el backend
(`src/api/bandejas.mjs`) y se ve igual en la sección **Mis tickets**.

---

## 8. Instalación completa desde cero

```bash
git clone https://github.com/Lieztz3r/ClaudeKrateroi.git
cd ClaudeKrateroi
npm install            # 1 paquete, y solo para PROVEEDOR=anthropic
cp .env.example .env   # opcional: sin esto arranca en MOCK igual
npm test               # 117 pruebas
npm run demo           # ronda completa comparada
npm run panel          # dashboard en http://localhost:8080
```

Para llamadas reales con Claude (clave en <https://console.anthropic.com/settings/keys>):

```bash
export ANTHROPIC_API_KEY=sk-ant-...    # PowerShell: $env:ANTHROPIC_API_KEY="sk-ant-..."
npm run panel
```

Para la evidencia de la postulación, que además imprime los números a cotejar
contra la consola:

```bash
npm run evidencia -- --cupos 5         # OJO: gasta tokens
```

Para llamadas reales con Ollama Cloud (clave en <https://ollama.com/settings/keys>):

```bash
export PROVEEDOR=ollama OLLAMA_API_KEY=...
npm run panel
```

El panel indica el modo en que está corriendo con una etiqueta en la cabecera:
`MOCK · sin red`, `ANTHROPIC · claude-haiku-4-5` u `OLLAMA · gpt-oss:120b`.
