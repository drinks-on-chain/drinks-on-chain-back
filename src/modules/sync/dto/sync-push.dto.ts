import {
  ApiProperty,
  ApiPropertyOptional,
  getSchemaPath,
} from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsIn,
  IsObject,
  IsOptional,
  IsUUID,
  ValidateNested,
} from 'class-validator';
import { CreateHarvestBatchDto } from '@modules/harvest-batches/dto/create-harvest-batch.dto';
import {
  CreateMaturityAnalysisDto,
  CreatePhytoDecisionDto,
} from '@modules/harvest-batches/dto/phyto-decision.dto';
import {
  CreateLotCorrectionDto,
  CreateTerroirCorrectionDto,
} from '@modules/lots/contract/dto/corrections.dto';
import { CreateRecordAttachmentDto } from '@modules/lots/contract/dto/record-attachments.dto';
import { CreateMaturitySampleDto } from '@modules/maturity-samples/dto/maturity-sample.dto';
import { CreateTerroirDto } from '@modules/terroirs/dto/create-terroir.dto';
import { CreateEnologicalTreatmentDto } from '@modules/traceability/dto/create-enological-treatment.dto';
import { CreateFermentationLogDto } from '@modules/traceability/dto/create-fermentation-log.dto';
import type { ErpAction } from '@shared/permissions/erp-permissions';
import { ErrorBodyDto } from '@shared/dto/api-error-response.dto';

/** Operaciones por lote (B-11). */
export const SYNC_PUSH_MAX_OPERATIONS = 25;
export const SYNC_PUSH_MAX_DEPENDS_ON = 10;
/** Cuerpo máximo de `POST /v1/sync/push` (solo esta ruta). */
export const SYNC_PUSH_MAX_BODY = '256kb';

/** Tipo de operación → DTO de su endpoint individual (el mismo cuerpo). */
export const SYNC_PUSH_BODY_DTOS = {
  'terroir.create': CreateTerroirDto,
  'harvestBatch.create': CreateHarvestBatchDto,
  'maturityAnalysis.create': CreateMaturityAnalysisDto,
  'phytoDecision.create': CreatePhytoDecisionDto,
  'fermentationLog.create': CreateFermentationLogDto,
  'enologicalTreatment.create': CreateEnologicalTreatmentDto,
  'lotCorrection.create': CreateLotCorrectionDto,
  'terroirCorrection.create': CreateTerroirCorrectionDto,
  'attachment.create': CreateRecordAttachmentDto,
  'maturitySample.create': CreateMaturitySampleDto,
} as const;
export type SyncPushType = keyof typeof SYNC_PUSH_BODY_DTOS;

/** Permiso de cada operación: el de su endpoint individual (B-17). */
export const SYNC_PUSH_ACTIONS: Record<SyncPushType, ErpAction> = {
  'terroir.create': 'terroir.write',
  'harvestBatch.create': 'harvest.create',
  'maturityAnalysis.create': 'harvest.maturity',
  'phytoDecision.create': 'harvest.phyto',
  'fermentationLog.create': 'tank.log',
  'enologicalTreatment.create': 'tank.treatment',
  'lotCorrection.create': 'correction.lot',
  'terroirCorrection.create': 'correction.terroir',
  'attachment.create': 'attachment.create',
  'maturitySample.create': 'harvest.maturity',
};
export const SYNC_PUSH_TYPES = Object.keys(
  SYNC_PUSH_BODY_DTOS,
) as SyncPushType[];

export const SYNC_PUSH_PARENT_TYPES = [
  'HARVEST_BATCH',
  'FERMENTATION_TANK',
  'LOT',
  'TERROIR',
] as const;
export type SyncPushParentType = (typeof SYNC_PUSH_PARENT_TYPES)[number];

export const SYNC_PUSH_STATUSES = [
  'ACCEPTED',
  'REJECTED',
  'SKIPPED_DEPENDENCY',
  'RETRYABLE',
  'NOT_PROCESSED',
] as const;
export type SyncPushStatus = (typeof SYNC_PUSH_STATUSES)[number];

const TYPES_HELP =
  'Cada tipo usa el cuerpo y las reglas de su endpoint individual: `terroir.create` (`POST /v1/terroirs`), `harvestBatch.create` (`POST /v1/harvest-batches`), `maturityAnalysis.create` y `phytoDecision.create` (padre `HARVEST_BATCH`), `fermentationLog.create` y `enologicalTreatment.create` (padre `FERMENTATION_TANK`), `lotCorrection.create` (padre `LOT`), `terroirCorrection.create` y `maturitySample.create` (padre `TERROIR`) y `attachment.create` (`POST /v1/attachments`, el destino va en el cuerpo).';

export class SyncPushParentDto {
  @ApiProperty({ enum: SYNC_PUSH_PARENT_TYPES })
  @IsIn(SYNC_PUSH_PARENT_TYPES)
  type!: SyncPushParentType;

  @ApiProperty({
    format: 'uuid',
    description: 'Id del servidor o `clientRecordId` del padre',
  })
  @IsUUID('all')
  id!: string;
}

export class SyncPushOperationDto {
  @ApiProperty({
    format: 'uuid',
    description:
      'Id del cliente de la operación (B-01): igual al `body.clientRecordId` (si el cuerpo no lo trae, se copia)',
  })
  @IsUUID('all')
  clientRecordId!: string;

  @ApiProperty({ enum: SYNC_PUSH_TYPES, description: TYPES_HELP })
  @IsIn(SYNC_PUSH_TYPES)
  type!: SyncPushType;

  @ApiPropertyOptional({
    type: () => SyncPushParentDto,
    description: 'Obligatorio en los tipos con padre (ver `type`)',
  })
  @IsOptional()
  @ValidateNested()
  @Type(() => SyncPushParentDto)
  parent?: SyncPushParentDto;

  @ApiPropertyOptional({
    type: String,
    format: 'uuid',
    isArray: true,
    maxItems: SYNC_PUSH_MAX_DEPENDS_ON,
    description:
      '`clientRecordId` de operaciones de las que depende. Si una de este lote no salió `ACCEPTED`, esta sale `SKIPPED_DEPENDENCY`',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(SYNC_PUSH_MAX_DEPENDS_ON)
  @IsUUID('all', { each: true })
  dependsOn?: string[];

  @ApiProperty({
    description:
      'El cuerpo del endpoint individual del tipo, sin cambios (se valida igual que allí)',
    oneOf: Object.values(SYNC_PUSH_BODY_DTOS).map((dto) => ({
      $ref: getSchemaPath(dto),
    })),
  })
  @IsObject()
  body!: Record<string, unknown>;
}

export class SyncPushDto {
  @ApiProperty({
    type: () => SyncPushOperationDto,
    isArray: true,
    minItems: 1,
    maxItems: SYNC_PUSH_MAX_OPERATIONS,
  })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(SYNC_PUSH_MAX_OPERATIONS)
  @ValidateNested({ each: true })
  @Type(() => SyncPushOperationDto)
  operations!: SyncPushOperationDto[];
}

export class SyncPushResultDto {
  @ApiProperty({ format: 'uuid' })
  clientRecordId!: string;

  @ApiProperty({
    enum: SYNC_PUSH_STATUSES,
    description:
      '`ACCEPTED` creado o ya existía (B-01) · `REJECTED` 4xx de validación, permiso o regla · `SKIPPED_DEPENDENCY` su `dependsOn` no se aceptó en este lote · `RETRYABLE` error transitorio · `NOT_PROCESSED` se agotó el tiempo del lote',
  })
  status!: SyncPushStatus;

  @ApiProperty({
    type: Number,
    nullable: true,
    example: 201,
    description: 'El estado que habría dado el endpoint individual',
  })
  httpStatus!: number | null;

  @ApiProperty({
    type: 'object',
    additionalProperties: true,
    nullable: true,
    description:
      'Con `ACCEPTED`: el recurso, igual que en la respuesta del endpoint individual',
  })
  resource!: Record<string, unknown> | null;

  @ApiProperty({
    type: () => ErrorBodyDto,
    nullable: true,
    description:
      'Con `REJECTED`: el mismo error que el endpoint individual (código, mensaje y detalles)',
  })
  error!: ErrorBodyDto | null;

  @ApiProperty({
    type: String,
    format: 'uuid',
    nullable: true,
    description: 'Con `SKIPPED_DEPENDENCY`: la operación de la que dependía',
  })
  dependsOn!: string | null;
}

export class SyncPushResponseDto {
  @ApiProperty({
    type: () => SyncPushResultDto,
    isArray: true,
    description: 'Un resultado por operación, en el mismo orden',
  })
  results!: SyncPushResultDto[];
}
