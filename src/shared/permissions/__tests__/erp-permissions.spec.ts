import {
  ERP_PERMISSIONS,
  ERP_PERMISSIONS_VERSION,
  ErpAction,
  roleCan,
  rolesFor,
} from '../erp-permissions';
import { collectRouteRoles, RouteRoles } from './route-roles';

/** Rutas de cada acción. */
const ROUTES: Record<ErpAction, string[]> = {
  'lot.read': [
    'GET /lots',
    'GET /lots/:id',
    'GET /lots/:id/attachments',
    'GET /lots/:id/corrections',
    'GET /lots/:id/dossier',
    'GET /lots/:id/dossier/canonical',
    'GET /lots/:id/dossier/preview',
    'GET /lots/:id/lab-analyses',
    'GET /lots/:id/timeline',
    'GET /attachments',
  ],
  'lot.write': ['POST /lots', 'PATCH /lots/:id', 'POST /lots/:id/discard'],
  'lot.balance.read': ['GET /lots/:id/balance'],
  'dashboard.read': ['GET /traceability/dashboard'],
  'reports.read': ['GET /traceability/reports/production'],
  'bottleCodes.read': [
    'GET /lots/:id/bottle-codes',
    'GET /lots/:id/bottle-codes/export',
    'GET /lots/:id/bottle-codes/exports/:exportId',
  ],
  'bottleCodes.manage': [
    'POST /lots/:id/bottle-codes/exports',
    'POST /bottle-codes/:code/void',
  ],
  'correction.lot': ['POST /lots/:id/corrections'],
  'correction.terroir': ['POST /terroirs/:id/corrections'],
  'correction.maturitySample': ['POST /maturity-samples/:id/corrections'],
  'dossier.close': ['POST /lots/:id/dossier/close'],
  'attachment.create': ['POST /lots/:id/attachments', 'POST /attachments'],
  'attachment.visibility': [
    'POST /lots/:id/attachments/:attachmentId/visibility',
  ],
  'terroir.read': [
    'GET /terroirs',
    'GET /terroirs/:id',
    'GET /terroirs/:id/maturity-samples',
  ],
  'terroir.write': ['POST /terroirs', 'PATCH /terroirs/:id'],
  'harvest.read': [
    'GET /harvest-batches',
    'GET /harvest-batches/:id',
    'GET /harvest-batches/:id/maturity-analyses',
    'GET /harvest-batches/:id/phyto-decisions',
  ],
  'harvest.create': ['POST /harvest-batches'],
  'harvest.maturity': [
    'POST /harvest-batches/:id/maturity-analyses',
    'POST /terroirs/:id/maturity-samples',
  ],
  'harvest.phyto': ['POST /harvest-batches/:id/phyto-decisions'],
  'tank.read': ['GET /fermentation-tanks', 'GET /fermentation-tanks/:id'],
  'tank.create': [
    'POST /fermentation-tanks',
    'POST /fermentation-tanks/:id/start',
    'POST /fermentation-tanks/:id/complete',
    'POST /fermentation-tanks/:id/clean',
  ],
  'tank.log': ['POST /fermentation-tanks/:id/logs'],
  'tank.treatment': ['POST /fermentation-tanks/:id/treatments'],
  'aging.read': ['GET /wine-aging', 'GET /wine-aging/:id'],
  'aging.create': ['POST /wine-aging', 'POST /wine-aging/:id/discard'],
  'distillation.read': [
    'GET /production-batches',
    'GET /production-batches/:id',
    'GET /production-batches/:id/rest-status',
  ],
  'distillation.create': [
    'POST /production-batches/distillation',
    'POST /production-batches/:id/close',
    'POST /production-batches/:id/discard',
  ],
  'bottling.read': ['GET /bottling', 'GET /bottling/:id'],
  'bottling.create': [
    'POST /lots/:id/bottling',
    'POST /lots/:id/bottling/preview',
  ],
  'lab.read': ['GET /lab-analyses/batch/:bottlingBatchId'],
  'lab.create': ['POST /lots/:id/lab-analyses'],
  'winery.read': ['GET /organizations/current'],
  'winery.manage': [
    'PATCH /organizations/current',
    'PATCH /wineries/my',
    'GET /organizations/current/audit',
    'PATCH /organizations/current/members/:membershipId',
    'POST /organizations/current/members/:membershipId/block',
    'POST /organizations/current/members/:membershipId/unblock',
  ],
  'team.read': ['GET /organizations/current/members'],
  'device.read': ['GET /team/devices'],
  'device.manage': ['POST /team/devices/:id/revoke'],
  'chainAccount.read': ['GET /organizations/current/chain-account'],
  'tokenization.read': [
    'GET /lots/:id/tokenization',
    'GET /tokenization-requests',
    'GET /tokenization-requests/:id',
    'GET /collections',
    'GET /collections/:id',
  ],
  'tokenization.manage': [
    'POST /lots/:id/tokenization-requests',
    'PATCH /tokenization-requests/:id',
    'POST /tokenization-requests/:id/resubmit',
    'POST /tokenization-requests/:id/withdraw',
  ],
  'tokenization.closure.read': [
    'GET /collections/:id/closure',
    'GET /collections/:id/tokens',
  ],
};

/** Rutas de bodega fuera de la matriz, con su motivo. */
const OUTSIDE_MATRIX: Record<string, string> = {
  'GET /sync/pull': 'todos los roles de bodega',
  'POST /sync/push': 'unión de las altas; cada operación comprueba la suya',
  'GET /lots/:id/graph': 'sin @Roles: el servicio responde 404 (SE-07)',
  'GET /organizations/current/settings': 'sin @Roles: cualquier miembro',
  'GET /wineries/my': 'sin @Roles: cualquier miembro',
  'GET /organizations/current/invitations': 'la autoriza el servicio',
  'POST /organizations/current/invitations': 'la autoriza el servicio',
  'POST /invitations/:id/resend': 'la autoriza el servicio',
  'POST /invitations/:id/revoke': 'la autoriza el servicio',
  'GET /uploads/by-hash/:sha256': 'personal (STAFF), sin rol',
  'GET /uploads/url': 'personal (STAFF), sin rol',
  'POST /uploads': 'sin @Roles',
  'GET /meta/permissions': 'personal (STAFF): la propia matriz',
};

/** Rutas de la persona, su sesión y su teléfono: no dependen del rol. */
const PERSONAL = /^\w+ \/(auth|users|account|devices\/current)(\/|$)/;

describe('Matriz de permisos (B-17)', () => {
  let routes: RouteRoles[];

  beforeAll(async () => {
    routes = (await collectRouteRoles()).filter(
      (r) => !r.public && !r.orgTypes.includes('PLATFORM'),
    );
  }, 60_000);

  it('toda ruta de bodega tiene su acción o un motivo para no tenerla', () => {
    const known = [
      ...Object.values(ROUTES).flat(),
      ...Object.keys(OUTSIDE_MATRIX),
    ];
    expect(
      routes
        .map((r) => r.route)
        .filter((r) => !PERSONAL.test(r))
        .sort(),
    ).toEqual(known.sort());
  });

  it.each(Object.keys(ERP_PERMISSIONS) as ErpAction[])(
    '%s: sus rutas aplican los roles publicados',
    (action) => {
      expect(ROUTES[action].length).toBeGreaterThan(0);
      for (const route of ROUTES[action]) {
        expect(routes.find((r) => r.route === route)).toMatchObject({
          route,
          roles: [...rolesFor(action)].sort(),
        });
      }
    },
  );

  it('roleCan: rol incluido, rol ajeno y sin rol', () => {
    expect(roleCan('OPERATOR', 'tank.log')).toBe(true);
    expect(roleCan('OPERATOR', 'tank.treatment')).toBe(false);
    expect(roleCan('SUPERADMIN', 'lot.write')).toBe(false);
    expect(roleCan(null, 'lot.read')).toBe(false);
  });

  it('la versión es un SHA-256', () => {
    expect(ERP_PERMISSIONS_VERSION).toMatch(/^[0-9a-f]{64}$/);
  });
});
