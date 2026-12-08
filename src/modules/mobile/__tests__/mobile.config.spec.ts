import type { ConfigService } from '@nestjs/config';
import { envValidationSchema } from '../../../config/env.validation';
import { mobileConfigFromConfig } from '../mobile.config';

const BASE = {
  DATABASE_URL: 'postgresql://postgres:x@localhost:5435/db',
  REDIS_URL: 'redis://localhost:6379',
  JWT_SECRET: 'super-secret-key-drinks-on-chain-min-32-chars',
  JWT_REFRESH_SECRET: 'super-secret-refresh-key-min-32-chars',
};

const config = (env: Record<string, string>) =>
  ({
    get: (key: string) => env[key],
    getOrThrow: (key: string) => {
      const value = { ...BASE, ...env }[key];
      if (value === undefined) throw new Error(key);
      return value;
    },
  }) as unknown as ConfigService;

describe('configuración de la app móvil (B-10)', () => {
  it('valores por defecto', () => {
    expect(mobileConfigFromConfig(config({}))).toEqual({
      minSupportedVersion: '1.0.0',
      latestVersion: '1.0.0',
      updateUrls: { android: null, ios: null },
      maxOfflineDays: 7,
      photo: { maxEdgePx: 1600, jpegQuality: 80, wifiOnlyDefault: true },
      sync: {
        harvestWindowDays: 60,
        readingsWindowDays: 14,
        staleDataWarningHours: 24,
      },
      clockSkewWarningMinutes: 5,
    });
  });

  it('las variables cambian la respuesta; las ventanas son las de la descarga', () => {
    const view = mobileConfigFromConfig(
      config({
        MOBILE_MIN_SUPPORTED_VERSION: '1.1.0',
        MOBILE_LATEST_VERSION: '1.3.2',
        MOBILE_UPDATE_URL_ANDROID: 'https://play.example/app',
        SESSION_TTL_MOBILE_DAYS: '10',
        MOBILE_PHOTO_WIFI_ONLY_DEFAULT: 'false',
        SYNC_HARVEST_WINDOW_DAYS: '90',
      }),
    );
    expect(view).toMatchObject({
      minSupportedVersion: '1.1.0',
      latestVersion: '1.3.2',
      updateUrls: { android: 'https://play.example/app', ios: null },
      maxOfflineDays: 10,
      photo: { wifiOnlyDefault: false },
      sync: { harvestWindowDays: 90 },
    });
    expect(
      mobileConfigFromConfig(config({ MOBILE_MAX_OFFLINE_DAYS: '5' }))
        .maxOfflineDays,
    ).toBe(5);
  });

  describe('validación al arrancar', () => {
    const validate = (env: Record<string, string>) =>
      envValidationSchema.validate({ ...BASE, ...env }).error?.message;

    it('versiones MAYOR.MENOR.PARCHE y la última no menor que la mínima', () => {
      expect(validate({ MOBILE_MIN_SUPPORTED_VERSION: '1.0' })).toContain(
        'MAYOR.MENOR.PARCHE',
      );
      expect(
        validate({
          MOBILE_MIN_SUPPORTED_VERSION: '1.10.0',
          MOBILE_LATEST_VERSION: '1.2.0',
        }),
      ).toContain('no puede ser menor');
      expect(
        validate({
          MOBILE_MIN_SUPPORTED_VERSION: '1.2.0',
          MOBILE_LATEST_VERSION: '1.10.0',
        }),
      ).toBeUndefined();
    });

    it('los días sin conexión no superan la sesión móvil', () => {
      expect(validate({ MOBILE_MAX_OFFLINE_DAYS: '8' })).toContain(
        'SESSION_TTL_MOBILE_DAYS',
      );
      expect(
        validate({
          MOBILE_MAX_OFFLINE_DAYS: '8',
          SESSION_TTL_MOBILE_DAYS: '10',
        }),
      ).toBeUndefined();
    });

    it('fotos dentro de sus márgenes', () => {
      expect(validate({ MOBILE_PHOTO_MAX_EDGE_PX: '500' })).toBeDefined();
      expect(validate({ MOBILE_PHOTO_JPEG_QUALITY: '99' })).toBeDefined();
      expect(validate({ MOBILE_PHOTO_MAX_EDGE_PX: '2048' })).toBeUndefined();
    });
  });
});
