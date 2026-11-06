import { Module, OnModuleInit } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { RegionalSubmission } from './entities/regional-submission.entity';
import { RegionalSubmissionDocument } from './entities/regional-submission-document.entity';
import { Farmer } from '../farmers/entities/farmer.entity';
import { AdminUnitsModule } from '../admin-units/admin-units.module';
import { AggregationModule } from '../aggregation/aggregation.module';
import { ExternalModule } from '../external/external.module';
import { AuditModule } from '../audit/audit.module';
import { SignaturesModule } from '../signatures/signatures.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { WorkflowModule } from '../workflow/workflow.module';
import { WorkflowRegistry } from '../workflow/workflow.registry';
import { SettingsModule } from '../settings/settings.module';
import { StorageModule } from '../storage/storage.module';
import { OutboxModule } from '../outbox/outbox.module';
import { SeasonsModule } from '../seasons/seasons.module';
import { RegionalController } from './regional.controller';
import { RegionalService } from './regional.service';
import { RegionalTrackingService } from './regional-tracking.service';
import { RegionalReportsService } from './regional-reports.service';
import { RegionalAnalysisService } from './analysis/regional-analysis.service';
import { RegionalAlertsService } from './analysis/regional-alerts.service';
import { REGIONAL_SUBMISSION_WORKFLOW } from './regional-submission.workflow';

@Module({
  imports: [
    TypeOrmModule.forFeature([RegionalSubmission, RegionalSubmissionDocument, Farmer]),
    AdminUnitsModule,
    AggregationModule,
    ExternalModule,
    AuditModule,
    SignaturesModule,
    NotificationsModule,
    WorkflowModule,
    SettingsModule,
    StorageModule,
    OutboxModule,
    SeasonsModule
  ],
  controllers: [RegionalController],
  providers: [RegionalService, RegionalTrackingService, RegionalReportsService, RegionalAnalysisService, RegionalAlertsService],
  exports: [RegionalService, RegionalAnalysisService, RegionalAlertsService]
})
export class RegionalModule implements OnModuleInit {
  constructor(private readonly workflowRegistry: WorkflowRegistry) {}

  onModuleInit() {
    this.workflowRegistry.register(REGIONAL_SUBMISSION_WORKFLOW);
  }
}
