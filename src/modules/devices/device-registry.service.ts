import { Injectable } from '@nestjs/common';
import { Device, DevicePlatformEnum } from '@prisma/client';
import { AUDIT_TX_OPTIONS, AuditService } from '@shared/audit/audit.service';
import { AuditAction } from '@shared/audit/audit.actions';
import { PrismaService } from '@shared/prisma/prisma.service';
import {
  deviceRevokedError,
  revocationMeta,
} from '@modules/auth/sessions/session-revoked-error';

/** Lo que la app envía en `POST /v1/auth/login` (`device`, B-04). */
export interface LoginDeviceInfo {
  installationId: string;
  platform: DevicePlatformEnum;
  model?: string | null;
  osVersion?: string | null;
  appVersion?: string | null;
  name?: string | null;
}

/**
 * Alta o actualización del dispositivo al iniciar sesión desde la app (B-05).
 * Lo provee `AuthModule` (lo usa el login); vive con los dispositivos para
 * que las reglas estén juntas.
 */
@Injectable()
export class DeviceRegistryService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  /**
   * El dispositivo es por persona e instalación: otra persona en el mismo
   * teléfono es otro `Device`. La primera vez se registra en la bitácora
   * (`DEVICE_REGISTERED`). Con una revocación vigente:
   * - de la propia persona (`organizationId` nulo) → se levanta y sigue;
   * - de la dirección de la bodega en la que entra → 401 `AUTH_DEVICE_REVOKED`
   *   (la dirección tiene que levantarla).
   */
  async registerForLogin(
    userId: string,
    organizationId: string | null,
    info: LoginDeviceInfo,
  ): Promise<Device> {
    const data = {
      platform: info.platform,
      model: info.model ?? null,
      osVersion: info.osVersion ?? null,
      appVersion: info.appVersion ?? null,
      name: info.name?.trim() || null,
    };
    return this.prisma.$transaction(async (tx) => {
      const existing = await tx.device.findUnique({
        where: {
          userId_installationId: {
            userId,
            installationId: info.installationId,
          },
        },
      });
      const now = new Date();
      if (!existing) {
        const device = await tx.device.create({
          data: {
            userId,
            installationId: info.installationId,
            ...data,
            firstSeenAt: now,
            lastSeenAt: now,
          },
        });
        await this.audit.record(tx, {
          action: AuditAction.DEVICE_REGISTERED,
          resource: { type: 'device', id: device.id },
          organizationId,
          actor: { userId },
          source: { deviceId: device.id },
          after: {
            platform: device.platform,
            model: device.model,
            osVersion: device.osVersion,
            appVersion: device.appVersion,
            name: device.name,
          },
        });
        return device;
      }

      if (organizationId) {
        const byOrganization = await tx.deviceRevocation.findFirst({
          where: { deviceId: existing.id, organizationId, liftedAt: null },
          orderBy: { revokedAt: 'desc' },
        });
        if (byOrganization) {
          throw deviceRevokedError(revocationMeta(byOrganization));
        }
      }
      // Revocada por la propia persona: un login nuevo la levanta
      await tx.deviceRevocation.updateMany({
        where: { deviceId: existing.id, organizationId: null, liftedAt: null },
        data: { liftedAt: now },
      });
      return tx.device.update({
        where: { id: existing.id },
        data: { ...data, lastSeenAt: now },
      });
    }, AUDIT_TX_OPTIONS);
  }
}
