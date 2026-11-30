import { Prisma } from '@prisma/client';
import { ErrorCode } from '@shared/exceptions/error-codes';
import {
  clientPayloadHash,
  ClientRecordColumns,
  isClientRecordConflict,
  resolveRecordRef,
  withClientRecord,
} from '../client-records';
import { TraceRuleException } from '../domain/trace-errors';
import type { DbClient } from '../trace-db';

const WINERY = '0193a0c0-0000-7000-8000-000000000001';
const TANK = '0193a0c0-0000-7000-8000-000000000002';
const OTHER_TANK = '0193a0c0-0000-7000-8000-000000000003';
const CLIENT_ID = '0193a0c0-0000-7000-8000-0000000000aa';
const SERVER_ID = '0193a0c0-0000-7000-8000-0000000000bb';

const BODY = { temperatureCelsius: 18.5, recordedAt: '2026-11-01T08:00:00Z' };

type ByClient = {
  where: { wineryId_clientRecordId: { clientRecordId: string } };
};

/** Cliente de base de datos mínimo para el flujo (solo las tablas que se usan). */
function fakeDb(rows: {
  logs?: { id: string; clientRecordId: string; clientPayloadHash: string }[];
  harvests?: { id: string; clientRecordId: string | null }[];
}) {
  const logs = rows.logs ?? [];
  const harvests = rows.harvests ?? [];
  const db = {
    fermentationLog: {
      findUnique: jest.fn(({ where }: ByClient) => {
        const row = logs.find(
          (l) =>
            l.clientRecordId === where.wineryId_clientRecordId.clientRecordId,
        );
        return Promise.resolve(
          row ? { id: row.id, clientPayloadHash: row.clientPayloadHash } : null,
        );
      }),
    },
    harvestBatch: {
      findFirst: jest.fn(({ where }: { where: { id: string } }) =>
        Promise.resolve(
          harvests.some((h) => h.id === where.id) ? { id: where.id } : null,
        ),
      ),
      findUnique: jest.fn(({ where }: ByClient) => {
        const row = harvests.find(
          (h) =>
            h.clientRecordId === where.wineryId_clientRecordId.clientRecordId,
        );
        return Promise.resolve(
          row ? { id: row.id, clientPayloadHash: null } : null,
        );
      }),
    },
  };
  return { db: db as unknown as DbClient, mocks: db };
}

function flow(
  db: DbClient,
  overrides: {
    clientRecordId?: string | null;
    parentId?: string;
    body?: unknown;
    create?: (c: ClientRecordColumns | null) => Promise<string>;
  } = {},
) {
  const markReplayed = jest.fn();
  const create = jest.fn(overrides.create ?? (() => Promise.resolve('creado')));
  const load = jest.fn((id: string) => Promise.resolve(`cargado:${id}`));
  const result = withClientRecord<string>({
    db,
    type: 'FERMENTATION_LOG',
    op: 'fermentationLog.create',
    wineryId: WINERY,
    clientRecordId:
      overrides.clientRecordId === null
        ? undefined
        : (overrides.clientRecordId ?? CLIENT_ID),
    parentId: overrides.parentId ?? TANK,
    request: { rawBody: overrides.body ?? BODY, markReplayed },
    fallbackBody: null,
    load,
    create,
  });
  return { result, create, load, markReplayed };
}

const storedLog = () => ({
  id: SERVER_ID,
  clientRecordId: CLIENT_ID,
  clientPayloadHash: clientPayloadHash('fermentationLog.create', TANK, BODY),
});

describe('clientRecordId persistente (B-01)', () => {
  describe('clientPayloadHash', () => {
    it('no depende del orden de las claves del cuerpo', () => {
      expect(
        clientPayloadHash('fermentationLog.create', TANK, { a: 1, b: 2 }),
      ).toBe(clientPayloadHash('fermentationLog.create', TANK, { b: 2, a: 1 }));
    });

    it('cambia con el padre y con la operación', () => {
      const base = clientPayloadHash('fermentationLog.create', TANK, BODY);
      expect(base).toMatch(/^[0-9a-f]{64}$/);
      expect(
        clientPayloadHash('fermentationLog.create', OTHER_TANK, BODY),
      ).not.toBe(base);
      expect(
        clientPayloadHash('enologicalTreatment.create', TANK, BODY),
      ).not.toBe(base);
    });
  });

  describe('withClientRecord', () => {
    it('sin clientRecordId sigue el camino de siempre (sin consultas)', async () => {
      const { db, mocks } = fakeDb({});
      const { result, create } = flow(db, { clientRecordId: null });
      await expect(result).resolves.toBe('creado');
      expect(create).toHaveBeenCalledWith(null);
      expect(mocks.fermentationLog.findUnique).not.toHaveBeenCalled();
    });

    it('id nuevo: crea con el id y la huella', async () => {
      const { result, create, markReplayed } = flow(fakeDb({}).db);
      await expect(result).resolves.toBe('creado');
      expect(create).toHaveBeenCalledWith({
        clientRecordId: CLIENT_ID,
        clientPayloadHash: storedLog().clientPayloadHash,
      });
      expect(markReplayed).not.toHaveBeenCalled();
    });

    it('reenvío con la misma huella: devuelve el existente sin crear', async () => {
      const { db } = fakeDb({ logs: [storedLog()] });
      const { result, create, markReplayed } = flow(db);
      await expect(result).resolves.toBe(`cargado:${SERVER_ID}`);
      expect(create).not.toHaveBeenCalled();
      expect(markReplayed).toHaveBeenCalledTimes(1);
    });

    it.each([
      ['otro cuerpo', { body: { ...BODY, temperatureCelsius: 19 } }],
      ['otro padre', { parentId: OTHER_TANK }],
    ])(
      'mismo id con %s → 409 CLIENT_RECORD_ID_REUSED con existingId',
      async (_label, overrides) => {
        const { db } = fakeDb({ logs: [storedLog()] });
        const { result, create } = flow(db, overrides);
        const error = (await result.catch(
          (e: unknown) => e,
        )) as TraceRuleException;
        expect(error).toBeInstanceOf(TraceRuleException);
        expect(error.statusCode).toBe(409);
        expect(error.errorCode).toBe(ErrorCode.CLIENT_RECORD_ID_REUSED);
        expect(error.violations[0]).toMatchObject({
          field: 'clientRecordId',
          meta: { existingId: SERVER_ID },
        });
        expect(create).not.toHaveBeenCalled();
      },
    );

    it('carrera: el alta choca con el índice único y se responde con el ganador', async () => {
      const logs: ReturnType<typeof storedLog>[] = [];
      const { db } = fakeDb({ logs });
      const { result, markReplayed } = flow(db, {
        create: () => {
          // Otra petición insertó el mismo id mientras tanto
          logs.push(storedLog());
          return Promise.reject(
            new Prisma.PrismaClientKnownRequestError('duplicado', {
              code: 'P2002',
              clientVersion: 'test',
              meta: { target: ['winery_id', 'client_record_id'] },
            }),
          );
        },
      });
      await expect(result).resolves.toBe(`cargado:${SERVER_ID}`);
      expect(markReplayed).toHaveBeenCalledTimes(1);
    });

    it('otro error del alta se propaga', async () => {
      const boom = new Error('regla');
      const { result } = flow(fakeDb({}).db, {
        create: () => Promise.reject(boom),
      });
      await expect(result).rejects.toBe(boom);
    });
  });

  describe('isClientRecordConflict', () => {
    const p2002 = (target: unknown) =>
      new Prisma.PrismaClientKnownRequestError('x', {
        code: 'P2002',
        clientVersion: 'test',
        meta: { target },
      });

    it('reconoce el índice por columnas o por nombre', () => {
      expect(
        isClientRecordConflict(p2002(['winery_id', 'client_record_id'])),
      ).toBe(true);
      expect(
        isClientRecordConflict(
          p2002('fermentation_logs_winery_id_client_record_id_key'),
        ),
      ).toBe(true);
    });

    it('ignora otros índices únicos y otros errores', () => {
      expect(
        isClientRecordConflict(p2002(['winery_id', 'harvest_batch_code'])),
      ).toBe(false);
      expect(isClientRecordConflict(new Error('x'))).toBe(false);
    });
  });

  describe('resolveRecordRef', () => {
    const HARVEST = '0193a0c0-0000-7000-8000-0000000000cc';
    const HARVEST_CLIENT = '0193a0c0-0000-7000-8000-0000000000dd';
    const { db } = fakeDb({
      harvests: [{ id: HARVEST, clientRecordId: HARVEST_CLIENT }],
    });

    it('el id del servidor se devuelve tal cual', async () => {
      await expect(
        resolveRecordRef(db, 'HARVEST_BATCH', WINERY, HARVEST),
      ).resolves.toBe(HARVEST);
    });

    it('el clientRecordId se traduce al id del servidor', async () => {
      await expect(
        resolveRecordRef(db, 'HARVEST_BATCH', WINERY, HARVEST_CLIENT),
      ).resolves.toBe(HARVEST);
    });

    it('una referencia desconocida se devuelve tal cual (el servicio da su 404)', async () => {
      await expect(
        resolveRecordRef(db, 'HARVEST_BATCH', WINERY, OTHER_TANK),
      ).resolves.toBe(OTHER_TANK);
    });

    it('tanques y lotes (fase 3) no consultan la base', async () => {
      await expect(resolveRecordRef(db, 'LOT', WINERY, TANK)).resolves.toBe(
        TANK,
      );
    });
  });
});
