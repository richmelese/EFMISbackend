import { Injectable, OnModuleInit } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import { AuthUser, RequestContext } from '../../common/types/auth-user';
import { Errors } from '../../common/utils/errors';
import { stamp } from '../../common/utils/helpers';
import { isNational } from '../../common/utils/scope';
import { AdminUnitsService } from '../admin-units/admin-units.service';
import { AuditService } from '../audit/audit.service';
import { OutboxService } from '../outbox/outbox.service';
import { OutboxDelivered, OutboxProblem } from '../outbox/outbox.types';
import { DomainEvents } from '../../common/events';
import { RegionalSubmission } from './entities/regional-submission.entity';
import { RegionalService } from './regional.service';

/** Statuses MoA sees: from the moment the Bureau Head signed. Drafts and returned versions stay in the region. */
export const INBOX_STATUSES = ['SUBMITTED', 'RECEIVED', 'ACKNOWLEDGED', 'DELIVERY_FAILED'] as const;

/** What MoA and the region see after signing: the MoA inbox and the downloadable submission package. */
@Injectable()
export class RegionalTrackingService implements OnModuleInit {
  constructor(
    @InjectRepository(RegionalSubmission) private readonly submissions: Repository<RegionalSubmission>,
    private readonly regional: RegionalService,
    private readonly adminUnits: AdminUnitsService,
    private readonly outbox: OutboxService,
    private readonly audit: AuditService,
    private readonly events: DomainEvents
  ) {}

  /** The outbox reports what happened to the delivery to MoA: reached it (RECEIVED) or gave up (DELIVERY_FAILED). */
  onModuleInit() {
    this.events.subscribe(OutboxDelivered, (e) => this.onDelivered(e));
    this.events.subscribe(OutboxProblem, (p) => (p.kind === 'DEAD' && p.channel === 'EXTERNAL_API' ? this.onGaveUp(p.messageId) : undefined));
  }

  private async onDelivered(e: OutboxDelivered) {
    const sid = e.channel === 'EXTERNAL_API' ? (e.payload.submissionId as string | undefined) : undefined;
    if (!sid) return;
    await this.submissions.update({ id: sid, status: 'SUBMITTED' }, { status: e.acked ? 'ACKNOWLEDGED' : 'RECEIVED', receivedAt: new Date(), ...(e.acked ? { acknowledgedAt: new Date() } : {}) });
  }

  private async onGaveUp(messageId: string) {
    const sid = (await this.outbox.messageById(messageId))?.payload.submissionId as string | undefined;
    if (sid) await this.submissions.update({ id: sid, status: 'SUBMITTED' }, { status: 'DELIVERY_FAILED' });
  }

  /** Regional submissions sent to MoA, newest first (national users only). */
  async inbox(user: AuthUser, status?: string) {
    if (!isNational(user)) throw Errors.outOfScope('MoA inbox');
    const statuses = status && (INBOX_STATUSES as readonly string[]).includes(status) ? [status] : [...INBOX_STATUSES];
    const rows = await this.submissions.find({ where: { status: In(statuses as any) }, order: { createdAt: 'DESC' }, take: 200 });
    const regions = new Map((await this.adminUnits.byIds([...new Set(rows.map((r) => r.regionId))])).map((r) => [r.id, r.name]));
    const deadlines = await this.outbox.ackDeadlines(rows.map((s) => s.outboxMessageId).filter((m): m is string => !!m));
    return rows.map((s) => ({
      id: s.id,
      regionId: s.regionId,
      regionName: regions.get(s.regionId) ?? s.regionId,
      seasonId: s.seasonId,
      version: s.version,
      status: s.status,
      receiptNo: s.receiptNo,
      grossDemandMT: s.payload?.summary?.grossDemandMT ?? 0,
      receivedAt: stamp(s.receivedAt),
      ackDueAt: s.outboxMessageId ? stamp(deadlines.get(s.outboxMessageId) ?? null) : null,
      acknowledgedAt: stamp(s.acknowledgedAt)
    }));
  }

  /** The frozen submission package (manual fallback); every download is audited. */
  async download(regionId: string, sid: string, user: AuthUser, ctx: RequestContext) {
    const region = await this.regional.regionRow(regionId, user);
    const sub = await this.submissions.findOne({ where: { id: sid, regionId: region.id } });
    if (!sub) throw Errors.notFound('Regional submission');
    await this.audit.record(user, 'REGIONAL_SUBMISSION_DOWNLOADED', sub.id, { version: sub.version, sha256: sub.payloadHash }, ctx);
    return {
      fileName: `efmis-${sub.receiptNo}.json`,
      body: { schemaVersion: 1, receiptNo: sub.receiptNo, status: sub.status, payloadHash: sub.payloadHash, signedBy: sub.submittedBy, payload: sub.payload, dataQuality: sub.dataQuality }
    };
  }
}
