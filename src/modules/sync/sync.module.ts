import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaModule } from '@shared/prisma/prisma.module';
import { HarvestBatchesModule } from '@modules/harvest-batches/harvest-batches.module';
import { LotViewsModule } from '@modules/lots/views/lot-views.module';
import { TerroirsModule } from '@modules/terroirs/terroirs.module';
import { SyncController } from './sync.controller';
import { SyncPullService } from './sync-pull.service';
import { SYNC_SETTINGS, syncSettingsFromConfig } from './sync.config';

/** Descarga incremental de la app móvil (B-02): `GET /v1/sync/pull`. */
@Module({
  imports: [PrismaModule, TerroirsModule, HarvestBatchesModule, LotViewsModule],
  controllers: [SyncController],
  providers: [
    {
      provide: SYNC_SETTINGS,
      inject: [ConfigService],
      useFactory: syncSettingsFromConfig,
    },
    SyncPullService,
  ],
})
export class SyncModule {}
