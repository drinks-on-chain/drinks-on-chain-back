import * as compression from 'compression';
import type { Request, RequestHandler, Response } from 'express';

/** Por debajo de 1 kB comprimir no compensa (B-08). */
export const COMPRESSION_THRESHOLD_BYTES = 1024;
/** Nivel de gzip: buen equilibrio entre tamaño y CPU. */
export const COMPRESSION_LEVEL = 6;

/** `HTTP_COMPRESSION_ENABLED` (por defecto activa): `false` si el proxy ya comprime. */
export function compressionEnabled(raw: string | undefined): boolean {
  const value = (raw ?? '').trim().toLowerCase();
  return value === '' ? true : value !== 'false';
}

/**
 * Qué se comprime (B-08):
 * - nunca `/v1/auth/*`: llevan tokens y parte de la entrada es del usuario
 *   (ataques tipo BREACH); además son pequeñas;
 * - solo `application/json`: así quedan fuera solas las descargas (archivos
 *   locales, ZIP y CSV de códigos de botella, PDF, imágenes);
 * - y lo que `compression` ya decide: `Accept-Encoding` y `no-transform`.
 */
export function shouldCompress(req: Request, res: Response): boolean {
  const path = req.originalUrl ?? req.url ?? '';
  if (path.startsWith('/v1/auth/')) return false;
  const type = String(res.getHeader('Content-Type') ?? '');
  if (!type.startsWith('application/json')) return false;
  return compression.filter(req, res);
}

/** Compresión de las respuestas JSON (gzip o brotli según `Accept-Encoding`). */
export function createCompressionMiddleware(): RequestHandler {
  return compression({
    threshold: COMPRESSION_THRESHOLD_BYTES,
    level: COMPRESSION_LEVEL,
    filter: shouldCompress,
  });
}
