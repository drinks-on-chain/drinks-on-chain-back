import { Module } from '@nestjs/common';
import { PrismaModule } from '@shared/prisma/prisma.module';
import { UploadsOrphanCleanupTask } from './uploads-orphan-cleanup.task';
import { TusExpiredCleanupTask } from './tus-expired-cleanup.task';

/**
 * Tareas de las subidas en el worker: `uploads.orphan-cleanup` (B-07) y
 * `uploads.tus-expired-cleanup` (B-13). Solo
 * lo carga el worker (src/worker/worker.module.ts · JOB_MODULES).
 */
@Module({
  imports: [PrismaModule],
  providers: [UploadsOrphanCleanupTask, TusExpiredCleanupTask],
  exports: [UploadsOrphanCleanupTask, TusExpiredCleanupTask],
})
export class UploadsJobsModule {}
