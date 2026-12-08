import * as Joi from 'joi';
import {
  assertChainEnvCoherent,
  chainEnvValidationSchema,
} from '../modules/chain/chain.config';
import { assertMobileEnvCoherent } from '../modules/mobile/mobile.config';
import { SEMVER_RE } from '../modules/mobile/semver';

/**
 * Validación de variables de entorno (OP-03).
 *
 * Solo es obligatorio lo que el backend usa hoy: base de datos, Redis y JWT.
 * La cadena (Ola 3, contrato O3 §2.1) es opcional: sin sus variables la API
 * arranca con la cadena deshabilitada; las que se definan se validan. Las
 * variables de proveedores descartados (Dynamic, Supabase, pasarela bancaria,
 * contratos CONTRACT_* antiguos) y las de antes de la Ola 3
 * (`STELLAR_HORIZON_URL`, `STELLAR_SOROBAN_RPC_URL`, `STELLAR_RELAYER_SECRET_KEY`,
 * `STELLAR_INDEXER_*`) ya no se leen; si siguen en un .env antiguo se ignoran
 * (`allowUnknown`).
 */
export const envValidationSchema = Joi.object({
  // Servidor HTTP
  NODE_ENV: Joi.string()
    .valid('development', 'production', 'test')
    .default('development'),
  // 4000 en local: el 3000 lo usa el sitio de bodegas
  PORT: Joi.number().port().default(4000),
  APP_NAME: Joi.string().default('Drinks on Chain Backend'),

  // Base de Datos PostgreSQL
  DATABASE_URL: Joi.string()
    .uri({ scheme: ['postgres', 'postgresql'] })
    .required()
    .messages({
      'any.required': 'DATABASE_URL is a required environment variable',
      'string.uri': 'DATABASE_URL must be a valid PostgreSQL connection string',
    }),

  // Redis (salud hoy; BullMQ en la Ola 0 · 0.4)
  REDIS_URL: Joi.string()
    .uri({ scheme: ['redis', 'rediss'] })
    .required()
    .messages({
      'any.required': 'REDIS_URL is a required environment variable',
      'string.uri': 'REDIS_URL must be a valid Redis connection string',
    }),
  // Prefijo de las claves del worker en Redis (el mismo que el del worker):
  // la readiness lee ahí su latido
  QUEUE_PREFIX: Joi.string()
    .pattern(/^[a-zA-Z0-9_-]+$/)
    .default('doc'),

  // JWT
  JWT_SECRET: Joi.string().min(32).required().messages({
    'any.required': 'JWT_SECRET is a required environment variable',
    'string.min': 'JWT_SECRET must be at least 32 characters long',
  }),
  // Acceso de 15 min (contrato O0 §5): un valor mayor se recorta a 900 s
  JWT_EXPIRES_IN: Joi.string()
    .pattern(/^\d+\s*(ms|s|m|h|d)?$/i)
    .default('900s'),
  // Clave de la cadena de refrescos (HMAC), distinta de JWT_SECRET
  JWT_REFRESH_SECRET: Joi.string().min(32).required().messages({
    'any.required': 'JWT_REFRESH_SECRET is a required environment variable',
    'string.min': 'JWT_REFRESH_SECRET must be at least 32 characters long',
  }),

  // Obsoleta desde 0.5: la renovación dura 7 días (personal) o 30
  // (consumidores), ver SESSION_TTL_*. Se acepta para no romper .env antiguos.
  JWT_REFRESH_EXPIRES_IN: Joi.string().optional(),

  // Sesiones (contrato O0 §5). Sin valores por defecto aquí: los pone el
  // código (src/modules/auth/sessions/session.config.ts).
  SESSION_TTL_STAFF_DAYS: Joi.number().integer().min(1).max(90).optional(),
  SESSION_TTL_CONSUMER_DAYS: Joi.number().integer().min(1).max(365).optional(),
  // App móvil (B-04): días sin conectar antes de pedir entrar de nuevo
  SESSION_TTL_MOBILE_DAYS: Joi.number().integer().min(1).max(30).optional(),
  REFRESH_GRACE_SECONDS: Joi.number().integer().min(1).max(120).optional(),
  // SE-05: 403 ORG_NOT_ACTIVE en el ERP con la bodega no ACTIVE (Ola 1)
  FEATURE_ENFORCE_ACTIVE_ORG: Joi.boolean().optional(),

  // Segundo factor (PLT-05): clave con la que se cifran los secretos TOTP en
  // la base. Sin ella (solo fuera de producción real) se deriva de JWT_SECRET
  // con un aviso al arrancar; ver src/modules/auth/mfa/mfa-crypto.ts.
  MFA_ENCRYPTION_KEY: Joi.string().min(32).allow('').optional().messages({
    'string.min':
      'MFA_ENCRYPTION_KEY must be at least 32 characters long (openssl rand -base64 32)',
  }),
  // Captcha de los formularios públicos (Cloudflare Turnstile). En desarrollo
  // y en la CI, la clave de prueba de Cloudflare que siempre valida.
  TURNSTILE_SECRET_KEY: Joi.string()
    .allow('')
    .optional()
    .when('NODE_ENV', {
      is: 'production',
      then: Joi.string().required().invalid('').messages({
        'any.required': 'TURNSTILE_SECRET_KEY is required in production',
        'any.invalid': 'TURNSTILE_SECRET_KEY is required in production',
      }),
    }),
  // URL base de cada app en los enlaces de los correos (invitación,
  // recuperación, verificación). Por defecto, las de localhost.
  // Sitio de bodegas: verificación de las solicitudes de alta (/unirse/verificar)
  APP_URL_BODEGAS: Joi.string()
    .uri({ scheme: ['http', 'https'] })
    .allow('')
    .optional(),
  APP_URL_ERP: Joi.string()
    .uri({ scheme: ['http', 'https'] })
    .allow('')
    .optional(),
  APP_URL_BACKOFFICE: Joi.string()
    .uri({ scheme: ['http', 'https'] })
    .allow('')
    .optional(),
  APP_URL_POS: Joi.string()
    .uri({ scheme: ['http', 'https'] })
    .allow('')
    .optional(),
  APP_URL_MARKETPLACE: Joi.string()
    .uri({ scheme: ['http', 'https'] })
    .allow('')
    .optional(),
  // URL base del pasaporte público (OP-06, contrato O2 §6.3): el QR del lote y
  // de cada botella apunta a `{PASSPORT_BASE_URL}/b/{código}`. Por defecto, la
  // del Marketplace (APP_URL_MARKETPLACE); si tampoco, http://localhost:3005.
  PASSPORT_BASE_URL: Joi.string()
    .uri({ scheme: ['http', 'https'] })
    .allow('')
    .optional(),
  // Origen público de la API para los enlaces del pasaporte (expediente
  // canónico y adjuntos públicos, contrato O2 §12.2). Vacío = rutas relativas
  // (`/v1/public/lots/…`), que la app resuelve contra su propio proxy.
  API_PUBLIC_URL: Joi.string()
    .uri({ scheme: ['http', 'https'] })
    .allow('')
    .optional(),

  // Descarga de la app móvil (B-02). La clave firma el cursor: obligatoria en
  // producción; fuera de ella, si falta, se deriva de JWT_SECRET
  SYNC_CURSOR_SECRET: Joi.string()
    .min(32)
    .optional()
    .when('NODE_ENV', {
      is: 'production',
      then: Joi.string().min(32).required().messages({
        'any.required': 'SYNC_CURSOR_SECRET is required in production',
      }),
    }),
  SYNC_OVERLAP_SECONDS: Joi.number().integer().min(60).optional(),
  SYNC_HARVEST_WINDOW_DAYS: Joi.number().integer().min(1).optional(),
  SYNC_READINGS_WINDOW_DAYS: Joi.number().integer().min(1).optional(),
  // Cierre del expediente (B-12): días de vigencia del latido de un teléfono
  DOSSIER_DEVICE_HEARTBEAT_DAYS: Joi.number()
    .integer()
    .min(1)
    .max(60)
    .optional(),
  // Envío en lote (B-11): presupuesto de tiempo por petición (ms)
  SYNC_PUSH_BUDGET_MS: Joi.number().integer().min(1000).optional(),
  // Configuración de la app móvil (B-10, GET /v1/mobile/config). Versiones
  // MAYOR.MENOR.PARCHE; la última no menor que la mínima y los días sin
  // conexión no más que la sesión móvil (assertMobileEnvCoherent)
  MOBILE_MIN_SUPPORTED_VERSION: Joi.string()
    .pattern(SEMVER_RE)
    .optional()
    .messages({
      'string.pattern.base':
        'MOBILE_MIN_SUPPORTED_VERSION debe ser MAYOR.MENOR.PARCHE',
    }),
  MOBILE_LATEST_VERSION: Joi.string().pattern(SEMVER_RE).optional().messages({
    'string.pattern.base': 'MOBILE_LATEST_VERSION debe ser MAYOR.MENOR.PARCHE',
  }),
  MOBILE_UPDATE_URL_ANDROID: Joi.string()
    .uri({ scheme: ['https'] })
    .allow('')
    .optional(),
  MOBILE_UPDATE_URL_IOS: Joi.string()
    .uri({ scheme: ['https'] })
    .allow('')
    .optional(),
  MOBILE_MAX_OFFLINE_DAYS: Joi.number().integer().min(1).max(30).optional(),
  MOBILE_PHOTO_MAX_EDGE_PX: Joi.number()
    .integer()
    .min(800)
    .max(4096)
    .optional(),
  MOBILE_PHOTO_JPEG_QUALITY: Joi.number().integer().min(50).max(95).optional(),
  MOBILE_PHOTO_WIFI_ONLY_DEFAULT: Joi.boolean().optional(),
  MOBILE_STALE_DATA_WARNING_HOURS: Joi.number().integer().min(1).optional(),
  MOBILE_CLOCK_SKEW_WARNING_MINUTES: Joi.number().integer().min(1).optional(),
  RATE_LIMIT_MOBILE_CONFIG_PER_MINUTE: Joi.number().integer().min(1).optional(),
  // Subida reanudable por tus (B-13): apagada hasta la prueba de concepto
  TUS_ENABLED: Joi.boolean().optional(),
  TUS_CHUNK_MAX_BYTES: Joi.number()
    .integer()
    .min(64 * 1024)
    .max(16 * 1024 * 1024)
    .optional(),
  TUS_EXPIRATION_HOURS: Joi.number().integer().min(1).max(720).optional(),
  // Compresión de las respuestas JSON (B-08): false si el proxy ya comprime
  HTTP_COMPRESSION_ENABLED: Joi.boolean().optional(),
  // IP real detrás de nginx (SE-06): número de saltos de proxy (1) o lista de Express
  TRUST_PROXY: Joi.string().allow('').invalid('true').optional().messages({
    'any.invalid':
      'TRUST_PROXY=true confiaría en cualquier X-Forwarded-For; usa el número de saltos (1 con nginx)',
  }),
  // IP del cliente firmada por el proxy de las apps (O1-OPS-1): uno o varios
  // secretos separados por comas (rotación sin corte), de al menos 32
  // caracteres cada uno. Vacío = función desactivada.
  PROXY_SHARED_SECRET: Joi.string()
    .allow('')
    .optional()
    .custom((value: string, helpers) => {
      const secrets = value
        .split(',')
        .map((secret) => secret.trim())
        .filter((secret) => secret.length > 0);
      if (secrets.some((secret) => secret.length < 32)) {
        return helpers.error('string.proxySecret');
      }
      return value;
    })
    .messages({
      'string.proxySecret':
        'PROXY_SHARED_SECRET: cada secreto (separados por comas) debe tener al menos 32 caracteres (openssl rand -hex 32)',
    }),
  // Límites de peticiones por IP y minuto (SE-06, IAM-07)
  RATE_LIMIT_GLOBAL_PER_MINUTE: Joi.number().integer().min(1).optional(),
  RATE_LIMIT_AUTH_PER_MINUTE: Joi.number().integer().min(1).optional(),
  RATE_LIMIT_LOGIN_PER_MINUTE: Joi.number().integer().min(1).optional(),
  RATE_LIMIT_SIGNUP_PER_MINUTE: Joi.number().integer().min(1).optional(),
  RATE_LIMIT_REFRESH_PER_MINUTE: Joi.number().integer().min(1).optional(),
  // Formulario público de solicitud de alta (por IP y minuto)
  RATE_LIMIT_APPLICATION_PER_MINUTE: Joi.number().integer().min(1).optional(),
  // Pasaporte público (contrato O2 §12.4, S-24): peticiones por minuto e IP,
  // y códigos inexistentes por ventana antes del 429 PUB_TOO_MANY_LOOKUPS
  RATE_LIMIT_PASSPORT_PER_MINUTE: Joi.number().integer().min(1).optional(),
  RATE_LIMIT_PUBLIC_WINERIES_PER_MINUTE: Joi.number()
    .integer()
    .min(1)
    .optional(),
  // B-09: tope por IP sumando a todas las personas y descarga de la app
  RATE_LIMIT_IP_CEILING_PER_MINUTE: Joi.number().integer().min(1).optional(),
  RATE_LIMIT_SYNC_PER_MINUTE: Joi.number().integer().min(1).optional(),
  // App móvil (B-05): confirmación pública del borrado remoto, por IP
  RATE_LIMIT_DEVICE_WIPE_PER_MINUTE: Joi.number().integer().min(1).optional(),
  PASSPORT_MISS_LIMIT: Joi.number().integer().min(1).optional(),
  PASSPORT_MISS_WINDOW_SECONDS: Joi.number().integer().min(1).optional(),
  // Lista de espera (contrato O1b §1): inscripciones por minuto y por hora
  // por IP real, y por hora por correo. Captcha solo si se exige.
  WAITLIST_LIMIT_IP_MINUTE: Joi.number().integer().min(1).optional(),
  WAITLIST_LIMIT_IP_HOUR: Joi.number().integer().min(1).optional(),
  WAITLIST_LIMIT_EMAIL_HOUR: Joi.number().integer().min(1).optional(),
  WAITLIST_CAPTCHA_REQUIRED: Joi.boolean().optional(),
  // Bloqueo progresivo del login: fallos antes del primer bloqueo
  LOGIN_LOCK_EMAIL_THRESHOLD: Joi.number().integer().min(1).optional(),
  LOGIN_LOCK_IP_THRESHOLD: Joi.number().integer().min(1).optional(),

  // Cadena (Ola 3, contrato O3 §2.1): red, RPC, explorador, custodio de
  // claves y puerta de emisión. Todas opcionales (src/modules/chain/chain.config.ts)
  ...chainEnvValidationSchema,

  // Almacenamiento de objetos privado (OPS-06, SE-04): s3 (MinIO) o local
  STORAGE_DRIVER: Joi.string().valid('local', 's3').default('local'),
  STORAGE_LOCAL_PATH: Joi.string().default('./uploads'),
  // Origen público de la API para las URL firmadas del driver local
  // (por defecto http://localhost:<PORT>)
  STORAGE_BASE_URL: Joi.string()
    .uri({ scheme: ['http', 'https'] })
    .allow('')
    .optional(),
  // Vida de las URL firmadas de lectura (máx. 1 h)
  STORAGE_SIGNED_URL_TTL_SECONDS: Joi.number()
    .integer()
    .min(30)
    .max(3600)
    .default(900),
  // Secreto de las URL firmadas del driver local (por defecto, derivado de JWT_SECRET)
  STORAGE_SIGNING_SECRET: Joi.string().min(32).allow('').optional(),
  S3_ENDPOINT: Joi.string()
    .uri({ scheme: ['http', 'https'] })
    .allow(''),
  // Endpoint que ve el navegador, si difiere del interno (p. ej. detrás de nginx)
  S3_PUBLIC_ENDPOINT: Joi.string()
    .uri({ scheme: ['http', 'https'] })
    .allow(''),
  S3_REGION: Joi.string().default('us-east-1'),
  S3_FORCE_PATH_STYLE: Joi.boolean().default(true),
  S3_BUCKET: Joi.string()
    .pattern(/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/)
    .when('STORAGE_DRIVER', { is: 's3', then: Joi.required() }),
  S3_ACCESS_KEY: Joi.string().when('STORAGE_DRIVER', {
    is: 's3',
    then: Joi.required(),
  }),
  S3_SECRET_KEY: Joi.string().when('STORAGE_DRIVER', {
    is: 's3',
    then: Joi.required(),
  }),

  // Logs: json (por defecto, una línea por entrada) o text (legible en local)
  LOG_FORMAT: Joi.string().valid('json', 'text').default('json'),

  // Swagger UI en /docs y documento en /docs-json (SE-08). Sin definir:
  // activo fuera de producción, apagado en producción. El contrato versionado
  // es openapi.json.
  SWAGGER_ENABLED: Joi.boolean().optional(),

  // CORS: lista de orígenes exactos separada por comas; sin comodines.
  // Obligatoria en producción. El formato de cada origen se valida al
  // arrancar (src/config/cors.config.ts).
  CORS_ALLOWED_ORIGINS: Joi.string()
    .allow('')
    .pattern(/^[^*]*$/)
    .messages({
      'string.pattern.base':
        'CORS_ALLOWED_ORIGINS must list exact origins; "*" is not allowed',
    })
    .when('NODE_ENV', {
      is: 'production',
      then: Joi.string().required().invalid('').messages({
        'any.required': 'CORS_ALLOWED_ORIGINS is required in production',
        'any.invalid': 'CORS_ALLOWED_ORIGINS is required in production',
      }),
    }),
})
  .custom(assertChainEnvCoherent)
  .custom(assertMobileEnvCoherent);
