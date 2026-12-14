import { Injectable, NotFoundException } from '@nestjs/common';
import { LotAttachment, Prisma } from '@prisma/client';
import { AUDIT_TX_OPTIONS, AuditService } from '@shared/audit/audit.service';
import { AuditAction } from '@shared/audit/audit.actions';
import { AppException } from '@shared/exceptions/app.exception';
import { ErrorCode } from '@shared/exceptions/error-codes';
import { ValidationException } from '@shared/exceptions/validation.exception';
import type { AuthenticatedUser } from '@shared/decorators/current-user.decorator';
import { toPage, toPrismaPage } from '@shared/dto/pagination-query.dto';
import type { Paginated } from '@shared/interfaces/api-response.interface';
import { PrismaService } from '@shared/prisma/prisma.service';
import {
  ClientRecordColumns,
  ClientRecordRequest,
  resolveRecordRef,
  withClientRecord,
} from '../client-records';
import {
  captureProvenance,
  provenanceByIds,
  ProvenanceView,
} from '../provenance';
import type {
  CreateRecordAttachmentDto,
  RecordAttachmentDto,
  RecordAttachmentsQueryDto,
} from '../contract/dto/record-attachments.dto';
import {
  isKindAllowedForTarget,
  RecordAttachmentKind,
  RecordAttachmentTarget,
} from '../domain/record-attachments';
import { lockLot } from '../lot-records';
import { actorOf, resolveTraceActors, TraceActor } from '../trace-actors';
import { actorMembership, dbClock, DbClient } from '../trace-db';
import { markUploadLinked } from './lot-attachments.service';

type Tx = Prisma.TransactionClient;

/** Recurso de la bitácora (el mismo modelo que los adjuntos del lote). */
const ATTACHMENT_RESOURCE = 'lot_attachment';

interface TargetFacts {
  /** Lote del registro, si tiene (el pesaje puede no tenerlo; la parcela nunca). */
  lotId: string | null;
  voided: boolean;
}

/**
 * Adjuntos ligados a un registro (B-07): sin lote, así que el listado del
 * lote, el pasaporte y el expediente no los ven. El alta admite
 * `clientRecordId` (B-01) y el destino por su id o su `clientRecordId`.
 */
@Injectable()
export class RecordAttachmentsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  async create(
    wineryId: string,
    user: AuthenticatedUser,
    dto: CreateRecordAttachmentDto,
    client?: ClientRecordRequest,
  ): Promise<RecordAttachmentDto> {
    const targetId = await resolveRecordRef(
      this.prisma,
      dto.target.type,
      wineryId,
      dto.target.id,
    );
    return withClientRecord({
      db: this.prisma,
      type: 'ATTACHMENT',
      op: 'attachment.create',
      wineryId,
      clientRecordId: dto.clientRecordId,
      parentId: targetId,
      request: client,
      fallbackBody: dto,
      load: (id) => this.view(id),
      create: (columns) =>
        this.createRecord(wineryId, user, dto, targetId, columns),
    });
  }

  private async createRecord(
    wineryId: string,
    user: AuthenticatedUser,
    dto: CreateRecordAttachmentDto,
    targetId: string,
    columns: ClientRecordColumns | null,
  ): Promise<RecordAttachmentDto> {
    // Procedencia (B-14): un adjunto no tiene fecha del hecho
    const provenance = captureProvenance(dto.provenance, null);
    const type = dto.target.type;
    const id = await this.prisma.$transaction(async (tx) => {
      // 1. El registro existe en la bodega (si no, 404)
      const target = await loadTarget(tx, type, wineryId, targetId);
      if (!target) {
        throw new NotFoundException('El registro no existe en esta bodega');
      }
      // 2. No está anulado
      if (target.voided) {
        throw new AppException(
          409,
          ErrorCode.CONFLICT,
          'El registro está anulado: no admite adjuntos',
        );
      }
      // 3. Su lote, si lo tiene, admite registros (TRC_LOT_TERMINAL)
      if (target.lotId) {
        await lockLot(tx, target.lotId, wineryId, { writable: true });
      }
      // 4. La subida es de esta bodega (mismo mensaje si no existe)
      const upload = await tx.uploadedFile.findFirst({
        where: { key: dto.key, organizationId: wineryId },
      });
      if (!upload) {
        throw ValidationException.forField(
          'key',
          'El archivo no existe o no es de esta bodega: súbelo antes con POST /v1/uploads',
        );
      }
      // 5. Tipo permitido para el destino
      if (!isKindAllowedForTarget(type, dto.kind)) {
        throw ValidationException.forField(
          'kind',
          `El tipo ${dto.kind} no vale para un adjunto de ${type}`,
        );
      }
      const clock = await dbClock(tx);
      const membership = await actorMembership(tx, user.id, wineryId);
      const row = await tx.lotAttachment.create({
        data: {
          lotId: null,
          wineryId,
          targetType: type,
          targetId,
          kind: dto.kind,
          title: dto.title,
          key: dto.key,
          mimeType: upload.mimeType,
          sizeBytes: upload.sizeBytes,
          sha256: upload.sha256,
          visibility: 'PRIVATE',
          createdAt: clock.now,
          createdByMembershipId: membership?.id ?? null,
          ...columns,
          ...provenance.columns,
        },
      });
      await markUploadLinked(tx, wineryId, dto.key, clock.now);
      await this.audit.record(tx, {
        action: AuditAction.ATTACHMENT_ADDED,
        resource: { type: ATTACHMENT_RESOURCE, id: row.id },
        organizationId: wineryId,
        after: {
          targetType: type,
          targetId,
          kind: dto.kind,
          title: dto.title,
          key: dto.key,
          sha256: upload.sha256,
          sizeBytes: upload.sizeBytes,
          ...provenance.audit,
        },
      });
      return row.id;
    }, AUDIT_TX_OPTIONS);
    return this.view(id);
  }

  /** Adjuntos de un registro de la bodega, los más recientes primero. */
  async list(
    wineryId: string | undefined,
    query: RecordAttachmentsQueryDto,
  ): Promise<Paginated<RecordAttachmentDto>> {
    if (!wineryId) {
      throw new AppException(
        403,
        ErrorCode.AUTH_INSUFFICIENT_PERMISSIONS,
        'Indica la bodega con ?wineryId=',
      );
    }
    const targetId = await resolveRecordRef(
      this.prisma,
      query.targetType,
      wineryId,
      query.targetId,
    );
    if (
      !(await loadTarget(this.prisma, query.targetType, wineryId, targetId))
    ) {
      throw new NotFoundException('El registro no existe en esta bodega');
    }
    const where = { wineryId, targetType: query.targetType, targetId };
    const [rows, total] = await Promise.all([
      this.prisma.lotAttachment.findMany({
        where,
        ...toPrismaPage(query),
        orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
      }),
      this.prisma.lotAttachment.count({ where }),
    ]);
    const [actors, provenance] = await Promise.all([
      resolveTraceActors(
        this.prisma,
        rows.map((r) => r.createdByMembershipId),
      ),
      provenanceByIds(
        this.prisma,
        'ATTACHMENT',
        rows.map((r) => r.id),
      ),
    ]);
    return toPage(
      rows.map((r) =>
        toView(
          r,
          actorOf(actors, r.createdByMembershipId),
          provenance.get(r.id) ?? null,
        ),
      ),
      total,
      query,
    );
  }

  private async view(id: string): Promise<RecordAttachmentDto> {
    const row = await this.prisma.lotAttachment.findUniqueOrThrow({
      where: { id },
    });
    const [actors, provenance] = await Promise.all([
      resolveTraceActors(this.prisma, [row.createdByMembershipId]),
      provenanceByIds(this.prisma, 'ATTACHMENT', [row.id]),
    ]);
    return toView(
      row,
      actorOf(actors, row.createdByMembershipId),
      provenance.get(row.id) ?? null,
    );
  }
}

function toView(
  row: LotAttachment,
  createdBy: TraceActor | null,
  provenance: ProvenanceView | null,
): RecordAttachmentDto {
  return {
    id: row.id,
    updatedAt: row.updatedAt.toISOString(),
    clientRecordId: row.clientRecordId,
    target: {
      type: row.targetType as RecordAttachmentTarget,
      id: row.targetId as string,
    },
    kind: row.kind as RecordAttachmentKind,
    title: row.title,
    key: row.key,
    mimeType: row.mimeType,
    sizeBytes: row.sizeBytes,
    sha256: row.sha256,
    createdAt: row.createdAt.toISOString(),
    createdBy,
    provenance,
  };
}

/** Lote y anulación del registro destino, o `null` si no es de la bodega. */
async function loadTarget(
  db: DbClient | Tx,
  type: RecordAttachmentTarget,
  wineryId: string,
  id: string,
): Promise<TargetFacts | null> {
  const where = { id, wineryId };
  switch (type) {
    case 'HARVEST_BATCH': {
      const row = await db.harvestBatch.findFirst({
        where,
        select: { lotId: true },
      });
      return row && { lotId: row.lotId, voided: false };
    }
    case 'MATURITY_ANALYSIS': {
      const row = await db.maturityAnalysis.findFirst({
        where,
        select: { voidedAt: true, harvestBatch: { select: { lotId: true } } },
      });
      return (
        row && { lotId: row.harvestBatch.lotId, voided: row.voidedAt !== null }
      );
    }
    case 'PHYTO_DECISION': {
      const row = await db.phytoDecision.findFirst({
        where,
        select: { voidedAt: true, harvestBatch: { select: { lotId: true } } },
      });
      return (
        row && { lotId: row.harvestBatch.lotId, voided: row.voidedAt !== null }
      );
    }
    case 'FERMENTATION_LOG': {
      const row = await db.fermentationLog.findFirst({
        where,
        select: {
          voidedAt: true,
          fermentationTank: { select: { lotId: true } },
        },
      });
      return (
        row && {
          lotId: row.fermentationTank.lotId,
          voided: row.voidedAt !== null,
        }
      );
    }
    case 'TREATMENT': {
      const row = await db.enologicalTreatment.findFirst({
        where,
        select: {
          voidedAt: true,
          fermentationTank: { select: { lotId: true } },
        },
      });
      return (
        row && {
          lotId: row.fermentationTank.lotId,
          voided: row.voidedAt !== null,
        }
      );
    }
    case 'TERROIR': {
      const row = await db.terroir.findFirst({ where, select: { id: true } });
      return row && { lotId: null, voided: false };
    }
  }
}
