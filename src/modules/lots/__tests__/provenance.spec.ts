import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { runWithRequestContext } from '@shared/context/request-context';
import { isIanaTimeZone, ProvenanceDto } from '@shared/dto/provenance.dto';
import { ValidationException } from '@shared/exceptions/validation.exception';
import {
  harvestOccurredAt,
  isClockSkewSuspect,
  occurredAtOf,
  provenanceIssues,
} from '../domain/provenance';
import { captureProvenance, provenanceView } from '../provenance';

const NOW = new Date('2026-11-28T14:00:00.000Z');
const MIN = 60 * 1000;

describe('Procedencia de la captura (B-14)', () => {
  describe('provenanceIssues', () => {
    const at = (ms: number) => new Date(NOW.getTime() + ms).toISOString();

    it('acepta una captura posterior al hecho y no futura', () => {
      expect(
        provenanceIssues(
          { capturedAt: at(-10 * MIN) },
          new Date(NOW.getTime() - 60 * MIN),
          NOW,
        ),
      ).toEqual([]);
    });

    it('tolera 5 min en el futuro y 5 min antes del hecho', () => {
      const fact = new Date(NOW.getTime() - 60 * MIN);
      expect(provenanceIssues({ capturedAt: at(5 * MIN) }, null, NOW)).toEqual(
        [],
      );
      expect(
        provenanceIssues(
          { capturedAt: new Date(fact.getTime() - 5 * MIN).toISOString() },
          fact,
          NOW,
        ),
      ).toEqual([]);
    });

    it('rechaza una captura futura (más de 5 min)', () => {
      expect(
        provenanceIssues({ capturedAt: at(5 * MIN + 1000) }, null, NOW),
      ).toEqual([
        {
          field: 'provenance.capturedAt',
          message: 'capturedAt no puede ser futura',
        },
      ]);
    });

    it('rechaza una captura anterior al hecho en más de 5 min', () => {
      const fact = new Date(NOW.getTime() - 60 * MIN);
      const issues = provenanceIssues(
        { capturedAt: new Date(fact.getTime() - 6 * MIN).toISOString() },
        fact,
        NOW,
      );
      expect(issues).toHaveLength(1);
      expect(issues[0].field).toBe('provenance.capturedAt');
    });

    it('sin fecha del hecho (parcela, adjunto, corrección) solo mira el futuro', () => {
      expect(
        provenanceIssues(
          { capturedAt: '2020-01-01T00:00:00-04:00' },
          null,
          NOW,
        ),
      ).toEqual([]);
    });
  });

  it('desfase sospechoso solo por encima de 5 min, en los dos sentidos', () => {
    expect(isClockSkewSuspect(undefined)).toBe(false);
    expect(isClockSkewSuspect(null)).toBe(false);
    expect(isClockSkewSuspect(5 * MIN)).toBe(false);
    expect(isClockSkewSuspect(-5 * MIN)).toBe(false);
    expect(isClockSkewSuspect(10 * MIN)).toBe(true);
    expect(isClockSkewSuspect(-10 * MIN)).toBe(true);
  });

  it('el hecho de un pesaje: su hora o el comienzo del día en La Paz', () => {
    expect(harvestOccurredAt('2026-11-28T09:42:00-04:00', null)).toEqual(
      new Date('2026-11-28T13:42:00.000Z'),
    );
    expect(harvestOccurredAt(null, '2026-11-28')).toEqual(
      new Date('2026-11-28T04:00:00.000Z'),
    );
    expect(harvestOccurredAt(null, null)).toBeNull();
    expect(occurredAtOf(undefined)).toBeNull();
    expect(occurredAtOf('no-es-fecha')).toBeNull();
  });

  describe('ProvenanceDto', () => {
    const errorsOf = (body: Record<string, unknown>) =>
      validateSync(plainToInstance(ProvenanceDto, body)).map((e) => e.property);
    const valid = {
      capturedAt: '2026-11-28T10:03:11-04:00',
      capturedOffline: true,
      clockOffsetMs: -42000,
      occurredTz: 'America/La_Paz',
    };

    it('acepta el ejemplo del contrato y sin desfase', () => {
      expect(errorsOf(valid)).toEqual([]);
      const { clockOffsetMs: _omit, ...withoutOffset } = valid;
      expect(errorsOf(withoutOffset)).toEqual([]);
    });

    it('exige la zona en capturedAt', () => {
      expect(errorsOf({ ...valid, capturedAt: '2026-11-28T10:03:11' })).toEqual(
        ['capturedAt'],
      );
    });

    it('desfase de más de ± 7 días o no entero → error', () => {
      expect(errorsOf({ ...valid, clockOffsetMs: 604_800_001 })).toEqual([
        'clockOffsetMs',
      ]);
      expect(errorsOf({ ...valid, clockOffsetMs: -604_800_001 })).toEqual([
        'clockOffsetMs',
      ]);
      expect(errorsOf({ ...valid, clockOffsetMs: 1.5 })).toEqual([
        'clockOffsetMs',
      ]);
    });

    it('zona IANA válida; desplazamientos y nombres inventados no', () => {
      expect(isIanaTimeZone('America/La_Paz')).toBe(true);
      expect(isIanaTimeZone('UTC')).toBe(true);
      expect(isIanaTimeZone('-04:00')).toBe(false);
      expect(isIanaTimeZone('Marte/Olympus')).toBe(false);
      expect(isIanaTimeZone('x'.repeat(41))).toBe(false);
      expect(errorsOf({ ...valid, occurredTz: 'Marte/Olympus' })).toEqual([
        'occurredTz',
      ]);
    });
  });

  describe('captureProvenance', () => {
    const input = {
      capturedAt: '2026-11-28T09:50:00-04:00',
      capturedOffline: true,
      clockOffsetMs: -42000,
      occurredTz: 'America/La_Paz',
    } as ProvenanceDto;

    it('el dispositivo sale del contexto de la petición', () => {
      const captured = runWithRequestContext({ deviceId: 'dev-1' }, () =>
        captureProvenance(input, null, NOW),
      );
      expect(captured.columns).toEqual({
        capturedAt: new Date('2026-11-28T13:50:00.000Z'),
        capturedOffline: true,
        deviceId: 'dev-1',
        clockOffsetMs: -42000,
        occurredTz: 'America/La_Paz',
      });
      expect(captured.audit).toEqual({
        provenance: {
          capturedAt: '2026-11-28T13:50:00.000Z',
          capturedOffline: true,
          deviceId: 'dev-1',
          clockOffsetMs: -42000,
          occurredTz: 'America/La_Paz',
        },
      });
    });

    it('desfase de 10 min: se acepta y la bitácora lleva clockSkewSuspect', () => {
      const captured = captureProvenance(
        { ...input, clockOffsetMs: 10 * MIN },
        null,
        NOW,
      );
      expect(captured.audit.clockSkewSuspect).toBe(true);
    });

    it('sin procedencia: solo el dispositivo (o nada en la web)', () => {
      const mobile = runWithRequestContext({ deviceId: 'dev-1' }, () =>
        captureProvenance(undefined, null, NOW),
      );
      expect(provenanceView(mobile.columns)).toEqual({
        capturedAt: null,
        capturedOffline: null,
        deviceId: 'dev-1',
        clockOffsetMs: null,
        occurredTz: null,
      });
      expect(mobile.audit).toEqual({});
      const web = captureProvenance(undefined, null, NOW);
      expect(provenanceView(web.columns)).toBeNull();
    });

    it('captura anterior al hecho → 422 en provenance.capturedAt', () => {
      expect(() =>
        captureProvenance(input, new Date('2026-11-28T14:00:00.000Z'), NOW),
      ).toThrow(ValidationException);
    });
  });
});
