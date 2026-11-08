/** Minimal GeoJSON helpers for admin-unit boundaries (WGS84, coordinates are [lng, lat]). */

export type Position = [number, number];
export type PolygonCoords = Position[][];
export interface PolygonGeometry { type: 'Polygon'; coordinates: PolygonCoords }
export interface MultiPolygonGeometry { type: 'MultiPolygon'; coordinates: PolygonCoords[] }
export type AreaGeometry = PolygonGeometry | MultiPolygonGeometry;

/** [minLng, minLat, maxLng, maxLat] */
export type BBox = [number, number, number, number];

export const polygonsOf = (g: AreaGeometry): PolygonCoords[] => (g.type === 'Polygon' ? [g.coordinates] : g.coordinates);

export function bboxOf(g: AreaGeometry): BBox {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const poly of polygonsOf(g)) {
    for (const [x, y] of poly[0]) {
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
  }
  return [minX, minY, maxX, maxY];
}

function inRing(x: number, y: number, ring: Position[]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** True when the point is inside the outer ring of a polygon and not inside one of its holes. */
export function pointInGeometry(lng: number, lat: number, g: AreaGeometry): boolean {
  return polygonsOf(g).some(([outer, ...holes]) => inRing(lng, lat, outer) && !holes.some(h => inRing(lng, lat, h)));
}
