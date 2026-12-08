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
import { createPlatformUser } from './helpers/identity';
import { loadOpenApiValidator } from './helpers/openapi-validator';

/**
 * App móvil · B-04 (sesión nativa: refresco en el cuerpo) y B-05
 * (dispositivos: registro, `X-Device-Id`, latido, revocación y borrado
 * remoto), sobre la semilla en un esquema propio. Comprueba también que la
 * web (cookie `doc_rt`) responde exactamente como antes.
 */
process.env.TRUST_PROXY = '1';
jest.setTimeout(240_000);

const run = `${Date.now()}${randomBytes(3).toString('hex')}`;
const schema = `movil_b0405_e2e_${run}`;
const originalUrl = process.env.DATABASE_URL;
const password = `demo-${randomBytes(8).toString('hex')}`;

function urlWithSchema(url: string, name: string): string {
  const parsed = new URL(url);
  parsed.searchParams.set('schema', name);
  return parsed.toString();
}
const databaseUrl = urlWithSchema(process.env.DATABASE_URL ?? '', schema);

const CINTI = mockId('winery:cintiviejo');
const ALTOS = mockId('winery:altos');

type Res = request.Response;

interface MobileSession {
  access: string;
  refresh: string;
  installationId: string;
  deviceId: string;
}

describe('App móvil · B-04 sesión nativa y B-05 dispositivos (e2e)', () => {
  const openapi = loadOpenApiValidator();
  let prisma: PrismaClient;
  let app: INestApplication;
  let ipSeq = 1;
  const nextIp = () =>
    `10.234.${Math.floor(Math.random() * 200)}.${(ipSeq++ % 250) + 1}`;
  const http = () => request(app.getHttpServer());

  const deviceBody = (installationId: string) => ({
    installationId,
    platform: 'ANDROID',
    model: 'SM-A145M',
    osVersion: '14',
    appVersion: '1.0.0+12',
    name: 'Teléfono báscula',
  });

  function login(email: string, extra: object = {}): Promise<Res> {
    return http()
      .post('/v1/auth/login')
      .set('X-Forwarded-For', nextIp())
      .send({ email, password, ...extra });
  }

  async function mobileLogin(
    email: string,
    installationId: string = randomUUID(),
  ): Promise<MobileSession> {
    const res = await login(email, { device: deviceBody(installationId) });
    expect({ status: res.status, error: res.body.error }).toMatchObject({
      status: 200,
    });
    openapi.expectResponse('post', '/v1/auth/login', res);
    const user = await prisma.user.findUniqueOrThrow({ where: { email } });
    const device = await prisma.device.findUniqueOrThrow({
      where: {
        userId_installationId: { userId: user.id, installationId },
      },
    });
    return {
      access: res.body.data.tokens.accessToken as string,
      refresh: res.body.data.tokens.refreshToken as string,
      installationId,
      deviceId: device.id,
    };
  }

  /** Petición de la app: bearer + `X-Device-Id`. */
  function app_(
    method: 'get' | 'post',
    path: string,
    s: Pick<MobileSession, 'access' | 'installationId'>,
    body?: object,
  ) {
    const req = http()
      [method](path)
      .set('X-Forwarded-For', nextIp())
      .set('Authorization', `Bearer ${s.access}`)
      .set('X-Device-Id', s.installationId);
    return body ? req.send(body) : req;
  }

  function refreshWithBody(refreshToken: unknown): Promise<Res> {
    return http()
      .post('/v1/auth/refresh')
      .set('X-Forwarded-For', nextIp())
      .send({ refreshToken });
  }

  const cookieOf = (res: Res): string | null => {
    const raw = res.headers['set-cookie'] as unknown as string[] | undefined;
    const cookie = raw?.find((c) => c.startsWith('doc_rt='));
    return cookie ? cookie.split(';')[0] : null;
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
        demo: { password, totpSecret: null },
        bcryptRounds: 4,
        mfaKeys: { jwtSecret: null, mfaEncryptionKey: null },
      },
      undefined,
      loadMockFixtures(),
    );
    // El operario de Cintiviejo también trabaja en Altos (dos bodegas, un teléfono)
    const operario = await prisma.user.findUniqueOrThrow({
      where: { email: 'operario@cintiviejo.test' },
    });
    await prisma.membership.create({
      data: {
        userId: operario.id,
        organizationId: ALTOS,
        role: MembershipRoleEnum.OPERATOR,
      },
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
  describe('B-04 · login, renovación y cambio de bodega', () => {
    let web: { access: string; cookie: string };
    let mobile: MobileSession;

    it('login web (sin device): cookie doc_rt y sin refresco en el cuerpo, como siempre', async () => {
      const res = await login('admin@cintiviejo.test');
      expect(res.status).toBe(200);
      openapi.expectResponse('post', '/v1/auth/login', res);
      expect(res.body.data.tokens).not.toHaveProperty('refreshToken');
      expect(res.body.data.tokens).not.toHaveProperty('refreshExpiresAt');
      const cookie = cookieOf(res);
      expect(cookie).toBeTruthy();
      web = {
        access: res.body.data.tokens.accessToken as string,
        cookie: cookie!,
      };
      const session = await prisma.session.findFirstOrThrow({
        where: { user: { email: 'admin@cintiviejo.test' } },
        orderBy: { createdAt: 'desc' },
      });
      expect(session.clientType).toBe('WEB');
      expect(session.deviceId).toBeNull();
    });

    it('login con device: sin Set-Cookie, refresco en el cuerpo, sesión MOBILE de 7 días y dispositivo registrado', async () => {
      const installationId = randomUUID();
      const res = await login('operario@cintiviejo.test', {
        device: deviceBody(installationId),
      });
      expect(res.status).toBe(200);
      openapi.expectResponse('post', '/v1/auth/login', res);
      expect(cookieOf(res)).toBeNull();
      expect(res.body.data.tokens.refreshToken).toEqual(expect.any(String));
      expect(res.body.data.activeOrganizationId).toBe(CINTI);
      const expires = new Date(res.body.data.tokens.refreshExpiresAt as string);
      const days = (expires.getTime() - Date.now()) / 86_400_000;
      expect(days).toBeGreaterThan(6.9);
      expect(days).toBeLessThanOrEqual(7);

      const device = await prisma.device.findFirstOrThrow({
        where: { installationId },
      });
      const session = await prisma.session.findFirstOrThrow({
        where: { deviceId: device.id },
      });
      expect(session.clientType).toBe('MOBILE');
      mobile = {
        access: res.body.data.tokens.accessToken as string,
        refresh: res.body.data.tokens.refreshToken as string,
        installationId,
        deviceId: device.id,
      };

      const registered = await prisma.auditEvent.findMany({
        where: { action: 'DEVICE_REGISTERED', resourceId: device.id },
      });
      expect(registered).toHaveLength(1);
      const loginEvent = await prisma.auditEvent.findFirstOrThrow({
        where: { action: 'AUTH_LOGIN_SUCCEEDED', sourceDeviceId: device.id },
      });
      expect(loginEvent.after).toMatchObject({
        clientType: 'MOBILE',
        deviceId: device.id,
      });
      // El refresco nunca llega a la bitácora
      const leaked = await prisma.$queryRaw<{ n: bigint }[]>`
        SELECT count(*) AS n FROM audit_events
        WHERE "after"::text LIKE ${`%${mobile.refresh}%`}
           OR "before"::text LIKE ${`%${mobile.refresh}%`}`;
      expect(Number(leaked[0].n)).toBe(0);
    });

    it('otro login de la misma persona e instalación reutiliza el dispositivo; otra persona crea otro', async () => {
      await mobileLogin('operario@cintiviejo.test', mobile.installationId);
      await mobileLogin('agronomo@cintiviejo.test', mobile.installationId);
      expect(
        await prisma.device.count({
          where: { installationId: mobile.installationId },
        }),
      ).toBe(2);
      expect(
        await prisma.auditEvent.count({
          where: { action: 'DEVICE_REGISTERED', resourceId: mobile.deviceId },
        }),
      ).toBe(1);
    });

    it('renovación con el cuerpo → par nuevo; el viejo dentro de la gracia → el mismo par', async () => {
      const first = await refreshWithBody(mobile.refresh);
      expect(first.status).toBe(200);
      openapi.expectResponse('post', '/v1/auth/refresh', first);
      expect(cookieOf(first)).toBeNull();
      const next = first.body.data.tokens.refreshToken as string;
      expect(next).not.toBe(mobile.refresh);
      const again = await refreshWithBody(mobile.refresh);
      expect(again.status).toBe(200);
      expect(again.body.data.tokens.refreshToken).toBe(next);
      mobile = {
        ...mobile,
        access: first.body.data.tokens.accessToken as string,
        refresh: next,
      };
    });

    it('fuera de la gracia, el refresco viejo revoca la sesión (AUTH_REFRESH_REUSED)', async () => {
      const s = await mobileLogin('operario@cintiviejo.test');
      const rotated = await refreshWithBody(s.refresh);
      expect(rotated.status).toBe(200);
      const sid = s.refresh.split('.')[0];
      await prisma.session.update({
        where: { id: sid },
        data: { rotatedAt: new Date(Date.now() - 60_000) },
      });
      const reused = await refreshWithBody(s.refresh);
      expect(reused.status).toBe(401);
      expect(reused.body.error.code).toBe('AUTH_REFRESH_REUSED');
    });

    it('el refresco de una sesión web en el cuerpo → 401 AUTH_REFRESH_INVALID', async () => {
      const webRefresh = decodeURIComponent(web.cookie.split('=')[1]);
      const res = await refreshWithBody(webRefresh);
      expect(res.status).toBe(401);
      expect(res.body.error.code).toBe('AUTH_REFRESH_INVALID');
    });

    it('cookie y cuerpo a la vez → gana la cookie (respuesta web)', async () => {
      const res = await http()
        .post('/v1/auth/refresh')
        .set('X-Forwarded-For', nextIp())
        .set('Cookie', web.cookie)
        .send({ refreshToken: mobile.refresh });
      expect(res.status).toBe(200);
      expect(res.body.data.tokens).not.toHaveProperty('refreshToken');
      const cookie = cookieOf(res);
      expect(cookie).toBeTruthy();
      web = { ...web, cookie: cookie! };
    });

    it('el ERP renueva con la cookie y cuerpo {} como siempre', async () => {
      const res = await http()
        .post('/v1/auth/refresh')
        .set('X-Forwarded-For', nextIp())
        .set('Cookie', web.cookie)
        .send({});
      expect(res.status).toBe(200);
      expect(res.body.data.tokens).not.toHaveProperty('refreshToken');
      web = {
        access: res.body.data.tokens.accessToken as string,
        cookie: cookieOf(res)!,
      };
    });

    it('ni cookie ni cuerpo → 401 AUTH_REFRESH_INVALID', async () => {
      const res = await refreshWithBody(undefined);
      expect(res.status).toBe(401);
      expect(res.body.error.code).toBe('AUTH_REFRESH_INVALID');
    });

    it('consumidor con device → 403 (tras validar la contraseña), sin sesión', async () => {
      const email = `consumidor-${run}@e2e.test`;
      const signup = await http()
        .post('/v1/auth/signup')
        .set('X-Forwarded-For', nextIp())
        .send({ email, password: 'Consumidor-123!x', fullName: 'Consumidora' });
      expect(signup.status).toBe(201);
      const before = await prisma.session.count({ where: { user: { email } } });
      const res = await http()
        .post('/v1/auth/login')
        .set('X-Forwarded-For', nextIp())
        .send({
          email,
          password: 'Consumidor-123!x',
          device: deviceBody(randomUUID()),
        });
      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe('AUTH_INSUFFICIENT_PERMISSIONS');
      expect(await prisma.session.count({ where: { user: { email } } })).toBe(
        before,
      );
      // Contraseña mala → 401 como siempre (no revela que la cuenta existe)
      const wrong = await http()
        .post('/v1/auth/login')
        .set('X-Forwarded-For', nextIp())
        .send({ email, password: 'mala', device: deviceBody(randomUUID()) });
      expect(wrong.status).toBe(401);
    });

    it('personal de plataforma con device → 403 sin reto MFA', async () => {
      const email = `plataforma-${run}@drinksonchain.test`;
      await createPlatformUser(prisma, {
        email,
        password: 'Plataforma-b04-123',
        role: MembershipRoleEnum.ADMIN,
      });
      const res = await http()
        .post('/v1/auth/login')
        .set('X-Forwarded-For', nextIp())
        .send({
          email,
          password: 'Plataforma-b04-123',
          device: deviceBody(randomUUID()),
        });
      expect(res.status).toBe(403);
      expect(res.body.data).toBeUndefined();
      expect(
        await prisma.mfaChallenge.count({ where: { user: { email } } }),
      ).toBe(0);
    });

    it('switch-organization móvil con el refresco en el cuerpo → par nuevo sin cookie', async () => {
      const s = await mobileLogin('operario@cintiviejo.test');
      const res = await app_('post', '/v1/auth/switch-organization', s, {
        organizationId: ALTOS,
        refreshToken: s.refresh,
      });
      expect(res.status).toBe(200);
      openapi.expectResponse('post', '/v1/auth/switch-organization', res);
      expect(cookieOf(res)).toBeNull();
      expect(res.body.data.activeOrganizationId).toBe(ALTOS);
      expect(res.body.data.tokens.refreshToken).toEqual(expect.any(String));
    });

    it('switch-organization web con refreshToken en el cuerpo y sin cookie → 422 como antes de B-04 (R3)', async () => {
      const webRefresh = decodeURIComponent(web.cookie.split('=')[1]);
      const res = await http()
        .post('/v1/auth/switch-organization')
        .set('X-Forwarded-For', nextIp())
        .set('Authorization', `Bearer ${web.access}`)
        .send({ organizationId: CINTI, refreshToken: webRefresh });
      expect(res.status).toBe(422);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
      expect(res.body.error.details[0].field).toBe('refreshToken');
    });

    it('sesión móvil caducada → AUTH_SESSION_EXPIRED', async () => {
      const s = await mobileLogin('operario@cintiviejo.test');
      await prisma.session.update({
        where: { id: s.refresh.split('.')[0] },
        data: { expiresAt: new Date(Date.now() - 1000) },
      });
      const res = await refreshWithBody(s.refresh);
      expect(res.status).toBe(401);
      expect(res.body.error.code).toBe('AUTH_SESSION_EXPIRED');
    });
  });

  // ───────────────────────────────────────────────────────────────────────────
  describe('B-05 · dispositivos', () => {
    let operario: MobileSession;
    let owner: string;
    let enologist: string;

    beforeAll(async () => {
      // El cambio de bodega de B-04 dejó Altos como última usada
      await prisma.user.update({
        where: { email: 'operario@cintiviejo.test' },
        data: { lastOrganizationId: CINTI },
      });
      operario = await mobileLogin('operario@cintiviejo.test');
      owner = (await login('admin@cintiviejo.test')).body.data.tokens
        .accessToken as string;
      enologist = (await login('enologa@cintiviejo.test')).body.data.tokens
        .accessToken as string;
    });

    const web = (method: 'get' | 'post', path: string, token: string) =>
      http()
        [method](path)
        .set('X-Forwarded-For', nextIp())
        .set('Authorization', `Bearer ${token}`);

    it('X-Device-Id ausente o distinto → 401 AUTH_TOKEN_INVALID; correcto → 200', async () => {
      const missing = await http()
        .get('/v1/account/devices')
        .set('X-Forwarded-For', nextIp())
        .set('Authorization', `Bearer ${operario.access}`);
      expect(missing.status).toBe(401);
      expect(missing.body.error.code).toBe('AUTH_TOKEN_INVALID');
      const wrong = await app_('get', '/v1/account/devices', {
        ...operario,
        installationId: randomUUID(),
      });
      expect(wrong.status).toBe(401);
      expect(wrong.body.error.code).toBe('AUTH_TOKEN_INVALID');
      const ok = await app_('get', '/v1/account/devices', operario);
      expect(ok.status).toBe(200);
      openapi.expectResponse('get', '/v1/account/devices', ok);
      expect(ok.body.data.items.map((d: { id: string }) => d.id)).toContain(
        operario.deviceId,
      );
    });

    it('una sesión web ignora X-Device-Id', async () => {
      const res = await web('get', '/v1/account/devices', owner).set(
        'X-Device-Id',
        randomUUID(),
      );
      expect(res.status).toBe(200);
    });

    it('latido: web → 403; móvil reemplaza el resumen (sin duplicar «sin lote») y descarta lotes ajenos', async () => {
      const webBeat = await web(
        'post',
        '/v1/devices/current/heartbeat',
        owner,
      ).send({
        pending: [],
      });
      expect(webBeat.status).toBe(403);

      const cintiLot = await prisma.lot.findFirstOrThrow({
        where: { wineryId: CINTI },
        select: { id: true },
      });
      const altosLot = await prisma.lot.findFirstOrThrow({
        where: { wineryId: ALTOS },
        select: { id: true },
      });
      const body = {
        appVersion: '1.0.1+13',
        clockOffsetMs: -1500,
        pending: [
          { lotId: null, count: 2, oldestPendingAt: '2026-11-29T10:00:00Z' },
          {
            lotId: cintiLot.id,
            count: 3,
            oldestPendingAt: '2026-11-28T10:00:00Z',
          },
          {
            lotId: altosLot.id,
            count: 9,
            oldestPendingAt: '2026-11-27T10:00:00Z',
          },
        ],
      };
      for (let i = 0; i < 2; i++) {
        const res = await app_(
          'post',
          '/v1/devices/current/heartbeat',
          operario,
          body,
        );
        expect(res.status).toBe(200);
        openapi.expectResponse('post', '/v1/devices/current/heartbeat', res);
        expect(res.body.data).toEqual({
          wipe: false,
          minSupportedVersion: '1.0.0',
          maxOfflineDays: 7,
        });
      }
      const rows = await prisma.devicePendingSummary.findMany({
        where: { deviceId: operario.deviceId },
      });
      expect(rows).toHaveLength(2);
      expect(rows.every((r) => r.wineryId === CINTI)).toBe(true);
      const device = await prisma.device.findUniqueOrThrow({
        where: { id: operario.deviceId },
      });
      expect(device.appVersion).toBe('1.0.1+13');
      expect(device.clockOffsetMs).toBe(-1500);

      const team = await web('get', '/v1/team/devices', owner);
      expect(team.status).toBe(200);
      openapi.expectResponse('get', '/v1/team/devices', team);
      const mine = team.body.data.items.find(
        (d: { id: string }) => d.id === operario.deviceId,
      );
      expect(mine.pending).toHaveLength(2);
      expect(mine.revocation).toBeNull();
    });

    it('la bitácora guarda sourceDeviceId en un alta móvil; null en una del ERP', async () => {
      const terroir = await prisma.terroir.findFirstOrThrow({
        where: { wineryId: CINTI },
      });
      const body = {
        terroirId: terroir.id,
        // Ayer en La Paz: la fecha UTC de hoy puede ser «mañana» allí
        intakeDate: new Date(Date.now() - 36 * 3_600_000)
          .toISOString()
          .slice(0, 10),
        grossWeightKg: 300,
        tareWeightKg: 20,
      };
      const fromApp = await app_('post', '/v1/harvest-batches', operario, body);
      expect(fromApp.status).toBe(201);
      const appEvent = await prisma.auditEvent.findFirstOrThrow({
        where: {
          action: 'HARVEST_BATCH_CREATED',
          resourceId: fromApp.body.data.id,
        },
      });
      expect(appEvent.sourceDeviceId).toBe(operario.deviceId);

      const fromErp = await web('post', '/v1/harvest-batches', owner).send(
        body,
      );
      expect(fromErp.status).toBe(201);
      const erpEvent = await prisma.auditEvent.findFirstOrThrow({
        where: {
          action: 'HARVEST_BATCH_CREATED',
          resourceId: fromErp.body.data.id,
        },
      });
      expect(erpEvent.sourceDeviceId).toBeNull();
    });

    it('ENOLOGIST revoca → 403; un dispositivo de otra bodega → 404', async () => {
      const denied = await web(
        'post',
        `/v1/team/devices/${operario.deviceId}/revoke`,
        enologist,
      ).send({ reason: 'Prueba de permisos', wipe: false });
      expect(denied.status).toBe(403);

      const foreign = await mobileLogin('operario@altos.test');
      const notMine = await web(
        'post',
        `/v1/team/devices/${foreign.deviceId}/revoke`,
        owner,
      ).send({ reason: 'No es de mi bodega', wipe: false });
      expect(notMine.status).toBe(404);
    });

    it('revocar desde el equipo: AUTH_DEVICE_REVOKED (ORGANIZATION) aquí; la sesión con otra bodega sigue', async () => {
      // Segunda sesión del mismo teléfono, con Altos activa
      const second = await mobileLogin(
        'operario@cintiviejo.test',
        operario.installationId,
      );
      const switched = await app_(
        'post',
        '/v1/auth/switch-organization',
        second,
        {
          organizationId: ALTOS,
          refreshToken: second.refresh,
        },
      );
      expect(switched.status).toBe(200);
      const altosSession = {
        ...second,
        access: switched.body.data.tokens.accessToken as string,
      };

      const revoke = await web(
        'post',
        `/v1/team/devices/${operario.deviceId}/revoke`,
        owner,
      ).send({ reason: 'Teléfono perdido en la bodega', wipe: true });
      expect(revoke.status).toBe(201);
      openapi.expectResponse(
        'post',
        `/v1/team/devices/${operario.deviceId}/revoke`,
        revoke,
      );
      expect(revoke.body.data).toMatchObject({
        scope: 'ORGANIZATION',
        organizationId: CINTI,
        wipe: true,
      });
      expect(
        await prisma.auditEvent.count({
          where: { action: 'DEVICE_REVOKED', resourceId: operario.deviceId },
        }),
      ).toBe(1);

      const after = await app_('get', '/v1/account/devices', operario);
      expect(after.status).toBe(401);
      expect(after.body.error.code).toBe('AUTH_DEVICE_REVOKED');
      expect(after.body.error.details[0].meta).toEqual({
        wipe: true,
        scope: 'ORGANIZATION',
        organizationId: CINTI,
      });
      const refresh = await refreshWithBody(operario.refresh);
      expect(refresh.status).toBe(401);
      expect(refresh.body.error.code).toBe('AUTH_DEVICE_REVOKED');

      const altos = await app_('get', '/v1/account/devices', altosSession);
      expect(altos.status).toBe(200);

      // Volver a entrar en Cintiviejo con ese dispositivo → la dirección debe levantarlo
      await prisma.user.update({
        where: { email: 'operario@cintiviejo.test' },
        data: { lastOrganizationId: CINTI },
      });
      const relogin = await login('operario@cintiviejo.test', {
        device: deviceBody(operario.installationId),
      });
      expect(relogin.status).toBe(401);
      expect(relogin.body.error.code).toBe('AUTH_DEVICE_REVOKED');

      const team = await web('get', '/v1/team/devices', owner);
      const listed = team.body.data.items.find(
        (d: { id: string }) => d.id === operario.deviceId,
      );
      expect(listed.revocation).toMatchObject({ scope: 'ORGANIZATION' });
    });

    it('wipe-confirmation con la sesión revocada → 204 y wipeConfirmedAt', async () => {
      const res = await http()
        .post('/v1/devices/current/wipe-confirmation')
        .set('X-Forwarded-For', nextIp())
        .set('Authorization', `Bearer ${operario.access}`)
        .set('X-Device-Id', operario.installationId);
      expect(res.status).toBe(204);
      const revocation = await prisma.deviceRevocation.findFirstOrThrow({
        where: { deviceId: operario.deviceId },
      });
      expect(revocation.wipeConfirmedAt).not.toBeNull();
      // Sin credenciales válidas también 204, sin tocar nada
      const anonymous = await http()
        .post('/v1/devices/current/wipe-confirmation')
        .set('X-Forwarded-For', nextIp());
      expect(anonymous.status).toBe(204);
    });

    it('revocar desde la cuenta: scope ALL; otro no puede (404); un login nuevo la levanta', async () => {
      const s = await mobileLogin('enologa@cintiviejo.test');
      const others = await web(
        'post',
        `/v1/account/devices/${s.deviceId}/revoke`,
        owner,
      ).send({ wipe: false });
      expect(others.status).toBe(404);

      const revoke = await app_(
        'post',
        `/v1/account/devices/${s.deviceId}/revoke`,
        s,
        { reason: 'Cambio de teléfono', wipe: false },
      );
      expect(revoke.status).toBe(201);
      expect(revoke.body.data).toMatchObject({
        scope: 'ALL',
        organizationId: null,
      });

      const after = await app_('get', '/v1/account/devices', s);
      expect(after.status).toBe(401);
      expect(after.body.error.code).toBe('AUTH_DEVICE_REVOKED');
      expect(after.body.error.details[0].meta).toEqual({
        wipe: false,
        scope: 'ALL',
        organizationId: null,
      });

      const again = await mobileLogin(
        'enologa@cintiviejo.test',
        s.installationId,
      );
      expect(again.deviceId).toBe(s.deviceId);
      const lifted = await prisma.deviceRevocation.findFirstOrThrow({
        where: { deviceId: s.deviceId },
      });
      expect(lifted.liftedAt).not.toBeNull();
      expect((await app_('get', '/v1/account/devices', again)).status).toBe(
        200,
      );
    });

    it('membresía bloqueada con sesión móvil → AUTH_SESSION_REVOKED con meta.wipe (ajuste por defecto: true)', async () => {
      const s = await mobileLogin('agronomo@cintiviejo.test');
      const user = await prisma.user.findUniqueOrThrow({
        where: { email: 'agronomo@cintiviejo.test' },
      });
      await prisma.membership.update({
        where: {
          userId_organizationId: { userId: user.id, organizationId: CINTI },
        },
        data: { status: 'BLOCKED' },
      });
      const res = await app_('get', '/v1/account/devices', s);
      expect(res.status).toBe(401);
      expect(res.body.error.code).toBe('AUTH_SESSION_REVOKED');
      expect(res.body.error.details[0].meta).toEqual({ wipe: true });
    });
  });
});
