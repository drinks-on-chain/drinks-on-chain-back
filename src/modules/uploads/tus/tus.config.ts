import { join } from 'node:path';
import { ConfigService } from '@nestjs/config';
import type { DataStore } from '@tus/server';
import { FileStore } from '@tus/file-store';
import { S3Store } from '@tus/s3-store';

/** Ruta de las subidas reanudables (B-13). */
export const TUS_PATH = '/v1/uploads/tus';
export const DEFAULT_TUS_CHUNK_MAX_BYTES = 1024 * 1024;
export const DEFAULT_TUS_EXPIRATION_HOURS = 72;
/** Límites propios por persona (tus corre fuera del throttler de Nest). */
export const TUS_PATCH_PER_MINUTE = 600;
export const TUS_CREATE_PER_MINUTE = 30;

export interface TusSettings {
  enabled: boolean;
  /** Tamaño máximo de cada `PATCH`. */
  chunkMaxBytes: number;
  /** Una subida incompleta caduca pasadas estas horas. */
  expirationHours: number;
}

function int(value: unknown, fallback: number): number {
  const n = Number(value);
  return value !== undefined && value !== '' && Number.isInteger(n) && n > 0
    ? n
    : fallback;
}

export function tusSettingsFromConfig(config: ConfigService): TusSettings {
  return {
    enabled:
      String(config.get('TUS_ENABLED') ?? 'false').toLowerCase() === 'true',
    chunkMaxBytes: int(
      config.get('TUS_CHUNK_MAX_BYTES'),
      DEFAULT_TUS_CHUNK_MAX_BYTES,
    ),
    expirationHours: int(
      config.get('TUS_EXPIRATION_HOURS'),
      DEFAULT_TUS_EXPIRATION_HOURS,
    ),
  };
}

/**
 * Almacén de las subidas en curso: el mismo S3 (MinIO) que el resto de
 * archivos, o una carpeta junto al almacenamiento local. Los trozos y su
 * `.info` viven fuera del prefijo `org/`, así que nunca se sirven; al
 * terminar, el archivo pasa a su `key` definitiva y la subida se borra.
 */
export function createTusDatastore(
  config: ConfigService,
  settings: TusSettings,
): DataStore {
  const expirationPeriodInMilliseconds = settings.expirationHours * 3600 * 1000;
  const driver = (
    config.get<string>('STORAGE_DRIVER') ?? 'local'
  ).toLowerCase();
  if (driver === 's3') {
    return new S3Store({
      expirationPeriodInMilliseconds,
      s3ClientConfig: {
        bucket: config.getOrThrow<string>('S3_BUCKET'),
        region: config.get<string>('S3_REGION') ?? 'us-east-1',
        endpoint: config.get<string>('S3_ENDPOINT') || undefined,
        forcePathStyle:
          String(config.get('S3_FORCE_PATH_STYLE') ?? 'true') === 'true',
        credentials: {
          accessKeyId: config.getOrThrow<string>('S3_ACCESS_KEY'),
          secretAccessKey: config.getOrThrow<string>('S3_SECRET_KEY'),
        },
      },
    });
  }
  return new FileStore({
    directory: join(
      config.get<string>('STORAGE_LOCAL_PATH') ?? './uploads',
      '.tus',
    ),
    expirationPeriodInMilliseconds,
  });
}
