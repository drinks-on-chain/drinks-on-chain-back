import { summarizePending } from '../domain/pending-summary';

const LOT_A = '0193a0c0-0000-7000-8000-00000000000a';
const LOT_B = '0193a0c0-0000-7000-8000-00000000000b';
const FOREIGN = '0193a0c0-0000-7000-8000-0000000000ff';
const at = (iso: string) => new Date(iso);

describe('summarizePending (latido, B-05)', () => {
  const mine = new Set([LOT_A, LOT_B]);

  it('descarta lotes de otra bodega y elementos vacíos', () => {
    expect(
      summarizePending(
        [
          { lotId: FOREIGN, count: 4, oldestPendingAt: at('2026-11-01') },
          { lotId: LOT_A, count: 0, oldestPendingAt: at('2026-11-01') },
          { lotId: LOT_B, count: 2, oldestPendingAt: at('2026-11-02') },
        ],
        mine,
      ),
    ).toEqual([{ lotId: LOT_B, count: 2, oldestPendingAt: at('2026-11-02') }]);
  });

  it('junta los repetidos (también «sin lote») con la suma y el más antiguo', () => {
    expect(
      summarizePending(
        [
          { lotId: null, count: 1, oldestPendingAt: at('2026-11-05') },
          { lotId: LOT_A, count: 2, oldestPendingAt: at('2026-11-04') },
          { lotId: null, count: 3, oldestPendingAt: at('2026-11-03') },
          { lotId: LOT_A, count: 1, oldestPendingAt: at('2026-11-06') },
        ],
        mine,
      ),
    ).toEqual([
      { lotId: null, count: 4, oldestPendingAt: at('2026-11-03') },
      { lotId: LOT_A, count: 3, oldestPendingAt: at('2026-11-04') },
    ]);
  });

  it('lista vacía → resumen vacío', () => {
    expect(summarizePending([], mine)).toEqual([]);
  });
});
