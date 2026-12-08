import type { ExecutionContext } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { ThrottlerOptions } from '@nestjs/throttler';
import {
  AUTH_THROTTLER,
  DEVICE_WIPE_THROTTLER,
  GLOBAL_THROTTLER,
  IP_CEILING_THROTTLER,
  MOBILE_CONFIG_THROTTLER,
  personTracker,
  SYNC_THROTTLER,
  unverifiedSubject,
  PASSPORT_THROTTLER,
  PUBLIC_WINERIES_THROTTLER,
  throttlerOptionsFromConfig,
} from '../rate-limit/app-throttler.guard';

function options(env: Record<string, string> = {}): ThrottlerOptions[] {
  const config = { get: (key: string) => env[key] } as unknown as ConfigService;
  const result = throttlerOptionsFromConfig(config);
  return Array.isArray(result) ? result : result.throttlers;
}

const contextOf = (controller: string, handler = 'handler') =>
  ({
    getClass: () => ({ name: controller }),
    getHandler: () => ({ name: handler }),
  }) as unknown as ExecutionContext;

const named = (list: ThrottlerOptions[], name: string) => {
  const found = list.find((t) => t.name === name);
  if (!found) throw new Error(`Sin límite ${name}`);
  return found;
};

const skips = (throttler: ThrottlerOptions, controller: string) =>
  throttler.skipIf?.(contextOf(controller)) ?? false;

describe('límites de peticiones (SE-06, IAM-07, PUB-05)', () => {
  it('ocho límites por minuto: global, auth, pasaporte, perfiles públicos, borrado remoto, tope por IP, sync y configuración móvil', () => {
    const list = options();
    expect(list.map((t) => [t.name, t.limit, t.ttl])).toEqual([
      [GLOBAL_THROTTLER, 300, 60_000],
      [AUTH_THROTTLER, 20, 60_000],
      [PASSPORT_THROTTLER, 60, 60_000],
      [PUBLIC_WINERIES_THROTTLER, 120, 60_000],
      [DEVICE_WIPE_THROTTLER, 10, 60_000],
      [IP_CEILING_THROTTLER, 2000, 60_000],
      [SYNC_THROTTLER, 120, 60_000],
      [MOBILE_CONFIG_THROTTLER, 60, 60_000],
    ]);
  });

  it('configuración móvil (B-10): 60/min por IP solo en su controlador', () => {
    const mobile = named(options(), MOBILE_CONFIG_THROTTLER);
    expect(skips(mobile, 'MobileConfigController')).toBe(false);
    expect(skips(mobile, 'LotsController')).toBe(true);
  });

  describe('por persona (B-09)', () => {
    const SUB = '6f1c2b7e-0d4e-4c1a-9f3b-8a7d6e5c4b3a';
    const jwt = (payload: object) =>
      `Bearer x.${Buffer.from(JSON.stringify(payload)).toString('base64url')}.firma`;
    const req = (authorization?: string) => ({
      ip: '10.0.0.7',
      headers: authorization ? { authorization } : {},
    });

    it('con un acceso legible cuenta por persona; sin él, por IP', () => {
      expect(personTracker(req(jwt({ sub: SUB })))).toBe(`user:${SUB}`);
      expect(personTracker(req())).toBe('10.0.0.7');
    });

    it('token ilegible, sin sub o con sub que no es UUID → IP', () => {
      for (const auth of [
        'Bearer basura',
        'Basic abc',
        jwt({ aud: 'STAFF' }),
        jwt({ sub: 'admin' }),
        'Bearer x.@@@.y',
      ]) {
        expect(personTracker(req(auth))).toBe('10.0.0.7');
      }
      expect(unverifiedSubject(undefined)).toBeNull();
    });

    it('global y sync usan la persona; ipCeiling, la IP', () => {
      const list = options();
      expect(named(list, GLOBAL_THROTTLER).getTracker).toBe(personTracker);
      expect(named(list, SYNC_THROTTLER).getTracker).toBe(personTracker);
      const ceiling = named(list, IP_CEILING_THROTTLER).getTracker!;
      expect(ceiling(req(jwt({ sub: SUB })), contextOf('LotsController'))).toBe(
        '10.0.0.7',
      );
    });

    it('sync solo en SyncController; ipCeiling no en el pasaporte ni el directorio', () => {
      const list = options();
      expect(skips(named(list, SYNC_THROTTLER), 'SyncController')).toBe(false);
      expect(skips(named(list, SYNC_THROTTLER), 'LotsController')).toBe(true);
      const ceiling = named(list, IP_CEILING_THROTTLER);
      expect(skips(ceiling, 'LotsController')).toBe(false);
      expect(skips(ceiling, 'PublicPassportsController')).toBe(true);
      expect(skips(ceiling, 'PublicWineriesController')).toBe(true);
    });

    it('las variables cambian los topes nuevos', () => {
      const list = options({
        RATE_LIMIT_IP_CEILING_PER_MINUTE: '5000',
        RATE_LIMIT_SYNC_PER_MINUTE: '60',
      });
      expect(named(list, IP_CEILING_THROTTLER).limit).toBe(5000);
      expect(named(list, SYNC_THROTTLER).limit).toBe(60);
    });
  });

  it('borrado remoto (B-05): 10/min por IP solo en la confirmación', () => {
    const wipe = named(options(), DEVICE_WIPE_THROTTLER);
    expect(
      wipe.skipIf?.(contextOf('CurrentDeviceController', 'confirmWipe')),
    ).toBe(false);
    expect(
      wipe.skipIf?.(contextOf('CurrentDeviceController', 'heartbeat')),
    ).toBe(true);
    expect(wipe.skipIf?.(contextOf('AuthController', 'confirmWipe'))).toBe(
      true,
    );
  });

  it('pasaporte: 60/min por IP solo en sus rutas, con un contador común (contrato O2 §12.4)', () => {
    const passport = named(options(), PASSPORT_THROTTLER);
    expect(skips(passport, 'PublicPassportsController')).toBe(false);
    for (const other of [
      'LotsController',
      'PublicWineriesController',
      'AuthController',
      'LotViewsController',
    ]) {
      expect(skips(passport, other)).toBe(true);
    }
    // La misma clave para todas las rutas del pasaporte: no se reparte la enumeración entre ellas
    const key = (handler: string) =>
      passport.generateKey?.(
        contextOf('PublicPassportsController', handler),
        '203.0.113.7',
        PASSPORT_THROTTLER,
      );
    expect(key('passport')).toBe('passport:203.0.113.7');
    expect(key('bottle')).toBe(key('lot'));
  });

  it('perfiles públicos de bodegas: 120/min por IP en el directorio y en el perfil', () => {
    const wineries = named(options(), PUBLIC_WINERIES_THROTTLER);
    expect(skips(wineries, 'PublicWineriesController')).toBe(false);
    expect(skips(wineries, 'PublicWineriesDirectoryController')).toBe(false);
    expect(skips(wineries, 'PublicPassportsController')).toBe(true);
    expect(skips(wineries, 'WineryManagementController')).toBe(true);
  });

  it('el límite de auth sigue solo en sus controladores', () => {
    const auth = named(options(), AUTH_THROTTLER);
    expect(skips(auth, 'AuthController')).toBe(false);
    expect(skips(auth, 'PublicPassportsController')).toBe(true);
  });

  it('se ajustan por entorno; un valor inválido deja el de por defecto', () => {
    const list = options({
      RATE_LIMIT_PASSPORT_PER_MINUTE: '5',
      RATE_LIMIT_PUBLIC_WINERIES_PER_MINUTE: 'muchas',
      RATE_LIMIT_GLOBAL_PER_MINUTE: '0',
    });
    expect(named(list, PASSPORT_THROTTLER).limit).toBe(5);
    expect(named(list, PUBLIC_WINERIES_THROTTLER).limit).toBe(120);
    expect(named(list, GLOBAL_THROTTLER).limit).toBe(300);
  });
});
