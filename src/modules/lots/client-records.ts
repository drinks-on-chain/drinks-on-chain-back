import { Prisma } from '@prisma/client';
import { ErrorCode } from '@shared/exceptions/error-codes';
import { fingerprintBody } from '@shared/idempotency/idempotency.store';
import { stateError, violation } from './domain/trace-errors';
import type { DbClient } from './trace-db';

/**
 * Id del cliente persistente (B-01). La app móvil genera un UUID v7 por
 * registro (`clientRecordId`); reenviarlo, aunque pasen meses, devuelve el
 * registro existente en lugar de crear otro. Complementa a `Idempotency-Key`
 * (Redis, 24 h), que sigue igual para el ERP.
 *
 * Orden obligatorio en cada alta (ver `withClientRecord`):
 * 1. resolver el padre (`resolveRecordRef`), 404 si no existe en la bodega;
 * 2. buscar el `clientRecordId` en la bodega **antes** de cualquier regla y
 *    de bloquear el lote: un reenvío nunca falla por algo que cambió después;
 * 3. misma huella → el registro tal como está hoy, sin escribir nada;
 *    otra huella → 409 `CLIENT_RECORD_ID_REUSED`;
 * 4. si no existe, el alta de siempre; si choca con el índice único (dos
 *    envíos simultáneos), se relee fuera de la transacción abortada.
 */

/** Tablas con `client_record_id` (índice único `(winery_id, client_record_id)`). */
export type ClientRecordType =
  | 'TERROIR'
  | 'HARVEST_BATCH'
  | 'MATURITY_ANALYSIS'
  | 'PHYTO_DECISION'
  | 'FERMENTATION_LOG'
  | 'TREATMENT'
  | 'TRACE_CORRECTION'
  // Adjunto de un registro (B-07)
  | 'ATTACHMENT'
  // Muestreo de madurez por parcela (B-15)
  | 'MATURITY_SAMPLE';

/** Referencias a un padre que aceptan el id del servidor o el del cliente. */
export type RecordRefType =
  | ClientRecordType
  // Fase 3 (M8, M19): todavía sin `client_record_id`; solo el id del servidor
  | 'FERMENTATION_TANK'
  | 'LOT';

/** Nombre de la operación en la huella (el mismo que el `op` de B-11). */
export type ClientRecordOp =
  | 'terroir.create'
  | 'harvestBatch.create'
  | 'maturityAnalysis.create'
  | 'phytoDecision.create'
  | 'fermentationLog.create'
  | 'enologicalTreatment.create'
  | 'lotCorrection.create'
  | 'terroirCorrection.create'
  | 'attachment.create'
  | 'maturitySample.create'
  | 'maturitySampleCorrection.create';

/**
 * Lo que el controlador entrega al servicio en un alta que admite
 * `clientRecordId` (decorador `@ClientRecord()`): el cuerpo tal como llegó,
 * antes del `ValidationPipe`, y cómo marcar la respuesta como reenvío.
 */
export interface ClientRecordRequest {
  rawBody: unknown;
  markReplayed(): void;
}

/** Columnas que se escriben en el alta con `clientRecordId`. */
export interface ClientRecordColumns {
  clientRecordId: string;
  clientPayloadHash: string;
}

/**
 * Huella del alta: SHA-256 del JSON canónico de `{ op, parentId, body }`.
 * `parentId` es el id **del servidor** del padre ya resuelto (o `null`): así
 * la misma lectura enviada a otro tanque no cuenta como reenvío, y
 * `:id = clientRecordId` y `:id = id del servidor` dan la misma huella.
 */
export function clientPayloadHash(
  op: ClientRecordOp,
  parentId: string | null,
  body: unknown,
): string {
  return fingerprintBody({ op, parentId, body });
}

/** 409: el `clientRecordId` ya existe en la bodega con otro contenido. */
export function clientRecordReused(existingId: string | null) {
  return stateError(
    ErrorCode.CLIENT_RECORD_ID_REUSED,
    'Ese identificador de registro ya se usó con otros datos',
    [
      violation(
        ErrorCode.CLIENT_RECORD_ID_REUSED,
        'Identificador del cliente reutilizado',
        {
          field: 'clientRecordId',
          ...(existingId !== null && { meta: { existingId } }),
        },
      ),
    ],
  );
}

/** El error es el choque con el índice único `(winery_id, client_record_id)`. */
export function isClientRecordConflict(error: unknown): boolean {
  if (
    !(error instanceof Prisma.PrismaClientKnownRequestError) ||
    error.code !== 'P2002'
  ) {
    return false;
  }
  const target = JSON.stringify(error.meta?.target ?? '');
  return (
    target.includes('client_record_id') || target.includes('clientRecordId')
  );
}

interface StoredRecord {
  id: string;
  clientPayloadHash: string | null;
}

const STORED_SELECT = { id: true, clientPayloadHash: true } as const;

/** Registro de la bodega con ese `clientRecordId` (nunca mira otras bodegas). */
export async function findClientRecord(
  db: DbClient,
  type: ClientRecordType,
  wineryId: string,
  clientRecordId: string,
): Promise<StoredRecord | null> {
  const where = { wineryId_clientRecordId: { wineryId, clientRecordId } };
  switch (type) {
    case 'TERROIR':
      return db.terroir.findUnique({ where, select: STORED_SELECT });
    case 'HARVEST_BATCH':
      return db.harvestBatch.findUnique({ where, select: STORED_SELECT });
    case 'MATURITY_ANALYSIS':
      return db.maturityAnalysis.findUnique({ where, select: STORED_SELECT });
    case 'PHYTO_DECISION':
      return db.phytoDecision.findUnique({ where, select: STORED_SELECT });
    case 'FERMENTATION_LOG':
      return db.fermentationLog.findUnique({ where, select: STORED_SELECT });
    case 'TREATMENT':
      return db.enologicalTreatment.findUnique({
        where,
        select: STORED_SELECT,
      });
    case 'TRACE_CORRECTION':
      return db.traceCorrection.findUnique({ where, select: STORED_SELECT });
    case 'ATTACHMENT':
      return db.lotAttachment.findUnique({ where, select: STORED_SELECT });
    case 'MATURITY_SAMPLE':
      return db.maturitySample.findUnique({ where, select: STORED_SELECT });
  }
}

/** El registro existe en la bodega con ese id del servidor. */
async function existsById(
  db: DbClient,
  type: RecordRefType,
  wineryId: string,
  id: string,
): Promise<boolean> {
  const where = { id, wineryId };
  const select = { id: true } as const;
  switch (type) {
    case 'TERROIR':
      return !!(await db.terroir.findFirst({ where, select }));
    case 'HARVEST_BATCH':
      return !!(await db.harvestBatch.findFirst({ where, select }));
    case 'MATURITY_ANALYSIS':
      return !!(await db.maturityAnalysis.findFirst({ where, select }));
    case 'PHYTO_DECISION':
      return !!(await db.phytoDecision.findFirst({ where, select }));
    case 'FERMENTATION_LOG':
      return !!(await db.fermentationLog.findFirst({ where, select }));
    case 'TREATMENT':
      return !!(await db.enologicalTreatment.findFirst({ where, select }));
    case 'TRACE_CORRECTION':
      return !!(await db.traceCorrection.findFirst({ where, select }));
    case 'ATTACHMENT':
      return !!(await db.lotAttachment.findFirst({ where, select }));
    case 'MATURITY_SAMPLE':
      return !!(await db.maturitySample.findFirst({ where, select }));
    case 'FERMENTATION_TANK':
      return !!(await db.fermentationTank.findFirst({ where, select }));
    case 'LOT':
      return !!(await db.lot.findFirst({ where, select }));
  }
}

function hasClientRecordId(type: RecordRefType): type is ClientRecordType {
  return type !== 'FERMENTATION_TANK' && type !== 'LOT';
}

/**
 * Id del servidor de una referencia que puede ser el id del servidor o el
 * `clientRecordId` del registro, siempre dentro de la bodega. Si no se
 * encuentra por ninguna de las dos vías devuelve la referencia tal cual: la
 * consulta de siempre del servicio responde su 404 con el mensaje de hoy.
 */
export async function resolveRecordRef(
  db: DbClient,
  type: RecordRefType,
  wineryId: string,
  ref: string,
): Promise<string> {
  if (!hasClientRecordId(type) || (await existsById(db, type, wineryId, ref))) {
    return ref;
  }
  const byClient = await findClientRecord(db, type, wineryId, ref);
  return byClient?.id ?? ref;
}

export interface ClientRecordFlow<T> {
  db: DbClient;
  type: ClientRecordType;
  op: ClientRecordOp;
  wineryId: string;
  /** `clientRecordId` del cuerpo (sin él, el alta sigue el camino de siempre). */
  clientRecordId: string | undefined;
  /** Id del servidor del padre ya resuelto (`null` sin padre). */
  parentId: string | null;
  /** Cuerpo crudo y marca de reenvío del controlador (si la llamada es HTTP). */
  request: ClientRecordRequest | undefined;
  /** Cuerpo de respaldo para la huella cuando no hay petición HTTP. */
  fallbackBody: unknown;
  /** El recurso con el **mismo** mapper que el GET. */
  load(id: string): Promise<T>;
  /** El alta de siempre, con las columnas del cliente (o `null`). */
  create(columns: ClientRecordColumns | null): Promise<T>;
}

/**
 * Alta con `clientRecordId` (B-01): devuelve el existente si es un reenvío
 * (sin escribir nada: ni bitácora, ni eventos, ni `lot.updatedAt`), 409 si el
 * id se reutilizó con otro contenido, o crea el registro.
 */
export async function withClientRecord<T>(
  flow: ClientRecordFlow<T>,
): Promise<T> {
  const { clientRecordId } = flow;
  if (!clientRecordId) {
    return flow.create(null);
  }
  const hash = clientPayloadHash(
    flow.op,
    flow.parentId,
    flow.request ? flow.request.rawBody : flow.fallbackBody,
  );
  const replay = async (): Promise<T | null> => {
    const existing = await findClientRecord(
      flow.db,
      flow.type,
      flow.wineryId,
      clientRecordId,
    );
    if (!existing) return null;
    if (existing.clientPayloadHash !== hash) {
      throw clientRecordReused(existing.id);
    }
    flow.request?.markReplayed();
    return flow.load(existing.id);
  };

  const replayed = await replay();
  if (replayed !== null) return replayed;
  try {
    return await flow.create({ clientRecordId, clientPayloadHash: hash });
  } catch (error) {
    // Envío simultáneo con el mismo id: la transacción abortada no admite más
    // consultas, así que se relee aquí, fuera de ella
    if (isClientRecordConflict(error)) {
      const winner = await replay();
      if (winner !== null) return winner;
    }
    throw error;
  }
}
