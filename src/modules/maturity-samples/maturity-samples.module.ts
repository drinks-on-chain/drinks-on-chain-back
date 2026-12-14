import { Module } from '@nestjs/common';
import { PrismaModule } from '@shared/prisma/prisma.module';
import { MaturitySamplesController } from './maturity-samples.controller';
import { MaturitySamplesService } from './maturity-samples.service';

/**
 * Muestreo de madurez por parcela (B-15). La corrección vive con las demás
 * (`CorrectionsService.createForMaturitySample`, `LotsContractModule`).
 */
@Module({
  imports: [PrismaModule],
  controllers: [MaturitySamplesController],
  providers: [MaturitySamplesService],
  exports: [MaturitySamplesService],
})
export class MaturitySamplesModule {}
