/**
 * Neto de un pesaje en kg (bruto − tara), o `null` si el bruto no es
 * estrictamente mayor que la tara (422 en `grossWeightKg`). Se guarda con
 * tres decimales.
 */
export function harvestNetKg(
  grossWeightKg: number,
  tareWeightKg: number,
): number | null {
  if (grossWeightKg <= tareWeightKg) return null;
  return grossWeightKg - tareWeightKg;
}
