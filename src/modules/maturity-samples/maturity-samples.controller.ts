import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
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
  ApiErrorCodes,
  ApiPlatformReadOnly,
  ApiRuleErrors,
} from '@modules/lots/contract/contract-responses';
import { CAPTURE_ROLES } from '@modules/lots/domain/capture-roles';
import { ApiPaginatedResponse } from '@shared/decorators/api-paginated-response.decorator';
import {
  ClientRecord,
  type ClientRecordContext,
} from '@shared/decorators/client-record.decorator';
import {
  AuthenticatedUser,
  CurrentUser,
} from '@shared/decorators/current-user.decorator';
import { TenantId } from '@shared/decorators/tenant-id.decorator';
import { Idempotent } from '@shared/idempotency/idempotent.decorator';
import {
  CreateMaturitySampleDto,
  MaturitySampleResponseDto,
  QueryMaturitySamplesDto,
} from './dto/maturity-sample.dto';
import { MaturitySamplesService } from './maturity-samples.service';

/** Roles de bodega que leen el historial de maduración. */
const READERS = [
  'OWNER',
  'ENOLOGIST',
  'AGRONOMIST',
  'OPERATOR',
  'ACCOUNTANT',
] as const;

/** Muestreo de madurez por parcela antes de vendimiar (B-15). */
@ApiTags('Terroirs y Parcelas')
@ApiBearerAuth()
@PlatformReadOnly()
@OrgType('WINERY')
@RequireActiveOrg()
@Controller('terroirs')
export class MaturitySamplesController {
  constructor(private readonly samples: MaturitySamplesService) {}

  @Post(':id/maturity-samples')
  @HttpCode(HttpStatus.CREATED)
  @Idempotent()
  @Roles(...CAPTURE_ROLES.maturitySampleCreate)
  @ApiOperation({
    summary: 'Registrar un muestreo de madurez de la parcela',
    description:
      'B-15: medición de la uva en la parcela antes de vendimiar, independiente de los pesajes, para ver la curva ' +
      'de maduración. No entra en el lote, ni en el expediente, ni en el pasaporte. Mismos rangos que el análisis ' +
      'de un pesaje (Brix 0–40, pH 2–5, acidez 0–30 g/L), pero **pH y acidez son opcionales** (en el campo a ' +
      'veces solo se mide °Bx). `harvestYear` debe ser el año de `measuredAt` en America/La_Paz. `:id` admite el ' +
      'id de la parcela o su `clientRecordId`; reenviar el mismo `clientRecordId` devuelve el muestreo existente (B-01). ' +
      'Se corrige o anula con `POST /v1/maturity-samples/{id}/corrections`.',
  })
  @ApiResponse({ status: HttpStatus.CREATED, type: MaturitySampleResponseDto })
  @ApiErrorCodes(HttpStatus.NOT_FOUND, ['NOT_FOUND (parcela)'])
  @ApiErrorCodes(HttpStatus.CONFLICT, [
    'CONFLICT (parcela dada de baja)',
    'CLIENT_RECORD_ID_REUSED',
  ])
  @ApiPlatformReadOnly()
  @ApiRuleErrors(['TRC_DATE_IN_FUTURE'])
  create(
    @TenantId() wineryId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CreateMaturitySampleDto,
    @ClientRecord() client: ClientRecordContext,
  ) {
    return this.samples.create(wineryId, user.id, id, dto, client);
  }

  @Get(':id/maturity-samples')
  @Roles(...READERS)
  @ApiOperation({
    summary: 'Historial de muestreos de madurez de la parcela',
    description:
      'B-15: muestreos vigentes (sin los anulados), del más antiguo al más reciente por fecha de medición. Filtro opcional por campaña.',
  })
  @ApiPaginatedResponse(MaturitySampleResponseDto, {
    description: 'Página de muestreos',
  })
  @ApiErrorCodes(HttpStatus.NOT_FOUND, ['NOT_FOUND (parcela)'])
  list(
    @TenantId() wineryId: string | undefined,
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: QueryMaturitySamplesDto,
  ) {
    return this.samples.list(wineryId, id, query);
  }
}
