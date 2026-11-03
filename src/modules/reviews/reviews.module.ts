import { Module } from '@nestjs/common';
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

/**
 * Demand review at every level below the region:
 *  - kebele: seasonal demand review, partial line-level approval, bulk review (REQ-1.1-007), routes /api/reviews/kebele/*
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
      Season
    ]),
    FarmersModule,
    AdminUnitsModule,
    SeasonsModule
  ],
  // KebeleReviewController first: its /reviews/kebele/* routes must win over ReviewsController's /reviews/:level/:unitId
  controllers: [KebeleReviewController, ReviewsController],
  providers: [ReviewsService, KebeleReviewService],
  exports: [ReviewsService, KebeleReviewService]
})
export class ReviewsModule {}
