import { ErrorCode } from '@shared/exceptions/error-codes';
import type { ErrorDetail } from '@shared/interfaces/api-response.interface';
import { violation } from './trace-errors';

/**
 * Violación `TRC_PHYTO_DECISION_FINAL` (409) si el pesaje ya no admite otro
 * dictamen: `APPROVED` y `REJECTED` son finales, y nada cambia una vez que la
 * uva entró a un tanque (EA-04). `null` si lo admite.
 */
export function phytoDecisionFinalViolation(input: {
  current: string;
  inTank: boolean;
}): ErrorDetail | null {
  const { current, inTank } = input;
  if (current !== 'APPROVED' && current !== 'REJECTED' && !inTank) return null;
  return violation(ErrorCode.TRC_PHYTO_DECISION_FINAL, 'Dictamen final', {
    field: 'decision',
    meta: { status: current, inTank },
  });
}
