import { Module, OnModuleInit } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AdminUnitsModule } from '../admin-units/admin-units.module';
import { SeasonsModule } from '../seasons/seasons.module';
import { WorkflowRegistry } from '../workflow/workflow.registry';
import { Farmer } from '../farmers/entities/farmer.entity';
import { Farm } from '../farmers/entities/farm.entity';
import { Season } from '../seasons/entities/season.entity';
import { NsisSoilProfile } from '../admin-units/entities/nsis-soil-profile.entity';
import { DemandSubmission } from './entities/demand-submission.entity';
import { DemandLine } from './entities/demand-line.entity';
import { DemandService } from './demand.service';
import { DemandEscalationService } from './demand-escalation.service';
import { DemandController } from './demand.controller';
import { RecommendationService } from './recommendation.service';
import { QualityFlagsService } from './quality-flags.service';
import { FARMER_DEMAND_REVIEW_WORKFLOW } from './workflow/demand-review.workflow';

@Module({
  imports: [
    TypeOrmModule.forFeature([DemandSubmission, DemandLine, Farmer, Farm, Season, NsisSoilProfile]),
    AdminUnitsModule,
    SeasonsModule
  ],
  providers: [DemandService, DemandEscalationService, RecommendationService, QualityFlagsService],
  controllers: [DemandController],
  exports: [DemandService, DemandEscalationService, RecommendationService, QualityFlagsService]
})
export class DemandModule implements OnModuleInit {
  constructor(private readonly workflowRegistry: WorkflowRegistry) {}

  onModuleInit() {
    this.workflowRegistry.register(FARMER_DEMAND_REVIEW_WORKFLOW);
  }
}
