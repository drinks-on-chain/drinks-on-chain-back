import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { HarvestBatchResponseDto } from '@modules/harvest-batches/dto/harvest-batch-response.dto';
import {
  MaturityAnalysisResponseDto,
  PhytoDecisionResponseDto,
} from '@modules/harvest-batches/dto/phyto-decision.dto';
import {
  LotSummaryDto,
  LotLockDto,
  LotRulesDto,
  TraceActorDto,
} from '@modules/lots/dto/lot.dto';
import { RecordAttachmentTargetDto } from '@modules/lots/contract/dto/record-attachments.dto';
import { MaturitySampleResponseDto } from '@modules/maturity-samples/dto/maturity-sample.dto';
import { TerroirResponseDto } from '@modules/terroirs/dto/terroir-response.dto';
import {
  EnologicalTreatmentResponseDto,
  FermentationLogResponseDto,
} from '@modules/traceability/dto/fermentation-records-response.dto';
import { FermentationTankResponseDto } from '@modules/traceability/dto/fermentation-tank-response.dto';
import {
  ClientRecordIdOutput,
  UpdatedAtOutput,
} from '@shared/dto/client-record-id.dto';
import {
  ProvenanceOutput,
  ProvenanceViewDto,
} from '@shared/dto/provenance.dto';
import { DEFAULT_SYNC_PAGE_LIMIT, MAX_SYNC_PAGE_LIMIT } from '../sync.config';

export class SyncPullQueryDto {
  @ApiPropertyOptional({
    maxLength: 2048,
    description:
      'Opaco: el `nextCursor` de la página anterior. Sin él, descarga inicial.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(2048)
  cursor?: string;

  @ApiPropertyOptional({
    minimum: 1,
    maximum: MAX_SYNC_PAGE_LIMIT,
    default: DEFAULT_SYNC_PAGE_LIMIT,
    description: 'Elementos en la página, sumando todos los tipos',
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(MAX_SYNC_PAGE_LIMIT)
  limit?: number;
}

/** Lote de la descarga: el resumen del listado más sus reglas y candados. */
export class SyncLotDto extends LotSummaryDto {
  @ApiProperty({
    type: () => LotRulesDto,
    description: 'Instantánea de reglas del lote (la validación local la usa)',
  })
  rules!: LotRulesDto;

  @ApiProperty({ type: () => LotLockDto, isArray: true })
  locks!: LotLockDto[];
}

/** Adjunto (del lote o de un registro) sin URL firmada. */
export class SyncAttachmentDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @UpdatedAtOutput()
  updatedAt!: string;

  @ClientRecordIdOutput()
  clientRecordId!: string | null;

  @ProvenanceOutput()
  provenance!: ProvenanceViewDto | null;

  @ApiProperty({
    type: String,
    format: 'uuid',
    nullable: true,
    description: 'Lote del adjunto; `null` en los adjuntos de registros',
  })
  lotId!: string | null;

  @ApiProperty({
    type: () => RecordAttachmentTargetDto,
    nullable: true,
    description: 'Registro del adjunto; `null` en los adjuntos del lote',
  })
  target!: RecordAttachmentTargetDto | null;

  @ApiProperty({ example: 'SCALE_TICKET' })
  kind!: string;

  @ApiProperty()
  title!: string;

  @ApiProperty({
    description: 'Para verlo: `GET /v1/uploads/url?key=`',
  })
  key!: string;

  @ApiProperty({ type: String, nullable: true })
  mimeType!: string | null;

  @ApiProperty({ type: Number, nullable: true })
  sizeBytes!: number | null;

  @ApiProperty({ type: String, nullable: true })
  sha256!: string | null;

  @ApiProperty({ enum: ['PRIVATE', 'PUBLIC'] })
  visibility!: string;

  @ApiProperty({ example: '2026-11-30T12:00:00.000Z' })
  createdAt!: string;

  @ApiProperty({ type: () => TraceActorDto, nullable: true })
  createdBy!: TraceActorDto | null;
}

export class SyncChangesDto {
  @ApiProperty({ type: () => TerroirResponseDto, isArray: true })
  terroirs!: TerroirResponseDto[];

  @ApiProperty({ type: () => SyncLotDto, isArray: true })
  lots!: SyncLotDto[];

  @ApiProperty({ type: () => HarvestBatchResponseDto, isArray: true })
  harvestBatches!: HarvestBatchResponseDto[];

  @ApiProperty({ type: () => MaturityAnalysisResponseDto, isArray: true })
  maturityAnalyses!: MaturityAnalysisResponseDto[];

  @ApiProperty({ type: () => PhytoDecisionResponseDto, isArray: true })
  phytoDecisions!: PhytoDecisionResponseDto[];

  @ApiProperty({
    type: () => FermentationTankResponseDto,
    isArray: true,
    description: 'Sin lecturas ni tratamientos incrustados (van aparte)',
  })
  fermentationTanks!: FermentationTankResponseDto[];

  @ApiProperty({ type: () => FermentationLogResponseDto, isArray: true })
  fermentationLogs!: FermentationLogResponseDto[];

  @ApiProperty({ type: () => EnologicalTreatmentResponseDto, isArray: true })
  enologicalTreatments!: EnologicalTreatmentResponseDto[];

  @ApiProperty({ type: () => SyncAttachmentDto, isArray: true })
  lotAttachments!: SyncAttachmentDto[];

  @ApiProperty({
    type: () => MaturitySampleResponseDto,
    isArray: true,
    description:
      'Muestreos de madurez de las parcelas (B-15), los anulados incluidos (`voided`). En la descarga inicial, los medidos en los últimos 60 días (`SYNC_HARVEST_WINDOW_DAYS`)',
  })
  maturitySamples!: MaturitySampleResponseDto[];
}

export class SyncAdditiveDto {
  @ApiProperty({ example: 'Metabisulfito de potasio' })
  name!: string;

  @ApiProperty({ type: String, nullable: true })
  supplier!: string | null;

  @ApiProperty({ example: 5 })
  lastDosageGPerHl!: number;
}

export class SyncCatalogsDto {
  @ApiProperty({
    type: () => SyncAdditiveDto,
    isArray: true,
    description:
      'Aditivos usados en la bodega en los últimos 365 días (máx. 100, los más usados primero)',
  })
  additives!: SyncAdditiveDto[];

  @ApiProperty({
    type: 'object',
    additionalProperties: true,
    description:
      'Valores efectivos de los ajustes inmediatos que la app necesita para validar en local (`clave → valor`)',
  })
  settings!: Record<string, unknown>;
}

export class SyncFermentationAlertDto {
  @ApiProperty({ format: 'uuid' })
  tankId!: string;

  @ApiProperty({ enum: ['HIGH_TEMPERATURE', 'NO_READING'] })
  kind!: string;

  @ApiProperty({
    type: String,
    nullable: true,
    description: 'Última lectura (o `null` si no hay)',
  })
  since!: string | null;
}

export class SyncPendingPhytoDto {
  @ApiProperty({ format: 'uuid' })
  harvestBatchId!: string;

  @ApiProperty({
    type: String,
    format: 'date-time',
    nullable: true,
    description: 'Inicio de la cuarentena sin resolver; `null` si no la hay',
  })
  quarantinedSince!: string | null;

  @ApiProperty({
    description:
      'La cuarentena superó `trazabilidad.fitosanitario.horasAvisoCuarentena`',
  })
  quarantineOverdue!: boolean;
}

export class SyncAlertsDto {
  @ApiProperty({ type: () => SyncFermentationAlertDto, isArray: true })
  fermentation!: SyncFermentationAlertDto[];

  @ApiProperty({ type: () => SyncPendingPhytoDto, isArray: true })
  pendingPhyto!: SyncPendingPhytoDto[];
}

export class SyncPullResponseDto {
  @ApiProperty({
    example: '2026-11-30T14:00:00.000Z',
    description: 'Hora de la base',
  })
  serverTime!: string;

  @ApiProperty({
    description:
      'Cursor de la página siguiente (o, con `hasMore: false`, el de la próxima pasada)',
  })
  nextCursor!: string;

  @ApiProperty()
  hasMore!: boolean;

  @ApiProperty({ type: () => SyncChangesDto })
  changes!: SyncChangesDto;

  @ApiProperty({
    type: () => SyncCatalogsDto,
    nullable: true,
    description: 'Solo en la primera página de cada pasada',
  })
  catalogs!: SyncCatalogsDto | null;

  @ApiProperty({
    type: () => SyncAlertsDto,
    nullable: true,
    description: 'Solo en la primera página de cada pasada',
  })
  alerts!: SyncAlertsDto | null;
}
