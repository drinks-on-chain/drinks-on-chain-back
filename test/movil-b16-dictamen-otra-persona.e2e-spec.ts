import { execFileSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { AudienceEnum, MembershipRoleEnum, PrismaClient } from '@prisma/client';
import * as request from 'supertest';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/app.setup';
import { loadMockFixtures } from '../src/seed/fixtures';
import { mockId } from '../src/seed/ids';
import { runSeed } from '../src/seed/run-seed';
import { AccessTokenService } from '../src/modules/auth/sessions/access-token.service';
import { SessionsService } from '../src/modules/auth/sessions/sessions.service';
import { staffToken } from './helpers/staff-session';
import { loadOpenApiValidator } from './helpers/openapi-validator';

/**
 * App móvil · B-16: separación pesaje / dictamen, configurable por bodega
 * (`trazabilidad.fitosanitario.dictamenPorOtraPersona`).
 */
process.env.TRUST_PROXY = '1';
jest.setTimeout(240_000);

const run = `${Date.now()}${randomBytes(3).toString('hex')}`;
const schema = `movil_b16_e2e_${run}`;
const originalUrl = process.env.DATABASE_URL;
const SETTING = 'trazabilidad.fitosanitario.dictamenPorOtraPersona';

function urlWithSchema(url: string, name: string): string {
  const parsed = new URL(url);
  parsed.searchParams.set('schema', name);
  return parsed.toString();
}
const databaseUrl = urlWithSchema(process.env.DATABASE_URL ?? '', schema);
const CINTI = mockId('winery:cintiviejo');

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

type Res = request.Response;
type Who = 'mobile' | 'agronomist';

describe('App móvil · B-16 dictamen por otra persona (e2e)', () => {
  const openapi = loadOpenApiValidator();
  let prisma: PrismaClient;
  let app: INestApplication;
  let ipSeq = 1;
  const nextIp = () =>
    `10.244.${Math.floor(ipSeq / 200)}.${(ipSeq++ % 200) + 1}`;
  const http = () => request(app.getHttpServer());
  const tokens: Record<Who, string> = { mobile: '', agronomist: '' };
  let installationId: string;
  let terroirId: string;
  let agronomistMembershipId: string;

  function call(
    method: 'post' | 'get',
    who: Who,
    path: string,
    body?: object,
  ): Promise<Res> {
    const req = http()
      [method](path)
      .set('X-Forwarded-For', nextIp())
      .set('Authorization', `Bearer ${tokens[who]}`);
    if (who === 'mobile') req.set('X-Device-Id', installationId);
    return body ? req.send(body) : req;
  }

  /** Pesaje sin lote registrado por `who`. */
  async function weigh(who: Who): Promise<string> {
    const res = await call('post', who, '/v1/harvest-batches', {
      terroirId,
      intakeDate: daysAgo(1),
      grossWeightKg: 600,
      tareWeightKg: 100,
    });
    expect(res.status).toBe(201);
    return res.body.data.id as string;
  }

  function decide(who: Who, harvestId: string, body: object = {}) {
    return call(
      'post',
      who,
      `/v1/harvest-batches/${harvestId}/phyto-decisions`,
      {
        decision: 'APPROVED',
        ...body,
      },
    );
  }

  async function setSetting(value: boolean | null) {
    await prisma.settingOverride.deleteMany({
      where: { key: SETTING, wineryId: CINTI },
    });
    if (value !== null) {
      await prisma.settingOverride.create({
        data: { key: SETTING, wineryId: CINTI, value, reason: 'e2e B-16' },
      });
    }
  }

  async function pulledSettings(): Promise<Record<string, unknown>> {
    const res = await http()
      .get('/v1/sync/pull')
      .query({ limit: 1 })
      .set('X-Forwarded-For', nextIp())
      .set('Authorization', `Bearer ${tokens.mobile}`)
      .set('X-Device-Id', installationId);
    expect(res.status).toBe(200);
    openapi.expectResponse('get', '/v1/sync/pull', res);
    return res.body.data.catalogs.settings as Record<string, unknown>;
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

    const agronomist = await prisma.user.findUniqueOrThrow({
      where: { email: 'agronomo@cintiviejo.test' },
    });
    tokens.agronomist = await staffToken(app, {
      userId: agronomist.id,
      email: agronomist.email,
      organizationId: CINTI,
      organizationType: 'WINERY',
      role: MembershipRoleEnum.AGRONOMIST,
    });
    agronomistMembershipId = (
      await prisma.membership.findUniqueOrThrow({
        where: {
          userId_organizationId: {
            userId: agronomist.id,
            organizationId: CINTI,
          },
        },
      })
    ).id;
    // La dueña en la app, con su teléfono
    const owner = await prisma.user.findUniqueOrThrow({
      where: { email: 'admin@cintiviejo.test' },
    });
    installationId = randomUUID();
    const device = await prisma.device.create({
      data: { userId: owner.id, installationId, platform: 'ANDROID' },
    });
    const { session } = await app.get(SessionsService).create({
      userId: owner.id,
      audience: AudienceEnum.STAFF,
      activeOrganizationId: CINTI,
      client: { ip: '127.0.0.1', userAgent: 'e2e' },
      device: { id: device.id },
    });
    tokens.mobile = await app.get(AccessTokenService).sign({
      sub: owner.id,
      aud: 'STAFF',
      org: CINTI,
      orgType: 'WINERY',
      role: 'OWNER',
      sid: session.id,
    });
    terroirId = (
      await prisma.terroir.findFirstOrThrow({
        where: { wineryId: CINTI, isActive: true },
        orderBy: { createdAt: 'asc' },
      })
    ).id;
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

  describe('ajuste desactivado (por defecto)', () => {
    it('la descarga lleva el valor efectivo: false', async () => {
      await setSetting(null);
      expect((await pulledSettings())[SETTING]).toBe(false);
    });

    it('quien pesa puede dictaminar, como hoy', async () => {
      const harvestId = await weigh('agronomist');
      const res = await decide('agronomist', harvestId);
      expect(res.status).toBe(201);
      openapi.expectResponse(
        'post',
        '/v1/harvest-batches/{id}/phyto-decisions',
        res,
      );
    });
  });

  describe('ajuste activo en la bodega', () => {
    beforeAll(() => setSetting(true));
    afterAll(() => setSetting(null));

    it('la descarga lleva el valor efectivo: true', async () => {
      expect((await pulledSettings())[SETTING]).toBe(true);
    });

    it('la misma persona → 422 TRC_PHYTO_SELF_DECISION; otra persona → 201', async () => {
      const harvestId = await weigh('agronomist');
      const self = await decide('agronomist', harvestId, {
        decision: 'QUARANTINE',
        notes: 'Racimos con oídio',
      });
      expect(self.status).toBe(422);
      openapi.expectResponse(
        'post',
        '/v1/harvest-batches/{id}/phyto-decisions',
        self,
      );
      expect(self.body.error.code).toBe('TRC_PHYTO_SELF_DECISION');
      expect(self.body.error.details[0]).toMatchObject({
        code: 'TRC_PHYTO_SELF_DECISION',
        meta: { createdByMembershipId: agronomistMembershipId },
      });
      // Nada escrito
      await expect(
        prisma.phytoDecision.count({ where: { harvestBatchId: harvestId } }),
      ).resolves.toBe(0);

      const other = await decide('mobile', harvestId);
      expect(other.status).toBe(201);
      expect(other.body.data.phytosanitaryStatus).toBe('APPROVED');
    });

    it('envío en lote (B-11): la operación se rechaza con el mismo código', async () => {
      const harvestId = await weigh('mobile');
      const clientRecordId = randomUUID();
      const pushed = await http()
        .post('/v1/sync/push')
        .set('X-Forwarded-For', nextIp())
        .set('Authorization', `Bearer ${tokens.mobile}`)
        .set('X-Device-Id', installationId)
        .set('Idempotency-Key', randomUUID())
        .send({
          operations: [
            {
              clientRecordId,
              type: 'phytoDecision.create',
              parent: { type: 'HARVEST_BATCH', id: harvestId },
              body: { clientRecordId, decision: 'APPROVED' },
            },
          ],
        });
      expect(pushed.status).toBe(200);
      expect(pushed.body.data.results[0]).toMatchObject({
        status: 'REJECTED',
        httpStatus: 422,
        error: { code: 'TRC_PHYTO_SELF_DECISION' },
      });
    });

    it('pesaje sin autor (antiguo o migrado) → 201', async () => {
      const harvestId = await weigh('agronomist');
      await prisma.harvestBatch.update({
        where: { id: harvestId },
        data: { createdByMembershipId: null },
      });
      expect((await decide('agronomist', harvestId)).status).toBe(201);
    });

    it('sobre un dictamen final sigue saliendo TRC_PHYTO_DECISION_FINAL', async () => {
      const harvestId = await weigh('agronomist');
      expect((await decide('mobile', harvestId)).status).toBe(201);
      const again = await decide('agronomist', harvestId, {
        decision: 'QUARANTINE',
        notes: 'Revisión',
      });
      expect(again.status).toBe(409);
      expect(again.body.error.code).toBe('TRC_PHYTO_DECISION_FINAL');
    });

    it('único inspector activo → 201 con la anotación en la bitácora', async () => {
      const harvestId = await weigh('agronomist');
      const others = await prisma.membership.findMany({
        where: {
          organizationId: CINTI,
          status: 'ACTIVE',
          role: { in: ['OWNER', 'ENOLOGIST', 'AGRONOMIST'] },
          id: { not: agronomistMembershipId },
        },
        select: { id: true },
      });
      const ids = others.map((m) => m.id);
      expect(ids.length).toBeGreaterThan(0);
      await prisma.membership.updateMany({
        where: { id: { in: ids } },
        data: { status: 'BLOCKED' },
      });
      try {
        const res = await decide('agronomist', harvestId);
        expect(res.status).toBe(201);
      } finally {
        await prisma.membership.updateMany({
          where: { id: { in: ids } },
          data: { status: 'ACTIVE' },
        });
      }
      const event = await prisma.auditEvent.findFirstOrThrow({
        where: { action: 'PHYTO_DECIDED', resourceId: harvestId },
      });
      expect(event.after).toMatchObject({
        selfDecisionAllowed: 'SINGLE_INSPECTOR',
      });
    });

    it('otra persona no deja anotación', async () => {
      const harvestId = await weigh('agronomist');
      expect((await decide('mobile', harvestId)).status).toBe(201);
      const event = await prisma.auditEvent.findFirstOrThrow({
        where: { action: 'PHYTO_DECIDED', resourceId: harvestId },
      });
      expect(event.after).not.toHaveProperty('selfDecisionAllowed');
    });
  });

  describe('aviso de cuarentena sin resolver', () => {
    const HOURS = 'trazabilidad.fitosanitario.horasAvisoCuarentena';
    const hoursAgo = (n: number) =>
      new Date(Date.now() - n * 3_600_000).toISOString();

    async function panelRow(harvestId: string) {
      const res = await call('get', 'mobile', '/v1/traceability/dashboard');
      expect(res.status).toBe(200);
      openapi.expectResponse('get', '/v1/traceability/dashboard', res);
      const rows = res.body.data.pendingPhyto as { harvestBatchId: string }[];
      return rows.find((r) => r.harvestBatchId === harvestId);
    }

    afterAll(() =>
      prisma.settingOverride.deleteMany({
        where: { key: HOURS, wineryId: CINTI },
      }),
    );

    it('repetirla no reinicia el plazo; cada bodega fija el suyo; resolverla quita el aviso', async () => {
      expect((await pulledSettings())[HOURS]).toBe(24);
      const weighed = await call('post', 'mobile', '/v1/harvest-batches', {
        terroirId,
        intakeDate: daysAgo(4),
        grossWeightKg: 600,
        tareWeightKg: 100,
      });
      expect(weighed.status).toBe(201);
      const harvestId = weighed.body.data.id as string;
      expect(await panelRow(harvestId)).toMatchObject({
        quarantinedSince: null,
        quarantineOverdue: false,
      });
      const since = hoursAgo(30);
      for (const decidedAt of [since, hoursAgo(1)]) {
        const res = await decide('mobile', harvestId, {
          decision: 'QUARANTINE',
          notes: 'Sospecha de oídio',
          decidedAt,
        });
        expect(res.status).toBe(201);
      }
      expect(await panelRow(harvestId)).toMatchObject({
        status: 'QUARANTINE',
        quarantinedSince: since,
        quarantineHours: 30,
        quarantineOverdue: true,
      });
      const pulled = await call('get', 'mobile', '/v1/sync/pull?limit=1');
      openapi.expectResponse('get', '/v1/sync/pull', pulled);
      expect(pulled.body.data.alerts.pendingPhyto).toContainEqual({
        harvestBatchId: harvestId,
        quarantinedSince: since,
        quarantineOverdue: true,
      });

      await prisma.settingOverride.create({
        data: { key: HOURS, wineryId: CINTI, value: 48, reason: 'e2e D-6' },
      });
      expect(await panelRow(harvestId)).toMatchObject({
        quarantineHours: 30,
        quarantineOverdue: false,
      });

      const lifted = await decide('mobile', harvestId, {
        notes: 'Sin síntomas',
      });
      expect(lifted.status).toBe(201);
      expect(await panelRow(harvestId)).toBeUndefined();
    });
  });

  describe('cuarentena (D-6)', () => {
    const LIMIT = 'trazabilidad.fitosanitario.maxCuarentenasSeguidas';
    const quarantine = (n: number) => ({
      decision: 'QUARANTINE',
      notes: `Reinspección ${n}`,
    });

    afterAll(() =>
      prisma.settingOverride.deleteMany({
        where: { key: LIMIT, wineryId: CINTI },
      }),
    );

    it('la descarga lleva el tope (5 por defecto)', async () => {
      expect((await pulledSettings())[LIMIT]).toBe(5);
    });

    it('levantarla con APPROVED exige motivo', async () => {
      const harvestId = await weigh('mobile');
      expect((await decide('mobile', harvestId, quarantine(1))).status).toBe(
        201,
      );
      const bare = await decide('mobile', harvestId);
      expect(bare.status).toBe(422);
      expect(bare.body.error.code).toBe('VALIDATION_ERROR');
      expect(bare.body.error.details[0].field).toBe('notes');
      const lifted = await decide('mobile', harvestId, {
        notes: 'Segunda inspección sin síntomas',
      });
      expect(lifted.status).toBe(201);
      expect(lifted.body.data.phytosanitaryStatus).toBe('APPROVED');
    });

    it('cuarentenas seguidas hasta el tope; después, solo aprobar o rechazar', async () => {
      await prisma.settingOverride.create({
        data: { key: LIMIT, wineryId: CINTI, value: 2, reason: 'e2e D-6' },
      });
      const harvestId = await weigh('mobile');
      expect((await decide('mobile', harvestId, quarantine(1))).status).toBe(
        201,
      );
      expect((await decide('mobile', harvestId, quarantine(2))).status).toBe(
        201,
      );
      const third = await decide('mobile', harvestId, quarantine(3));
      expect(third.status).toBe(422);
      openapi.expectResponse(
        'post',
        '/v1/harvest-batches/{id}/phyto-decisions',
        third,
      );
      expect(third.body.error.code).toBe('TRC_PHYTO_QUARANTINE_LIMIT');
      expect(third.body.error.details[0]).toMatchObject({
        field: 'decision',
        expected: 2,
        actual: 3,
        meta: { limit: 2 },
      });
      const rejected = await decide('mobile', harvestId, {
        decision: 'REJECTED',
        notes: 'El oídio no remite',
      });
      expect(rejected.status).toBe(201);
    });
  });
});
