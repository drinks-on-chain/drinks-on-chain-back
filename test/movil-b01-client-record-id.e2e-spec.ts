import { execFileSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { MembershipRoleEnum, PrismaClient } from '@prisma/client';
import * as request from 'supertest';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/app.setup';
import { loadMockFixtures } from '../src/seed/fixtures';
import { mockId } from '../src/seed/ids';
import { runSeed } from '../src/seed/run-seed';
import {
  loadDossierData,
  sealLotDossier,
} from '../src/modules/lots/lot-dossier';
import { staffToken } from './helpers/staff-session';
import { loadOpenApiValidator } from './helpers/openapi-validator';

/**
 * App móvil · B-01: `clientRecordId` persistente y referencias por id del
 * cliente, sobre la semilla de demostración en un esquema propio. Los envíos
 * van **sin** `Idempotency-Key`: así la respuesta sale siempre de la base
 * (como un reenvío pasadas las 24 h de Redis).
 */
process.env.TRUST_PROXY = '1';
jest.setTimeout(240_000);

const run = `${Date.now()}${randomBytes(3).toString('hex')}`;
const schema = `movil_b01_e2e_${run}`;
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

type Res = request.Response;
type Method = 'get' | 'post';

describe('App móvil · B-01 clientRecordId persistente (e2e)', () => {
  const openapi = loadOpenApiValidator();
  let prisma: PrismaClient;
  let app: INestApplication;
  let ipSeq = 1;
  const nextIp = () =>
    `10.233.${Math.floor(Math.random() * 200)}.${(ipSeq++ % 250) + 1}`;
  const tokens = {
    cinti: '',
    cintiOperator: '',
    cintiAgronomist: '',
    altos: '',
  };
  type Who = keyof typeof tokens;
  const http = () => request(app.getHttpServer());
  const year = Number(daysAgo(30).slice(0, 4));

  function call(
    method: Method,
    who: Who,
    path: string,
    body?: object,
  ): Promise<Res> {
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

  /** Filas que un reenvío no debe tocar. */
  async function writeCounters(lotId: string) {
    const [audit, events, outbox, lot] = await Promise.all([
      prisma.auditEvent.count(),
      prisma.lotEvent.count({ where: { lotId } }),
      prisma.outboxEvent.count(),
      prisma.lot.findUniqueOrThrow({
        where: { id: lotId },
        select: { updatedAt: true },
      }),
    ]);
    return { audit, events, outbox, updatedAt: lot.updatedAt.toISOString() };
  }

  /** Lote con un pesaje aprobado y un tanque fermentando. */
  async function lotWithTank(tankCode: string) {
    const lot = await checked('post', 'cinti', '/v1/lots', 201, {
      name: `Lote B-01 ${tankCode}`,
      harvestYear: year,
    });
    const lotId = lot.body.data.id as string;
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
    process.env.PASSPORT_BASE_URL = 'https://pasaporte.e2e.test';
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
    delete process.env.PASSPORT_BASE_URL;
  });

  it('migración: los hijos de la semilla tienen la bodega de su padre', async () => {
    const rows = await prisma.$queryRaw<{ bad: bigint }[]>`
      SELECT
        (SELECT count(*) FROM fermentation_logs l JOIN fermentation_tanks t ON t.id = l.fermentation_tank_id WHERE l.winery_id <> t.winery_id)
      + (SELECT count(*) FROM enological_treatments e JOIN fermentation_tanks t ON t.id = e.fermentation_tank_id WHERE e.winery_id <> t.winery_id)
      + (SELECT count(*) FROM maturity_analyses m JOIN harvest_batches h ON h.id = m.harvest_batch_id WHERE m.winery_id <> h.winery_id)
      + (SELECT count(*) FROM phyto_decisions p JOIN harvest_batches h ON h.id = p.harvest_batch_id WHERE p.winery_id <> h.winery_id)
      AS bad`;
    expect(Number(rows[0].bad)).toBe(0);
  });

  it('R5: la huella de los expedientes cerrados de la semilla no cambia', async () => {
    const closed = await prisma.lotDossier.findMany({
      where: { status: 'CLOSED', hash: { not: null } },
    });
    for (const dossier of closed) {
      const data = await loadDossierData(prisma, dossier.lotId);
      const sealed = await sealLotDossier(prisma, data!, {
        closedAt: dossier.closedAt,
        closedByMembershipId: dossier.closedByMembershipId,
      });
      expect({ lot: dossier.lotId, hash: sealed.hash }).toEqual({
        lot: dossier.lotId,
        hash: dossier.hash,
      });
    }
  });

  describe('pesaje', () => {
    const clientRecordId = randomUUID();
    let body: Record<string, unknown>;
    let harvestId: string;

    it('alta del ERP sin clientRecordId: igual que hoy, con clientRecordId null', async () => {
      const res = await checked(
        'post',
        'cintiOperator',
        '/v1/harvest-batches',
        201,
        {
          terroirId: await terroirId(CINTI),
          intakeDate: daysAgo(3),
          grossWeightKg: 600,
          tareWeightKg: 100,
        },
      );
      expect(res.body.data.clientRecordId).toBeNull();
      expect(res.body.data).not.toHaveProperty('clientPayloadHash');
      expect(res.headers['idempotent-replayed']).toBeUndefined();
    });

    it('alta con clientRecordId → 201 y lo devuelve', async () => {
      body = {
        clientRecordId,
        terroirId: await terroirId(CINTI),
        intakeDate: daysAgo(2),
        grossWeightKg: 900,
        tareWeightKg: 100,
      };
      const res = await checked(
        'post',
        'cintiOperator',
        '/v1/harvest-batches',
        201,
        body,
      );
      harvestId = res.body.data.id as string;
      expect(res.body.data.clientRecordId).toBe(clientRecordId);
      expect(res.body.data).not.toHaveProperty('clientPayloadHash');
    });

    it('reenvío (sin Redis) → 201, mismo id, Idempotent-Replayed y sin escribir', async () => {
      const auditBefore = await prisma.auditEvent.count();
      const res = await checked(
        'post',
        'cintiOperator',
        '/v1/harvest-batches',
        201,
        body,
      );
      expect(res.body.data.id).toBe(harvestId);
      expect(res.headers['idempotent-replayed']).toBe('true');
      expect(await prisma.auditEvent.count()).toBe(auditBefore);
      expect(
        await prisma.harvestBatch.count({
          where: { wineryId: CINTI, clientRecordId },
        }),
      ).toBe(1);
    });

    it('mismo id con otro cuerpo → 409 CLIENT_RECORD_ID_REUSED con existingId', async () => {
      const res = await checked(
        'post',
        'cintiOperator',
        '/v1/harvest-batches',
        409,
        { ...body, grossWeightKg: 950 },
      );
      expect(res.body.error.code).toBe('CLIENT_RECORD_ID_REUSED');
      expect(res.body.error.details[0]).toMatchObject({
        field: 'clientRecordId',
        meta: { existingId: harvestId },
      });
    });

    it('el mismo id en otra bodega es otro registro (sin datos de la primera)', async () => {
      const res = await checked('post', 'altos', '/v1/harvest-batches', 201, {
        ...body,
        terroirId: await terroirId(ALTOS),
      });
      expect(res.body.data.id).not.toBe(harvestId);
      expect(res.body.data.wineryId).toBe(ALTOS);
      expect(res.headers['idempotent-replayed']).toBeUndefined();
    });

    it('madurez con :id = clientRecordId del pesaje; reenvío con el id del servidor → misma huella', async () => {
      const analysis = {
        clientRecordId: randomUUID(),
        brixDegrees: 23.1,
        ph: 3.4,
        acidityGl: 6.2,
        measuredAt: `${daysAgo(2)}T10:00:00Z`,
      };
      const first = await checked(
        'post',
        'cintiAgronomist',
        `/v1/harvest-batches/${clientRecordId}/maturity-analyses`,
        201,
        analysis,
      );
      expect(first.body.data.harvestBatchId).toBe(harvestId);
      expect(first.body.data.clientRecordId).toBe(analysis.clientRecordId);
      const again = await checked(
        'post',
        'cintiAgronomist',
        `/v1/harvest-batches/${harvestId}/maturity-analyses`,
        201,
        analysis,
      );
      expect(again.body.data.id).toBe(first.body.data.id);
      expect(again.headers['idempotent-replayed']).toBe('true');
      const row = await prisma.maturityAnalysis.findUniqueOrThrow({
        where: { id: first.body.data.id as string },
      });
      expect(row.wineryId).toBe(CINTI);
    });

    it('dictamen con :id = clientRecordId; el reenvío devuelve el pesaje', async () => {
      const decision = { clientRecordId: randomUUID(), decision: 'APPROVED' };
      const first = await checked(
        'post',
        'cintiAgronomist',
        `/v1/harvest-batches/${clientRecordId}/phyto-decisions`,
        201,
        decision,
      );
      expect(first.body.data.id).toBe(harvestId);
      expect(first.body.data.phytoDecisions.at(-1).clientRecordId).toBe(
        decision.clientRecordId,
      );
      // APPROVED es final: sin clientRecordId sería 409 TRC_PHYTO_DECISION_FINAL
      const again = await checked(
        'post',
        'cintiAgronomist',
        `/v1/harvest-batches/${clientRecordId}/phyto-decisions`,
        201,
        decision,
      );
      expect(again.headers['idempotent-replayed']).toBe('true');
      expect(again.body.data.id).toBe(harvestId);
    });

    it('altas simultáneas con el mismo id → una sola fila y el mismo id', async () => {
      const concurrent = {
        clientRecordId: randomUUID(),
        terroirId: await terroirId(CINTI),
        intakeDate: daysAgo(1),
        grossWeightKg: 700,
        tareWeightKg: 100,
      };
      const [a, b] = await Promise.all([
        call('post', 'cintiOperator', '/v1/harvest-batches', concurrent),
        call('post', 'cintiOperator', '/v1/harvest-batches', concurrent),
      ]);
      expect([a.status, b.status]).toEqual([201, 201]);
      expect(a.body.data.id).toBe(b.body.data.id);
      expect(
        await prisma.harvestBatch.count({
          where: { clientRecordId: concurrent.clientRecordId },
        }),
      ).toBe(1);
    });
  });

  describe('parcela y referencia desde el pesaje', () => {
    it('pesaje con terroirId = clientRecordId de una parcela nueva', async () => {
      const parcelClientId = randomUUID();
      const terroirBody = {
        clientRecordId: parcelClientId,
        parcelName: `Parcela móvil ${run}`,
        surfaceHectares: 1.5,
        altitudeMasl: 1900,
        rawMaterialType: 'uva',
        varietyName: 'Moscatel de Alejandría',
      };
      const terroir = await checked(
        'post',
        'cinti',
        '/v1/terroirs',
        201,
        terroirBody,
      );
      expect(terroir.body.data.clientRecordId).toBe(parcelClientId);
      const replay = await checked(
        'post',
        'cinti',
        '/v1/terroirs',
        201,
        terroirBody,
      );
      expect(replay.body.data.id).toBe(terroir.body.data.id);
      expect(replay.headers['idempotent-replayed']).toBe('true');

      const harvest = await checked(
        'post',
        'cintiOperator',
        '/v1/harvest-batches',
        201,
        {
          clientRecordId: randomUUID(),
          terroirId: parcelClientId,
          intakeDate: daysAgo(1),
          grossWeightKg: 500,
          tareWeightKg: 50,
        },
      );
      expect(harvest.body.data.terroirId).toBe(terroir.body.data.id);
    });
  });

  describe('lecturas, tratamientos y correcciones', () => {
    let ctx: { lotId: string; harvestId: string; tankId: string };
    let other: { tankId: string };
    const logBody = {
      clientRecordId: randomUUID(),
      temperatureCelsius: 19.5,
      recordedAt: `${daysAgo(5)}T08:00:00Z`,
    };
    let logId: string;

    beforeAll(async () => {
      ctx = await lotWithTank(`B01-${run.slice(-6)}`);
      other = await lotWithTank(`B01X-${run.slice(-6)}`);
    });

    it('lectura con clientRecordId: winery_id del tanque; reenvío sin escribir nada', async () => {
      const first = await checked(
        'post',
        'cinti',
        `/v1/fermentation-tanks/${ctx.tankId}/logs`,
        201,
        logBody,
      );
      logId = first.body.data.id as string;
      expect(first.body.data.clientRecordId).toBe(logBody.clientRecordId);
      expect(first.body.data).not.toHaveProperty('clientPayloadHash');
      const row = await prisma.fermentationLog.findUniqueOrThrow({
        where: { id: logId },
      });
      expect(row.wineryId).toBe(CINTI);

      const before = await writeCounters(ctx.lotId);
      const again = await checked(
        'post',
        'cinti',
        `/v1/fermentation-tanks/${ctx.tankId}/logs`,
        201,
        logBody,
      );
      expect(again.body.data.id).toBe(logId);
      expect(again.headers['idempotent-replayed']).toBe('true');
      expect(await writeCounters(ctx.lotId)).toEqual(before);
    });

    it('la misma lectura enviada a otro tanque → 409 CLIENT_RECORD_ID_REUSED', async () => {
      const res = await checked(
        'post',
        'cinti',
        `/v1/fermentation-tanks/${other.tankId}/logs`,
        409,
        logBody,
      );
      expect(res.body.error.code).toBe('CLIENT_RECORD_ID_REUSED');
    });

    it('tratamiento con clientRecordId y su reenvío', async () => {
      const treatment = {
        clientRecordId: randomUUID(),
        treatmentType: 'SO2_ADDITION',
        additiveName: 'Metabisulfito de potasio',
        dosageAppliedGPerHl: 5,
        regulatoryAuthCode: 'SENASAG-ADT-2026-001',
        appliedAt: `${daysAgo(5)}T09:00:00Z`,
      };
      const first = await checked(
        'post',
        'cinti',
        `/v1/fermentation-tanks/${ctx.tankId}/treatments`,
        201,
        treatment,
      );
      expect(first.body.data.clientRecordId).toBe(treatment.clientRecordId);
      const again = await checked(
        'post',
        'cinti',
        `/v1/fermentation-tanks/${ctx.tankId}/treatments`,
        201,
        treatment,
      );
      expect(again.body.data.id).toBe(first.body.data.id);
      expect(again.headers['idempotent-replayed']).toBe('true');
    });

    it('corrección con target.id = clientRecordId de la lectura, y su reenvío', async () => {
      const correction = {
        clientRecordId: randomUUID(),
        target: { type: 'FERMENTATION_LOG', id: logBody.clientRecordId },
        kind: 'AMEND',
        changes: { temperatureCelsius: 20 },
        reason: 'Termómetro mal calibrado en la toma de la mañana',
      };
      const first = await checked(
        'post',
        'cinti',
        `/v1/lots/${ctx.lotId}/corrections`,
        201,
        correction,
      );
      expect(first.body.data.target.id).toBe(logId);
      expect(first.body.data.clientRecordId).toBe(correction.clientRecordId);
      const again = await checked(
        'post',
        'cinti',
        `/v1/lots/${ctx.lotId}/corrections`,
        201,
        correction,
      );
      expect(again.body.data.id).toBe(first.body.data.id);
      expect(again.headers['idempotent-replayed']).toBe('true');
    });

    it('reenvío con el tanque CLEANED y el lote CERTIFIED → 201 con la lectura (no 409)', async () => {
      await prisma.fermentationTank.update({
        where: { id: ctx.tankId },
        data: { status: 'CLEANED' },
      });
      await prisma.lot.update({
        where: { id: ctx.lotId },
        data: { stage: 'CERTIFIED' },
      });
      const again = await checked(
        'post',
        'cinti',
        `/v1/fermentation-tanks/${ctx.tankId}/logs`,
        201,
        logBody,
      );
      expect(again.body.data.id).toBe(logId);
      // Una lectura nueva sí cumple las reglas de hoy
      const fresh = await call(
        'post',
        'cinti',
        `/v1/fermentation-tanks/${ctx.tankId}/logs`,
        { ...logBody, clientRecordId: randomUUID() },
      );
      expect(fresh.status).toBe(409);
    });

    it('la referencia de otra bodega sigue dando 404', async () => {
      const res = await call(
        'post',
        'altos',
        `/v1/fermentation-tanks/${other.tankId}/logs`,
        { ...logBody, clientRecordId: randomUUID() },
      );
      expect(res.status).toBe(404);
    });
  });
});
