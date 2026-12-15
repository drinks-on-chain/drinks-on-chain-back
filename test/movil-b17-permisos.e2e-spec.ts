import { execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { MembershipRoleEnum, PrismaClient } from '@prisma/client';
import * as request from 'supertest';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/app.setup';
import { loadMockFixtures } from '../src/seed/fixtures';
import { mockId } from '../src/seed/ids';
import { runSeed } from '../src/seed/run-seed';
import { ERP_PERMISSIONS } from '../src/shared/permissions/erp-permissions';
import { loadOpenApiValidator } from './helpers/openapi-validator';
import { staffToken } from './helpers/staff-session';

/** App móvil · B-17: matriz de permisos publicada. */
process.env.TRUST_PROXY = '1';
jest.setTimeout(240_000);

const PATH = '/v1/meta/permissions';
const run = `${Date.now()}${randomBytes(3).toString('hex')}`;
const schema = `movil_b17_e2e_${run}`;
const originalUrl = process.env.DATABASE_URL;

function urlWithSchema(url: string, name: string): string {
  const parsed = new URL(url);
  parsed.searchParams.set('schema', name);
  return parsed.toString();
}
const databaseUrl = urlWithSchema(process.env.DATABASE_URL ?? '', schema);

describe('App móvil · B-17 matriz de permisos (e2e)', () => {
  const openapi = loadOpenApiValidator();
  let prisma: PrismaClient;
  let app: INestApplication;
  let owner: string;
  let otherWinery: string;

  const get = (token?: string) => {
    const req = request(app.getHttpServer())
      .get(PATH)
      .set('X-Forwarded-For', '10.239.1.1');
    return token ? req.set('Authorization', `Bearer ${token}`) : req;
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
    const tokenOf = async (email: string, winery: string) => {
      const user = await prisma.user.findUniqueOrThrow({ where: { email } });
      return staffToken(app, {
        userId: user.id,
        email,
        organizationId: mockId(`winery:${winery}`),
        organizationType: 'WINERY',
        role: MembershipRoleEnum.OWNER,
      });
    };
    owner = await tokenOf('admin@cintiviejo.test', 'cintiviejo');
    otherWinery = await tokenOf('admin@altos.test', 'altos');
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

  it('200 con la matriz, su huella como versión y ETag', async () => {
    const res = await get(owner);
    expect(res.status).toBe(200);
    openapi.expectResponse('get', PATH, res);
    const { version, actions } = res.body.data;
    expect(actions).toEqual(ERP_PERMISSIONS);
    expect(version).toBe(
      createHash('sha256').update(JSON.stringify(actions)).digest('hex'),
    );
    expect(res.headers.etag).toBe(`"${version}"`);
    expect(res.headers['cache-control']).toBe('private, max-age=300');
  });

  it('la misma respuesta para otra persona de otra bodega', async () => {
    const [a, b] = [await get(owner), await get(otherWinery)];
    expect(b.status).toBe(200);
    expect(b.body.data).toEqual(a.body.data);
    expect(b.headers.etag).toBe(a.headers.etag);
  });

  it('If-None-Match: 304 sin cuerpo si coincide, 200 si no', async () => {
    const { etag } = (await get(owner)).headers;
    const same = await get(owner).set('If-None-Match', etag);
    expect(same.status).toBe(304);
    expect(same.text).toBe('');
    expect(same.headers.etag).toBe(etag);
    const other = await get(owner).set('If-None-Match', '"otra"');
    expect(other.status).toBe(200);
  });

  it('sin sesión → 401', async () => {
    expect((await get()).status).toBe(401);
  });
});
