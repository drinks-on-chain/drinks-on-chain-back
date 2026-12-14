/**
 * Procedencia de la captura (B-14): reglas puras, sin base ni reloj propio.
 *
 * - `capturedAt` no puede ser futura (5 min de tolerancia, como el resto de
 *   instantes) ni anterior en más de 5 min a la fecha del hecho: no se
 *   captura algo antes de que ocurra.
 * - Un desfase del reloj de más de 5 min no rechaza nada: se marca en la
 *   bitácora (`clockSkewSuspect`) para la auditoría.
 */

/** Tolerancia de la captura respecto al servidor y al hecho. */
export const CAPTURE_TOLERANCE_MS = 5 * 60 * 1000;

/** Desfase a partir del cual el registro se marca como sospechoso. */
export const CLOCK_SKEW_SUSPECT_MS = 5 * 60 * 1000;

export interface CaptureInput {
  capturedAt: string;
  clockOffsetMs?: number | null;
}

export interface ProvenanceIssue {
  field: string;
  message: string;
}

/**
 * Problemas de la procedencia. `occurredAt` es el instante del hecho del
 * tipo de registro, o `null` si no tiene (parcela, adjunto, corrección) o si
 * el servidor lo pondrá al guardar (p. ej. dictamen sin `decidedAt`).
 */
export function provenanceIssues(
  input: CaptureInput,
  occurredAt: Date | null,
  now: Date,
): ProvenanceIssue[] {
  const captured = Date.parse(input.capturedAt);
  if (Number.isNaN(captured)) {
    return [
      { field: 'provenance.capturedAt', message: 'capturedAt no es válida' },
    ];
  }
  if (captured > now.getTime() + CAPTURE_TOLERANCE_MS) {
    return [
      {
        field: 'provenance.capturedAt',
        message: 'capturedAt no puede ser futura',
      },
    ];
  }
  if (
    occurredAt !== null &&
    captured < occurredAt.getTime() - CAPTURE_TOLERANCE_MS
  ) {
    return [
      {
        field: 'provenance.capturedAt',
        message:
          'capturedAt no puede ser anterior a la fecha del hecho (no se captura antes de que ocurra)',
      },
    ];
  }
  return [];
}

/** El reloj del teléfono iba desfasado más de 5 min: aviso, no rechazo. */
export function isClockSkewSuspect(
  clockOffsetMs: number | null | undefined,
): boolean {
  return (
    typeof clockOffsetMs === 'number' &&
    Math.abs(clockOffsetMs) > CLOCK_SKEW_SUSPECT_MS
  );
}

/**
 * Instante del hecho de un pesaje: `intakeAt` (B-06) o, con solo el día, el
 * comienzo de ese día en La Paz (UTC−4, sin horario de verano).
 */
export function harvestOccurredAt(
  intakeAt: string | null | undefined,
  intakeDate: string | null | undefined,
): Date | null {
  if (intakeAt) return new Date(intakeAt);
  if (intakeDate) return new Date(`${intakeDate.slice(0, 10)}T04:00:00.000Z`);
  return null;
}

/** Instante opcional del cuerpo (`decidedAt`, `measuredAt`…) o `null`. */
export function occurredAtOf(value: string | null | undefined): Date | null {
  if (!value) return null;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}
