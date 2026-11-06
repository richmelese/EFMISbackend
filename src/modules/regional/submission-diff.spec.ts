import { diffZones } from './submission-diff';

describe('diffZones', () => {
  const z = (zoneId: string, totalQtl: number, lines: Record<string, number> = {}) => ({ zoneId, zoneName: zoneId.toUpperCase(), totalQtl, lines });

  it('marks added, removed, changed and unchanged zones, with the fertilizer types that moved', () => {
    const d = diffZones([z('a', 100, { UREA: 60, NPSB: 40 }), z('b', 50, { UREA: 50 }), z('c', 10, { UREA: 10 })], [z('a', 120, { UREA: 60, NPSB: 60 }), z('c', 10, { UREA: 10 }), z('d', 5, { UREA: 5 })]);
    const by = Object.fromEntries(d.map(x => [x.zoneId, x]));
    expect(by.a).toMatchObject({ change: 'CHANGED', deltaQtl: 20, byType: [{ fertilizerType: 'NPSB', from: 40, to: 60, delta: 20 }] });
    expect(by.b).toMatchObject({ change: 'REMOVED', toQtl: 0, deltaQtl: -50 });
    expect(by.c.change).toBe('SAME');
    expect(by.d).toMatchObject({ change: 'ADDED', fromQtl: 0, deltaQtl: 5 });
  });
});
