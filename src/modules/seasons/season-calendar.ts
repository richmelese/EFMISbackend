export const SEASON_TYPES = ['MEHER', 'BELG', 'IRRIGATION'] as const;
export type SeasonType = (typeof SEASON_TYPES)[number];

export const SEASON_STATUSES = ['PLANNING', 'OPEN', 'ON_HOLD', 'CLOSED'] as const;
export type SeasonStatus = (typeof SEASON_STATUSES)[number];

export type SeasonPhase = 'UPCOMING' | 'BASAL_WINDOW' | 'TOP_DRESS_WINDOW' | 'WINDOW_CLOSED' | 'ENDED';

const DAY_MS = 86_400_000;
const utcDay = (iso: string) => Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10));
const todayUtc = (d: Date) => Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());

const WINDOWS: Record<SeasonType, { basalEnd: number; topDressEnd: number }> = {
  MEHER: { basalEnd: 45, topDressEnd: 80 },
  BELG: { basalEnd: 60, topDressEnd: 90 },
  IRRIGATION: { basalEnd: 30, topDressEnd: 75 }
};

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

export function defaultSeasonName(type: SeasonType, year: number): string {
  if (type === 'MEHER') return `Meher ${year}`;
  if (type === 'BELG') return `Belg ${year}`;
  const nextShort = String(year + 1).slice(-2);
  return `Irrigation ${year}-${nextShort}`;
}

export function seasonSeedFor(type: SeasonType, year: number, customName?: string): SeasonSeed {
  const c = CALENDAR[type];
  return {
    id: `${type}-${year}`,
    name: (customName || defaultSeasonName(type, year)).trim(),
    type,
    year,
    startsOn: `${year}-${c.starts}`,
    endsOn: `${year + c.ends[0]}-${c.ends[1]}`,
    collectionDeadline: `${year + c.ends[0]}-${c.ends[1]}`
  };
}

export function seasonFromName(name: string): SeasonSeed | null {
  const m = /^\s*(meher|belg|irrigation)\s+(\d{4})(?:\s*[-/]\s*\d{2,4})?\s*$/i.exec(name || '');
  if (!m) return null;
  const type = m[1].toUpperCase() as SeasonType;
  const year = Number(m[2]);
  return seasonSeedFor(type, year, name.trim());
}

export function seasonStatusRelativeTo(s: SeasonSeed, current: SeasonSeed | null): SeasonStatus {
  if (!current || s.id === current.id) return 'OPEN';
  return s.startsOn > current.startsOn ? 'PLANNING' : 'CLOSED';
}

export function seasonMetrics(
  s: { type: SeasonType; startsOn: string; endsOn: string; collectionDeadline: string },
  now = new Date()
): { dayOfSeason: number; daysToDeadline: number; daysToEnd: number; phase: SeasonPhase } {
  const t = todayUtc(now);
  const dayOfSeason = Math.round((t - utcDay(s.startsOn)) / DAY_MS);
  const daysToDeadline = Math.round((utcDay(s.collectionDeadline) - t) / DAY_MS);
  const daysToEnd = Math.round((utcDay(s.endsOn) - t) / DAY_MS);
  const w = WINDOWS[s.type] ?? WINDOWS.MEHER;
  let phase: SeasonPhase;
  if (daysToEnd < 0) phase = 'ENDED';
  else if (dayOfSeason < 0) phase = 'UPCOMING';
  else if (dayOfSeason <= w.basalEnd) phase = 'BASAL_WINDOW';
  else if (dayOfSeason <= w.topDressEnd) phase = 'TOP_DRESS_WINDOW';
  else phase = 'WINDOW_CLOSED';
  return { dayOfSeason, daysToDeadline, daysToEnd, phase };
}
