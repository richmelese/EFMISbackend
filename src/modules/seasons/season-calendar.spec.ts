import { recommendedApplicationEndsOn, seasonFromName, seasonMetrics, seasonStatusRelativeTo } from './season-calendar';

describe('season calendar', () => {
  it('parses the season names used in settings', () => {
    expect(seasonFromName('Meher 2026')).toEqual({
      id: 'MEHER-2026', name: 'Meher 2026', type: 'MEHER', year: 2026,
      startsOn: '2026-06-01', endsOn: '2026-12-31', collectionDeadline: '2026-12-31'
    });
    expect(seasonFromName('Belg 2026')).toMatchObject({ id: 'BELG-2026', collectionDeadline: '2026-05-31' });
    expect(seasonFromName('Irrigation 2026-27')).toMatchObject({
      id: 'IRRIGATION-2026', name: 'Irrigation 2026-27', year: 2026, startsOn: '2026-11-01', endsOn: '2027-04-30', collectionDeadline: '2027-04-30'
    });
  });

  it('rejects names it cannot place', () => {
    expect(seasonFromName('Summer 2026')).toBeNull();
    expect(seasonFromName('')).toBeNull();
  });

  it('derives status from the current season', () => {
    const meher = seasonFromName('Meher 2026')!;
    expect(seasonStatusRelativeTo(meher, meher)).toBe('OPEN');
    expect(seasonStatusRelativeTo(seasonFromName('Belg 2026')!, meher)).toBe('CLOSED');
    expect(seasonStatusRelativeTo(seasonFromName('Irrigation 2026-27')!, meher)).toBe('PLANNING');
  });

  it('suggests the application end date per season type, never after the season end', () => {
    expect(recommendedApplicationEndsOn('MEHER', '2026-06-01', '2026-12-31')).toBe('2026-08-20');
    expect(recommendedApplicationEndsOn('BELG', '2027-02-01', '2027-05-31')).toBe('2027-05-02');
    expect(recommendedApplicationEndsOn('IRRIGATION', '2026-11-01', '2027-04-30')).toBe('2027-01-15');
    expect(recommendedApplicationEndsOn('MEHER', '2026-06-01', '2026-07-31')).toBe('2026-07-31');
  });

  it('closes the application window on the season date, or the fixed day count without one', () => {
    const meher = { type: 'MEHER' as const, startsOn: '2026-06-01', endsOn: '2026-12-31', collectionDeadline: '2026-12-31' };
    const on = (iso: string) => new Date(`${iso}T09:00:00Z`);
    expect(seasonMetrics({ ...meher, applicationEndsOn: '2026-09-10' }, on('2026-09-10')).phase).toBe('TOP_DRESS_WINDOW');
    expect(seasonMetrics({ ...meher, applicationEndsOn: '2026-09-10' }, on('2026-09-11')).phase).toBe('WINDOW_CLOSED');
    expect(seasonMetrics({ ...meher, applicationEndsOn: '2026-07-01' }, on('2026-07-02')).phase).toBe('WINDOW_CLOSED');
    expect(seasonMetrics({ ...meher, applicationEndsOn: null }, on('2026-08-20')).phase).toBe('TOP_DRESS_WINDOW');
    expect(seasonMetrics(meher, on('2026-08-21')).phase).toBe('WINDOW_CLOSED');
  });
});
