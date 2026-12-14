import {
  Injectable,
  OnModuleInit,
  OnModuleDestroy,
  Logger,
} from '@nestjs/common';
import { Prisma, PrismaClient } from '@prisma/client';

/** Huella del alta con `clientRecordId` (B-01): solo para detectar reenvíos. */
/**
 * Procedencia de la captura (B-14): nunca sale suelta en una fila; las
 * respuestas internas la dan anidada en `provenance` (`lots/provenance.ts`) y
 * los endpoints públicos no la ven (R6).
 */
const PROVENANCE_COLUMNS = {
  capturedAt: true,
  capturedOffline: true,
  deviceId: true,
  clockOffsetMs: true,
  occurredTz: true,
} as const;

const HIDDEN_COLUMNS = {
  terroir: { clientPayloadHash: true, ...PROVENANCE_COLUMNS },
  harvestBatch: { clientPayloadHash: true, ...PROVENANCE_COLUMNS },
  maturityAnalysis: { clientPayloadHash: true, ...PROVENANCE_COLUMNS },
  phytoDecision: { clientPayloadHash: true, ...PROVENANCE_COLUMNS },
  fermentationLog: { clientPayloadHash: true, ...PROVENANCE_COLUMNS },
  enologicalTreatment: { clientPayloadHash: true, ...PROVENANCE_COLUMNS },
  traceCorrection: { clientPayloadHash: true, ...PROVENANCE_COLUMNS },
  lotAttachment: { clientPayloadHash: true, ...PROVENANCE_COLUMNS },
  maturitySample: { clientPayloadHash: true, ...PROVENANCE_COLUMNS },
} satisfies Prisma.GlobalOmitConfig;

@Injectable()
export class PrismaService
  extends PrismaClient
  implements OnModuleInit, OnModuleDestroy
{
  private readonly logger = new Logger(PrismaService.name);

  constructor() {
    super({
      log:
        process.env.NODE_ENV === 'development'
          ? [
              { emit: 'stdout', level: 'info' },
              { emit: 'stdout', level: 'warn' },
              { emit: 'stdout', level: 'error' },
            ]
          : ['warn', 'error'],
      // Las transacciones que escriben en la bitácora esperan su turno en el
      // candado de la cadena (docs/arquitectura/bitacora.md): más margen que
      // el de Prisma por defecto (2 s para empezar, 5 s en total)
      transactionOptions: { maxWait: 10_000, timeout: 15_000 },
      // Columnas internas que ninguna respuesta debe devolver: varios
      // servicios devuelven la fila tal cual. Quien las necesita las pide con
      // `select` (B-01: `modules/lots/client-records.ts`)
      omit: HIDDEN_COLUMNS,
    });
  }

  async onModuleInit(): Promise<void> {
    try {
      await this.$connect();
      this.logger.log('Successfully connected to PostgreSQL database');
    } catch (error) {
      this.logger.error('Failed to connect to PostgreSQL database', error);
      // En desarrollo dejamos que continúe si la DB aún no está levantada para no romper tests aislados
      if (process.env.NODE_ENV === 'production') {
        throw error;
      }
    }
  }

  async onModuleDestroy(): Promise<void> {
    await this.$disconnect();
    this.logger.log('Disconnected from PostgreSQL database');
  }

  /**
   * Helper para verificar el estado de salud de la base de datos
   */
  async ping(): Promise<boolean> {
    try {
      await this.$queryRaw`SELECT 1`;
      return true;
    } catch {
      return false;
    }
  }
}
