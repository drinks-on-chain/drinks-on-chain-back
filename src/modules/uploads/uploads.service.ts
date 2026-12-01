import { Inject, Injectable, Logger } from '@nestjs/common';
import { createHash, randomUUID } from 'crypto';
import { Prisma, UploadedFile } from '@prisma/client';
import { PrismaService } from '@shared/prisma/prisma.service';
import { AppException } from '@shared/exceptions/app.exception';
import { ErrorCode } from '@shared/exceptions/error-codes';
import { ValidationException } from '@shared/exceptions/validation.exception';
import { AuditService } from '@shared/audit/audit.service';
import { AuditAction } from '@shared/audit/audit.actions';
import {
  RequestContext,
  getRequestContext,
} from '@shared/context/request-context';
import {
  ObjectStorage,
  STORAGE_SERVICE,
  isSafeStorageKey,
} from '@shared/storage/storage.interface';
import {
  detectFileType,
  normalizeDeclaredMime,
} from '@shared/storage/file-type';
import {
  UploadByHashResponseDto,
  UploadResponseDto,
  SignedUrlResponseDto,
} from './dto/upload-response.dto';

/**
 * `purpose` de una subida de la app móvil que se enlazará a un registro
 * (B-07): si no se enlaza en `UPLOAD_ORPHAN_TTL_DAYS`, la limpieza la borra.
 * Lo que se sube sin `purpose` (el ERP) no se borra nunca.
 */
export const RECORD_ATTACHMENT_PURPOSE = 'record-attachment';
export const UPLOAD_PURPOSES = [RECORD_ATTACHMENT_PURPOSE] as const;

const SHA256_RE = /^[a-f0-9]{64}$/;

/** Opciones de una subida (B-07). */
export interface UploadOptions {
  purpose?: string;
  /** El archivo ya estaba subido: la respuesta lleva `Idempotent-Replayed`. */
  markReplayed?: () => void;
}

/** Prefijo de los archivos de la plataforma (personal sin bodega activa). */
const PLATFORM_PREFIX = 'platform';

function sanitizeFolder(folder?: string): string {
  const safe = (folder ?? '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 50);
  return safe.length > 0 ? safe.toLowerCase() : 'general';
}

function isPlatformActor(ctx: RequestContext | undefined): boolean {
  return ctx?.organizationType === 'PLATFORM';
}

/**
 * Subidas privadas (OPS-06, SE-04): solo personal (no consumidores), tipo real
 * por firma de bytes, límite por tipo, clave con prefijo de la organización
 * (`org/<id>/<carpeta>/<aaaa>/<mm>/<uuid>.<ext>`) y lectura por URL firmada.
 */
@Injectable()
export class UploadsService {
  private readonly logger = new Logger(UploadsService.name);

  constructor(
    @Inject(STORAGE_SERVICE) private readonly storage: ObjectStorage,
    private readonly audit: AuditService,
    private readonly prisma: PrismaService,
  ) {}

  /** Prefijo de la organización activa: `org/<id>`. */
  organizationPrefix(ctx = getRequestContext()): string {
    if (ctx?.audience !== 'STAFF') {
      throw new AppException(
        403,
        ErrorCode.FORBIDDEN,
        'Solo el personal de una organización puede subir archivos',
      );
    }
    if (ctx.organizationId) return `org/${ctx.organizationId}`;
    if (isPlatformActor(ctx)) return `org/${PLATFORM_PREFIX}`;
    throw new AppException(
      403,
      ErrorCode.FORBIDDEN,
      'Necesitas una organización activa para subir archivos',
    );
  }

  /**
   * Sube un archivo. Desde B-07 se registra en `uploaded_files` por
   * organización y huella: el mismo contenido otra vez devuelve la `key` que
   * ya existía (mismo 201 y misma forma, con `Idempotent-Replayed: true`) sin
   * guardar otro objeto. Las subidas de la plataforma no se registran.
   */
  async upload(
    file: Express.Multer.File | undefined,
    folder?: string,
    options: UploadOptions = {},
  ): Promise<UploadResponseDto> {
    if (!file || !file.buffer || file.size === 0) {
      throw ValidationException.forField(
        'file',
        'Debe proporcionar un archivo en el campo multipart/form-data "file".',
      );
    }
    const prefix = this.organizationPrefix();

    const detected = detectFileType(file.buffer);
    const declared = normalizeDeclaredMime(file.mimetype);
    if (!detected || detected.mimeType !== declared) {
      throw new ValidationException(
        [
          {
            field: 'file',
            message: `Tipo de archivo no permitido: el contenido no es ${declared || 'un tipo admitido'}. Se admiten JPEG, PNG, WEBP, GIF y PDF.`,
          },
        ],
        'Tipo de archivo no permitido',
        ErrorCode.FILE_TYPE_NOT_ALLOWED,
      );
    }
    if (file.buffer.length > detected.maxBytes) {
      throw new AppException(
        413,
        ErrorCode.FILE_TOO_LARGE,
        `El archivo supera el máximo de ${Math.round(detected.maxBytes / (1024 * 1024))} MB para ${detected.mimeType}`,
      );
    }

    const sha256 = createHash('sha256').update(file.buffer).digest('hex');
    const originalName = (file.originalname ?? 'archivo')
      .replace(/[\r\n"]/g, '')
      .slice(0, 255);
    const ctx = getRequestContext();
    // Solo las subidas de una organización con persona identificada se registran
    const userId = ctx?.userId ?? null;
    const organizationId =
      isPlatformActor(ctx) || !userId ? null : (ctx?.organizationId ?? null);
    const pendingLink = options.purpose === RECORD_ATTACHMENT_PURPOSE;
    if (organizationId) {
      const existing = await this.prisma.uploadedFile.findUnique({
        where: { organizationId_sha256: { organizationId, sha256 } },
      });
      if (existing) {
        return this.replay(existing, pendingLink, originalName, options);
      }
    }

    const now = new Date();
    const key = [
      prefix,
      sanitizeFolder(folder),
      String(now.getUTCFullYear()),
      String(now.getUTCMonth() + 1).padStart(2, '0'),
      `${randomUUID()}${detected.extension}`,
    ].join('/');

    await this.storage.put(key, file.buffer, detected.mimeType);
    if (organizationId && userId) {
      try {
        await this.prisma.uploadedFile.create({
          data: {
            key,
            organizationId,
            sha256,
            sizeBytes: file.buffer.length,
            mimeType: detected.mimeType,
            uploadedByUserId: userId,
            pendingLink,
          },
        });
      } catch (error) {
        if (
          !(error instanceof Prisma.PrismaClientKnownRequestError) ||
          error.code !== 'P2002'
        ) {
          throw error;
        }
        // Otra subida del mismo archivo ganó: se borra la copia y se responde
        // con la suya
        await this.storage.delete(key).catch((cause: unknown) => {
          this.logger.warn(
            `No se pudo borrar la copia duplicada ${key}: ${cause instanceof Error ? cause.message : String(cause)}`,
          );
        });
        const winner = await this.prisma.uploadedFile.findUniqueOrThrow({
          where: { organizationId_sha256: { organizationId, sha256 } },
        });
        return this.replay(winner, pendingLink, originalName, options);
      }
    }

    await this.audit.recordStandalone({
      action: AuditAction.FILE_UPLOADED,
      resource: { type: 'file', id: key.slice(0, 100) },
      organizationId: getRequestContext()?.organizationId ?? null,
      after: {
        key,
        mimeType: detected.mimeType,
        sizeBytes: file.buffer.length,
        sha256,
        originalName,
      },
    });

    const signed = await this.storage.getSignedUrl(key);
    this.logger.log({
      message: 'Archivo subido',
      key,
      mimeType: detected.mimeType,
      sizeBytes: file.buffer.length,
    });
    return {
      url: signed.url,
      expiresAt: signed.expiresAt.toISOString(),
      key,
      originalName,
      mimeType: detected.mimeType,
      sizeBytes: file.buffer.length,
      sha256,
    };
  }

  /**
   * Respuesta de un archivo ya subido (B-07): la misma forma que una subida
   * nueva, sin bitácora. Si la subida anterior esperaba enlace y esta no
   * declara `purpose` (el ERP), deja de ser candidata a la limpieza.
   */
  private async replay(
    existing: UploadedFile,
    pendingLink: boolean,
    originalName: string,
    options: UploadOptions,
  ): Promise<UploadResponseDto> {
    if (existing.pendingLink && !pendingLink) {
      await this.prisma.uploadedFile.update({
        where: { key: existing.key },
        data: { pendingLink: false },
      });
    }
    options.markReplayed?.();
    const signed = await this.storage.getSignedUrl(existing.key);
    return {
      url: signed.url,
      expiresAt: signed.expiresAt.toISOString(),
      key: existing.key,
      originalName,
      mimeType: existing.mimeType,
      sizeBytes: existing.sizeBytes,
      sha256: existing.sha256,
    };
  }

  /**
   * Subida de la organización activa con esa huella (B-07): la app la
   * consulta antes de subir una foto. Nunca mira otras organizaciones.
   */
  async byHash(sha256: string): Promise<UploadByHashResponseDto> {
    if (!SHA256_RE.test(sha256)) {
      throw ValidationException.forField(
        'sha256',
        'sha256 debe ser una huella SHA-256 en hexadecimal (64 caracteres en minúsculas)',
      );
    }
    const ctx = getRequestContext();
    this.organizationPrefix(ctx);
    const organizationId = isPlatformActor(ctx) ? null : ctx?.organizationId;
    const found = organizationId
      ? await this.prisma.uploadedFile.findUnique({
          where: { organizationId_sha256: { organizationId, sha256 } },
          select: { key: true, sizeBytes: true, mimeType: true },
        })
      : null;
    if (!found) {
      throw new AppException(404, ErrorCode.NOT_FOUND, 'Archivo no encontrado');
    }
    return found;
  }

  /**
   * URL firmada nueva para un archivo de la organización activa (la
   * plataforma puede leer cualquiera). Otro prefijo o inexistente → 404.
   */
  async signedUrl(key: string): Promise<SignedUrlResponseDto> {
    const ctx = getRequestContext();
    const notFound = new AppException(
      404,
      ErrorCode.FILE_NOT_FOUND,
      'Archivo no encontrado',
    );
    if (!key || !isSafeStorageKey(key) || !key.startsWith('org/')) {
      throw notFound;
    }
    if (!isPlatformActor(ctx)) {
      const prefix = this.organizationPrefix(ctx);
      if (!key.startsWith(`${prefix}/`)) throw notFound;
    }
    if (!(await this.storage.exists(key))) throw notFound;
    const signed = await this.storage.getSignedUrl(key);
    return { key, url: signed.url, expiresAt: signed.expiresAt.toISOString() };
  }
}
