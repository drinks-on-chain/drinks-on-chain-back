import { Inject, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { DeviceRevocation } from '@prisma/client';
import { AUDIT_TX_OPTIONS, AuditService } from '@shared/audit/audit.service';
import { AuditAction } from '@shared/audit/audit.actions';
import { AppException } from '@shared/exceptions/app.exception';
import { ErrorCode } from '@shared/exceptions/error-codes';
import type { AuthenticatedUser } from '@shared/decorators/current-user.decorator';
import { PrismaService } from '@shared/prisma/prisma.service';
import {
  PaginationQueryDto,
  toPage,
  toPrismaPage,
} from '@shared/dto/pagination-query.dto';
import type { Paginated } from '@shared/interfaces/api-response.interface';
import { AccessTokenService } from '@modules/auth/sessions/access-token.service';
import { MOBILE_CONFIG, MobileConfigView } from '@modules/mobile/mobile.config';
import {
  RevocationReason,
  SessionsService,
} from '@modules/auth/sessions/sessions.service';
import { summarizePending } from './domain/pending-summary';
import type {
  DeviceDto,
  DeviceRevocationDto,
  HeartbeatDto,
  HeartbeatResponseDto,
  RevokeOwnDeviceDto,
  RevokeTeamDeviceDto,
  TeamDeviceDto,
} from './dto/devices.dto';

/**
 * Dispositivos de la app móvil (B-05): latido, lista y revocación por la
 * persona (todas las bodegas) o por la dirección (solo su bodega), y la
 * confirmación del borrado remoto.
 */
@Injectable()
export class DevicesService {
  private readonly logger = new Logger(DevicesService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly sessions: SessionsService,
    private readonly accessTokens: AccessTokenService,
    @Inject(MOBILE_CONFIG) private readonly mobile: MobileConfigView,
  ) {}

  // ── Latido ────────────────────────────────────────────────────────────────

  /**
   * Reemplaza el resumen de pendientes del dispositivo en la bodega activa y
   * anota versión y desfase del reloj. Telemetría: sin bitácora. La versión
   * sale del cuerpo o, si no viene, de `X-App-Version` (B-10): solo se
   * registra, nunca se usa para rechazar nada.
   */
  async heartbeat(
    user: AuthenticatedUser,
    dto: HeartbeatDto,
    headerVersion?: string | null,
  ): Promise<HeartbeatResponseDto> {
    const appVersion = dto.appVersion ?? appVersionHeader(headerVersion);
    const deviceId = this.mobileDevice(user);
    const wineryId = user.organizationId;
    const lotIds = [
      ...new Set(
        dto.pending
          .map((p) => p.lotId)
          .filter((id): id is string => id !== null),
      ),
    ];
    await this.prisma.$transaction(async (tx) => {
      const now = new Date();
      if (wineryId) {
        const lots = lotIds.length
          ? await tx.lot.findMany({
              where: { id: { in: lotIds }, wineryId },
              select: { id: true },
            })
          : [];
        const summary = summarizePending(
          dto.pending.map((p) => ({
            lotId: p.lotId,
            count: p.count,
            oldestPendingAt: new Date(p.oldestPendingAt),
          })),
          new Set(lots.map((l) => l.id)),
        );
        await tx.devicePendingSummary.deleteMany({
          where: { deviceId, wineryId },
        });
        if (summary.length > 0) {
          await tx.devicePendingSummary.createMany({
            data: summary.map((p) => ({
              deviceId,
              wineryId,
              lotId: p.lotId,
              pendingCount: p.count,
              oldestPendingAt: p.oldestPendingAt,
              reportedAt: now,
            })),
          });
        }
      }
      await tx.device.update({
        where: { id: deviceId },
        data: {
          lastHeartbeatAt: now,
          lastSeenAt: now,
          ...(appVersion !== undefined && { appVersion }),
          ...(dto.clockOffsetMs !== undefined && {
            clockOffsetMs: dto.clockOffsetMs,
          }),
        },
      });
    });
    return {
      wipe: false,
      minSupportedVersion: this.mobile.minSupportedVersion,
      maxOfflineDays: this.mobile.maxOfflineDays,
    };
  }

  // ── Cuenta: mis dispositivos ──────────────────────────────────────────────

  async listMine(
    userId: string,
    query: PaginationQueryDto,
  ): Promise<Paginated<DeviceDto>> {
    const where = { userId };
    const [devices, total] = await Promise.all([
      this.prisma.device.findMany({
        where,
        ...toPrismaPage(query),
        orderBy: [{ lastSeenAt: 'desc' }, { id: 'asc' }],
        include: {
          revocations: {
            where: { liftedAt: null },
            orderBy: { revokedAt: 'desc' },
          },
        },
      }),
      this.prisma.device.count({ where }),
    ]);
    const items = devices.map((d) => ({
      id: d.id,
      installationId: d.installationId,
      platform: d.platform,
      model: d.model,
      osVersion: d.osVersion,
      appVersion: d.appVersion,
      name: d.name,
      firstSeenAt: d.firstSeenAt.toISOString(),
      lastSeenAt: d.lastSeenAt.toISOString(),
      lastHeartbeatAt: d.lastHeartbeatAt?.toISOString() ?? null,
      clockOffsetMs: d.clockOffsetMs,
      revocations: d.revocations.map((r) => toRevocationDto(r, true)),
    }));
    return toPage(items, total, query);
  }

  /** La persona revoca uno de sus dispositivos en todas las bodegas. */
  async revokeMine(
    user: AuthenticatedUser,
    deviceId: string,
    dto: RevokeOwnDeviceDto,
  ): Promise<DeviceRevocationDto> {
    const device = await this.prisma.device.findFirst({
      where: { id: deviceId, userId: user.id },
      select: { id: true },
    });
    if (!device) throw deviceNotFound();
    return this.revoke(user, device.id, null, null, {
      reason: dto.reason?.trim() || null,
      wipe: dto.wipe,
    });
  }

  // ── Equipo: dispositivos de la bodega ─────────────────────────────────────

  /**
   * Dispositivos de los miembros activos que han tenido una sesión con esta
   * bodega activa. Solo datos de esta bodega (pendientes y revocación).
   */
  async listTeam(
    wineryId: string | undefined,
    query: PaginationQueryDto,
  ): Promise<Paginated<TeamDeviceDto>> {
    if (!wineryId) {
      // Plataforma sin `?wineryId=`: los dispositivos son siempre de una bodega
      throw new AppException(
        403,
        ErrorCode.AUTH_INSUFFICIENT_PERMISSIONS,
        'Indica la bodega con ?wineryId=',
      );
    }
    const where = {
      sessions: { some: { activeOrganizationId: wineryId } },
      user: {
        memberships: {
          some: { organizationId: wineryId, status: 'ACTIVE' as const },
        },
      },
    };
    const total = await this.prisma.device.count({ where });
    const devices = await this.prisma.device.findMany({
      where,
      ...toPrismaPage(query),
      orderBy: [{ lastSeenAt: 'desc' }, { id: 'asc' }],
      include: {
        user: { select: { id: true, fullName: true } },
        pendingSummaries: {
          where: { wineryId },
          orderBy: [{ oldestPendingAt: 'asc' }, { id: 'asc' }],
        },
        revocations: {
          where: {
            liftedAt: null,
            OR: [{ organizationId: null }, { organizationId: wineryId }],
          },
          orderBy: { revokedAt: 'desc' },
          take: 1,
        },
      },
    });
    const items = devices.map((d) => ({
      id: d.id,
      user: d.user,
      platform: d.platform,
      model: d.model,
      osVersion: d.osVersion,
      appVersion: d.appVersion,
      name: d.name,
      lastSeenAt: d.lastSeenAt.toISOString(),
      lastHeartbeatAt: d.lastHeartbeatAt?.toISOString() ?? null,
      clockOffsetMs: d.clockOffsetMs,
      pending: d.pendingSummaries.map((p) => ({
        lotId: p.lotId,
        count: p.pendingCount,
        oldestPendingAt: p.oldestPendingAt.toISOString(),
        reportedAt: p.reportedAt.toISOString(),
      })),
      // El motivo de la persona es suyo: la bodega solo ve el de su dirección
      revocation: d.revocations[0]
        ? toRevocationDto(
            d.revocations[0],
            d.revocations[0].organizationId !== null,
          )
        : null,
    }));
    return toPage(items, total, query);
  }

  /**
   * La dirección revoca el acceso de un dispositivo a SU bodega. El
   * dispositivo de alguien que no es miembro de la bodega no existe (404).
   */
  async revokeTeam(
    user: AuthenticatedUser,
    wineryId: string,
    deviceId: string,
    dto: RevokeTeamDeviceDto,
  ): Promise<DeviceRevocationDto> {
    const device = await this.prisma.device.findFirst({
      where: {
        id: deviceId,
        user: { memberships: { some: { organizationId: wineryId } } },
      },
      select: { id: true },
    });
    if (!device) throw deviceNotFound();
    const membership = await this.prisma.membership.findUnique({
      where: {
        userId_organizationId: { userId: user.id, organizationId: wineryId },
      },
      select: { id: true },
    });
    return this.revoke(user, device.id, wineryId, membership?.id ?? null, {
      reason: dto.reason.trim(),
      wipe: dto.wipe,
    });
  }

  /**
   * Revocación: la fila y la bitácora en una transacción; después, las
   * sesiones afectadas con el motivo `DEVICE_REVOKED` (base y Redis). Si ese
   * segundo paso fallara, el guard sigue negando el acceso porque comprueba la
   * revocación del dispositivo en cada petición móvil.
   */
  private async revoke(
    user: AuthenticatedUser,
    deviceId: string,
    organizationId: string | null,
    membershipId: string | null,
    input: { reason: string | null; wipe: boolean },
  ): Promise<DeviceRevocationDto> {
    const revocation = await this.prisma.$transaction(async (tx) => {
      const created = await tx.deviceRevocation.create({
        data: {
          deviceId,
          organizationId,
          wipe: input.wipe,
          reason: input.reason,
          revokedByUserId: user.id,
          revokedByMembershipId: membershipId,
        },
      });
      await this.audit.record(tx, {
        action: AuditAction.DEVICE_REVOKED,
        resource: { type: 'device', id: deviceId },
        organizationId,
        after: {
          deviceId,
          organizationId,
          wipe: input.wipe,
          scope: organizationId ? 'ORGANIZATION' : 'ALL',
        },
        reason: input.reason,
      });
      return created;
    }, AUDIT_TX_OPTIONS);
    const revoked = await this.sessions.revokeForDevice(
      deviceId,
      RevocationReason.DEVICE_REVOKED,
      organizationId,
    );
    this.logger.log(
      `Dispositivo ${deviceId} revocado (${organizationId ? `bodega ${organizationId}` : 'todas las bodegas'}): ${revoked} sesiones cerradas`,
    );
    return toRevocationDto(revocation, true);
  }

  // ── Borrado remoto ────────────────────────────────────────────────────────

  /**
   * El teléfono confirma que borró los datos. Autentica a mano (la sesión ya
   * está revocada): firma del acceso aunque haya caducado, sesión móvil e
   * instalación de la cabecera. Nunca revela nada: quien llama recibe 204
   * siempre.
   */
  async confirmWipe(
    token: string | null,
    installationId: string | null,
  ): Promise<void> {
    if (!token || !installationId) return;
    let sessionId: string;
    try {
      const claims = await this.accessTokens.verify(token, {
        ignoreExpiration: true,
      });
      if (typeof claims.sid !== 'string') return;
      sessionId = claims.sid;
    } catch {
      return;
    }
    const session = await this.prisma.session
      .findUnique({
        where: { id: sessionId },
        select: {
          clientType: true,
          deviceId: true,
          device: { select: { installationId: true } },
        },
      })
      .catch(() => null);
    if (
      !session ||
      session.clientType !== 'MOBILE' ||
      !session.deviceId ||
      session.device?.installationId.toLowerCase() !==
        installationId.trim().toLowerCase()
    ) {
      return;
    }
    await this.prisma.deviceRevocation.updateMany({
      where: {
        deviceId: session.deviceId,
        liftedAt: null,
        wipe: true,
        wipeConfirmedAt: null,
      },
      data: { wipeConfirmedAt: new Date() },
    });
  }

  /** `Device.id` de una sesión móvil; una sesión web → 403. */
  private mobileDevice(user: AuthenticatedUser): string {
    if (user.clientType !== 'MOBILE' || !user.deviceId) {
      throw new AppException(
        403,
        ErrorCode.AUTH_INSUFFICIENT_PERMISSIONS,
        'Solo la app móvil envía latidos',
      );
    }
    return user.deviceId;
  }
}

/** Máximo de `devices.app_version`. */
const MAX_APP_VERSION_LENGTH = 30;

/** `X-App-Version` usable (texto corto); si no, se ignora. */
function appVersionHeader(raw: string | null | undefined): string | undefined {
  const value = raw?.trim();
  return value && value.length <= MAX_APP_VERSION_LENGTH ? value : undefined;
}

function deviceNotFound() {
  return new NotFoundException('Dispositivo no encontrado');
}

function toRevocationDto(
  r: DeviceRevocation,
  withReason: boolean,
): DeviceRevocationDto {
  return {
    id: r.id,
    scope: r.organizationId ? 'ORGANIZATION' : 'ALL',
    organizationId: r.organizationId,
    wipe: r.wipe,
    reason: withReason ? r.reason : null,
    revokedAt: r.revokedAt.toISOString(),
    wipeConfirmedAt: r.wipeConfirmedAt?.toISOString() ?? null,
  };
}
