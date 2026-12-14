import { getRequestContext } from '@shared/context/request-context';
import type { ProvenanceDto } from '@shared/dto/provenance.dto';
import { ValidationException } from '@shared/exceptions/validation.exception';
import { isClockSkewSuspect, provenanceIssues } from './domain/provenance';
import type { DbClient } from './trace-db';

/**
 * Procedencia de la captura (B-14): columnas de las altas que captura la app
 * y su vista `provenance` en las respuestas internas.
 *
 * Las columnas están ocultas con el `omit` global de `PrismaService`: ninguna
 * fila las devuelve sueltas. Se leen aquí con `select` y se dan anidadas, por
 * el mismo camino que las marcas de corrección (`correction-marks.ts`), que
 * solo usan las respuestas internas y la descarga de la app (nunca
 * `/v1/public/*`, R6).
 */

/** Tablas con columnas de procedencia. */
export type ProvenanceTable =
  | 'TERROIR'
  | 'HARVEST_BATCH'
  | 'MATURITY_ANALYSIS'
  | 'PHYTO_DECISION'
  | 'FERMENTATION_LOG'
  | 'TREATMENT'
  | 'TRACE_CORRECTION'
  | 'ATTACHMENT'
  | 'MATURITY_SAMPLE';

const PROVENANCE_TABLES: ReadonlySet<string> = new Set<ProvenanceTable>([
  'TERROIR',
  'HARVEST_BATCH',
  'MATURITY_ANALYSIS',
  'PHYTO_DECISION',
  'FERMENTATION_LOG',
  'TREATMENT',
  'TRACE_CORRECTION',
  'ATTACHMENT',
  'MATURITY_SAMPLE',
]);

export function hasProvenance(type: string): type is ProvenanceTable {
  return PROVENANCE_TABLES.has(type);
}

export interface ProvenanceColumns {
  capturedAt: Date | null;
  capturedOffline: boolean | null;
  deviceId: string | null;
  clockOffsetMs: number | null;
  occurredTz: string | null;
}

export interface ProvenanceView {
  capturedAt: string | null;
  capturedOffline: boolean | null;
  deviceId: string | null;
  clockOffsetMs: number | null;
  occurredTz: string | null;
}

export const PROVENANCE_SELECT = {
  id: true,
  capturedAt: true,
  capturedOffline: true,
  deviceId: true,
  clockOffsetMs: true,
  occurredTz: true,
} as const;

/** Lo que se escribe en el alta y lo que se añade a su bitácora. */
export interface CapturedProvenance {
  columns: ProvenanceColumns;
  /** Se añade al `after` de la bitácora del alta (vacío sin procedencia). */
  audit: { provenance?: ProvenanceView; clockSkewSuspect?: true };
}

/**
 * Valida la procedencia del cuerpo contra el instante del hecho y la
 * convierte en columnas. El dispositivo sale **siempre** del contexto de la
 * petición (`X-Device-Id` validado, B-05): en una sesión web es `null`.
 * Errores: 422 `VALIDATION_ERROR` en `provenance.capturedAt`.
 */
export function captureProvenance(
  input: ProvenanceDto | undefined,
  occurredAt: Date | null,
  now: Date = new Date(),
): CapturedProvenance {
  const deviceId = getRequestContext()?.deviceId ?? null;
  if (!input) {
    return {
      columns: {
        capturedAt: null,
        capturedOffline: null,
        deviceId,
        clockOffsetMs: null,
        occurredTz: null,
      },
      audit: {},
    };
  }
  const issues = provenanceIssues(input, occurredAt, now);
  if (issues.length > 0) throw new ValidationException(issues);
  const columns: ProvenanceColumns = {
    capturedAt: new Date(input.capturedAt),
    capturedOffline: input.capturedOffline,
    deviceId,
    clockOffsetMs: input.clockOffsetMs ?? null,
    occurredTz: input.occurredTz,
  };
  return {
    columns,
    audit: {
      provenance: provenanceView(columns) as ProvenanceView,
      ...(isClockSkewSuspect(input.clockOffsetMs) && {
        clockSkewSuspect: true as const,
      }),
    },
  };
}

/** Vista de las columnas; `null` si el registro no tiene ninguna. */
export function provenanceView(
  row: Partial<ProvenanceColumns>,
): ProvenanceView | null {
  const view: ProvenanceView = {
    capturedAt: row.capturedAt ? row.capturedAt.toISOString() : null,
    capturedOffline: row.capturedOffline ?? null,
    deviceId: row.deviceId ?? null,
    clockOffsetMs: row.clockOffsetMs ?? null,
    occurredTz: row.occurredTz ?? null,
  };
  return Object.values(view).every((v) => v === null) ? null : view;
}

type ProvenanceRow = ProvenanceColumns & { id: string };

function readRows(
  client: DbClient,
  table: ProvenanceTable,
  ids: string[],
): Promise<ProvenanceRow[]> {
  const args = { where: { id: { in: ids } }, select: PROVENANCE_SELECT };
  switch (table) {
    case 'TERROIR':
      return client.terroir.findMany(args);
    case 'HARVEST_BATCH':
      return client.harvestBatch.findMany(args);
    case 'MATURITY_ANALYSIS':
      return client.maturityAnalysis.findMany(args);
    case 'PHYTO_DECISION':
      return client.phytoDecision.findMany(args);
    case 'FERMENTATION_LOG':
      return client.fermentationLog.findMany(args);
    case 'TREATMENT':
      return client.enologicalTreatment.findMany(args);
    case 'TRACE_CORRECTION':
      return client.traceCorrection.findMany(args);
    case 'ATTACHMENT':
      return client.lotAttachment.findMany(args);
    case 'MATURITY_SAMPLE':
      return client.maturitySample.findMany(args);
  }
}

/** Procedencia de varios registros del mismo tipo, por id (`null` sin ella). */
export async function provenanceByIds(
  client: DbClient,
  table: ProvenanceTable,
  ids: readonly string[],
): Promise<Map<string, ProvenanceView | null>> {
  const unique = [...new Set(ids)];
  const out = new Map<string, ProvenanceView | null>();
  if (unique.length === 0) return out;
  for (const row of await readRows(client, table, unique)) {
    out.set(row.id, provenanceView(row));
  }
  return out;
}

/** Atajo: añade `provenance` a cada fila. */
export async function withProvenance<T extends { id: string }>(
  client: DbClient,
  table: ProvenanceTable,
  rows: readonly T[],
): Promise<(T & { provenance: ProvenanceView | null })[]> {
  const found = await provenanceByIds(
    client,
    table,
    rows.map((r) => r.id),
  );
  return rows.map((r) => ({ ...r, provenance: found.get(r.id) ?? null }));
}
