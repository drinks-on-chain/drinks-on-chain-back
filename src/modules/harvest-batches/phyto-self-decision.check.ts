import { MembershipRoleEnum, Prisma } from '@prisma/client';
import { resolveSettingsFromDatabase } from '@modules/settings/settings.resolve';
import {
  PHYTO_INSPECTOR_ROLES,
  PHYTO_SELF_DECISION_SETTING,
  phytoSelfDecision,
  PhytoSelfDecisionCheck,
} from '@modules/lots/domain/phyto-self-decision';

/**
 * Separación pesaje / dictamen (B-16) con los datos de la base, dentro de la
 * transacción del dictamen. Solo consulta el ajuste y los inspectores cuando
 * quien dictamina es quien pesó: en el resto de casos no cuesta nada.
 */
export async function checkPhytoSelfDecision(
  tx: Prisma.TransactionClient,
  wineryId: string,
  createdByMembershipId: string | null,
  actorMembershipId: string | null,
): Promise<PhytoSelfDecisionCheck> {
  const same =
    !!createdByMembershipId && createdByMembershipId === actorMembershipId;
  if (!same) {
    return phytoSelfDecision({
      enabled: false,
      createdByMembershipId,
      actorMembershipId,
      inspectorCount: 0,
    });
  }
  const settings = await resolveSettingsFromDatabase(tx, wineryId);
  const enabled = settings[PHYTO_SELF_DECISION_SETTING]?.value === true;
  const inspectorCount = enabled ? await countInspectors(tx, wineryId) : 0;
  return phytoSelfDecision({
    enabled,
    createdByMembershipId,
    actorMembershipId,
    inspectorCount,
  });
}

/** Membresías activas (de personas activas) con un rol que dictamina. */
function countInspectors(
  tx: Prisma.TransactionClient,
  wineryId: string,
): Promise<number> {
  return tx.membership.count({
    where: {
      organizationId: wineryId,
      status: 'ACTIVE',
      role: { in: [...PHYTO_INSPECTOR_ROLES] as MembershipRoleEnum[] },
      user: { isActive: true },
    },
  });
}
