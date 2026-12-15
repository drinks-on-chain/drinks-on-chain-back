import { ErrorCode } from '@shared/exceptions/error-codes';
import { settingEntry } from '@modules/settings/settings.catalog';
import {
  DEFAULT_QUARANTINE_ALERT_HOURS,
  DEFAULT_QUARANTINE_LIMIT,
  phytoDecisionNeedsReason,
  QUARANTINE_ALERT_SETTING,
  QUARANTINE_LIMIT_SETTING,
  quarantineAge,
  quarantineLimitViolation,
} from '../domain/phyto-quarantine';

describe('cuarentena del dictamen (D-6)', () => {
  describe('motivo obligatorio', () => {
    it.each([
      ['PENDING_INSPECTION', 'APPROVED', false],
      ['PENDING_INSPECTION', 'REJECTED', true],
      ['PENDING_INSPECTION', 'QUARANTINE', true],
      ['QUARANTINE', 'APPROVED', true],
      ['QUARANTINE', 'REJECTED', true],
      ['QUARANTINE', 'QUARANTINE', true],
    ])('%s → %s: %s', (current, decision, expected) => {
      expect(phytoDecisionNeedsReason(current, decision)).toBe(expected);
    });
  });

  describe('aviso de cuarentena sin resolver', () => {
    const since = new Date('2026-12-14T10:00:00Z');
    const after = (ms: number) => new Date(since.getTime() + ms);
    const HOUR = 3_600_000;

    it('sin cuarentena → sin datos ni aviso', () => {
      expect(quarantineAge(null, since, 24)).toEqual({
        quarantinedSince: null,
        quarantineHours: null,
        quarantineOverdue: false,
      });
    });

    it('avisa justo al cumplirse el plazo, no antes', () => {
      expect(quarantineAge(since, after(24 * HOUR - 1), 24)).toEqual({
        quarantinedSince: since.toISOString(),
        quarantineHours: 23,
        quarantineOverdue: false,
      });
      expect(quarantineAge(since, after(24 * HOUR), 24)).toMatchObject({
        quarantineHours: 24,
        quarantineOverdue: true,
      });
      expect(quarantineAge(since, after(24 * HOUR), 48).quarantineOverdue).toBe(
        false,
      );
    });

    it('reloj algo adelantado → 0 horas, nunca negativas', () => {
      expect(quarantineAge(since, after(-60_000), 24).quarantineHours).toBe(0);
    });

    it('el valor por defecto es el del catálogo', () => {
      expect(settingEntry(QUARANTINE_ALERT_SETTING)?.default).toBe(
        DEFAULT_QUARANTINE_ALERT_HOURS,
      );
    });
  });

  describe('tope de cuarentenas seguidas', () => {
    it('por debajo del tope → se admite', () => {
      expect(
        quarantineLimitViolation({
          decision: 'QUARANTINE',
          quarantines: 4,
          limit: 5,
        }),
      ).toBeNull();
    });

    it('aprobar o rechazar nunca chocan con el tope', () => {
      for (const decision of ['APPROVED', 'REJECTED']) {
        expect(
          quarantineLimitViolation({ decision, quarantines: 9, limit: 5 }),
        ).toBeNull();
      }
    });

    it('en el tope → TRC_PHYTO_QUARANTINE_LIMIT', () => {
      expect(
        quarantineLimitViolation({
          decision: 'QUARANTINE',
          quarantines: 5,
          limit: 5,
        }),
      ).toEqual({
        field: 'decision',
        code: ErrorCode.TRC_PHYTO_QUARANTINE_LIMIT,
        message: 'El pesaje llegó al máximo de cuarentenas seguidas',
        expected: 5,
        actual: 6,
        meta: { limit: 5 },
      });
    });

    it('el valor por defecto es el del catálogo', () => {
      expect(settingEntry(QUARANTINE_LIMIT_SETTING)?.default).toBe(
        DEFAULT_QUARANTINE_LIMIT,
      );
    });
  });
});
