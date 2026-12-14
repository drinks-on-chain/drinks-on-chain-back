import { ApiProperty } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsIn,
  IsString,
  IsUUID,
  Length,
  MaxLength,
  ValidateNested,
} from 'class-validator';
import { TraceActorDto } from '@modules/lots/dto/lot.dto';
import {
  ClientRecordIdInput,
  ClientRecordIdOutput,
} from '@shared/dto/client-record-id.dto';
import {
  ProvenanceDto,
  ProvenanceInput,
  ProvenanceOutput,
  ProvenanceViewDto,
} from '@shared/dto/provenance.dto';
import { WineryScopedPaginationQueryDto } from '@shared/dto/pagination-query.dto';
import {
  RECORD_ATTACHMENT_KINDS,
  RECORD_ATTACHMENT_TARGETS,
  type RecordAttachmentKind,
  type RecordAttachmentTarget,
} from '../../domain/record-attachments';
import { UpdatedAtOutput } from '@shared/dto/client-record-id.dto';

const trim = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;

const KINDS_HELP =
  'Tipos por destino: pesaje (`SCALE_TICKET`, `GRAPE_PHOTO`, `PHOTO`, `OTHER`); madurez (`PHOTO`, `LAB_REPORT`, `OTHER`); dictamen (`PHYTO_REPORT`, `GRAPE_PHOTO`, `PHOTO`, `OTHER`); lectura (`PHOTO`, `OTHER`); tratamiento (`ADDITIVE_LABEL`, `PHOTO`, `OTHER`); parcela (`PHOTO`, `DO_CERTIFICATE`, `OTHER`). Otro → 422 en `kind`.';

export class RecordAttachmentTargetDto {
  @ApiProperty({ enum: RECORD_ATTACHMENT_TARGETS })
  @IsIn(RECORD_ATTACHMENT_TARGETS)
  type!: RecordAttachmentTarget;

  @ApiProperty({
    format: 'uuid',
    description: 'Id del servidor o `clientRecordId` del registro',
  })
  @IsUUID('all')
  id!: string;
}

export class CreateRecordAttachmentDto {
  @ClientRecordIdInput()
  clientRecordId?: string;

  @ProvenanceInput()
  provenance?: ProvenanceDto;

  @ApiProperty({ type: () => RecordAttachmentTargetDto })
  @ValidateNested()
  @Type(() => RecordAttachmentTargetDto)
  target!: RecordAttachmentTargetDto;

  @ApiProperty({ enum: RECORD_ATTACHMENT_KINDS, description: KINDS_HELP })
  @IsIn(RECORD_ATTACHMENT_KINDS)
  kind!: RecordAttachmentKind;

  @ApiProperty({ minLength: 1, maxLength: 200, example: 'Ticket báscula' })
  @Transform(trim)
  @IsString()
  @Length(1, 200)
  title!: string;

  @ApiProperty({
    example: 'org/5f1c0000-0000-4000-8000-000000000000/fotos/2026/11/x.jpg',
    description:
      '`key` de `POST /v1/uploads` de esta bodega (subida desde B-07); si no → 422 en `key`',
  })
  @IsString()
  @MaxLength(500)
  key!: string;
}

export class RecordAttachmentsQueryDto extends WineryScopedPaginationQueryDto {
  @ApiProperty({ enum: RECORD_ATTACHMENT_TARGETS })
  @IsIn(RECORD_ATTACHMENT_TARGETS)
  targetType!: RecordAttachmentTarget;

  @ApiProperty({
    format: 'uuid',
    description: 'Id del servidor o `clientRecordId` del registro',
  })
  @IsUUID('all')
  targetId!: string;
}

export class RecordAttachmentDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @UpdatedAtOutput()
  updatedAt!: string;

  @ClientRecordIdOutput()
  clientRecordId!: string | null;

  @ProvenanceOutput()
  provenance!: ProvenanceViewDto | null;

  @ApiProperty({ type: () => RecordAttachmentTargetDto })
  target!: RecordAttachmentTargetDto;

  @ApiProperty({ enum: RECORD_ATTACHMENT_KINDS })
  kind!: RecordAttachmentKind;

  @ApiProperty({ example: 'Ticket báscula' })
  title!: string;

  @ApiProperty({
    description:
      'Para verlo: `GET /v1/uploads/url?key=` (URL firmada de corta vida)',
  })
  key!: string;

  @ApiProperty({ type: String, nullable: true, example: 'image/jpeg' })
  mimeType!: string | null;

  @ApiProperty({ type: Number, nullable: true, example: 254_301 })
  sizeBytes!: number | null;

  @ApiProperty({ type: String, nullable: true })
  sha256!: string | null;

  @ApiProperty({ example: '2026-11-30T12:00:00.000Z' })
  createdAt!: string;

  @ApiProperty({ type: () => TraceActorDto, nullable: true })
  createdBy!: TraceActorDto | null;
}
