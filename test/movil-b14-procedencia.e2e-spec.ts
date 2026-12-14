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
 * App móvil · B-14: procedencia de la captura (cuándo, desde qué dispositivo,
 * sin conexión, desfase del reloj y zona) en cada alta que hace la app.
 */
process.env.TRUST_PROXY = '1';
jest.setTimeout(240_000);

const run = `${Date.now()}${randomBytes(3).toString('hex')}`;
const schema = `movil_b14_e2e_${run}`;
const originalUrl = process.env.DATABASE_URL;

function urlWithSchema(url: string, name: string): string {
  const parsed = new URL(url);
  parsed.searchParams.set('schema', name);
  return parsed.toString();
}
const databaseUrl = urlWithSchema(process.env.DATABASE_URL ?? '', schema);
const CINTI = mockId('winery:cintiviejo');
const HOUR = 3_600_000;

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

/** Procedencia de la app: capturado `afterMs` después de `fact`. */
function provenance(fact: string | Date, afterMs = HOUR, extra: object = {}) {
  const at = new Date(new Date(fact).getTime() + afterMs);
  return {
    capturedAt: at.toISOString().replace('Z', '+00:00'),
    capturedOffline: true,
    clockOffsetMs: -42000,
    occurredTz: 'America/La_Paz',
    ...extra,
  };
}

type Res = request.Response;
type Who = 'mobile' | 'web';

describe('App móvil · B-14 procedencia de la captura (e2e)', () => {
  const openapi = loadOpenApiValidator();
  let prisma: PrismaClient;
  let app: INestApplication;
  let ipSeq = 1;
  const nextIp = () =>
    `10.242.${Math.floor(ipSeq / 200)}.${(ipSeq++ % 200) + 1}`;
  const http = () => request(app.getHttpServer());
  const tokens: Record<Who, string> = { mobile: '', web: '' };
  let installationId: string;
  let deviceId: string;
  let terroirId: string;
  let lotId: string;
  let harvestId: string;
  let tankId: string;
  const year = Number(daysAgo(30).slice(0, 4));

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
  async function created(
    who: Who,
    path: string,
    body: object,
    spec = path,
  ): Promise<Record<string, unknown>> {
    const res = await call('post', who, path, body);
    expect({ status: res.status, error: res.body.error }).toEqual({
      status: 201,
      error: undefined,
    });
    openapi.expectResponse('post', spec, res);
    return res.body.data as Record<string, unknown>;
  }
  const expected = (fact: string | Date, extra: object = {}) => {
    const p = provenance(fact, HOUR, extra);
    return {
      capturedAt: new Date(p.capturedAt).toISOString(),
      capturedOffline: true,
      deviceId,
      clockOffsetMs: p.clockOffsetMs,
      occurredTz: 'America/La_Paz',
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

    // La dueña: en el ERP (sin dispositivo) y en la app, con su teléfono
    const owner = await prisma.user.findUniqueOrThrow({
      where: { email: 'admin@cintiviejo.test' },
    });
    tokens.web = await staffToken(app, {
      userId: owner.id,
      email: owner.email,
      organizationId: CINTI,
      organizationType: 'WINERY',
      role: MembershipRoleEnum.OWNER,
    });
    installationId = randomUUID();
    const device = await prisma.device.create({
      data: { userId: owner.id, installationId, platform: 'ANDROID' },
    });
    deviceId = device.id;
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
        where: { wineryId: CINTI },
        orderBy: { createdAt: 'asc' },
      })
    ).id;
    // Lote con un pesaje aprobado y un tanque fermentando (desde el ERP)
    const lot = await call('post', 'web', '/v1/lots', {
      name: `Lote B-14 ${run}`,
      harvestYear: year,
    });
    lotId = lot.body.data.id as string;
    const harvest = await call('post', 'web', '/v1/harvest-batches', {
      lotId,
      terroirId,
      intakeDate: daysAgo(10),
      grossWeightKg: 1100,
      tareWeightKg: 100,
    });
    harvestId = harvest.body.data.id as string;
    await call(
      'post',
      'web',
      `/v1/harvest-batches/${harvestId}/phyto-decisions`,
      {
        decision: 'APPROVED',
      },
    );
    const tank = await call('post', 'web', '/v1/fermentation-tanks', {
      inputs: [{ harvestBatchId: harvestId }],
      tankCode: `B14-${run.slice(-6)}`,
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
  });

  it('cada alta desde la app guarda la procedencia con el dispositivo de la sesión', async () => {
    const now = new Date(Date.now() - 2 * HOUR);
    // Parcela (sin fecha del hecho)
    const terroir = await created('mobile', '/v1/terroirs', {
      parcelName: `Parcela B-14 ${run}`,
      surfaceHectares: 1,
      altitudeMasl: 1900,
      rawMaterialType: 'uva',
      varietyName: 'Moscatel de Alejandría',
      provenance: provenance(now),
    });
    expect(terroir.provenance).toEqual(expected(now));

    // Pesaje con hora (B-06) y su madurez anidada: la misma captura
    const intakeAt = `${daysAgo(1)}T09:00:00-04:00`;
    const harvest = await created('mobile', '/v1/harvest-batches', {
      terroirId,
      intakeAt,
      grossWeightKg: 500,
      tareWeightKg: 50,
      maturity: { brixDegrees: 23, ph: 3.5, acidityGl: 6.1 },
      provenance: provenance(intakeAt),
    });
    expect(harvest.provenance).toEqual(expected(intakeAt));
    const nested = harvest.maturityAnalyses as { provenance: unknown }[];
    expect(nested[0].provenance).toEqual(expected(intakeAt));

    // Madurez y dictamen del pesaje nuevo
    const measuredAt = `${daysAgo(1)}T10:00:00Z`;
    const maturity = await created(
      'mobile',
      `/v1/harvest-batches/${harvest.id as string}/maturity-analyses`,
      {
        brixDegrees: 24,
        ph: 3.4,
        acidityGl: 6,
        measuredAt,
        provenance: provenance(measuredAt),
      },
      '/v1/harvest-batches/{id}/maturity-analyses',
    );
    expect(maturity.provenance).toEqual(expected(measuredAt));
    const decidedAt = `${daysAgo(1)}T11:00:00Z`;
    const decided = await created(
      'mobile',
      `/v1/harvest-batches/${harvest.id as string}/phyto-decisions`,
      { decision: 'APPROVED', decidedAt, provenance: provenance(decidedAt) },
      '/v1/harvest-batches/{id}/phyto-decisions',
    );
    const decisions = decided.phytoDecisions as { provenance: unknown }[];
    expect(decisions.at(-1)?.provenance).toEqual(expected(decidedAt));

    // Lectura y tratamiento del tanque
    const recordedAt = `${daysAgo(2)}T08:00:00Z`;
    const log = await created(
      'mobile',
      `/v1/fermentation-tanks/${tankId}/logs`,
      {
        temperatureCelsius: 19.5,
        recordedAt,
        provenance: provenance(recordedAt),
      },
      '/v1/fermentation-tanks/{id}/logs',
    );
    expect(log.provenance).toEqual(expected(recordedAt));
    const appliedAt = `${daysAgo(2)}T09:00:00Z`;
    const treatment = await created(
      'mobile',
      `/v1/fermentation-tanks/${tankId}/treatments`,
      {
        treatmentType: 'SO2_ADDITION',
        additiveName: 'Metabisulfito',
        dosageAppliedGPerHl: 5,
        regulatoryAuthCode: 'SENASAG-1',
        appliedAt,
        provenance: provenance(appliedAt),
      },
      '/v1/fermentation-tanks/{id}/treatments',
    );
    expect(treatment.provenance).toEqual(expected(appliedAt));

    // Corrección de la lectura y adjunto del pesaje
    const correction = await created(
      'mobile',
      `/v1/lots/${lotId}/corrections`,
      {
        target: { type: 'FERMENTATION_LOG', id: log.id },
        kind: 'AMEND',
        changes: { temperatureCelsius: 20.5 },
        reason: 'Lectura mal anotada en la bodega',
        provenance: provenance(now),
      },
      '/v1/lots/{id}/corrections',
    );
    expect(correction.provenance).toEqual(expected(now));
    const upload = await http()
      .post('/v1/uploads')
      .query({ folder: 'fotos' })
      .set('X-Forwarded-For', nextIp())
      .set('Authorization', `Bearer ${tokens.mobile}`)
      .set('X-Device-Id', installationId)
      .attach(
        'file',
        Buffer.concat([Buffer.from('%PDF-1.4\n'), randomBytes(2048)]),
        { filename: 'ticket.pdf', contentType: 'application/pdf' },
      );
    expect(upload.status).toBe(201);
    const attachment = await created('mobile', '/v1/attachments', {
      target: { type: 'HARVEST_BATCH', id: harvest.id },
      kind: 'SCALE_TICKET',
      title: 'Ticket de báscula',
      key: upload.body.data.key,
      provenance: provenance(now),
    });
    expect(attachment.provenance).toEqual(expected(now));

    // En la base: las columnas, con el dispositivo de la sesión
    const row = await prisma.fermentationLog.findUniqueOrThrow({
      where: { id: log.id as string },
    });
    expect(row).toMatchObject({
      deviceId,
      capturedOffline: true,
      clockOffsetMs: -42000,
      occurredTz: 'America/La_Paz',
    });

    // Las lecturas internas también la dan: ficha del tanque y listados
    const tank = await call('get', 'web', `/v1/fermentation-tanks/${tankId}`);
    const logs = tank.body.data.logs as { id: string; provenance: unknown }[];
    expect(logs.find((l) => l.id === log.id)?.provenance).toEqual(
      expected(recordedAt),
    );
    const attachments = await call(
      'get',
      'web',
      `/v1/attachments?wineryId=${CINTI}&targetType=HARVEST_BATCH&targetId=${harvest.id as string}`,
    );
    expect(attachments.body.data.items[0].provenance).toEqual(expected(now));
  });

  it('el dispositivo nunca sale del cuerpo: un deviceId en provenance → 422', async () => {
    const res = await call('post', 'mobile', '/v1/terroirs', {
      parcelName: `Parcela intrusa ${run}`,
      surfaceHectares: 1,
      altitudeMasl: 1900,
      rawMaterialType: 'uva',
      varietyName: 'Moscatel de Alejandría',
      provenance: { ...provenance(new Date()), deviceId: randomUUID() },
    });
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
    expect(
      await prisma.terroir.count({
        where: { parcelName: `Parcela intrusa ${run}` },
      }),
    ).toBe(0);
  });

  it('capturedAt anterior al hecho → 422 en provenance.capturedAt; futura → 422', async () => {
    const recordedAt = `${daysAgo(1)}T08:00:00Z`;
    const before = await call(
      'post',
      'mobile',
      `/v1/fermentation-tanks/${tankId}/logs`,
      {
        temperatureCelsius: 18,
        recordedAt,
        provenance: provenance(recordedAt, -HOUR),
      },
    );
    expect(before.status).toBe(422);
    expect(before.body.error.code).toBe('VALIDATION_ERROR');
    expect(before.body.error.details).toEqual([
      expect.objectContaining({ field: 'provenance.capturedAt' }),
    ]);
    const future = await call(
      'post',
      'mobile',
      `/v1/fermentation-tanks/${tankId}/logs`,
      {
        temperatureCelsius: 18,
        recordedAt,
        provenance: provenance(new Date(), HOUR),
      },
    );
    expect(future.status).toBe(422);
    expect(future.body.error.details[0].field).toBe('provenance.capturedAt');
    // Zona que no existe → 422 del DTO
    const zone = await call(
      'post',
      'mobile',
      `/v1/fermentation-tanks/${tankId}/logs`,
      {
        temperatureCelsius: 18,
        recordedAt,
        provenance: provenance(recordedAt, HOUR, {
          occurredTz: 'Marte/Olympus',
        }),
      },
    );
    expect(zone.status).toBe(422);
  });

  it('desfase de 10 min: se acepta y la bitácora lo marca (clockSkewSuspect)', async () => {
    const recordedAt = `${daysAgo(1)}T07:00:00Z`;
    const log = await created(
      'mobile',
      `/v1/fermentation-tanks/${tankId}/logs`,
      {
        temperatureCelsius: 17.5,
        recordedAt,
        provenance: provenance(recordedAt, HOUR, { clockOffsetMs: 600_000 }),
      },
      '/v1/fermentation-tanks/{id}/logs',
    );
    const event = await prisma.auditEvent.findFirstOrThrow({
      where: { action: 'FERMENTATION_LOG_ADDED', resourceId: log.id as string },
    });
    expect(event.after).toMatchObject({
      clockSkewSuspect: true,
      provenance: { deviceId, clockOffsetMs: 600_000 },
    });
    expect(event.sourceDeviceId).toBe(deviceId);
  });

  it('el ERP sin procedencia → provenance null; con ella desde la web → sin dispositivo', async () => {
    const recordedAt = `${daysAgo(1)}T06:00:00Z`;
    const plain = await created(
      'web',
      `/v1/fermentation-tanks/${tankId}/logs`,
      { temperatureCelsius: 16, recordedAt },
      '/v1/fermentation-tanks/{id}/logs',
    );
    expect(plain.provenance).toBeNull();
    const withBody = await created(
      'web',
      `/v1/fermentation-tanks/${tankId}/logs`,
      {
        temperatureCelsius: 16.5,
        recordedAt,
        provenance: provenance(recordedAt),
      },
      '/v1/fermentation-tanks/{id}/logs',
    );
    expect(withBody.provenance).toEqual({
      ...expected(recordedAt),
      deviceId: null,
    });
  });

  it('envío en lote (B-11) y descarga (B-02) llevan la procedencia', async () => {
    const clientRecordId = randomUUID();
    const recordedAt = `${daysAgo(1)}T05:00:00Z`;
    const operation = {
      clientRecordId,
      type: 'fermentationLog.create',
      parent: { type: 'FERMENTATION_TANK', id: tankId },
      body: {
        clientRecordId,
        temperatureCelsius: 15.5,
        recordedAt,
        provenance: provenance(recordedAt),
      },
    };
    const pushed = await http()
      .post('/v1/sync/push')
      .set('X-Forwarded-For', nextIp())
      .set('Authorization', `Bearer ${tokens.mobile}`)
      .set('X-Device-Id', installationId)
      .set('Idempotency-Key', randomUUID())
      .send({ operations: [operation] });
    expect(pushed.status).toBe(200);
    expect(pushed.body.data.results[0].status).toBe('ACCEPTED');
    const id = pushed.body.data.results[0].resource.id as string;

    // Reenvío con el mismo cuerpo (B-01): el mismo registro
    const again = await call(
      'post',
      'mobile',
      `/v1/fermentation-tanks/${tankId}/logs`,
      operation.body,
    );
    expect(again.status).toBe(201);
    expect(again.body.data).toMatchObject({
      id,
      provenance: expected(recordedAt),
    });

    // Descarga completa de la app
    let cursor: string | undefined;
    let found: { provenance: unknown } | undefined;
    for (let i = 0; i < 50 && !found; i++) {
      const res = await http()
        .get('/v1/sync/pull')
        .query({ limit: 500, ...(cursor && { cursor }) })
        .set('X-Forwarded-For', nextIp())
        .set('Authorization', `Bearer ${tokens.mobile}`)
        .set('X-Device-Id', installationId);
      expect(res.status).toBe(200);
      openapi.expectResponse('get', '/v1/sync/pull', res);
      const logs = res.body.data.changes.fermentationLogs as {
        id: string;
        provenance: unknown;
      }[];
      found = logs.find((l) => l.id === id);
      if (!res.body.data.hasMore) break;
      cursor = res.body.data.nextCursor as string;
    }
    expect(found?.provenance).toEqual(expected(recordedAt));
  });

  it('los endpoints públicos no exponen la procedencia', async () => {
    const unit = await prisma.bottleUnit.findFirst({
      where: { status: 'ACTIVE' },
      select: { code: true },
    });
    expect(unit).not.toBeNull();
    const res = await http()
      .get(`/v1/public/passports/${unit?.code as string}`)
      .set('X-Forwarded-For', nextIp());
    expect(res.status).toBe(200);
    const text = JSON.stringify(res.body);
    for (const key of [
      'provenance',
      'capturedAt',
      'capturedOffline',
      'clockOffsetMs',
      'occurredTz',
      'deviceId',
    ]) {
      expect(text).not.toContain(`"${key}"`);
    }
  });
});
