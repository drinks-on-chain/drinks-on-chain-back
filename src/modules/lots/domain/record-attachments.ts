/**
 * Adjuntos de registros (B-07): la foto del ticket de báscula, de la uva, de
 * la etiqueta del aditivo… ligada a su registro y no al lote. No entran en el
 * listado del lote, en el pasaporte ni en el expediente (decisión D-4).
 */

/** Registros que admiten adjuntos (mismos nombres que las correcciones). */
export const RECORD_ATTACHMENT_TARGETS = [
  'HARVEST_BATCH',
  'MATURITY_ANALYSIS',
  'PHYTO_DECISION',
  'FERMENTATION_LOG',
  'TREATMENT',
  'TERROIR',
] as const;
export type RecordAttachmentTarget = (typeof RECORD_ATTACHMENT_TARGETS)[number];

/**
 * Tipos de adjunto de un registro. Los tres primeros son nuevos y **solo**
 * valen aquí: `POST /v1/lots/{id}/attachments` sigue con sus seis tipos, que
 * el ERP conoce (R4).
 */
export const RECORD_ATTACHMENT_KINDS = [
  'SCALE_TICKET',
  'GRAPE_PHOTO',
  'ADDITIVE_LABEL',
  'PHOTO',
  'LAB_REPORT',
  'PHYTO_REPORT',
  'DO_CERTIFICATE',
  'OTHER',
] as const;
export type RecordAttachmentKind = (typeof RECORD_ATTACHMENT_KINDS)[number];

/** Tipos permitidos por destino. */
export const RECORD_ATTACHMENT_KINDS_BY_TARGET: Record<
  RecordAttachmentTarget,
  readonly RecordAttachmentKind[]
> = {
  HARVEST_BATCH: ['SCALE_TICKET', 'GRAPE_PHOTO', 'PHOTO', 'OTHER'],
  MATURITY_ANALYSIS: ['PHOTO', 'LAB_REPORT', 'OTHER'],
  PHYTO_DECISION: ['PHYTO_REPORT', 'GRAPE_PHOTO', 'PHOTO', 'OTHER'],
  FERMENTATION_LOG: ['PHOTO', 'OTHER'],
  TREATMENT: ['ADDITIVE_LABEL', 'PHOTO', 'OTHER'],
  TERROIR: ['PHOTO', 'DO_CERTIFICATE', 'OTHER'],
};

/** El tipo de adjunto vale para ese destino. */
export function isKindAllowedForTarget(
  target: RecordAttachmentTarget,
  kind: string,
): boolean {
  return (
    RECORD_ATTACHMENT_KINDS_BY_TARGET[target] as readonly string[]
  ).includes(kind);
}
