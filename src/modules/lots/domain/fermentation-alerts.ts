/** Umbrales de las alertas de fermentación (S-18). */
export const FERMENTATION_MAX_TEMPERATURE_C = 32;
export const FERMENTATION_READING_GAP_HOURS = 48;

export type FermentationAlertKind = 'HIGH_TEMPERATURE' | 'NO_READING';

/**
 * Alertas de un tanque en fermentación: última lectura vigente por encima de
 * 32 °C, y más de 48 h sin lectura (desde la última o, si no hay ninguna,
 * desde el llenado). En el umbral exacto no hay alerta.
 */
export function fermentationAlertKinds(input: {
  startDate: Date;
  lastReading: { temperatureCelsius: number; recordedAt: Date } | null;
  now: Date;
}): FermentationAlertKind[] {
  const { startDate, lastReading, now } = input;
  const kinds: FermentationAlertKind[] = [];
  if (
    lastReading &&
    lastReading.temperatureCelsius > FERMENTATION_MAX_TEMPERATURE_C
  ) {
    kinds.push('HIGH_TEMPERATURE');
  }
  const since = lastReading?.recordedAt ?? startDate;
  if (
    now.getTime() - since.getTime() >
    FERMENTATION_READING_GAP_HOURS * 3_600_000
  ) {
    kinds.push('NO_READING');
  }
  return kinds;
}
