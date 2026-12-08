import { createHash, randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Readable } from 'node:stream';
import { Inject, Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { HttpAdapterHost } from '@nestjs/core';
import { DataStore, Server, Upload } from '@tus/server';
import type { Request, Response } from 'express';
import type Redis from 'ioredis';
import { isUUID } from 'class-validator';
import {
  AppException,
  RetryAfterException,
} from '@shared/exceptions/app.exception';
import { ErrorCode } from '@shared/exceptions/error-codes';
import { ValidationException } from '@shared/exceptions/validation.exception';
import type { AuthenticatedUser } from '@shared/decorators/current-user.decorator';
import { buildApiErrorResponse } from '@shared/filters/global-exception.filter';
import {
  getRequestContext,
  runWithRequestContext,
} from '@shared/context/request-context';
import { SESSION_REDIS } from '@modules/auth/sessions/session-redis';
import {
  ALLOWED_FILE_TYPES,
  MAX_UPLOAD_BYTES,
  normalizeDeclaredMime,
} from '@shared/storage/file-type';
import {
  AccessTokenVerifier,
  bearerToken,
  DEVICE_ID_HEADER,
} from '@modules/auth/guards/access-token.guard';
import { sessionUnauthorized } from '@modules/auth/sessions/sessions.service';
import { RECORD_ATTACHMENT_PURPOSE, UploadsService } from '../uploads.service';
import {
  createTusDatastore,
  TUS_CREATE_PER_MINUTE,
  TUS_PATCH_PER_MINUTE,
  TUS_PATH,
  TusSettings,
  tusSettingsFromConfig,
} from './tus.config';

const SHA256_RE = /^[a-f0-9]{64}$/;
const FOLDER_RE = /^[a-zA-Z0-9_-]{1,50}$/;
const MAX_FILENAME = 255;
const UPLOAD_KEY_HEADER = 'X-Upload-Key';
const TUS_RESUMABLE = '1.0.0';

/** Petición de tus con la persona ya autenticada. */
type TusRequest = IncomingMessage & { tusUser?: AuthenticatedUser };

/** Lo que tus devuelve al cliente cuando un gancho falla. */
interface TusError {
  status_code: number;
  body: string;
}

/**
 * Subida reanudable por tus 1.0 (B-13) en `/v1/uploads/tus`. Corre fuera de
 * Nest (tus responde con su protocolo), así que hace a mano lo que Nest hace
 * solo en el resto de rutas:
 * - autentica **cada** petición con `AccessTokenVerifier` (el mismo del guard
 *   global, `X-Device-Id` incluido) y exige personal de una bodega;
 * - límites por persona (600 `PATCH` y 30 creaciones por minuto);
 * - cada subida es de su persona y su bodega: otra → 404;
 * - abre el contexto de la petición para que la bitácora tenga actor,
 *   organización y dispositivo.
 * Al terminar comprueba la huella declarada y entrega el archivo a
 * `UploadsService.upload`: mismo tipo verificado por bytes, mismos límites,
 * misma `key`, misma deduplicación (B-07) y misma bitácora que
 * `POST /v1/uploads`.
 */
@Injectable()
export class TusUploadsService implements OnModuleInit {
  private readonly logger = new Logger(TusUploadsService.name);
  private readonly settings: TusSettings;
  private datastore: DataStore | null = null;
  private server: Server | null = null;

  constructor(
    private readonly adapterHost: HttpAdapterHost,
    private readonly config: ConfigService,
    private readonly verifier: AccessTokenVerifier,
    private readonly uploads: UploadsService,
    // Cliente con cola sin conexión: las marcas de propiedad no son caché
    @Inject(SESSION_REDIS) private readonly redis: Redis,
  ) {
    this.settings = tusSettingsFromConfig(config);
  }

  /**
   * Se monta en Express al iniciar el módulo: después de las rutas de Nest y
   * antes de su manejador de 404. Con `TUS_ENABLED=false` no se monta nada.
   */
  onModuleInit(): void {
    if (!this.settings.enabled) return;
    const datastore = createTusDatastore(this.config, this.settings);
    this.datastore = datastore;
    this.server = new Server({
      path: TUS_PATH,
      datastore,
      relativeLocation: true,
      maxSize: MAX_UPLOAD_BYTES,
      namingFunction: () => randomUUID(),
      onUploadCreate: (req, res, upload) =>
        this.onUploadCreate(req, res, upload),
      onUploadFinish: (req, res, upload) =>
        this.onUploadFinish(req, res, upload),
    });
    const instance = this.adapterHost.httpAdapter.getInstance<{
      all(path: RegExp, handler: (req: Request, res: Response) => void): void;
    }>();
    instance.all(/^\/v1\/uploads\/tus(\/.*)?$/, (req, res) => {
      void this.handle(req, res);
    });
    this.logger.log(`Subidas reanudables (tus) en ${TUS_PATH}`);
  }

  /** Cada petición del protocolo: autenticación, límites y propiedad. */
  private async handle(req: Request, res: Response): Promise<void> {
    const server = this.server as Server;
    if (req.method === 'OPTIONS') {
      await server.handle(req, res);
      return;
    }
    try {
      const user = await this.authenticate(req);
      (req as TusRequest).tusUser = user;
      const id = uploadIdOf(req.originalUrl ?? req.url);
      if (req.method === 'POST') {
        await this.rateLimit('create', user.id, TUS_CREATE_PER_MINUTE);
      } else if (req.method === 'PATCH') {
        await this.rateLimit('patch', user.id, TUS_PATCH_PER_MINUTE);
        const length = Number(req.headers['content-length'] ?? 0);
        if (length > this.settings.chunkMaxBytes) {
          throw new AppException(
            413,
            ErrorCode.FILE_TOO_LARGE,
            `Cada trozo puede tener como máximo ${this.settings.chunkMaxBytes} bytes`,
          );
        }
      }
      if (id) {
        await this.assertOwner(id, user);
        if (req.method === 'HEAD' && (await this.replyIfDone(id, res))) return;
      }
      const ctx = getRequestContext();
      await runWithRequestContext(
        {
          correlationId: ctx?.correlationId ?? null,
          ip: req.ip ?? null,
          clientApp: ctx?.clientApp ?? null,
          userId: user.id,
          organizationId: user.organizationId,
          organizationType: user.organizationType,
          role: user.role,
          sessionId: user.sessionId,
          audience: user.audience,
          deviceId: user.deviceId ?? null,
        },
        () => server.handle(req, res),
      );
    } catch (error) {
      await this.sendError(req, res, error);
    }
  }

  /** El mismo acceso que el resto de la API; solo personal de una bodega. */
  private async authenticate(req: Request): Promise<AuthenticatedUser> {
    const token = bearerToken(req);
    if (!token) {
      throw sessionUnauthorized(
        ErrorCode.AUTH_TOKEN_INVALID,
        'Token de acceso ausente',
      );
    }
    const user = await this.verifier.verify(
      token,
      req.headers[DEVICE_ID_HEADER],
    );
    if (
      user.audience !== 'STAFF' ||
      user.organizationType !== 'WINERY' ||
      !user.organizationId
    ) {
      throw new AppException(
        403,
        ErrorCode.AUTH_INSUFFICIENT_PERMISSIONS,
        'Las subidas reanudables son solo para el personal de una bodega',
      );
    }
    return user;
  }

  /** Contador por persona y minuto en Redis (tus no pasa por el throttler). */
  private async rateLimit(
    kind: 'create' | 'patch',
    userId: string,
    limit: number,
  ): Promise<void> {
    const minute = Math.floor(Date.now() / 60_000);
    const key = `tus:rl:${kind}:${userId}:${minute}`;
    const count = await this.redis.incr(key);
    if (count === 1) await this.redis.expire(key, 120);
    if (count > limit) {
      const retryAfter = Math.max(1, 60 - Math.floor((Date.now() / 1000) % 60));
      throw new RetryAfterException(
        ErrorCode.TOO_MANY_REQUESTS,
        'Demasiadas peticiones de subida: espera un momento',
        retryAfter,
      );
    }
  }

  private ownerKey(id: string): string {
    return `tus:owner:${id}`;
  }

  private doneKey(id: string): string {
    return `tus:done:${id}`;
  }

  /** Vida de las marcas de una subida: su caducidad más una hora. */
  private get markTtlSeconds(): number {
    return (this.settings.expirationHours + 1) * 3600;
  }

  /** Una subida de otra organización o de otra persona no existe (404). */
  private async assertOwner(
    id: string,
    user: AuthenticatedUser,
  ): Promise<void> {
    const owner = await this.redis.get(this.ownerKey(id));
    if (owner !== `${user.organizationId}:${user.id}`) {
      throw new AppException(404, ErrorCode.NOT_FOUND, 'Subida no encontrada');
    }
  }

  /** `HEAD` de una subida ya terminada: su desplazamiento final y su `key`. */
  private async replyIfDone(id: string, res: Response): Promise<boolean> {
    const raw = await this.redis.get(this.doneKey(id));
    if (!raw) return false;
    const done = JSON.parse(raw) as { key: string; length: number };
    res.status(200);
    res.setHeader('Tus-Resumable', TUS_RESUMABLE);
    res.setHeader('Upload-Offset', String(done.length));
    res.setHeader('Upload-Length', String(done.length));
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader(UPLOAD_KEY_HEADER, done.key);
    res.end();
    return true;
  }

  // ── Ganchos de tus ────────────────────────────────────────────────────────

  /** Metadatos obligatorios y tamaño del tipo, antes de reservar espacio. */
  private async onUploadCreate(
    req: IncomingMessage,
    res: ServerResponse,
    upload: Upload,
  ): Promise<ServerResponse> {
    try {
      const user = (req as TusRequest).tusUser as AuthenticatedUser;
      const meta = upload.metadata ?? {};
      const errors: { field: string; message: string }[] = [];
      const filename = meta.filename ?? '';
      const mimeType = normalizeDeclaredMime(meta.mimeType ?? '');
      const type = ALLOWED_FILE_TYPES.find((t) => t.mimeType === mimeType);
      if (!filename || filename.length > MAX_FILENAME) {
        errors.push({
          field: 'filename',
          message: 'filename es obligatorio (máx. 255)',
        });
      }
      if (!type) {
        errors.push({
          field: 'mimeType',
          message: 'mimeType debe ser JPEG, PNG, WEBP, GIF o PDF',
        });
      }
      if (!SHA256_RE.test(meta.sha256 ?? '')) {
        errors.push({
          field: 'sha256',
          message:
            'sha256 debe ser una huella SHA-256 en hexadecimal (minúsculas)',
        });
      }
      if (!FOLDER_RE.test(meta.folder ?? '')) {
        errors.push({
          field: 'folder',
          message: 'folder: letras, números, "-" y "_" (máx. 50)',
        });
      }
      if (meta.clientRecordId && !isUUID(meta.clientRecordId)) {
        errors.push({
          field: 'clientRecordId',
          message: 'clientRecordId debe ser un UUID',
        });
      }
      if (upload.size === undefined) {
        errors.push({
          field: 'Upload-Length',
          message: 'Upload-Length es obligatorio (sin Upload-Defer-Length)',
        });
      }
      if (errors.length > 0) throw new ValidationException(errors);
      if (type && upload.size !== undefined && upload.size > type.maxBytes) {
        throw new AppException(
          413,
          ErrorCode.FILE_TOO_LARGE,
          `El archivo supera el máximo de ${Math.round(type.maxBytes / (1024 * 1024))} MB para ${type.mimeType}`,
        );
      }
      await this.redis.set(
        this.ownerKey(upload.id),
        `${user.organizationId}:${user.id}`,
        'EX',
        this.markTtlSeconds,
      );
      return res;
    } catch (error) {
      throw this.tusError(req, error);
    }
  }

  /**
   * Subida completa: huella, y el resto como `POST /v1/uploads` (tipo por
   * bytes, límites, `key`, deduplicación, registro con `pendingLink`,
   * bitácora). Después se borra la subida de tus.
   */
  private async onUploadFinish(
    req: IncomingMessage,
    res: ServerResponse,
    upload: Upload,
  ): Promise<{
    res: ServerResponse;
    status_code: number;
    headers: Record<string, string>;
  }> {
    const meta = upload.metadata ?? {};
    try {
      const buffer = await this.readUpload(upload.id);
      const sha256 = createHash('sha256').update(buffer).digest('hex');
      if (sha256 !== meta.sha256) {
        throw new AppException(
          422,
          ErrorCode.FILE_HASH_MISMATCH,
          'La huella del archivo no coincide con la declarada: súbelo de nuevo',
          [{ field: 'sha256', message: 'La huella no coincide' }],
        );
      }
      const result = await this.uploads.upload(
        {
          buffer,
          size: buffer.length,
          mimetype: normalizeDeclaredMime(meta.mimeType ?? ''),
          originalname: meta.filename ?? 'archivo',
        } as Express.Multer.File,
        meta.folder ?? undefined,
        { purpose: RECORD_ATTACHMENT_PURPOSE },
      );
      await this.redis.set(
        this.doneKey(upload.id),
        JSON.stringify({ key: result.key, length: buffer.length }),
        'EX',
        this.markTtlSeconds,
      );
      return {
        res,
        status_code: 204,
        headers: {
          [UPLOAD_KEY_HEADER]: result.key,
          'Access-Control-Expose-Headers': UPLOAD_KEY_HEADER,
        },
      };
    } catch (error) {
      throw this.tusError(req, error);
    } finally {
      // El archivo ya está en su `key` (o se descartó): fuera la subida
      setImmediate(() => {
        this.datastore?.remove(upload.id).catch((cause: unknown) => {
          this.logger.warn(
            `No se pudo borrar la subida tus ${upload.id}: ${cause instanceof Error ? cause.message : String(cause)}`,
          );
        });
      });
    }
  }

  private async readUpload(id: string): Promise<Buffer> {
    const store = this.datastore as unknown as {
      read(id: string): Readable | Promise<Readable>;
    };
    const stream = await store.read(id);
    const chunks: Buffer[] = [];
    for await (const chunk of stream) {
      chunks.push(
        Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string),
      );
    }
    return Buffer.concat(chunks);
  }

  // ── Errores ───────────────────────────────────────────────────────────────

  /** Error de un gancho para tus: el envoltorio de error estándar en JSON. */
  private tusError(req: IncomingMessage, error: unknown): TusError {
    const body = buildApiErrorResponse(error, req.url ?? TUS_PATH);
    if (body.statusCode >= 500) {
      this.logger.error(
        `Subida tus: ${body.error.code}`,
        error instanceof Error ? error.stack : String(error),
      );
    }
    return { status_code: body.statusCode, body: JSON.stringify(body) };
  }

  /** Error antes de llegar a tus (acceso, límites, propiedad). */
  private async sendError(
    req: Request,
    res: Response,
    error: unknown,
  ): Promise<void> {
    if (res.headersSent) return;
    await this.discardBody(req, res);
    const body = buildApiErrorResponse(error, req.originalUrl ?? TUS_PATH);
    if (body.statusCode >= 500) {
      this.logger.error(
        `Subida tus: ${body.error.code}`,
        error instanceof Error ? error.stack : String(error),
      );
    }
    if (error instanceof RetryAfterException) {
      res.setHeader('Retry-After', String(error.retryAfterSeconds));
    }
    res.setHeader('Tus-Resumable', TUS_RESUMABLE);
    res.status(body.statusCode).json(body);
  }

  /**
   * Un `PATCH` rechazado antes de leer su trozo: se descarta el cuerpo para
   * que el cliente reciba la respuesta (sin esto Node corta la conexión a
   * mitad del envío y el cliente ve `ECONNRESET` en vez del 401/404). Si el
   * trozo es mayor que el permitido no se lee: se responde y se cierra.
   */
  private discardBody(req: Request, res: Response): Promise<void> {
    const length = Number(req.headers['content-length'] ?? 0);
    if (req.complete || !(length > 0)) return Promise.resolve();
    if (length > this.settings.chunkMaxBytes) {
      res.setHeader('Connection', 'close');
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      req.once('end', resolve);
      req.once('error', () => resolve());
      req.once('close', resolve);
      req.resume();
    });
  }
}

/** Id de la subida en `/v1/uploads/tus/<id>` (sin consulta); `null` si no hay. */
export function uploadIdOf(url: string): string | null {
  const path = url.split('?')[0];
  if (!path.startsWith(`${TUS_PATH}/`)) return null;
  const id = path.slice(TUS_PATH.length + 1);
  return id.length > 0 && !id.includes('/') ? id : null;
}
