import { Controller, Get, HttpStatus, Query } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import {
  OrgType,
  RequireActiveOrg,
  Roles,
} from '@modules/auth/decorators/authorization.decorators';
import { ApiErrorCodes } from '@modules/lots/contract/contract-responses';
import {
  AuthenticatedUser,
  CurrentUser,
} from '@shared/decorators/current-user.decorator';
import { TenantId } from '@shared/decorators/tenant-id.decorator';
import { SyncPullQueryDto, SyncPullResponseDto } from './dto/sync-pull.dto';
import { SyncPullService } from './sync-pull.service';

/** Descarga incremental de la app móvil (B-02). */
@ApiTags('Sync')
@ApiBearerAuth()
@OrgType('WINERY')
@RequireActiveOrg()
@Controller('sync')
export class SyncController {
  constructor(private readonly pull: SyncPullService) {}

  @Get('pull')
  @Roles('OWNER', 'ENOLOGIST', 'AGRONOMIST', 'OPERATOR', 'ACCOUNTANT')
  @ApiOperation({
    summary: 'Cambios de la bodega desde un cursor',
    description:
      'Sin `cursor`: descarga inicial. Recorre parcelas, lotes (abiertos, o que pasaron a terminal en la pasada), pesajes (ingreso en los últimos `SYNC_HARVEST_WINDOW_DAYS` o de un lote abierto) con su madurez y dictámenes, tanques activos con sus lecturas y tratamientos (en la inicial, los últimos `SYNC_READINGS_WINDOW_DAYS`) y adjuntos (sin URL firmada). Cada elemento tiene la forma de su endpoint de lectura más `updatedAt` y `clientRecordId`. Con `hasMore: false`, `nextCursor` es el de la próxima pasada (que vuelve a bajar los últimos `SYNC_OVERLAP_SECONDS`: la app hace upsert por `id`). `catalogs` y `alerts` solo en la primera página de cada pasada. No hay borrados: lo que sale de la ventana lo poda la app. Plataforma → 403.',
  })
  @ApiOkResponse({ type: SyncPullResponseDto })
  @ApiErrorCodes(HttpStatus.UNPROCESSABLE_ENTITY, [
    'VALIDATION_ERROR',
    'SYNC_CURSOR_INVALID (firma, versión, bodega, persona o rol)',
  ])
  @ApiErrorCodes(HttpStatus.GONE, ['SYNC_CURSOR_EXPIRED (más de 30 días)'])
  @ApiErrorCodes(HttpStatus.FORBIDDEN, [
    'AUTH_INSUFFICIENT_PERMISSIONS (plataforma)',
  ])
  get(
    @CurrentUser() user: AuthenticatedUser,
    @TenantId() wineryId: string | undefined,
    @Query() query: SyncPullQueryDto,
  ): Promise<SyncPullResponseDto> {
    return this.pull.pull(user, wineryId, query);
  }
}
