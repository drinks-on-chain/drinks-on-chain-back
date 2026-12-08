import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ConfigService } from '@nestjs/config';
import { Upload } from '@tus/server';
import {
  createTusDatastore,
  tusSettingsFromConfig,
} from '../../tus/tus.config';
import { TusExpiredCleanupTask } from '../tus-expired-cleanup.task';

describe('TusExpiredCleanupTask (B-13)', () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'tus-cleanup-'));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  const configWith = (env: Record<string, string>) =>
    new ConfigService({
      STORAGE_DRIVER: 'local',
      STORAGE_LOCAL_PATH: dir,
      ...env,
    });

  it('sin TUS_ENABLED no hace nada', async () => {
    const task = new TusExpiredCleanupTask(configWith({}));
    await expect(task.run()).resolves.toBeNull();
  });

  it('borra las subidas incompletas más viejas que TUS_EXPIRATION_HOURS y deja las recientes', async () => {
    const config = configWith({
      TUS_ENABLED: 'true',
      TUS_EXPIRATION_HOURS: '72',
    });
    const store = createTusDatastore(config, tusSettingsFromConfig(config));
    const old = new Upload({
      id: 'abandonada',
      size: 10,
      offset: 0,
      creation_date: new Date(Date.now() - 73 * 3600 * 1000).toISOString(),
    });
    const recent = new Upload({
      id: 'en-curso',
      size: 10,
      offset: 0,
      creation_date: new Date(Date.now() - 3600 * 1000).toISOString(),
    });
    await store.create(old);
    await store.create(recent);

    const removed = await new TusExpiredCleanupTask(config).run();

    expect(removed).toBe(1);
    expect(existsSync(join(dir, '.tus', 'abandonada'))).toBe(false);
    expect(existsSync(join(dir, '.tus', 'en-curso'))).toBe(true);
  });
});
