import { applyDecorators } from '@nestjs/common';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsInt,
  IsISO8601,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateBy,
  ValidateNested,
  ValidationOptions,
} from 'class-validator';

/** ± 7 días: un desfase mayor es un dato basura (422), no un reloj mal puesto. */
export const MAX_CLOCK_OFFSET_MS = 604_800_000;

/** Zona IANA que conoce el motor (`America/La_Paz`); no acepta desplazamientos sueltos. */
export function isIanaTimeZone(value: unknown): boolean {
  if (typeof value !== 'string' || value.length === 0 || value.length > 40) {
    return false;
  }
  if (!value.includes('/') && value !== 'UTC') return false;
  try {
    new Intl.DateTimeFormat(undefined, { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

function IsIanaTimeZone(options?: ValidationOptions): PropertyDecorator {
  return ValidateBy(
    {
      name: 'isIanaTimeZone',
      validator: {
        validate: (value: unknown) => isIanaTimeZone(value),
        defaultMessage: () =>
          'occurredTz debe ser una zona horaria IANA (p. ej. America/La_Paz)',
      },
    },
    options,
  );
}

/**
 * Procedencia de la captura en la app móvil (B-14). Opcional en las altas; el
 * ERP no la envía. El dispositivo **no** va aquí: sale de `X-Device-Id` (B-05).
 */
export class ProvenanceDto {
  @ApiProperty({
    example: '2026-11-28T10:03:11-04:00',
    description:
      'Cuándo se guardó en el teléfono (reloj corregido con el desfase), ISO 8601 **con zona**. No futura (5 min de tolerancia) ni anterior en más de 5 min a la fecha del hecho.',
  })
  @IsISO8601({ strict: true, strictSeparator: true })
  @Matches(/(Z|[+-]\d{2}:\d{2})$/, {
    message: 'capturedAt debe llevar la zona horaria (Z o ±hh:mm)',
  })
  capturedAt!: string;

  @ApiProperty({
    example: true,
    description: 'Se capturó sin conexión',
  })
  @IsBoolean()
  capturedOffline!: boolean;

  @ApiPropertyOptional({
    example: -42000,
    minimum: -MAX_CLOCK_OFFSET_MS,
    maximum: MAX_CLOCK_OFFSET_MS,
    description:
      'Desfase del reloj del teléfono respecto al servidor (ms) medido en el último contacto. Más de 5 min: se acepta y se marca en la bitácora.',
  })
  @IsOptional()
  @IsInt()
  @Min(-MAX_CLOCK_OFFSET_MS)
  @Max(MAX_CLOCK_OFFSET_MS)
  clockOffsetMs?: number;

  @ApiProperty({
    example: 'America/La_Paz',
    maxLength: 40,
    description: 'Zona horaria IANA del teléfono',
  })
  @IsString()
  @MaxLength(40)
  @IsIanaTimeZone()
  occurredTz!: string;
}

/** Procedencia en las respuestas internas (B-14); nunca en `/v1/public/*`. */
export class ProvenanceViewDto {
  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  capturedAt!: string | null;

  @ApiProperty({ type: Boolean, nullable: true })
  capturedOffline!: boolean | null;

  @ApiProperty({
    type: String,
    format: 'uuid',
    nullable: true,
    description: 'Dispositivo de la sesión que dio el alta (B-05)',
  })
  deviceId!: string | null;

  @ApiProperty({ type: Number, nullable: true })
  clockOffsetMs!: number | null;

  @ApiProperty({ type: String, nullable: true, example: 'America/La_Paz' })
  occurredTz!: string | null;
}

/**
 * Campo de salida `provenance` (B-14): siempre presente en la respuesta del
 * propio registro, `null` sin procedencia. Con `nested: true` el esquema no
 * lo exige: el DTO se reutiliza dentro de otro recurso (la parcela en el
 * pesaje, el pesaje en el tanque), donde no viene, igual que las marcas de
 * corrección (`CorrectableResponseDto`).
 */
export function ProvenanceOutput(
  options: { nested?: boolean } = {},
): PropertyDecorator {
  const description =
    'Procedencia de la captura (B-14): cuándo y desde qué dispositivo se capturó, si fue sin conexión, desfase del reloj y zona. `null` en lo dado de alta sin ella (p. ej. desde el ERP).';
  return options.nested
    ? ApiPropertyOptional({
        type: ProvenanceViewDto,
        nullable: true,
        description: `${description} Siempre en la respuesta propia del registro; puede faltar cuando va anidado en otro recurso.`,
      })
    : ApiProperty({ type: ProvenanceViewDto, nullable: true, description });
}

/** Campo de entrada `provenance` (B-14) de las altas que captura la app. */
export function ProvenanceInput(): PropertyDecorator {
  return applyDecorators(
    ApiPropertyOptional({
      type: ProvenanceDto,
      description:
        'Procedencia de la captura (solo la app móvil, B-14). El dispositivo sale de `X-Device-Id`, nunca del cuerpo.',
    }),
    IsOptional(),
    ValidateNested(),
    Type(() => ProvenanceDto),
  );
}
