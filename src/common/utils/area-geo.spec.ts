import { AreaGeometry, bboxOf, pointInGeometry } from './area-geo';

const square = (x0: number, y0: number, x1: number, y1: number) => [[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]] as [number, number][];

describe('geo helpers', () => {
  const withHole: AreaGeometry = { type: 'Polygon', coordinates: [square(0, 0, 10, 10), square(4, 4, 6, 6)] };
  const multi: AreaGeometry = { type: 'MultiPolygon', coordinates: [[square(0, 0, 2, 2)], [square(10, 10, 12, 12)]] };

  it('finds points inside, outside and inside a hole', () => {
    expect(pointInGeometry(1, 1, withHole)).toBe(true);
    expect(pointInGeometry(11, 5, withHole)).toBe(false);
    expect(pointInGeometry(5, 5, withHole)).toBe(false);
  });

  it('handles every part of a multipolygon', () => {
    expect(pointInGeometry(1, 1, multi)).toBe(true);
    expect(pointInGeometry(11, 11, multi)).toBe(true);
    expect(pointInGeometry(6, 6, multi)).toBe(false);
  });

  it('computes the bounding box as [minLng, minLat, maxLng, maxLat]', () => {
    expect(bboxOf(multi)).toEqual([0, 0, 12, 12]);
  });
});
