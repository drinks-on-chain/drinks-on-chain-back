import type { MembershipRole } from '@modules/organizations/organization.constants';

/**
 * Roles que pueden hacer cada alta de captura (los `@Roles` de su endpoint).
 * Una sola lista para el controlador individual y para el envío en lote de
 * la app móvil (`POST /v1/sync/push`, B-11): nunca se copian a mano.
 */
export const CAPTURE_ROLES = {
  terroirCreate: ['OWNER', 'AGRONOMIST'],
  harvestBatchCreate: ['OWNER', 'AGRONOMIST', 'ENOLOGIST', 'OPERATOR'],
  maturityAnalysisCreate: ['OWNER', 'ENOLOGIST', 'AGRONOMIST'],
  phytoDecisionCreate: ['OWNER', 'AGRONOMIST', 'ENOLOGIST'],
  fermentationLogCreate: ['OWNER', 'ENOLOGIST', 'AGRONOMIST', 'OPERATOR'],
  enologicalTreatmentCreate: ['OWNER', 'ENOLOGIST'],
  lotCorrectionCreate: ['OWNER', 'ENOLOGIST', 'AGRONOMIST', 'OPERATOR'],
  terroirCorrectionCreate: ['OWNER', 'AGRONOMIST'],
  recordAttachmentCreate: ['OWNER', 'ENOLOGIST', 'AGRONOMIST', 'OPERATOR'],
  /** Muestreo de madurez por parcela (B-15): los de `harvest.maturity`. */
  maturitySampleCreate: ['OWNER', 'ENOLOGIST', 'AGRONOMIST'],
} as const satisfies Record<string, readonly MembershipRole[]>;

export type CaptureAction = keyof typeof CAPTURE_ROLES;
