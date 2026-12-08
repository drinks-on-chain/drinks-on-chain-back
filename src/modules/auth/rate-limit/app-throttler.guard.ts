import { ExecutionContext, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  ThrottlerException,
  ThrottlerGuard,
  ThrottlerLimitDetail,
  ThrottlerModuleOptions,
} from '@nestjs/throttler';
import type { Response } from 'express';

/** Límite global por IP real (todas las rutas juntas). */
export const GLOBAL_THROTTLER = 'global';
/** Límite de las rutas de `/auth/*` (por ruta e IP; se ajusta con `@Throttle`). */
export const AUTH_THROTTLER = 'auth';
/** Límite del pasaporte público (por IP, todas sus rutas juntas; contrato O2 §12.4). */
export const PASSPORT_THROTTLER = 'passport';
/** Límite de los perfiles públicos de bodegas (por IP; contrato O2 §12.4). */
export const PUBLIC_WINERIES_THROTTLER = 'publicWineries';
/** Confirmación del borrado remoto de la app móvil (pública; por IP, B-05). */
export const DEVICE_WIPE_THROTTLER = 'deviceWipe';
/** Tope por IP de todas las rutas (B-09): frena a quien reparte entre `sub` inventados. */
export const IP_CEILING_THROTTLER = 'ipCeiling';
/** Descarga de la app móvil (`/v1/sync/*`, B-02), por persona (B-09). */
export const SYNC_THROTTLER = 'sync';
/** Configuración pública de la app móvil (`/v1/mobile/config`, B-10), por IP. */
export const MOBILE_CONFIG_THROTTLER = 'mobileConfig';

export const DEFAULT_RATE_LIMITS = {
  globalPerMinute: 300,
  authPerMinute: 20,
  loginPerMinute: 10,
  signupPerMinute: 5,
  refreshPerMinute: 30,
  /** Formulario público de solicitud de alta (por IP). */
  applicationPerMinute: 5,
  /** Pasaporte público: `/v1/public/passports|lots|bottles` (S-24). */
  passportPerMinute: 60,
  /** `/v1/public/wineries` y `/v1/public/wineries/{slug}`. */
  publicWineriesPerMinute: 120,
  /** `POST /v1/devices/current/wipe-confirmation` (B-05). */
  deviceWipePerMinute: 10,
  /** Tope por IP de toda la API, sumando a todas las personas (B-09). */
  ipCeilingPerMinute: 2000,
  /** `/v1/sync/*` por persona (B-09). */
  syncPerMinute: 120,
  /** `GET /v1/mobile/config` por IP (B-10). */
  mobileConfigPerMinute: 60,
} as const;

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * `sub` del token de acceso **sin verificar la firma** (B-09). Solo elige el
 * contador del límite: si el token es falso, `AccessTokenGuard` lo rechaza
 * después, y el tope por IP (`ipCeiling`) frena a quien reparta peticiones
 * entre `sub` inventados. `null` si no hay token o no se puede leer.
 */
export function unverifiedSubject(authorization: unknown): string | null {
  if (typeof authorization !== 'string') return null;
  const match = /^Bearer\s+([^.\s]+)\.([^.\s]+)\.[^.\s]+$/i.exec(
    authorization.trim(),
  );
  if (!match) return null;
  try {
    const payload: unknown = JSON.parse(
      Buffer.from(match[2], 'base64url').toString('utf8'),
    );
    const sub =
      typeof payload === 'object' && payload !== null
        ? (payload as Record<string, unknown>).sub
        : null;
    return typeof sub === 'string' && UUID_RE.test(sub) ? sub : null;
  } catch {
    return null;
  }
}

/**
 * Contador por persona (B-09): con un acceso legible, `user:<sub>`; sin él,
 * la IP real como siempre. Varios teléfonos de una bodega salen por la misma
 * IP del wifi y no deben compartir el cupo. El dispositivo no se usa: aún no
 * está validado cuando corre este guard (iría antes que `AccessTokenGuard`).
 */
export function personTracker(req: Record<string, unknown>): string {
  const headers = (req.headers ?? {}) as Record<string, unknown>;
  const sub = unverifiedSubject(headers.authorization);
  if (sub) return `user:${sub}`;
  return typeof req.ip === 'string' ? req.ip : 'unknown';
}

/** IP real (`request.ip` con `trust proxy`). */
function ipTracker(req: Record<string, unknown>): string {
  return typeof req.ip === 'string' ? req.ip : 'unknown';
}

function positiveInt(value: unknown, fallback: number): number {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? n : fallback;
}

/** Límite por minuto de una ruta de autenticación (variable de entorno o por defecto). */
export function authRouteLimit(
  envName: string,
  fallback: number,
): () => number {
  return () => positiveInt(process.env[envName], fallback);
}

/**
 * Controladores con el límite de `/auth/*` (por IP y ruta): sesión, cuenta,
 * segundo factor, las rutas públicas de invitaciones (tokens), el formulario
 * público de solicitud de alta y la inscripción en la lista de espera.
 */
export const AUTH_RATE_LIMITED_CONTROLLERS: ReadonlySet<string> = new Set([
  'AuthController',
  'AccountController',
  'MfaController',
  'PublicInvitationsController',
  'PublicWineryApplicationsController',
  'PublicWaitlistController',
]);

const isAuthRoute = (context: ExecutionContext): boolean =>
  AUTH_RATE_LIMITED_CONTROLLERS.has(context.getClass().name);

const PASSPORT_CONTROLLERS: ReadonlySet<string> = new Set([
  'PublicPassportsController',
]);
const SYNC_CONTROLLERS: ReadonlySet<string> = new Set(['SyncController']);
const MOBILE_CONFIG_CONTROLLERS: ReadonlySet<string> = new Set([
  'MobileConfigController',
]);
const isWipeConfirmation = (context: ExecutionContext): boolean =>
  context.getClass().name === 'CurrentDeviceController' &&
  context.getHandler().name === 'confirmWipe';
const PUBLIC_WINERIES_CONTROLLERS: ReadonlySet<string> = new Set([
  'PublicWineriesController',
  'PublicWineriesDirectoryController',
]);

/**
 * Límites de peticiones (SE-06, IAM-07, B-09). La IP es la real (`request.ip`
 * con `trust proxy`, ver `configureApp`):
 * - `global`: `RATE_LIMIT_GLOBAL_PER_MINUTE` (300) para toda la API, **por
 *   persona** con un acceso (`user:<sub>`) y por IP sin él (B-09);
 * - `ipCeiling`: `RATE_LIMIT_IP_CEILING_PER_MINUTE` (2 000) por IP sumando a
 *   todas las personas, salvo el pasaporte y los perfiles públicos (que ya
 *   tienen su límite);
 * - `sync`: `RATE_LIMIT_SYNC_PER_MINUTE` (120) por persona en `/v1/sync/*`;
 * - `mobileConfig`: `RATE_LIMIT_MOBILE_CONFIG_PER_MINUTE` (60) por IP en la
 *   configuración pública de la app (B-10);
 * - `auth`: `RATE_LIMIT_AUTH_PER_MINUTE` (20) por IP y ruta de `/auth/*`, con
 *   límites propios en login, signup y refresh (`@Throttle`);
 * - `passport`: `RATE_LIMIT_PASSPORT_PER_MINUTE` (60) por IP en el pasaporte
 *   público, y `publicWineries`: `RATE_LIMIT_PUBLIC_WINERIES_PER_MINUTE`
 *   (120) por IP en los perfiles públicos de bodegas (contrato O2 §12.4);
 * - `deviceWipe`: 10 por IP en la confirmación del borrado remoto (B-05).
 *
 * Los contadores viven en memoria: con varias instancias, cada una cuenta
 * aparte (docs/rules/08).
 */
export function throttlerOptionsFromConfig(
  config: ConfigService,
): ThrottlerModuleOptions {
  return {
    throttlers: [
      {
        name: GLOBAL_THROTTLER,
        ttl: 60_000,
        limit: positiveInt(
          config.get('RATE_LIMIT_GLOBAL_PER_MINUTE'),
          DEFAULT_RATE_LIMITS.globalPerMinute,
        ),
        // Un solo contador por persona (o IP) para todas las rutas
        getTracker: personTracker,
        generateKey: (_context, tracker, name) => `${name}:${tracker}`,
      },
      {
        name: AUTH_THROTTLER,
        ttl: 60_000,
        limit: positiveInt(
          config.get('RATE_LIMIT_AUTH_PER_MINUTE'),
          DEFAULT_RATE_LIMITS.authPerMinute,
        ),
        skipIf: (context) => !isAuthRoute(context),
      },
      {
        name: PASSPORT_THROTTLER,
        ttl: 60_000,
        limit: positiveInt(
          config.get('RATE_LIMIT_PASSPORT_PER_MINUTE'),
          DEFAULT_RATE_LIMITS.passportPerMinute,
        ),
        skipIf: (context) => !PASSPORT_CONTROLLERS.has(context.getClass().name),
        // Un solo contador por IP para todas las rutas del pasaporte
        generateKey: (_context, tracker, name) => `${name}:${tracker}`,
      },
      {
        name: PUBLIC_WINERIES_THROTTLER,
        ttl: 60_000,
        limit: positiveInt(
          config.get('RATE_LIMIT_PUBLIC_WINERIES_PER_MINUTE'),
          DEFAULT_RATE_LIMITS.publicWineriesPerMinute,
        ),
        skipIf: (context) =>
          !PUBLIC_WINERIES_CONTROLLERS.has(context.getClass().name),
        generateKey: (_context, tracker, name) => `${name}:${tracker}`,
      },
      {
        name: DEVICE_WIPE_THROTTLER,
        ttl: 60_000,
        limit: positiveInt(
          config.get('RATE_LIMIT_DEVICE_WIPE_PER_MINUTE'),
          DEFAULT_RATE_LIMITS.deviceWipePerMinute,
        ),
        skipIf: (context) => !isWipeConfirmation(context),
        generateKey: (_context, tracker, name) => `${name}:${tracker}`,
      },
      {
        name: IP_CEILING_THROTTLER,
        ttl: 60_000,
        limit: positiveInt(
          config.get('RATE_LIMIT_IP_CEILING_PER_MINUTE'),
          DEFAULT_RATE_LIMITS.ipCeilingPerMinute,
        ),
        // El pasaporte y el directorio público ya tienen su límite por IP
        skipIf: (context) =>
          PASSPORT_CONTROLLERS.has(context.getClass().name) ||
          PUBLIC_WINERIES_CONTROLLERS.has(context.getClass().name),
        getTracker: ipTracker,
        generateKey: (_context, tracker, name) => `${name}:${tracker}`,
      },
      {
        name: SYNC_THROTTLER,
        ttl: 60_000,
        limit: positiveInt(
          config.get('RATE_LIMIT_SYNC_PER_MINUTE'),
          DEFAULT_RATE_LIMITS.syncPerMinute,
        ),
        skipIf: (context) => !SYNC_CONTROLLERS.has(context.getClass().name),
        getTracker: personTracker,
        generateKey: (_context, tracker, name) => `${name}:${tracker}`,
      },
      {
        name: MOBILE_CONFIG_THROTTLER,
        ttl: 60_000,
        limit: positiveInt(
          config.get('RATE_LIMIT_MOBILE_CONFIG_PER_MINUTE'),
          DEFAULT_RATE_LIMITS.mobileConfigPerMinute,
        ),
        skipIf: (context) =>
          !MOBILE_CONFIG_CONTROLLERS.has(context.getClass().name),
        getTracker: ipTracker,
        generateKey: (_context, tracker, name) => `${name}:${tracker}`,
      },
    ],
  };
}

/**
 * `ThrottlerGuard` global con `Retry-After` estándar (el de la librería añade
 * el nombre del límite al nombre de la cabecera).
 */
@Injectable()
export class AppThrottlerGuard extends ThrottlerGuard {
  protected async throwThrottlingException(
    context: ExecutionContext,
    detail: ThrottlerLimitDetail,
  ): Promise<void> {
    const response = context.switchToHttp().getResponse<Response>();
    response.setHeader(
      'Retry-After',
      String(Math.max(1, Math.ceil(detail.timeToBlockExpire))),
    );
    throw new ThrottlerException(await this.getErrorMessage(context, detail));
  }

  protected async shouldSkip(context: ExecutionContext): Promise<boolean> {
    return context.getType() !== 'http';
  }
}
