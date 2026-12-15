import { ErrorCode } from '@shared/exceptions/error-codes';
import {
  PHYTO_INSPECTOR_ROLES,
  phytoSelfDecision,
  PhytoSelfDecisionInput,
} from '../domain/phyto-self-decision';
import { CAPTURE_ROLES } from '../domain/capture-roles';

const WEIGHER = '0193b0a0-0000-7000-8000-000000000001';
const OTHER = '0193b0a0-0000-7000-8000-000000000002';

function check(overrides: Partial<PhytoSelfDecisionInput> = {}) {
  return phytoSelfDecision({
    enabled: true,
    createdByMembershipId: WEIGHER,
    actorMembershipId: WEIGHER,
    inspectorCount: 3,
    ...overrides,
  });
}

describe('separación pesaje / dictamen (B-16)', () => {
  it('ajuste desactivado → se admite, como hoy', () => {
    expect(check({ enabled: false })).toEqual({
      violation: null,
      allowed: null,
    });
  });

  it('pesaje sin autor (antiguo o migrado) → se admite', () => {
    expect(check({ createdByMembershipId: null })).toEqual({
      violation: null,
      allowed: null,
    });
  });

  it('dictamen sin membresía conocida → se admite', () => {
    expect(check({ actorMembershipId: null })).toEqual({
      violation: null,
      allowed: null,
    });
  });

  it('otra persona → se admite', () => {
    expect(check({ actorMembershipId: OTHER })).toEqual({
      violation: null,
      allowed: null,
    });
  });

  it('la misma persona, único inspector → se admite con la anotación', () => {
    expect(check({ inspectorCount: 1 })).toEqual({
      violation: null,
      allowed: 'SINGLE_INSPECTOR',
    });
    // Ningún inspector activo (p. ej. bloqueado tras pesar): tampoco se bloquea
    expect(check({ inspectorCount: 0 }).allowed).toBe('SINGLE_INSPECTOR');
  });

  it('la misma persona con más inspectores → TRC_PHYTO_SELF_DECISION', () => {
    const result = check({ inspectorCount: 2 });
    expect(result.allowed).toBeNull();
    expect(result.violation).toEqual({
      field: null,
      code: ErrorCode.TRC_PHYTO_SELF_DECISION,
      message: 'Quien registró el pesaje no puede dictaminarlo',
      meta: { createdByMembershipId: WEIGHER },
    });
  });

  it('los inspectores son los roles que dictaminan', () => {
    expect(PHYTO_INSPECTOR_ROLES).toBe(CAPTURE_ROLES.phytoDecisionCreate);
    expect([...PHYTO_INSPECTOR_ROLES].sort()).toEqual([
      'AGRONOMIST',
      'ENOLOGIST',
      'OWNER',
    ]);
  });
});
