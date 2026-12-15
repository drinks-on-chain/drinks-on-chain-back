# Registro de cambios

Versiones del backend de Drinks on Chain. El contrato de la API es `openapi.json`; los cambios incompatibles llevan la etiqueta `breaking-change` en su PR (`.github/workflows/openapi.yml`).

## Sin publicar · Dependencias con avisos de seguridad

### Seguridad

- `compression` 1.8.2 (GHSA-vc2v-76pw-4v95) y `effect` ≥ 3.22.1, transitiva de Prisma, con un override de pnpm (GHSA-7589-6fvf-x4pw). La auditoría de la CI bloqueaba el despliegue a desarrollo.

## Sin publicar · App móvil: matriz de permisos y vectores de paridad (B-17)

### Añadido

- `GET /v1/meta/permissions` (personal con sesión): `{ version, actions }`, con los roles de bodega de cada acción. Igual para todas las personas. `version` es el SHA-256 de la matriz y el `ETag`; con `If-None-Match` responde 304. `Cache-Control: private, max-age=300`.
- `parity/*.json`: 16 reglas con casos de entrada y salida para que la app pruebe las suyas en Dart. `test/parity/parity.spec.ts` los ejecuta en `pnpm test`. Formato y avisos en `parity/README.md`.

### Cambiado (interno, sin efecto en la API)

- `src/shared/permissions/erp-permissions.ts` es la fuente única de los permisos de bodega: los controladores usan `@Roles(...rolesFor('acción'))` y de ella salen también el envío en lote y `CORRECTION_ROLES`. Sustituye a `CAPTURE_ROLES`. Ningún rol de ninguna ruta cambia: `route-roles.spec.ts` guarda la foto anterior al cambio.
- Reglas extraídas a funciones puras en `lots/domain/`, con el mismo resultado: neto del pesaje, alertas de fermentación, dictamen final, pesaje tardío y total del tratamiento; y en `lots/date-rules.ts`, fecha futura (instante y día).

### Despliegue

- Sin migraciones, variables de entorno ni códigos de error nuevos. El ERP no necesita cambios.

## Sin publicar · App móvil: separación pesaje / dictamen (B-16)

### Añadido

- Ajuste `trazabilidad.fitosanitario.dictamenPorOtraPersona` (booleano, global y por bodega, inmediato; **`false` por defecto**: nada cambia para las bodegas actuales). Activo, quien registró el pesaje no puede dictaminarlo: `POST /v1/harvest-batches/{id}/phyto-decisions` (y `phytoDecision.create` en `POST /v1/sync/push`) → 422 `TRC_PHYTO_SELF_DECISION` con `details[0].meta.createdByMembershipId`. Se admite si el pesaje no tiene autor (antiguos o migrados) o si quien dictamina es el único inspector activo de la bodega (OWNER, ENOLOGIST o AGRONOMIST, con membresía y persona activas); entonces la bitácora del dictamen lleva `selfDecisionAllowed: "SINGLE_INSPECTOR"`.
- La comprobación va después de las de siempre (dictamen final, fechas): en los casos que ya fallaban sale el mismo error que antes.
- La descarga de la app (`GET /v1/sync/pull`) lleva el valor efectivo en `catalogs.settings` para bloquear en local con el mismo criterio.
- Regla pura `phytoSelfDecision` (`lots/domain/phyto-self-decision.ts`), base del vector de paridad de B-17.
- **Tope de cuarentenas seguidas (D-6).** Ajuste `trazabilidad.fitosanitario.maxCuarentenasSeguidas` (1–20, **5 por defecto**, global y por bodega, inmediato, también en `catalogs.settings`). Con ese número de cuarentenas vigentes (las anuladas no cuentan), otra cuarentena → 422 `TRC_PHYTO_QUARANTINE_LIMIT` con `meta.limit`; aprobar o rechazar sigue siendo posible.
- **Aviso de cuarentena sin resolver (D-6).** Ajuste `trazabilidad.fitosanitario.horasAvisoCuarentena` (1–720, **24 por defecto**, global y por bodega, inmediato, también en `catalogs.settings`). `pendingPhyto` de `GET /v1/traceability/dashboard` gana `quarantinedSince`, `quarantineHours` y `quarantineOverdue`; el de `GET /v1/sync/pull`, `quarantinedSince` y `quarantineOverdue`. El plazo cuenta desde la primera cuarentena vigente: repetirla no lo reinicia. Solo avisa; no bloquea ni cambia el dictamen.

### Cambiado

- **Levantar una cuarentena con `APPROVED` exige `notes`** → 422 `VALIDATION_ERROR` en `notes` si falta. Antes se admitía sin motivo: es una excepción acordada a R3. Aprobar un pesaje pendiente sigue sin necesitar motivo.

### Despliegue

- Sin migraciones ni variables de entorno. El catálogo se copia a `setting_definitions` al arrancar.
- **Desplegar antes el ERP** que pide el motivo al aprobar un pesaje en cuarentena y explica `TRC_PHYTO_QUARANTINE_LIMIT`: estas dos reglas se aplican sin activar nada. Ese ERP también funciona con el backend anterior.
- **Orden (R4):** antes de activar el ajuste en una bodega, los mocks deben tener la clave (`backoffice/settings-catalog`) y el ERP el texto de `TRC_PHYTO_SELF_DECISION` en `rule-violations.ts`, y ocultar «Dictaminar» a quien pesó.

## Sin publicar · App móvil: procedencia de la captura y muestreo de madurez por parcela (B-14, B-15)

### Añadido

- **B-14 · Procedencia de la captura.** Bloque opcional `provenance` (`capturedAt` con zona, `capturedOffline`, `clockOffsetMs` ±7 días, `occurredTz` IANA) en las altas de parcela, pesaje, madurez, dictamen, lectura, tratamiento, correcciones (de lote y de parcela), adjunto de registro y muestreo de madurez, también por `POST /v1/sync/push`. El dispositivo sale siempre de `X-Device-Id` (B-05), nunca del cuerpo (un `deviceId` en el cuerpo → 422); en una sesión web se guarda sin dispositivo. `capturedAt` futura (5 min de tolerancia) o anterior en más de 5 min a la fecha del hecho → 422 `VALIDATION_ERROR` en `provenance.capturedAt`. Un desfase de más de 5 min se acepta y marca `clockSkewSuspect: true` en la bitácora del alta. Las respuestas internas (y la descarga de la app) llevan `provenance` (o `null`); `/v1/public/*` no. Ni el expediente canónico ni su huella cambian.
- **B-15 · Muestreo de madurez por parcela.** `POST /v1/terroirs/{id}/maturity-samples` (OWNER, ENOLOGIST, AGRONOMIST; `@Idempotent`, `clientRecordId`, `:id` admite el `clientRecordId` de la parcela) y `GET /v1/terroirs/{id}/maturity-samples?harvestYear=` (todos los roles de bodega; historial paginado por fecha de medición, sin los anulados). Mismos rangos que la madurez del pesaje, pero pH y acidez opcionales; peso de 100 bayas opcional. `harvestYear` debe ser el año de la medición en La Paz (422 en `harvestYear`), fecha no futura (`TRC_DATE_IN_FUTURE`), parcela de otra bodega → 404, inactiva → 409 `CONFLICT`. Corrección y anulación por `POST /v1/maturity-samples/{id}/corrections` (corrección con `lotId: null` y `target.type: MATURITY_SAMPLE`). Entra en `POST /v1/sync/push` (`maturitySample.create`, padre `TERROIR`) y en `GET /v1/sync/pull` (`changes.maturitySamples`, los anulados incluidos; en la descarga inicial, los medidos en los últimos `SYNC_HARVEST_WINDOW_DAYS`). No entra en el lote, el expediente ni el pasaporte. Bitácora con la acción existente `MATURITY_ANALYZED` (recurso `maturity_sample`).
- `MATURITY_RANGES` (`lots/domain/maturity.ts`): rangos de madurez únicos para los DTO del pesaje, sus correcciones y el muestreo (antes copiados).

### Migraciones

- `20261208120000_movil_b14_procedencia`: columnas de procedencia (nullable, sin relleno) en `terroirs`, `harvest_batches`, `maturity_analyses`, `phyto_decisions`, `fermentation_logs`, `enological_treatments`, `trace_corrections` y `lot_attachments`.
- `20261214100000_movil_b15_muestreo_madurez`: tabla `maturity_samples` (con `client_record_id`, `updated_at` por trigger y procedencia).

### Despliegue

- Sin variables de entorno ni códigos de error nuevos. El ERP no necesita cambios para desplegar: no envía `provenance` y los valores nuevos (`MATURITY_SAMPLE`) solo salen por las rutas nuevas y la descarga de la app.

## Sin publicar · App móvil: guardia del cierre del expediente y subida reanudable (B-12, B-13)

### Añadido

- **B-12 · Teléfonos con registros sin enviar.** El cierre del expediente tiene un requisito más, `NO_PENDING_DEVICE_RECORDS` (el último de la lista): no se cierra si algún teléfono activo de la bodega informó en el latido (B-05) registros de ese lote sin enviar en los últimos `DOSSIER_DEVICE_HEARTBEAT_DAYS` (7). La vista previa gana `pendingDevices` y `staleDevices` (teléfonos con sesión en la bodega sin latido en ese plazo: aviso, no bloquea). El propietario puede cerrar igualmente con `overridePendingDevices: true` y `overrideReason` (10–500 caracteres), que queda en la bitácora; otro rol recibe 403. La huella del expediente no cambia (el motivo no entra en el contenido canónico).
- **B-13 · Subida reanudable (tus 1.0).** `POST|HEAD|PATCH /v1/uploads/tus` para fotos y PDF en redes inestables: mismo acceso que la API (Bearer y `X-Device-Id`, solo personal de bodega), metadatos `filename`, `mimeType`, `sha256`, `folder` y `clientRecordId` opcional, mismos tipos y límites que `POST /v1/uploads`. Al terminar se comprueba la huella (`422 FILE_HASH_MISMATCH` si no coincide) y el archivo sigue el mismo camino que `POST /v1/uploads` (tipo por contenido, deduplicación, `key`), devuelta en `X-Upload-Key` (también en `HEAD` de una subida terminada). Una subida de otra persona u organización no existe (404). Límites por persona en Redis (30 creaciones y 600 trozos por minuto), trozos de hasta `TUS_CHUNK_MAX_BYTES` (1 MB). Las subidas abandonadas se borran cada hora (`uploads.tus-expired-cleanup`, tras `TUS_EXPIRATION_HOURS`, 72). Dependencias `@tus/server` 1.10.2, `@tus/s3-store` 1.9.1 y `@tus/file-store` 1.5.1.
- `AccessTokenVerifier` (`auth/guards/access-token.guard.ts`): la verificación del acceso del guard, reutilizable fuera de Nest; el guard se comporta igual.

### Despliegue

- **Orden (R4):** los mocks y el ERP deben conocer la clave `NO_PENDING_DEVICE_RECORDS` antes de desplegar este backend.
- **`TUS_ENABLED` es `false` por defecto**: la ruta tus no existe hasta activarla (API y worker). Con más de una instancia de la API hace falta afinidad por subida o un bloqueo compartido (tus usa un bloqueo en memoria).

## Sin publicar · App móvil: envío en lote (B-11)

### Añadido

- `POST /v1/sync/push`: hasta 25 altas (parcela, pesaje, madurez, dictamen, lectura, tratamiento, correcciones de lote y de parcela, adjunto de registro) en una petición, con un resultado por operación (`ACCEPTED`, `REJECTED`, `SKIPPED_DEPENDENCY`, `RETRYABLE`, `NOT_PROCESSED`). Cada operación usa el mismo cuerpo, los mismos roles, la misma validación y los mismos errores que su endpoint individual, en orden y en su propia transacción. `clientRecordId` obligatorio por operación (B-01); `dependsOn` para omitir las que dependen de una rechazada; presupuesto de tiempo por lote (`SYNC_PUSH_BUDGET_MS`, 10 s). Límite `sync` de B-09 y cuerpo de 256 kB solo en esta ruta (el límite global no cambia).
- `CAPTURE_ROLES` (`lots/domain/capture-roles.ts`): una sola lista de roles por alta para los controladores individuales y el push.
- `buildApiErrorResponse` (`shared/filters/global-exception.filter.ts`): la construcción del cuerpo de error del filtro global, ahora exportada; las respuestas de error no cambian.

## Sin publicar · App móvil: configuración remota y versión mínima (B-10)

### Añadido

- `GET /v1/mobile/config` (pública, `Cache-Control: public, max-age=300`, 60/min por IP con el límite `mobileConfig`): versión mínima y última de la app, enlaces de las tiendas, días máximos sin conectar, fotos (lado mayor, calidad JPEG, solo wifi), ventanas de la descarga (las mismas variables que B-02) y avisos. Sin datos de ninguna bodega.
- Variables `MOBILE_*` y `RATE_LIMIT_MOBILE_CONFIG_PER_MINUTE`, validadas al arrancar: versiones `MAYOR.MENOR.PARCHE`, la última no menor que la mínima y `MOBILE_MAX_OFFLINE_DAYS` ≤ `SESSION_TTL_MOBILE_DAYS` (si no, la API no arranca).
- El latido de B-05 devuelve la versión mínima y los días sin conectar de esta configuración, y registra `X-App-Version` en el dispositivo si el cuerpo no trae `appVersion`. La versión **nunca** se usa para rechazar una petición.

## Sin publicar · App móvil: descarga incremental, límites por persona y compresión (B-02, B-09, B-08)

### Añadido

- **B-02 · `GET /v1/sync/pull`.** Cambios de la bodega activa desde un cursor, en páginas de hasta 500 elementos (por defecto 200): parcelas, lotes (abiertos, o que pasaron a terminal en la pasada, con `rules` y `locks`), pesajes (ingreso en los últimos `SYNC_HARVEST_WINDOW_DAYS` o de un lote abierto) con su madurez y dictámenes, tanques activos con sus lecturas y tratamientos (en la descarga inicial, los últimos `SYNC_READINGS_WINDOW_DAYS`) y adjuntos sin URL firmada. Cada elemento con la forma de su endpoint de lectura. Recorrido por `(updated_at, id)` con solapamiento entre pasadas (`SYNC_OVERLAP_SECONDS`, 120). Cursor firmado con HMAC (`SYNC_CURSOR_SECRET`): 422 `SYNC_CURSOR_INVALID` (firma, versión, bodega, persona o rol) y 410 `SYNC_CURSOR_EXPIRED` (más de 30 días). Catálogos (aditivos de la bodega, ajustes) y alertas del panel en la primera página de cada pasada.
- `updated_at` (y su índice `(winery_id, updated_at, id)`) en parcelas, pesajes, tanques, lecturas, tratamientos, madurez, dictámenes y adjuntos; lo pone la **base** con el trigger `sync_touch_updated_at` (también en `lots`), en milisegundos. Las respuestas de esos recursos ganan `updatedAt`.
- **B-09 · Límites por persona.** El límite `global` cuenta por persona cuando hay un acceso (`user:<sub>`, leído sin verificar: solo elige el contador) y por IP cuando no. Nuevos `ipCeiling` (2 000/min por IP, `RATE_LIMIT_IP_CEILING_PER_MINUTE`) y `sync` (120/min por persona en `/v1/sync/*`, `RATE_LIMIT_SYNC_PER_MINUTE`). `/v1/health` tampoco cuenta en `ipCeiling`.
- **B-08 · Compresión.** gzip/brotli de las respuestas JSON de más de 1 kB cuando el cliente lo pide (`compression` 1.8.1). Nunca `/v1/auth/*` (BREACH) ni descargas binarias. `HTTP_COMPRESSION_ENABLED=false` lo apaga si el proxy ya comprime.

### Despliegue

- **`SYNC_CURSOR_SECRET` es obligatoria en producción** (≥ 32 caracteres): sin ella la API no arranca. `deploy/dev/compose.yml` la exige; hay que añadirla al `.env` del servidor antes de desplegar.
- Migración `20261130150000_movil_b02_updated_at`.

## Sin publicar · App móvil: registros tardíos, hora del pesaje y adjuntos de registros (B-03, B-06, B-07)

Aditivo como el resto de la adaptación móvil: el ERP sigue enviando lo mismo y recibe lo mismo (salvo propiedades nuevas), la huella de los expedientes cerrados no cambia y `openapi.json` solo gana propiedades, rutas y respuestas documentadas.

### Añadido

- **B-03 · Lecturas y tratamientos por la fecha del hecho.** Con el tanque ya trasladado o limpio, una lectura o un tratamiento con fecha anterior o igual a su salida (primera transición a `TRANSFERRED`/`CLEANED`; si no hay historial, `endDate`) se admite. Posterior → 409 `TRC_TANK_NOT_ACTIVE` con `meta.closedAt` además de `status` y `allowed`. `TRC_LOT_TERMINAL` sigue mandando. La bitácora marca `acceptedAfterTankClosed: true`. Lecturas y tratamientos guardan su `created_at` (llegada al servidor).
- **B-06 · Hora de ingreso del pesaje.** `intakeAt` opcional (ISO 8601 con zona) en el alta; `intakeDate` pasa a opcional y, con hora, se deriva en America/La_Paz (si llegan los dos deben coincidir). La respuesta lleva `intakeAt` (o `null`); el mismo día se ordena por hora; la línea de tiempo y la cadena del lote usan la hora cuando existe. Las correcciones admiten `intakeAt` (recalculan la fecha); con hora, corregir solo `intakeDate` → 422 `TRC_CORRECTION_BREAKS_RULES`. El expediente y el pasaporte siguen con la fecha.
- **B-07 · Adjuntos de registros y subida idempotente.** `POST /v1/attachments` y `GET /v1/attachments` (pesaje, madurez, dictamen, lectura, tratamiento y parcela; destino por id o `clientRecordId`; tipos nuevos `SCALE_TICKET`, `GRAPE_PHOTO`, `ADDITIVE_LABEL` solo aquí). Sin lote: no aparecen en el listado del lote, el pasaporte ni el expediente. `POST /v1/uploads` deduplica por organización y huella (misma `key`, 201 con `Idempotent-Replayed`) y admite `purpose=record-attachment`; `GET /v1/uploads/by-hash/{sha256}`. Tarea diaria `uploads.orphan-cleanup` (worker) que solo borra lo subido con ese `purpose` y nunca enlazado (`UPLOAD_ORPHAN_TTL_DAYS`, 14, mínimo 7). `POST /v1/fermentation-tanks/{id}/treatments` documenta su 409.

### Migraciones

- `20261130120000_movil_b03_alta_lecturas_tratamientos`: `created_at` en `fermentation_logs` y `enological_treatments` (relleno con la fecha del hecho).
- `20261130130000_movil_b06_hora_pesaje`: `harvest_batches.intake_at`.
- `20261130140000_movil_b07_adjuntos_registro`: `lot_attachments` con `winery_id` (relleno desde el lote), `lot_id` opcional, `target_type`/`target_id` y `client_record_id`, con `CHECK`s; tabla `uploaded_files`.

### Pendiente fuera de este cambio

- `@drinks-on-chain/mocks`: `RecordAttachment`, `RECORD_ATTACHMENT_KINDS` e `intakeAt`.
- D-4b (mostrar los adjuntos de registros en la ficha del lote y decidir si entran en el expediente).

## Sin publicar · App móvil: clientRecordId, dispositivos y sesión nativa (B-01, B-05, B-04)

Adaptación del backend para la app móvil del personal de bodega. Todos los cambios son aditivos: el ERP, el back office y el pasaporte no cambian, la huella de los expedientes cerrados es la misma y `openapi.json` solo gana propiedades y rutas.

### Añadido

- **B-01 · `clientRecordId` persistente.** Campo opcional (UUID, la app genera v7) en el alta de parcela, pesaje, análisis de madurez, dictamen, lectura, tratamiento y correcciones (de lote y de parcela). Reenviar el mismo id, aunque pasen meses, devuelve el registro tal como está hoy (201 + `Idempotent-Replayed: true`) sin escribir nada (ni bitácora, ni eventos, ni `lot.updatedAt`) y sin volver a aplicar las reglas; el mismo id con otro cuerpo o con otro padre → 409 `CLIENT_RECORD_ID_REUSED` (`meta.existingId`). Las rutas y campos que apuntan a un padre (`:id` del pesaje, `terroirId`, `target.id` de una corrección, `:id` de la parcela) aceptan el id del servidor o el `clientRecordId`. Las respuestas devuelven `clientRecordId` (o `null`).
- **B-05 · Dispositivos.** Tablas `devices`, `device_revocations` y `device_pending_summaries`; rutas `/v1/account/devices`, `/v1/team/devices` y `/v1/devices/current/{heartbeat,wipe-confirmation}`; `X-Device-Id` comprobado en el guard de acceso para las sesiones móviles; `sourceDeviceId` real en la bitácora; `MOBILE` en `X-Client-App`; acciones `DEVICE_REGISTERED` y `DEVICE_REVOKED`; código `AUTH_DEVICE_REVOKED`; ajuste `movil.borrarAlBloquearMiembro`; límite `RATE_LIMIT_DEVICE_WIPE_PER_MINUTE` (10).
- **B-04 · Sesión nativa.** `device` en el login abre una sesión `MOBILE` con el refresco en el cuerpo (sin cookie); renovación y cambio de bodega con `refreshToken` en el cuerpo solo para esas sesiones; `SESSION_TTL_MOBILE_DAYS` (7). Detalle en [identidad](docs/arquitectura/identidad.md#excepción-de-la-app-móvil-b-04-b-05).

### Migraciones

- `20261130100000_movil_b01_client_record_id`: `winery_id` (relleno desde el padre y `NOT NULL`) en `fermentation_logs`, `enological_treatments`, `maturity_analyses` y `phyto_decisions`; `client_record_id` y `client_payload_hash` con índice único `(winery_id, client_record_id)` en las siete tablas de captura. Se aplica antes de arrancar el código nuevo (si no se puede garantizar, separar los `SET NOT NULL`).
- `20261130110000_movil_b05_dispositivos`: tablas de dispositivos y `sessions.client_type` (`WEB` por defecto) y `sessions.device_id`.

### Pendiente fuera de este cambio

- `@drinks-on-chain/mocks`: añadir `MOBILE` a `sourceApp`, la clave `movil.borrarAlBloquearMiembro` y `AUTH_DEVICE_REVOKED`/`CLIENT_RECORD_ID_REUSED` en `rule-violations.ts` del ERP.

## Sin publicar · Dependencias con avisos de seguridad

- `joi` 17.13.9 y `nodemailer` 10.1.4 o superior; `pnpm.overrides` para las transitivas: `multer` ≥ 2.5.0 (Nest), `body-parser` ≥ 2.4.0 y `qs` ≥ 6.16.1 (Express), `follow-redirects` ≥ 1.16.2 (axios del SDK de Stellar) y `js-yaml` ≥ 5.4.1 (Swagger). La auditoría de la CI (`pnpm audit --prod --audit-level high`) vuelve a pasar.

## Sin publicar · Anclaje del expediente detrás de un puerto (y simulado)

El anclaje de la huella del expediente (A-22) pasa a ser un **puerto**, `DossierAnchorLedger` (`src/modules/chain/anchor/dossier-anchor.port.ts`, token `DOSSIER_ANCHOR_LEDGER`), con dos implementaciones. Detalle en [anclaje del expediente](docs/arquitectura/anclaje.md).

### Añadido

- Variable opcional `ANCHOR_LEDGER` (api y worker): `STELLAR` (por defecto, sin cambios) o `SIMULATED`. Con `SIMULATED` el expediente cerrado se da por anclado **sin salir a ninguna red**, con los mismos efectos que el anclaje real (lote `ANCHORED`, `DOSSIER_ANCHORED` en la línea de tiempo con el texto «simulación: sin red», bitácora con `simulated: true`, colección canjeable, `lot.anchored`). Se guarda en red `LOCAL` con una cuenta de anclaje simulada fija y sin enlace al explorador. Se rechaza con `STELLAR_NETWORK=PUBLIC`.
- Con `SIMULATED` y la cadena deshabilitada, el worker lanza al arrancar el relleno de anclajes (`chain.anchor.backfill`).
- `deploy/dev/compose.yml` pasa `ANCHOR_LEDGER` a la api y al worker, con `SIMULATED` por defecto en el entorno de desarrollo; al activar la cadena, `ANCHOR_LEDGER=STELLAR` en `~/doc-dev/.env`.

### Cambios de comportamiento

- El anclaje real (`DossierAnchorService`) trata un anclaje simulado como inexistente: lo vuelve a anclar en la red (la fila pasa a `PENDING` con la cuenta y la red reales) y el relleno lo incluye.
- La verificación pública toma como cuenta oficial la simulada cuando el anclaje es simulado.

## Sin publicar · Correo real: captura de los dominios de prueba

Preparación del envío real con Resend (SMTP). Detalle en [correo y archivos](docs/arquitectura/correo-y-archivos.md#correo-real-con-resend).

### Añadido

- Variables opcionales del worker `MAIL_CAPTURE_DOMAINS`, `MAIL_CAPTURE_SMTP_HOST` y `MAIL_CAPTURE_SMTP_PORT`: los destinatarios cuyo dominio termina en uno de los sufijos (por etiqueta completa y sin mayúsculas: `altos.test` coincide con `test`, `contest.com` no) salen por un SMTP de captura sin TLS ni autenticación (Mailpit); el resto, por el principal. Con sufijos y sin host de captura, el worker no arranca. `deploy/dev/compose.yml` captura `test,example,invalid,localhost` en `mailpit:1025`.
- Variable opcional `MAIL_MESSAGE_ID_DOMAIN`.

### Cambios de comportamiento

- El dominio del `Message-ID` pasa a ser, por defecto, el de la dirección de `MAIL_FROM` (antes, siempre `mail.drinksonchain.local`, que queda como último recurso). Sigue siendo estable: el mismo correo reenviado lleva el mismo id.

## Sin publicar · Ola 3 · paso 3.6: indexador, conciliación, TTL y cierre con faltante

Contrato `o3-tokenizacion` §8 (con la corrección de §8.3 de las «Precisiones de la apertura»), §10, §11 y §14. **Ninguna de las 54 rutas de la ola responde ya `501`.** Detalle en el [README](README.md#indexador-conciliación-ttl-y-cierre-con-faltante-paso-36) y en [`deploy/README.md` §7](deploy/README.md#7-indexador-conciliación-ttl-y-cierre-con-faltante-paso-36).

### Añadido

- **11 rutas dejan de responder `501`** (lista en `O3_STEP_3_6_ROUTES`): `GET /v1/platform/chain/events`, `GET` y `POST /v1/platform/chain/reconciliation/runs`, `GET …/runs/{id}`, `GET /v1/platform/chain/alerts`, `POST …/alerts/{id}/resolve`, `GET /v1/platform/lot-closures`, `GET /v1/platform/collections/{id}/closure`, `POST …/closure/decide`, `POST …/closure/items/{tokenId}/resolve` y `GET /v1/collections/{id}/closure`.
- **Indexador** (`chain.indexer.poll`, cada 60 s): lee con `getEvents` los eventos de los contratos desde el cursor guardado (`chain_cursors`), los guarda en `chain_events` (únicos por `rpcEventId`), los enlaza con la transacción propia que los originó y refleja lo que dice la red en `Token.onchain`. Un evento que el sistema no originó abre una alerta `CRITICAL` `UNEXPECTED_EVENT`. Nunca corrige el estado de negocio.
- **Conciliación** (`chain.reconcile`, ligera cada hora; `chain.reconcile.full`, a las 02:30 de La Paz; y bajo demanda): `TOTAL_MINTED_MISMATCH`, `BALANCE_MISMATCH`, `OWNER_MISMATCH`, `BURN_MISMATCH`, `PAUSE_MISMATCH`, `ROLE_MISMATCH`, `QUOTA_EXCEEDED`, `BOTTLES_SHORTFALL`, `ANCHOR_MISMATCH`, `TX_STUCK`, `LOW_BALANCE`, `TTL_EXPIRING` y `NETWORK_RESET`. Una diferencia nunca se corrige sola; solo se cierra sola la alerta cuya condición desaparece (`resolution.auto`). Las `CRITICAL` se avisan por correo a administración y operaciones (`alerta-cadena`).
- **TTL** (`chain.ttl.extend`, a las 03:00 de La Paz y tras cada emisión, quema o despliegue): `EXTEND_TTL` lleva a 120 días la instancia, `Owner(último id de cada emisión)`, sus `OwnershipBucket` y el `Balance` de la bodega cuando bajan de `CHAIN_TTL_EXTEND_BELOW_DAYS`; el **código** va en su propia transacción y con su tope de comisión (`CHAIN_CODE_TTL_MAX_FEE_STROOPS`, 100 XLM por defecto). `CHN_ARCHIVED_ENTRY` encadena `RESTORE_ENTRIES`. `GET /v1/platform/chain/accounts` devuelve `codeTtlDays` real.
- **Cierre del lote con faltante**: se calcula al embotellar, al anular un código de botella sin sustituto y al descartar el lote. Con menos botellas que NFT vivos, cierre `SHORTFALL_OPEN` con los NFT afectados (primero los no vendidos, del número de botella más alto al más bajo; después los vendidos, desde el pedido más reciente), correo al dueño (`faltante-detectado`) y a operaciones (`faltante-operaciones`), evento `SHORTFALL_DETECTED` en la línea de tiempo y `LOT_SHORTFALL_DETECTED` en la bitácora. La decisión con quemas es solo de administración: encola un `BURN_UNSOLD` (`redeem_burn` del operador) por NFT, que queda `BURNED` con `burnReason: 'SHORTFALL'` cuando `owner_of` falla en la red. Los vendidos sin botella se resuelven a mano (`MANUAL_REFUND`, `MANUAL_SUBSTITUTE`). `close` de la colección se desbloquea con el cierre `NO_SHORTFALL` o `RESOLVED`.
- Eventos del outbox: `lot.bottled`, `lot.bottle_code_voided`, `lot.discarded` (aditivos a la Ola 2), `lot.shortfall_detected` y `chain.reconciliation.requested`.
- Bitácora: `LOT_SHORTFALL_DETECTED`, `LOT_CLOSURE_DECIDED`, `LOT_CLOSURE_ITEM_RESOLVED`, `UNSOLD_TOKENS_BURNED`, `CHAIN_ALERT_RESOLVED` y `RECONCILIATION_RUN_STARTED`.
- Código interno `CHN_WINERY_NOT_ACTIVE` (`ChainTransaction.lastError`, en espera como `CHN_MINT_DISABLED`).
- Variable opcional `CHAIN_CODE_TTL_MAX_FEE_STROOPS`.

### Cambios de comportamiento

- **Bodega suspendida o revocada**: una emisión aprobada que aún no ha salido a la red **no se envía ni se da por fallida**; queda `PENDING` con `lastError.code = CHN_WINERY_NOT_ACTIVE` y se reanuda sola al reactivarse la bodega (antes, con la bodega revocada, pasaba a `FAILED` por el contrato pausado).
- `WineryChainAccountView` (`GET /v1/organizations/current/chain-account` y `GET /v1/platform/wineries/{id}/chain-account`): `totals` y `byLot` dejan de ser ceros; salen de las colecciones de la bodega, con el anclaje de cada lote.
- `Collection.closure` deja de ser siempre `null` una vez embotellado o descartado el lote. Para la bodega (`GET /v1/collections/{id}`), sus ítems van sin `orderId`, `paidAt` ni `note`.
- `Token.onchain` se rellena al emitirse (`owner` = cuenta de la bodega) y lo mantiene el indexador.
- Tablero del back office: `chain.openAlerts`, `chain.lastReconciliation`, `chain.indexerLagSeconds` y `tokenization.shortfallsOpen` ya reflejan datos (antes, las tablas estaban vacías).
- `POST /v1/platform/chain/reconciliation/runs` declara además `409 CHN_DISABLED` (cadena sin configurar) y `422` si `subjectId` no es un contrato o una colección existente; `POST …/closure/decide` declara `409 CHN_CONTRACT_PAUSED` (decisión con quemas y el contrato pausado). Ninguna forma de respuesta cambia respecto a la apertura.

## Sin publicar · Ola 3 · pasos 3.4 y 3.5: emisión, preventa y anclaje

Contrato `o3-tokenizacion` §2.2, §2.3, §6.1, §7 y §14, sobre la integración de las ramas de la cadena (3.1 y 3.2) y de las solicitudes (3.3). Detalle en el [README](README.md#emisión-y-anclaje-pasos-34-y-35).

### Añadido

- **Emisión**: aprobar una solicitud registra una intención `MINT_BATCH` por cada trozo de hasta 32 000 NFT; el firmante la valida (`CHN_INTENT_REJECTED` si no cuadra), la firma (autorización de la bodega, sobre de operaciones) y, al confirmarse, crea un `Token` por botella, pasa la colección a `READY` (o `PUBLISHED` con `publishOnMint`) y avisa al dueño (correo `nft-emitidos`). Con `CHAIN_MINT_ENABLED=false` la intención queda `PENDING` con `lastError.code = CHN_MINT_DISABLED`.
- **Anclaje**: al certificarse un lote (`lot.certified`) se registra `ANCHOR_DOSSIER`; al confirmarse y verificarse el memo, el lote pasa a `ANCHORED`, la colección queda canjeable y sus NFT `SOLD` pasan a `REDEEMABLE`. Tarea `chain.anchor.backfill` para los expedientes ya cerrados.
- `GET /v1/public/lots/{lotCode}/verification` deja de responder `501`: huella, anclaje y las cuatro comprobaciones (43 de las 54 rutas de la ola tienen lógica).
- `SET_TOKEN_URI_BASE`: se registra sola cuando la URI base del contrato ya no es la de la bodega.
- Eventos del outbox: `collection.minted`, `collection.redeemable` y `lot.anchored`. Alertas `MINT_RANGE_MISMATCH` y `ANCHOR_MISMATCH` (`CRITICAL`). Bitácora: `NFT_MINTED`, `DOSSIER_ANCHORED`, `TOKENS_REDEEMABLE`.
- Migración aditiva `20261009120000_o3_emision_anclaje`.

### Cambios de comportamiento

- `Mint.transactions` trae sus transacciones `MINT_BATCH` desde la respuesta de aprobar (antes, `[]` hasta el paso 3.4).
- `LotDossier.anchor` (`GET /v1/lots/{id}/dossier`) y `PublicLotPassport.dossier.anchor` dejan de ser siempre `null`. En público, un anclaje fallido o a medias es `PENDING` y sin transacción.
- `Lot.stage`: `CERTIFIED → ANCHORED` automático al anclarse (§12.2).
- `BottlingBatch.isAnchoredOnChain`, `blockchainAnchorTxHash` y `anchoredAt` solo los escribe el anclaje real. **Los valores simulados que hubiera se mueven a `legacy_simulated_anchor_tx_hash` y quedan como «sin anclar»**; la semilla ya no los escribe.
- El `slug` de una colección es único **por bodega** (antes, global): dos bodegas pueden repetir nombre. `PublicNftMetadata.external_url` sin pasaporte pasa de `{Marketplace}/colecciones/{slug}` a `{Marketplace}/colecciones/{slugBodega}/{slug}`.
- `GET /v1/public/lots/{lotCode}/verification`: mismo esquema de respuesta; el 429 declara ahora la cabecera `Retry-After`, como el pasaporte.

### Retirado

- `MockOnchainBatchAnchorHook` (anclaje simulado del embotellado).

## Sin publicar · Ola 3 · paso 3.3: solicitud de tokenización y colecciones (sin red)

Contrato `o3-tokenizacion` §5, §6.2, §6.4, §6.5 y §8.5. **Nada sale a la red**: la emisión queda registrada y pendiente del paso 3.4.

### Añadido

- 30 de las 54 rutas de la ola dejan de responder `501` (lista en `src/modules/tokenization/o3-implemented-routes.ts`): estado de tokenización del lote, solicitudes del ERP (crear, listar, detalle, editar, reenviar, retirar), bandeja del back office (lista, detalle con `review`, tomar, notas, completar, pedir cambios, aprobar, rechazar), colecciones (lecturas, editar, `publish`, `pause`, `resume`, `close`, NFT, transacciones, métricas) y lo público (`GET /v1/public/nft/{winerySlug}/{tokenId}` y `GET /v1/public/collections/images/{imageId}`).
- Aprobar crea en una sola transacción la colección `MINTING` (o amplía la cuota), el `Mint` `PENDING` y el evento del outbox `tokenization.request_approved` (cola `chain`) con un trozo por cada 32 000 NFT. Dos aprobaciones en paralelo: una sola colección y una sola emisión.
- `LotSummary.tokenization` real (`REQUESTED`, `CHANGES_REQUESTED`, `MINTING`, `MINT_FAILED`, `READY`, `PUBLISHED`, `PAUSED`, `CLOSED`).
- Correos (cola `email`): `tokenizacion-recibida`, `tokenizacion-nueva-operaciones`, `tokenizacion-cambios`, `tokenizacion-aprobada`, `tokenizacion-rechazada` y `coleccion-estado`.
- Eventos del outbox: `tokenization.request_submitted`, `…_changes_requested`, `…_approved`, `…_rejected`, `collection.published`, `collection.paused`, `collection.resumed` y `collection.closed`, cada uno con su procesador en el worker (por ahora solo dejan constancia).

### Cambios de comportamiento

- `PATCH /v1/lots/{id}`: bajar `estimatedBottles` por debajo de lo ya emitido como NFT responde 422 `TOK_ESTIMATE_BELOW_MINTED`.
- Suspender o revocar una bodega pasa sus colecciones publicadas a `PAUSED`; revocarla rechaza además sus solicitudes abiertas (contrato §3.5; la pausa del contrato en la red es del paso 3.2).

## Sin publicar · Ola 3: firmante, transacciones e identidad de la bodega (pasos 3.1 y 3.2)

Primera versión que **habla con la red** (solo testnet y red local; con las variables de la cadena vacías sigue deshabilitada). Detalle en el [README](README.md#firmante-transacciones-e-identidad-de-la-bodega-pasos-31-y-32).

### Añadido

- Firmante del worker que solo acepta intenciones registradas (`chain.tx.requested`), con validación previa (`CHN_INTENT_REJECTED`), firma separada de autorización y sobre, reintentos e idempotencia en la red. Colas `chain` y `chain-poll`; tareas `chain.tx.poll`, `chain.balance.check` y `chain.testnet.fund`.
- Identidad de cada bodega en la red al activarse (cuenta + contrato NFT leído de vuelta) y relleno de las bodegas activas (`chain.identity.backfill`).
- 12 rutas dejan de responder 501: `GET /v1/platform/chain/transactions`, `GET /v1/platform/chain/transactions/{id}`, `POST …/{id}/retry`, `POST …/{id}/abandon`, `GET /v1/platform/chain/accounts`, `GET /v1/platform/wineries/{id}/chain-account`, `POST /v1/platform/wineries/{id}/chain/provision`, `POST …/chain/pause`, `POST …/chain/unpause`, `GET /v1/organizations/current/chain-account`, `GET /.well-known/stellar.toml` y `GET /v1/public/chain/registry`.
- Código de error `CHN_DISABLED` (409): acción sobre la red con la cadena sin configurar.
- Evento del outbox `winery.status_changed` (suspensión, reactivación, revocación) y los de la cadena: `chain.tx.requested`, `chain.tx.confirmed`, `chain.tx.failed`, `chain.alert.raised`, `winery.chain_identity_ready`.
- Variables opcionales: `CHAIN_DEPLOY_MAX_FEE_STROOPS`, `CHAIN_TX_RETRY_DELAYS_MS`, `CHAIN_ENVIRONMENT`, `STELLAR_FRIENDBOT_URL`.
- `deploy/dev/generar-claves-cadena.sh`: genera las claves de la cadena en el servidor sin imprimirlas.

### Cambios

- `@stellar/stellar-sdk` 13.3.0 → **17.2.1** (fijada): la 13 no lee transacciones del protocolo 29.
- `WineryResponseDto.onchainRegisterTxHash`: el hash de `CREATE_WINERY_ACCOUNT` cuando la bodega tiene identidad (antes, siempre `null`).
- `GET /v1/platform/dashboard`: `chain.operationsBalanceXlm` y `chain.anchorBalanceXlm` son la última lectura del worker (antes, cero).
- Los 409 `CHN_TX_NOT_ABANDONABLE` y `CHN_TX_NOT_RETRYABLE` llevan también `meta.status`: abandonar exige una transacción `FAILED`, y una abandonada no se reintenta.

## 0.3.0-rc.0 · 2026-10-08 · Ola 3: tokenización y cadena (apertura)

Primera versión de la Ola 3 (contrato `o3-tokenizacion`, §12.1): publica el contrato y prepara la base; **todavía no envía nada a la red**. Detalle en el [README](README.md#-cadena-y-tokenización-ola-3--apertura) y en el [roadmap](docs/ROADMAP.md#etapa-3--tokenización-y-cadena-ola-3).

### Añadido

- 54 rutas de la cadena y la tokenización (etiquetas `Chain`, `Tokenization`, `Public`) con su forma definitiva y respuesta `501 NOT_IMPLEMENTED` hasta su paso (3.1–3.6). El OpenAPI pasa de 158 a 212 operaciones. `Idempotency-Key` es **obligatoria** en diez de ellas (sin cabecera: 422 `IDEMPOTENCY_KEY_REQUIRED` con `details[0].field = "Idempotency-Key"`).
- `GET /v1/public/collections/images/{imageId}`: las imágenes públicas de las colecciones las sirve la API (el almacenamiento es privado).
- Campos nuevos en respuestas existentes (aditivos): `tokenization` en `LotSummary` y `Lot`; `tokenization` y `chain` en `GET /v1/platform/dashboard`; `tokenization` en `GET /v1/traceability/dashboard`; capacidades `tokenization`, `chain` y `chain.admin` en `GET /v1/platform/permissions`; seis tipos de evento en la línea de tiempo del lote (`TOKENIZATION_AUTHORIZED`, `NFT_MINTED`, `COLLECTION_PUBLISHED`, `DOSSIER_ANCHORED`, `TOKENS_REDEEMABLE`, `SHORTFALL_DETECTED`).
- `LotDossier.anchor` y `PublicLotPassport.dossier.anchor` tienen forma (`DossierAnchor` / `PublicDossierAnchor`); siguen en `null` hasta el paso 3.5.
- Custodia de claves (`KeyCustody`) con los drivers `LOCAL` y `ENV` (solo testnet y red local), en el worker.
- Variables de la cadena, todas opcionales: ver el README. Sin ellas la cadena queda deshabilitada.

### Cambios de comportamiento (SE-02)

| Qué | Antes | Ahora |
|---|---|---|
| `GET /v1/users/me/wallet` | Dirección simulada (la creaba si faltaba) | 404 `CHN_WALLET_NOT_AVAILABLE` al personal; a un consumidor, su dirección custodial derivada cuando la tenga (Ola 4) |
| `primaryWallet` de `GET /v1/users/me` | Billetera simulada | Siempre `null` |
| `WineryResponseDto.stellarPublicKey` | Dirección simulada | La cuenta real de la bodega o `null` |
| `WineryResponseDto.onchainProducerId`, `onchainRegisterTxHash` | Valores simulados | `null` |
| Registro de un consumidor y aceptación de una invitación | Creaban una billetera simulada | No crean ninguna |
| Eventos `winery.created` y `member.added` | Activaban una bóveda simulada en el worker | Retirados (nadie los emitía desde H1) |
| `STELLAR_NETWORK` | `testnet`, `mainnet`, `futurenet`, `standalone` | `TESTNET`, `PUBLIC`, `LOCAL` (se siguen aceptando `testnet`, `mainnet` y `standalone`) |

Variables que dejan de leerse: `STELLAR_HORIZON_URL`, `STELLAR_SOROBAN_RPC_URL`, `STELLAR_RELAYER_SECRET_KEY`, `STELLAR_INDEXER_POLL_INTERVAL_MS`, `STELLAR_INDEXER_START_LEDGER`.

### Base de datos

Migración *expand* `20261008120000_o3_cadena_expand` (aditiva; no borra ninguna fila ni columna):

- 19 tablas de la cadena y la tokenización con sus invariantes (`CHECK minted ≤ quota`, únicos e índices parciales).
- `wineries`: columnas `chain_account_id`, `legacy_simulated_address` y `legacy_simulated_data`. Los valores de `stellar_public_key`, `dynamic_vault_id`, `onchain_producer_id` y `onchain_register_tx_hash` se copian a las columnas `legacy_*` y se ponen a `NULL`.
- `user_wallets`: columna `status`, `INVALID_SIMULATED` en todas las filas.
- La API anota `CHAIN_SIMULATED_WALLETS_INVALIDATED` en la bitácora, una sola vez, al arrancar tras la migración.

Antes de aplicarla en un entorno con datos: copia de la base (ver [`deploy/README.md`](deploy/README.md#4-migración-de-la-apertura-de-la-ola-3)).

## 0.2.0 · 2026-10-02 · Ola 2: ERP confiable (cierre H2)

Trazabilidad con el lote del servidor, reglas que no se pueden eludir, códigos por botella, expediente con hash y pasaporte público (contrato `o2-erp-confiable`). Esta versión **contrae**: retira lo legado que la apertura mantuvo y endurece el esquema. Detalle en [`docs/arquitectura/trazabilidad.md`](docs/arquitectura/trazabilidad.md#cierre-h2-contracción-v020).

### Cambios incompatibles

Rutas retiradas:

| Ruta | En su lugar |
|---|---|
| `PATCH /v1/harvest-batches/{id}/phyto-status` | `POST /v1/harvest-batches/{id}/phyto-decisions` |
| `POST /v1/bottling` | `POST /v1/lots/{id}/bottling` (y `…/preview`) |
| `POST /v1/lab-analyses` | `POST /v1/lots/{id}/lab-analyses` |
| `GET /v1/traceability/dag/{bottlingBatchId}` | `GET /v1/lots/{id}/graph` |
| `GET /v1/traceability/public/{lotCode}` | `GET /v1/public/passports/{code}` o `GET /v1/public/lots/{lotCode}` |

Campos de entrada retirados (enviarlos responde 422 `VALIDATION_ERROR`, salvo donde se indica) o que pasan a obligatorios:

| Ruta | Cambio |
|---|---|
| `POST /v1/harvest-batches` | Sin `phytosanitaryStatus` (422 `TRC_PHYTO_IN_CREATE`: el dictamen va aparte) ni `brixDegrees`, `initialPh`, `initialAcidityGl` (el análisis va en `maturity` o en `POST …/maturity-analyses`) |
| `POST /v1/terroirs`, `PATCH /v1/terroirs/{id}` | Sin `isDoEligible` (se calcula) |
| `POST /v1/fermentation-tanks` | Sin `harvestBatchId`; `inputs` (≥ 1) y `volumeFilledLiters`, obligatorios |
| `POST /v1/production-batches/distillation` | Sin `processEndDate`, `outputVolumeLiters`, `wasteVolumeLiters`, `additionalParams`, `isDoEligible` (el cierre va en `POST …/{id}/close` con `cuts` tipados); `inputVolumeLiters`, obligatorio |
| `POST /v1/lots/{id}/bottling`, `…/bottling/preview` | Sin `labelDesignUrl` (queda `labelDesignKey`) |
| `POST /v1/lots/{id}/lab-analyses` | Sin `laboratoryReportPdfUrl`; `laboratoryReportKey` (archivo subido con `POST /v1/uploads`), obligatorio |

Comportamiento:

- Crianza y destilación solo desde un tanque `COMPLETED`: en otro estado, 409 `TRC_TANK_NOT_COMPLETED` (se acabó la tolerancia de transición).
- El código de error `TRC_PRODUCT_TYPE_MISMATCH` desaparece con `POST /v1/bottling` (el tipo se deriva del origen).
- La variable `LOT_BACKFILL_ON_BOOT` ya no existe: el relleno de la apertura se retiró.

Los campos de **respuesta** no cambian (`labelDesignUrl`, `laboratoryReportPdfUrl`, `phytoInspectionPdfUrl`, `additionalParams`… siguen saliendo con los datos anteriores).

### Base de datos

- Migración `20261002180000_o2_contraer_h2`: `lot_id NOT NULL` en tanques, crianzas, destilaciones, embotellados y análisis de laboratorio (el pesaje sin lote sigue siendo válido); las 18 claves foráneas de la cadena anterior pasan a `RESTRICT`; índice único parcial de un código activo por serie de botella; índices de las claves consultadas; columna `laboratory_report_sha256`.
- La migración comprueba los datos antes de cambiar nada y **falla con un mensaje claro** si queda un registro sin lote o una serie con dos códigos activos. Comprobación previa y recuperación: [`deploy/README.md`](deploy/README.md#cierre-h2-v020-antes-y-después-del-despliegue).
- Preparado, sin aplicar: rol de la aplicación sin `DELETE` sobre la trazabilidad (`deploy/dev/sql/rol-app-sin-delete.sql`, `MIGRATE_DATABASE_URL`).

### Añadido

- `sha256` en la respuesta de `POST /v1/uploads` y en el informe de un análisis de laboratorio (`report.sha256`).
- `POST /v1/fermentation-tanks/{id}/clean` cierra un tanque `COMPLETED` con remanente cuando ya salió una destilación.
- Al anular una lectura de fermentación, el evento diario de lecturas del lote se recalcula.
- Semilla con los 21 lotes de demostración de `@drinks-on-chain/mocks` 0.5.0, uno o más en cada etapa y uno con el expediente cerrado; de solo inserción (un lote que ya existe no se reescribe).

### De la Ola 2 (ya en `dev` antes de esta versión)

Lote con instantánea de reglas, dictamen separado y sin autoaprobación, D.O. calculada, transiciones del tanque, cierre de la destilación con cortes y balance de masa, embotellado seguro con un código por botella, exportación de códigos (CSV y ZIP), laboratorio con unidades, correcciones compensatorias, expediente con hash canónico y raíz Merkle, vistas del lote (línea de tiempo, balance, grafo, panel, reporte, archivos) y pasaporte público de lotes y botellas. Ver [`docs/ROADMAP.md`](docs/ROADMAP.md), Etapa 2.

## 0.1.1 · 2026-10-01 · Lista de espera

Inscripción pública de consumidores y bodegas, bandeja y exportación en el back office, límites y captcha opcional.

## 0.1.0 · 2026-10-01 · Ola 1: organizaciones y back office (cierre H1)

Organizaciones y membresías con roles, alta de bodegas y equipo, configuración en dos niveles, bitácora y tablero del back office; retirada del rol global y de los campos de compatibilidad.

## 0.0.1 · 2026-09-27 · Ola 0: cimientos (H0)

CI y despliegue de desarrollo, sesiones cortas con renovación rotativa, bitácora encadenada, correo y archivos, outbox y worker, OpenAPI como contrato y semilla de demostración.
