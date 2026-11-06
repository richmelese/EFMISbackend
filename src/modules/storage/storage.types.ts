export const STORAGE_BUCKETS = ['FARMER_DOCUMENTS', 'DRIVER_DOCUMENTS', 'DELIVERY_PROOFS', 'REGIONAL_DOCUMENTS'] as const;
export type StorageBucket = (typeof STORAGE_BUCKETS)[number];

export interface StoredObject {
  bucket: StorageBucket;
  key: string;
  versionId: string | null;
  sizeBytes: number;
  sha256: string;
  mimeType: string;
}

const SEGMENT = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

export function objectKey(...parts: string[]): string {
  if (!parts.length) throw new Error('objectKey needs at least one part');
  for (const p of parts) {
    if (!SEGMENT.test(p) || p.includes('..')) throw new Error(`Invalid object key segment "${p}"`);
  }
  return parts.join('/');
}

const YEAR_MS = 365.25 * 24 * 3600 * 1000;

export function retentionUntil(bucket: StorageBucket, from: Date, documentExpiresAt?: string | Date | null): Date {
  if (bucket === 'FARMER_DOCUMENTS') return new Date(from.getTime() + 10 * YEAR_MS);
  if (bucket === 'DRIVER_DOCUMENTS' && documentExpiresAt) {
    const exp = new Date(documentExpiresAt);
    if (!Number.isNaN(exp.getTime())) return new Date(Math.max(exp.getTime(), from.getTime()) + 2 * YEAR_MS);
  }
  return new Date(from.getTime() + 7 * YEAR_MS);
}
