import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsDateString,
  IsInt,
  IsNumber,
  IsOptional,
  IsPositive,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { CorrectableResponseDto } from '@modules/lots/dto/correction-marks.dto';
import { TraceActorDto } from '@modules/lots/dto/lot.dto';
import { MATURITY_RANGES } from '@modules/lots/domain/maturity';
import {
  ClientRecordIdInput,
  ClientRecordIdOutput,
  UpdatedAtOutput,
} from '@shared/dto/client-record-id.dto';
import { WineryScopedPaginationQueryDto } from '@shared/dto/pagination-query.dto';
import {
  ProvenanceDto,
  ProvenanceInput,
  ProvenanceOutput,
  ProvenanceViewDto,
} from '@shared/dto/provenance.dto';

/** Años de campaña admitidos (como el de un lote). */
const MIN_HARVEST_YEAR = 2000;
const MAX_HARVEST_YEAR = 2100;

const OPTIONAL_DIFFERENCE =
  'Opcional, a diferencia del análisis de un pesaje (donde es obligatorio): en el campo a veces solo se mide °Bx.';

/** Muestreo de madurez de una parcela antes de vendimiar (B-15). */
export class CreateMaturitySampleDto {
  @ClientRecordIdInput()
  clientRecordId?: string;

  @ProvenanceInput()
  provenance?: ProvenanceDto;

  @ApiProperty({
    example: 2027,
    minimum: MIN_HARVEST_YEAR,
    maximum: MAX_HARVEST_YEAR,
    description:
      'Campaña: debe ser el año de `measuredAt` en America/La_Paz (si no → 422 `VALIDATION_ERROR` en `harvestYear`)',
  })
  @IsInt()
  @Min(MIN_HARVEST_YEAR)
  @Max(MAX_HARVEST_YEAR)
  harvestYear!: number;

  @ApiProperty({
    example: '2027-02-10T09:30:00-04:00',
    description: 'Momento de la medición. No futuro (5 min de tolerancia).',
  })
  @IsDateString()
  measuredAt!: string;

  @ApiProperty({
    example: 19.5,
    minimum: MATURITY_RANGES.brixDegrees.min,
    maximum: MATURITY_RANGES.brixDegrees.max,
    description: '°Bx',
  })
  @IsNumber()
  @Min(MATURITY_RANGES.brixDegrees.min)
  @Max(MATURITY_RANGES.brixDegrees.max)
  brixDegrees!: number;

  @ApiPropertyOptional({
    example: 3.3,
    minimum: MATURITY_RANGES.ph.min,
    maximum: MATURITY_RANGES.ph.max,
    description: OPTIONAL_DIFFERENCE,
  })
  @IsOptional()
  @IsNumber()
  @Min(MATURITY_RANGES.ph.min)
  @Max(MATURITY_RANGES.ph.max)
  ph?: number;

  @ApiPropertyOptional({
    example: 7.4,
    minimum: MATURITY_RANGES.acidityGl.min,
    maximum: MATURITY_RANGES.acidityGl.max,
    description: `Acidez total en g/L de ácido tartárico. ${OPTIONAL_DIFFERENCE}`,
  })
  @IsOptional()
  @IsNumber()
  @Min(MATURITY_RANGES.acidityGl.min)
  @Max(MATURITY_RANGES.acidityGl.max)
  acidityGl?: number;

  @ApiPropertyOptional({
    example: 182.5,
    maximum: MATURITY_RANGES.berryWeightG.max,
    description: 'Peso de 100 bayas en gramos (mayor que 0)',
  })
  @IsOptional()
  @IsNumber()
  @IsPositive()
  @Max(MATURITY_RANGES.berryWeightG.max)
  berryWeightG?: number;

  @ApiPropertyOptional({ maxLength: 2000 })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  notes?: string;
}

export class QueryMaturitySamplesDto extends WineryScopedPaginationQueryDto {
  @ApiPropertyOptional({ example: 2027, description: 'Filtrar por campaña' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(MIN_HARVEST_YEAR)
  @Max(MAX_HARVEST_YEAR)
  harvestYear?: number;
}

export class MaturitySampleResponseDto extends CorrectableResponseDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @UpdatedAtOutput()
  updatedAt!: string;

  @ClientRecordIdOutput()
  clientRecordId!: string | null;

  @ProvenanceOutput()
  provenance!: ProvenanceViewDto | null;

  @ApiProperty({ format: 'uuid' })
  terroirId!: string;

  @ApiProperty({ example: 2027 })
  harvestYear!: number;

  @ApiProperty({ example: '2027-02-10T13:30:00.000Z' })
  measuredAt!: string;

  @ApiProperty({ example: 19.5 })
  brixDegrees!: number;

  @ApiProperty({ type: Number, nullable: true, example: 3.3 })
  ph!: number | null;

  @ApiProperty({ type: Number, nullable: true, example: 7.4 })
  acidityGl!: number | null;

  @ApiProperty({ type: Number, nullable: true, example: 182.5 })
  berryWeightG!: number | null;

  @ApiProperty({ type: String, nullable: true })
  notes!: string | null;

  @ApiProperty({
    example: '2027-02-10T13:35:00.000Z',
    description: 'Alta en el servidor',
  })
  recordedAt!: string;

  @ApiProperty({ type: () => TraceActorDto, nullable: true })
  recordedBy!: TraceActorDto | null;
}
