import { Injectable, NotFoundException } from '@nestjs/common';
import { MaturitySample, Prisma } from '@prisma/client';
import { AUDIT_TX_OPTIONS, AuditService } from '@shared/audit/audit.service';
import { AuditAction } from '@shared/audit/audit.actions';
import { toPage, toPrismaPage } from '@shared/dto/pagination-query.dto';
import { AppException } from '@shared/exceptions/app.exception';
import { ErrorCode } from '@shared/exceptions/error-codes';
import { ValidationException } from '@shared/exceptions/validation.exception';
import type { Paginated } from '@shared/interfaces/api-response.interface';
import { PrismaService } from '@shared/prisma/prisma.service';
import {
  ClientRecordColumns,
  ClientRecordRequest,
  resolveRecordRef,
  withClientRecord,
} from '@modules/lots/client-records';
import { CorrectionMarks, markRows } from '@modules/lots/correction-marks';
import { assertInstantNotFuture } from '@modules/lots/date-rules';
import { maturitySampleIssues } from '@modules/lots/domain/maturity';
import { captureProvenance, ProvenanceView } from '@modules/lots/provenance';
import {
  actorOf,
  resolveTraceActors,
  TraceActor,
} from '@modules/lots/trace-actors';
import { actorMembership, dbClock } from '@modules/lots/trace-db';
import type {
  CreateMaturitySampleDto,
  QueryMaturitySamplesDto,
} from './dto/maturity-sample.dto';

export interface MaturitySampleView {
  id: string;
  updatedAt: string;
  clientRecordId: string | null;
  terroirId: string;
  harvestYear: number;
  measuredAt: string;
  brixDegrees: number;
  ph: number | null;
  acidityGl: number | null;
  berryWeightG: number | null;
  notes: string | null;
  recordedAt: string;
  recordedBy: TraceActor | null;
}

/** Vista con marcas de corrección y procedencia (B-14). */
export type MaturitySampleResource = MaturitySampleView &
  CorrectionMarks & { provenance?: ProvenanceView | null };

/**
 * Muestreo de madurez por parcela (B-15): el agrónomo mide °Bx (y, si puede,
 * pH, acidez y peso de 100 bayas) antes de vendimiar para decidir cuándo
 * cosechar. Información agronómica previa a la cosecha: no entra en el lote,
 * ni en el expediente, ni en el pasaporte. Solo inserción; se corrige o anula
 * con `POST /v1/maturity-samples/{id}/corrections` (`CorrectionsService`).
 */
@Injectable()
export class MaturitySamplesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  /**
   * Alta. `ref` admite el id del servidor o el `clientRecordId` de la parcela
   * y un `clientRecordId` ya registrado devuelve el muestreo existente (B-01).
   */
  async create(
    wineryId: string,
    userId: string,
    ref: string,
    dto: CreateMaturitySampleDto,
    client?: ClientRecordRequest,
  ): Promise<MaturitySampleResource> {
    const terroirId = await resolveRecordRef(
      this.prisma,
      'TERROIR',
      wineryId,
      ref,
    );
    return withClientRecord({
      db: this.prisma,
      type: 'MATURITY_SAMPLE',
      op: 'maturitySample.create',
      wineryId,
      clientRecordId: dto.clientRecordId,
      parentId: terroirId,
      request: client,
      fallbackBody: dto,
      load: (id) => this.findView(id),
      create: (columns) =>
        this.createRecord(wineryId, userId, terroirId, dto, columns),
    });
  }

  private async createRecord(
    wineryId: string,
    userId: string,
    terroirId: string,
    dto: CreateMaturitySampleDto,
    columns: ClientRecordColumns | null,
  ): Promise<MaturitySampleResource> {
    const measuredAt = new Date(dto.measuredAt);
    const id = await this.prisma.$transaction(async (tx) => {
      // 1. La parcela es de la bodega (si no, 404) y está activa (si no, 409)
      const terroir = await tx.terroir.findFirst({
        where: { id: terroirId, wineryId },
        select: { id: true, isActive: true },
      });
      if (!terroir) {
        throw new NotFoundException(
          `Parcela con ID ${terroirId} no encontrada en esta bodega`,
        );
      }
      if (!terroir.isActive) {
        throw new AppException(
          409,
          ErrorCode.CONFLICT,
          'La parcela está dada de baja: no admite muestreos de madurez',
        );
      }
      // 2. Campaña del año de la medición y fecha no futura
      const issues = maturitySampleIssues({
        harvestYear: dto.harvestYear,
        measuredAt,
      });
      if (issues.length > 0) throw new ValidationException(issues);
      const clock = await dbClock(tx);
      assertInstantNotFuture('measuredAt', measuredAt, clock);
      // 3. Procedencia (B-14): no capturado antes de la medición
      const provenance = captureProvenance(
        dto.provenance,
        measuredAt,
        clock.now,
      );
      const membership = await actorMembership(tx, userId, wineryId);
      const sample = await tx.maturitySample.create({
        data: {
          wineryId,
          terroirId,
          ...columns,
          ...provenance.columns,
          harvestYear: dto.harvestYear,
          measuredAt,
          brixDegrees: new Prisma.Decimal(dto.brixDegrees),
          ph: decimalOrNull(dto.ph),
          acidityGl: decimalOrNull(dto.acidityGl),
          berryWeightG: decimalOrNull(dto.berryWeightG),
          notes: dto.notes?.trim() || null,
          recordedByMembershipId: membership?.id ?? null,
          createdAt: clock.now,
        },
      });
      // Misma acción que el análisis de un pesaje; el recurso los distingue
      await this.audit.record(tx, {
        action: AuditAction.MATURITY_ANALYZED,
        resource: { type: 'maturity_sample', id: sample.id },
        organizationId: wineryId,
        after: { ...sample, ...provenance.audit },
      });
      return sample.id;
    }, AUDIT_TX_OPTIONS);
    return this.findView(id);
  }

  /** Historial de la parcela, por fecha de medición (los anulados no cuentan). */
  async list(
    wineryId: string | undefined,
    ref: string,
    query: QueryMaturitySamplesDto,
  ): Promise<Paginated<MaturitySampleResource>> {
    const terroirId = wineryId
      ? await resolveRecordRef(this.prisma, 'TERROIR', wineryId, ref)
      : ref;
    const terroir = await this.prisma.terroir.findFirst({
      where: { id: terroirId, ...(wineryId && { wineryId }) },
      select: { id: true },
    });
    if (!terroir) {
      throw new NotFoundException(
        `Parcela con ID ${ref} no encontrada en esta bodega`,
      );
    }
    const where: Prisma.MaturitySampleWhereInput = {
      terroirId,
      voidedAt: null,
      ...(query.harvestYear !== undefined && {
        harvestYear: query.harvestYear,
      }),
    };
    const [rows, total] = await Promise.all([
      this.prisma.maturitySample.findMany({
        where,
        ...toPrismaPage(query),
        orderBy: [{ measuredAt: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
      }),
      this.prisma.maturitySample.count({ where }),
    ]);
    return toPage(await this.views(rows), total, query);
  }

  /** Vistas con marcas y procedencia (el mismo mapper para todas las lecturas). */
  async views(rows: MaturitySample[]): Promise<MaturitySampleResource[]> {
    const actors = await resolveTraceActors(
      this.prisma,
      rows.map((r) => r.recordedByMembershipId),
    );
    return markRows(
      this.prisma,
      'MATURITY_SAMPLE',
      rows.map((r) => toMaturitySampleView(r, actors)),
    );
  }

  async findView(id: string): Promise<MaturitySampleResource> {
    const row = await this.prisma.maturitySample.findUniqueOrThrow({
      where: { id },
    });
    const [view] = await this.views([row]);
    return view;
  }
}

function decimalOrNull(value: number | undefined): Prisma.Decimal | null {
  return value === undefined ? null : new Prisma.Decimal(value);
}

export function toMaturitySampleView(
  row: MaturitySample,
  actors: Map<string, TraceActor>,
): MaturitySampleView {
  return {
    id: row.id,
    updatedAt: row.updatedAt.toISOString(),
    clientRecordId: row.clientRecordId,
    terroirId: row.terroirId,
    harvestYear: row.harvestYear,
    measuredAt: row.measuredAt.toISOString(),
    brixDegrees: row.brixDegrees.toNumber(),
    ph: row.ph?.toNumber() ?? null,
    acidityGl: row.acidityGl?.toNumber() ?? null,
    berryWeightG: row.berryWeightG?.toNumber() ?? null,
    notes: row.notes,
    recordedAt: row.createdAt.toISOString(),
    recordedBy: actorOf(actors, row.recordedByMembershipId),
  };
}
