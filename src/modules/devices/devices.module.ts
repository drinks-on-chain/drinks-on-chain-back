import { Module } from '@nestjs/common';
import { PrismaModule } from '@shared/prisma/prisma.module';
import { AuthModule } from '@modules/auth/auth.module';
import { MobileModule } from '@modules/mobile/mobile.module';
import {
  AccountDevicesController,
  CurrentDeviceController,
  TeamDevicesController,
} from './devices.controller';
import { DevicesService } from './devices.service';

/**
 * Dispositivos de la app móvil (B-05). El alta en el login
 * (`DeviceRegistryService`) la provee `AuthModule`; la comprobación de cada
 * petición está en `AccessTokenGuard`.
 */
@Module({
  imports: [PrismaModule, AuthModule, MobileModule],
  controllers: [
    CurrentDeviceController,
    AccountDevicesController,
    TeamDevicesController,
  ],
  providers: [DevicesService],
})
export class DevicesModule {}
