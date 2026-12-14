import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { CreateMaturitySampleDto } from '@modules/maturity-samples/dto/maturity-sample.dto';
import {
  CORRECTABLE_FIELDS,
  CORRECTION_ROLES,
  isVoidable,
  parseCorrectionChanges,
  VOIDABLE_TARGETS,
} from '../domain/corrections';
import { MATURITY_RANGES, maturitySampleIssues } from '../domain/maturity';

describe('Muestreo de madurez por parcela (B-15)', () => {
  describe('maturitySampleIssues', () => {
    it('acepta el año de la medición en La Paz', () => {
      expect(
        maturitySampleIssues({
          harvestYear: 2027,
          measuredAt: new Date('2027-02-10T13:30:00Z'),
        }),
      ).toEqual([]);
    });

    it('usa el día de La Paz, no el UTC (31-12 a las 22:00 en La Paz)', () => {
      // 2028-01-01T02:00Z es todavía 31-12-2027 en La Paz (UTC−4)
      const measuredAt = new Date('2028-01-01T02:00:00Z');
      expect(maturitySampleIssues({ harvestYear: 2027, measuredAt })).toEqual(
        [],
      );
      expect(maturitySampleIssues({ harvestYear: 2028, measuredAt })).toEqual([
        expect.objectContaining({ field: 'harvestYear' }),
      ]);
    });

    it('rechaza otro año con el campo harvestYear', () => {
      expect(
        maturitySampleIssues({
          harvestYear: 2026,
          measuredAt: new Date('2027-02-10T13:30:00Z'),
        }),
      ).toEqual([
        {
          field: 'harvestYear',
          message: expect.stringContaining('2027') as string,
        },
      ]);
    });
  });

  describe('rangos compartidos con el análisis del pesaje', () => {
    it('el análisis del pesaje y el muestreo corrigen con los mismos rangos', () => {
      const analysis = CORRECTABLE_FIELDS.MATURITY_ANALYSIS;
      const sample = CORRECTABLE_FIELDS.MATURITY_SAMPLE;
      for (const field of ['brixDegrees', 'ph', 'acidityGl'] as const) {
        expect(analysis[field]).toMatchObject(MATURITY_RANGES[field]);
        expect(sample[field]).toMatchObject(MATURITY_RANGES[field]);
      }
    });

    it('pH y acidez admiten null en el muestreo, no en el análisis', () => {
      expect(
        parseCorrectionChanges('MATURITY_SAMPLE', { ph: null, acidityGl: null })
          .values,
      ).toEqual({ ph: null, acidityGl: null });
      expect(
        parseCorrectionChanges('MATURITY_ANALYSIS', { ph: null }).invalid,
      ).toHaveLength(1);
    });

    it('fuera de rango o campo no corregible', () => {
      const parsed = parseCorrectionChanges('MATURITY_SAMPLE', {
        brixDegrees: 41,
        berryWeightG: 0,
        harvestYear: 2026,
      });
      expect(parsed.invalid.map((d) => d.field)).toEqual([
        'changes.brixDegrees',
        'changes.berryWeightG',
      ]);
      expect(parsed.notCorrectable.map((d) => d.field)).toEqual([
        'changes.harvestYear',
      ]);
    });

    it('se anula y lo corrigen los roles de harvest.maturity', () => {
      expect(isVoidable('MATURITY_SAMPLE')).toBe(true);
      // Fuera de la lista que el ERP recibe en `meta.voidable` (R4)
      expect(VOIDABLE_TARGETS).not.toContain('MATURITY_SAMPLE');
      expect(CORRECTION_ROLES.MATURITY_SAMPLE).toEqual(
        CORRECTION_ROLES.MATURITY_ANALYSIS,
      );
    });
  });

  describe('CreateMaturitySampleDto', () => {
    const errors = (body: object) =>
      validateSync(plainToInstance(CreateMaturitySampleDto, body)).map(
        (e) => e.property,
      );
    const base = {
      harvestYear: 2027,
      measuredAt: '2027-02-10T09:30:00-04:00',
      brixDegrees: 19.5,
    };

    it('solo °Bx es obligatorio entre las medidas', () => {
      expect(errors(base)).toEqual([]);
    });

    it('rangos del análisis del pesaje', () => {
      expect(
        errors({ ...base, brixDegrees: 40.5, ph: 1.9, acidityGl: 31 }),
      ).toEqual(['brixDegrees', 'ph', 'acidityGl']);
      expect(errors({ ...base, berryWeightG: 0 })).toEqual(['berryWeightG']);
      expect(errors({ ...base, berryWeightG: 1001 })).toEqual(['berryWeightG']);
    });
  });
});
