import { applyDecorators } from '@nestjs/common';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, IsUUID } from 'class-validator';

/**
 * Campo de entrada `clientRecordId` (B-01): id generado por el cliente (UUID
 * v7 en la app móvil). Opcional: sin él, el alta es la de siempre. Nunca
 * `@IsUUID('4')` (rechazaría los v7).
 */
export function ClientRecordIdInput(): PropertyDecorator {
  return applyDecorators(
    ApiPropertyOptional({
      format: 'uuid',
      description:
        'Id generado por el cliente (UUID v7). Reenviar el mismo id devuelve el registro existente (201 con `Idempotent-Replayed: true`); el mismo id con otro contenido → 409 `CLIENT_RECORD_ID_REUSED`.',
    }),
    IsOptional(),
    IsUUID('all'),
  );
}

/** Campo de salida `clientRecordId` (B-01): siempre presente, `null` si el alta no lo trajo. */
export function ClientRecordIdOutput(): PropertyDecorator {
  return ApiProperty({
    type: String,
    format: 'uuid',
    nullable: true,
    description:
      'Id generado por el cliente en el alta (`null` si no lo envió). La app lo usa para casar lo descargado con sus filas locales.',
  });
}

/**
 * Campo de salida `updatedAt` (B-02): último cambio del registro, puesto por la
 * base. La app lo usa para casar lo descargado con sus filas locales.
 */
export function UpdatedAtOutput(): PropertyDecorator {
  return ApiProperty({
    type: String,
    format: 'date-time',
    description: 'Último cambio del registro (hora de la base, B-02)',
  });
}
