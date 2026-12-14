import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { CorrectableResponseDto } from '@modules/lots/dto/correction-marks.dto';
import { HarvestBatchResponseDto } from '@modules/harvest-batches/dto/harvest-batch-response.dto';
import { DoEvaluationDto } from '@modules/lots/dto/lot.dto';
import { ClientRecordIdOutput } from '@shared/dto/client-record-id.dto';
import {
  ProvenanceOutput,
  ProvenanceViewDto,
} from '@shared/dto/provenance.dto';
import { UpdatedAtOutput } from '@shared/dto/client-record-id.dto';

export class TerroirResponseDto extends CorrectableResponseDto {
  @ApiProperty({ example: 'a1b2c3d4-e5f6-7a8b-9c0d-1e2f3a4b5c6d' })
  id!: string;

  @UpdatedAtOutput()
  updatedAt!: string;

  @ClientRecordIdOutput()
  clientRecordId!: string | null;

  @ProvenanceOutput({ nested: true })
  provenance?: ProvenanceViewDto | null;

  @ApiProperty({ example: 'a1b2c3d4-e5f6-7a8b-9c0d-1e2f3a4b5c6d' })
  wineryId!: string;

  @ApiProperty({ example: 'Cuartel 4 - La Finca El Potrero' })
  parcelName!: string;

  @ApiPropertyOptional({ type: String, nullable: true, example: 'CAT-TL-4022' })
  cadastreCode?: string | null;

  @ApiProperty({ example: 4.5 })
  surfaceHectares!: number;

  @ApiProperty({ example: 1850.0 })
  altitudeMasl!: number;

  @ApiPropertyOptional({ type: Number, nullable: true, example: -21.48512 })
  latitude?: number | null;

  @ApiPropertyOptional({ type: Number, nullable: true, example: -64.78921 })
  longitude?: number | null;

  @ApiPropertyOptional({
    type: 'object',
    additionalProperties: true,
    nullable: true,
  })
  geographicPolygonGeojson?: Record<string, unknown> | null;

  @ApiProperty({ example: 'uva' })
  rawMaterialType!: string;

  @ApiProperty({ example: 'Moscatel de Alejandría' })
  varietyName!: string;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    example: 'Franco-arcilloso',
  })
  soilType?: string | null;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    example: 'Riego por goteo',
  })
  irrigationSystem?: string | null;

  @ApiProperty({
    example: true,
    description:
      'Aptitud D.O. Singani **calculada** por el servidor con los valores efectivos de la bodega (altitud y cepa; EA-03). En la entrada se ignora',
  })
  isDoEligible!: boolean;

  @ApiPropertyOptional({
    type: () => DoEvaluationDto,
    description:
      'Detalle de la evaluación D.O. (`rulesSource: EFFECTIVE_SETTINGS`); en las rutas de parcelas (no en las anidadas)',
  })
  doEvaluation?: DoEvaluationDto;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    example: 'D.O. Singani',
  })
  doType?: string | null;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    example: 'https://storage.drinksonchain.com/cert/do-potrero.pdf',
  })
  doCertificateUrl?: string | null;

  @ApiProperty({ example: true })
  isActive!: boolean;

  @ApiProperty({ example: '2026-09-06T12:00:00.000Z' })
  createdAt!: Date;

  @ApiPropertyOptional({
    type: () => HarvestBatchResponseDto,
    isArray: true,
    description: 'Solo en el detalle',
  })
  harvestBatches?: HarvestBatchResponseDto[];
}
