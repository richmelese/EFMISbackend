import { AreaGeometry, bboxOf, polygonsOf } from '../../common/utils/area-geo';
import amharaFile from '../../database/seeds/boundaries/amhara-admin1.json';
import oromiaFile from '../../database/seeds/boundaries/oromia-admin1.json';
import { backfillAdminUnits } from './admin-unit-backfill';

interface Runner {
  query(sql: string, params?: unknown[]): Promise<unknown>;
}

export const BOUNDARY_SOURCE = 'OCHA COD-AB Ethiopia (post-2023), simplified ~200 m';

/** Regions added on top of the seed. None for now: only Amhara and Oromia are live. */
const NEW_REGIONS: Array<{ id: string; name: string; code: string; pcodes: string[] }> = [];

/** Which boundary feature outlines each region. */
const BOUNDARY_PCODES: Record<string, string[]> = {
  'REG-OROMIA': ['ET04'],
  'REG-AMHARA': ['ET03'],
  ...Object.fromEntries(NEW_REGIONS.map(r => [r.id, r.pcodes]))
};

type Feature = { properties: { pcode: string }; geometry: AreaGeometry };

function geometryFor(pcodes: string[]): AreaGeometry {
  const features = [amharaFile, oromiaFile].flatMap(f => (f as unknown as { features: Feature[] }).features);
  const polygons = pcodes.flatMap(code => {
    const f = features.find(x => x.properties.pcode === code);
    if (!f) throw new Error(`Boundary file has no feature ${code}`);
    return polygonsOf(f.geometry);
  });
  return { type: 'MultiPolygon', coordinates: polygons };
}

/** Adds the regions that are missing and gives each region its outline. Safe to run again. */
export async function applyRegionBoundaries(q: Runner): Promise<void> {
  for (const [i, r] of NEW_REGIONS.entries()) {
    await q.query(`INSERT INTO regions (id, name, code, sort) VALUES ($1, $2, $3, $4) ON CONFLICT (id) DO NOTHING`, [r.id, r.name, r.code, 100 + i]);
  }
  await backfillAdminUnits(q);
  for (const [unitId, pcodes] of Object.entries(BOUNDARY_PCODES)) {
    const geometry = geometryFor(pcodes);
    const [minLng, minLat, maxLng, maxLat] = bboxOf(geometry);
    await q.query(
      `INSERT INTO admin_unit_boundaries (unit_id, geometry, min_lng, min_lat, max_lng, max_lat, source)
       SELECT $1::varchar, $2::jsonb, $3, $4, $5, $6, $7 WHERE EXISTS (SELECT 1 FROM admin_units WHERE id = $1::varchar)
       ON CONFLICT (unit_id) DO UPDATE SET geometry = EXCLUDED.geometry, min_lng = EXCLUDED.min_lng, min_lat = EXCLUDED.min_lat,
         max_lng = EXCLUDED.max_lng, max_lat = EXCLUDED.max_lat, source = EXCLUDED.source, updated_at = now()
       WHERE admin_unit_boundaries.source NOT LIKE 'Uploaded%'`,
      [unitId, JSON.stringify(geometry), minLng, minLat, maxLng, maxLat, BOUNDARY_SOURCE]
    );
  }
}
