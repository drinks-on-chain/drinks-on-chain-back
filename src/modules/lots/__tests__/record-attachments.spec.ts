import { LOT_ATTACHMENT_KINDS } from '../contract/dto/lot-attachments.dto';
import {
  isKindAllowedForTarget,
  RECORD_ATTACHMENT_KINDS,
  RECORD_ATTACHMENT_KINDS_BY_TARGET,
  RECORD_ATTACHMENT_TARGETS,
} from '../domain/record-attachments';

describe('adjuntos de registros (B-07)', () => {
  it('los tipos de los adjuntos del lote no cambian (R4)', () => {
    expect([...LOT_ATTACHMENT_KINDS]).toEqual([
      'LAB_REPORT',
      'PHYTO_REPORT',
      'LABEL',
      'DO_CERTIFICATE',
      'PHOTO',
      'OTHER',
    ]);
    for (const kind of ['SCALE_TICKET', 'GRAPE_PHOTO', 'ADDITIVE_LABEL']) {
      expect(LOT_ATTACHMENT_KINDS as readonly string[]).not.toContain(kind);
    }
  });

  it('tabla de tipos por destino de la especificación', () => {
    expect(isKindAllowedForTarget('HARVEST_BATCH', 'SCALE_TICKET')).toBe(true);
    expect(isKindAllowedForTarget('HARVEST_BATCH', 'ADDITIVE_LABEL')).toBe(
      false,
    );
    expect(isKindAllowedForTarget('TREATMENT', 'ADDITIVE_LABEL')).toBe(true);
    expect(isKindAllowedForTarget('FERMENTATION_LOG', 'SCALE_TICKET')).toBe(
      false,
    );
    expect(isKindAllowedForTarget('TERROIR', 'DO_CERTIFICATE')).toBe(true);
    expect(isKindAllowedForTarget('PHYTO_DECISION', 'PHYTO_REPORT')).toBe(true);
    expect(isKindAllowedForTarget('MATURITY_ANALYSIS', 'LABEL')).toBe(false);
  });

  it('todo destino admite OTHER y todo tipo de la tabla es conocido', () => {
    for (const target of RECORD_ATTACHMENT_TARGETS) {
      expect(RECORD_ATTACHMENT_KINDS_BY_TARGET[target]).toContain('OTHER');
      for (const kind of RECORD_ATTACHMENT_KINDS_BY_TARGET[target]) {
        expect(RECORD_ATTACHMENT_KINDS).toContain(kind);
      }
    }
  });
});
