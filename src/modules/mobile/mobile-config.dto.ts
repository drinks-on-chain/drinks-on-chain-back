import { ApiProperty } from '@nestjs/swagger';

export class MobileUpdateUrlsDto {
  @ApiProperty({
    type: String,
    nullable: true,
    example:
      'https://play.google.com/store/apps/details?id=com.drinksonchain.mobile',
  })
  android!: string | null;

  @ApiProperty({ type: String, nullable: true })
  ios!: string | null;
}

export class MobilePhotoConfigDto {
  @ApiProperty({ example: 1600, description: 'Lado mayor de la foto (px)' })
  maxEdgePx!: number;

  @ApiProperty({ example: 80, description: 'Calidad JPEG (50–95)' })
  jpegQuality!: number;

  @ApiProperty({
    example: true,
    description: 'Por defecto, las fotos se suben solo con wifi',
  })
  wifiOnlyDefault!: boolean;
}

export class MobileSyncConfigDto {
  @ApiProperty({
    example: 60,
    description: 'Pesajes de la descarga por fecha de ingreso (días)',
  })
  harvestWindowDays!: number;

  @ApiProperty({
    example: 14,
    description: 'Lecturas y tratamientos de la descarga inicial (días)',
  })
  readingsWindowDays!: number;

  @ApiProperty({
    example: 24,
    description:
      'Horas sin descargar tras las que la app avisa de datos viejos',
  })
  staleDataWarningHours!: number;
}

/** `GET /v1/mobile/config` (B-10). */
export class MobileConfigDto {
  @ApiProperty({
    example: '1.0.0',
    description:
      'Por debajo, la app solo envía su cola y consulta (no captura) y pide actualizar. El servidor nunca rechaza un envío por la versión.',
  })
  minSupportedVersion!: string;

  @ApiProperty({ example: '1.2.0' })
  latestVersion!: string;

  @ApiProperty({ type: () => MobileUpdateUrlsDto })
  updateUrls!: MobileUpdateUrlsDto;

  @ApiProperty({
    example: 7,
    description:
      'Días sin conectar tras los que la app solo consulta y envía (≤ duración de la sesión móvil)',
  })
  maxOfflineDays!: number;

  @ApiProperty({ type: () => MobilePhotoConfigDto })
  photo!: MobilePhotoConfigDto;

  @ApiProperty({ type: () => MobileSyncConfigDto })
  sync!: MobileSyncConfigDto;

  @ApiProperty({
    example: 5,
    description:
      'Desfase del reloj del teléfono a partir del cual la app avisa',
  })
  clockSkewWarningMinutes!: number;
}
