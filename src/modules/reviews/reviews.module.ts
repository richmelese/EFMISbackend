import { Module, OnModuleInit } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";
import { DemandSubmission } from "../demand/entities/demand-submission.entity";
import { DemandLine } from "../demand/entities/demand-line.entity";
import { Farmer } from "../farmers/entities/farmer.entity";
import { Farm } from "../farmers/entities/farm.entity";
import { FarmerDemand } from "../farmers/entities/farmer-demand.entity";
import { Season } from "../seasons/entities/season.entity";
import { ReviewsController } from "./reviews.controller";
import { ReviewsService } from "./reviews.service";
import { KebeleReviewController } from "./kebele-review.controller";
import { KebeleReviewService } from "./kebele-review.service";
import { FarmersModule } from "../farmers/farmers.module";
import { AdminUnitsModule } from "../admin-units/admin-units.module";
import { SeasonsModule } from "../seasons/seasons.module";
import { WorkflowRegistry } from "../workflow/workflow.registry";
import { DemandPackagesController } from "./packages/demand-packages.controller";
import { DemandPackagesService } from "./packages/demand-packages.service";
import { AreaReviewService } from "./packages/area-review.service";
import { PACKAGE_REVIEW_WORKFLOWS } from "./packages/demand-package-review.workflow";
import {
  DemandPackage,
  DemandPackageAdjustment,
  DemandPackageLine,
  DemandPackageMember,
  DemandPackageVersion,
} from "./packages/entities/demand-package.entity";

@Module({
  imports: [
    TypeOrmModule.forFeature([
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
      DemandPackageVersion,
    ]),
    FarmersModule,
    AdminUnitsModule,
    SeasonsModule,
  ],
  controllers: [
    KebeleReviewController,
    DemandPackagesController,
    ReviewsController,
  ],
  providers: [
    ReviewsService,
    KebeleReviewService,
    DemandPackagesService,
    AreaReviewService,
  ],
  exports: [
    ReviewsService,
    KebeleReviewService,
    DemandPackagesService,
    AreaReviewService,
  ],
})
export class ReviewsModule implements OnModuleInit {
  constructor(private readonly workflowRegistry: WorkflowRegistry) {}

  onModuleInit() {
    for (const def of PACKAGE_REVIEW_WORKFLOWS)
      this.workflowRegistry.register(def);
  }
}
