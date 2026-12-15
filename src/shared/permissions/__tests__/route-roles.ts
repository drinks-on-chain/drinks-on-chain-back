import { RequestMethod, Type } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { MetadataScanner, ModulesContainer, NestFactory } from '@nestjs/core';
import {
  ORG_TYPES_KEY,
  ROLES_KEY,
} from '@modules/auth/decorators/authorization.decorators';
import { IS_PUBLIC_KEY } from '@modules/auth/decorators/public.decorator';

export interface RouteRoles {
  /** `POST /terroirs/:id/corrections` (sin la versión). */
  route: string;
  public: boolean;
  orgTypes: string[];
  /** Roles de `@Roles(...)` en orden alfabético (método antes que clase). */
  roles: string[];
}

/** Variables para importar `AppModule` sin base de datos ni Redis. */
const ENV_DEFAULTS: Record<string, string> = {
  NODE_ENV: 'test',
  DATABASE_URL: 'postgresql://openapi:openapi@localhost:5432/openapi',
  REDIS_URL: 'redis://localhost:6379',
  JWT_SECRET: 'openapi-document-only-placeholder-value',
  JWT_REFRESH_SECRET: 'openapi-document-only-placeholder-value-2',
};

function joinPath(...parts: string[]): string {
  return `/${parts
    .flatMap((p) => p.split('/'))
    .filter(Boolean)
    .join('/')}`;
}

/**
 * Roles de cada ruta, leídos de los mismos metadatos que el
 * `AuthorizationGuard` (el método antes que la clase), con la app en modo
 * `preview`: no abre la base de datos ni Redis.
 */
export async function collectRouteRoles(): Promise<RouteRoles[]> {
  for (const [key, value] of Object.entries(ENV_DEFAULTS)) {
    process.env[key] ??= value;
  }
  const { AppModule } = await import('../../../app.module');
  const app = await NestFactory.create(AppModule, {
    preview: true,
    logger: false,
    abortOnError: false,
  });
  const scanner = new MetadataScanner();
  const out: RouteRoles[] = [];
  for (const module of app.get(ModulesContainer).values()) {
    for (const wrapper of module.controllers.values()) {
      const controller = wrapper.metatype as Type<unknown>;
      const prototype = controller.prototype as Record<string, object>;
      const base = [Reflect.getMetadata(PATH_METADATA, controller)].flat() as [
        string,
      ];
      for (const name of scanner.getAllMethodNames(prototype)) {
        const handler = prototype[name];
        const path = Reflect.getMetadata(PATH_METADATA, handler) as
          string | string[] | undefined;
        if (path === undefined) continue;
        const method = Reflect.getMetadata(
          METHOD_METADATA,
          handler,
        ) as RequestMethod;
        const meta = <T>(key: string): T | undefined =>
          (Reflect.getMetadata(key, handler) ??
            Reflect.getMetadata(key, controller)) as T | undefined;
        for (const prefix of base) {
          for (const suffix of [path].flat()) {
            out.push({
              route: `${RequestMethod[method]} ${joinPath(prefix, suffix)}`,
              public: meta<boolean>(IS_PUBLIC_KEY) === true,
              orgTypes: [...(meta<string[]>(ORG_TYPES_KEY) ?? [])].sort(),
              roles: [...(meta<string[]>(ROLES_KEY) ?? [])].sort(),
            });
          }
        }
      }
    }
  }
  return out.sort((a, b) => (a.route < b.route ? -1 : 1));
}
