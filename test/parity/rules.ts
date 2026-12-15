import { Prisma } from '@prisma/client';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { MaturityInputDto } from '@modules/harvest-batches/dto/create-harvest-batch.dto';
import { isFutureDay, isFutureInstant } from '@modules/lots/date-rules';
import { laPazDate } from '@modules/lots/domain/dates';
import { DoRules, evaluateDo } from '@modules/lots/domain/do-evaluation';
import { fermentationAlertKinds } from '@modules/lots/domain/fermentation-alerts';
import { harvestNetKg } from '@modules/lots/domain/harvest-weight';
import {
  isLateEntry,
  isLateHarvestEntry,
} from '@modules/lots/domain/late-entry';
import {
  MATURITY_RANGES,
  maturitySampleIssues,
} from '@modules/lots/domain/maturity';
import { phytoDecisionFinalViolation } from '@modules/lots/domain/phyto-decision';
import {
  phytoDecisionNeedsReason,
  quarantineAge,
  quarantineLimitViolation,
} from '@modules/lots/domain/phyto-quarantine';
import {
  phytoSelfDecision,
  PhytoSelfDecisionInput,
} from '@modules/lots/domain/phyto-self-decision';
import { tankRecordAdmissionViolation } from '@modules/lots/domain/tank-transitions';
import { recordedTreatmentTotalG } from '@modules/lots/domain/treatment-total';
import { CreateMaturitySampleDto } from '@modules/maturity-samples/dto/maturity-sample.dto';

export interface ParityCase {
  name: string;
  input: unknown;
  expected: unknown;
}

export interface ParityVector {
  rule: string;
  source: string;
  note?: string;
  cases: ParityCase[];
}

/** Los decimales viajan como cadena; las funciones del backend usan `number`. */
const num = (value: string): number => new Prisma.Decimal(value).toNumber();
const fixed = (value: number | null, scale: number): string | null =>
  value === null ? null : new Prisma.Decimal(value).toFixed(scale);

type Measures = Record<string, string>;

/** Medidas de madurez que rechaza el DTO del endpoint. */
function invalidMeasures(dto: new () => object, input: Measures): string[] {
  const body = Object.fromEntries(
    Object.entries(input).map(([field, value]) => [field, num(value)]),
  );
  return validateSync(plainToInstance(dto, body))
    .map((e) => e.property)
    .filter((p) => p in MATURITY_RANGES)
    .sort();
}

/** Adaptador de una regla: entrada del vector → función del backend → salida. */
const rule =
  <I>(run: (input: I) => unknown) =>
  (input: unknown): unknown =>
    run(input as I);

export const PARITY_RULES: Record<string, (input: unknown) => unknown> = {
  'date.futureInstant': rule((i: { value: string; now: string }) => ({
    future: isFutureInstant(new Date(i.value), new Date(i.now)),
  })),
  'date.futureDay': rule((i: { day: string; now: string }) => ({
    future: isFutureDay(i.day, laPazDate(new Date(i.now))),
  })),
  'date.laPazDay': rule((i: { instant: string }) => ({
    day: laPazDate(new Date(i.instant)),
  })),
  'lateEntry.instant': rule(
    (i: { occurredAt: string; recordedAt: string }) => ({
      late: isLateEntry(new Date(i.occurredAt), new Date(i.recordedAt)),
    }),
  ),
  'lateEntry.harvest': rule((i: { intakeDay: string; recordedAt: string }) => ({
    late: isLateHarvestEntry(i.intakeDay, new Date(i.recordedAt)),
  })),
  'harvest.netWeight': rule(
    (i: { grossWeightKg: string; tareWeightKg: string }) => ({
      netWeightKg: fixed(
        harvestNetKg(num(i.grossWeightKg), num(i.tareWeightKg)),
        3,
      ),
    }),
  ),
  'harvest.maturityRanges': rule((i: Measures) => ({
    invalidFields: invalidMeasures(MaturityInputDto, i),
  })),
  'maturitySample.ranges': rule((i: Measures) => ({
    invalidFields: invalidMeasures(CreateMaturitySampleDto, i),
  })),
  'maturitySample.season': rule(
    (i: { harvestYear: number; measuredAt: string }) => ({
      valid:
        maturitySampleIssues({
          harvestYear: i.harvestYear,
          measuredAt: new Date(i.measuredAt),
        }).length === 0,
    }),
  ),
  'terroir.doEligibility': rule(
    (i: {
      altitudeMasl: string;
      varietyName: string;
      rules: Omit<DoRules, 'minAltitudeMasl'> & { minAltitudeMasl: string };
    }) => {
      const evaluation = evaluateDo(
        [
          {
            id: 'terroir',
            altitudeMasl: num(i.altitudeMasl),
            varietyName: i.varietyName,
          },
        ],
        { ...i.rules, minAltitudeMasl: num(i.rules.minAltitudeMasl) },
        'LOT_SNAPSHOT',
      );
      return {
        status: evaluation.status,
        failed: evaluation.checks.filter((c) => !c.pass).map((c) => c.rule),
      };
    },
  ),
  'fermentation.alerts': rule(
    (i: {
      startDate: string;
      lastReading: { temperatureCelsius: string; recordedAt: string } | null;
      now: string;
    }) => ({
      alerts: fermentationAlertKinds({
        startDate: new Date(i.startDate),
        lastReading: i.lastReading && {
          temperatureCelsius: num(i.lastReading.temperatureCelsius),
          recordedAt: new Date(i.lastReading.recordedAt),
        },
        now: new Date(i.now),
      }),
    }),
  ),
  'tank.recordAdmission': rule(
    (i: {
      tank: { status: string; endDate: string | null; transitionLog: unknown };
      occurredAt: string;
    }) => ({
      admitted:
        tankRecordAdmissionViolation(
          {
            tankCode: 'TK',
            status: i.tank.status,
            endDate: i.tank.endDate ? new Date(i.tank.endDate) : null,
            transitionLog: i.tank.transitionLog,
          },
          new Date(i.occurredAt),
        ) === null,
    }),
  ),
  'treatment.total': rule((i: { totalAppliedG?: string }) => ({
    totalAppliedG: fixed(
      recordedTreatmentTotalG(
        i.totalAppliedG === undefined ? undefined : num(i.totalAppliedG),
      ),
      4,
    ),
  })),
  'phyto.decision': rule(
    (i: {
      current: string;
      decision: string;
      inTank: boolean;
      quarantines: number;
      quarantineLimit: number;
    }) => ({
      blockedBy:
        (
          phytoDecisionFinalViolation(i) ??
          quarantineLimitViolation({
            decision: i.decision,
            quarantines: i.quarantines,
            limit: i.quarantineLimit,
          })
        )?.code ?? null,
      reasonRequired: phytoDecisionNeedsReason(i.current, i.decision),
    }),
  ),
  'phyto.quarantineAge': rule(
    (i: { since: string | null; now: string; alertHours: number }) => {
      const age = quarantineAge(
        i.since ? new Date(i.since) : null,
        new Date(i.now),
        i.alertHours,
      );
      return { hours: age.quarantineHours, overdue: age.quarantineOverdue };
    },
  ),
  'phyto.selfDecision': rule((i: PhytoSelfDecisionInput) => {
    const check = phytoSelfDecision(i);
    return { admitted: check.violation === null, allowance: check.allowed };
  }),
};
