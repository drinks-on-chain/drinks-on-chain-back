import type { ConfigService } from '@nestjs/config';
import type { PrismaService } from '@shared/prisma/prisma.service';
import type { ObjectStorage } from '@shared/storage/storage.interface';
import { UploadsOrphanCleanupTask } from '../jobs/uploads-orphan-cleanup.task';

const NOW = new Date('2026-11-30T03:23:00Z');

function setup(
  pending: { key: string }[],
  referenced: Set<string> = new Set(),
  options: { ttl?: string; storageFails?: boolean } = {},
) {
  const findMany = jest
    .fn()
    .mockResolvedValueOnce(
      pending.map((p) => ({ key: p.key, organizationId: 'org' })),
    )
    .mockResolvedValue([]);
  const ref = (field: string) =>
    jest.fn(({ where }: { where: Record<string, string> }) =>
      Promise.resolve(referenced.has(where[field]) ? { id: 'x' } : null),
    );
  const prisma = {
    uploadedFile: {
      findMany,
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      deleteMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    lotAttachment: { findFirst: ref('key') },
    phytoDecision: { findFirst: ref('inspectionReportKey') },
    batchLabAnalysis: { findFirst: ref('laboratoryReportKey') },
  };
  const storage = {
    delete: options.storageFails
      ? jest.fn().mockRejectedValue(new Error('caído'))
      : jest.fn().mockResolvedValue(undefined),
  };
  const config = {
    get: (key: string) =>
      key === 'UPLOAD_ORPHAN_TTL_DAYS' ? options.ttl : undefined,
  };
  const task = new UploadsOrphanCleanupTask(
    prisma as unknown as PrismaService,
    config as unknown as ConfigService,
    storage as unknown as ObjectStorage,
  );
  return { task, prisma, storage, findMany };
}

describe('uploads.orphan-cleanup (B-07)', () => {
  it('solo busca subidas pendientes de enlace, sin enlazar y de más de 14 días', async () => {
    const { task, findMany } = setup([]);
    await task.run(NOW);
    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          pendingLink: true,
          linkedAt: null,
          createdAt: { lt: new Date('2026-11-16T03:23:00Z') },
        },
      }),
    );
  });

  it('borra el objeto y luego la fila', async () => {
    const { task, prisma, storage } = setup([{ key: 'org/a/1.jpg' }]);
    await expect(task.run(NOW)).resolves.toEqual({ deleted: 1, kept: 0 });
    expect(storage.delete).toHaveBeenCalledWith('org/a/1.jpg');
    expect(prisma.uploadedFile.deleteMany).toHaveBeenCalled();
  });

  it('una key usada en un dictamen no se borra: queda enlazada', async () => {
    const { task, prisma, storage } = setup(
      [{ key: 'org/a/informe.pdf' }],
      new Set(['org/a/informe.pdf']),
    );
    await expect(task.run(NOW)).resolves.toEqual({ deleted: 0, kept: 1 });
    expect(storage.delete).not.toHaveBeenCalled();
    expect(prisma.uploadedFile.updateMany).toHaveBeenCalledWith({
      where: { key: 'org/a/informe.pdf' },
      data: { pendingLink: false, linkedAt: NOW },
    });
  });

  it('si el almacenamiento falla, la fila se queda para otro día', async () => {
    const { task, prisma } = setup([{ key: 'org/a/1.jpg' }], new Set(), {
      storageFails: true,
    });
    await expect(task.run(NOW)).resolves.toEqual({ deleted: 0, kept: 0 });
    expect(prisma.uploadedFile.deleteMany).not.toHaveBeenCalled();
  });

  it('UPLOAD_ORPHAN_TTL_DAYS por debajo de 7 vuelve al valor por defecto', () => {
    expect(setup([], new Set(), { ttl: '30' }).task.ttlDays).toBe(30);
    expect(setup([], new Set(), { ttl: '3' }).task.ttlDays).toBe(14);
  });
});
