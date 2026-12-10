import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cron, CronExpression } from '@nestjs/schedule';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import { Farmer } from '../farmers/entities/farmer.entity';
import { DemandDocument, DocumentSignature } from '../national/entities/demand-document.entities';
import { PurchaseOrder, QuotaAllocation, QuotaLetter } from '../quota/entities/quota.entities';
import { IntegrationSyncState } from '../integrations/entities/integration.entities';
import { daysSince, nowStamp, parseStamp, stamp } from '../../common/utils/helpers';
import { AlertsService } from '../alerts/alerts.service';
import { NotificationsService } from '../notifications/notifications.service';
import { SettingsService } from '../settings/settings.service';
import { AuthService } from '../auth/auth.service';
import { WorkflowService } from '../workflow/workflow.service';
import { OutboxService } from '../outbox/outbox.service';
import { StorageService } from '../storage/storage.service';
import { SeasonsService } from '../seasons/seasons.service';
import { seasonMetrics } from '../seasons/season-calendar';

export interface SchedulerSummary {
  kebeleEscalations: number;
  reminders: number;
  signatureEscalations: number;
  letterReminders: number;
  poEscalations: number;
  slaEscalations: number;
  unsnoozed: number;
  workflowReminders: number;
  workflowEscalations: number;
  outboxAckOverdue: number;
  storageRetentionApplied: number;
  allocationReminders: number;
  allocationEscalations: number;
  staleFeeds: number;
  seasonDeadlines: number;
}

const age = (d: Date | string) => daysSince(typeof d === 'string' ? parseStamp(d) : d);

@Injectable()
export class SchedulerService {
  private readonly logger = new Logger(SchedulerService.name);
  private running = false;

  constructor(
    private readonly config: ConfigService,
    @InjectRepository(Farmer) private readonly farmers: Repository<Farmer>,
    @InjectRepository(DemandDocument) private readonly documents: Repository<DemandDocument>,
    @InjectRepository(DocumentSignature) private readonly docSignatures: Repository<DocumentSignature>,
    @InjectRepository(QuotaLetter) private readonly letters: Repository<QuotaLetter>,
    @InjectRepository(PurchaseOrder) private readonly purchaseOrders: Repository<PurchaseOrder>,
    @InjectRepository(QuotaAllocation) private readonly quotaAllocations: Repository<QuotaAllocation>,
    @InjectRepository(IntegrationSyncState) private readonly integrationFeeds: Repository<IntegrationSyncState>,
    private readonly alerts: AlertsService,
    private readonly notifications: NotificationsService,
    private readonly settings: SettingsService,
    private readonly auth: AuthService,
    private readonly workflow: WorkflowService,
    private readonly outbox: OutboxService,
    private readonly storage: StorageService,
    private readonly seasons: SeasonsService
  ) {}

  @Cron(CronExpression.EVERY_HOUR, { name: 'efmis-workflow-scheduler' })
  async tick() {
    if (!this.config.get<boolean>('schedulerEnabled')) return;
    if (this.running) return;
    try {
      await this.runOnce();
    } catch (err) {
      this.logger.error(`Scheduler run failed: ${(err as Error)?.message}`, (err as Error)?.stack);
    }
  }

  async runOnce(): Promise<SchedulerSummary> {
    this.running = true;
    try {
      return await this.execute();
    } finally {
      this.running = false;
    }
  }

  private async execute(): Promise<SchedulerSummary> {
    const summary: SchedulerSummary = { kebeleEscalations: 0, reminders: 0, signatureEscalations: 0, letterReminders: 0, poEscalations: 0, slaEscalations: 0, unsnoozed: 0, workflowReminders: 0, workflowEscalations: 0, outboxAckOverdue: 0, storageRetentionApplied: 0, allocationReminders: 0, allocationEscalations: 0, staleFeeds: 0, seasonDeadlines: 0 };
    const escalationDays = Number(await this.settings.get('kebeleEscalationDays', this.config.get<number>('kebeleEscalationDays') ?? 7)) || 7;
    const today = nowStamp().slice(0, 10);
    const lastRun = await this.settings.get<any>('schedulerLastRun', null);
    const daily = !lastRun || lastRun.date !== today;

    const pendingByKebele: Array<{ kebeleId: string; kebele: string; woredaId: string; zoneId: string; regionId: string; oldest: Date; n: string }> =
      await this.farmers.createQueryBuilder('f')
        .select('f.kebeleId', 'kebeleId').addSelect('MIN(f.kebele)', 'kebele').addSelect('MIN(f.woredaId)', 'woredaId')
        .addSelect('MIN(f.zoneId)', 'zoneId').addSelect('MIN(f.regionId)', 'regionId')
        .addSelect('MIN(f.createdAt)', 'oldest').addSelect('COUNT(*)', 'n')
        .where('f.deleted = false')
        .andWhere("EXISTS (SELECT 1 FROM demand_submissions ds JOIN seasons s ON s.id = ds.season_id AND s.is_current WHERE ds.farmer_id = f.id AND ds.status = 'SUBMITTED')")
        .groupBy('f.kebeleId').getRawMany();
    for (const k of pendingByKebele) {
      const days = age(k.oldest);
      const n = Number(k.n);
      if (days >= 3 && daily) {
        await this.notifications.notify({ role: 'KEBELE', unitId: k.kebeleId, title: 'Reminder: pending approvals', message: `${n} farmer demand record(s) in ${k.kebele} awaiting review (oldest ${Math.floor(days)} days)`, channels: ['IN_APP', 'EMAIL'] });
        summary.reminders++;
      }
      if (days >= escalationDays) {
        const tier = days >= escalationDays * 3 ? 'REGION' : days >= escalationDays * 2 ? 'ZONE' : 'WOREDA';
        const unit = { WOREDA: k.woredaId, ZONE: k.zoneId, REGION: k.regionId }[tier];
        if (daily) await this.notifications.notify({ role: tier, unitId: unit, title: `Escalation: ${k.kebele} approvals overdue`, message: `${n} record(s) pending for ${Math.floor(days)} days`, channels: ['IN_APP', 'EMAIL'] });
        await this.alerts.raise({
          severity: 'MEDIUM_YELLOW', title: `Kebele approvals overdue in ${k.kebele}`, category: 'Pending Approvals', trigger: `${n} record(s) pending > ${escalationDays} days`,
          affectedArea: k.kebele, actionRequired: `Escalated to ${tier}`, sourceType: 'KEBELE', sourceId: k.kebeleId, dedupeKey: `KEB-OVERDUE-${k.kebeleId}-${tier}`
        });
        summary.kebeleEscalations++;
      }
    }

    const signing = await this.documents.find({ where: { status: 'SIGNING' } });
    for (const d of signing) {
      const sigs = await this.docSignatures.find({ where: { documentId: d.id }, order: { step: 'ASC' } });
      const next = sigs.find(s => s.status === 'PENDING');
      if (!next) continue;
      const prevSigned = sigs.filter(s => s.status === 'SIGNED' && s.signedAt).map(s => s.signedAt as string).sort().pop();
      const days = age(prevSigned || d.createdAt);
      if (days >= 2 && daily) {
        await this.notifications.notify({ role: next.role, title: 'Reminder: signature pending', message: `${d.docNo} awaits the ${next.title} signature`, channels: ['IN_APP', 'EMAIL'] });
        summary.reminders++;
      }
      if (days >= 5) {
        await this.alerts.raise({
          severity: 'HIGH_ORANGE', title: `Demand document signature overdue (${next.title})`, category: 'Governance', trigger: `${d.docNo} pending ${Math.floor(days)} days`,
          affectedArea: 'National', sourceType: 'DOCUMENT', sourceId: d.id, dedupeKey: `DOC-SIG-${d.id}-${next.step}`
        });
        summary.signatureEscalations++;
      }
    }

    const letters = await this.letters.createQueryBuilder('l').where(`l.status != 'ACKNOWLEDGED'`).getMany();
    for (const l of letters) {
      const days = age(l.createdAt);
      if (days >= 2 && daily) {
        await this.notifications.notify({ role: 'REGION', unitId: l.regionId, title: 'Reminder: acknowledge quota letter', message: `${l.controlNo} has not been acknowledged`, channels: ['IN_APP', 'SMS'] });
        summary.letterReminders++;
      }
      if (days >= 5 && daily) {
        await this.notifications.notify({ role: 'MOA', title: 'Quota letter unacknowledged', message: `${l.controlNo} (${l.regionId}) unacknowledged for ${Math.floor(days)} days` });
      }
    }

    for (const p of await this.purchaseOrders.find({ where: { status: In(['SENT', 'RECEIVED']) } })) {
      if (age(p.createdAt) >= 2) {
        await this.alerts.raise({
          severity: 'HIGH_ORANGE', title: `EABC has not acknowledged procurement request ${p.controlNo}`, category: 'Procurement', trigger: `Sent ${stamp(p.createdAt)}`,
          affectedArea: 'National procurement', actionRequired: 'Follow up with EABC; use fallback manual transmission if API failed', sourceType: 'PO', sourceId: p.id,
          dedupeKey: `PO-ACK-${p.id}`
        });
        summary.poEscalations++;
      }
    }

    const now = new Date();
    for (const a of await this.alerts.repo.find({ where: { resolved: false } })) {
      const remaining = this.alerts.hoursRemaining(a.slaDeadline);
      if (remaining !== null && remaining < 0 && !a.acknowledgedAt && ['CRITICAL_RED', 'HIGH_ORANGE'].includes(a.severity) && a.pmoNotificationStatus !== 'ESCALATED_TO_PMO') {
        await this.alerts.repo.update({ id: a.id }, { pmoNotificationStatus: 'ESCALATED_TO_PMO' });
        await this.notifications.notify({ role: 'PMO', title: `SLA breached: ${a.title}`, message: `${a.id} not acknowledged within SLA`, channels: ['IN_APP', 'EMAIL', 'SMS'] });
        summary.slaEscalations++;
      }
      if (a.status === 'SNOOZED' && a.snoozedUntil && new Date(a.snoozedUntil) <= now) {
        await this.alerts.repo.update({ id: a.id }, { status: 'OPEN', snoozedUntil: null });
        summary.unsnoozed++;
      }
    }

    const wf = await this.workflow.processDeadlines(now);
    summary.workflowReminders = wf.reminders;
    summary.workflowEscalations = wf.escalations;

    summary.outboxAckOverdue = await this.outbox.checkAckOverdue(now);

    // Phase 9: Downward allocation deadline reminders & escalations (REQ-1.4-007)
    const pendingAllocs = await this.quotaAllocations.find({ where: { approvalStatus: 'PENDING' } });
    const parentRoleMap: Record<string, string> = { REGION: 'MOA', ZONE: 'REGION', WOREDA: 'ZONE', KEBELE: 'WOREDA', PC: 'WOREDA' };
    for (const qa of pendingAllocs) {
      if (!qa.deadlineAt) continue;
      const msLeft = new Date(qa.deadlineAt).getTime() - now.getTime();
      if (msLeft > 0 && msLeft <= 86400000 && !qa.remindedAt) {
        await this.notifications.notify({
          role: qa.level === 'PC' ? 'KEBELE' : qa.level,
          unitId: qa.unitId ?? undefined,
          title: 'Reminder: quota allocation approval due within 24h',
          message: `${qa.recipientName} (${qa.season}) allocation awaits your electronic approval.`,
          channels: ['IN_APP', 'SMS']
        });
        await this.quotaAllocations.update({ id: qa.id }, { remindedAt: now });
        summary.allocationReminders++;
      } else if (msLeft <= 0 && !qa.escalatedAt) {
        const parentRole = parentRoleMap[qa.level] ?? 'REGION';
        await this.alerts.raise({
          severity: 'HIGH_ORANGE',
          title: `Quota allocation approval overdue: ${qa.recipientName}`,
          category: 'Pending Approvals',
          trigger: `Deadline ${stamp(qa.deadlineAt)} passed`,
          affectedArea: qa.recipientName,
          actionRequired: `Escalated to ${parentRole} level`,
          sourceType: 'QUOTA_ALLOCATION',
          sourceId: qa.id,
          dedupeKey: `QA-OVERDUE-${qa.id}`
        });
        await this.notifications.notify({
          role: parentRole,
          unitId: parentRole === 'REGION' ? qa.regionId : undefined,
          title: `Escalation: ${qa.recipientName} quota approval overdue`,
          message: `${qa.level} allocation ${qa.id} missed its approval deadline.`,
          channels: ['IN_APP', 'EMAIL']
        });
        await this.quotaAllocations.update({ id: qa.id }, { escalatedAt: now });
        summary.allocationEscalations++;
      }
    }

    // Phase 10: Integration feed staleness checks (REQ-INT-001..008)
    for (const feed of await this.integrationFeeds.find()) {
      if (!feed.lastSyncedAt) continue;
      const ageMin = (now.getTime() - new Date(feed.lastSyncedAt).getTime()) / 60000;
      if (ageMin > feed.slaMinutes) {
        if (feed.status !== 'STALE') {
          await this.integrationFeeds.update({ feedKey: feed.feedKey }, { status: 'STALE' });
        }
        await this.alerts.raise({
          severity: 'HIGH_ORANGE',
          title: `Integration feed stale: ${feed.label}`,
          category: 'Integration',
          trigger: `Last synced ${Math.round(ageMin)} min ago (SLA ${feed.slaMinutes} min)`,
          affectedArea: 'External Integrations',
          actionRequired: 'Check external adapter connectivity or trigger manual feed sync',
          sourceType: 'INTEGRATION',
          sourceId: feed.feedKey,
          dedupeKey: `STALE-FEED-${feed.feedKey}-${today}`
        });
        summary.staleFeeds++;
      }
    }

    summary.storageRetentionApplied = (await this.storage.applyPendingRetention()).applied;

    // Season deadline & expiry checks (alerts Admin/MoA to extend, hold, or close)
    const activeSeasons = (await this.seasons.list()).filter(s => s.status === 'OPEN' || s.isCurrent);
    for (const s of activeSeasons) {
      if (s.status !== 'OPEN') continue;
      const m = seasonMetrics(s, now);
      if (m.daysToDeadline < 0) {
        await this.alerts.raise({
          severity: 'HIGH_ORANGE',
          title: `Season collection deadline passed: ${s.name}`,
          category: 'Governance',
          trigger: `Collection deadline ${s.collectionDeadline} passed (${Math.abs(m.daysToDeadline)} day(s) overdue)`,
          affectedArea: 'National',
          actionRequired: 'Extend season dates, put the season on hold, or close and activate the next season in System Settings',
          sourceType: 'SEASON',
          sourceId: s.id,
          dedupeKey: `SEASON-DEADLINE-PASSED-${s.id}-${today}`
        });
        if (daily) {
          await this.notifications.notify({
            role: 'ADMIN',
            title: `Action needed: ${s.name} collection deadline passed`,
            message: `Collection closed on ${s.collectionDeadline}. Extend dates, hold, or switch season in Configurations > System Settings.`,
            channels: ['IN_APP']
          });
        }
        summary.seasonDeadlines++;
      } else if (m.daysToDeadline <= 7 && daily) {
        await this.alerts.raise({
          severity: 'MEDIUM_YELLOW',
          title: `${s.name} demand collection closes in ${m.daysToDeadline} day(s)`,
          category: 'Governance',
          trigger: `Collection deadline ${s.collectionDeadline}`,
          affectedArea: 'National',
          actionRequired: 'Review pending kebele/woreda demand packages or extend deadline if needed',
          sourceType: 'SEASON',
          sourceId: s.id,
          dedupeKey: `SEASON-DEADLINE-SOON-${s.id}-${today}`
        });
        summary.seasonDeadlines++;
      }
      if (m.daysToEnd < 0) {
        await this.alerts.raise({
          severity: 'HIGH_ORANGE',
          title: `Season end date passed while still OPEN: ${s.name}`,
          category: 'Governance',
          trigger: `Ended on ${s.endsOn}`,
          affectedArea: 'National',
          actionRequired: 'Close the season or activate the next planting season in System Settings',
          sourceType: 'SEASON',
          sourceId: s.id,
          dedupeKey: `SEASON-ENDED-${s.id}-${today}`
        });
        summary.seasonDeadlines++;
      }
    }

    await this.auth.purgeExpired();
    await this.settings.set('schedulerLastRun', { at: nowStamp(), date: today, summary }, 'scheduler');
    return summary;
  }
}
