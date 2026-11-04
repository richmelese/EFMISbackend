import { Permission } from '../../common/constants/permissions';

export type WorkflowAssign = 'SAME' | 'PARENT' | 'ORIGIN';

export interface WorkflowTransition {
  action: string;

  from: readonly string[];
  to: string;

  permission: Permission;

  signature?: boolean;

  commentsRequired?: boolean;
  assign?: WorkflowAssign;
  reopens?: boolean;
}

export interface WorkflowDefinition {
  name: string;
  shape: 'RECORD' | 'UNIT_SEASON';

  entityType?: string;
  initialStatus: string;

  terminal: readonly string[];
  transitions: readonly WorkflowTransition[];

  deadlineHours?: Readonly<Record<string, number>>;

  escalation?: { everyHours: number; maxLevel: number };

  notifyChannels?: readonly WorkflowNotifyChannel[];
}

export type WorkflowNotifyChannel = 'IN_APP' | 'EMAIL' | 'SMS' | 'PUSH';
export const DEFAULT_NOTIFY_CHANNELS: readonly WorkflowNotifyChannel[] = ['IN_APP', 'EMAIL'];

export class WorkflowAdvanced {
  constructor(
    readonly caseId: string,
    readonly definition: string,
    readonly entityType: string,
    readonly entityId: string,
    readonly action: string,
    readonly fromStatus: string,
    readonly toStatus: string,
    readonly assigneeUnitId: string,
    readonly actorId: string,
    readonly closed: boolean
  ) {}
}

export class WorkflowReminded {
  constructor(
    readonly caseId: string,
    readonly definition: string,
    readonly entityType: string,
    readonly entityId: string,
    readonly status: string,
    readonly assigneeUnitId: string
  ) {}
}

export class WorkflowEscalated {
  constructor(
    readonly caseId: string,
    readonly definition: string,
    readonly escalationLevel: number,
    readonly notifiedUnitId: string
  ) {}
}

export function validateDefinition(def: WorkflowDefinition): void {
  const fail = (msg: string) => {
    throw new Error(`Workflow ${def.name}: ${msg}`);
  };
  if (!/^[A-Z][A-Z0-9_]{2,39}$/.test(def.name)) fail('name must be an UPPER_SNAKE code (3-40 chars)');
  if (def.shape === 'RECORD' && !def.entityType) fail('RECORD workflows need an entityType');
  const statuses = new Set([def.initialStatus, ...def.terminal, ...def.transitions.flatMap((t) => [...t.from, t.to])]);
  if (def.terminal.includes(def.initialStatus)) fail('the initial status cannot be terminal');
  const seen = new Set<string>();
  for (const t of def.transitions) {
    if (!t.from.length) fail(`${t.action} has no from-status`);
    for (const f of t.from) {
      if (def.terminal.includes(f) && !t.reopens) fail(`${t.action} leaves terminal status ${f}`);
      const key = `${f}:${t.action}`;
      if (seen.has(key)) fail(`${t.action} is defined twice from ${f}`);
      seen.add(key);
    }
  }
  const reachable = new Set([def.initialStatus]);
  for (let grew = true; grew;) {
    grew = false;
    for (const t of def.transitions) {
      if (t.from.some((f) => reachable.has(f)) && !reachable.has(t.to)) {
        reachable.add(t.to);
        grew = true;
      }
    }
  }
  for (const s of statuses) if (!reachable.has(s)) fail(`status ${s} is unreachable`);
  for (const s of Object.keys(def.deadlineHours ?? {})) if (!statuses.has(s)) fail(`deadline for unknown status ${s}`);
}

export const transitionFor = (def: WorkflowDefinition, status: string, action: string): WorkflowTransition | undefined =>
  def.transitions.find((t) => t.action === action && t.from.includes(status));
