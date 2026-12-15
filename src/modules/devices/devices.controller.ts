import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiHeader,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import type { Request } from 'express';
import {
  AuthenticatedUser,
  CurrentUser,
} from '@shared/decorators/current-user.decorator';
import { TenantId } from '@shared/decorators/tenant-id.decorator';
import { Idempotent } from '@shared/idempotency/idempotent.decorator';
import { ApiPaginatedResponse } from '@shared/decorators/api-paginated-response.decorator';
import {
  PaginationQueryDto,
  WineryScopedPaginationQueryDto,
} from '@shared/dto/pagination-query.dto';
import type { Paginated } from '@shared/interfaces/api-response.interface';
import { ApiErrorCodes } from '@modules/lots/contract/contract-responses';
import { Public } from '@modules/auth/decorators/public.decorator';
import {
  Audience,
  OrgType,
  PlatformReadOnly,
  Roles,
} from '@modules/auth/decorators/authorization.decorators';
import {
  bearerToken,
  DEVICE_ID_HEADER,
} from '@modules/auth/guards/access-token.guard';
import {
  DeviceDto,
  DeviceRevocationDto,
  HeartbeatDto,
  HeartbeatResponseDto,
  RevokeOwnDeviceDto,
  RevokeTeamDeviceDto,
  TeamDeviceDto,
} from './dto/devices.dto';
import { DevicesService } from './devices.service';
import { rolesFor } from '@shared/permissions/erp-permissions';

const DEVICE_HEADER_DOC = {
  name: 'X-Device-Id',
  required: true,
  description:
    'Instalación de la app (`installationId` del login). Obligatoria en las sesiones de la app móvil: si falta o no coincide → 401 `AUTH_TOKEN_INVALID`.',
  schema: { type: 'string', format: 'uuid' },
} as const;

/** Dispositivo de la sesión en curso (solo la app móvil, B-05). */
@ApiTags('Dispositivos')
@ApiBearerAuth()
@Audience('STAFF')
@Controller('devices/current')
export class CurrentDeviceController {
  constructor(private readonly devices: DevicesService) {}

  @Post('heartbeat')
  @HttpCode(HttpStatus.OK)
  @Idempotent()
  @ApiHeader(DEVICE_HEADER_DOC)
  @ApiHeader({
    name: 'X-App-Version',
    required: false,
    description:
      'Versión de la app (B-10). Si el cuerpo no trae `appVersion`, se registra esta; nunca se usa para rechazar.',
  })
  @ApiOperation({
    summary: 'Latido del dispositivo',
    description:
      'Versión, desfase del reloj y pendientes por lote de la bodega activa (reemplaza el resumen anterior). Solo sesiones de la app móvil (una sesión web → 403). Los lotes de otra bodega se descartan sin error. Sin bitácora.',
  })
  @ApiOkResponse({ type: HeartbeatResponseDto })
  @ApiErrorCodes(HttpStatus.FORBIDDEN, [
    'AUTH_INSUFFICIENT_PERMISSIONS (sesión web)',
  ])
  heartbeat(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: HeartbeatDto,
    @Headers('x-app-version') appVersion?: string,
  ): Promise<HeartbeatResponseDto> {
    return this.devices.heartbeat(user, dto, appVersion);
  }

  @Post('wipe-confirmation')
  @Public()
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiHeader(DEVICE_HEADER_DOC)
  @ApiOperation({
    summary: 'Confirmar el borrado remoto',
    description:
      'El teléfono avisa de que borró los datos tras un `AUTH_DEVICE_REVOKED` con `wipe: true`. Admite el acceso caducado o de una sesión revocada (se comprueba la firma, que la sesión sea móvil y `X-Device-Id`). Siempre 204; 10 por minuto por IP.',
  })
  @ApiNoContentResponse({ description: 'Recibido' })
  async confirmWipe(@Req() req: Request): Promise<void> {
    const header = req.headers[DEVICE_ID_HEADER];
    await this.devices.confirmWipe(
      bearerToken(req),
      typeof header === 'string' ? header : null,
    );
  }
}

/** Mis dispositivos (cualquier persona del personal). */
@ApiTags('Dispositivos')
@ApiBearerAuth()
@Audience('STAFF')
@Controller('account/devices')
export class AccountDevicesController {
  constructor(private readonly devices: DevicesService) {}

  @Get()
  @ApiOperation({
    summary: 'Mis dispositivos',
    description: 'Instalaciones de la app con sus revocaciones vigentes.',
  })
  @ApiPaginatedResponse(DeviceDto, { description: 'Página de dispositivos' })
  list(
    @CurrentUser() user: AuthenticatedUser,
    @Query() query: PaginationQueryDto,
  ): Promise<Paginated<DeviceDto>> {
    return this.devices.listMine(user.id, query);
  }

  @Post(':id/revoke')
  @HttpCode(HttpStatus.CREATED)
  @Idempotent()
  @ApiOperation({
    summary: 'Revocar uno de mis dispositivos',
    description:
      'Cierra sus sesiones en todas las bodegas (`scope: ALL`). Con `wipe: true` el teléfono borra los datos de la app. Un login nuevo desde ese dispositivo levanta la revocación.',
  })
  @ApiCreatedResponse({ type: DeviceRevocationDto })
  @ApiErrorCodes(HttpStatus.NOT_FOUND, ['NOT_FOUND (no es tuyo)'])
  revoke(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: RevokeOwnDeviceDto,
  ): Promise<DeviceRevocationDto> {
    return this.devices.revokeMine(user, id, dto);
  }
}

/** Dispositivos del equipo de la bodega activa. */
@ApiTags('Dispositivos')
@ApiBearerAuth()
@OrgType('WINERY')
@PlatformReadOnly()
@Controller('team/devices')
export class TeamDevicesController {
  constructor(private readonly devices: DevicesService) {}

  @Get()
  @Roles(...rolesFor('device.read'))
  @ApiOperation({
    summary: 'Dispositivos del equipo',
    description:
      'Dispositivos de los miembros activos que han usado la app con esta bodega: último contacto, versión, pendientes de ESTA bodega y revocación vigente que le afecta.',
  })
  @ApiPaginatedResponse(TeamDeviceDto, {
    description: 'Página de dispositivos del equipo',
  })
  list(
    @TenantId() wineryId: string | undefined,
    @Query() query: WineryScopedPaginationQueryDto,
  ): Promise<Paginated<TeamDeviceDto>> {
    return this.devices.listTeam(wineryId, query);
  }

  @Post(':id/revoke')
  @HttpCode(HttpStatus.CREATED)
  @Idempotent()
  @Roles(...rolesFor('device.manage'))
  @ApiOperation({
    summary: 'Revocar el acceso de un dispositivo a la bodega',
    description:
      'Solo para esta bodega (`scope: ORGANIZATION`): cierra las sesiones del dispositivo con esta bodega activa; las de otras bodegas siguen. Con `wipe: true` el teléfono borra los datos de esta bodega.',
  })
  @ApiCreatedResponse({ type: DeviceRevocationDto })
  @ApiErrorCodes(HttpStatus.NOT_FOUND, [
    'NOT_FOUND (no es de un miembro de la bodega)',
  ])
  revoke(
    @CurrentUser() user: AuthenticatedUser,
    @TenantId() wineryId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: RevokeTeamDeviceDto,
  ): Promise<DeviceRevocationDto> {
    return this.devices.revokeTeam(user, wineryId, id, dto);
  }
}
