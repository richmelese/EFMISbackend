import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { DemandSubmission, QualityFlag } from './entities/demand-submission.entity';
import { AdminUnitsService } from '../admin-units/admin-units.service';
import { NotificationsService } from '../notifications/notifications.service';
import { AlertsService } from '../alerts/alerts.service';
import { AuditService } from '../audit/audit.service';
import { Role } from '../../common/constants/permissions';
import { AlertSeverity } from '../../common/constants/rules';

export interface DemandEscalationSummary {
  scanned: number;
  remindersSent: number;
  woredaEscalations: number;
  zoneEscalations: number;
  regionEscalations: number;
  slaBreachedCount: number;
}

/**
 * Multi-Tier SLA Escalation Engine (REQ-1.1-007, Phase 4 Stage D):
 * Scans seasonal demand submissions pending Kebele review and triggers automated reminders and escalations:
 *  - Age >= 3 days: Kebele Agricultural Officer reminder notification (daily)
 *  - Age >= 7 days: SLA breached alert & escalation to Woreda supervisor (HIGH_ORANGE)
 *  - Age >= 10 days: Tier 2 escalation to Zone Directorate (HIGH_ORANGE)
 *  - Age >= 14 days: Tier 3 emergency escalation to Regional Bureau (CRITICAL_RED)
 */
@Injectable()
export class DemandEscalationService {
  private readonly logger = new Logger(DemandEscalationService.name);

  constructor(
    @InjectRepository(DemandSubmission)
    private readonly submissionsRepo: Repository<DemandSubmission>,
    private readonly adminUnits: AdminUnitsService,
    private readonly notifications: NotificationsService,
    private readonly alerts: AlertsService,
    private readonly audit: AuditService
  ) {}

  @Cron(CronExpression.EVERY_DAY_AT_MIDNIGHT, { name: 'demand-sla-escalation' })
  async handleDailyEscalationCron(): Promise<void> {
    try {
      this.logger.log('Executing daily seasonal demand SLA escalation scan...');
      const summary = await this.processEscalations();
      this.logger.log(`Demand SLA escalation finished: ${JSON.stringify(summary)}`);
    } catch (err: any) {
      this.logger.error(`Demand SLA escalation cron failed: ${err?.message}`, err?.stack);
    }
  }

  /**
   * Process all pending submissions against multi-tier SLA thresholds.
   * Can be invoked by the daily cron or on-demand via the scheduler / controller.
   */
  async processEscalations(asOfDate?: Date): Promise<DemandEscalationSummary> {
    const summary: DemandEscalationSummary = {
      scanned: 0,
      remindersSent: 0,
      woredaEscalations: 0,
      zoneEscalations: 0,
      regionEscalations: 0,
      slaBreachedCount: 0
    };

    const now = asOfDate || new Date();

    const pendingSubmissions = await this.submissionsRepo.find({
      where: { status: 'SUBMITTED' },
      relations: ['farmer', 'adminUnit']
    });

    summary.scanned = pendingSubmissions.length;

    for (const sub of pendingSubmissions) {
      const submissionDate = sub.submittedAt || sub.createdAt || now;
      const ageHours = (now.getTime() - new Date(submissionDate).getTime()) / (1000 * 60 * 60);
      const ageDays = ageHours / 24;

      if (ageDays < 3) {
        continue;
      }

      const farmerName = sub.farmer ? `${sub.farmer.firstName} ${sub.farmer.lastName}` : sub.farmerId;
      const kebeleName = sub.adminUnit?.name || sub.adminUnitId;
      const ref = await this.adminUnits.unitRef(sub.adminUnitId);

      // 1. Day 3 Reminder: Kebele Agricultural Officer
      if (ageDays >= 3) {
        await this.notifications.notify({
          role: Role.KEBELE,
          unitId: sub.adminUnitId,
          title: 'Reminder: Pending Seasonal Demand Review',
          message: `Demand submission ${sub.id} for farmer ${farmerName} has been pending review for ${Math.floor(ageDays)} days.`,
          link: '/kebele-approvals',
          channels: ['IN_APP', 'EMAIL']
        });
        summary.remindersSent++;
      }

      // 2. Day 7 Escalation: Woreda Supervisor (SLA Breached)
      if (ageDays >= 7) {
        let flagChanged = false;
        const currentFlags: QualityFlag[] = Array.isArray(sub.qualityFlags) ? [...sub.qualityFlags] : [];
        if (!currentFlags.some(f => f.code === 'SLA_BREACHED')) {
          currentFlags.push({
            code: 'SLA_BREACHED',
            severity: 'WARNING',
            reason: `Review SLA breached (> 7 days pending since ${new Date(submissionDate).toISOString().slice(0, 10)})`
          });
          sub.qualityFlags = currentFlags;
          flagChanged = true;
          summary.slaBreachedCount++;
        }

        if (flagChanged) {
          await this.submissionsRepo.save(sub);
        }

        const woredaId = ref?.woredaId || null;
        const woredaAlert = await this.alerts.raise({
          severity: 'HIGH_ORANGE',
          title: `Demand Review SLA Breached: Kebele ${kebeleName}`,
          category: 'Pending Approvals',
          trigger: `Submission ${sub.id} pending for ${Math.floor(ageDays)} days (> 7 days SLA)`,
          affectedArea: kebeleName,
          unitId: woredaId,
          actionRequired: 'Woreda supervisor intervention required for overdue Kebele review',
          sourceType: 'DEMAND_SUBMISSION',
          sourceId: sub.id,
          dedupeKey: `DEMAND-SLA-${sub.id}-WOREDA`
        });

        if (woredaAlert.created) {
          await this.notifications.notify({
            role: Role.WOREDA,
            unitId: woredaId,
            title: `Escalation: Kebele ${kebeleName} Demand Review Overdue`,
            message: `Demand submission ${sub.id} for farmer ${farmerName} has breached the 7-day SLA (${Math.floor(ageDays)} days pending).`,
            link: '/reviews',
            channels: ['IN_APP', 'EMAIL']
          });
          summary.woredaEscalations++;
        }
      }

      // 3. Day 10 Escalation: Zone Agricultural Directorate
      if (ageDays >= 10) {
        const zoneId = ref?.zoneId || null;
        const zoneAlert = await this.alerts.raise({
          severity: 'HIGH_ORANGE',
          title: `Zone Escalation: Overdue Demand Review in ${kebeleName}`,
          category: 'Pending Approvals',
          trigger: `Submission ${sub.id} pending for ${Math.floor(ageDays)} days (> 10 days Zone threshold)`,
          affectedArea: kebeleName,
          unitId: zoneId,
          actionRequired: 'Zone Directorate intervention required for unresolved Kebele bottleneck',
          sourceType: 'DEMAND_SUBMISSION',
          sourceId: sub.id,
          dedupeKey: `DEMAND-SLA-${sub.id}-ZONE`
        });

        if (zoneAlert.created) {
          await this.notifications.notify({
            role: Role.ZONE,
            unitId: zoneId,
            title: `Zone Escalation: Demand Review Severely Overdue`,
            message: `Demand submission ${sub.id} in ${kebeleName} is now pending for ${Math.floor(ageDays)} days.`,
            link: '/reviews',
            channels: ['IN_APP', 'EMAIL']
          });
          summary.zoneEscalations++;
        }
      }

      // 4. Day 14 Emergency Escalation: Regional Bureau of Agriculture
      if (ageDays >= 14) {
        const regionId = ref?.regionId || null;
        const regionAlert = await this.alerts.raise({
          severity: 'CRITICAL_RED',
          title: `CRITICAL: Demand Review Bottleneck in ${kebeleName}`,
          category: 'Pending Approvals',
          trigger: `Submission ${sub.id} unresolved for ${Math.floor(ageDays)} days (> 14 days Regional ceiling)`,
          affectedArea: kebeleName,
          unitId: regionId,
          actionRequired: 'Regional Bureau emergency directive required for stalled demand reviews',
          sourceType: 'DEMAND_SUBMISSION',
          sourceId: sub.id,
          dedupeKey: `DEMAND-SLA-${sub.id}-REGION`
        });

        if (regionAlert.created) {
          await this.notifications.notify({
            role: Role.REGION,
            unitId: regionId,
            title: `Emergency Escalation: 14-Day Demand Bottleneck`,
            message: `Emergency escalation: Demand submission ${sub.id} in ${kebeleName} has remained unreviewed for ${Math.floor(ageDays)} days.`,
            link: '/reviews',
            channels: ['IN_APP', 'EMAIL', 'SMS', 'PUSH']
          });
          summary.regionEscalations++;
        }
      }
    }

    return summary;
  }
}

