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
import { staffToken } from './helpers/staff-session';

/**
 * App móvil · B-09 (límites de peticiones por persona), con límites bajos
 * para poder alcanzarlos: global 20/min, tope por IP 50/min, sync 5/min.
 */
process.env.TRUST_PROXY = '1';
jest.setTimeout(240_000);

const run = `${Date.now()}${randomBytes(3).toString('hex')}`;
const schema = `movil_b09_e2e_${run}`;
const originalUrl = process.env.DATABASE_URL;
const LIMITS = {
  RATE_LIMIT_GLOBAL_PER_MINUTE: '20',
  RATE_LIMIT_IP_CEILING_PER_MINUTE: '50',
  RATE_LIMIT_SYNC_PER_MINUTE: '5',
};

function urlWithSchema(url: string, name: string): string {
  const parsed = new URL(url);
  parsed.searchParams.set('schema', name);
  return parsed.toString();
}
const databaseUrl = urlWithSchema(process.env.DATABASE_URL ?? '', schema);
const CINTI = mockId('winery:cintiviejo');

/** Acceso con firma falsa y un `sub` cualquiera (el guard lo rechaza). */
function forgedToken(sub: string): string {
  const part = (o: object) =>
    Buffer.from(JSON.stringify(o)).toString('base64url');
  return `${part({ alg: 'HS256', typ: 'JWT' })}.${part({ sub, sid: randomUUID() })}.firma-falsa`;
}

describe('App móvil · B-09 límites por persona (e2e)', () => {
  let prisma: PrismaClient;
  let app: INestApplication;
  let ipSeq = 1;
  const freshIp = () => `10.237.${ipSeq++}.1`;
  const http = () => request(app.getHttpServer());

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
  const get = (path: string, ip: string, token?: string) => {
    const req = http().get(path).set('X-Forwarded-For', ip);
    return token ? req.set('Authorization', `Bearer ${token}`) : req;
  };
  async function burst(n: number, send: () => Promise<request.Response>) {
    const statuses: number[] = [];
    for (let i = 0; i < n; i++) statuses.push((await send()).status);
    return statuses;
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
    Object.assign(process.env, LIMITS);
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
    for (const key of Object.keys(LIMITS)) delete process.env[key];
  });

  it('dos personas desde la misma IP, 15 peticiones cada una → ninguna 429', async () => {
    const ip = freshIp();
    const owner = await tokenFor(
      'admin@cintiviejo.test',
      MembershipRoleEnum.OWNER,
    );
    const agronomist = await tokenFor(
      'agronomo@cintiviejo.test',
      MembershipRoleEnum.AGRONOMIST,
    );
    const statuses = [
      ...(await burst(15, () => get('/v1/terroirs', ip, owner))),
      ...(await burst(15, () => get('/v1/terroirs', ip, agronomist))),
    ];
    expect(statuses.every((s) => s === 200)).toBe(true);
  });

  it('una persona por encima de 20/min → 429 con Retry-After, aunque cambie de IP', async () => {
    const enologist = await tokenFor(
      'enologa@cintiviejo.test',
      MembershipRoleEnum.ENOLOGIST,
    );
    const statuses = await burst(20, () =>
      get('/v1/terroirs', freshIp(), enologist),
    );
    expect(statuses.every((s) => s === 200)).toBe(true);
    const over = await get('/v1/terroirs', freshIp(), enologist);
    expect(over.status).toBe(429);
    expect(Number(over.headers['retry-after'])).toBeGreaterThan(0);
  });

  it('anónimo desde una IP por encima de 20/min → 429 (como antes)', async () => {
    const ip = freshIp();
    const statuses = await burst(21, () => get('/v1/public/wineries', ip));
    expect(statuses.slice(0, 20).every((s) => s === 200)).toBe(true);
    expect(statuses[20]).toBe(429);
  });

  it('sub inventados: 401 de autenticación, y el tope por IP corta a los 50', async () => {
    const ip = freshIp();
    const subs = Array.from({ length: 10 }, () => randomUUID());
    const statuses: number[] = [];
    for (let i = 0; i < 51; i++) {
      statuses.push(
        (await get('/v1/terroirs', ip, forgedToken(subs[i % 10]))).status,
      );
    }
    expect(statuses.slice(0, 50).every((s) => s === 401)).toBe(true);
    expect(statuses[50]).toBe(429);
  });

  it('descarga: 5/min por persona en /v1/sync/*', async () => {
    const operator = await tokenFor(
      'operario@cintiviejo.test',
      MembershipRoleEnum.OPERATOR,
    );
    const statuses = await burst(6, () =>
      get('/v1/sync/pull?limit=1', freshIp(), operator),
    );
    expect(statuses.slice(0, 5).every((s) => s === 200)).toBe(true);
    expect(statuses[5]).toBe(429);
  });
});
