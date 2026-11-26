import { Injectable, MessageEvent, OnModuleInit } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Observable, Subject } from 'rxjs';
import { filter, map } from 'rxjs/operators';
import { EntityManager, Repository } from 'typeorm';
import { Alert } from './entities/alert.entity';
import { AlertSeverity, RULES } from '../../common/constants/rules';
import { nowStamp, stamp } from '../../common/utils/helpers';
import { NotificationsService } from '../notifications/notifications.service';
import { DomainEvents } from '../../common/events';
import { OutboxProblem } from '../outbox/outbox.types';
import { AdminUnitsService } from '../admin-units/admin-units.service';
import { AuthUser } from '../../common/types/auth-user';
import { Errors } from '../../common/utils/errors';
import { isNational, visibleRows } from '../../common/utils/scope';
import { AREA_SOURCE_TYPES } from './alert-units';

const PMO_STATUS: Record<string, string> = { CRITICAL_RED: 'ESCALATED_TO_PMO', HIGH_ORANGE: 'NOTIFIED_MOA', MEDIUM_YELLOW: 'NORMAL', LOW_BLUE: 'NORMAL' };

export interface RaiseAlertInput {
  severity: AlertSeverity;
  title: string;
  category: string;
  trigger?: string | null;
  affectedArea?: string | null;
  actionRequired?: string | null;
  sourceType?: string | null;
  sourceId?: string | null;
  dedupeKey?: string | null;
  unitId?: string | null;
  slaHours?: number;
  notifyRoles?: string[];
}

const LOGISTICS_CATEGORIES = ['Logistics', 'Logistics Delays', 'Logistics & Warehousing', 'Fleet & GPS', 'Driver Compliance', 'Inventory', 'Theft/Diversion Risk'];

@Injectable()
export class AlertsService implements OnModuleInit {
  private readonly stream$ = new Subject<{ unitId: string | null; payload: any }>();

  constructor(
    @InjectRepository(Alert) readonly repo: Repository<Alert>,
    private readonly notifications: NotificationsService,
    private readonly events: DomainEvents,
    private readonly units: AdminUnitsService
  ) {}

  async visibleTo<T extends { unitId: string | null }>(user: AuthUser, rows: T[]): Promise<T[]> {
    if (isNational(user)) return rows;
    const paths = new Map<string, string | null>();
    for (const id of new Set(rows.map(r => r.unitId).filter((u): u is string => !!u))) paths.set(id, await this.units.pathOf(id));
    return visibleRows(user, rows, r => (r.unitId ? { path: paths.get(r.unitId) ?? null } : null));
  }

  async assertVisible(user: AuthUser, alert: { unitId: string | null }): Promise<void> {
    if (!(await this.visibleTo(user, [alert])).length) throw Errors.outOfScope('alert');
  }

  onModuleInit() {
    this.events.subscribe(OutboxProblem, (p, m) =>
      this.raise({
        severity: p.kind === 'DEAD' ? 'HIGH_ORANGE' : 'MEDIUM_YELLOW', category: 'Integration', affectedArea: 'Messaging',
        title: p.kind === 'DEAD' ? `Outgoing ${p.channel} messages are failing` : `${p.channel} messages not acknowledged by the receiver`,
        trigger: p.detail, sourceType: 'OUTBOX', sourceId: p.messageId, dedupeKey: p.dedupeKey,
        actionRequired: p.kind === 'DEAD'
          ? 'Check the provider configuration; failed messages stay in outbox_messages (status DEAD)'
          : 'Confirm receipt with the receiving system or resend'
      }, m).then(() => undefined)
    );
  }

  hoursRemaining(deadline: Date | null): number | null {
    if (!deadline) return null;
    return Math.round(((new Date(deadline).getTime() - Date.now()) / 36e5) * 10) / 10;
  }

  toFrontend(r: Alert) {
    const remaining = this.hoursRemaining(r.slaDeadline);
    return {
      id: r.id,
      severity: r.severity,
      title: r.title,
      category: r.category,
      trigger: r.triggerText,
      affectedArea: r.affectedArea,
      unitId: r.unitId,
      slaHoursRemaining: remaining === null ? null : Math.max(remaining, 0),
      slaBreached: remaining !== null && remaining < 0 && !r.resolved,
      pmoNotificationStatus: r.pmoNotificationStatus,
      actionRequired: r.actionRequired,
      timestamp: r.timestamp,
      resolved: r.resolved,
      status: r.status,
      assignedTo: r.assignedTo,
      acknowledgedBy: r.acknowledgedBy,
      acknowledgedAt: stamp(r.acknowledgedAt),
      resolvedBy: r.resolvedBy,
      resolvedAt: stamp(r.resolvedAt),
      resolutionNotes: r.resolutionNotes,
      snoozedUntil: stamp(r.snoozedUntil),
      sourceType: r.sourceType,
      sourceId: r.sourceId
    };
  }

  private async nextId(manager?: EntityManager): Promise<string> {
    const [{ n }] = await (manager ?? this.repo.manager).query(`SELECT nextval('alert_seq') AS n`);
    return `ALT-${new Date().getFullYear()}-${String(n).padStart(4, '0')}`;
  }

  async raise(input: RaiseAlertInput, manager?: EntityManager) {
    const repo = manager ? manager.getRepository(Alert) : this.repo;
    if (input.dedupeKey) {
      const existing = await repo.findOne({ where: { dedupeKey: input.dedupeKey } });
      if (existing) return { ...this.toFrontend(existing), created: false };
    }
    const hours = input.slaHours ?? RULES.alertSlaHours[input.severity];
    const candidate = input.unitId ?? (input.sourceType && AREA_SOURCE_TYPES.includes(input.sourceType) ? input.sourceId : null);
    const unitId = candidate && (await this.units.findById(candidate, manager)) ? candidate : null;
    const now = new Date();
    const alert = repo.create({
      id: await this.nextId(manager),
      severity: input.severity,
      title: input.title,
      category: input.category,
      triggerText: input.trigger ?? null,
      affectedArea: input.affectedArea ?? null,
      slaDeadline: new Date(now.getTime() + hours * 36e5),
      pmoNotificationStatus: PMO_STATUS[input.severity],
      actionRequired: input.actionRequired ?? null,
      timestamp: nowStamp(now).slice(0, 16),
      sourceType: input.sourceType ?? null,
      sourceId: input.sourceId ?? null,
      dedupeKey: input.dedupeKey ?? null,
      unitId
    });
    await repo.save(alert);
    const channels: Array<'IN_APP' | 'EMAIL' | 'SMS' | 'PUSH'> =
      input.severity === 'CRITICAL_RED' ? ['IN_APP', 'EMAIL', 'SMS', 'PUSH'] : input.severity === 'HIGH_ORANGE' ? ['IN_APP', 'EMAIL'] : ['IN_APP'];
    const logistics = LOGISTICS_CATEGORIES.includes(input.category);
    const roles = input.notifyRoles ?? (logistics
      ? (input.severity === 'CRITICAL_RED' ? ['LOGISTICS_MANAGER', 'DISPATCHER', 'PMO'] : ['LOGISTICS_MANAGER', 'DISPATCHER'])
      : (input.severity === 'CRITICAL_RED' ? ['PMO', 'MOA'] : ['MOA']));
    for (const role of roles) {
      await this.notifications.notify({ role, title: `[${input.severity}] ${input.title}`, message: input.trigger || input.title, link: `/alerts/${alert.id}`, channels }, manager);
    }
    const dto = this.toFrontend(alert);
    this.stream$.next({ unitId, payload: { ...dto, created: true } });
    return { ...dto, created: true };
  }

  observe(user: AuthUser): Observable<MessageEvent> {
    return this.stream$.asObservable().pipe(
      filter(evt => isNational(user) || !evt.unitId || evt.unitId === user.adminUnitId || evt.unitId === user.regionId),
      map(evt => ({ data: evt.payload }) as MessageEvent)
    );
  }
}
