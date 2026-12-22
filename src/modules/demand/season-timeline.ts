import type { SeasonType } from '../seasons/season-calendar';

/**
 * Where "today" falls on a season's calendar, and what that means for applying fertilizer.
 *
 * The windows are days counted from the season start. They are working defaults for Ethiopian cropping seasons and
 * should be confirmed by an agronomist (see docs): basal fertilizer (NPSB, DAP, NPS, NPK-Zn) goes on at planting,
 * urea is top-dressed some weeks after.
 */
export const SEASON_WINDOWS: Record<SeasonType, { basal: [number, number]; topDress: [number, number] }> = {
  MEHER: { basal: [0, 45], topDress: [30, 80] }, // planting Jun - mid Jul, urea top-dress to mid Aug
  BELG: { basal: [0, 60], topDress: [40, 90] }, // planting Feb - Mar, top-dress to early May
  IRRIGATION: { basal: [0, 30], topDress: [25, 75] } // planting Nov, top-dress to mid Jan
};

export type SeasonPhase = 'UPCOMING' | 'BASAL_WINDOW' | 'TOP_DRESS_WINDOW' | 'WINDOW_CLOSED' | 'ENDED';
export type ProductTiming = 'APPLY_AT_PLANTING' | 'TOP_DRESS' | 'WINDOW_PASSED';

export interface SeasonRef {
  id: string;
  name: string;
  type: SeasonType;
  startsOn: string;
  endsOn: string;
  /** Season's own last application day; when missing the fixed day counts above apply. */
  applicationEndsOn?: string | null;
}

export interface SeasonTimeline {
  seasonId: string;
  seasonName: string;
  type: SeasonType;
  startsOn: string;
  endsOn: string;
  phase: SeasonPhase;
  /** Days since the season started (negative before it starts) */
  dayOfSeason: number;
  daysToEnd: number;
  /** ISO dates the windows close on */
  basalClosesOn: string;
  topDressClosesOn: string;
}

const DAY = 86_400_000;
const utcDay = (iso: string) => Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10));
const addDays = (iso: string, n: number) => new Date(utcDay(iso) + n * DAY).toISOString().slice(0, 10);
const today0 = (d: Date) => Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());

export function seasonTimeline(season: SeasonRef, today: Date): SeasonTimeline {
  const w = SEASON_WINDOWS[season.type];
  const day = Math.round((today0(today) - utcDay(season.startsOn)) / DAY);
  const daysToEnd = Math.round((utcDay(season.endsOn) - today0(today)) / DAY);
  // The season's own application end date wins; older seasons without it keep the fixed day counts.
  const applicationEndDay = season.applicationEndsOn
    ? Math.round((utcDay(season.applicationEndsOn) - utcDay(season.startsOn)) / DAY)
    : w.topDress[1];
  const basalEndDay = Math.min(w.basal[1], applicationEndDay);
  let phase: SeasonPhase;
  if (daysToEnd < 0) phase = 'ENDED';
  else if (day < 0) phase = 'UPCOMING';
  else if (day <= basalEndDay) phase = 'BASAL_WINDOW';
  else if (day <= applicationEndDay) phase = 'TOP_DRESS_WINDOW';
  else phase = 'WINDOW_CLOSED';
  return {
    seasonId: season.id,
    seasonName: season.name,
    type: season.type,
    startsOn: season.startsOn,
    endsOn: season.endsOn,
    phase,
    dayOfSeason: day,
    daysToEnd,
    basalClosesOn: addDays(season.startsOn, basalEndDay),
    topDressClosesOn: addDays(season.startsOn, applicationEndDay)
  };
}

/** Urea is a top-dressing product; everything else here is applied at planting. */
export function timingFor(t: SeasonTimeline | null, fertilizerType: string): ProductTiming | undefined {
  if (!t) return undefined;
  const closed = t.phase === 'WINDOW_CLOSED' || t.phase === 'ENDED';
  if (fertilizerType === 'UREA') return closed ? 'WINDOW_PASSED' : 'TOP_DRESS';
  return closed || t.phase === 'TOP_DRESS_WINDOW' ? 'WINDOW_PASSED' : 'APPLY_AT_PLANTING';
}

export function timelineAdvisories(t: SeasonTimeline | null): string[] {
  if (!t) return [];
  const name = t.seasonName;
  switch (t.phase) {
    case 'UPCOMING':
      return [`${name} starts on ${t.startsOn}: order now, apply NPSB at planting and top-dress urea ${SEASON_WINDOWS[t.type].topDress[0]}+ days after the season starts.`];
    case 'BASAL_WINDOW':
      return [`${name} day ${t.dayOfSeason}: NPSB (basal) is due at planting until ${t.basalClosesOn}; top-dress urea until ${t.topDressClosesOn}.`];
    case 'TOP_DRESS_WINDOW':
      return [`${name} day ${t.dayOfSeason}: the basal window closed on ${t.basalClosesOn}. Only urea top-dressing (until ${t.topDressClosesOn}) is still useful this season.`];
    case 'WINDOW_CLOSED':
      return [`${name}: the fertilizer application window closed on ${t.topDressClosesOn} (day ${t.dayOfSeason}). Quantities shown are the full-season recommendation; applying now will give little benefit.`];
    case 'ENDED':
      return [`${name} ended on ${t.endsOn}: the quantities shown are for reference only.`];
  }
}
