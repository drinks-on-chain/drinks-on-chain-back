import {
  IsEmail,
  IsIn,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  ValidateNested,
} from 'class-validator';
import { Transform, Type } from 'class-transformer';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export const DEVICE_PLATFORMS = ['ANDROID', 'IOS'] as const;

/** Instalación de la app móvil que inicia sesión (B-04, B-05). */
export class LoginDeviceDto {
  @ApiProperty({
    format: 'uuid',
    description:
      'Generado por la app al instalarse (UUID v7). Se envía después en `X-Device-Id`.',
  })
  @IsUUID('all')
  installationId!: string;

  @ApiProperty({ enum: DEVICE_PLATFORMS })
  @IsIn(DEVICE_PLATFORMS)
  platform!: (typeof DEVICE_PLATFORMS)[number];

  @ApiPropertyOptional({ maxLength: 100, example: 'SM-A145M' })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  model?: string;

  @ApiPropertyOptional({ maxLength: 30, example: '14' })
  @IsOptional()
  @IsString()
  @MaxLength(30)
  osVersion?: string;

  @ApiPropertyOptional({ maxLength: 30, example: '1.0.0+12' })
  @IsOptional()
  @IsString()
  @MaxLength(30)
  appVersion?: string;

  @ApiPropertyOptional({ maxLength: 80, example: 'Teléfono báscula' })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @MaxLength(80)
  name?: string;
}

export class LoginDto {
  @ApiProperty({
    example: 'juan.perez@bodega.bo',
    description: 'Correo electrónico registrado del usuario',
  })
  @IsEmail({}, { message: 'El correo electrónico debe ser válido' })
  @IsNotEmpty({ message: 'El correo electrónico es requerido' })
  email!: string;

  @ApiProperty({
    example: 'Password123!',
    description: 'Contraseña de la cuenta',
  })
  @IsString()
  @IsNotEmpty({ message: 'La contraseña es requerida' })
  password!: string;

  @ApiPropertyOptional({
    type: () => LoginDeviceDto,
    description:
      'Solo la app móvil (B-04): la sesión es `MOBILE`, el refresco viaja en el cuerpo (`tokens.refreshToken`) y no hay cookie. Solo personal de bodega.',
  })
  @IsOptional()
  @ValidateNested()
  @Type(() => LoginDeviceDto)
  device?: LoginDeviceDto;
}
