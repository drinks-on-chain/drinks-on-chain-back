/** Pendientes de un lote según el teléfono (`lotId` nulo = registros sin lote). */
export interface ReportedPending {
  lotId: string | null;
  count: number;
  oldestPendingAt: Date;
}

/**
 * Resumen que se guarda de un latido (B-05):
 * - descarta los lotes que no son de la bodega activa (sin error: no se
 *   revela si existen) y los elementos con `count` 0;
 * - junta los repetidos del mismo lote (suma y el más antiguo), porque el
 *   índice único `(device_id, winery_id, lot_id)` no admite dos filas.
 */
export function summarizePending(
  reported: readonly ReportedPending[],
  wineryLotIds: ReadonlySet<string>,
): ReportedPending[] {
  const byLot = new Map<string, ReportedPending>();
  for (const item of reported) {
    if (item.count <= 0) continue;
    if (item.lotId !== null && !wineryLotIds.has(item.lotId)) continue;
    const key = item.lotId ?? '';
    const previous = byLot.get(key);
    byLot.set(
      key,
      previous
        ? {
            lotId: item.lotId,
            count: previous.count + item.count,
            oldestPendingAt:
              item.oldestPendingAt < previous.oldestPendingAt
                ? item.oldestPendingAt
                : previous.oldestPendingAt,
          }
        : { ...item },
    );
  }
  return [...byLot.values()];
}
