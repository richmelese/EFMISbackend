import { Module, OnModuleInit } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { DemandAdjustment } from './entities/demand-adjustment.entity';
import { DemandSubmission } from '../demand/entities/demand-submission.entity';
import { DemandLine } from '../demand/entities/demand-line.entity';
import { Farmer } from '../farmers/entities/farmer.entity';
import { Farm } from '../farmers/entities/farm.entity';
import { FarmerDemand } from '../farmers/entities/farmer-demand.entity';
import { Season } from '../seasons/entities/season.entity';
import { ReviewsController } from './reviews.controller';
import { ReviewsService } from './reviews.service';
import { KebeleReviewController } from './kebele-review.controller';
import { KebeleReviewService } from './kebele-review.service';
import { FarmersModule } from '../farmers/farmers.module';
import { AdminUnitsModule } from '../admin-units/admin-units.module';
import { SeasonsModule } from '../seasons/seasons.module';
import { WorkflowRegistry } from '../workflow/workflow.registry';
import { DemandPackagesController } from './packages/demand-packages.controller';
import { DemandPackagesService } from './packages/demand-packages.service';
import { AreaReviewService } from './packages/area-review.service';
import { PACKAGE_REVIEW_WORKFLOWS } from './packages/demand-package-review.workflow';
import {
  DemandPackage, DemandPackageAdjustment, DemandPackageLine, DemandPackageMember, DemandPackageVersion
} from './packages/entities/demand-package.entity';

/**
 * Demand review at every level below the region:
 *  - kebele: seasonal demand review, partial line-level approval, bulk review (REQ-1.1-007), routes /api/reviews/kebele/*
 *  - kebele demand packages: submission to the woreda, manual or at the collection deadline (REQ-1.2-001/003),
 *    routes /api/reviews/packages/*
 *  - woreda & zone: adjustments, comment threads, decisions, scenario modelling (REQ-1.2-002/003/004), routes /api/reviews/*
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([
      DemandAdjustment,
      DemandSubmission,
      DemandLine,
      Farmer,
      Farm,
      FarmerDemand,
      Season,
      DemandPackage,
      DemandPackageMember,
      DemandPackageLine,
      DemandPackageAdjustment,
      DemandPackageVersion
    ]),
    FarmersModule,
    AdminUnitsModule,
    SeasonsModule
  ],
  // KebeleReviewController and DemandPackagesController first: their /reviews/kebele/* and /reviews/packages/* routes
  // must win over ReviewsController's /reviews/:level/:unitId
  controllers: [KebeleReviewController, DemandPackagesController, ReviewsController],
  providers: [ReviewsService, KebeleReviewService, DemandPackagesService, AreaReviewService],
  exports: [ReviewsService, KebeleReviewService, DemandPackagesService, AreaReviewService]
})
export class ReviewsModule implements OnModuleInit {
  constructor(private readonly workflowRegistry: WorkflowRegistry) {}

  onModuleInit() {
    for (const def of PACKAGE_REVIEW_WORKFLOWS) this.workflowRegistry.register(def);
  }
}
