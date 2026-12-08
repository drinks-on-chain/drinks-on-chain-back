import { execFileSync } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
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
import {
  ObjectStorage,
  STORAGE_SERVICE,
} from '../src/shared/storage/storage.interface';
import { staffToken } from './helpers/staff-session';

/** App móvil · B-13: subida reanudable por tus (`TUS_ENABLED=true`). */
process.env.TRUST_PROXY = '1';
jest.setTimeout(240_000);

const run = `${Date.now()}${randomBytes(3).toString('hex')}`;
const schema = `movil_b13_e2e_${run}`;
const originalUrl = process.env.DATABASE_URL;
const CHUNK = 256 * 1024;

function urlWithSchema(url: string, name: string): string {
  const parsed = new URL(url);
  parsed.searchParams.set('schema', name);
  return parsed.toString();
}
const databaseUrl = urlWithSchema(process.env.DATABASE_URL ?? '', schema);
const CINTI = mockId('winery:cintiviejo');
const ALTOS = mockId('winery:altos');

/** PDF de prueba (firma `%PDF`) de unos 700 kB, distinto cada vez. */
const pdf = () =>
  Buffer.concat([Buffer.from('%PDF-1.4\n'), randomBytes(700 * 1024)]);
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
const metadata = (pairs: Record<string, string>) =>
  Object.entries(pairs)
    .map(([k, v]) => `${k} ${Buffer.from(v).toString('base64')}`)
    .join(',');

interface Who {
  token: string;
  installationId?: string;
}

describe('App móvil · B-13 subida reanudable por tus (e2e)', () => {
  let prisma: PrismaClient;
  let app: INestApplication;
  let ipSeq = 1;
  const nextIp = () =>
    `10.241.${Math.floor(ipSeq / 200)}.${(ipSeq++ % 200) + 1}`;
  const http = () => request(app.getHttpServer());
  let mobile: Who & { deviceId: string; sessionId: string; userId: string };
  let colleague: Who;
  let altos: Who;

  function tus(
    method: 'post' | 'head' | 'patch' | 'delete',
    path: string,
    who: Who,
  ) {
    const req = http()
      [method](path)
      .set('X-Forwarded-For', nextIp())
      .set('Tus-Resumable', '1.0.0')
      .set('Authorization', `Bearer ${who.token}`);
    return who.installationId
      ? req.set('X-Device-Id', who.installationId)
      : req;
  }

  async function create(
    who: Who,
    file: Buffer,
    extra: Record<string, string> = {},
  ) {
    return tus('post', '/v1/uploads/tus', who)
      .set('Upload-Length', String(file.length))
      .set(
        'Upload-Metadata',
        metadata({
          filename: 'informe.pdf',
          mimeType: 'application/pdf',
          sha256: sha(file),
          folder: 'fotos',
          ...extra,
        }),
      );
  }

  function patch(who: Who, location: string, file: Buffer, offset: number) {
    const chunk = file.subarray(offset, offset + CHUNK);
    return tus('patch', location, who)
      .set('Upload-Offset', String(offset))
      .set('Content-Type', 'application/offset+octet-stream')
      .send(chunk);
  }

  async function uploadAll(who: Who, location: string, file: Buffer, from = 0) {
    let offset = from;
    let last: request.Response | null = null;
    while (offset < file.length) {
      last = await patch(who, location, file, offset);
      if (last.status !== 204) return last;
      offset = Number(last.headers['upload-offset']);
    }
    return last as request.Response;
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
    process.env.TUS_ENABLED = 'true';
    process.env.TUS_CHUNK_MAX_BYTES = String(CHUNK);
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

    // Sesión de la app móvil del operario, con su dispositivo
    const operator = await prisma.user.findUniqueOrThrow({
      where: { email: 'operario@cintiviejo.test' },
    });
    const installationId = randomUUID();
    const device = await prisma.device.create({
      data: { userId: operator.id, installationId, platform: 'ANDROID' },
    });
    const { session } = await app.get(SessionsService).create({
      userId: operator.id,
      audience: AudienceEnum.STAFF,
      activeOrganizationId: CINTI,
      client: { ip: '127.0.0.1', userAgent: 'e2e' },
      device: { id: device.id },
    });
    const token = await app.get(AccessTokenService).sign({
      sub: operator.id,
      aud: 'STAFF',
      org: CINTI,
      orgType: 'WINERY',
      role: 'OPERATOR',
      sid: session.id,
    });
    mobile = {
      token,
      installationId,
      deviceId: device.id,
      sessionId: session.id,
      userId: operator.id,
    };
    const staff = async (
      email: string,
      org: string,
      role: MembershipRoleEnum,
    ) => {
      const user = await prisma.user.findUniqueOrThrow({ where: { email } });
      return {
        token: await staffToken(app, {
          userId: user.id,
          email,
          organizationId: org,
          organizationType: 'WINERY',
          role,
        }),
      };
    };
    colleague = await staff(
      'agronomo@cintiviejo.test',
      CINTI,
      MembershipRoleEnum.AGRONOMIST,
    );
    altos = await staff('admin@altos.test', ALTOS, MembershipRoleEnum.OWNER);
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
    delete process.env.TUS_ENABLED;
    delete process.env.TUS_CHUNK_MAX_BYTES;
  });

  it('subida por trozos con un corte: HEAD da el desplazamiento y al terminar X-Upload-Key', async () => {
    const file = pdf();
    const created = await create(mobile, file);
    expect(created.status).toBe(201);
    const location = created.headers.location as string;
    expect(location).toMatch(/^\/v1\/uploads\/tus\/[0-9a-f-]{36}$/);

    // Dos trozos y «se corta la señal»
    expect((await patch(mobile, location, file, 0)).status).toBe(204);
    expect((await patch(mobile, location, file, CHUNK)).status).toBe(204);
    const head = await tus('head', location, mobile);
    expect(head.status).toBe(200);
    expect(Number(head.headers['upload-offset'])).toBe(2 * CHUNK);

    const done = await uploadAll(mobile, location, file, 2 * CHUNK);
    expect(done.status).toBe(204);
    const key = done.headers['x-upload-key'] as string;
    expect(key).toMatch(
      new RegExp(`^org/${CINTI}/fotos/\\d{4}/\\d{2}/[0-9a-f-]{36}\\.pdf$`),
    );

    const storage = app.get<ObjectStorage>(STORAGE_SERVICE);
    expect((await storage.get(key))?.equals(file)).toBe(true);
    const registered = await prisma.uploadedFile.findUniqueOrThrow({
      where: { key },
    });
    expect(registered).toMatchObject({
      sha256: sha(file),
      pendingLink: true,
      organizationId: CINTI,
    });

    // La bitácora tiene actor, organización y dispositivo
    const audit = await prisma.auditEvent.findFirstOrThrow({
      where: { action: 'FILE_UPLOADED', resourceId: key.slice(0, 100) },
    });
    expect(audit).toMatchObject({
      actorUserId: mobile.userId,
      organizationId: CINTI,
      sourceDeviceId: mobile.deviceId,
    });

    // Si se perdió la respuesta final, el HEAD da la key
    await new Promise((r) => setTimeout(r, 50));
    const after = await tus('head', location, mobile);
    expect(after.status).toBe(200);
    expect(after.headers['x-upload-key']).toBe(key);
  });

  it('el mismo archivo otra vez por tus → la key existente y un solo objeto', async () => {
    const file = pdf();
    const first = await create(mobile, file);
    const firstKey = (
      await uploadAll(mobile, first.headers.location as string, file)
    ).headers['x-upload-key'];
    const second = await create(mobile, file);
    const done = await uploadAll(
      mobile,
      second.headers.location as string,
      file,
    );
    expect(done.headers['x-upload-key']).toBe(firstKey);
    expect(
      await prisma.uploadedFile.count({ where: { sha256: sha(file) } }),
    ).toBe(1);
  });

  it('huella declarada distinta → 422 FILE_HASH_MISMATCH y nada guardado', async () => {
    const file = pdf();
    const created = await create(mobile, file, { sha256: 'a'.repeat(64) });
    expect(created.status).toBe(201);
    const done = await uploadAll(
      mobile,
      created.headers.location as string,
      file,
    );
    expect(done.status).toBe(422);
    expect(JSON.parse(done.text).error.code).toBe('FILE_HASH_MISMATCH');
    expect(
      await prisma.uploadedFile.count({ where: { sha256: sha(file) } }),
    ).toBe(0);
  });

  it('declarado PDF con contenido de otro tipo → 422 FILE_TYPE_NOT_ALLOWED', async () => {
    const file = Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      randomBytes(1024),
    ]);
    const created = await create(mobile, file);
    const done = await uploadAll(
      mobile,
      created.headers.location as string,
      file,
    );
    expect(done.status).toBe(422);
    expect(JSON.parse(done.text).error.code).toBe('FILE_TYPE_NOT_ALLOWED');
  });

  it('metadatos inválidos o tamaño mayor que el del tipo → 422 / 413 al crear', async () => {
    const file = pdf();
    const bad = await create(mobile, file, { sha256: 'NO', folder: '../x' });
    expect(bad.status).toBe(422);
    expect(
      (JSON.parse(bad.text).error.details as { field: string }[]).map(
        (d) => d.field,
      ),
    ).toEqual(expect.arrayContaining(['sha256', 'folder']));
    const image = await tus('post', '/v1/uploads/tus', mobile)
      .set('Upload-Length', String(6 * 1024 * 1024))
      .set(
        'Upload-Metadata',
        metadata({
          filename: 'f.jpg',
          mimeType: 'image/jpeg',
          sha256: 'a'.repeat(64),
          folder: 'fotos',
        }),
      );
    expect(image.status).toBe(413);
  });

  it('la subida de otra bodega o de otra persona no existe (404); sin acceso → 401', async () => {
    const file = pdf();
    const created = await create(mobile, file);
    const location = created.headers.location as string;
    expect((await tus('head', location, altos)).status).toBe(404);
    expect((await patch(colleague, location, file, 0)).status).toBe(404);
    const anonymous = await http()
      .head(location)
      .set('X-Forwarded-For', nextIp())
      .set('Tus-Resumable', '1.0.0');
    expect(anonymous.status).toBe(401);
    // Sin X-Device-Id, una sesión móvil no vale
    expect((await tus('head', location, { token: mobile.token })).status).toBe(
      401,
    );
  });

  it('acceso revocado a mitad de la subida → 401 en el siguiente PATCH', async () => {
    const file = pdf();
    const created = await create(mobile, file);
    const location = created.headers.location as string;
    expect((await patch(mobile, location, file, 0)).status).toBe(204);
    await app.get(SessionsService).revoke(mobile.sessionId, 'LOGOUT');
    const next = await patch(mobile, location, file, CHUNK);
    expect(next.status).toBe(401);
    expect(JSON.parse(next.text).error.code).toBe('AUTH_SESSION_REVOKED');
  });
});
