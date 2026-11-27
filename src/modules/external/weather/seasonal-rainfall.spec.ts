import { assessSeasonRainfall, remainingWindow, shiftYears, windowTotal } from './seasonal-rainfall';

describe('assessSeasonRainfall', () => {
  it('needs the average and most members to agree before it calls a drought', () => {
    // normal 800 mm; members 520-600 -> about -30%
    const dry = assessSeasonRainfall([520, 540, 560, 580, 600, 560], 800)!;
    expect(dry.anomalyPct).toBeLessThanOrEqual(-30);
    expect(dry.droughtRisk).toBe('SEVERE');

    // average -20% but only a third of the members that dry: not high
    const mixed = assessSeasonRainfall([500, 520, 800, 820, 780, 800], 800)!;
    expect(mixed.droughtRisk).not.toBe('HIGH');
    expect(mixed.droughtRisk).not.toBe('SEVERE');
  });

  it('flags a wet season for flood risk and a normal one as low', () => {
    expect(assessSeasonRainfall([1100, 1050, 1120], 800)!.floodRisk).toBe('HIGH');
    expect(assessSeasonRainfall([790, 810, 800], 800)).toMatchObject({ droughtRisk: 'LOW', floodRisk: 'LOW' });
  });

  it('gives no answer for a dry spell or no members', () => {
    expect(assessSeasonRainfall([5, 6], 10)).toBeNull();
    expect(assessSeasonRainfall([], 800)).toBeNull();
  });
});

describe('season dates', () => {
  it('uses the part of the season still ahead', () => {
    const today = new Date(Date.UTC(2026, 5, 11)); // 11 Jun
    expect(remainingWindow('2026-06-01', '2026-06-30', today)).toEqual({ from: '2026-06-11', to: '2026-06-30', days: 20 });
    expect(remainingWindow('2026-07-01', '2026-07-31', today)).toMatchObject({ from: '2026-07-01', days: 31 });
    expect(remainingWindow('2026-05-01', '2026-05-31', today)).toBeNull();
  });

  it('shifts dates by whole years and sums a window, ignoring windows with many gaps', () => {
    expect(shiftYears('2026-06-11', 3)).toBe('2023-06-11');
    const times = ['2023-06-10', '2023-06-11', '2023-06-12', '2023-06-13'];
    expect(windowTotal(times, [1, 2, 3, 4], '2023-06-11', '2023-06-12')).toBe(5);
    expect(windowTotal(times, [1, null, null, 4], '2023-06-11', '2023-06-12')).toBeNull();
  });
});
