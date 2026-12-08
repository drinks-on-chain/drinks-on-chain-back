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
import { PLATFORM_ORGANIZATION_ID } from '../src/modules/organizations/organization.constants';
import { FermentationService } from '../src/modules/traceability/services/fermentation.service';
import { TerroirsService } from '../src/modules/terroirs/terroirs.service';
import { createPlatformUser } from './helpers/identity';
import { staffToken } from './helpers/staff-session';
import { loadOpenApiValidator } from './helpers/openapi-validator';

/**
 * App móvil · B-11: envío en lote `POST /v1/sync/push`. El presupuesto de
 * tiempo se baja a 1 s para poder agotarlo con un servicio lento simulado.
 */
process.env.TRUST_PROXY = '1';
jest.setTimeout(240_000);

const run = `${Date.now()}${randomBytes(3).toString('hex')}`;
const schema = `movil_b11_e2e_${run}`;
const originalUrl = process.env.DATABASE_URL;
const BUDGET_MS = 1000;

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
type Res = request.Response;
type Who = 'owner' | 'operator' | 'agronomist' | 'platform';
interface Result {
  clientRecordId: string;
  status: string;
  httpStatus: number | null;
  resource: { id: string } | null;
  error: { code: string; message: string; details: unknown } | null;
  dependsOn: string | null;
}

describe('App móvil · B-11 envío en lote (e2e)', () => {
  const openapi = loadOpenApiValidator();
  let prisma: PrismaClient;
  let app: INestApplication;
  let ipSeq = 1;
  const nextIp = () =>
    `10.239.${Math.floor(ipSeq / 200)}.${(ipSeq++ % 200) + 1}`;
  const tokens: Record<Who, string> = {
    owner: '',
    operator: '',
    agronomist: '',
    platform: '',
  };
  const http = () => request(app.getHttpServer());
  const year = Number(daysAgo(30).slice(0, 4));
  let terroirId: string;
  let tankId: string;
  let lotId: string;

  function call(
    method: 'post' | 'get',
    who: Who,
    path: string,
    body?: object,
    key?: string,
  ): Promise<Res> {
    const req = http()
      [method](path)
      .set('X-Forwarded-For', nextIp())
      .set('Authorization', `Bearer ${tokens[who]}`);
    if (key) req.set('Idempotency-Key', key);
    return body ? req.send(body) : req;
  }
  async function push(who: Who, operations: object[], key = randomUUID()) {
    const res = await call('post', who, '/v1/sync/push', { operations }, key);
    expect({ status: res.status, error: res.body.error }).toMatchObject({
      status: 200,
    });
    openapi.expectResponse('post', '/v1/sync/push', res);
    return res.body.data.results as Result[];
  }

  async function tokenFor(email: string, role: MembershipRoleEnum) {
    const user = await prisma.user.findUniqueOrThrow({ where: { email } });
    return staffToken(app, {
      userId: user.id,
      email,
      organizationId: CINTI,
      organizationType: 'WINERY',
      role,
    });
  }

  const logOp = (extra: object = {}) => {
    const clientRecordId = randomUUID();
    return {
      clientRecordId,
      type: 'fermentationLog.create',
      parent: { type: 'FERMENTATION_TANK', id: tankId },
      body: {
        clientRecordId,
        temperatureCelsius: 19.5,
        recordedAt: `${daysAgo(5)}T08:00:00Z`,
      },
      ...extra,
    };
  };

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
    process.env.SYNC_PUSH_BUDGET_MS = String(BUDGET_MS);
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
    tokens.owner = await tokenFor(
      'admin@cintiviejo.test',
      MembershipRoleEnum.OWNER,
    );
    tokens.operator = await tokenFor(
      'operario@cintiviejo.test',
      MembershipRoleEnum.OPERATOR,
    );
    tokens.agronomist = await tokenFor(
      'agronomo@cintiviejo.test',
      MembershipRoleEnum.AGRONOMIST,
    );
    const admin = await createPlatformUser(prisma, {
      email: `admin-b11-${run}@drinksonchain.test`,
      password: 'Plataforma-b11-123',
      role: MembershipRoleEnum.ADMIN,
    });
    tokens.platform = await staffToken(app, {
      userId: admin.id,
      email: admin.email,
      organizationId: PLATFORM_ORGANIZATION_ID,
      organizationType: 'PLATFORM',
      role: MembershipRoleEnum.ADMIN,
    });

    terroirId = (
      await prisma.terroir.findFirstOrThrow({
        where: { wineryId: CINTI },
        orderBy: { createdAt: 'asc' },
      })
    ).id;
    // Lote con un pesaje aprobado y un tanque fermentando
    const lot = await call('post', 'owner', '/v1/lots', {
      name: `Lote B-11 ${run}`,
      harvestYear: year,
    });
    if (lot.status !== 201) throw new Error(JSON.stringify(lot.body));
    lotId = lot.body.data.id as string;
    const harvest = await call('post', 'owner', '/v1/harvest-batches', {
      lotId,
      terroirId,
      intakeDate: daysAgo(10),
      grossWeightKg: 1100,
      tareWeightKg: 100,
    });
    await call(
      'post',
      'owner',
      `/v1/harvest-batches/${harvest.body.data.id}/phyto-decisions`,
      { decision: 'APPROVED' },
    );
    const tank = await call('post', 'owner', '/v1/fermentation-tanks', {
      inputs: [{ harvestBatchId: harvest.body.data.id }],
      tankCode: `B11-${run.slice(-6)}`,
      volumeFilledLiters: 700,
      startFermentation: true,
      startDate: `${daysAgo(9)}T14:00:00Z`,
    });
    expect(tank.status).toBe(201);
    tankId = tank.body.data.id as string;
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
    delete process.env.SYNC_PUSH_BUDGET_MS;
  });

  it('lote mixto: aceptado, rechazado, dependiente omitido y reenvío (B-01)', async () => {
    const accepted = logOp();
    const badHarvestId = randomUUID();
    const badHarvest = {
      clientRecordId: badHarvestId,
      type: 'harvestBatch.create',
      body: {
        clientRecordId: badHarvestId,
        terroirId,
        intakeDate: daysAgo(2),
        grossWeightKg: 100,
        tareWeightKg: 200,
      },
    };
    const dependent = {
      clientRecordId: randomUUID(),
      type: 'maturityAnalysis.create',
      parent: { type: 'HARVEST_BATCH', id: badHarvestId },
      dependsOn: [badHarvestId],
      body: {
        brixDegrees: 22,
        ph: 3.4,
        acidityGl: 6,
        measuredAt: `${daysAgo(2)}T09:00:00Z`,
      },
    };
    const results = await push('operator', [
      accepted,
      badHarvest,
      dependent,
      accepted,
    ]);
    expect(results.map((r) => r.status)).toEqual([
      'ACCEPTED',
      'REJECTED',
      'SKIPPED_DEPENDENCY',
      'ACCEPTED',
    ]);
    expect(results[0]).toMatchObject({ httpStatus: 201, error: null });
    expect(results[1]).toMatchObject({
      httpStatus: 422,
      error: { code: 'VALIDATION_ERROR' },
    });
    expect(results[2].dependsOn).toBe(badHarvestId);
    expect(results[3].resource?.id).toBe(results[0].resource?.id);
    // Sin efectos del rechazado ni del omitido
    expect(
      await prisma.harvestBatch.count({
        where: { clientRecordId: badHarvestId },
      }),
    ).toBe(0);
    expect(
      await prisma.maturityAnalysis.count({
        where: { clientRecordId: dependent.clientRecordId },
      }),
    ).toBe(0);
    // Bitácora como la del endpoint individual
    expect(
      await prisma.auditEvent.count({
        where: {
          action: 'FERMENTATION_LOG_ADDED',
          resourceId: results[0].resource?.id,
        },
      }),
    ).toBe(1);
  });

  it('parcela → pesaje → madurez por clientRecordId; el mismo lote con otra clave → los mismos ids', async () => {
    const parcelId = randomUUID();
    const harvestId = randomUUID();
    const operations = [
      {
        clientRecordId: parcelId,
        type: 'terroir.create',
        body: {
          clientRecordId: parcelId,
          parcelName: `Parcela push ${run}`,
          surfaceHectares: 1,
          altitudeMasl: 1900,
          rawMaterialType: 'uva',
          varietyName: 'Moscatel de Alejandría',
        },
      },
      {
        clientRecordId: harvestId,
        type: 'harvestBatch.create',
        dependsOn: [parcelId],
        body: {
          terroirId: parcelId,
          intakeDate: daysAgo(1),
          grossWeightKg: 500,
          tareWeightKg: 50,
        },
      },
      {
        clientRecordId: randomUUID(),
        type: 'maturityAnalysis.create',
        parent: { type: 'HARVEST_BATCH', id: harvestId },
        dependsOn: [harvestId],
        body: {
          brixDegrees: 23,
          ph: 3.5,
          acidityGl: 6.1,
          measuredAt: `${daysAgo(1)}T10:00:00Z`,
        },
      },
    ];
    const first = await push('owner', operations);
    expect(first.map((r) => r.status)).toEqual([
      'ACCEPTED',
      'ACCEPTED',
      'ACCEPTED',
    ]);
    const again = await push('owner', operations);
    expect(again.map((r) => r.resource?.id)).toEqual(
      first.map((r) => r.resource?.id),
    );
    expect(
      await prisma.harvestBatch.count({ where: { clientRecordId: harvestId } }),
    ).toBe(1);
  });

  it('sin permiso → REJECTED 403 sin afectar a las demás; plataforma → TRC_PLATFORM_READ_ONLY', async () => {
    const treatmentId = randomUUID();
    const results = await push('operator', [
      {
        clientRecordId: treatmentId,
        type: 'enologicalTreatment.create',
        parent: { type: 'FERMENTATION_TANK', id: tankId },
        body: {
          treatmentType: 'SO2_ADDITION',
          additiveName: 'Metabisulfito',
          dosageAppliedGPerHl: 5,
          regulatoryAuthCode: 'SENASAG-1',
          appliedAt: `${daysAgo(4)}T09:00:00Z`,
        },
      },
      logOp(),
    ]);
    expect(results[0]).toMatchObject({
      status: 'REJECTED',
      httpStatus: 403,
      error: { code: 'AUTH_INSUFFICIENT_PERMISSIONS' },
    });
    expect(results[1].status).toBe('ACCEPTED');

    const platform = await call(
      'post',
      'platform',
      `/v1/sync/push?wineryId=${CINTI}`,
      { operations: [logOp()] },
    );
    expect(platform.status).toBe(200);
    expect(platform.body.data.results[0]).toMatchObject({
      status: 'REJECTED',
      httpStatus: 403,
      error: { code: 'TRC_PLATFORM_READ_ONLY' },
    });
  });

  it('paridad: la misma entrada da el mismo estado, código y detalles que el endpoint individual', async () => {
    const harvest = await prisma.harvestBatch.findFirstOrThrow({
      where: { wineryId: CINTI },
    });
    const cases: {
      type: string;
      path: string;
      parent?: object;
      body: Record<string, unknown>;
    }[] = [
      {
        type: 'harvestBatch.create',
        path: '/v1/harvest-batches',
        body: {
          terroirId,
          intakeDate: daysAgo(1),
          grossWeightKg: 10,
          tareWeightKg: 20,
        },
      },
      {
        type: 'fermentationLog.create',
        path: `/v1/fermentation-tanks/${tankId}/logs`,
        parent: { type: 'FERMENTATION_TANK', id: tankId },
        body: {
          temperatureCelsius: 19,
          recordedAt: `${daysAgo(1)}T08:00:00Z`,
          sobra: 1,
        },
      },
      {
        type: 'fermentationLog.create',
        path: `/v1/fermentation-tanks/${tankId}/logs`,
        parent: { type: 'FERMENTATION_TANK', id: tankId },
        body: {
          temperatureCelsius: 19,
          recordedAt: `${daysAgo(30)}T08:00:00Z`,
        },
      },
      {
        type: 'terroir.create',
        path: '/v1/terroirs',
        body: { parcelName: 'Sin datos' },
      },
      {
        type: 'phytoDecision.create',
        path: `/v1/harvest-batches/${harvest.id}/phyto-decisions`,
        parent: { type: 'HARVEST_BATCH', id: harvest.id },
        body: { decision: 'REJECTED' },
      },
      {
        type: 'lotCorrection.create',
        path: `/v1/lots/${lotId}/corrections`,
        parent: { type: 'LOT', id: lotId },
        body: {
          target: { type: 'FERMENTATION_TANK', id: tankId },
          kind: 'AMEND',
          changes: { campoQueNoExiste: 1 },
          reason: 'Prueba de paridad del envío en lote',
        },
      },
      {
        type: 'attachment.create',
        path: '/v1/attachments',
        body: {
          target: { type: 'HARVEST_BATCH', id: harvest.id },
          kind: 'SCALE_TICKET',
          title: 'Ticket',
          key: `org/${CINTI}/no-existe.jpg`,
        },
      },
      {
        type: 'terroirCorrection.create',
        path: `/v1/terroirs/${terroirId}/corrections`,
        parent: { type: 'TERROIR', id: terroirId },
        body: {
          changes: { altitudeMasl: -5 },
          reason: 'Prueba de paridad del envío',
        },
      },
    ];
    for (const c of cases) {
      const single = await call('post', 'owner', c.path, c.body);
      const id = randomUUID();
      const [viaPush] = await push('owner', [
        {
          clientRecordId: id,
          type: c.type,
          ...(c.parent && { parent: c.parent }),
          body: c.body,
        },
      ]);
      expect({ type: c.type, single: single.status }).toMatchObject({
        type: c.type,
        single: expect.any(Number),
      });
      expect(single.status).toBeGreaterThanOrEqual(400);
      expect({
        type: c.type,
        status: viaPush.httpStatus,
        code: viaPush.error?.code,
        details: viaPush.error?.details,
      }).toEqual({
        type: c.type,
        status: single.status,
        code: single.body.error.code,
        details: single.body.error.details,
      });
    }
  });

  it('clientRecordId de la operación distinto del del cuerpo, o padre equivocado → REJECTED 422', async () => {
    const op = logOp();
    const results = await push('owner', [
      { ...op, body: { ...op.body, clientRecordId: randomUUID() } },
      { ...logOp(), parent: { type: 'HARVEST_BATCH', id: tankId } },
    ]);
    expect(results[0]).toMatchObject({
      status: 'REJECTED',
      httpStatus: 422,
      error: {
        code: 'VALIDATION_ERROR',
        details: [{ field: 'clientRecordId' }],
      },
    });
    expect(results[1]).toMatchObject({
      status: 'REJECTED',
      error: { details: [{ field: 'parent.type' }] },
    });
  });

  it('error inesperado → RETRYABLE y las siguientes se procesan', async () => {
    const terroirs = app.get(TerroirsService);
    const spy = jest
      .spyOn(terroirs, 'create')
      .mockRejectedValueOnce(new Error('base ocupada'));
    const id = randomUUID();
    const results = await push('owner', [
      {
        clientRecordId: id,
        type: 'terroir.create',
        body: {
          parcelName: `Parcela fallo ${run}`,
          surfaceHectares: 1,
          altitudeMasl: 1500,
          rawMaterialType: 'uva',
          varietyName: 'Malbec',
        },
      },
      logOp(),
    ]);
    spy.mockRestore();
    expect(results[0]).toMatchObject({
      status: 'RETRYABLE',
      httpStatus: 500,
      error: null,
    });
    expect(results[1].status).toBe('ACCEPTED');
  });

  it('presupuesto agotado (servicio lento) → NOT_PROCESSED en las que no empezaron', async () => {
    const fermentation = app.get(FermentationService);
    const original = fermentation.addLog.bind(fermentation);
    const spy = jest
      .spyOn(fermentation, 'addLog')
      .mockImplementationOnce(async (...args) => {
        await new Promise((r) => setTimeout(r, BUDGET_MS + 200));
        return original(...args);
      });
    const results = await push('owner', [logOp(), logOp(), logOp()]);
    spy.mockRestore();
    expect(results.map((r) => r.status)).toEqual([
      'ACCEPTED',
      'NOT_PROCESSED',
      'NOT_PROCESSED',
    ]);
  });

  it('26 operaciones o un cuerpo de más de 256 kB → 422 de la petición entera', async () => {
    const many = await call('post', 'owner', '/v1/sync/push', {
      operations: Array.from({ length: 26 }, () => logOp()),
    });
    expect(many.status).toBe(422);
    expect(many.body.error.code).toBe('VALIDATION_ERROR');
    const big = await call('post', 'owner', '/v1/sync/push', {
      operations: [logOp({ body: { relleno: 'x'.repeat(300_000) } })],
    });
    expect(big.status).toBe(422);
    expect(big.body.error.code).toBe('VALIDATION_ERROR');
    // Entre 100 kB (límite global) y 256 kB sí entra
    const medium = await call('post', 'owner', '/v1/sync/push', {
      operations: [logOp({ body: { relleno: 'x'.repeat(150_000) } })],
    });
    expect(medium.status).toBe(200);
    expect(medium.body.data.results[0]).toMatchObject({
      status: 'REJECTED',
      httpStatus: 422,
    });
  });
});
