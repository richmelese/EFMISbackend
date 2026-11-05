import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { FtwgActionItem, FtwgSession, FtwgVote } from './entities/ftwg.entities';
import { DemandDocument, DocumentSignature } from './entities/demand-document.entities';
import { User } from '../users/entities/user.entity';
import { NationalController } from './national.controller';
import { NationalService } from './national.service';
import { NationalFiguresService } from './national-figures.service';
import { CarryOverFacility, CarryOverStock } from './entities/carry-over.entities';

@Module({
  imports: [TypeOrmModule.forFeature([FtwgSession, FtwgVote, FtwgActionItem, DemandDocument, DocumentSignature, User, CarryOverFacility, CarryOverStock])],
  controllers: [NationalController],
  providers: [NationalService, NationalFiguresService],
  exports: [NationalService, NationalFiguresService]
})
export class NationalModule {}
