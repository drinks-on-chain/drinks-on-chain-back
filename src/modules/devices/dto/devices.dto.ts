import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsDateString,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Max,
  MaxLength,
  Min,
  ValidateIf,
  ValidateNested,
} from 'class-validator';

/** Elementos de `pending` admitidos en un latido. */
export const HEARTBEAT_MAX_PENDING = 500;
/** Desfase de reloj aceptado (± 30 días en ms; más es un reloj roto). */
const MAX_CLOCK_OFFSET_MS = 30 * 24 * 60 * 60 * 1000;

const trim = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;

// ── Entradas ───────────────────────────────────────────────────────────────

export class HeartbeatPendingDto {
  @ApiProperty({
    type: String,
    format: 'uuid',
    nullable: true,
    description:
      'Lote de los registros pendientes (`null` = registros sin lote). Un lote de otra bodega se descarta sin error.',
  })
  @ValidateIf((_o, value) => value !== null)
  @IsUUID('all')
  lotId!: string | null;

  @ApiProperty({ minimum: 0, example: 3 })
  @IsInt()
  @Min(0)
  count!: number;

  @ApiProperty({ example: '2026-11-30T12:00:00.000Z' })
  @IsDateString()
  oldestPendingAt!: string;
}

export class HeartbeatDto {
  @ApiPropertyOptional({ maxLength: 30, example: '1.0.0+12' })
  @IsOptional()
  @IsString()
  @MaxLength(30)
  appVersion?: string;

  @ApiPropertyOptional({
    example: -1200,
    description:
      'Desfase del reloj del teléfono respecto al servidor, en milisegundos',
  })
  @IsOptional()
  @IsInt()
  @Min(-MAX_CLOCK_OFFSET_MS)
  @Max(MAX_CLOCK_OFFSET_MS)
  clockOffsetMs?: number;

  @ApiProperty({
    type: () => HeartbeatPendingDto,
    isArray: true,
    maxItems: HEARTBEAT_MAX_PENDING,
    description:
      'Pendientes por lote de la bodega activa. Reemplaza el resumen anterior del dispositivo en esta bodega; los elementos con `count: 0` no se guardan.',
  })
  @IsArray()
  @ArrayMaxSize(HEARTBEAT_MAX_PENDING)
  @ValidateNested({ each: true })
  @Type(() => HeartbeatPendingDto)
  pending!: HeartbeatPendingDto[];
}

export class RevokeOwnDeviceDto {
  @ApiPropertyOptional({ maxLength: 200, example: 'Teléfono perdido' })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(200)
  reason?: string;

  @ApiProperty({
    description:
      'El teléfono borra los datos de la app en el siguiente contacto',
  })
  @IsBoolean()
  wipe!: boolean;
}

export class RevokeTeamDeviceDto {
  @ApiProperty({
    minLength: 3,
    maxLength: 200,
    example: 'La persona dejó la bodega',
  })
  @Transform(trim)
  @IsString()
  @Length(3, 200)
  reason!: string;

  @ApiProperty({
    description:
      'El teléfono borra los datos de ESTA bodega en el siguiente contacto',
  })
  @IsBoolean()
  wipe!: boolean;
}

// ── Respuestas ─────────────────────────────────────────────────────────────

export class HeartbeatResponseDto {
  @ApiProperty({
    description:
      'Siempre `false` aquí: un dispositivo revocado recibe 401 `AUTH_DEVICE_REVOKED` antes',
  })
  wipe!: boolean;

  @ApiProperty({
    type: String,
    nullable: true,
    description:
      'Versión mínima de la app (B-10, igual que en `GET /v1/mobile/config`): por debajo, la app solo envía su cola y consulta',
  })
  minSupportedVersion!: string | null;

  @ApiProperty({
    example: 7,
    description: 'Días sin conectar antes de tener que entrar de nuevo',
  })
  maxOfflineDays!: number;
}

export class DeviceRevocationDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({
    enum: ['ALL', 'ORGANIZATION'],
    description:
      '`ALL`: la revocó la persona (todas las bodegas); `ORGANIZATION`: la dirección de una bodega',
  })
  scope!: 'ALL' | 'ORGANIZATION';

  @ApiProperty({ type: String, format: 'uuid', nullable: true })
  organizationId!: string | null;

  @ApiProperty()
  wipe!: boolean;

  @ApiProperty({ type: String, nullable: true })
  reason!: string | null;

  @ApiProperty({ example: '2026-11-30T12:00:00.000Z' })
  revokedAt!: string;

  @ApiProperty({
    type: String,
    nullable: true,
    description: 'El teléfono confirmó el borrado',
  })
  wipeConfirmedAt!: string | null;
}

export class DeviceDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ format: 'uuid' })
  installationId!: string;

  @ApiProperty({ enum: ['ANDROID', 'IOS'] })
  platform!: 'ANDROID' | 'IOS';

  @ApiProperty({ type: String, nullable: true, example: 'SM-A145M' })
  model!: string | null;

  @ApiProperty({ type: String, nullable: true, example: '14' })
  osVersion!: string | null;

  @ApiProperty({ type: String, nullable: true, example: '1.0.0+12' })
  appVersion!: string | null;

  @ApiProperty({ type: String, nullable: true, example: 'Teléfono báscula' })
  name!: string | null;

  @ApiProperty({ example: '2026-11-30T12:00:00.000Z' })
  firstSeenAt!: string;

  @ApiProperty({ example: '2026-11-30T12:00:00.000Z' })
  lastSeenAt!: string;

  @ApiProperty({ type: String, nullable: true })
  lastHeartbeatAt!: string | null;

  @ApiProperty({ type: Number, nullable: true })
  clockOffsetMs!: number | null;

  @ApiProperty({
    type: () => DeviceRevocationDto,
    isArray: true,
    description: 'Revocaciones vigentes',
  })
  revocations!: DeviceRevocationDto[];
}

export class DeviceOwnerDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ example: 'Ana Pérez' })
  fullName!: string;
}

export class DevicePendingDto {
  @ApiProperty({ type: String, format: 'uuid', nullable: true })
  lotId!: string | null;

  @ApiProperty({ example: 3 })
  count!: number;

  @ApiProperty({ example: '2026-11-30T12:00:00.000Z' })
  oldestPendingAt!: string;

  @ApiProperty({ example: '2026-11-30T12:05:00.000Z' })
  reportedAt!: string;
}

export class TeamDeviceDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ type: () => DeviceOwnerDto })
  user!: DeviceOwnerDto;

  @ApiProperty({ enum: ['ANDROID', 'IOS'] })
  platform!: 'ANDROID' | 'IOS';

  @ApiProperty({ type: String, nullable: true })
  model!: string | null;

  @ApiProperty({ type: String, nullable: true })
  osVersion!: string | null;

  @ApiProperty({ type: String, nullable: true })
  appVersion!: string | null;

  @ApiProperty({ type: String, nullable: true })
  name!: string | null;

  @ApiProperty({ example: '2026-11-30T12:00:00.000Z' })
  lastSeenAt!: string;

  @ApiProperty({ type: String, nullable: true })
  lastHeartbeatAt!: string | null;

  @ApiProperty({ type: Number, nullable: true })
  clockOffsetMs!: number | null;

  @ApiProperty({
    type: () => DevicePendingDto,
    isArray: true,
    description: 'Pendientes de ESTA bodega según el último latido',
  })
  pending!: DevicePendingDto[];

  @ApiProperty({
    type: () => DeviceRevocationDto,
    nullable: true,
    description:
      'Revocación vigente que afecta a esta bodega (de la dirección o de la propia persona)',
  })
  revocation!: DeviceRevocationDto | null;
}
