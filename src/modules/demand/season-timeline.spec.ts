import { SeasonRef, seasonTimeline, timelineAdvisories, timingFor } from './season-timeline';

const meher: SeasonRef = { id: 'MEHER-2026', name: 'Meher 2026', type: 'MEHER', startsOn: '2026-06-01', endsOn: '2026-12-31' };
const on = (iso: string) => new Date(`${iso}T09:30:00Z`);

describe('seasonTimeline', () => {
  it.each([
    ['2026-05-20', 'UPCOMING', -12],
    ['2026-06-01', 'BASAL_WINDOW', 0],
    ['2026-07-16', 'BASAL_WINDOW', 45],
    ['2026-07-17', 'TOP_DRESS_WINDOW', 46],
    ['2026-08-19', 'TOP_DRESS_WINDOW', 79],
    ['2026-08-21', 'WINDOW_CLOSED', 81],
    ['2026-12-31', 'WINDOW_CLOSED', 213],
    ['2027-01-02', 'ENDED', 215]
  ] as const)('%s is %s', (date, phase, day) => {
    const t = seasonTimeline(meher, on(date));
    expect(t.phase).toBe(phase);
    expect(t.dayOfSeason).toBe(day);
  });

  it('gives the dates the windows close on', () => {
    const t = seasonTimeline(meher, on('2026-06-10'));
    expect(t.basalClosesOn).toBe('2026-07-16');
    expect(t.topDressClosesOn).toBe('2026-08-20');
  });

  it('follows the season type: the irrigation season starts in November and closes sooner', () => {
    const irrigation: SeasonRef = { id: 'IRRIGATION-2026', name: 'Irrigation 2026-27', type: 'IRRIGATION', startsOn: '2026-11-01', endsOn: '2027-04-30' };
    expect(seasonTimeline(irrigation, on('2026-11-08')).phase).toBe('BASAL_WINDOW');
    expect(seasonTimeline(irrigation, on('2026-12-10')).phase).toBe('TOP_DRESS_WINDOW');
    expect(seasonTimeline(irrigation, on('2027-01-20')).phase).toBe('WINDOW_CLOSED');
  });

  it('says which products still make sense: basal products only early, urea until the top-dress window closes', () => {
    const at = (d: string) => seasonTimeline(meher, on(d));
    expect(timingFor(at('2026-06-10'), 'NPS_B')).toBe('APPLY_AT_PLANTING');
    expect(timingFor(at('2026-06-10'), 'UREA')).toBe('TOP_DRESS');
    expect(timingFor(at('2026-08-01'), 'NPS_B')).toBe('WINDOW_PASSED');
    expect(timingFor(at('2026-08-01'), 'UREA')).toBe('TOP_DRESS');
    expect(timingFor(at('2026-11-08'), 'UREA')).toBe('WINDOW_PASSED');
    expect(timingFor(null, 'UREA')).toBeUndefined();
  });

  it('writes an advisory naming the season and the date that matters', () => {
    expect(timelineAdvisories(seasonTimeline(meher, on('2026-11-08')))[0]).toMatch(/Meher 2026: the fertilizer application window closed on 2026-08-20/);
    expect(timelineAdvisories(seasonTimeline(meher, on('2026-06-10')))[0]).toMatch(/until 2026-07-16/);
    expect(timelineAdvisories(null)).toEqual([]);
  });
});

describe('seasonTimeline with an application end date', () => {
  const withDate: SeasonRef = { ...meher, applicationEndsOn: '2026-09-10' };

  it('uses the season date for the window close', () => {
    expect(seasonTimeline(withDate, on('2026-09-10')).phase).toBe('TOP_DRESS_WINDOW');
    expect(seasonTimeline(withDate, on('2026-09-11')).phase).toBe('WINDOW_CLOSED');
    expect(seasonTimeline(withDate, on('2026-09-11')).topDressClosesOn).toBe('2026-09-10');
  });

  it('closes the basal window early when the application period is shorter', () => {
    const short: SeasonRef = { ...meher, applicationEndsOn: '2026-07-01' };
    const t = seasonTimeline(short, on('2026-07-01'));
    expect(t.phase).toBe('BASAL_WINDOW');
    expect(t.basalClosesOn).toBe('2026-07-01');
    expect(seasonTimeline(short, on('2026-07-02')).phase).toBe('WINDOW_CLOSED');
  });
});
