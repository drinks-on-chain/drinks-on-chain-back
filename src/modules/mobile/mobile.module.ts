import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { MobileConfigController } from './mobile-config.controller';
import { MOBILE_CONFIG, mobileConfigFromConfig } from './mobile.config';

/** Configuración remota de la app móvil (B-10); la usa también el latido (B-05). */
@Module({
  controllers: [MobileConfigController],
  providers: [
    {
      provide: MOBILE_CONFIG,
      inject: [ConfigService],
      useFactory: mobileConfigFromConfig,
    },
  ],
  exports: [MOBILE_CONFIG],
})
export class MobileModule {}
