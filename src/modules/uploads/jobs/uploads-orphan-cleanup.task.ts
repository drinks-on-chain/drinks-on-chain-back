import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '@shared/prisma/prisma.service';
import { JobHandler, ScheduledTask } from '@shared/queue/job-handler';
import { createObjectStorage } from '@shared/storage/storage.module';
import {
  ObjectStorage,
  STORAGE_SERVICE,
} from '@shared/storage/storage.interface';

export const UPLOADS_ORPHAN_CLEANUP_TASK = 'uploads.orphan-cleanup';
/** Días que una subida de la app espera su enlace antes de borrarse. */
export const DEFAULT_UPLOAD_ORPHAN_TTL_DAYS = 14;
/** Mínimo admitido: una semana sin señal no debe perder fotos. */
export const MIN_UPLOAD_ORPHAN_TTL_DAYS = 7;
const BATCH_SIZE = 100;
const DAY_MS = 24 * 3600 * 1000;

/**
 * Tarea diaria (B-07): borra las subidas de la app móvil
 * (`purpose=record-attachment`) que nunca se enlazaron a un registro.
 *
 * - Solo mira `uploaded_files` con `pending_link = true`, sin `linked_at` y
 *   más antiguas que `UPLOAD_ORPHAN_TTL_DAYS`. Lo que sube el ERP (sin
 *   `purpose`) y lo subido antes de B-07 no está ahí: nunca se borra.
 * - Antes de borrar comprueba otra vez que la `key` no esté en un adjunto, un
 *   dictamen ni un análisis de laboratorio; si está, la marca enlazada.
 * - Borra el objeto y después la fila: si el almacenamiento falla, la fila se
 *   queda y se reintenta otro día. Es idempotente y segura con varias
 *   instancias (cada fila se borra una vez).
 */
@Injectable()
@ScheduledTask({
  name: UPLOADS_ORPHAN_CLEANUP_TASK,
  pattern: '23 3 * * *',
  description: 'Limpieza diaria de las fotos de la app que nunca se enlazaron',
})
export class UploadsOrphanCleanupTask implements JobHandler {
  private readonly logger = new Logger(UploadsOrphanCleanupTask.name);
  private storage: ObjectStorage | null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    @Optional() @Inject(STORAGE_SERVICE) storage?: ObjectStorage,
  ) {
    this.storage = storage ?? null;
  }

  async handle(): Promise<void> {
    const { deleted, kept } = await this.run();
    this.logger.log(
      `Subidas sin enlazar: ${deleted} borradas, ${kept} estaban enlazadas`,
    );
  }

  /** Días de espera (`UPLOAD_ORPHAN_TTL_DAYS`, mínimo 7). */
  get ttlDays(): number {
    const value = Number(
      this.config.get('UPLOAD_ORPHAN_TTL_DAYS') ??
        DEFAULT_UPLOAD_ORPHAN_TTL_DAYS,
    );
    return Number.isInteger(value) && value >= MIN_UPLOAD_ORPHAN_TTL_DAYS
      ? value
      : DEFAULT_UPLOAD_ORPHAN_TTL_DAYS;
  }

  async run(
    now: Date = new Date(),
  ): Promise<{ deleted: number; kept: number }> {
    const cutoff = new Date(now.getTime() - this.ttlDays * DAY_MS);
    let deleted = 0;
    let kept = 0;
    let cursor: string | undefined;
    for (;;) {
      const batch = await this.prisma.uploadedFile.findMany({
        where: {
          pendingLink: true,
          linkedAt: null,
          createdAt: { lt: cutoff },
          ...(cursor && { key: { gt: cursor } }),
        },
        orderBy: { key: 'asc' },
        take: BATCH_SIZE,
        select: { key: true, organizationId: true },
      });
      if (batch.length === 0) break;
      cursor = batch[batch.length - 1].key;
      for (const file of batch) {
        if (await this.isReferenced(file.key)) {
          await this.prisma.uploadedFile.updateMany({
            where: { key: file.key },
            data: { pendingLink: false, linkedAt: now },
          });
          kept++;
          continue;
        }
        try {
          await (await this.objectStorage()).delete(file.key);
        } catch (error) {
          this.logger.warn(
            `No se pudo borrar ${file.key} del almacenamiento: ${error instanceof Error ? error.message : String(error)}`,
          );
          continue;
        }
        await this.prisma.uploadedFile.deleteMany({
          where: { key: file.key, pendingLink: true, linkedAt: null },
        });
        deleted++;
      }
      if (batch.length < BATCH_SIZE) break;
    }
    return { deleted, kept };
  }

  /** Defensa ante un enlace que no marcó `linked_at`. */
  private async isReferenced(key: string): Promise<boolean> {
    const [attachment, decision, lab] = await Promise.all([
      this.prisma.lotAttachment.findFirst({
        where: { key },
        select: { id: true },
      }),
      this.prisma.phytoDecision.findFirst({
        where: { inspectionReportKey: key },
        select: { id: true },
      }),
      this.prisma.batchLabAnalysis.findFirst({
        where: { laboratoryReportKey: key },
        select: { id: true },
      }),
    ]);
    return Boolean(attachment || decision || lab);
  }

  private async objectStorage(): Promise<ObjectStorage> {
    if (!this.storage) {
      const storage = createObjectStorage(this.config);
      await storage.ensureReady();
      this.storage = storage;
    }
    return this.storage;
  }
}
