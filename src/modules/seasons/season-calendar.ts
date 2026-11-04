export const SEASON_TYPES = ['MEHER', 'BELG', 'IRRIGATION'] as const;
export type SeasonType = (typeof SEASON_TYPES)[number];

export const SEASON_STATUSES = ['PLANNING', 'OPEN', 'CLOSED'] as const;
export type SeasonStatus = (typeof SEASON_STATUSES)[number];

export interface SeasonSeed {
  id: string;
  name: string;
  type: SeasonType;
  year: number;
  startsOn: string;
  endsOn: string;
  collectionDeadline: string;
}

const CALENDAR: Record<SeasonType, { starts: string; ends: [number, string] }> = {
  MEHER: { starts: '06-01', ends: [0, '12-31'] },
  BELG: { starts: '02-01', ends: [0, '05-31'] },
  IRRIGATION: { starts: '11-01', ends: [1, '04-30'] }
};

export function seasonFromName(name: string): SeasonSeed | null {
  const m = /^\s*(meher|belg|irrigation)\s+(\d{4})(?:\s*[-/]\s*\d{2,4})?\s*$/i.exec(name || '');
  if (!m) return null;
  const type = m[1].toUpperCase() as SeasonType;
  const year = Number(m[2]);
  const c = CALENDAR[type];
  return {
    id: `${type}-${year}`,
    name: name.trim(),
    type,
    year,
    startsOn: `${year}-${c.starts}`,
    endsOn: `${year + c.ends[0]}-${c.ends[1]}`,
    collectionDeadline: `${year + c.ends[0]}-${c.ends[1]}`
  };
}

export function seasonStatusRelativeTo(s: SeasonSeed, current: SeasonSeed | null): SeasonStatus {
  if (!current || s.id === current.id) return 'OPEN';
  return s.startsOn > current.startsOn ? 'PLANNING' : 'CLOSED';
}
