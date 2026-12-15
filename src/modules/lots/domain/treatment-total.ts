/**
 * Total aplicado (g) que guarda el servidor: el que envía el cliente, o
 * `null`. El servidor **no** lo calcula con la dosis y el volumen; el ERP
 * propone `dosis (g/hL) × volumen (L) / 100` en su formulario y lo envía.
 */
export function recordedTreatmentTotalG(sent: number | undefined) {
  return sent ?? null;
}
