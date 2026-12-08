import { ConfigService } from '@nestjs/config';
import type * as Joi from 'joi';
import { DEFAULT_SESSION_TTL_MOBILE_DAYS } from '@modules/auth/sessions/session.config';
import { syncSettingsFromConfig } from '@modules/sync/sync.config';
import { compareSemver } from './semver';

export const DEFAULT_MOBILE_MIN_SUPPORTED_VERSION = '1.0.0';
export const DEFAULT_PHOTO_MAX_EDGE_PX = 1600;
export const DEFAULT_PHOTO_JPEG_QUALITY = 80;
export const DEFAULT_STALE_DATA_WARNING_HOURS = 24;
export const DEFAULT_CLOCK_SKEW_WARNING_MINUTES = 5;

/** Configuración del cliente móvil (`GET /v1/mobile/config`, B-10). */
export interface MobileConfigView {
  minSupportedVersion: string;
  latestVersion: string;
  updateUrls: { android: string | null; ios: string | null };
  maxOfflineDays: number;
  photo: { maxEdgePx: number; jpegQuality: number; wifiOnlyDefault: boolean };
  sync: {
    harvestWindowDays: number;
    readingsWindowDays: number;
    staleDataWarningHours: number;
  };
  clockSkewWarningMinutes: number;
}

export const MOBILE_CONFIG = Symbol('MOBILE_CONFIG');

function int(value: unknown, fallback: number): number {
  const n = Number(value);
  return value !== undefined && value !== '' && Number.isInteger(n)
    ? n
    : fallback;
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : null;
}

/**
 * Valores del entorno (validados al arrancar en `env.validation.ts`).
 * `maxOfflineDays` es `MOBILE_MAX_OFFLINE_DAYS` o, sin ella, la duración de
 * la sesión móvil (`SESSION_TTL_MOBILE_DAYS`); las ventanas de descarga son
 * las mismas variables que usa `GET /v1/sync/pull` (B-02).
 */
export function mobileConfigFromConfig(
  config: ConfigService,
): MobileConfigView {
  const minSupportedVersion =
    text(config.get('MOBILE_MIN_SUPPORTED_VERSION')) ??
    DEFAULT_MOBILE_MIN_SUPPORTED_VERSION;
  const sessionDays = int(
    config.get('SESSION_TTL_MOBILE_DAYS'),
    DEFAULT_SESSION_TTL_MOBILE_DAYS,
  );
  const sync = syncSettingsFromConfig(config);
  const wifiOnly = config.get<unknown>('MOBILE_PHOTO_WIFI_ONLY_DEFAULT');
  return {
    minSupportedVersion,
    latestVersion:
      text(config.get('MOBILE_LATEST_VERSION')) ?? minSupportedVersion,
    updateUrls: {
      android: text(config.get('MOBILE_UPDATE_URL_ANDROID')),
      ios: text(config.get('MOBILE_UPDATE_URL_IOS')),
    },
    maxOfflineDays: int(config.get('MOBILE_MAX_OFFLINE_DAYS'), sessionDays),
    photo: {
      maxEdgePx: int(
        config.get('MOBILE_PHOTO_MAX_EDGE_PX'),
        DEFAULT_PHOTO_MAX_EDGE_PX,
      ),
      jpegQuality: int(
        config.get('MOBILE_PHOTO_JPEG_QUALITY'),
        DEFAULT_PHOTO_JPEG_QUALITY,
      ),
      wifiOnlyDefault:
        wifiOnly === undefined || wifiOnly === ''
          ? true
          : String(wifiOnly).toLowerCase() !== 'false',
    },
    sync: {
      harvestWindowDays: sync.harvestWindowDays,
      readingsWindowDays: sync.readingsWindowDays,
      staleDataWarningHours: int(
        config.get('MOBILE_STALE_DATA_WARNING_HOURS'),
        DEFAULT_STALE_DATA_WARNING_HOURS,
      ),
    },
    clockSkewWarningMinutes: int(
      config.get('MOBILE_CLOCK_SKEW_WARNING_MINUTES'),
      DEFAULT_CLOCK_SKEW_WARNING_MINUTES,
    ),
  };
}

/**
 * Coherencia de las variables de la app móvil (B-10): la última versión no
 * puede ser menor que la mínima, y la app no puede prometer más días sin
 * conexión de los que dura su sesión. Si no, el servidor no arranca.
 */
export function assertMobileEnvCoherent<T extends Record<string, unknown>>(
  value: T,
  helpers: Joi.CustomHelpers,
): T | Joi.ErrorReport {
  const min =
    text(value.MOBILE_MIN_SUPPORTED_VERSION) ??
    DEFAULT_MOBILE_MIN_SUPPORTED_VERSION;
  const latest = text(value.MOBILE_LATEST_VERSION);
  if (latest && compareSemver(latest, min) < 0) {
    return helpers.message({
      custom: `MOBILE_LATEST_VERSION (${latest}) no puede ser menor que MOBILE_MIN_SUPPORTED_VERSION (${min})`,
    });
  }
  const offline = value.MOBILE_MAX_OFFLINE_DAYS;
  if (offline !== undefined && offline !== '') {
    const session = int(
      value.SESSION_TTL_MOBILE_DAYS,
      DEFAULT_SESSION_TTL_MOBILE_DAYS,
    );
    if (Number(offline) > session) {
      return helpers.message({
        custom: `MOBILE_MAX_OFFLINE_DAYS (${String(offline)}) no puede superar SESSION_TTL_MOBILE_DAYS (${session}): la sesión móvil caducaría antes`,
      });
    }
  }
  return value;
}
