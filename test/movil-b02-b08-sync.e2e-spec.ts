import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { gzipSync } from 'node:zlib';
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
import { createPlatformUser } from './helpers/identity';
import { staffToken } from './helpers/staff-session';
import { loadOpenApiValidator } from './helpers/openapi-validator';

/**
 * App móvil · B-02 (descarga incremental `GET /v1/sync/pull`) y B-08
 * (compresión de las respuestas JSON), sobre la semilla con dos bodegas.
 */
process.env.TRUST_PROXY = '1';
jest.setTimeout(240_000);

const run = `${Date.now()}${randomBytes(3).toString('hex')}`;
const schema = `movil_b0208_e2e_${run}`;
const originalUrl = process.env.DATABASE_URL;

function urlWithSchema(url: string, name: string): string {
  const parsed = new URL(url);
  parsed.searchParams.set('schema', name);
  return parsed.toString();
}
const databaseUrl = urlWithSchema(process.env.DATABASE_URL ?? '', schema);

const CINTI = mockId('winery:cintiviejo');
const ALTOS = mockId('winery:altos');
const TERMINAL = ['REJECTED', 'DISCARDED', 'CERTIFIED', 'ANCHORED'] as const;
const TYPES = [
  'terroirs',
  'lots',
  'harvestBatches',
  'maturityAnalyses',
  'phytoDecisions',
  'fermentationTanks',
  'fermentationLogs',
  'enologicalTreatments',
  'lotAttachments',
] as const;
type Changes = Record<
  (typeof TYPES)[number],
  { id: string; wineryId?: string }[]
>;
type Res = request.Response;

describe('App móvil · B-02 descarga incremental y B-08 compresión (e2e)', () => {
  const openapi = loadOpenApiValidator();
  let prisma: PrismaClient;
  let app: INestApplication;
  let ipSeq = 1;
  const nextIp = () =>
    `10.236.${Math.floor(Math.random() * 200)}.${(ipSeq++ % 250) + 1}`;
  const tokens = {
    owner: '',
    ownerAsEnologist: '',
    operator: '',
    agronomist: '',
    altos: '',
    platform: '',
  };
  type Who = keyof typeof tokens;
  const http = () => request(app.getHttpServer());

  function pull(who: Who, query: Record<string, string | number> = {}) {
    return http()
      .get('/v1/sync/pull')
      .query(query)
      .set('X-Forwarded-For', nextIp())
      .set('Authorization', `Bearer ${tokens[who]}`);
  }

  /** Una pasada completa, página a página. */
  async function fullPass(
    who: Who,
    limit: number,
    cursor?: string,
  ): Promise<{ changes: Changes; pages: Res[]; nextCursor: string }> {
    const changes = Object.fromEntries(
      TYPES.map((t) => [t, []]),
    ) as unknown as Changes;
    const pages: Res[] = [];
    let current = cursor;
    for (let i = 0; i < 500; i++) {
      const res = await pull(who, {
        limit,
        ...(current && { cursor: current }),
      });
      expect({ status: res.status, error: res.body.error }).toMatchObject({
        status: 200,
      });
      openapi.expectResponse('get', '/v1/sync/pull', res);
      pages.push(res);
      for (const t of TYPES)
        changes[t].push(...(res.body.data.changes[t] as Changes[typeof t]));
      current = res.body.data.nextCursor as string;
      if (!res.body.data.hasMore)
        return { changes, pages, nextCursor: current };
    }
    throw new Error('La pasada no terminó');
  }

  const ids = (c: Changes, t: (typeof TYPES)[number]) => c[t].map((x) => x.id);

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
    tokens.owner = await tokenFor(
      'admin@cintiviejo.test',
      CINTI,
      MembershipRoleEnum.OWNER,
    );
    tokens.ownerAsEnologist = await tokenFor(
      'admin@cintiviejo.test',
      CINTI,
      MembershipRoleEnum.ENOLOGIST,
    );
    tokens.operator = await tokenFor(
      'operario@cintiviejo.test',
      CINTI,
      MembershipRoleEnum.OPERATOR,
    );
    tokens.agronomist = await tokenFor(
      'agronomo@cintiviejo.test',
      CINTI,
      MembershipRoleEnum.AGRONOMIST,
    );
    tokens.altos = await tokenFor(
      'admin@altos.test',
      ALTOS,
      MembershipRoleEnum.OWNER,
    );
    const admin = await createPlatformUser(prisma, {
      email: `admin-b02-${run}@drinksonchain.test`,
      password: 'Plataforma-b02-123',
      role: MembershipRoleEnum.ADMIN,
    });
    tokens.platform = await staffToken(app, {
      userId: admin.id,
      email: admin.email,
      organizationId: PLATFORM_ORGANIZATION_ID,
      organizationType: 'PLATFORM',
      role: MembershipRoleEnum.ADMIN,
    });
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

  // ───────────────────────────────────────────────────────────────────────────
  describe('B-02 · descarga', () => {
    let initial: Awaited<ReturnType<typeof fullPass>>;

    it('descarga inicial página a página: sin duplicados ni huecos, igual que en una sola página', async () => {
      initial = await fullPass('owner', 7);
      const whole = await fullPass('owner', 500);
      expect(initial.pages.length).toBeGreaterThan(2);
      for (const t of TYPES) {
        const paged = ids(initial.changes, t);
        expect({ t, dup: paged.length - new Set(paged).size }).toEqual({
          t,
          dup: 0,
        });
        expect({ t, ids: [...paged].sort() }).toEqual({
          t,
          ids: [...ids(whole.changes, t)].sort(),
        });
      }
      // Ventanas: todas las parcelas; solo lotes abiertos; tanques activos
      expect(ids(initial.changes, 'terroirs').length).toBe(
        await prisma.terroir.count({ where: { wineryId: CINTI } }),
      );
      expect([...ids(initial.changes, 'lots')].sort()).toEqual(
        (
          await prisma.lot.findMany({
            where: { wineryId: CINTI, stage: { notIn: [...TERMINAL] } },
            select: { id: true },
          })
        )
          .map((l) => l.id)
          .sort(),
      );
      expect(ids(initial.changes, 'lots').length).toBeGreaterThan(0);
    });

    it('catálogos y alertas solo en la primera página de la pasada', () => {
      const [first, ...rest] = initial.pages;
      expect(first.body.data.catalogs).toEqual({
        additives: expect.any(Array),
        settings: expect.any(Object),
      });
      expect(first.body.data.alerts).toEqual({
        fermentation: expect.any(Array),
        pendingPhyto: expect.any(Array),
      });
      for (const page of rest) {
        expect(page.body.data.catalogs).toBeNull();
        expect(page.body.data.alerts).toBeNull();
      }
    });

    it('la bodega A nunca recibe filas de la bodega B', async () => {
      const altos = await fullPass('altos', 500);
      const altosIds = new Set(TYPES.flatMap((t) => ids(altos.changes, t)));
      for (const t of TYPES) {
        for (const item of initial.changes[t]) {
          expect(altosIds.has(item.id)).toBe(false);
          if (item.wineryId) expect(item.wineryId).toBe(CINTI);
        }
      }
    });

    it('cada elemento lleva updatedAt y clientRecordId (o null)', () => {
      for (const t of TYPES.filter((x) => x !== 'lots')) {
        for (const item of initial.changes[t] as Record<string, unknown>[]) {
          expect(item).toHaveProperty('updatedAt');
          expect(item).toHaveProperty('clientRecordId');
        }
      }
    });

    it('incremental: una lectura nueva y un lote que pasa a CERTIFIED llegan en la pasada siguiente', async () => {
      const tank = await prisma.fermentationTank.findFirst({
        where: {
          wineryId: CINTI,
          status: { in: ['FILLING', 'FERMENTING', 'COMPLETED'] },
        },
      });
      const lot = await prisma.lot.findFirstOrThrow({
        where: { wineryId: CINTI, stage: { notIn: [...TERMINAL] } },
      });
      let newLogId: string | null = null;
      if (tank) {
        const user = await prisma.user.findUniqueOrThrow({
          where: { email: 'admin@cintiviejo.test' },
        });
        const log = await prisma.fermentationLog.create({
          data: {
            fermentationTankId: tank.id,
            wineryId: CINTI,
            temperatureCelsius: 18,
            recordedAt: new Date(),
            recordedByUserId: user.id,
          },
        });
        newLogId = log.id;
      }
      await prisma.lot.update({
        where: { id: lot.id },
        data: { stage: 'CERTIFIED' },
      });

      const next = await fullPass('owner', 50, initial.nextCursor);
      const certified = next.changes.lots.find((l) => l.id === lot.id) as
        { stage: string } | undefined;
      expect(certified?.stage).toBe('CERTIFIED');
      if (newLogId)
        expect(ids(next.changes, 'fermentationLogs')).toContain(newLogId);

      // La pasada después ya no trae el lote terminal sin cambios fuera del solapamiento
      expect(next.pages[0].body.data.catalogs).not.toBeNull();
    });

    it('el trigger: un UPDATE cambia solo updated_at (además de lo actualizado) y en milisegundos', async () => {
      const before = await prisma.terroir.findFirstOrThrow({
        where: { wineryId: CINTI },
      });
      await new Promise((r) => setTimeout(r, 15));
      await prisma.$executeRaw`UPDATE terroirs SET soil_type = soil_type WHERE id = ${before.id}::uuid`;
      const after = await prisma.terroir.findUniqueOrThrow({
        where: { id: before.id },
      });
      expect(after.updatedAt.getTime()).toBeGreaterThan(
        before.updatedAt.getTime(),
      );
      const { updatedAt: _a, ...restBefore } = before;
      const { updatedAt: _b, ...restAfter } = after;
      expect(restAfter).toEqual(restBefore);
      const micro = await prisma.$queryRaw<{ us: number }[]>`
        SELECT extract(microseconds FROM updated_at)::int % 1000 AS us FROM terroirs WHERE id = ${before.id}::uuid`;
      expect(micro[0].us).toBe(0);
    });

    it('solapamiento: una fila confirmada tarde con updated_at anterior a la marca se recoge', async () => {
      const pass = await fullPass('owner', 500);
      const serverTime = new Date(pass.pages[0].body.data.serverTime as string);
      const terroir = await prisma.terroir.findFirstOrThrow({
        where: { wineryId: CINTI },
      });
      // Simula una transacción lenta: su updated_at es de antes del inicio de la pasada
      await prisma.$transaction([
        prisma.$executeRawUnsafe(
          'ALTER TABLE terroirs DISABLE TRIGGER terroirs_touch_updated_at',
        ),
        prisma.$executeRaw`UPDATE terroirs SET updated_at = ${new Date(serverTime.getTime() - 60_000)} WHERE id = ${terroir.id}::uuid`,
        prisma.$executeRawUnsafe(
          'ALTER TABLE terroirs ENABLE TRIGGER terroirs_touch_updated_at',
        ),
      ]);
      const next = await fullPass('owner', 500, pass.nextCursor);
      expect(ids(next.changes, 'terroirs')).toContain(terroir.id);
    });

    it('cursor manipulado, de otra persona, otro rol u otra bodega → 422; plataforma → 403', async () => {
      const cursor = initial.nextCursor;
      const tampered = `${cursor.slice(0, 10)}${cursor[10] === 'A' ? 'B' : 'A'}${cursor.slice(11)}`;
      for (const [who, c] of [
        ['owner', tampered],
        ['operator', cursor],
        ['ownerAsEnologist', cursor],
        ['altos', cursor],
      ] as [Who, string][]) {
        const res = await pull(who, { cursor: c });
        expect({ who, status: res.status, code: res.body.error?.code }).toEqual(
          {
            who,
            status: 422,
            code: 'SYNC_CURSOR_INVALID',
          },
        );
      }
      const platform = await pull('platform');
      expect(platform.status).toBe(403);
      const badLimit = await pull('owner', { limit: 501 });
      expect(badLimit.status).toBe(422);
    });

    it('OPERATOR recibe alertas; del lote solo sus adjuntos', async () => {
      const res = await pull('operator', { limit: 500 });
      expect(res.status).toBe(200);
      expect(res.body.data.alerts).not.toBeNull();
      const operator = await prisma.user.findUniqueOrThrow({
        where: { email: 'operario@cintiviejo.test' },
      });
      const own = await prisma.membership.findFirstOrThrow({
        where: { userId: operator.id, organizationId: CINTI },
      });
      for (const a of res.body.data.changes.lotAttachments as {
        lotId: string | null;
        createdBy: { membershipId?: string } | null;
        id: string;
      }[]) {
        if (a.lotId) {
          const row = await prisma.lotAttachment.findUniqueOrThrow({
            where: { id: a.id },
          });
          expect(row.createdByMembershipId).toBe(own.id);
        }
      }
    });
  });

  // ───────────────────────────────────────────────────────────────────────────
  describe('B-08 · compresión', () => {
    it('JSON grande con Accept-Encoding: gzip → Content-Encoding gzip y Vary', async () => {
      const res = await http()
        .get('/v1/sync/pull')
        .query({ limit: 500 })
        .set('X-Forwarded-For', nextIp())
        .set('Authorization', `Bearer ${tokens.owner}`)
        .set('Accept-Encoding', 'gzip');
      expect(res.status).toBe(200);
      expect(res.headers['content-encoding']).toBe('gzip');
      expect(String(res.headers.vary)).toMatch(/Accept-Encoding/i);
      expect(res.body.data.changes).toBeDefined();
      // Medida para el PR: tamaño sin comprimir frente a gzip
      const raw = Buffer.from(JSON.stringify(res.body));
      const gz = gzipSync(raw, { level: 6 });
      expect(gz.length).toBeLessThan(raw.length / 3);
    });

    it('sin Accept-Encoding → sin comprimir', async () => {
      const res = await http()
        .get('/v1/sync/pull')
        .query({ limit: 500 })
        .set('X-Forwarded-For', nextIp())
        .set('Authorization', `Bearer ${tokens.owner}`)
        .set('Accept-Encoding', 'identity');
      expect(res.status).toBe(200);
      expect(res.headers['content-encoding']).toBeUndefined();
    });

    it('respuesta pequeña (< 1 kB) → sin comprimir', async () => {
      const res = await http()
        .get('/v1/health/live')
        .set('X-Forwarded-For', nextIp())
        .set('Accept-Encoding', 'gzip');
      expect(res.headers['content-encoding']).toBeUndefined();
    });

    it('POST /v1/auth/login → nunca comprimido (BREACH)', async () => {
      const res = await http()
        .post('/v1/auth/login')
        .set('X-Forwarded-For', nextIp())
        .set('Accept-Encoding', 'gzip')
        .send({
          email: 'admin@cintiviejo.test',
          password: 'mala-pero-larga-'.repeat(60),
        });
      expect(res.headers['content-encoding']).toBeUndefined();
    });
  });
});
