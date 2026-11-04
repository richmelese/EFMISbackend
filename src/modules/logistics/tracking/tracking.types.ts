export type PositionSource = 'TRACCAR_WEBHOOK' | 'TRACCAR_POLL' | 'PARTNER_FEED' | 'SIMULATOR' | 'MANUAL';

export interface NormalizedPosition {
  provider?: string;
  providerDeviceId?: string | null;
  truckId?: string | null;
  providerPositionId?: string | null;
  latitude: number;
  longitude: number;
  speedKmh?: number | null;
  heading?: number | null;
  recordedAt: Date;
  attributes?: Record<string, unknown> | null;
}

export type IngestStatus = 'ACCEPTED' | 'DUPLICATE' | 'OUT_OF_ORDER' | 'REJECTED';

export interface IngestResult {
  status: IngestStatus;
  reason?: string;
  truckId?: string;
  locationId?: string;
}

export const TRACKING_POSITION_JOB = 'position';

export interface PositionProcessedEvent {
  truckId: string;
  deviceId: string | null;
  tripId: string | null;
  locationId: string;
  latitude: number;
  longitude: number;
  speedKmh: number | null;
  heading: number | null;
  recordedAt: string;
}
