import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { ApiPaginatedResponse } from '@shared/decorators/api-paginated-response.decorator';
import { TenantId } from '@shared/decorators/tenant-id.decorator';
import { Idempotent } from '@shared/idempotency/idempotent.decorator';
import type { Paginated } from '@shared/interfaces/api-response.interface';
import {
  OrgType,
  PlatformReadOnly,
  RequireActiveOrg,
  Roles,
} from '@modules/auth/decorators/authorization.decorators';
import {
  ApiErrorCodes,
  ApiRuleErrors,
} from '@modules/chain/contract/o3-contract';
import {
  CollectionDto,
  CollectionSummaryDto,
  CollectionsQueryDto,
  TokenDto,
  TokensQueryDto,
  WineryLotClosureDto,
} from './dto/collections.dto';
import {
  CreateTokenizationRequestDto,
  LotTokenizationStatusDto,
  ResubmitTokenizationRequestDto,
  TokenizationReasonDto,
  TokenizationRequestDto,
  TokenizationRequestSummaryDto,
  TokenizationRequestsQueryDto,
  UpdateTokenizationRequestDto,
} from './dto/tokenization-requests.dto';
import {
  CurrentUser,
  type AuthenticatedUser,
} from '@shared/decorators/current-user.decorator';
import { LotClosureService } from './closure/lot-closure.service';
import { CollectionsService } from './collections.service';
import { TokenizationRequestsService } from './tokenization-requests.service';
import { rolesFor } from '@shared/permissions/erp-permissions';

const FORBIDDEN = () =>
  ApiErrorCodes(HttpStatus.FORBIDDEN, [
    'AUTH_INSUFFICIENT_PERMISSIONS (rol)',
    'ORG_NOT_ACTIVE',
  ]);
const OWNER_ONLY = () =>
  ApiErrorCodes(HttpStatus.FORBIDDEN, [
    'AUTH_INSUFFICIENT_PERMISSIONS (solo el dueño)',
    'ORG_NOT_ACTIVE',
    'TRC_PLATFORM_READ_ONLY (la cantidad la autoriza la bodega, A-03: la plataforma no escribe aquí)',
  ]);
const REQUEST_NOT_FOUND = () =>
  ApiErrorCodes(HttpStatus.NOT_FOUND, ['TOK_REQUEST_NOT_FOUND']);
const COLLECTION_NOT_FOUND = () =>
  ApiErrorCodes(HttpStatus.NOT_FOUND, ['TOK_COLLECTION_NOT_FOUND']);

const QUOTA_RULES = [
  'TOK_LOT_PRODUCT_UNDEFINED',
  'TOK_LOT_ESTIMATE_MISSING',
  'TOK_QUOTA_INVALID',
  'TOK_QUOTA_EXCEEDS_ESTIMATE (`expected`, `actual`, `meta.maxQuantity`)',
  'TOK_QUOTA_EXCEEDS_BOTTLES (`expected`, `actual`, `meta.maxQuantity`)',
] as const;

/**
 * ERP · tokenización del lote (contrato O3 §5.3; TOK-01, TOK-08). Solo el
 * dueño autoriza, edita, reenvía y retira; el resto de miembros con acceso
 * (enología y contabilidad) lee. La plataforma lee con `?wineryId=` y no
 * escribe: la cantidad la autoriza la bodega (A-03).
 */
@ApiTags('Tokenization')
@ApiBearerAuth()
@OrgType('WINERY')
@RequireActiveOrg()
@PlatformReadOnly()
@Controller()
export class ErpTokenizationController {
  constructor(
    private readonly requests: TokenizationRequestsService,
    private readonly collections: CollectionsService,
    private readonly closures: LotClosureService,
  ) {}

  @Get('lots/:id/tokenization')
  @Roles(...rolesFor('tokenization.read'))
  @ApiOperation({
    summary: 'Estado de tokenización de un lote',
    description:
      'Contrato O3 §5.3: si se puede enviar una solicitud ahora (`tokenizable`), por qué no (`blockers` con ' +
      'código `TOK_…`), los límites (estimación o botellas, cuota autorizada y lo que queda), la solicitud ' +
      'abierta, la colección y el historial. La UI decide con esto si muestra "Autorizar tokenización".',
  })
  @ApiOkResponse({ type: LotTokenizationStatusDto })
  @FORBIDDEN()
  @ApiErrorCodes(HttpStatus.NOT_FOUND, ['TRC_LOT_NOT_FOUND'])
  lotTokenization(
    @TenantId() wineryId: string | undefined,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<LotTokenizationStatusDto> {
    return this.requests.lotStatus(wineryId, id);
  }

  @Post('lots/:id/tokenization-requests')
  @HttpCode(HttpStatus.CREATED)
  @Roles(...rolesFor('tokenization.manage'))
  @Idempotent({ required: true })
  @ApiOperation({
    summary: 'Autorizar la tokenización de un lote',
    description:
      'Contrato O3 §5.2 y §5.3: el dueño autoriza `quantity` botellas (la cuota si el lote no tiene colección; ' +
      'las adicionales si la tiene: `QUOTA_INCREASE`). Antes del embotellado el límite es la estimación del ' +
      'lote; después, los códigos de botella activos. Una sola solicitud abierta por lote. Con ' +
      '`tokenizacion.requiereAprobacion = false` se aprueba sola si los datos están completos (S-11). ' +
      '`Idempotency-Key` obligatoria.',
  })
  @ApiCreatedResponse({ type: TokenizationRequestDto })
  @OWNER_ONLY()
  @ApiErrorCodes(HttpStatus.NOT_FOUND, ['TRC_LOT_NOT_FOUND'])
  @ApiErrorCodes(HttpStatus.CONFLICT, [
    'TOK_LOT_NOT_TOKENIZABLE (`CERTIFIED`, `ANCHORED`, `REJECTED` o `DISCARDED`; `meta.stage`)',
    'TOK_REQUEST_ALREADY_OPEN (`meta.requestId`)',
    'IDEMPOTENCY_KEY_REUSED',
    'IDEMPOTENCY_IN_PROGRESS',
  ])
  @ApiRuleErrors(['IDEMPOTENCY_KEY_REQUIRED', ...QUOTA_RULES])
  create(
    @TenantId() wineryId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CreateTokenizationRequestDto,
  ): Promise<TokenizationRequestDto> {
    return this.requests.create(wineryId, user.id, id, dto);
  }

  @Get('tokenization-requests')
  @Roles(...rolesFor('tokenization.read'))
  @ApiOperation({
    summary: 'Solicitudes de tokenización de la bodega',
    description: 'Contrato O3 §5.3. Orden `-submittedAt`.',
  })
  @ApiPaginatedResponse(TokenizationRequestSummaryDto)
  @FORBIDDEN()
  list(
    @TenantId() wineryId: string | undefined,
    @Query() query: TokenizationRequestsQueryDto,
  ): Promise<Paginated<TokenizationRequestSummaryDto>> {
    return this.requests.list(wineryId, query);
  }

  @Get('tokenization-requests/:id')
  @Roles(...rolesFor('tokenization.read'))
  @ApiOperation({
    summary: 'Una solicitud de tokenización',
    description:
      'Contrato O3 §5.1: sin las notas internas ni la sugerencia de precio del back office.',
  })
  @ApiOkResponse({ type: TokenizationRequestDto })
  @FORBIDDEN()
  @REQUEST_NOT_FOUND()
  get(
    @TenantId() wineryId: string | undefined,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<TokenizationRequestDto> {
    return this.requests.get(wineryId, id);
  }

  @Patch('tokenization-requests/:id')
  @Roles(...rolesFor('tokenization.manage'))
  @ApiOperation({
    summary: 'Editar una solicitud',
    description:
      'Contrato O3 §5.3: solo en `CHANGES_REQUESTED` (o en `SUBMITTED` antes de que operaciones la tome).',
  })
  @ApiOkResponse({ type: TokenizationRequestDto })
  @OWNER_ONLY()
  @REQUEST_NOT_FOUND()
  @ApiErrorCodes(HttpStatus.CONFLICT, [
    'TOK_REQUEST_INVALID_TRANSITION (`meta.from`, `meta.to`)',
    'TOK_LOT_NOT_TOKENIZABLE',
  ])
  @ApiRuleErrors(QUOTA_RULES)
  update(
    @TenantId() wineryId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateTokenizationRequestDto,
  ): Promise<TokenizationRequestDto> {
    return this.requests.update(wineryId, user.id, id, dto);
  }

  @Post('tokenization-requests/:id/resubmit')
  @HttpCode(HttpStatus.OK)
  @Roles(...rolesFor('tokenization.manage'))
  @Idempotent({ required: true })
  @ApiOperation({
    summary: 'Reenviar una solicitud tras los cambios pedidos',
    description:
      'Contrato O3 §5.3: `CHANGES_REQUESTED → SUBMITTED`; marca las peticiones de cambio como resueltas y ' +
      'avisa a operaciones. `Idempotency-Key` obligatoria.',
  })
  @ApiOkResponse({ type: TokenizationRequestDto })
  @OWNER_ONLY()
  @REQUEST_NOT_FOUND()
  @ApiErrorCodes(HttpStatus.CONFLICT, [
    'TOK_REQUEST_INVALID_TRANSITION (`meta.from`, `meta.to`)',
    'IDEMPOTENCY_KEY_REUSED',
    'IDEMPOTENCY_IN_PROGRESS',
  ])
  @ApiRuleErrors(['IDEMPOTENCY_KEY_REQUIRED', ...QUOTA_RULES])
  resubmit(
    @TenantId() wineryId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ResubmitTokenizationRequestDto,
  ): Promise<TokenizationRequestDto> {
    return this.requests.resubmit(wineryId, user.id, id, dto);
  }

  @Post('tokenization-requests/:id/withdraw')
  @HttpCode(HttpStatus.OK)
  @Roles(...rolesFor('tokenization.manage'))
  @ApiOperation({
    summary: 'Retirar una solicitud',
    description:
      'Contrato O3 §5.3: `→ WITHDRAWN` desde cualquier estado abierto, con motivo.',
  })
  @ApiOkResponse({ type: TokenizationRequestDto })
  @OWNER_ONLY()
  @REQUEST_NOT_FOUND()
  @ApiErrorCodes(HttpStatus.CONFLICT, [
    'TOK_REQUEST_INVALID_TRANSITION (`meta.from`, `meta.to`)',
  ])
  @ApiRuleErrors(['(falta `reason`)'])
  withdraw(
    @TenantId() wineryId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: TokenizationReasonDto,
  ): Promise<TokenizationRequestDto> {
    return this.requests.withdraw(wineryId, user.id, id, dto);
  }

  // ── Colecciones de la bodega ─────────────────────────────────────────────

  @Get('collections')
  @Roles(...rolesFor('tokenization.read'))
  @ApiOperation({
    summary: 'Colecciones de la bodega',
    description: 'Contrato O3 §5.3 y §6.2. Orden `-createdAt`.',
  })
  @ApiPaginatedResponse(CollectionSummaryDto)
  @FORBIDDEN()
  listCollections(
    @TenantId() wineryId: string | undefined,
    @Query() query: CollectionsQueryDto,
  ): Promise<Paginated<CollectionSummaryDto>> {
    return this.collections.list(wineryId, query);
  }

  @Get('collections/:id')
  @Roles(...rolesFor('tokenization.read'))
  @ApiOperation({
    summary: 'Una colección de la bodega',
    description:
      'Contrato O3 §6.2: datos comerciales, emisiones con sus transacciones, historial de cuota y de estado, ' +
      'anclaje, cierre y métricas. Las órdenes de compra del cierre no se muestran a la bodega.',
  })
  @ApiOkResponse({ type: CollectionDto })
  @FORBIDDEN()
  @COLLECTION_NOT_FOUND()
  getCollection(
    @TenantId() wineryId: string | undefined,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<CollectionDto> {
    return this.collections.get(wineryId, id);
  }

  @Get('collections/:id/tokens')
  @Roles(...rolesFor('tokenization.closure.read'))
  @ApiOperation({
    summary: 'NFT de una colección',
    description:
      'Contrato O3 §5.3 y §6.3: dueño y contabilidad. Sin datos del consumidor: solo `owner.kind` y la ' +
      'dirección. Orden por número de botella.',
  })
  @ApiPaginatedResponse(TokenDto)
  @FORBIDDEN()
  @COLLECTION_NOT_FOUND()
  listTokens(
    @TenantId() wineryId: string | undefined,
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: TokensQueryDto,
  ): Promise<Paginated<TokenDto>> {
    return this.collections.tokens(wineryId, id, query);
  }

  @Get('collections/:id/closure')
  @Roles(...rolesFor('tokenization.closure.read'))
  @ApiOperation({
    summary: 'Cierre del lote con faltante (lectura de la bodega)',
    description:
      'Contrato O3 §8.4: cifras y números de botella afectados, sin datos de pedidos.',
  })
  @ApiOkResponse({ type: WineryLotClosureDto })
  @FORBIDDEN()
  @COLLECTION_NOT_FOUND()
  @ApiErrorCodes(HttpStatus.CONFLICT, [
    'TOK_CLOSURE_NOT_APPLICABLE (lote sin embotellar ni descartar; `meta.stage`)',
  ])
  closure(
    @TenantId() wineryId: string | undefined,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<WineryLotClosureDto> {
    return this.closures.wineryView(wineryId, id);
  }
}
