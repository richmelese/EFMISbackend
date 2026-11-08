import { AreaGeometry, bboxOf, polygonsOf } from '../../common/utils/area-geo';
import boundaryFile from '../../database/seeds/boundaries/ethiopia-admin1.json';
import { backfillAdminUnits } from './admin-unit-backfill';

interface Runner {
  query(sql: string, params?: unknown[]): Promise<unknown>;
}

export const BOUNDARY_SOURCE = 'OCHA COD-AB Ethiopia (post-2023), simplified ~200 m';

/** Regions that did not exist yet: the 2023 map has 14 regions + 2 chartered cities. */
const NEW_REGIONS: Array<{ id: string; name: string; code: string; pcodes: string[] }> = [
  { id: 'REG-AFAR', name: 'Afar Region', code: 'AF', pcodes: ['ET02'] },
  { id: 'REG-BENISHANGUL', name: 'Benishangul-Gumuz Region', code: 'BG', pcodes: ['ET06'] },
  { id: 'REG-GAMBELA', name: 'Gambela Region', code: 'GA', pcodes: ['ET12'] },
  { id: 'REG-HARARI', name: 'Harari Region', code: 'HA', pcodes: ['ET13'] },
  { id: 'REG-ADDIS', name: 'Addis Ababa (Chartered City)', code: 'AA', pcodes: ['ET14'] },
  { id: 'REG-DIREDAWA', name: 'Dire Dawa (Chartered City)', code: 'DD', pcodes: ['ET15'] },
  { id: 'REG-CENTRAL', name: 'Central Ethiopia Region', code: 'CE', pcodes: ['ET07'] },
  { id: 'REG-SOUTHWEST', name: 'South West Ethiopia Peoples Region', code: 'SWE', pcodes: ['ET11'] }
];

/** Which boundary feature outlines each region (REG-SOUTH is the South Ethiopia region). */
const BOUNDARY_PCODES: Record<string, string[]> = {
  'REG-OROMIA': ['ET04'],
  'REG-AMHARA': ['ET03'],
  'REG-TIGRAY': ['ET01'],
  'REG-SOMALI': ['ET05'],
  'REG-SIDAMA': ['ET16'],
  'REG-SOUTH': ['ET08'],
  ...Object.fromEntries(NEW_REGIONS.map(r => [r.id, r.pcodes]))
};

type Feature = { properties: { pcode: string }; geometry: AreaGeometry };

function geometryFor(pcodes: string[]): AreaGeometry {
  const features = (boundaryFile as unknown as { features: Feature[] }).features;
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
         max_lng = EXCLUDED.max_lng, max_lat = EXCLUDED.max_lat, source = EXCLUDED.source, updated_at = now()`,
      [unitId, JSON.stringify(geometry), minLng, minLat, maxLng, maxLat, BOUNDARY_SOURCE]
    );
  }
}
