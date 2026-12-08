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
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import {
  OrgType,
  PlatformReadOnly,
  RequireActiveOrg,
  Roles,
} from '@modules/auth/decorators/authorization.decorators';
import {
  AuthenticatedUser,
  CurrentUser,
} from '@shared/decorators/current-user.decorator';
import { ApiPaginatedResponse } from '@shared/decorators/api-paginated-response.decorator';
import {
  ClientRecord,
  type ClientRecordContext,
} from '@shared/decorators/client-record.decorator';
import { TenantId } from '@shared/decorators/tenant-id.decorator';
import { Idempotent } from '@shared/idempotency/idempotent.decorator';
import type { Paginated } from '@shared/interfaces/api-response.interface';
import { RecordAttachmentsService } from '../views/record-attachments.service';
import {
  ApiErrorCodes,
  ApiPlatformReadOnly,
  ApiRuleErrors,
} from './contract-responses';
import {
  CreateRecordAttachmentDto,
  RecordAttachmentDto,
  RecordAttachmentsQueryDto,
} from './dto/record-attachments.dto';
import { CAPTURE_ROLES } from '@modules/lots/domain/capture-roles';

/**
 * Adjuntos ligados a un registro (B-07): ticket de báscula, foto de la uva,
 * etiqueta del aditivo… Sin lote: no aparecen en `GET /v1/lots/{id}/attachments`,
 * en el pasaporte ni en el expediente.
 */
@ApiTags('Adjuntos de registros')
@ApiBearerAuth()
@OrgType('WINERY')
@RequireActiveOrg()
@PlatformReadOnly()
@Controller('attachments')
export class RecordAttachmentsController {
  constructor(private readonly attachments: RecordAttachmentsService) {}

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @Idempotent()
  @Roles(...CAPTURE_ROLES.recordAttachmentCreate)
  @ApiOperation({
    summary: 'Adjuntar un archivo a un registro',
    description:
      'El destino (`target`) admite el id del servidor o el `clientRecordId` del registro. Comprueba en orden: el registro existe en la bodega (404), no está anulado (409 `CONFLICT`), su lote admite registros (409 `TRC_LOT_TERMINAL`), la `key` es una subida de esta bodega (422 en `key`) y el tipo vale para el destino (422 en `kind`). Admite `clientRecordId` (reenvío → 201 con `Idempotent-Replayed: true`).',
  })
  @ApiResponse({ status: HttpStatus.CREATED, type: RecordAttachmentDto })
  @ApiErrorCodes(HttpStatus.NOT_FOUND, ['NOT_FOUND (el registro)'])
  @ApiErrorCodes(HttpStatus.CONFLICT, [
    'CONFLICT (registro anulado)',
    'TRC_LOT_TERMINAL',
    'CLIENT_RECORD_ID_REUSED',
  ])
  @ApiPlatformReadOnly()
  @ApiRuleErrors()
  create(
    @TenantId() wineryId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: CreateRecordAttachmentDto,
    @ClientRecord() client: ClientRecordContext,
  ): Promise<RecordAttachmentDto> {
    return this.attachments.create(wineryId, user, dto, client);
  }

  @Get()
  @Roles('OWNER', 'ENOLOGIST', 'AGRONOMIST', 'OPERATOR', 'ACCOUNTANT')
  @ApiOperation({
    summary: 'Adjuntos de un registro',
    description:
      'Sin URL firmada: se pide con `GET /v1/uploads/url?key=`. `targetId` admite el id del servidor o el `clientRecordId`.',
  })
  @ApiPaginatedResponse(RecordAttachmentDto, {
    description: 'Página de adjuntos del registro',
  })
  @ApiErrorCodes(HttpStatus.NOT_FOUND, ['NOT_FOUND (el registro)'])
  list(
    @TenantId() wineryId: string | undefined,
    @Query() query: RecordAttachmentsQueryDto,
  ): Promise<Paginated<RecordAttachmentDto>> {
    return this.attachments.list(wineryId, query);
  }
}
