import { Logger } from '@nestjs/common';
import { ChannelAdapter, DeliveryResult, OutboxChannel } from '../outbox.types';

export class MoaDeliveryAdapter implements ChannelAdapter {
  readonly channel: OutboxChannel = 'EXTERNAL_API';
  private readonly logger = new Logger('MoaDeliveryAdapter');

  async send(payload: Record<string, unknown>, messageId: string): Promise<DeliveryResult> {
    const destination = String(payload.destination ?? '');
    this.logger.log(`[MoaDeliveryAdapter] Delivering message ${messageId} to ${destination}`);

    if (payload.simulateFailure === true) {
      throw new Error(`MoA national gateway unreachable for destination ${destination}`);
    }

    const providerRef = `MOA-GW-${messageId}`;
    return {
      providerRef,
      acked: false
    };
  }
}

