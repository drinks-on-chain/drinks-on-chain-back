import { daysBetween, laPazDate } from './dates';

/** Un registro cuenta como tardío si se anotó más de 7 días después del hecho (S-9). */
export const LATE_ENTRY_DAYS = 7;

export function isLateEntry(occurredAt: Date, recordedAt: Date): boolean {
  return (
    recordedAt.getTime() - occurredAt.getTime() > LATE_ENTRY_DAYS * 86_400_000
  );
}

/**
 * Pesaje tardío: solo se conoce el día de ingreso, así que se cuentan días de
 * calendario en La Paz (el resto de hechos, `isLateEntry`, por instante).
 */
export function isLateHarvestEntry(
  intakeDay: string,
  recordedAt: Date,
): boolean {
  return daysBetween(intakeDay, laPazDate(recordedAt)) > LATE_ENTRY_DAYS;
}
