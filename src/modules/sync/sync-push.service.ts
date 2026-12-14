import { Inject, Injectable, Logger } from '@nestjs/common';
import { AppException } from '@shared/exceptions/app.exception';
import { ErrorCode } from '@shared/exceptions/error-codes';
import { ValidationException } from '@shared/exceptions/validation.exception';
import type { AuthenticatedUser } from '@shared/decorators/current-user.decorator';
import { buildApiErrorResponse } from '@shared/filters/global-exception.filter';
import { createAppValidationPipe } from '@shared/pipes/app-validation.pipe';
import { HarvestBatchesService } from '@modules/harvest-batches/harvest-batches.service';
import type { ClientRecordRequest } from '@modules/lots/client-records';
import {
  CAPTURE_ROLES,
  CaptureAction,
} from '@modules/lots/domain/capture-roles';
import { RecordAttachmentsService } from '@modules/lots/views/record-attachments.service';
import { MaturitySamplesService } from '@modules/maturity-samples/maturity-samples.service';
import { TerroirsService } from '@modules/terroirs/terroirs.service';
import { CorrectionsService } from '@modules/traceability/services/corrections.service';
import { FermentationService } from '@modules/traceability/services/fermentation.service';
import {
  SYNC_PUSH_BODY_DTOS,
  SyncPushDto,
  SyncPushOperationDto,
  SyncPushParentType,
  SyncPushResponseDto,
  SyncPushResultDto,
  SyncPushType,
} from './dto/sync-push.dto';
import { SYNC_SETTINGS, SyncSettings } from './sync.config';

/** Ruta que figura en los errores de las operaciones. */
const PUSH_PATH = '/v1/sync/push';

/** Lo que cada operación necesita para ejecutarse. */
interface OperationContext {
  wineryId: string;
  user: AuthenticatedUser;
  /** Id (o `clientRecordId`) del padre; los servicios lo resuelven (B-01). */
  parentId: string;
  client: ClientRecordRequest;
}

interface Handler {
  /** Roles del endpoint individual (`CAPTURE_ROLES`). */
  action: CaptureAction;
  /** Tipo de padre obligatorio, o `null` si no lleva (y no debe llevar). */
  parent: SyncPushParentType | null;
  run(ctx: OperationContext, dto: never): Promise<unknown>;
}

/**
 * Envío en lote de la app móvil (B-11): hasta 25 altas en una petición, cada
 * una con su resultado. Cada tipo llama al **mismo** método de servicio que su
 * endpoint individual, con los mismos roles, la misma validación y los mismos
 * errores: el push no añade reglas. Secuencial, una transacción por operación
 * (la de cada servicio) y con un presupuesto de tiempo por lote.
 */
@Injectable()
export class SyncPushService {
  private readonly logger = new Logger(SyncPushService.name);
  private readonly pipe = createAppValidationPipe();
  private readonly handlers: Record<SyncPushType, Handler>;

  constructor(
    private readonly terroirs: TerroirsService,
    private readonly harvests: HarvestBatchesService,
    private readonly fermentation: FermentationService,
    private readonly corrections: CorrectionsService,
    private readonly attachments: RecordAttachmentsService,
    private readonly samples: MaturitySamplesService,
    @Inject(SYNC_SETTINGS) private readonly settings: SyncSettings,
  ) {
    const actor = (u: AuthenticatedUser) => ({ id: u.id, role: u.role });
    this.handlers = {
      'terroir.create': {
        action: 'terroirCreate',
        parent: null,
        run: (c, dto) => this.terroirs.create(c.wineryId, dto, c.client),
      },
      'harvestBatch.create': {
        action: 'harvestBatchCreate',
        parent: null,
        run: (c, dto) =>
          this.harvests.create(c.wineryId, actor(c.user), dto, c.client),
      },
      'maturityAnalysis.create': {
        action: 'maturityAnalysisCreate',
        parent: 'HARVEST_BATCH',
        run: (c, dto) =>
          this.harvests.addMaturityAnalysis(
            c.wineryId,
            c.parentId,
            c.user.id,
            dto,
            c.client,
          ),
      },
      'phytoDecision.create': {
        action: 'phytoDecisionCreate',
        parent: 'HARVEST_BATCH',
        run: (c, dto) =>
          this.harvests.decide(
            c.wineryId,
            c.parentId,
            c.user.id,
            dto,
            c.client,
          ),
      },
      'fermentationLog.create': {
        action: 'fermentationLogCreate',
        parent: 'FERMENTATION_TANK',
        run: (c, dto) =>
          this.fermentation.addLog(
            c.wineryId,
            c.parentId,
            c.user.id,
            dto,
            c.client,
          ),
      },
      'enologicalTreatment.create': {
        action: 'enologicalTreatmentCreate',
        parent: 'FERMENTATION_TANK',
        run: (c, dto) =>
          this.fermentation.addTreatment(
            c.wineryId,
            c.parentId,
            c.user.id,
            dto,
            c.client,
          ),
      },
      'lotCorrection.create': {
        action: 'lotCorrectionCreate',
        parent: 'LOT',
        run: (c, dto) =>
          this.corrections.createForLot(
            c.wineryId,
            actor(c.user),
            c.parentId,
            dto,
            c.client,
          ),
      },
      'terroirCorrection.create': {
        action: 'terroirCorrectionCreate',
        parent: 'TERROIR',
        run: (c, dto) =>
          this.corrections.createForTerroir(
            c.wineryId,
            actor(c.user),
            c.parentId,
            dto,
            c.client,
          ),
      },
      'attachment.create': {
        action: 'recordAttachmentCreate',
        parent: null,
        run: (c, dto) =>
          this.attachments.create(c.wineryId, c.user, dto, c.client),
      },
      // B-15
      'maturitySample.create': {
        action: 'maturitySampleCreate',
        parent: 'TERROIR',
        run: (c, dto) =>
          this.samples.create(c.wineryId, c.user.id, c.parentId, dto, c.client),
      },
    };
  }

  async push(
    wineryId: string,
    user: AuthenticatedUser,
    dto: SyncPushDto,
  ): Promise<SyncPushResponseDto> {
    const startedAt = Date.now();
    const statuses = new Map<string, SyncPushResultDto['status']>();
    const results: SyncPushResultDto[] = [];
    for (const operation of dto.operations) {
      let result: SyncPushResultDto;
      if (Date.now() - startedAt > this.settings.pushBudgetMs) {
        // Nunca se corta una operación empezada: se dejan las siguientes
        result = outcome(operation.clientRecordId, 'NOT_PROCESSED');
      } else {
        const failed = (operation.dependsOn ?? []).find((id) => {
          const status = statuses.get(id);
          return status !== undefined && status !== 'ACCEPTED';
        });
        result = failed
          ? {
              ...outcome(operation.clientRecordId, 'SKIPPED_DEPENDENCY'),
              dependsOn: failed,
            }
          : await this.run(wineryId, user, operation);
      }
      statuses.set(operation.clientRecordId, result.status);
      results.push(result);
    }
    return { results };
  }

  /** Una operación, con los permisos, la validación y los errores de su endpoint. */
  private async run(
    wineryId: string,
    user: AuthenticatedUser,
    operation: SyncPushOperationDto,
  ): Promise<SyncPushResultDto> {
    const handler = this.handlers[operation.type];
    try {
      if (user.organizationType === 'PLATFORM') {
        throw new AppException(
          403,
          ErrorCode.TRC_PLATFORM_READ_ONLY,
          'La plataforma solo lee la trazabilidad',
        );
      }
      const roles: readonly string[] = CAPTURE_ROLES[handler.action];
      if (!user.role || !roles.includes(user.role)) {
        throw new AppException(
          403,
          ErrorCode.AUTH_INSUFFICIENT_PERMISSIONS,
          'Tu rol no puede hacer esta operación',
        );
      }
      const parentId = this.parentOf(handler, operation);
      const body = this.bodyOf(operation);
      const validated = (await this.pipe.transform(body, {
        type: 'body',
        metatype: SYNC_PUSH_BODY_DTOS[operation.type],
      })) as never;
      const resource = await handler.run(
        {
          wineryId,
          user,
          parentId,
          // Misma huella que el endpoint individual con el mismo cuerpo (B-01)
          client: { rawBody: body, markReplayed: () => undefined },
        },
        validated,
      );
      return {
        ...outcome(operation.clientRecordId, 'ACCEPTED'),
        httpStatus: 201,
        resource: resource as Record<string, unknown>,
      };
    } catch (error) {
      const response = buildApiErrorResponse(error, PUSH_PATH);
      if (response.statusCode >= 500) {
        this.logger.error(
          `Operación ${operation.type} ${operation.clientRecordId} del envío en lote: ${response.error.code}`,
          error instanceof Error ? error.stack : String(error),
        );
        return {
          ...outcome(operation.clientRecordId, 'RETRYABLE'),
          httpStatus: response.statusCode,
        };
      }
      return {
        ...outcome(operation.clientRecordId, 'REJECTED'),
        httpStatus: response.statusCode,
        error: response.error,
      };
    }
  }

  /** Padre obligatorio en su tipo, y ninguno en los tipos que no lo llevan. */
  private parentOf(handler: Handler, operation: SyncPushOperationDto): string {
    if (handler.parent === null) {
      if (operation.parent) {
        throw ValidationException.forField(
          'parent',
          `${operation.type} no lleva padre`,
        );
      }
      return '';
    }
    if (!operation.parent || operation.parent.type !== handler.parent) {
      throw ValidationException.forField(
        'parent.type',
        `${operation.type} necesita un padre ${handler.parent}`,
      );
    }
    return operation.parent.id;
  }

  /** El cuerpo con el `clientRecordId` de la operación (copiado si falta). */
  private bodyOf(operation: SyncPushOperationDto): Record<string, unknown> {
    const current = operation.body.clientRecordId;
    if (current === undefined || current === null) {
      return { ...operation.body, clientRecordId: operation.clientRecordId };
    }
    if (current !== operation.clientRecordId) {
      throw ValidationException.forField(
        'clientRecordId',
        'El clientRecordId de la operación y el del cuerpo deben coincidir',
      );
    }
    return operation.body;
  }
}

function outcome(
  clientRecordId: string,
  status: SyncPushResultDto['status'],
): SyncPushResultDto {
  return {
    clientRecordId,
    status,
    httpStatus: null,
    resource: null,
    error: null,
    dependsOn: null,
  };
}
