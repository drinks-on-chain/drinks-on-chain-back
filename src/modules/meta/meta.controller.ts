import { Controller, Get, HttpStatus, Res } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOkResponse,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import type { Response } from 'express';
import { Audience } from '@modules/auth/decorators/authorization.decorators';
import {
  ERP_PERMISSIONS,
  ERP_PERMISSIONS_VERSION,
} from '@shared/permissions/erp-permissions';
import { ErpPermissionsDto } from './permissions.dto';

/** Metadatos del contrato para los clientes de la bodega (B-17). */
@ApiTags('Meta')
@ApiBearerAuth()
@Audience('STAFF')
@Controller('meta')
export class MetaController {
  @Get('permissions')
  @ApiOperation({
    summary: 'Matriz de permisos de la bodega',
    description:
      'La que aplican las rutas de la API: qué roles pueden hacer cada acción. Igual para todas las personas y bodegas. ' +
      '`ETag` = `version`; con `If-None-Match` responde 304 si no cambió. `correction.lot` abre la corrección del lote, ' +
      'pero cada registro lo corrige solo quien puede crearlo (p. ej. un tratamiento, `tank.treatment`). ' +
      'La API decide siempre: la matriz solo sirve para ocultar o desactivar lo que fallaría.',
  })
  @ApiOkResponse({ type: ErpPermissionsDto })
  @ApiResponse({
    status: HttpStatus.NOT_MODIFIED,
    description: 'Sin cambios desde el `If-None-Match` enviado',
  })
  permissions(@Res({ passthrough: true }) res: Response): ErpPermissionsDto {
    // Express responde 304 si `If-None-Match` coincide con este ETag
    res.setHeader('ETag', `"${ERP_PERMISSIONS_VERSION}"`);
    res.setHeader('Cache-Control', 'private, max-age=300');
    return { version: ERP_PERMISSIONS_VERSION, actions: ERP_PERMISSIONS };
  }
}
