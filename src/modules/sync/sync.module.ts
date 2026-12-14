import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaModule } from '@shared/prisma/prisma.module';
import { HarvestBatchesModule } from '@modules/harvest-batches/harvest-batches.module';
import { LotViewsModule } from '@modules/lots/views/lot-views.module';
import { MaturitySamplesModule } from '@modules/maturity-samples/maturity-samples.module';
import { TerroirsModule } from '@modules/terroirs/terroirs.module';
import { TraceabilityModule } from '@modules/traceability/traceability.module';
import { SyncPushService } from './sync-push.service';
import { SyncController } from './sync.controller';
import { SyncPullService } from './sync-pull.service';
import { SYNC_SETTINGS, syncSettingsFromConfig } from './sync.config';

/**
 * Sincronización de la app móvil: descarga incremental (`GET /v1/sync/pull`,
 * B-02) y envío en lote (`POST /v1/sync/push`, B-11).
 */
@Module({
  imports: [
    PrismaModule,
    TerroirsModule,
    HarvestBatchesModule,
    LotViewsModule,
    TraceabilityModule,
    MaturitySamplesModule,
  ],
  controllers: [SyncController],
  providers: [
    {
      provide: SYNC_SETTINGS,
      inject: [ConfigService],
      useFactory: syncSettingsFromConfig,
    },
    SyncPullService,
    SyncPushService,
  ],
})
export class SyncModule {}
