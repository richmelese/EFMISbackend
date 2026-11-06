import { round } from '../../common/utils/helpers';

export interface ZonePayload {
  zoneId: string;
  zoneName: string;
  totalQtl: number;
  lines?: Record<string, number>;
}

export interface TypeDiff {
  fertilizerType: string;
  from: number;
  to: number;
  delta: number;
}

export interface ZoneDiff {
  zoneId: string;
  zoneName: string;
  change: 'ADDED' | 'REMOVED' | 'CHANGED' | 'SAME';
  fromQtl: number;
  toQtl: number;
  deltaQtl: number;
  byType: TypeDiff[];
}

/** Compares two submission payloads zone by zone and fertilizer type (REQ-1.2-007 version comparison). */
export function diffZones(from: ZonePayload[] = [], to: ZonePayload[] = []): ZoneDiff[] {
  const a = new Map(from.map(z => [z.zoneId, z]));
  const b = new Map(to.map(z => [z.zoneId, z]));
  return [...new Set([...a.keys(), ...b.keys()])].map(id => {
    const x = a.get(id);
    const y = b.get(id);
    const types = [...new Set([...Object.keys(x?.lines ?? {}), ...Object.keys(y?.lines ?? {})])].sort();
    const byType = types
      .map(t => ({ fertilizerType: t, from: x?.lines?.[t] ?? 0, to: y?.lines?.[t] ?? 0, delta: round((y?.lines?.[t] ?? 0) - (x?.lines?.[t] ?? 0), 2) }))
      .filter(d => d.delta !== 0);
    const fromQtl = x?.totalQtl ?? 0;
    const toQtl = y?.totalQtl ?? 0;
    const change: ZoneDiff['change'] = !x ? 'ADDED' : !y ? 'REMOVED' : byType.length || fromQtl !== toQtl ? 'CHANGED' : 'SAME';
    return { zoneId: id, zoneName: (y ?? x)!.zoneName, change, fromQtl, toQtl, deltaQtl: round(toQtl - fromQtl, 2), byType };
  }).sort((p, q) => p.zoneName.localeCompare(q.zoneName));
}
