import { createHash } from 'node:crypto';
import type { WineryRole } from '@modules/organizations/organization.constants';

const ALL = [
  'OWNER',
  'ENOLOGIST',
  'AGRONOMIST',
  'OPERATOR',
  'ACCOUNTANT',
] as const;
/** Quien trabaja en el campo o en la bodega (todos menos contabilidad). */
const FIELD = ['OWNER', 'ENOLOGIST', 'AGRONOMIST', 'OPERATOR'] as const;
const TECHNICAL = ['OWNER', 'ENOLOGIST', 'AGRONOMIST'] as const;
const WINEMAKERS = ['OWNER', 'ENOLOGIST'] as const;
const GROWERS = ['OWNER', 'AGRONOMIST'] as const;
const CELLAR_READERS = ['OWNER', 'ENOLOGIST', 'ACCOUNTANT'] as const;
const OWNER = ['OWNER'] as const;

/**
 * Matriz de permisos de la bodega (B-17): `acción → roles`. Fuente única: la
 * usan los `@Roles(...rolesFor(acción))` de los controladores, el envío en
 * lote y `GET /v1/meta/permissions`, que la publica para la app y el ERP.
 *
 * Claves con la convención del ERP (`dominio.acción`). Las que el ERP no
 * tiene: `correction.*` por destino (él usa `correction.create`),
 * `winery.read`, `team.read` y `device.*`. Cambiar un valor cambia un permiso
 * real: `route-roles.spec.ts` lo detecta.
 */
export const ERP_PERMISSIONS = {
  // Lote, expediente, línea de tiempo, adjuntos y correcciones (lectura)
  'lot.read': ALL,
  'lot.write': WINEMAKERS,
  'lot.balance.read': ['OWNER', 'ENOLOGIST', 'AGRONOMIST', 'ACCOUNTANT'],
  'dashboard.read': ['OWNER', 'ENOLOGIST', 'AGRONOMIST', 'ACCOUNTANT'],
  'reports.read': CELLAR_READERS,
  'bottleCodes.read': WINEMAKERS,
  'bottleCodes.manage': WINEMAKERS,
  /**
   * Corregir un registro del lote. Además, cada tipo lo corrige solo quien
   * puede crearlo (S-17, `CORRECTION_ROLES`).
   */
  'correction.lot': FIELD,
  'correction.terroir': GROWERS,
  'correction.maturitySample': TECHNICAL,
  'dossier.close': WINEMAKERS,
  'attachment.create': FIELD,
  'attachment.visibility': WINEMAKERS,
  'terroir.read': ALL,
  'terroir.write': GROWERS,
  'harvest.read': ALL,
  'harvest.create': FIELD,
  /** Análisis de un pesaje y muestreo por parcela (B-15). */
  'harvest.maturity': TECHNICAL,
  'harvest.phyto': TECHNICAL,
  'tank.read': ALL,
  /** Llenar el tanque y cambiar su estado (iniciar, terminar, limpiar). */
  'tank.create': WINEMAKERS,
  'tank.log': FIELD,
  'tank.treatment': WINEMAKERS,
  'aging.read': CELLAR_READERS,
  'aging.create': WINEMAKERS,
  'distillation.read': CELLAR_READERS,
  'distillation.create': WINEMAKERS,
  'bottling.read': CELLAR_READERS,
  'bottling.create': WINEMAKERS,
  /** Análisis de un embotellado; los del lote se leen con `lot.read`. */
  'lab.read': ['OWNER', 'ENOLOGIST', 'AGRONOMIST', 'ACCOUNTANT'],
  'lab.create': WINEMAKERS,
  'winery.read': ALL,
  /** Perfil, equipo y bitácora de la bodega. */
  'winery.manage': OWNER,
  'team.read': ALL,
  'device.read': WINEMAKERS,
  'device.manage': OWNER,
  'chainAccount.read': ALL,
  'tokenization.read': CELLAR_READERS,
  'tokenization.manage': OWNER,
  /** Cierre y tokens de una colección. */
  'tokenization.closure.read': ['OWNER', 'ACCOUNTANT'],
} as const satisfies Record<string, readonly WineryRole[]>;

export type ErpAction = keyof typeof ERP_PERMISSIONS;

/** Roles que pueden hacer la acción. Una clave inexistente no compila. */
export function rolesFor(action: ErpAction): readonly WineryRole[] {
  return ERP_PERMISSIONS[action];
}

/** El rol puede hacer la acción (`null`, sin membresía: nunca). */
export function roleCan(
  role: string | null | undefined,
  action: ErpAction,
): boolean {
  return !!role && (rolesFor(action) as readonly string[]).includes(role);
}

/** Huella de la matriz: `version` y `ETag` de `GET /v1/meta/permissions`. */
export const ERP_PERMISSIONS_VERSION = createHash('sha256')
  .update(JSON.stringify(ERP_PERMISSIONS))
  .digest('hex');
