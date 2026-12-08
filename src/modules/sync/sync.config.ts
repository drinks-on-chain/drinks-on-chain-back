import { createHmac } from 'node:crypto';
import { ConfigService } from '@nestjs/config';

/** Ventana de solapamiento por defecto (s): cubre transacciones de hasta 15 s. */
export const DEFAULT_SYNC_OVERLAP_SECONDS = 120;
export const MIN_SYNC_OVERLAP_SECONDS = 60;
/** Pesajes que entran en la descarga por su fecha de ingreso. */
export const DEFAULT_SYNC_HARVEST_WINDOW_DAYS = 60;
/** Lecturas y tratamientos de la descarga inicial. */
export const DEFAULT_SYNC_READINGS_WINDOW_DAYS = 14;
export const DEFAULT_SYNC_PAGE_LIMIT = 200;
export const MAX_SYNC_PAGE_LIMIT = 500;
/** Presupuesto de tiempo de un envío en lote (B-11): 10 s. */
export const DEFAULT_SYNC_PUSH_BUDGET_MS = 10_000;
export const MIN_SYNC_PUSH_BUDGET_MS = 1_000;

export interface SyncSettings {
  cursorSecret: string;
  overlapSeconds: number;
  harvestWindowDays: number;
  readingsWindowDays: number;
  /** Tras este tiempo, las operaciones del lote que no empezaron salen `NOT_PROCESSED`. */
  pushBudgetMs: number;
}

export const SYNC_SETTINGS = Symbol('SYNC_SETTINGS');

function intAtLeast(value: unknown, min: number, fallback: number): number {
  const n = Number(value);
  return Number.isInteger(n) && n >= min ? n : fallback;
}

/**
 * Ajustes de la descarga (B-02). `SYNC_CURSOR_SECRET` es obligatoria en
 * producción (lo valida `env.validation.ts`); fuera de ella, si falta, se
 * deriva de `JWT_SECRET` para no pedir otra variable en desarrollo.
 */
export function syncSettingsFromConfig(config: ConfigService): SyncSettings {
  const explicit = config.get<string>('SYNC_CURSOR_SECRET');
  const cursorSecret =
    explicit && explicit.length > 0
      ? explicit
      : createHmac('sha256', config.getOrThrow<string>('JWT_SECRET'))
          .update('doc:sync-cursor')
          .digest('hex');
  return {
    cursorSecret,
    overlapSeconds: intAtLeast(
      config.get('SYNC_OVERLAP_SECONDS'),
      MIN_SYNC_OVERLAP_SECONDS,
      DEFAULT_SYNC_OVERLAP_SECONDS,
    ),
    harvestWindowDays: intAtLeast(
      config.get('SYNC_HARVEST_WINDOW_DAYS'),
      1,
      DEFAULT_SYNC_HARVEST_WINDOW_DAYS,
    ),
    readingsWindowDays: intAtLeast(
      config.get('SYNC_READINGS_WINDOW_DAYS'),
      1,
      DEFAULT_SYNC_READINGS_WINDOW_DAYS,
    ),
    pushBudgetMs: intAtLeast(
      config.get('SYNC_PUSH_BUDGET_MS'),
      MIN_SYNC_PUSH_BUDGET_MS,
      DEFAULT_SYNC_PUSH_BUDGET_MS,
    ),
  };
}
