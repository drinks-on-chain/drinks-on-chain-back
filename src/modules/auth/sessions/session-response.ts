import type { Request, Response } from 'express';
import { SessionClientTypeEnum } from '@prisma/client';
import type { AuthResponseDto } from '../dto/auth-response.dto';
import { setRefreshCookie, useSecureCookie } from './refresh-cookie';
import type { SessionSettings } from './session.config';
import type { ClientInfo } from './sessions.service';

/** Sesión emitida: cuerpo de la respuesta y datos de la cookie `doc_rt`. */
export interface IssuedSession {
  body: AuthResponseDto;
  refreshToken: string;
  cookieMaxAgeSeconds: number;
  /** Por dónde viaja el refresco (B-04); sin definir = `WEB`. */
  clientType?: SessionClientTypeEnum;
  /** Caducidad deslizante de la sesión (la app móvil la recibe en el cuerpo). */
  refreshExpiresAt?: Date;
}

/**
 * Responde una sesión emitida. La rama la decide el tipo de la sesión, no
 * cómo llegó la petición (B-04):
 * - `WEB`: cookie `doc_rt` y el cuerpo de siempre (nunca el refresco);
 * - `MOBILE`: sin `Set-Cookie`; el refresco y su caducidad en `tokens`.
 */
export function respondWithSession(
  req: Request,
  res: Response,
  issued: IssuedSession,
  settings: Pick<SessionSettings, 'nodeEnv'>,
): AuthResponseDto {
  if (issued.clientType === SessionClientTypeEnum.MOBILE) {
    return {
      ...issued.body,
      tokens: {
        ...issued.body.tokens,
        refreshToken: issued.refreshToken,
        ...(issued.refreshExpiresAt && {
          refreshExpiresAt: issued.refreshExpiresAt.toISOString(),
        }),
      },
    };
  }
  setRefreshCookie(
    res,
    issued.refreshToken,
    issued.cookieMaxAgeSeconds,
    useSecureCookie(settings.nodeEnv, req),
  );
  return issued.body;
}

/** IP real y agente de la petición (para la sesión y los retos). */
export function clientInfo(req: Request): ClientInfo {
  const agent = req.headers['user-agent'];
  return {
    ip: req.ip ?? null,
    userAgent: typeof agent === 'string' ? agent : null,
  };
}
