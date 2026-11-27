/** Rainfall outlook for a cropping season: the forecast total against what is normal for the same dates. */

export interface SeasonRainfall {
  /** Mean of the forecast members' season totals, mm */
  forecastMm: number;
  normalMm: number;
  /** (forecast - normal) / normal, in % */
  anomalyPct: number;
  /** Share of forecast members at least 15% / 30% below normal (0..1) */
  drier15: number;
  drier30: number;
  members: number;
  droughtRisk: 'LOW' | 'MODERATE' | 'HIGH' | 'SEVERE';
  floodRisk: 'LOW' | 'MODERATE' | 'HIGH';
}

/** Below this, the dates are a dry spell and a percentage against "normal" means nothing. */
export const MIN_NORMAL_MM = 20;

/**
 * Turns the members' season totals into a risk level. A level needs the average AND most members to agree,
 * because a seasonal forecast is uncertain: one wet or dry member must not cut anyone's fertilizer.
 */
export function assessSeasonRainfall(memberTotals: number[], normalMm: number): SeasonRainfall | null {
  if (!memberTotals.length || !(normalMm >= MIN_NORMAL_MM)) return null;
  const mean = memberTotals.reduce((a, b) => a + b, 0) / memberTotals.length;
  const anomalyPct = Math.round(((mean - normalMm) / normalMm) * 100);
  const share = (limit: number) => memberTotals.filter((m) => (m - normalMm) / normalMm <= limit).length / memberTotals.length;
  const drier15 = share(-0.15);
  const drier30 = share(-0.3);
  const droughtRisk = anomalyPct <= -30 && drier30 >= 0.5 ? 'SEVERE' : anomalyPct <= -15 && drier15 >= 0.6 ? 'HIGH' : anomalyPct <= -5 ? 'MODERATE' : 'LOW';
  const floodRisk = anomalyPct >= 30 ? 'HIGH' : anomalyPct >= 15 ? 'MODERATE' : 'LOW';
  return { forecastMm: Math.round(mean), normalMm: Math.round(normalMm), anomalyPct, drier15, drier30, members: memberTotals.length, droughtRisk, floodRisk };
}

const DAY = 86_400_000;
const utc = (iso: string) => Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10));
export const isoDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/** The part of the season still ahead: from today (or the start) to the end. Null when the season is over. */
export function remainingWindow(startsOn: string, endsOn: string, today: Date): { from: string; to: string; days: number } | null {
  const todayMs = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate());
  const from = Math.max(todayMs, utc(startsOn));
  const to = utc(endsOn);
  if (to < from) return null;
  return { from: isoDay(from), to: isoDay(to), days: Math.round((to - from) / DAY) + 1 };
}

/** The same calendar dates `years` earlier. */
export function shiftYears(iso: string, years: number): string {
  const d = new Date(utc(iso));
  d.setUTCFullYear(d.getUTCFullYear() - years);
  return isoDay(d.getTime());
}

/** Sum of the daily values whose date lies in [from, to]; null when too many days are missing. */
export function windowTotal(times: string[], values: Array<number | null>, from: string, to: string): number | null {
  let total = 0;
  let seen = 0;
  let missing = 0;
  for (let i = 0; i < times.length; i++) {
    if (times[i] < from || times[i] > to) continue;
    seen++;
    const v = values[i];
    if (v === null || v === undefined || !Number.isFinite(v)) missing++;
    else total += v;
  }
  return seen === 0 || missing / seen > 0.1 ? null : total;
}
