import { AppException } from '@shared/exceptions/app.exception';
import {
  decodeSyncCursor,
  encodeSyncCursor,
  SYNC_CURSOR_MAX_AGE_MS,
  SyncCursorState,
} from '../sync-cursor';

const SECRET = 'secreto-de-pruebas-de-al-menos-32-caracteres';
const NOW = Date.parse('2026-11-30T12:00:00Z');
const WHO = {
  wineryId: '0193a0c0-0000-7000-8000-000000000001',
  userId: '0193a0c0-0000-7000-8000-000000000002',
  role: 'OPERATOR',
};
const STATE: SyncCursorState = {
  v: 1,
  ...WHO,
  since: '2026-11-29T12:00:00.000Z',
  mark: '2026-11-30T11:58:00.000Z',
  phase: 3,
  after: { updatedAt: '2026-11-30T11:00:00.123Z', id: 'abc' },
  iat: NOW,
};

function code(fn: () => unknown): [number, string] | null {
  try {
    fn();
    return null;
  } catch (error) {
    const e = error as AppException;
    return [e.statusCode, e.errorCode];
  }
}

describe('cursor de la descarga (B-02)', () => {
  it('ida y vuelta', () => {
    const raw = encodeSyncCursor(STATE, SECRET);
    expect(decodeSyncCursor(raw, SECRET, WHO, NOW)).toEqual(STATE);
  });

  it('un byte cambiado, otra clave o basura → 422 SYNC_CURSOR_INVALID', () => {
    const raw = encodeSyncCursor(STATE, SECRET);
    const tampered = `${raw.slice(0, 5)}${raw[5] === 'A' ? 'B' : 'A'}${raw.slice(6)}`;
    for (const bad of [tampered, 'nada', 'a.b.c', `${raw}x`]) {
      expect(code(() => decodeSyncCursor(bad, SECRET, WHO, NOW))).toEqual([
        422,
        'SYNC_CURSOR_INVALID',
      ]);
    }
    expect(
      code(() => decodeSyncCursor(raw, `${SECRET}-otra`, WHO, NOW)),
    ).toEqual([422, 'SYNC_CURSOR_INVALID']);
  });

  it('otra bodega, otra persona u otro rol → 422', () => {
    const raw = encodeSyncCursor(STATE, SECRET);
    for (const other of [
      { ...WHO, wineryId: 'otra' },
      { ...WHO, userId: 'otra' },
      { ...WHO, role: 'OWNER' },
    ]) {
      expect(code(() => decodeSyncCursor(raw, SECRET, other, NOW))).toEqual([
        422,
        'SYNC_CURSOR_INVALID',
      ]);
    }
  });

  it('otra versión → 422; más de 30 días → 410 SYNC_CURSOR_EXPIRED', () => {
    expect(
      code(() =>
        decodeSyncCursor(
          encodeSyncCursor({ ...STATE, v: 2 }, SECRET),
          SECRET,
          WHO,
          NOW,
        ),
      ),
    ).toEqual([422, 'SYNC_CURSOR_INVALID']);
    const raw = encodeSyncCursor(STATE, SECRET);
    expect(
      code(() =>
        decodeSyncCursor(raw, SECRET, WHO, NOW + SYNC_CURSOR_MAX_AGE_MS + 1),
      ),
    ).toEqual([410, 'SYNC_CURSOR_EXPIRED']);
  });
});
