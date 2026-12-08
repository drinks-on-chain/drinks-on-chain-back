import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JobHandler, ScheduledTask } from '@shared/queue/job-handler';
import { createTusDatastore, tusSettingsFromConfig } from '../tus/tus.config';

export const TUS_EXPIRED_CLEANUP_TASK = 'uploads.tus-expired-cleanup';

/**
 * Tarea horaria (B-13): borra las subidas por tus incompletas que superaron
 * `TUS_EXPIRATION_HOURS` (72 h). Las terminadas ya se borraron al pasar a su
 * `key`. Sin `TUS_ENABLED=true` no hace nada. Idempotente.
 */
@Injectable()
@ScheduledTask({
  name: TUS_EXPIRED_CLEANUP_TASK,
  pattern: '41 * * * *',
  description: 'Limpieza horaria de las subidas reanudables (tus) caducadas',
})
export class TusExpiredCleanupTask implements JobHandler {
  private readonly logger = new Logger(TusExpiredCleanupTask.name);

  constructor(private readonly config: ConfigService) {}

  async handle(): Promise<void> {
    const removed = await this.run();
    if (removed !== null) {
      this.logger.log(`Subidas tus caducadas borradas: ${removed}`);
    }
  }

  /** Subidas borradas, o `null` si tus está apagado. */
  async run(): Promise<number | null> {
    const settings = tusSettingsFromConfig(this.config);
    if (!settings.enabled) return null;
    return createTusDatastore(this.config, settings).deleteExpired();
  }
}
