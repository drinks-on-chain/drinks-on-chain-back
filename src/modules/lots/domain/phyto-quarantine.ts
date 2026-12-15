import { ErrorCode } from '@shared/exceptions/error-codes';
import type { ErrorDetail } from '@shared/interfaces/api-response.interface';
import { violation } from './trace-errors';

/**
 * Cuarentena del dictamen fitosanitario: estado provisional (uva retenida a
 * la espera de otra inspección). Después admite `APPROVED`, `REJECTED` u otra
 * `QUARANTINE`, con dos límites (D-6, 14-12-2026):
 * - un tope de cuarentenas seguidas por pesaje (ajuste por bodega);
 * - levantarla con `APPROVED` exige motivo, como ponerla o rechazar.
 */
export const QUARANTINE_LIMIT_SETTING =
  'trazabilidad.fitosanitario.maxCuarentenasSeguidas';

/** Valor por defecto del tope (el del catálogo). */
export const DEFAULT_QUARANTINE_LIMIT = 5;

/** Ajuste: horas en cuarentena sin resolver antes de avisar. */
export const QUARANTINE_ALERT_SETTING =
  'trazabilidad.fitosanitario.horasAvisoCuarentena';

/** Valor por defecto del plazo de aviso (el del catálogo). */
export const DEFAULT_QUARANTINE_ALERT_HOURS = 24;

const HOUR_MS = 3_600_000;

export interface QuarantineAge {
  quarantinedSince: string | null;
  quarantineHours: number | null;
  quarantineOverdue: boolean;
}

/**
 * Tiempo en cuarentena desde `since` (la primera vigente: repetirla no
 * reinicia el plazo) y si ya alcanzó el de aviso. Solo informa.
 */
export function quarantineAge(
  since: Date | null,
  now: Date,
  alertHours: number,
): QuarantineAge {
  if (!since) {
    return {
      quarantinedSince: null,
      quarantineHours: null,
      quarantineOverdue: false,
    };
  }
  const elapsed = Math.max(0, now.getTime() - since.getTime());
  return {
    quarantinedSince: since.toISOString(),
    quarantineHours: Math.floor(elapsed / HOUR_MS),
    quarantineOverdue: elapsed >= alertHours * HOUR_MS,
  };
}

type Status = string;

/**
 * ¿El dictamen necesita motivo (`notes`)? Rechazo, cuarentena y aprobación
 * que levanta una cuarentena.
 */
export function phytoDecisionNeedsReason(
  current: Status,
  decision: Status,
): boolean {
  if (decision === 'REJECTED' || decision === 'QUARANTINE') return true;
  return decision === 'APPROVED' && current === 'QUARANTINE';
}

/**
 * Violación `TRC_PHYTO_QUARANTINE_LIMIT` si el dictamen es otra cuarentena y
 * el pesaje ya tiene `limit` cuarentenas vigentes (no anuladas); si no, `null`.
 */
export function quarantineLimitViolation(input: {
  decision: Status;
  quarantines: number;
  limit: number;
}): ErrorDetail | null {
  const { decision, quarantines, limit } = input;
  if (decision !== 'QUARANTINE' || quarantines < limit) return null;
  return violation(
    ErrorCode.TRC_PHYTO_QUARANTINE_LIMIT,
    'El pesaje llegó al máximo de cuarentenas seguidas',
    {
      field: 'decision',
      expected: limit,
      actual: quarantines + 1,
      meta: { limit },
    },
  );
}
