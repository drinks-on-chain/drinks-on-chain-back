import { execFileSync } from 'node:child_process';
import { randomBytes, randomUUID, createHash } from 'node:crypto';
import { INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { MembershipRoleEnum, PrismaClient } from '@prisma/client';
import * as request from 'supertest';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/app.setup';
import { loadMockFixtures } from '../src/seed/fixtures';
import { mockId } from '../src/seed/ids';
import { runSeed } from '../src/seed/run-seed';
import { UploadsOrphanCleanupTask } from '../src/modules/uploads/jobs/uploads-orphan-cleanup.task';
import { PrismaService } from '../src/shared/prisma/prisma.service';
import {
  ObjectStorage,
  STORAGE_SERVICE,
} from '../src/shared/storage/storage.interface';
import {
  loadDossierData,
  sealLotDossier,
} from '../src/modules/lots/lot-dossier';
import { staffToken } from './helpers/staff-session';
import { loadOpenApiValidator } from './helpers/openapi-validator';

/**
 * App móvil · B-03 (lecturas y tratamientos por la fecha del hecho), B-06
 * (hora de ingreso del pesaje) y B-07 (adjuntos de registros y subida
 * idempotente), sobre la semilla en un esquema propio.
 */
process.env.TRUST_PROXY = '1';
jest.setTimeout(240_000);

const run = `${Date.now()}${randomBytes(3).toString('hex')}`;
const schema = `movil_b030607_e2e_${run}`;
const originalUrl = process.env.DATABASE_URL;

function urlWithSchema(url: string, name: string): string {
  const parsed = new URL(url);
  parsed.searchParams.set('schema', name);
  return parsed.toString();
}
const databaseUrl = urlWithSchema(process.env.DATABASE_URL ?? '', schema);

function daysAgo(n: number): string {
  const today = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/La_Paz',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
  const d = new Date(`${today}T00:00:00.000Z`);
  d.setUTCDate(d.getUTCDate() - n);
  return d.toISOString().slice(0, 10);
}

const CINTI = mockId('winery:cintiviejo');
const ALTOS = mockId('winery:altos');
const HOUR = 3_600_000;
/** PDF distinto en cada llamada (para no deduplicar sin querer). */
const pdf = (label: string = randomUUID()) =>
  Buffer.from(`%PDF-1.4 prueba e2e ${run} ${label}`);
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');

type Res = request.Response;
type Method = 'get' | 'post';

describe('App móvil · B-03, B-06 y B-07 (e2e)', () => {
  const openapi = loadOpenApiValidator();
  let prisma: PrismaClient;
  let app: INestApplication;
  let ipSeq = 1;
  const nextIp = () =>
    `10.235.${Math.floor(Math.random() * 200)}.${(ipSeq++ % 250) + 1}`;
  const tokens = {
    cinti: '',
    cintiOperator: '',
    cintiAgronomist: '',
    altos: '',
  };
  type Who = keyof typeof tokens;
  const http = () => request(app.getHttpServer());
  const year = Number(daysAgo(30).slice(0, 4));

  function call(method: Method, who: Who, path: string, body?: object) {
    const req = http()
      [method](path)
      .set('X-Forwarded-For', nextIp())
      .set('Authorization', `Bearer ${tokens[who]}`);
    return body ? req.send(body) : req;
  }
  async function checked(
    method: Method,
    who: Who,
    path: string,
    status: number,
    body?: object,
  ): Promise<Res> {
    const res = await call(method, who, path, body);
    expect({
      path,
      status: res.status,
      error: res.body.error?.code,
      details: res.status === status ? undefined : res.body.error?.details,
    }).toMatchObject({ path, status });
    openapi.expectResponse(method, path, res);
    return res;
  }
  function upload(who: Who, file: Buffer, query = ''): Promise<Res> {
    return http()
      .post(`/v1/uploads${query}`)
      .set('X-Forwarded-For', nextIp())
      .set('Authorization', `Bearer ${tokens[who]}`)
      .attach('file', file, {
        filename: 'foto.pdf',
        contentType: 'application/pdf',
      });
  }

  async function terroirId(wineryId: string): Promise<string> {
    const t = await prisma.terroir.findFirstOrThrow({
      where: { wineryId },
      select: { id: true },
      orderBy: { createdAt: 'asc' },
    });
    return t.id;
  }
  async function tokenFor(
    email: string,
    wineryId: string,
    role: MembershipRoleEnum,
  ) {
    const user = await prisma.user.findUniqueOrThrow({ where: { email } });
    return staffToken(app, {
      userId: user.id,
      email,
      organizationId: wineryId,
      organizationType: 'WINERY',
      role,
    });
  }
  async function newLot(name: string): Promise<string> {
    const lot = await checked('post', 'cinti', '/v1/lots', 201, {
      name,
      harvestYear: year,
    });
    return lot.body.data.id as string;
  }

  /** Lote con un pesaje aprobado y un tanque fermentando. */
  async function lotWithTank(tankCode: string) {
    const lotId = await newLot(`Lote ${tankCode}`);
    const harvest = await checked(
      'post',
      'cintiOperator',
      '/v1/harvest-batches',
      201,
      {
        lotId,
        terroirId: await terroirId(CINTI),
        intakeDate: daysAgo(10),
        grossWeightKg: 1100,
        tareWeightKg: 100,
      },
    );
    const harvestId = harvest.body.data.id as string;
    await checked(
      'post',
      'cintiAgronomist',
      `/v1/harvest-batches/${harvestId}/phyto-decisions`,
      201,
      { decision: 'APPROVED' },
    );
    const tank = await checked('post', 'cinti', '/v1/fermentation-tanks', 201, {
      inputs: [{ harvestBatchId: harvestId }],
      tankCode,
      volumeFilledLiters: 700,
      startFermentation: true,
      startDate: `${daysAgo(9)}T14:00:00Z`,
    });
    return { lotId, harvestId, tankId: tank.body.data.id as string };
  }

  beforeAll(async () => {
    execFileSync(
      process.execPath,
      [require.resolve('prisma/build/index.js'), 'migrate', 'deploy'],
      {
        env: {
          ...process.env,
          DATABASE_URL: databaseUrl,
          PRISMA_SCHEMA_DISABLE_ADVISORY_LOCK: '1',
        },
        stdio: 'pipe',
      },
    );
    prisma = new PrismaClient({ datasources: { db: { url: databaseUrl } } });
    process.env.DATABASE_URL = databaseUrl;
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleRef.createNestApplication();
    configureApp(app);
    await app.init();
    await runSeed(
      prisma,
      {
        superadmin: null,
        demo: {
          password: `demo-${randomBytes(8).toString('hex')}`,
          totpSecret: null,
        },
        bcryptRounds: 4,
        mfaKeys: { jwtSecret: null, mfaEncryptionKey: null },
      },
      undefined,
      loadMockFixtures(),
    );
    tokens.cinti = await tokenFor(
      'admin@cintiviejo.test',
      CINTI,
      MembershipRoleEnum.OWNER,
    );
    tokens.cintiOperator = await tokenFor(
      'operario@cintiviejo.test',
      CINTI,
      MembershipRoleEnum.OPERATOR,
    );
    tokens.cintiAgronomist = await tokenFor(
      'agronomo@cintiviejo.test',
      CINTI,
      MembershipRoleEnum.AGRONOMIST,
    );
    tokens.altos = await tokenFor(
      'admin@altos.test',
      ALTOS,
      MembershipRoleEnum.OWNER,
    );
  }, 300_000);

  afterAll(async () => {
    await app?.close();
    if (prisma) {
      await prisma.$executeRawUnsafe(
        `DROP SCHEMA IF EXISTS "${schema}" CASCADE`,
      );
      await prisma.$disconnect();
    }
    process.env.DATABASE_URL = originalUrl;
  });

  it('R5: la huella de los expedientes cerrados de la semilla no cambia', async () => {
    const closed = await prisma.lotDossier.findMany({
      where: { status: 'CLOSED', hash: { not: null } },
    });
    expect(closed.length).toBeGreaterThan(0);
    for (const dossier of closed) {
      const data = await loadDossierData(prisma, dossier.lotId);
      const sealed = await sealLotDossier(prisma, data!, {
        closedAt: dossier.closedAt,
        closedByMembershipId: dossier.closedByMembershipId,
      });
      expect(sealed.hash).toBe(dossier.hash);
    }
  });

  // ───────────────────────────────────────────────────────────────────────────
  describe('B-03 · lecturas y tratamientos por la fecha del hecho', () => {
    let ctx: { lotId: string; tankId: string };
    const closedAt = new Date(Date.now() - 2 * HOUR);

    beforeAll(async () => {
      ctx = await lotWithTank(`B03-${run.slice(-6)}`);
      // El tanque salió (traslado y limpieza) hace dos horas
      await prisma.fermentationTank.update({
        where: { id: ctx.tankId },
        data: {
          status: 'CLEANED',
          transitionLog: [
            {
              status: 'TRANSFERRED',
              at: closedAt.toISOString(),
              byMembershipId: null,
            },
            {
              status: 'CLEANED',
              at: new Date(closedAt.getTime() + HOUR).toISOString(),
              byMembershipId: null,
            },
          ],
        },
      });
    });

    it('lectura anterior a la salida → 201, en la línea de tiempo y marcada en la bitácora', async () => {
      const recordedAt = new Date(closedAt.getTime() - HOUR).toISOString();
      const res = await checked(
        'post',
        'cinti',
        `/v1/fermentation-tanks/${ctx.tankId}/logs`,
        201,
        {
          temperatureCelsius: 17.5,
          recordedAt,
        },
      );
      const audit = await prisma.auditEvent.findFirstOrThrow({
        where: {
          action: 'FERMENTATION_LOG_ADDED',
          resourceId: res.body.data.id,
        },
      });
      expect(audit.after).toMatchObject({ acceptedAfterTankClosed: true });
      const row = await prisma.fermentationLog.findUniqueOrThrow({
        where: { id: res.body.data.id },
      });
      expect(row.createdAt.getTime()).toBeGreaterThan(row.recordedAt.getTime());
      const timeline = await checked(
        'get',
        'cinti',
        `/v1/lots/${ctx.lotId}/timeline`,
        200,
      );
      expect(
        (timeline.body.data.events as { type: string }[]).some(
          (e) => e.type === 'FERMENTATION_READINGS',
        ),
      ).toBe(true);
    });

    it('en el mismo instante de la salida → 201', async () => {
      await checked(
        'post',
        'cinti',
        `/v1/fermentation-tanks/${ctx.tankId}/logs`,
        201,
        {
          temperatureCelsius: 17,
          recordedAt: closedAt.toISOString(),
        },
      );
    });

    it('posterior a la salida → 409 TRC_TANK_NOT_ACTIVE con meta.closedAt', async () => {
      const res = await checked(
        'post',
        'cinti',
        `/v1/fermentation-tanks/${ctx.tankId}/logs`,
        409,
        {
          temperatureCelsius: 17,
          recordedAt: new Date(closedAt.getTime() + 60_000).toISOString(),
        },
      );
      expect(res.body.error.code).toBe('TRC_TANK_NOT_ACTIVE');
      expect(res.body.error.details[0].meta).toEqual({
        status: 'CLEANED',
        allowed: ['FILLING', 'FERMENTING', 'COMPLETED'],
        closedAt: closedAt.toISOString(),
      });
    });

    it('tratamiento: misma regla', async () => {
      const body = {
        treatmentType: 'SO2_ADDITION',
        additiveName: 'Metabisulfito de potasio',
        dosageAppliedGPerHl: 5,
        regulatoryAuthCode: 'SENASAG-ADT-2026-001',
      };
      await checked(
        'post',
        'cinti',
        `/v1/fermentation-tanks/${ctx.tankId}/treatments`,
        201,
        {
          ...body,
          appliedAt: new Date(closedAt.getTime() - HOUR).toISOString(),
        },
      );
      await checked(
        'post',
        'cinti',
        `/v1/fermentation-tanks/${ctx.tankId}/treatments`,
        409,
        {
          ...body,
          appliedAt: new Date(closedAt.getTime() + HOUR / 2).toISOString(),
        },
      );
    });

    it('tanque cerrado sin fecha de salida conocida → 409 como antes (closedAt null)', async () => {
      const old = await lotWithTank(`B03V-${run.slice(-6)}`);
      await prisma.fermentationTank.update({
        where: { id: old.tankId },
        data: { status: 'TRANSFERRED', transitionLog: [], endDate: null },
      });
      const res = await checked(
        'post',
        'cinti',
        `/v1/fermentation-tanks/${old.tankId}/logs`,
        409,
        {
          temperatureCelsius: 17,
          recordedAt: `${daysAgo(5)}T08:00:00Z`,
        },
      );
      expect(res.body.error.details[0].meta.closedAt).toBeNull();
    });

    it('lote CERTIFIED → TRC_LOT_TERMINAL tiene prioridad', async () => {
      const certified = await lotWithTank(`B03C-${run.slice(-6)}`);
      await prisma.lot.update({
        where: { id: certified.lotId },
        data: { stage: 'CERTIFIED' },
      });
      const res = await checked(
        'post',
        'cinti',
        `/v1/fermentation-tanks/${certified.tankId}/logs`,
        409,
        { temperatureCelsius: 17, recordedAt: `${daysAgo(5)}T08:00:00Z` },
      );
      expect(res.body.error.code).toBe('TRC_LOT_TERMINAL');
    });
  });

  // ───────────────────────────────────────────────────────────────────────────
  describe('B-06 · hora de ingreso del pesaje', () => {
    const base = async () => ({
      terroirId: await terroirId(CINTI),
      grossWeightKg: 400,
      tareWeightKg: 40,
    });

    it('solo intakeAt (23:30 −04:00) → intakeDate es ese día en La Paz', async () => {
      const day = daysAgo(3);
      const res = await checked(
        'post',
        'cintiOperator',
        '/v1/harvest-batches',
        201,
        {
          ...(await base()),
          intakeAt: `${day}T23:30:00-04:00`,
        },
      );
      expect(res.body.data.intakeDate.slice(0, 10)).toBe(day);
      expect(new Date(res.body.data.intakeAt).toISOString()).toBe(
        new Date(`${day}T23:30:00-04:00`).toISOString(),
      );
    });

    it('02:30Z → el día anterior en La Paz', async () => {
      const res = await checked(
        'post',
        'cintiOperator',
        '/v1/harvest-batches',
        201,
        {
          ...(await base()),
          intakeAt: `${daysAgo(3)}T02:30:00Z`,
        },
      );
      expect(res.body.data.intakeDate.slice(0, 10)).toBe(daysAgo(4));
    });

    it('ERP (solo intakeDate) → como siempre, intakeAt null', async () => {
      const res = await checked(
        'post',
        'cintiOperator',
        '/v1/harvest-batches',
        201,
        {
          ...(await base()),
          intakeDate: daysAgo(2),
        },
      );
      expect(res.body.data.intakeAt).toBeNull();
    });

    it('validaciones: incoherentes, ninguno, sin zona → 422; futuro → TRC_DATE_IN_FUTURE', async () => {
      const b = await base();
      const incoherent = await checked(
        'post',
        'cintiOperator',
        '/v1/harvest-batches',
        422,
        {
          ...b,
          intakeDate: daysAgo(5),
          intakeAt: `${daysAgo(3)}T10:00:00-04:00`,
        },
      );
      expect(incoherent.body.error.details[0].field).toBe('intakeDate');
      const none = await checked(
        'post',
        'cintiOperator',
        '/v1/harvest-batches',
        422,
        b,
      );
      expect(none.body.error.details[0].field).toBe('intakeDate');
      const noZone = await checked(
        'post',
        'cintiOperator',
        '/v1/harvest-batches',
        422,
        {
          ...b,
          intakeAt: `${daysAgo(3)}T09:42:00`,
        },
      );
      expect(
        noZone.body.error.details.map((d: { field: string }) => d.field),
      ).toContain('intakeAt');
      const future = await checked(
        'post',
        'cintiOperator',
        '/v1/harvest-batches',
        422,
        {
          ...b,
          intakeAt: new Date(Date.now() + 2 * HOUR).toISOString(),
        },
      );
      expect(future.body.error.code).toBe('TRC_DATE_IN_FUTURE');
    });

    it('orden del mismo día por hora; sin hora va detrás. Corrección de la hora', async () => {
      const lotId = await newLot(`Lote B06 ${run}`);
      const day = daysAgo(6);
      const b = { ...(await base()), lotId };
      const create = async (extra: object) =>
        (
          await checked('post', 'cintiOperator', '/v1/harvest-batches', 201, {
            ...b,
            ...extra,
          })
        ).body.data.id as string;
      const morning = await create({ intakeAt: `${day}T09:00:00-04:00` });
      const noHour = await create({ intakeDate: day });
      const afternoon = await create({ intakeAt: `${day}T15:00:00-04:00` });
      const list = await checked(
        'get',
        'cinti',
        `/v1/harvest-batches?lotId=${lotId}`,
        200,
      );
      expect(
        (list.body.data.items as { id: string }[]).map((h) => h.id),
      ).toEqual([afternoon, morning, noHour]);

      // Corregir la hora a otro día recalcula la fecha
      const moved = `${daysAgo(7)}T20:00:00-04:00`;
      const fix = await checked(
        'post',
        'cinti',
        `/v1/lots/${lotId}/corrections`,
        201,
        {
          target: { type: 'HARVEST_BATCH', id: morning },
          kind: 'AMEND',
          changes: { intakeAt: moved },
          reason: 'Hora de báscula mal anotada en el teléfono',
        },
      );
      expect(
        (fix.body.data.changes as { field: string }[])
          .map((c) => c.field)
          .sort(),
      ).toEqual(['intakeAt', 'intakeDate']);
      const row = await prisma.harvestBatch.findUniqueOrThrow({
        where: { id: morning },
      });
      expect(row.intakeDate.toISOString().slice(0, 10)).toBe(daysAgo(7));

      // Con hora, corregir solo la fecha → 422 TRC_CORRECTION_BREAKS_RULES
      const onlyDate = await checked(
        'post',
        'cinti',
        `/v1/lots/${lotId}/corrections`,
        422,
        {
          target: { type: 'HARVEST_BATCH', id: afternoon },
          kind: 'AMEND',
          changes: { intakeDate: daysAgo(8) },
          reason: 'Fecha de báscula mal anotada en el teléfono',
        },
      );
      expect(onlyDate.body.error.code).toBe('TRC_CORRECTION_BREAKS_RULES');
    });
  });

  // ───────────────────────────────────────────────────────────────────────────
  describe('B-07 · subidas y adjuntos de registros', () => {
    it('el mismo archivo dos veces → misma key, una fila, la segunda con Idempotent-Replayed', async () => {
      const file = pdf('repetido');
      const first = await upload('cinti', file);
      expect(first.status).toBe(201);
      expect(first.headers['idempotent-replayed']).toBeUndefined();
      const second = await upload('cinti', file);
      expect(second.status).toBe(201);
      openapi.expectResponse('post', '/v1/uploads', second);
      expect(second.headers['idempotent-replayed']).toBe('true');
      expect(second.body.data.key).toBe(first.body.data.key);
      expect(
        await prisma.uploadedFile.count({
          where: { sha256: sha(file), organizationId: CINTI },
        }),
      ).toBe(1);
      expect(
        await prisma.auditEvent.count({
          where: {
            action: 'FILE_UPLOADED',
            resourceId: first.body.data.key.slice(0, 100),
          },
        }),
      ).toBe(1);
    });

    it('dos subidas simultáneas del mismo archivo → una sola fila y la misma key', async () => {
      const file = pdf('carrera');
      const [a, b] = await Promise.all([
        upload('cinti', file),
        upload('cinti', file),
      ]);
      expect([a.status, b.status]).toEqual([201, 201]);
      expect(a.body.data.key).toBe(b.body.data.key);
      expect(
        await prisma.uploadedFile.count({ where: { sha256: sha(file) } }),
      ).toBe(1);
    });

    it('by-hash: 404 antes, 200 después, 404 desde otra bodega, 422 mal formado', async () => {
      const file = pdf('por-huella');
      const hash = sha(file);
      expect(
        (await call('get', 'cinti', `/v1/uploads/by-hash/${hash}`)).status,
      ).toBe(404);
      const up = await upload('cinti', file);
      const found = await checked(
        'get',
        'cinti',
        `/v1/uploads/by-hash/${hash}`,
        200,
      );
      expect(found.body.data).toEqual({
        key: up.body.data.key,
        sizeBytes: file.length,
        mimeType: 'application/pdf',
      });
      expect(
        (await call('get', 'altos', `/v1/uploads/by-hash/${hash}`)).status,
      ).toBe(404);
      expect(
        (await call('get', 'cinti', '/v1/uploads/by-hash/NO-ES-HASH')).status,
      ).toBe(422);
    });

    it('purpose desconocido → 422', async () => {
      const res = await upload('cinti', pdf(), '?purpose=otra-cosa');
      expect(res.status).toBe(422);
    });

    describe('adjuntos', () => {
      let looseHarvest: { id: string; clientRecordId: string };
      let lotCtx: { lotId: string; harvestId: string; tankId: string };

      beforeAll(async () => {
        const clientRecordId = randomUUID();
        const res = await checked(
          'post',
          'cintiOperator',
          '/v1/harvest-batches',
          201,
          {
            clientRecordId,
            terroirId: await terroirId(CINTI),
            intakeDate: daysAgo(1),
            grossWeightKg: 300,
            tareWeightKg: 30,
          },
        );
        looseHarvest = { id: res.body.data.id as string, clientRecordId };
        lotCtx = await lotWithTank(`B07-${run.slice(-6)}`);
      });

      it('ticket de báscula en un pesaje sin lote (destino por clientRecordId) y su reenvío', async () => {
        const up = await upload(
          'cintiOperator',
          pdf(),
          '?purpose=record-attachment',
        );
        expect(up.status).toBe(201);
        const body = {
          clientRecordId: randomUUID(),
          target: { type: 'HARVEST_BATCH', id: looseHarvest.clientRecordId },
          kind: 'SCALE_TICKET',
          title: 'Ticket báscula',
          key: up.body.data.key,
        };
        const created = await checked(
          'post',
          'cintiOperator',
          '/v1/attachments',
          201,
          body,
        );
        expect(created.body.data.target).toEqual({
          type: 'HARVEST_BATCH',
          id: looseHarvest.id,
        });
        const row = await prisma.lotAttachment.findUniqueOrThrow({
          where: { id: created.body.data.id },
        });
        expect(row.lotId).toBeNull();
        expect(row.wineryId).toBe(CINTI);
        const file = await prisma.uploadedFile.findUniqueOrThrow({
          where: { key: up.body.data.key },
        });
        expect(file.pendingLink).toBe(false);
        expect(file.linkedAt).not.toBeNull();

        const again = await checked(
          'post',
          'cintiOperator',
          '/v1/attachments',
          201,
          body,
        );
        expect(again.body.data.id).toBe(created.body.data.id);
        expect(again.headers['idempotent-replayed']).toBe('true');

        const list = await checked(
          'get',
          'cinti',
          `/v1/attachments?targetType=HARVEST_BATCH&targetId=${looseHarvest.id}`,
          200,
        );
        expect(
          (list.body.data.items as { id: string }[]).map((a) => a.id),
        ).toEqual([created.body.data.id]);
      });

      it('un adjunto de registro no aparece en el listado del lote', async () => {
        const up = await upload('cinti', pdf());
        const created = await checked('post', 'cinti', '/v1/attachments', 201, {
          target: { type: 'HARVEST_BATCH', id: lotCtx.harvestId },
          kind: 'GRAPE_PHOTO',
          title: 'Uva en báscula',
          key: up.body.data.key,
        });
        const lotList = await checked(
          'get',
          'cinti',
          `/v1/lots/${lotCtx.lotId}/attachments`,
          200,
        );
        expect(
          (lotList.body.data.items as { id: string }[]).map((a) => a.id),
        ).not.toContain(created.body.data.id);
      });

      it('tipos: SCALE_TICKET en el lote → 422; ADDITIVE_LABEL en un pesaje → 422', async () => {
        const up = await upload('cinti', pdf());
        await checked(
          'post',
          'cinti',
          `/v1/lots/${lotCtx.lotId}/attachments`,
          422,
          {
            key: up.body.data.key,
            kind: 'SCALE_TICKET',
            title: 'Ticket',
          },
        );
        const wrongKind = await checked(
          'post',
          'cinti',
          '/v1/attachments',
          422,
          {
            target: { type: 'HARVEST_BATCH', id: lotCtx.harvestId },
            kind: 'ADDITIVE_LABEL',
            title: 'Etiqueta',
            key: up.body.data.key,
          },
        );
        expect(wrongKind.body.error.details[0].field).toBe('kind');
      });

      it('key de otra bodega → 422 en key; registro de otra bodega → 404', async () => {
        const foreign = await upload('altos', pdf());
        const res = await checked('post', 'cinti', '/v1/attachments', 422, {
          target: { type: 'HARVEST_BATCH', id: lotCtx.harvestId },
          kind: 'PHOTO',
          title: 'Foto',
          key: foreign.body.data.key,
        });
        expect(res.body.error.details[0].field).toBe('key');
        const mine = await upload('altos', pdf());
        expect(
          (
            await call('post', 'altos', '/v1/attachments', {
              target: { type: 'HARVEST_BATCH', id: lotCtx.harvestId },
              kind: 'PHOTO',
              title: 'Foto',
              key: mine.body.data.key,
            })
          ).status,
        ).toBe(404);
      });

      it('lectura de un lote CERTIFIED → 409 TRC_LOT_TERMINAL; registro anulado → 409', async () => {
        const log = await checked(
          'post',
          'cinti',
          `/v1/fermentation-tanks/${lotCtx.tankId}/logs`,
          201,
          {
            temperatureCelsius: 18,
            recordedAt: `${daysAgo(5)}T08:00:00Z`,
          },
        );
        const up = await upload('cinti', pdf());
        await prisma.fermentationLog.update({
          where: { id: log.body.data.id },
          data: { voidedAt: new Date() },
        });
        const voided = await checked('post', 'cinti', '/v1/attachments', 409, {
          target: { type: 'FERMENTATION_LOG', id: log.body.data.id },
          kind: 'PHOTO',
          title: 'Foto',
          key: up.body.data.key,
        });
        expect(voided.body.error.code).toBe('CONFLICT');
        await prisma.fermentationLog.update({
          where: { id: log.body.data.id },
          data: { voidedAt: null },
        });
        await prisma.lot.update({
          where: { id: lotCtx.lotId },
          data: { stage: 'CERTIFIED' },
        });
        const terminal = await checked(
          'post',
          'cinti',
          '/v1/attachments',
          409,
          {
            target: { type: 'FERMENTATION_LOG', id: log.body.data.id },
            kind: 'PHOTO',
            title: 'Foto',
            key: up.body.data.key,
          },
        );
        expect(terminal.body.error.code).toBe('TRC_LOT_TERMINAL');
      });
    });

    it('limpieza: solo borra lo subido con purpose y sin enlazar de más de 14 días', async () => {
      const ago = (days: number) => new Date(Date.now() - days * 24 * HOUR);
      const orphan = await upload('cinti', pdf(), '?purpose=record-attachment');
      const erp = await upload('cinti', pdf());
      const referenced = await upload(
        'cinti',
        pdf(),
        '?purpose=record-attachment',
      );
      const recent = await upload('cinti', pdf(), '?purpose=record-attachment');
      await prisma.uploadedFile.update({
        where: { key: orphan.body.data.key },
        data: { createdAt: ago(15) },
      });
      await prisma.uploadedFile.update({
        where: { key: erp.body.data.key },
        data: { createdAt: ago(100) },
      });
      await prisma.uploadedFile.update({
        where: { key: referenced.body.data.key },
        data: { createdAt: ago(20) },
      });
      // La key se usó como informe de un dictamen sin marcar el enlace
      await prisma.phytoDecision.updateMany({
        where: { harvestBatch: { wineryId: CINTI } },
        data: { inspectionReportKey: referenced.body.data.key },
      });

      const storage = app.get<ObjectStorage>(STORAGE_SERVICE);
      const task = new UploadsOrphanCleanupTask(
        prisma as unknown as PrismaService,
        app.get(ConfigService),
        storage,
      );
      const result = await task.run();
      expect(result.deleted).toBeGreaterThanOrEqual(1);

      expect(
        await prisma.uploadedFile.findUnique({
          where: { key: orphan.body.data.key },
        }),
      ).toBeNull();
      expect(await storage.exists(orphan.body.data.key)).toBe(false);
      expect(await storage.exists(erp.body.data.key)).toBe(true);
      expect(await storage.exists(recent.body.data.key)).toBe(true);
      const kept = await prisma.uploadedFile.findUniqueOrThrow({
        where: { key: referenced.body.data.key },
      });
      expect(kept.pendingLink).toBe(false);
      expect(kept.linkedAt).not.toBeNull();
      expect(await storage.exists(referenced.body.data.key)).toBe(true);
    });
  });
});
