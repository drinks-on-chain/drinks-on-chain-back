import { Test, TestingModule } from '@nestjs/testing';
import { TerroirsService } from '../terroirs.service';
import { PrismaService } from '@shared/prisma/prisma.service';
import { AuditService } from '@shared/audit/audit.service';
import { createAuditServiceMock } from '@shared/audit/__tests__/audit-service.mock';
import { NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';

describe('TerroirsService', () => {
  let service: TerroirsService;
  let moduleRef: TestingModule;
  let prisma: PrismaService;

  const mockWineryId = '11111111-1111-1111-1111-111111111111';
  const mockTerroirId = '22222222-2222-2222-2222-222222222222';

  const mockTerroir = {
    id: mockTerroirId,
    wineryId: mockWineryId,
    parcelName: 'Cuartel 4 - La Finca El Potrero',
    cadastreCode: 'CAT-4022',
    surfaceHectares: new Prisma.Decimal(4.5),
    altitudeMasl: new Prisma.Decimal(1850.0),
    latitude: new Prisma.Decimal(-21.48512),
    longitude: new Prisma.Decimal(-64.78921),
    geographicPolygonGeojson: { type: 'Polygon', coordinates: [] },
    rawMaterialType: 'uva',
    varietyName: 'Moscatel de Alejandría',
    soilType: 'Franco-arcilloso',
    irrigationSystem: 'Goteo',
    isDoEligible: true,
    doType: 'D.O. Singani',
    doCertificateUrl: 'https://example.com/cert.pdf',
    isActive: true,
    createdAt: new Date(),
  };

  const mockPrismaService = {
    // Valores efectivos de la configuración (D.O. calculada, EA-03): el catálogo
    settingGlobalValue: { findMany: jest.fn().mockResolvedValue([]) },
    settingOverride: { findMany: jest.fn().mockResolvedValue([]) },
    // Marcas de corrección de la parcela (contrato O2 §9)
    traceCorrection: { findMany: jest.fn().mockResolvedValue([]) },
    terroir: {
      create: jest.fn(),
      findMany: jest.fn(),
      findFirst: jest.fn(),
      update: jest.fn(),
      count: jest.fn(),
    },
  };

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        TerroirsService,
        {
          provide: PrismaService,
          useValue: mockPrismaService,
        },
        {
          provide: AuditService,
          useValue: createAuditServiceMock(mockPrismaService),
        },
      ],
    }).compile();

    moduleRef = module;
    service = module.get<TerroirsService>(TerroirsService);
    prisma = module.get<PrismaService>(PrismaService);
    jest.clearAllMocks();
    mockPrismaService.settingGlobalValue.findMany.mockResolvedValue([]);
    mockPrismaService.traceCorrection.findMany.mockResolvedValue([]);
    // Procedencia (B-14): la lectura de las columnas usa el mismo findMany
    mockPrismaService.terroir.findMany.mockResolvedValue([]);
    mockPrismaService.settingOverride.findMany.mockResolvedValue([]);
  });

  describe('create', () => {
    it('debe registrar una nueva parcela exitosamente', async () => {
      mockPrismaService.terroir.create.mockResolvedValue(mockTerroir);

      const dto = {
        parcelName: 'Cuartel 4 - La Finca El Potrero',
        surfaceHectares: 4.5,
        altitudeMasl: 1850.0,
        rawMaterialType: 'uva',
        varietyName: 'Moscatel de Alejandría',
      };

      const result = await service.create(mockWineryId, dto);

      expect(prisma.terroir.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          wineryId: mockWineryId,
          parcelName: dto.parcelName,
          surfaceHectares: new Prisma.Decimal(4.5),
          altitudeMasl: new Prisma.Decimal(1850.0),
          isDoEligible: true,
        }),
      });
      expect(result).toMatchObject(mockTerroir);
      expect(result.doEvaluation.status).toBe('ELIGIBLE');
    });

    it('calcula la D.O. en el servidor: la entrada no la declara (EA-03)', async () => {
      mockPrismaService.terroir.create.mockImplementation(
        ({ data }: { data: Record<string, unknown> }) =>
          Promise.resolve({ ...mockTerroir, ...data }),
      );

      const result = await service.create(mockWineryId, {
        parcelName: 'El Portillo',
        surfaceHectares: 2,
        altitudeMasl: 1540,
        rawMaterialType: 'uva',
        varietyName: 'Moscatel de Alejandria',
      });

      expect(prisma.terroir.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ isDoEligible: false }),
      });
      expect(result.isDoEligible).toBe(false);
      expect(result.doEvaluation.status).toBe('NOT_ELIGIBLE');
      expect(result.doEvaluation.checks.map((c) => [c.rule, c.pass])).toEqual([
        ['ALTITUDE', false],
        ['VARIETY', true],
      ]);
    });

    it('registra TERROIR_CREATED en la bitácora dentro de la misma transacción', async () => {
      mockPrismaService.terroir.create.mockResolvedValue(mockTerroir);
      const audit =
        moduleRef.get<ReturnType<typeof createAuditServiceMock>>(AuditService);

      await service.create(mockWineryId, {
        parcelName: 'Cuartel 4 - La Finca El Potrero',
        surfaceHectares: 4.5,
        altitudeMasl: 1850.0,
        rawMaterialType: 'uva',
        varietyName: 'Moscatel de Alejandría',
      });

      expect(audit.transaction).toHaveBeenCalledTimes(1);
      expect(audit.recorded.at(-1)).toMatchObject({
        action: 'TERROIR_CREATED',
        resource: { type: 'terroir', id: mockTerroirId },
        organizationId: mockWineryId,
        after: mockTerroir,
      });
    });
  });

  describe('findAll', () => {
    it('debe retornar lista paginada de parcelas', async () => {
      mockPrismaService.terroir.findMany.mockResolvedValue([mockTerroir]);
      mockPrismaService.terroir.count.mockResolvedValue(1);

      const result = await service.findAll(mockWineryId, {
        limit: 10,
        offset: 0,
      });

      expect(result).toMatchObject({
        items: [mockTerroir],
        total: 1,
        limit: 10,
        offset: 0,
      });
      expect(result.items[0].doEvaluation.rulesSource).toBe(
        'EFFECTIVE_SETTINGS',
      );
      expect(prisma.terroir.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ take: 10, skip: 0 }),
      );
    });
  });

  describe('findById', () => {
    it('debe retornar una parcela si existe y pertenece a la bodega', async () => {
      mockPrismaService.terroir.findFirst.mockResolvedValue(mockTerroir);

      const result = await service.findById(mockWineryId, mockTerroirId);

      expect(result.id).toBe(mockTerroirId);
      expect(prisma.terroir.findFirst).toHaveBeenCalledWith({
        where: { id: mockTerroirId, wineryId: mockWineryId },
        include: { harvestBatches: { orderBy: { intakeDate: 'desc' } } },
      });
    });

    it('debe lanzar NotFoundException si no pertenece a la bodega o no existe', async () => {
      mockPrismaService.terroir.findFirst.mockResolvedValue(null);

      await expect(service.findById(mockWineryId, 'random-id')).rejects.toThrow(
        NotFoundException,
      );
    });
  });

  describe('update', () => {
    it('debe actualizar una parcela existente', async () => {
      mockPrismaService.terroir.findFirst.mockResolvedValue({
        ...mockTerroir,
        harvestBatches: [],
      });
      mockPrismaService.terroir.update.mockResolvedValue({
        ...mockTerroir,
        altitudeMasl: new Prisma.Decimal(1900.0),
      });

      const result = await service.update(mockWineryId, mockTerroirId, {
        altitudeMasl: 1900.0,
      });

      expect(result.altitudeMasl).toEqual(new Prisma.Decimal(1900.0));
      expect(prisma.terroir.update).toHaveBeenCalled();
    });

    it('una parcela usada no cambia sus campos normativos: 409 TRC_TERROIR_IN_USE', async () => {
      mockPrismaService.terroir.findFirst.mockResolvedValue({
        ...mockTerroir,
        harvestBatches: [{ id: 'h1' }],
      });

      await expect(
        service.update(mockWineryId, mockTerroirId, { altitudeMasl: 1500 }),
      ).rejects.toMatchObject({
        statusCode: 409,
        errorCode: 'TRC_TERROIR_IN_USE',
      });
      expect(prisma.terroir.update).not.toHaveBeenCalled();
    });

    it('una parcela usada sí cambia sus campos no normativos', async () => {
      mockPrismaService.terroir.findFirst.mockResolvedValue({
        ...mockTerroir,
        harvestBatches: [{ id: 'h1' }],
      });
      mockPrismaService.terroir.update.mockResolvedValue({
        ...mockTerroir,
        soilType: 'Arenoso',
      });

      const result = await service.update(mockWineryId, mockTerroirId, {
        soilType: 'Arenoso',
        altitudeMasl: 1850,
      });
      expect(result.soilType).toBe('Arenoso');
    });
  });
});
