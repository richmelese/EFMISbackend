import { Injectable } from '@nestjs/common';
import { AccessToken } from 'livekit-server-sdk';
import { Errors } from '../../common/utils/errors';

export interface RoomTokenOptions {
  roomName: string;
  identity: string;
  name: string;
  metadata?: Record<string, unknown>;
  isAdmin?: boolean;
}

/** Issues LiveKit room tokens. Shared by Quota negotiation room and (later) FTWG consensus room. */
@Injectable()
export class LiveKitService {
  private get url() { return process.env.LIVEKIT_URL; }
  private get apiKey() { return process.env.LIVEKIT_API_KEY; }
  private get apiSecret() { return process.env.LIVEKIT_API_SECRET; }

  isConfigured(): boolean {
    return Boolean(this.url && this.apiKey && this.apiSecret);
  }

  async createRoomToken(opts: RoomTokenOptions) {
    if (!this.isConfigured()) throw Errors.conflict('LiveKit is not configured on this server');
    const at = new AccessToken(this.apiKey!, this.apiSecret!, {
      identity: opts.identity,
      name: opts.name,
      metadata: JSON.stringify(opts.metadata ?? {}),
      ttl: '4h'
    });
    at.addGrant({
      roomJoin: true,
      room: opts.roomName,
      canPublish: true,
      canSubscribe: true,
      canPublishData: true,
      roomAdmin: Boolean(opts.isAdmin)
    });
    return { token: await at.toJwt(), url: this.url!, roomName: opts.roomName };
  }
}
