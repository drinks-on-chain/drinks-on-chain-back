import { createHmac, timingSafeEqual } from 'node:crypto';
import { AppException } from '@shared/exceptions/app.exception';
import { ErrorCode } from '@shared/exceptions/error-codes';

/** Versión del formato del cursor (un cambio obliga a la descarga inicial). */
export const SYNC_CURSOR_VERSION = 1;
/** Un cursor de más de 30 días → 410 `SYNC_CURSOR_EXPIRED`. */
export const SYNC_CURSOR_MAX_AGE_MS = 30 * 24 * 3600 * 1000;

/**
 * Estado de una pasada de la descarga (B-02). Viaja firmado (HMAC-SHA256)
 * dentro del cursor opaco: el cliente no puede cambiarlo, y aun así nunca se
 * consulta con su `wineryId` (se compara con el de la sesión).
 */
export interface SyncCursorState {
  v: number;
  wineryId: string;
  userId: string;
  role: string;
  /** Desde cuándo (`updated_at >=`) trae cambios esta pasada; `null` = inicial. */
  since: string | null;
  /** Marca de agua de esta pasada: el `since` de la siguiente. */
  mark: string;
  /** Tipo (índice en el orden fijo de la descarga) por el que va. */
  phase: number;
  /** Última fila enviada del tipo actual (`(updated_at, id)`), o `null`. */
  after: { updatedAt: string; id: string } | null;
  /** Emisión (ms). */
  iat: number;
}

function sign(payload: string, secret: string): string {
  return createHmac('sha256', secret).update(payload).digest('base64url');
}

/** `base64url(JSON).firma`. */
export function encodeSyncCursor(
  state: SyncCursorState,
  secret: string,
): string {
  const payload = Buffer.from(JSON.stringify(state)).toString('base64url');
  return `${payload}.${sign(payload, secret)}`;
}

function invalid(): AppException {
  return new AppException(
    422,
    ErrorCode.SYNC_CURSOR_INVALID,
    'El cursor de la descarga no es válido: haz la descarga inicial',
    [{ field: 'cursor', message: 'Cursor no válido' }],
  );
}

function isState(value: unknown): value is SyncCursorState {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Record<string, unknown>;
  const after = v.after as Record<string, unknown> | null;
  return (
    typeof v.v === 'number' &&
    typeof v.wineryId === 'string' &&
    typeof v.userId === 'string' &&
    typeof v.role === 'string' &&
    (v.since === null || typeof v.since === 'string') &&
    typeof v.mark === 'string' &&
    typeof v.phase === 'number' &&
    Number.isInteger(v.phase) &&
    v.phase >= 0 &&
    typeof v.iat === 'number' &&
    (after === null ||
      (typeof after === 'object' &&
        typeof after.updatedAt === 'string' &&
        typeof after.id === 'string'))
  );
}

/**
 * Comprueba un cursor, en este orden: firma → versión → bodega y persona →
 * rol → antigüedad. Fallo → 422 `SYNC_CURSOR_INVALID` o 410
 * `SYNC_CURSOR_EXPIRED`. Si cambió el rol, lo visible cambia: se rehace.
 */
export function decodeSyncCursor(
  raw: string,
  secret: string,
  expected: { wineryId: string; userId: string; role: string },
  now: number,
): SyncCursorState {
  const [payload, signature, extra] = raw.split('.');
  if (!payload || !signature || extra !== undefined) throw invalid();
  const good = Buffer.from(sign(payload, secret));
  const given = Buffer.from(signature);
  if (good.length !== given.length || !timingSafeEqual(good, given)) {
    throw invalid();
  }
  let state: unknown;
  try {
    state = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
  } catch {
    throw invalid();
  }
  if (!isState(state) || state.v !== SYNC_CURSOR_VERSION) throw invalid();
  if (
    state.wineryId !== expected.wineryId ||
    state.userId !== expected.userId ||
    state.role !== expected.role
  ) {
    throw invalid();
  }
  if (now - state.iat > SYNC_CURSOR_MAX_AGE_MS) {
    throw new AppException(
      410,
      ErrorCode.SYNC_CURSOR_EXPIRED,
      'El cursor de la descarga caducó (más de 30 días): haz la descarga inicial',
    );
  }
  return state;
}
