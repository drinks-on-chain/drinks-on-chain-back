import { IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

/**
 * `POST /v1/auth/switch-organization` (contrato O0 §5). El refresco de la
 * sesión viaja en la cookie `doc_rt`; solo las sesiones de la app móvil
 * (B-04) lo envían en el cuerpo (en una sesión web sigue siendo 422).
 */
export class SwitchOrganizationDto {
  @ApiProperty({ example: '8d7e2c1a-4b5f-4c3d-9e8f-1a2b3c4d5e6f' })
  @IsUUID('all', { message: 'organizationId debe ser un UUID' })
  organizationId!: string;

  @ApiPropertyOptional({
    maxLength: 512,
    description:
      'Solo la app móvil (sesión `MOBILE`, sin cookie): el refresco de la sesión. En una sesión web → 422 `VALIDATION_ERROR`, como antes.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(512)
  refreshToken?: string;
}
