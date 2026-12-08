import {
  CanActivate,
  ExecutionContext,
  Injectable,
  Logger,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import { TokenExpiredError } from '@nestjs/jwt';
import {
  MembershipStatusEnum,
  OrganizationStatusEnum,
  OrganizationTypeEnum,
  SessionClientTypeEnum,
} from '@prisma/client';
import { PrismaService } from '@shared/prisma/prisma.service';
import { ErrorCode } from '@shared/exceptions/error-codes';
import type { AuthenticatedUser } from '@shared/decorators/current-user.decorator';
import { setRequestContext } from '@shared/context/request-context';
import {
  IS_PUBLIC_KEY,
  OPTIONAL_AUTH_KEY,
} from '../decorators/public.decorator';
import type { AccessTokenClaims } from '../interfaces/jwt-payload.interface';
import { AccessTokenService } from '../sessions/access-token.service';
import { SessionRevocationStore } from '../sessions/session-revocation.store';
import {
  RevocationReason,
  SessionsService,
  sessionUnauthorized,
} from '../sessions/sessions.service';
import {
  activeDeviceRevocation,
  deviceRevokedError,
  revocationMeta,
  revokedSessionError,
} from '../sessions/session-revoked-error';

/** Cabecera con la que la app móvil identifica su instalación (B-05). */
export const DEVICE_ID_HEADER = 'x-device-id';
/** `Device.lastSeenAt` se actualiza como mucho una vez en este intervalo. */
const DEVICE_LAST_SEEN_INTERVAL_MS = 5 * 60 * 1000;
/** Motivos de Redis que en una sesión móvil necesitan la base para responder. */
const MOBILE_DETAIL_REASONS: ReadonlySet<string> = new Set([
  RevocationReason.DEVICE_REVOKED,
  RevocationReason.USER_BLOCKED,
  RevocationReason.MEMBERSHIP_BLOCKED,
]);

export function bearerToken(req: Request): string | null {
  const header = req.headers.authorization;
  if (typeof header !== 'string') {
    return null;
  }
  const match = /^Bearer\s+(\S+)$/i.exec(header.trim());
  return match ? match[1] : null;
}

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Guard global de acceso (contrato O0 §6): token de acceso válido y sesión
 * viva. Comprueba en orden:
 * 1. firma y caducidad del JWT (401 `AUTH_TOKEN_INVALID` / `AUTH_TOKEN_EXPIRED`);
 * 2. lista de revocación en Redis (IAM-13, sin tocar la base);
 * 3. en la base: la sesión no revocada, la persona activa y la membresía de la
 *    organización del token utilizable. Si la persona o la membresía están
 *    bloqueadas, revoca la sesión en el acto (401 `AUTH_SESSION_REVOKED`).
 * 4. sesiones de la app móvil (B-05): `X-Device-Id` igual a la instalación
 *    de la sesión (si no, 401 `AUTH_TOKEN_INVALID`) y el dispositivo sin
 *    revocar para la organización activa (si no, 401 `AUTH_DEVICE_REVOKED`).
 *    Las sesiones web ignoran la cabecera.
 *
 * Deja la persona en `request.user` y completa el contexto de la petición.
 */
@Injectable()
export class AccessTokenGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly accessTokens: AccessTokenService,
    private readonly revocations: SessionRevocationStore,
    private readonly sessions: SessionsService,
    private readonly prisma: PrismaService,
  ) {
    this.verifier = new AccessTokenVerifier(
      accessTokens,
      revocations,
      sessions,
      prisma,
    );
  }

  private readonly verifier: AccessTokenVerifier;

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (context.getType() !== 'http') {
      return true;
    }
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    const request = context.switchToHttp().getRequest<Request>();
    const token = bearerToken(request);
    if (isPublic) {
      // Pública con sesión opcional (aceptar una invitación con la cuenta
      // existente): si llega un acceso, se valida igual que en las privadas
      const optional = this.reflector.getAllAndOverride<boolean>(
        OPTIONAL_AUTH_KEY,
        [context.getHandler(), context.getClass()],
      );
      if (!optional || !token) {
        return true;
      }
    }
    if (!token) {
      throw sessionUnauthorized(
        ErrorCode.AUTH_TOKEN_INVALID,
        'Token de acceso ausente',
      );
    }

    const user = await this.verifier.verify(
      token,
      request.headers[DEVICE_ID_HEADER],
    );
    (request as Request & { user: AuthenticatedUser }).user = user;
    setRequestContext({
      userId: user.id,
      sessionId: user.sessionId,
      audience: user.audience,
      organizationId: user.organizationId,
      organizationType: user.organizationType,
      role: user.role,
      // La bitácora copia `deviceId` a `sourceDeviceId` (el `Device.id`)
      ...(user.deviceId && { deviceId: user.deviceId }),
    });
    return true;
  }
}

/**
 * Comprobación de un token de acceso y de su sesión, la del guard global
 * (contrato O0 §6, B-05), sin depender de Nest: la usan `AccessTokenGuard` en
 * cada petición y las subidas por tus (B-13), que corren fuera de Nest.
 * Devuelve la persona autenticada o lanza el 401 correspondiente.
 */
@Injectable()
export class AccessTokenVerifier {
  private readonly logger = new Logger(AccessTokenGuard.name);

  constructor(
    private readonly accessTokens: AccessTokenService,
    private readonly revocations: SessionRevocationStore,
    private readonly sessions: SessionsService,
    private readonly prisma: PrismaService,
  ) {}

  /** `deviceHeader`: la cabecera `X-Device-Id` (las sesiones web la ignoran). */
  async verify(
    token: string,
    deviceHeader: unknown,
  ): Promise<AuthenticatedUser> {
    let claims: AccessTokenClaims;
    try {
      claims = await this.accessTokens.verify(token);
    } catch (error) {
      if (error instanceof TokenExpiredError) {
        throw sessionUnauthorized(
          ErrorCode.AUTH_TOKEN_EXPIRED,
          'Token de acceso expirado',
        );
      }
      throw sessionUnauthorized(
        ErrorCode.AUTH_TOKEN_INVALID,
        'Token de acceso inválido',
      );
    }
    // Los accesos de 0.1 (sin sesión) ya no valen: hay que iniciar sesión
    if (
      typeof claims.sid !== 'string' ||
      !UUID_RE.test(claims.sid) ||
      typeof claims.sub !== 'string'
    ) {
      throw sessionUnauthorized(
        ErrorCode.AUTH_TOKEN_INVALID,
        'Token de acceso inválido',
      );
    }

    const redisReason = await this.revocations.reason(claims.sid);
    if (redisReason !== null) {
      throw await this.revokedFromRedis(claims.sid, redisReason);
    }

    const organizationId =
      typeof claims.org === 'string' && UUID_RE.test(claims.org)
        ? claims.org
        : null;
    const session = await this.prisma.session.findUnique({
      where: { id: claims.sid },
      select: {
        userId: true,
        revokedAt: true,
        revokedReason: true,
        mfaVerifiedAt: true,
        clientType: true,
        deviceId: true,
        activeOrganizationId: true,
        device: { select: { id: true, installationId: true } },
        user: {
          select: {
            isActive: true,
            // Solo la membresía de la organización del token (ninguna si no hay)
            memberships: {
              where: { organizationId: organizationId ?? undefined },
              take: organizationId ? 1 : 0,
              select: {
                status: true,
                organization: { select: { status: true, type: true } },
              },
            },
          },
        },
      },
    });
    if (!session || session.userId !== claims.sub) {
      throw sessionUnauthorized(
        ErrorCode.AUTH_TOKEN_INVALID,
        'Token de acceso inválido',
      );
    }
    if (session.revokedAt) {
      // La marca de Redis pudo perderse: se repone (con su motivo)
      await this.revocations.markRevoked(
        [claims.sid],
        session.revokedReason ?? 'DB',
      );
      throw await revokedSessionError(this.prisma, session);
    }
    const mobile = session.clientType === SessionClientTypeEnum.MOBILE;
    if (mobile) {
      // B-05: la cabecera debe ser la instalación de la sesión
      const header = deviceHeader;
      if (
        typeof header !== 'string' ||
        !session.device ||
        header.trim().toLowerCase() !==
          session.device.installationId.toLowerCase()
      ) {
        throw sessionUnauthorized(
          ErrorCode.AUTH_TOKEN_INVALID,
          'Token de acceso inválido',
        );
      }
    }
    if (!session.user.isActive) {
      await this.sessions.revoke(claims.sid, RevocationReason.USER_BLOCKED);
      throw await revokedSessionError(
        this.prisma,
        session,
        RevocationReason.USER_BLOCKED,
      );
    }

    let organizationStatus: AuthenticatedUser['organizationStatus'] = null;
    if (organizationId) {
      const membership = session.user.memberships[0];
      if (
        !membership ||
        membership.status !== MembershipStatusEnum.ACTIVE ||
        membership.organization.status === OrganizationStatusEnum.REVOKED
      ) {
        await this.sessions.revoke(
          claims.sid,
          RevocationReason.MEMBERSHIP_BLOCKED,
        );
        this.logger.warn(
          `Sesión ${claims.sid} revocada: membresía o organización activa no utilizable`,
        );
        throw await revokedSessionError(
          this.prisma,
          session,
          RevocationReason.MEMBERSHIP_BLOCKED,
        );
      }
      // PLT-05: una organización de plataforma activa exige el segundo factor
      // en la sesión (las abiertas antes de exigirlo se revocan)
      if (
        membership.organization.type === OrganizationTypeEnum.PLATFORM &&
        !session.mfaVerifiedAt
      ) {
        await this.sessions.revoke(claims.sid, RevocationReason.MFA_REQUIRED);
        throw sessionUnauthorized(
          ErrorCode.AUTH_SESSION_REVOKED,
          'La sesión fue revocada: vuelve a entrar con tu segundo factor',
        );
      }
      organizationStatus = membership.organization.status;
    }

    if (mobile && session.device) {
      await this.assertDeviceNotRevoked(
        claims.sid,
        session.device.id,
        organizationId,
      );
      this.touchDevice(session.device.id);
    }

    const user: AuthenticatedUser = {
      id: claims.sub,
      userId: claims.sub,
      sessionId: claims.sid,
      audience: claims.aud === 'STAFF' ? 'STAFF' : 'CONSUMER',
      organizationId,
      organizationType: organizationId ? claims.orgType : null,
      organizationStatus,
      role: organizationId ? claims.role : null,
      clientType: mobile ? 'MOBILE' : 'WEB',
      deviceId: mobile ? (session.deviceId ?? null) : null,
    };
    return user;
  }

  /**
   * Error de una sesión marcada en Redis. Los motivos que en la app móvil
   * llevan detalles leen la sesión; el resto responde sin tocar la base.
   */
  private async revokedFromRedis(sessionId: string, reason: string) {
    if (!MOBILE_DETAIL_REASONS.has(reason)) {
      return sessionUnauthorized(
        ErrorCode.AUTH_SESSION_REVOKED,
        'La sesión fue revocada',
      );
    }
    const session = await this.prisma.session.findUnique({
      where: { id: sessionId },
      select: {
        clientType: true,
        deviceId: true,
        revokedReason: true,
        activeOrganizationId: true,
      },
    });
    if (!session) {
      return sessionUnauthorized(
        ErrorCode.AUTH_SESSION_REVOKED,
        'La sesión fue revocada',
      );
    }
    return revokedSessionError(this.prisma, session, reason);
  }

  /** Revocación vigente del dispositivo para la organización activa: 401 y sesión revocada. */
  private async assertDeviceNotRevoked(
    sessionId: string,
    deviceId: string,
    organizationId: string | null,
  ): Promise<void> {
    const revocation = await activeDeviceRevocation(
      this.prisma,
      deviceId,
      organizationId,
    );
    if (revocation) {
      await this.sessions.revoke(sessionId, RevocationReason.DEVICE_REVOKED);
      throw deviceRevokedError(revocationMeta(revocation));
    }
  }

  /** Último contacto del dispositivo, como mucho cada 5 min y fuera de la ruta crítica. */
  private touchDevice(deviceId: string): void {
    const now = new Date();
    this.prisma.device
      .updateMany({
        where: {
          id: deviceId,
          lastSeenAt: {
            lt: new Date(now.getTime() - DEVICE_LAST_SEEN_INTERVAL_MS),
          },
        },
        data: { lastSeenAt: now },
      })
      .catch((error: unknown) => {
        this.logger.warn(
          `No se pudo anotar el último contacto del dispositivo ${deviceId}: ${error instanceof Error ? error.message : String(error)}`,
        );
      });
  }
}
