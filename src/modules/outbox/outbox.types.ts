export const OUTBOX_CHANNELS = ['EMAIL', 'SMS', 'PUSH', 'WEBHOOK', 'EXTERNAL_API'] as const;
export type OutboxChannel = (typeof OUTBOX_CHANNELS)[number];

export const OUTBOX_STATUSES = ['PENDING', 'FAILED', 'SENT', 'ACKED', 'DEAD'] as const;
export type OutboxStatus = (typeof OUTBOX_STATUSES)[number];

export interface OutboxMessageInput {
  channel: OutboxChannel;
  payload: Record<string, unknown>;
  dedupeKey?: string | null;
  ackWithinHours?: number | null;
  maxAttempts?: number;
}

export interface DeliveryResult {
  providerRef?: string | null;
  acked?: boolean;
}

export interface ChannelAdapter {
  readonly channel: OutboxChannel;
  send(payload: Record<string, unknown>, messageId: string): Promise<DeliveryResult>;
}

export class OutboxProblem {
  constructor(
    readonly kind: 'DEAD' | 'ACK_OVERDUE',
    readonly channel: OutboxChannel,
    readonly messageId: string,
    readonly detail: string,
    readonly dedupeKey: string
  ) {}
}

/** A message reached its destination (status SENT, or ACKED when the receiver acknowledged at once). */
export class OutboxDelivered {
  constructor(
    readonly channel: OutboxChannel,
    readonly messageId: string,
    readonly payload: Record<string, unknown>,
    readonly acked: boolean
  ) {}
}

export const DEFAULT_MAX_ATTEMPTS = 8;
export const backoffMs = (attempts: number): number => Math.min(30_000 * 2 ** Math.max(attempts - 1, 0), 6 * 3_600_000);
