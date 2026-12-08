import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Post,
  Query,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiExtraModels,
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
import {
  SYNC_PUSH_BODY_DTOS,
  SYNC_PUSH_MAX_OPERATIONS,
  SyncPushDto,
  SyncPushResponseDto,
} from './dto/sync-push.dto';
import { SyncPushService } from './sync-push.service';
import { Idempotent } from '@shared/idempotency/idempotent.decorator';
import { CAPTURE_ROLES } from '@modules/lots/domain/capture-roles';
import type { MembershipRole } from '@modules/organizations/organization.constants';

/** Quien puede hacer al menos una de las altas del envío en lote. */
const PUSH_ROLES = [
  ...new Set(Object.values(CAPTURE_ROLES).flat()),
] as MembershipRole[];

/** Descarga incremental (B-02) y envío en lote (B-11) de la app móvil. */
@ApiTags('Sync')
@ApiExtraModels(...Object.values(SYNC_PUSH_BODY_DTOS))
@ApiBearerAuth()
@OrgType('WINERY')
@RequireActiveOrg()
@Controller('sync')
export class SyncController {
  constructor(
    private readonly pull: SyncPullService,
    private readonly pusher: SyncPushService,
  ) {}

  @Post('push')
  @HttpCode(HttpStatus.OK)
  @Idempotent()
  @Roles(...PUSH_ROLES)
  @ApiOperation({
    summary: 'Envío en lote de altas',
    description: `Hasta ${SYNC_PUSH_MAX_OPERATIONS} operaciones (cuerpo de 256 kB como máximo) con un resultado por operación. Cada una se valida, autoriza y ejecuta exactamente como su endpoint individual (mismo cuerpo, mismos roles, mismos errores), en orden y en su propia transacción: un fallo no deshace las anteriores. \`clientRecordId\` obligatorio por operación (idempotencia permanente, B-01); \`Idempotency-Key\` protege el lote entero 24 h. Con \`dependsOn\` hacia una operación del lote que no salió \`ACCEPTED\` → \`SKIPPED_DEPENDENCY\`. Pasado el presupuesto de tiempo (\`SYNC_PUSH_BUDGET_MS\`, 10 s) las que no empezaron salen \`NOT_PROCESSED\`. Responde 200 siempre que la petición en sí sea válida.`,
  })
  @ApiOkResponse({ type: SyncPushResponseDto })
  @ApiErrorCodes(HttpStatus.UNPROCESSABLE_ENTITY, [
    'VALIDATION_ERROR (más de 25 operaciones, cuerpo de más de 256 kB o forma inválida)',
  ])
  push(
    @CurrentUser() user: AuthenticatedUser,
    @TenantId() wineryId: string | undefined,
    @Body() dto: SyncPushDto,
  ): Promise<SyncPushResponseDto> {
    return this.pusher.push(wineryId ?? '', user, dto);
  }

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
