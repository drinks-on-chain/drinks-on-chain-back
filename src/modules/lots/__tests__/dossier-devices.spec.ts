import {
  blockingPendingDevices,
  dossierRequirements,
  PendingDeviceRow,
  staleDevices,
} from '../domain/dossier';

const NOW = new Date('2026-12-08T12:00:00Z');
const hoursAgo = (h: number) => new Date(NOW.getTime() - h * 3_600_000);

const row = (overrides: Partial<PendingDeviceRow> = {}): PendingDeviceRow => ({
  deviceId: 'd-1',
  deviceName: 'Teléfono báscula',
  userFullName: 'Ana',
  pendingCount: 5,
  oldestPendingAt: hoursAgo(5),
  reportedAt: hoursAgo(3),
  lastHeartbeatAt: hoursAgo(3),
  revoked: false,
  ...overrides,
});

const READY = {
  bottles: 100,
  labStatus: 'CONFORMING' as const,
  activeCodes: 100,
  serialsWithCode: 100,
  duplicatedActiveSerials: 0,
  openComplianceIssues: 0,
  openSources: 0,
};

describe('pendientes en los teléfonos y cierre del expediente (B-12)', () => {
  it('bloquea un teléfono con pendientes y latido reciente', () => {
    const blocking = blockingPendingDevices([row()], NOW, 7);
    expect(blocking).toEqual([
      {
        deviceId: 'd-1',
        deviceName: 'Teléfono báscula',
        userFullName: 'Ana',
        pendingCount: 5,
        oldestPendingAt: hoursAgo(5).toISOString(),
        lastHeartbeatAt: hoursAgo(3).toISOString(),
      },
    ]);
  });

  it('no bloquean: revocado, latido de hace más de 7 días ni 0 pendientes', () => {
    expect(
      blockingPendingDevices(
        [
          row({ revoked: true }),
          row({ deviceId: 'd-2', reportedAt: hoursAgo(24 * 10) }),
          row({ deviceId: 'd-3', pendingCount: 0 }),
        ],
        NOW,
        7,
      ),
    ).toEqual([]);
  });

  it('el requisito NO_PENDING_DEVICE_RECORDS va al final y lista los teléfonos', () => {
    const without = dossierRequirements(READY);
    expect(without.map((r) => r.key)).toEqual([
      'BOTTLED',
      'LAB_CONFORMING',
      'BOTTLE_CODES_READY',
      'NO_OPEN_COMPLIANCE_ISSUES',
      'NO_OPEN_SOURCES',
      'NO_PENDING_DEVICE_RECORDS',
    ]);
    expect(without.every((r) => r.met)).toBe(true);
    const withPending = dossierRequirements({
      ...READY,
      pendingDevices: blockingPendingDevices(
        [
          row(),
          row({ deviceId: 'd-2', userFullName: 'Luis', pendingCount: 2 }),
        ],
        NOW,
        7,
      ),
    });
    const pending = withPending.find(
      (r) => r.key === 'NO_PENDING_DEVICE_RECORDS',
    );
    expect(pending?.met).toBe(false);
    expect(pending?.message).toBe(
      '2 teléfonos tienen registros de este lote sin enviar: Teléfono báscula (Ana, 5), Teléfono báscula (Luis, 2)',
    );
  });

  it('aviso de teléfonos sin señales: latido viejo o ninguno, salvo revocados', () => {
    const base = {
      deviceName: 'Tablet',
      userFullName: 'Ana',
      lastHeartbeatAt: null,
    };
    expect(
      staleDevices(
        [
          { ...base, deviceId: 'viejo', lastHeartbeat: hoursAgo(24 * 10) },
          { ...base, deviceId: 'nunca', lastHeartbeat: null },
          { ...base, deviceId: 'reciente', lastHeartbeat: hoursAgo(2) },
          {
            ...base,
            deviceId: 'revocado',
            lastHeartbeat: null,
            revoked: true,
          },
        ].map((d) => ({ revoked: false, ...d })),
        NOW,
        7,
      ).map((d) => d.deviceId),
    ).toEqual(['viejo', 'nunca']);
  });
});
