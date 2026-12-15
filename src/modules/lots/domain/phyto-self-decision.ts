import { ErrorCode } from '@shared/exceptions/error-codes';
import type { ErrorDetail } from '@shared/interfaces/api-response.interface';
import { rolesFor } from '@shared/permissions/erp-permissions';
import { violation } from './trace-errors';

/**
 * Ajuste de separación de funciones (B-16): quien registró el pesaje no
 * puede dictaminarlo. Inmediato: no se congela en `Lot.rules`, porque el
 * pesaje puede no tener lote.
 */
export const PHYTO_SELF_DECISION_SETTING =
  'trazabilidad.fitosanitario.dictamenPorOtraPersona';

/** Roles que cuentan como inspectores de la bodega (los que dictaminan). */
export const PHYTO_INSPECTOR_ROLES = rolesFor('harvest.phyto');

/** Por qué se admitió un dictamen de quien pesó con el ajuste activo. */
export type SelfDecisionAllowance = 'SINGLE_INSPECTOR';

export interface PhytoSelfDecisionInput {
  /** Valor efectivo del ajuste para la bodega. */
  enabled: boolean;
  /** Quien registró el pesaje (`null` en pesajes antiguos o migrados). */
  createdByMembershipId: string | null;
  /** Quien dictamina (`null` si no tiene membresía en la bodega). */
  actorMembershipId: string | null;
  /** Membresías activas de la bodega con un rol que dictamina. */
  inspectorCount: number;
}

export interface PhytoSelfDecisionCheck {
  /** Violación `TRC_PHYTO_SELF_DECISION`, o `null` si se admite. */
  violation: ErrorDetail | null;
  /** Excepción aplicada (va a la bitácora), o `null` si no hizo falta. */
  allowed: SelfDecisionAllowance | null;
}

const ADMITTED: PhytoSelfDecisionCheck = { violation: null, allowed: null };

/**
 * Regla de B-16, pura (la misma que aplicarán el ERP y la app):
 * - ajuste desactivado → se admite;
 * - no se sabe quién pesó o quién dictamina → se admite;
 * - otra persona → se admite;
 * - la misma persona y un solo inspector en la bodega → se admite con la
 *   anotación `SINGLE_INSPECTOR` (si no, nadie podría dictaminar);
 * - la misma persona → violación.
 */
export function phytoSelfDecision(
  input: PhytoSelfDecisionInput,
): PhytoSelfDecisionCheck {
  const { enabled, createdByMembershipId, actorMembershipId } = input;
  if (!enabled || !createdByMembershipId || !actorMembershipId) {
    return ADMITTED;
  }
  if (createdByMembershipId !== actorMembershipId) return ADMITTED;
  if (input.inspectorCount <= 1) {
    return { violation: null, allowed: 'SINGLE_INSPECTOR' };
  }
  return {
    violation: violation(
      ErrorCode.TRC_PHYTO_SELF_DECISION,
      'Quien registró el pesaje no puede dictaminarlo',
      { field: null, meta: { createdByMembershipId } },
    ),
    allowed: null,
  };
}
