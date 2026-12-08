import type { INestApplication } from '@nestjs/common';
import { json, type NextFunction, type Request, type Response } from 'express';
import { ValidationException } from '@shared/exceptions/validation.exception';
import { buildApiErrorResponse } from '@shared/filters/global-exception.filter';
import { SYNC_PUSH_MAX_BODY } from './dto/sync-push.dto';

/** Ruta del envío en lote de la app móvil (B-11). */
export const SYNC_PUSH_ROUTE = '/v1/sync/push';

/**
 * Límite de cuerpo propio de `POST /v1/sync/push` (256 kB), sin tocar el
 * global: este analizador corre antes que el de Nest y deja el cuerpo ya
 * leído (el global no lo vuelve a leer). Un cuerpo mayor → 422
 * `VALIDATION_ERROR`, como el resto de límites del lote.
 */
export function registerSyncPushBodyParser(app: INestApplication): void {
  const parse = json({ limit: SYNC_PUSH_MAX_BODY });
  // Con otro nombre que `jsonParser`: Nest no registra su analizador global
  // si ya ve uno con ese nombre en la pila, aunque esté montado en una ruta
  app.use(
    SYNC_PUSH_ROUTE,
    function syncPushBodyParser(
      req: Request,
      res: Response,
      next: NextFunction,
    ) {
      parse(req, res, next);
    },
  );
  app.use(
    SYNC_PUSH_ROUTE,
    (error: unknown, req: Request, res: Response, next: NextFunction) => {
      const type = (error as { type?: unknown } | null)?.type;
      if (type !== 'entity.too.large') {
        next(error);
        return;
      }
      const body = buildApiErrorResponse(
        new ValidationException(
          [
            {
              field: null,
              message: `El envío en lote no puede superar ${SYNC_PUSH_MAX_BODY}`,
            },
          ],
          'El envío en lote es demasiado grande',
        ),
        req.originalUrl ?? SYNC_PUSH_ROUTE,
      );
      res.status(body.statusCode).json(body);
    },
  );
}
