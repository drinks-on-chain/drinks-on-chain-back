import type { Request, Response } from 'express';
import { compressionEnabled, shouldCompress } from '../http-compression';

function req(url: string, acceptEncoding = 'gzip'): Request {
  return {
    originalUrl: url,
    url,
    headers: { 'accept-encoding': acceptEncoding },
  } as unknown as Request;
}
function res(contentType: string | undefined): Response {
  const headers: Record<string, string | undefined> = {
    'content-type': contentType,
  };
  return {
    getHeader: (name: string) => headers[name.toLowerCase()],
  } as unknown as Response;
}

describe('compresión de respuestas (B-08)', () => {
  it('comprime el JSON de la API', () => {
    expect(
      shouldCompress(req('/v1/lots'), res('application/json; charset=utf-8')),
    ).toBe(true);
  });

  it('nunca /v1/auth/* (BREACH)', () => {
    expect(shouldCompress(req('/v1/auth/login'), res('application/json'))).toBe(
      false,
    );
  });

  it('nunca binarios, ZIP, CSV, PDF ni imágenes', () => {
    for (const type of [
      'application/zip',
      'text/csv',
      'application/pdf',
      'image/png',
      undefined,
    ]) {
      expect(shouldCompress(req('/v1/uploads/local'), res(type))).toBe(false);
    }
  });

  it('HTTP_COMPRESSION_ENABLED: activa por defecto, false la apaga', () => {
    expect(compressionEnabled(undefined)).toBe(true);
    expect(compressionEnabled('')).toBe(true);
    expect(compressionEnabled('true')).toBe(true);
    expect(compressionEnabled('false')).toBe(false);
  });
});
