import { laPazDate } from './dates';

/**
 * Madurez de la uva: rangos únicos para el análisis de un pesaje (§3.3), su
 * corrección y el muestreo por parcela (B-15). Antes estaban copiados en los
 * DTO y en `CORRECTABLE_FIELDS`; ahora todos leen de aquí.
 */
export const MATURITY_RANGES = {
  /** °Bx */
  brixDegrees: { min: 0, max: 40 },
  ph: { min: 2, max: 5 },
  /** Acidez total en g/L de ácido tartárico. */
  acidityGl: { min: 0, max: 30 },
  /** Peso de 100 bayas en gramos (solo el muestreo, B-15). Mayor que 0. */
  berryWeightG: { min: 0, max: 1000 },
} as const;

export interface MaturitySampleIssue {
  field: string;
  message: string;
}

/**
 * Muestreo por parcela (B-15): la campaña (`harvestYear`) es el año del día
 * de la medición en La Paz. Un muestreo de fin de año medido en UTC del año
 * siguiente sigue siendo de la campaña local.
 */
export function maturitySampleIssues(input: {
  harvestYear: number;
  measuredAt: Date;
}): MaturitySampleIssue[] {
  const year = Number(laPazDate(input.measuredAt).slice(0, 4));
  if (input.harvestYear !== year) {
    return [
      {
        field: 'harvestYear',
        message: `harvestYear debe ser el año de la medición en America/La_Paz (${year})`,
      },
    ];
  }
  return [];
}
