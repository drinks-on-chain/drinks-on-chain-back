import { createParamDecorator, ExecutionContext } from '@nestjs/common';
import type { Request, Response } from 'express';
import { IDEMPOTENT_REPLAYED_HEADER } from '../idempotency/idempotency.interceptor';

/** Ver `ClientRecordRequest` (`modules/lots/client-records.ts`). */
export interface ClientRecordContext {
  /** Cuerpo tal como llegó, antes del `ValidationPipe` (para la huella). */
  rawBody: unknown;
  /** Marca la respuesta como reenvío (`Idempotent-Replayed: true`). */
  markReplayed(): void;
}

/**
 * Contexto de un alta que admite `clientRecordId` (B-01). El estado sigue
 * siendo el del alta (201); solo se añade la cabecera en un reenvío.
 */
export const ClientRecord = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): ClientRecordContext => {
    const http = ctx.switchToHttp();
    const request = http.getRequest<Request>();
    const response = http.getResponse<Response>();
    return {
      rawBody: request.body as unknown,
      markReplayed: () => {
        response.setHeader(IDEMPOTENT_REPLAYED_HEADER, 'true');
      },
    };
  },
);
