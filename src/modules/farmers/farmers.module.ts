import { Module, forwardRef } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { MulterModule } from '@nestjs/platform-express';
import { TypeOrmModule } from '@nestjs/typeorm';
import { memoryStorage } from 'multer';
import { DemandModule } from '../demand/demand.module';
import { Farmer } from './entities/farmer.entity';
import { Farm } from './entities/farm.entity';
import { FarmerDemand } from './entities/farmer-demand.entity';
import { FarmerDocument } from './entities/farmer-document.entity';
import { FarmerVerification } from './entities/farmer-verification.entity';
import { FarmersService } from './farmers.service';
import { FarmerVerificationService } from './verification.service';
import { FarmerDocumentsService } from './documents.service';
import { FarmerRegistrySyncService } from './registry-sync.service';
import { VerificationController } from './verification.controller';
import { FarmerChangeProposal } from './entities/farmer-change-proposal.entity';
import { FarmersController } from './farmers.controller';
import { IdentityController } from './identity.controller';
import { RULES } from '../../common/constants/rules';
import { Errors } from '../../common/utils/errors';

@Module({
  imports: [
    TypeOrmModule.forFeature([Farmer, Farm, FarmerDemand, FarmerDocument, FarmerVerification, FarmerChangeProposal]),
    DemandModule,
    // REQ-1.1-002 uploads: memory storage, size limit from config, JPEG/PNG/PDF only
    MulterModule.registerAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService) => ({
        storage: memoryStorage(),
        limits: { fileSize: config.get<number>('maxUploadBytes'), files: 1 },
        fileFilter: (_req: unknown, file: { mimetype: string }, cb: (error: Error | null, accept: boolean) => void) =>
          RULES.uploadMimeTypes.includes(file.mimetype) ? cb(null, true) : cb(Errors.unsupportedMedia('Only JPEG, PNG or PDF files are accepted'), false)
      })
    })
  ],
  controllers: [VerificationController, FarmersController, IdentityController],
  providers: [FarmersService, FarmerVerificationService, FarmerDocumentsService, FarmerRegistrySyncService],
  exports: [FarmersService, FarmerVerificationService, FarmerDocumentsService, FarmerRegistrySyncService, TypeOrmModule]
})
export class FarmersModule {}
