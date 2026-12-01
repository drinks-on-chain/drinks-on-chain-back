import { Module } from '@nestjs/common';
import { PrismaModule } from '@shared/prisma/prisma.module';
import { UploadsOrphanCleanupTask } from './uploads-orphan-cleanup.task';

/**
 * Tareas de las subidas en el worker (B-07): `uploads.orphan-cleanup`. Solo
 * lo carga el worker (src/worker/worker.module.ts · JOB_MODULES).
 */
@Module({
  imports: [PrismaModule],
  providers: [UploadsOrphanCleanupTask],
  exports: [UploadsOrphanCleanupTask],
})
export class UploadsJobsModule {}
