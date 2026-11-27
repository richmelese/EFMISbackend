import { parseBoundaryGeoJson } from './unit-boundaries.service';

const square = (x: number, y: number, s = 1) => [[[x, y], [x + s, y], [x + s, y + s], [x, y + s], [x, y]]];

describe('parseBoundaryGeoJson', () => {
  it('accepts a bare Polygon, a Feature and a one-feature collection', () => {
    const geometry = { type: 'Polygon', coordinates: square(38, 9) };
    expect(parseBoundaryGeoJson(JSON.stringify(geometry)).type).toBe('Polygon');
    expect(parseBoundaryGeoJson(JSON.stringify({ type: 'Feature', geometry })).type).toBe('Polygon');
    expect(parseBoundaryGeoJson(JSON.stringify({ type: 'FeatureCollection', features: [{ type: 'Feature', geometry }] })).type).toBe('Polygon');
  });

  it('closes an open ring and keeps a MultiPolygon', () => {
    const open = [[38, 9], [39, 9], [39, 10], [38, 10]];
    const g = parseBoundaryGeoJson(JSON.stringify({ type: 'MultiPolygon', coordinates: [[open], square(40, 5)] }));
    expect(g.type).toBe('MultiPolygon');
    expect((g as { coordinates: number[][][][] }).coordinates[0][0]).toHaveLength(5);
  });

  it('rejects bad input', () => {
    expect(() => parseBoundaryGeoJson('not json')).toThrow();
    expect(() => parseBoundaryGeoJson(JSON.stringify({ type: 'Point', coordinates: [38, 9] }))).toThrow();
    expect(() => parseBoundaryGeoJson(JSON.stringify({ type: 'Polygon', coordinates: square(0, 0) }))).toThrow(); // outside Ethiopia
    const f = { type: 'Feature', geometry: { type: 'Polygon', coordinates: square(38, 9) } };
    expect(() => parseBoundaryGeoJson(JSON.stringify({ type: 'FeatureCollection', features: [f, f] }))).toThrow();
  });
});
