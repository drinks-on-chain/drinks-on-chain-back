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
 * App móvil · B-15: muestreo de madurez por parcela antes de vendimiar
 * (alta, historial, corrección y anulación, envío en lote y descarga).
 */
process.env.TRUST_PROXY = '1';
jest.setTimeout(240_000);

const run = `${Date.now()}${randomBytes(3).toString('hex')}`;
const schema = `movil_b15_e2e_${run}`;
const originalUrl = process.env.DATABASE_URL;

function urlWithSchema(url: string, name: string): string {
  const parsed = new URL(url);
  parsed.searchParams.set('schema', name);
  return parsed.toString();
}
const databaseUrl = urlWithSchema(process.env.DATABASE_URL ?? '', schema);
const CINTI = mockId('winery:cintiviejo');
const ALTOS = mockId('winery:altos');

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

/** Medición a las 10:00 de La Paz de hace `n` días, con su campaña. */
function measured(n: number) {
  const day = daysAgo(n);
  return {
    measuredAt: `${day}T10:00:00-04:00`,
    harvestYear: Number(day.slice(0, 4)),
  };
}

type Res = request.Response;
type Who = 'mobile' | 'agronomist' | 'operator' | 'altos';

describe('App móvil · B-15 muestreo de madurez por parcela (e2e)', () => {
  const openapi = loadOpenApiValidator();
  let prisma: PrismaClient;
  let app: INestApplication;
  let ipSeq = 1;
  const nextIp = () =>
    `10.243.${Math.floor(ipSeq / 200)}.${(ipSeq++ % 200) + 1}`;
  const http = () => request(app.getHttpServer());
  const tokens: Record<Who, string> = {
    mobile: '',
    agronomist: '',
    operator: '',
    altos: '',
  };
  let installationId: string;
  let deviceId: string;
  let terroirId: string;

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
    spec: string,
  ): Promise<Record<string, unknown>> {
    const res = await call('post', who, path, body);
    expect({ status: res.status, error: res.body.error }).toEqual({
      status: 201,
      error: undefined,
    });
    openapi.expectResponse('post', spec, res);
    return res.body.data as Record<string, unknown>;
  }
  const SAMPLES = '/v1/terroirs/{id}/maturity-samples';
  const CORRECTIONS = '/v1/maturity-samples/{id}/corrections';
  const sample = (n: number, extra: object = {}) => ({
    ...measured(n),
    brixDegrees: 18.5,
    ...extra,
  });

  async function tokenFor(
    email: string,
    organizationId: string,
    role: MembershipRoleEnum,
  ) {
    const user = await prisma.user.findUniqueOrThrow({ where: { email } });
    return staffToken(app, {
      userId: user.id,
      email,
      organizationId,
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

    tokens.agronomist = await tokenFor(
      'agronomo@cintiviejo.test',
      CINTI,
      MembershipRoleEnum.AGRONOMIST,
    );
    tokens.operator = await tokenFor(
      'operario@cintiviejo.test',
      CINTI,
      MembershipRoleEnum.OPERATOR,
    );
    tokens.altos = await tokenFor(
      'admin@altos.test',
      ALTOS,
      MembershipRoleEnum.OWNER,
    );
    // La dueña en la app, con su teléfono
    const owner = await prisma.user.findUniqueOrThrow({
      where: { email: 'admin@cintiviejo.test' },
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

  it('alta desde la app: solo °Bx obligatorio, con procedencia; sin lote, evento ni expediente', async () => {
    const m = measured(3);
    const data = await created(
      'mobile',
      `/v1/terroirs/${terroirId}/maturity-samples`,
      {
        ...m,
        brixDegrees: 19.4,
        berryWeightG: 182.5,
        notes: 'Muestra de 200 bayas del cuartel norte',
        provenance: {
          capturedAt: new Date(
            Date.parse(m.measuredAt) + 3_600_000,
          ).toISOString(),
          capturedOffline: true,
          clockOffsetMs: 1200,
          occurredTz: 'America/La_Paz',
        },
      },
      SAMPLES,
    );
    expect(data).toMatchObject({
      terroirId,
      harvestYear: m.harvestYear,
      measuredAt: new Date(m.measuredAt).toISOString(),
      brixDegrees: 19.4,
      ph: null,
      acidityGl: null,
      berryWeightG: 182.5,
      voided: false,
      correctedFields: [],
      provenance: { deviceId, capturedOffline: true, clockOffsetMs: 1200 },
    });
    expect((data.recordedBy as { userId: string } | null)?.userId).toEqual(
      expect.any(String),
    );
    // Bitácora con la acción de la madurez; ningún evento de lote
    const event = await prisma.auditEvent.findFirstOrThrow({
      where: { resourceType: 'maturity_sample', resourceId: data.id as string },
    });
    expect(event.action).toBe('MATURITY_ANALYZED');
    expect(
      await prisma.lotEvent.count({
        where: { resourceType: 'maturity_sample' },
      }),
    ).toBe(0);
  });

  it('validaciones: rangos, campaña, fecha futura', async () => {
    const path = `/v1/terroirs/${terroirId}/maturity-samples`;
    const range = await call('post', 'agronomist', path, {
      ...sample(2),
      brixDegrees: 41,
      ph: 5.5,
    });
    expect(range.status).toBe(422);
    expect(range.body.error.code).toBe('VALIDATION_ERROR');
    const year = await call('post', 'agronomist', path, {
      ...sample(2),
      harvestYear: measured(2).harvestYear - 1,
    });
    expect(year.status).toBe(422);
    expect(year.body.error.details).toEqual([
      expect.objectContaining({ field: 'harvestYear' }),
    ]);
    const tomorrow = new Date(Date.now() + 26 * 3_600_000);
    const future = await call('post', 'agronomist', path, {
      brixDegrees: 18,
      measuredAt: tomorrow.toISOString(),
      harvestYear: Number(
        new Intl.DateTimeFormat('en-CA', {
          timeZone: 'America/La_Paz',
          year: 'numeric',
        }).format(tomorrow),
      ),
    });
    expect(future.status).toBe(422);
    expect(future.body.error.code).toBe('TRC_DATE_IN_FUTURE');
  });

  it('permisos y aislamiento: OPERATOR → 403; otra bodega → 404; parcela inactiva → 409', async () => {
    const path = `/v1/terroirs/${terroirId}/maturity-samples`;
    const operator = await call('post', 'operator', path, sample(2));
    expect(operator.status).toBe(403);
    // El operario sí lee el historial
    const read = await call('get', 'operator', path);
    expect(read.status).toBe(200);

    expect((await call('post', 'altos', path, sample(2))).status).toBe(404);
    expect((await call('get', 'altos', path)).status).toBe(404);

    const inactive = await prisma.terroir.create({
      data: {
        wineryId: CINTI,
        parcelName: `Parcela de baja ${run}`,
        surfaceHectares: 1,
        altitudeMasl: 1900,
        rawMaterialType: 'uva',
        varietyName: 'Moscatel de Alejandría',
        isActive: false,
      },
    });
    const res = await call(
      'post',
      'agronomist',
      `/v1/terroirs/${inactive.id}/maturity-samples`,
      sample(2),
    );
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('CONFLICT');
  });

  it('reenvío con el mismo clientRecordId → el mismo muestreo; :id admite el clientRecordId de la parcela', async () => {
    const terroirClientId = randomUUID();
    const terroir = await created(
      'mobile',
      '/v1/terroirs',
      {
        clientRecordId: terroirClientId,
        parcelName: `Parcela B-15 ${run}`,
        surfaceHectares: 2,
        altitudeMasl: 2000,
        rawMaterialType: 'uva',
        varietyName: 'Moscatel de Alejandría',
      },
      '/v1/terroirs',
    );
    const body = { clientRecordId: randomUUID(), ...sample(4) };
    const first = await created(
      'mobile',
      `/v1/terroirs/${terroirClientId}/maturity-samples`,
      body,
      SAMPLES,
    );
    expect(first.terroirId).toBe(terroir.id);
    const again = await call(
      'post',
      'mobile',
      `/v1/terroirs/${terroir.id as string}/maturity-samples`,
      body,
    );
    expect(again.status).toBe(201);
    expect(again.headers['idempotent-replayed']).toBe('true');
    expect(again.body.data.id).toBe(first.id);
    const reused = await call(
      'post',
      'mobile',
      `/v1/terroirs/${terroir.id as string}/maturity-samples`,
      { ...body, brixDegrees: 20 },
    );
    expect(reused.status).toBe(409);
    expect(reused.body.error.code).toBe('CLIENT_RECORD_ID_REUSED');
  });

  it('historial por fecha de medición; corrección, anulación y la parcela sigue corrigiéndose aparte', async () => {
    const terroir = await prisma.terroir.create({
      data: {
        wineryId: CINTI,
        parcelName: `Parcela curva ${run}`,
        surfaceHectares: 1,
        altitudeMasl: 1950,
        rawMaterialType: 'uva',
        varietyName: 'Moscatel de Alejandría',
      },
    });
    const path = `/v1/terroirs/${terroir.id}/maturity-samples`;
    const late = await created(
      'agronomist',
      path,
      sample(2, { brixDegrees: 21 }),
      SAMPLES,
    );
    const early = await created(
      'agronomist',
      path,
      sample(10, { brixDegrees: 17, ph: 3.1, acidityGl: 8.2 }),
      SAMPLES,
    );
    const list = await call('get', 'agronomist', path);
    expect(list.status).toBe(200);
    openapi.expectResponse('get', SAMPLES, list);
    expect((list.body.data.items as { id: string }[]).map((i) => i.id)).toEqual(
      [early.id, late.id],
    );
    const otherYear = await call(
      'get',
      'agronomist',
      `${path}?harvestYear=${measured(2).harvestYear - 1}`,
    );
    expect(otherYear.body.data.items).toEqual([]);

    // AMEND: °Bx y pH a null
    const amend = await created(
      'agronomist',
      `/v1/maturity-samples/${early.id as string}/corrections`,
      {
        kind: 'AMEND',
        changes: { brixDegrees: 17.6, ph: null },
        reason: 'El refractómetro no estaba calibrado',
      },
      CORRECTIONS,
    );
    expect(amend).toMatchObject({
      lotId: null,
      target: { type: 'MATURITY_SAMPLE', id: early.id },
      kind: 'AMEND',
      changes: expect.arrayContaining([
        { field: 'brixDegrees', before: 17, after: 17.6 },
        { field: 'ph', before: 3.1, after: null },
      ]) as unknown,
    });
    const fixed = await call('get', 'agronomist', path);
    expect(fixed.body.data.items[0]).toMatchObject({
      id: early.id,
      brixDegrees: 17.6,
      ph: null,
      correctedFields: ['brixDegrees', 'ph'],
    });

    // Fuera de la campaña, campo no corregible, OPERATOR, otra bodega
    const corrections = `/v1/maturity-samples/${late.id as string}/corrections`;
    const wrongYear = await call('post', 'agronomist', corrections, {
      kind: 'AMEND',
      changes: { measuredAt: `${measured(2).harvestYear - 1}-06-01T10:00:00Z` },
      reason: 'Fecha mal anotada en la libreta',
    });
    expect(wrongYear.status).toBe(422);
    expect(wrongYear.body.error.details[0].field).toBe('changes.measuredAt');
    const field = await call('post', 'agronomist', corrections, {
      kind: 'AMEND',
      changes: { harvestYear: 2020 },
      reason: 'Campaña mal anotada en la libreta',
    });
    expect(field.status).toBe(422);
    expect(field.body.error.code).toBe('TRC_CORRECTION_FIELD_NOT_CORRECTABLE');
    const voidBody = { kind: 'VOID', reason: 'Muestra de otra parcela' };
    expect((await call('post', 'operator', corrections, voidBody)).status).toBe(
      403,
    );
    expect((await call('post', 'altos', corrections, voidBody)).status).toBe(
      404,
    );

    // VOID: sale del historial; anularlo otra vez → 409
    await created('agronomist', corrections, voidBody, CORRECTIONS);
    const after = await call('get', 'agronomist', path);
    expect(
      (after.body.data.items as { id: string }[]).map((i) => i.id),
    ).toEqual([early.id]);
    const twice = await call('post', 'agronomist', corrections, voidBody);
    expect(twice.status).toBe(409);

    // La corrección del lote no admite muestreos; la de la parcela, tampoco
    const lot = await prisma.lot.findFirstOrThrow({
      where: { wineryId: CINTI },
    });
    const viaLot = await call(
      'post',
      'agronomist',
      `/v1/lots/${lot.id}/corrections`,
      {
        target: { type: 'MATURITY_SAMPLE', id: early.id },
        kind: 'VOID',
        reason: 'Muestra de otra parcela',
      },
    );
    expect(viaLot.status).toBe(422);
    const viaTerroir = await call(
      'post',
      'agronomist',
      `/v1/terroirs/${terroir.id}/corrections`,
      {
        changes: { brixDegrees: 20 },
        reason: 'Intento de corregir un muestreo',
      },
    );
    expect(viaTerroir.status).toBe(422);
    expect(viaTerroir.body.error.code).toBe(
      'TRC_CORRECTION_FIELD_NOT_CORRECTABLE',
    );
  });

  it('envío en lote (B-11) y descarga (B-02) incluyen los muestreos, los anulados con su marca', async () => {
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
            type: 'maturitySample.create',
            parent: { type: 'TERROIR', id: terroirId },
            body: sample(1, { brixDegrees: 22.2 }),
          },
          {
            clientRecordId: randomUUID(),
            type: 'maturitySample.create',
            body: sample(1),
          },
        ],
      });
    expect(pushed.status).toBe(200);
    openapi.expectResponse('post', '/v1/sync/push', pushed);
    const [ok, noParent] = pushed.body.data.results as {
      status: string;
      resource: { id: string; clientRecordId: string };
    }[];
    expect(ok.status).toBe('ACCEPTED');
    expect(ok.resource.clientRecordId).toBe(clientRecordId);
    expect(noParent.status).toBe('REJECTED');

    const voided = await prisma.maturitySample.findFirstOrThrow({
      where: { wineryId: CINTI, voidedAt: { not: null } },
    });
    let cursor: string | undefined;
    const seen = new Map<string, { voided?: boolean }>();
    for (let i = 0; i < 50; i++) {
      const res = await http()
        .get('/v1/sync/pull')
        .query({ limit: 500, ...(cursor && { cursor }) })
        .set('X-Forwarded-For', nextIp())
        .set('Authorization', `Bearer ${tokens.mobile}`)
        .set('X-Device-Id', installationId);
      expect(res.status).toBe(200);
      openapi.expectResponse('get', '/v1/sync/pull', res);
      for (const s of res.body.data.changes.maturitySamples as {
        id: string;
        voided?: boolean;
      }[]) {
        seen.set(s.id, s);
      }
      if (!res.body.data.hasMore) break;
      cursor = res.body.data.nextCursor as string;
    }
    expect(seen.has(ok.resource.id)).toBe(true);
    expect(seen.get(voided.id)?.voided).toBe(true);
    // Ningún muestreo de otra bodega
    const altos = await prisma.maturitySample.count({
      where: { wineryId: ALTOS },
    });
    expect(altos).toBe(0);
  });
});
