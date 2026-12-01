import {
  ACTIVE_TANK_STATUSES,
  tankClosedAt,
  tankRecordAdmissionViolation,
} from '../domain/tank-transitions';

const T = '2026-11-12T14:20:00.000Z';
const at = (iso: string) => new Date(iso);
const minus = (ms: number) => new Date(at(T).getTime() - ms);
const plus = (ms: number) => new Date(at(T).getTime() + ms);
const HOUR = 3_600_000;

const tank = (overrides: {
  status: string;
  endDate?: Date | null;
  transitionLog?: unknown;
}) => ({
  tankCode: 'TK-04',
  endDate: null,
  transitionLog: [],
  ...overrides,
});

describe('admisión de registros por la fecha del hecho (B-03)', () => {
  describe('tankClosedAt', () => {
    it('activo → null', () => {
      for (const status of ['FILLING', 'FERMENTING', 'COMPLETED']) {
        expect(tankClosedAt(tank({ status, endDate: at(T) }))).toBeNull();
      }
    });

    it('cerrado con historial → la primera transición a TRANSFERRED o CLEANED', () => {
      expect(
        tankClosedAt(
          tank({
            status: 'CLEANED',
            endDate: at('2026-11-01T00:00:00Z'),
            transitionLog: [
              { status: 'COMPLETED', at: '2026-11-10T08:00:00.000Z' },
              { status: 'TRANSFERRED', at: T, byMembershipId: null },
              { status: 'CLEANED', at: '2026-11-13T09:00:00.000Z' },
            ],
          }),
        ),
      ).toEqual(at(T));
    });

    it('cerrado sin historial → endDate; sin nada → null', () => {
      expect(
        tankClosedAt(tank({ status: 'TRANSFERRED', endDate: at(T) })),
      ).toEqual(at(T));
      expect(tankClosedAt(tank({ status: 'TRANSFERRED' }))).toBeNull();
    });
  });

  describe('tankRecordAdmissionViolation', () => {
    const closed = tank({
      status: 'CLEANED',
      transitionLog: [{ status: 'TRANSFERRED', at: T }],
    });

    it.each(['FILLING', 'FERMENTING', 'COMPLETED'])(
      'tanque %s: se admite cualquier fecha (como hasta ahora)',
      (status) => {
        expect(
          tankRecordAdmissionViolation(tank({ status }), plus(48 * HOUR)),
        ).toBeNull();
      },
    );

    it('cerrado: antes de la salida o en el mismo instante → se admite', () => {
      expect(tankRecordAdmissionViolation(closed, minus(HOUR))).toBeNull();
      expect(tankRecordAdmissionViolation(closed, at(T))).toBeNull();
    });

    it('cerrado: después de la salida → TRC_TANK_NOT_ACTIVE con el meta de siempre más closedAt', () => {
      expect(tankRecordAdmissionViolation(closed, plus(60_000))).toEqual({
        field: null,
        message: 'Tanque cerrado',
        code: 'TRC_TANK_NOT_ACTIVE',
        meta: {
          status: 'CLEANED',
          allowed: ACTIVE_TANK_STATUSES,
          closedAt: T,
        },
      });
    });

    it('cerrado sin fecha de salida conocida → se rechaza como hasta ahora', () => {
      expect(
        tankRecordAdmissionViolation(
          tank({ status: 'TRANSFERRED' }),
          minus(HOUR),
        )?.meta,
      ).toEqual({
        status: 'TRANSFERRED',
        allowed: ['FILLING', 'FERMENTING', 'COMPLETED'],
        closedAt: null,
      });
    });
  });
});
