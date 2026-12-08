import { execFileSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { MembershipRoleEnum, PrismaClient } from '@prisma/client';
import * as request from 'supertest';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/app.setup';
import { loadMockFixtures } from '../src/seed/fixtures';
import { runSeed } from '../src/seed/run-seed';
import {
  loadDossierData,
  sealLotDossier,
} from '../src/modules/lots/lot-dossier';
import { staffToken } from './helpers/staff-session';
import { loadOpenApiValidator } from './helpers/openapi-validator';

/**
 * App móvil · B-12: el cierre del expediente no se hace mientras un teléfono
 * declare registros del lote sin enviar, salvo que la dirección lo fuerce.
 */
process.env.TRUST_PROXY = '1';
jest.setTimeout(240_000);

const run = `${Date.now()}${randomBytes(3).toString('hex')}`;
const schema = `movil_b12_e2e_${run}`;
const originalUrl = process.env.DATABASE_URL;

function urlWithSchema(url: string, name: string): string {
  const parsed = new URL(url);
  parsed.searchParams.set('schema', name);
  return parsed.toString();
}
const databaseUrl = urlWithSchema(process.env.DATABASE_URL ?? '', schema);
const DAY = 24 * 3_600_000;

type Res = request.Response;
interface Detail {
  meta?: { requirement?: string; devices?: { deviceId: string }[] };
}

describe('App móvil · B-12 guardia del cierre del expediente (e2e)', () => {
  const openapi = loadOpenApiValidator();
  let prisma: PrismaClient;
  let app: INestApplication;
  let ipSeq = 1;
  const nextIp = () =>
    `10.240.${Math.floor(ipSeq / 200)}.${(ipSeq++ % 200) + 1}`;
  const tokens = { owner: '', enologist: '' };
  type Who = keyof typeof tokens;
  const http = () => request(app.getHttpServer());
  let wineryId: string;
  let readyLot: string;
  let notBottledLot: string;
  let deviceId: string;

  function call(
    method: 'get' | 'post',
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
  const preview = async (lotId: string) => {
    const res = await call('get', 'owner', `/v1/lots/${lotId}/dossier/preview`);
    expect(res.status).toBe(200);
    openapi.expectResponse('get', `/v1/lots/${lotId}/dossier/preview`, res);
    return res.body.data as {
      ready: boolean;
      requirements: { key: string; met: boolean }[];
      pendingDevices: { deviceId: string; pendingCount: number }[];
      staleDevices: { deviceId: string }[];
    };
  };
  const pendingMet = async (lotId: string) =>
    (await preview(lotId)).requirements.find(
      (r) => r.key === 'NO_PENDING_DEVICE_RECORDS',
    )?.met;
  const close = (who: Who, lotId: string, extra: object = {}) =>
    call('post', who, `/v1/lots/${lotId}/dossier/close`, {
      confirm: true,
      ...extra,
    });

  async function report(lotId: string, count: number, reportedAt = new Date()) {
    await prisma.devicePendingSummary.deleteMany({ where: { deviceId } });
    await prisma.devicePendingSummary.create({
      data: {
        deviceId,
        wineryId,
        lotId,
        pendingCount: count,
        oldestPendingAt: new Date(reportedAt.getTime() - 3_600_000),
        reportedAt,
      },
    });
    await prisma.device.update({
      where: { id: deviceId },
      data: { lastHeartbeatAt: reportedAt },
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

    // Un lote de la semilla listo para cerrar y otro sin embotellar, de la misma bodega
    const lots = await prisma.lot.findMany({
      where: { dossier: { is: null } },
      select: { id: true, wineryId: true },
    });
    const open = await prisma.lot.findMany({
      where: {
        OR: [{ dossier: { is: null } }, { dossier: { status: 'OPEN' } }],
      },
      select: { id: true, wineryId: true },
    });
    let found: { id: string; wineryId: string } | undefined;
    for (const lot of [...lots, ...open]) {
      const data = await loadDossierData(prisma, lot.id);
      if (data?.ready) {
        found = lot;
        break;
      }
    }
    if (!found)
      throw new Error('La semilla no tiene un lote listo para cerrar');
    readyLot = found.id;
    wineryId = found.wineryId;
    for (const lot of open.filter((l) => l.wineryId === wineryId)) {
      const data = await loadDossierData(prisma, lot.id);
      if (data && !data.ready && data.lot.bottlingBatch === null) {
        notBottledLot = lot.id;
        break;
      }
    }
    expect(notBottledLot).toBeDefined();

    const owner = await prisma.membership.findFirstOrThrow({
      where: { organizationId: wineryId, role: 'OWNER', status: 'ACTIVE' },
      include: { user: true },
    });
    const enologist = await prisma.membership.findFirstOrThrow({
      where: { organizationId: wineryId, role: 'ENOLOGIST', status: 'ACTIVE' },
      include: { user: true },
    });
    const token = (m: typeof owner, role: MembershipRoleEnum) =>
      staffToken(app, {
        userId: m.userId,
        email: m.user.email,
        organizationId: wineryId,
        organizationType: 'WINERY',
        role,
      });
    tokens.owner = await token(owner, MembershipRoleEnum.OWNER);
    tokens.enologist = await token(enologist, MembershipRoleEnum.ENOLOGIST);

    // Teléfono del enólogo con una sesión en esta bodega
    const device = await prisma.device.create({
      data: {
        userId: enologist.userId,
        installationId: randomUUID(),
        platform: 'ANDROID',
        name: 'Teléfono báscula',
      },
    });
    deviceId = device.id;
    await prisma.session.create({
      data: {
        userId: enologist.userId,
        audience: 'STAFF',
        activeOrganizationId: wineryId,
        refreshTokenHash: 'x'.repeat(64),
        expiresAt: new Date(Date.now() + DAY),
        clientType: 'MOBILE',
        deviceId,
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

  it('sin pendientes: requisito cumplido y listas vacías', async () => {
    await report(readyLot, 0);
    const data = await preview(readyLot);
    expect(data.ready).toBe(true);
    expect(data.pendingDevices).toEqual([]);
  });

  it('con pendientes: requisito sin cumplir y cierre 422 TRC_DOSSIER_NOT_READY con los teléfonos', async () => {
    await report(readyLot, 3);
    const data = await preview(readyLot);
    expect(data.ready).toBe(false);
    expect(data.pendingDevices).toEqual([
      expect.objectContaining({
        deviceId,
        deviceName: 'Teléfono báscula',
        pendingCount: 3,
      }),
    ]);
    const res = await close('owner', readyLot);
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('TRC_DOSSIER_NOT_READY');
    const details = res.body.error.details as Detail[];
    expect(details).toHaveLength(1);
    expect(details[0].meta?.requirement).toBe('NO_PENDING_DEVICE_RECORDS');
    expect(details[0].meta?.devices?.[0].deviceId).toBe(deviceId);
  });

  it('forzar: ENOLOGIST → 403; sin motivo → 422', async () => {
    const asEnologist = await close('enologist', readyLot, {
      overridePendingDevices: true,
      overrideReason: 'El teléfono se perdió en la bodega',
    });
    expect(asEnologist.status).toBe(403);
    const noReason = await close('owner', readyLot, {
      overridePendingDevices: true,
    });
    expect(noReason.status).toBe(422);
    expect(noReason.body.error.code).toBe('VALIDATION_ERROR');
  });

  it('forzar con otro requisito sin cumplir → sigue el 422 de ese requisito', async () => {
    await report(notBottledLot, 2);
    const res = await close('owner', notBottledLot, {
      overridePendingDevices: true,
      overrideReason: 'El teléfono se perdió en la bodega',
    });
    expect(res.status).toBe(422);
    const keys = (res.body.error.details as Detail[]).map(
      (d) => d.meta?.requirement,
    );
    expect(keys).toContain('BOTTLED');
    expect(keys).not.toContain('NO_PENDING_DEVICE_RECORDS');
  });

  it('dispositivo revocado para esta bodega o latido de hace 10 días → no bloquea (el viejo avisa)', async () => {
    await report(readyLot, 4);
    const revocation = await prisma.deviceRevocation.create({
      data: {
        deviceId,
        organizationId: wineryId,
        wipe: false,
        revokedByUserId: (
          await prisma.device.findUniqueOrThrow({ where: { id: deviceId } })
        ).userId,
      },
    });
    expect(await pendingMet(readyLot)).toBe(true);
    await prisma.deviceRevocation.update({
      where: { id: revocation.id },
      data: { liftedAt: new Date() },
    });
    expect(await pendingMet(readyLot)).toBe(false);

    await report(readyLot, 4, new Date(Date.now() - 10 * DAY));
    const data = await preview(readyLot);
    expect(data.pendingDevices).toEqual([]);
    expect(data.staleDevices.map((d) => d.deviceId)).toContain(deviceId);
  });

  it('OWNER fuerza con motivo: se cierra, la bitácora guarda el forzado y la huella no lo incluye (R5)', async () => {
    await report(readyLot, 3);
    const reason = 'El teléfono se perdió; los registros se cargaron a mano';
    const res = await close('owner', readyLot, {
      overridePendingDevices: true,
      overrideReason: reason,
    });
    expect(res.status).toBe(200);
    expect(res.body.data.status).toBe('CLOSED');
    const audit = await prisma.auditEvent.findFirstOrThrow({
      where: { action: 'DOSSIER_CLOSED', resourceId: readyLot },
    });
    expect(audit.after).toMatchObject({
      override: { reason, pendingDevices: [{ deviceId, pendingCount: 3 }] },
    });
    const dossier = await prisma.lotDossier.findUniqueOrThrow({
      where: { lotId: readyLot },
    });
    expect(dossier.canonical).not.toContain('override');
    expect(dossier.canonical).not.toContain(deviceId);
    const data = await loadDossierData(prisma, readyLot);
    const sealed = await sealLotDossier(prisma, data!, {
      closedAt: dossier.closedAt,
      closedByMembershipId: dossier.closedByMembershipId,
    });
    expect(sealed.hash).toBe(dossier.hash);
  });
});
