import { Controller, Get, Header, Inject } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Public } from '@modules/auth/decorators/public.decorator';
import { MobileConfigDto } from './mobile-config.dto';
import { MOBILE_CONFIG, MobileConfigView } from './mobile.config';

/** Configuración del cliente móvil (B-10): pública y cacheable. */
@ApiTags('Mobile')
@Controller('mobile')
export class MobileConfigController {
  constructor(
    @Inject(MOBILE_CONFIG) private readonly config: MobileConfigView,
  ) {}

  @Get('config')
  @Public()
  @Header('Cache-Control', 'public, max-age=300')
  @ApiOperation({
    summary: 'Configuración de la app móvil',
    description:
      'Sin sesión y sin datos de ninguna bodega. Versión mínima y última, enlaces de las tiendas, días máximos sin conectar, fotos y ventanas de la descarga. Cacheable 5 min; 60 por minuto por IP.',
  })
  @ApiOkResponse({ type: MobileConfigDto })
  get(): MobileConfigView {
    return this.config;
  }
}
