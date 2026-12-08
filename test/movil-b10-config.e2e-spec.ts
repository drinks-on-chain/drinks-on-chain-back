import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { MembershipRoleEnum, PrismaClient } from '@prisma/client';
import * as request from 'supertest';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/app.setup';
import { loadMockFixtures } from '../src/seed/fixtures';
import { mockId } from '../src/seed/ids';
import { runSeed } from '../src/seed/run-seed';
import { staffToken } from './helpers/staff-session';
import { loadOpenApiValidator } from './helpers/openapi-validator';

/** App móvil · B-10: configuración remota y versión mínima. */
process.env.TRUST_PROXY = '1';
jest.setTimeout(240_000);

const run = `${Date.now()}${randomBytes(3).toString('hex')}`;
const schema = `movil_b10_e2e_${run}`;
const originalUrl = process.env.DATABASE_URL;
const ENV = {
  MOBILE_MIN_SUPPORTED_VERSION: '1.2.0',
  MOBILE_LATEST_VERSION: '1.4.1',
  MOBILE_UPDATE_URL_ANDROID: 'https://play.example/doc',
  MOBILE_PHOTO_MAX_EDGE_PX: '2048',
  RATE_LIMIT_MOBILE_CONFIG_PER_MINUTE: '3',
};

function urlWithSchema(url: string, name: string): string {
  const parsed = new URL(url);
  parsed.searchParams.set('schema', name);
  return parsed.toString();
}
const databaseUrl = urlWithSchema(process.env.DATABASE_URL ?? '', schema);
const CINTI = mockId('winery:cintiviejo');

describe('App móvil · B-10 configuración remota (e2e)', () => {
  const openapi = loadOpenApiValidator();
  let prisma: PrismaClient;
  let app: INestApplication;
  let ipSeq = 1;
  const freshIp = () => `10.238.${ipSeq++}.1`;
  const http = () => request(app.getHttpServer());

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
    Object.assign(process.env, ENV);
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
    for (const key of Object.keys(ENV)) delete process.env[key];
  });

  it('sin sesión → 200 con los valores del entorno y Cache-Control', async () => {
    const res = await http()
      .get('/v1/mobile/config')
      .set('X-Forwarded-For', freshIp());
    expect(res.status).toBe(200);
    openapi.expectResponse('get', '/v1/mobile/config', res);
    expect(res.headers['cache-control']).toBe('public, max-age=300');
    expect(res.body.data).toEqual({
      minSupportedVersion: '1.2.0',
      latestVersion: '1.4.1',
      updateUrls: { android: 'https://play.example/doc', ios: null },
      maxOfflineDays: 7,
      photo: { maxEdgePx: 2048, jpegQuality: 80, wifiOnlyDefault: true },
      sync: {
        harvestWindowDays: 60,
        readingsWindowDays: 14,
        staleDataWarningHours: 24,
      },
      clockSkewWarningMinutes: 5,
    });
  });

  it('límite propio por IP (aquí 3/min) → 429', async () => {
    const ip = freshIp();
    const statuses: number[] = [];
    for (let i = 0; i < 4; i++) {
      statuses.push(
        (await http().get('/v1/mobile/config').set('X-Forwarded-For', ip))
          .status,
      );
    }
    expect(statuses).toEqual([200, 200, 200, 429]);
  });

  it('con X-App-Version por debajo de la mínima, un alta sigue dando 201', async () => {
    const user = await prisma.user.findUniqueOrThrow({
      where: { email: 'admin@cintiviejo.test' },
    });
    const token = await staffToken(app, {
      userId: user.id,
      email: user.email,
      organizationId: CINTI,
      organizationType: 'WINERY',
      role: MembershipRoleEnum.OWNER,
    });
    const res = await http()
      .post('/v1/terroirs')
      .set('X-Forwarded-For', freshIp())
      .set('Authorization', `Bearer ${token}`)
      .set('X-App-Version', '0.9.0+3')
      .send({
        parcelName: `Parcela B-10 ${run}`,
        surfaceHectares: 1,
        altitudeMasl: 1800,
        rawMaterialType: 'uva',
        varietyName: 'Moscatel de Alejandría',
      });
    expect(res.status).toBe(201);
  });
});
