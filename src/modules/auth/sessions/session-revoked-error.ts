import { Prisma, PrismaClient, SessionClientTypeEnum } from '@prisma/client';
import { AppException } from '@shared/exceptions/app.exception';
import { ErrorCode } from '@shared/exceptions/error-codes';
import { resolveSettingsFromDatabase } from '@modules/settings/settings.resolve';

type Db = PrismaClient | Prisma.TransactionClient;

/** Ajuste: borrar los datos de la app al bloquear a la persona o su membresía (B-05). */
export const WIPE_ON_BLOCK_SETTING = 'movil.borrarAlBloquearMiembro';

/** Motivos de revocación que en una sesión móvil llevan `meta.wipe`. */
const BLOCK_REASONS: ReadonlySet<string> = new Set([
  'USER_BLOCKED',
  'MEMBERSHIP_BLOCKED',
]);
const DEVICE_REVOKED = 'DEVICE_REVOKED';

export type DeviceRevocationScope = 'ALL' | 'ORGANIZATION';

/** Lo que la app necesita saber para cerrar sesión y, si toca, borrar datos. */
export interface DeviceRevokedMeta {
  wipe: boolean;
  scope: DeviceRevocationScope;
  organizationId: string | null;
}

/** 401 `AUTH_DEVICE_REVOKED` con `details[0].meta = { wipe, scope, organizationId }`. */
export function deviceRevokedError(meta: DeviceRevokedMeta): AppException {
  return new AppException(
    401,
    ErrorCode.AUTH_DEVICE_REVOKED,
    meta.scope === 'ALL'
      ? 'Este dispositivo se desconectó de tu cuenta'
      : 'La bodega retiró el acceso de este dispositivo',
    [{ field: null, message: 'Dispositivo revocado', meta }],
  );
}

/** Meta de una revocación de dispositivo. */
export function revocationMeta(revocation: {
  organizationId: string | null;
  wipe: boolean;
}): DeviceRevokedMeta {
  return {
    wipe: revocation.wipe,
    scope: revocation.organizationId ? 'ORGANIZATION' : 'ALL',
    organizationId: revocation.organizationId,
  };
}

/** Sesión revocada (lo de siempre): 401 `AUTH_SESSION_REVOKED`. */
export function plainRevokedError(details?: unknown): AppException {
  return new AppException(
    401,
    ErrorCode.AUTH_SESSION_REVOKED,
    'La sesión fue revocada',
    details,
  );
}

/** Valor efectivo de `movil.borrarAlBloquearMiembro` para la organización. */
export async function wipeOnBlock(
  db: Db,
  organizationId: string | null,
): Promise<boolean> {
  const resolved = await resolveSettingsFromDatabase(db, organizationId);
  return resolved[WIPE_ON_BLOCK_SETTING]?.value === true;
}

/** Revocación vigente del dispositivo que afecta a esa organización (la más reciente). */
export async function activeDeviceRevocation(
  db: Db,
  deviceId: string,
  organizationId: string | null,
) {
  return db.deviceRevocation.findFirst({
    where: {
      deviceId,
      liftedAt: null,
      OR: [
        { organizationId: null },
        ...(organizationId ? [{ organizationId }] : []),
      ],
    },
    orderBy: { revokedAt: 'desc' },
  });
}

/**
 * Error de una sesión revocada (B-05). Para las sesiones `WEB` no cambia
 * nada: `AUTH_SESSION_REVOKED` sin detalles, como hasta ahora. Para las
 * `MOBILE`:
 * - revocada por su dispositivo → `AUTH_DEVICE_REVOKED` con `meta`;
 * - persona o membresía bloqueada → `AUTH_SESSION_REVOKED` con `meta.wipe`.
 */
export async function revokedSessionError(
  db: Db,
  session: {
    clientType: SessionClientTypeEnum;
    deviceId: string | null;
    revokedReason: string | null;
    activeOrganizationId: string | null;
  },
  reason: string | null = session.revokedReason,
): Promise<AppException> {
  if (session.clientType !== SessionClientTypeEnum.MOBILE) {
    return plainRevokedError();
  }
  if (reason === DEVICE_REVOKED && session.deviceId) {
    const revocation =
      (await activeDeviceRevocation(
        db,
        session.deviceId,
        session.activeOrganizationId,
      )) ??
      // Ya levantada (la persona volvió a entrar con otra sesión)
      (await db.deviceRevocation.findFirst({
        where: { deviceId: session.deviceId },
        orderBy: { revokedAt: 'desc' },
      }));
    if (revocation) {
      return deviceRevokedError(revocationMeta(revocation));
    }
  }
  if (reason && BLOCK_REASONS.has(reason)) {
    const wipe = await wipeOnBlock(db, session.activeOrganizationId);
    return plainRevokedError([
      { field: null, message: 'Acceso bloqueado', meta: { wipe } },
    ]);
  }
  return plainRevokedError();
}
