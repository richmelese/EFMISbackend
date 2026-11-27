import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, EntityManager } from 'typeorm';
import { AuthUser, RequestContext } from '../../common/types/auth-user';
import { AreaGeometry, bboxOf, BBox, pointInGeometry, polygonsOf, Position } from '../../common/utils/area-geo';
import { Errors } from '../../common/utils/errors';
import { assertInScope, assertUnitVisible } from '../../common/utils/scope';
import { AuditService } from '../audit/audit.service';
import { AdminUnitsService } from './admin-units.service';

/** Rough box around Ethiopia: anything outside is a wrong projection or the wrong country. */
const ETHIOPIA_BOX: BBox = [32.9, 3.2, 48.1, 15.1];
const MAX_VERTICES = 400_000;
/** Share of the uploaded outline's sample points that must fall inside the parent's outline. */
const MIN_INSIDE_PARENT_PCT = 75;
const SAMPLE_POINTS = 300;

export interface BoundaryView {
  unitId: string;
  unitName: string;
  bbox: BBox;
  geometry: AreaGeometry;
  source: string | null;
  updatedAt: string | null;
}

export interface UnitBoundaryInfo {
  /** The outline stored on this unit itself (null when it has none and uses an outline from above). */
  own: BoundaryView | null;
  /** The closest outline above this unit, shown for comparison. */
  parent: BoundaryView | null;
}

export interface BoundaryUploadResult {
  dryRun: boolean;
  applied: boolean;
  unitId: string;
  unitName: string;
  polygons: number;
  vertices: number;
  bbox: BBox;
  parent: { unitId: string; unitName: string } | null;
  withinParentPct: number | null;
  warnings: string[];
  geometry: AreaGeometry;
}

type Row = { unit_id: string; name: string; geometry: AreaGeometry; min_lng: number; min_lat: number; max_lng: number; max_lat: number; source: string; updated_at: Date };

const toView = (r: Row): BoundaryView => ({
  unitId: r.unit_id,
  unitName: r.name,
  bbox: [r.min_lng, r.min_lat, r.max_lng, r.max_lat],
  geometry: r.geometry,
  source: r.source,
  updatedAt: r.updated_at ? new Date(r.updated_at).toISOString() : null
});

const round6 = (n: number) => Math.round(n * 1e6) / 1e6;
const bad = (message: string): never => {
  throw Errors.unprocessable(message, [{ field: 'file', message }]);
};

/** Reads a GeoJSON Geometry, Feature or one-feature FeatureCollection and returns a clean Polygon/MultiPolygon. */
export function parseBoundaryGeoJson(text: string): AreaGeometry {
  let json: any;
  try {
    json = JSON.parse(text);
  } catch {
    return bad('The file is not valid JSON. Upload a GeoJSON file.');
  }
  if (json?.type === 'FeatureCollection') {
    const features = Array.isArray(json.features) ? json.features : [];
    if (features.length === 0) bad('The file has no features.');
    if (features.length > 1) bad(`The file has ${features.length} features. Upload one outline per unit.`);
    json = features[0];
  }
  const raw = json?.type === 'Feature' ? json.geometry : json;
  if (!raw || (raw.type !== 'Polygon' && raw.type !== 'MultiPolygon')) bad('The outline must be a Polygon or MultiPolygon.');

  const polys: unknown = raw.type === 'Polygon' ? [raw.coordinates] : raw.coordinates;
  if (!Array.isArray(polys) || polys.length === 0) return bad('The outline has no coordinates.');

  let vertices = 0;
  const clean: Position[][][] = (polys as unknown[]).map(poly => {
    if (!Array.isArray(poly) || poly.length === 0) return bad('A polygon has no rings.');
    return (poly as unknown[]).map(ring => {
      if (!Array.isArray(ring)) return bad('A ring is not a list of points.');
      const pts: Position[] = (ring as unknown[]).map(p => {
        const [x, y] = Array.isArray(p) ? (p as number[]) : [NaN, NaN];
        if (typeof x !== 'number' || typeof y !== 'number' || !Number.isFinite(x) || !Number.isFinite(y)) return bad('A coordinate is not a number.');
        return [round6(x), round6(y)] as Position;
      });
      if (pts.length > 0 && (pts[0][0] !== pts[pts.length - 1][0] || pts[0][1] !== pts[pts.length - 1][1])) pts.push([...pts[0]] as Position);
      if (pts.length < 4) return bad('A ring needs at least 3 different points.');
      vertices += pts.length;
      if (vertices > MAX_VERTICES) return bad(`The outline has too many points (over ${MAX_VERTICES.toLocaleString()}). Simplify it first.`);
      return pts;
    });
  });

  const geometry: AreaGeometry = clean.length === 1 ? { type: 'Polygon', coordinates: clean[0] } : { type: 'MultiPolygon', coordinates: clean };
  const [minX, minY, maxX, maxY] = bboxOf(geometry);
  const [bx0, by0, bx1, by1] = ETHIOPIA_BOX;
  if (minX < bx0 || maxX > bx1 || minY < by0 || maxY > by1) {
    bad('The coordinates are outside Ethiopia. Use longitude/latitude (WGS84, EPSG:4326), not a projected system.');
  }
  return geometry;
}

const countVertices = (g: AreaGeometry) => polygonsOf(g).reduce((n, poly) => n + poly.reduce((m, ring) => m + ring.length, 0), 0);

/** Evenly spaced points taken from the outer rings. */
function samplePoints(g: AreaGeometry, max: number): Position[] {
  const all = polygonsOf(g).flatMap(poly => poly[0].slice(0, -1));
  const step = Math.max(1, Math.floor(all.length / max));
  return all.filter((_, i) => i % step === 0).slice(0, max);
}

@Injectable()
export class UnitBoundariesService {
  constructor(
    @InjectDataSource() private readonly ds: DataSource,
    private readonly units: AdminUnitsService,
    private readonly audit: AuditService
  ) {}

  private async parentOf(unitId: string, m: EntityManager = this.ds.manager): Promise<BoundaryView | null> {
    const [row] = (await m.query(
      `SELECT b.unit_id, a.name, b.geometry, b.min_lng, b.min_lat, b.max_lng, b.max_lat, b.source, b.updated_at
       FROM admin_unit_boundaries b JOIN admin_units a ON a.id = b.unit_id
       WHERE a.path @> (SELECT path FROM admin_units WHERE id = $1) AND a.id <> $1
       ORDER BY nlevel(a.path) DESC LIMIT 1`,
      [unitId]
    )) as Row[];
    return row ? toView(row) : null;
  }

  async get(user: AuthUser, id: string): Promise<UnitBoundaryInfo> {
    const unit = await this.units.byId(id);
    assertUnitVisible(user, await this.units.unitRef(unit));
    const [row] = (await this.ds.query(
      `SELECT b.unit_id, a.name, b.geometry, b.min_lng, b.min_lat, b.max_lng, b.max_lat, b.source, b.updated_at
       FROM admin_unit_boundaries b JOIN admin_units a ON a.id = b.unit_id WHERE b.unit_id = $1`,
      [id]
    )) as Row[];
    return { own: row ? toView(row) : null, parent: await this.parentOf(id) };
  }

  /** Checks an uploaded outline (dryRun) or checks and stores it, replacing the unit's current one. */
  async upload(actor: AuthUser, id: string, text: string, filename: string, dryRun: boolean, ctx: RequestContext): Promise<BoundaryUploadResult> {
    const unit = await this.units.byId(id);
    assertInScope(actor, await this.units.unitRef(unit), 'unit');
    if (unit.type === 'COUNTRY') throw Errors.unprocessable('The country has no outline of its own');

    const geometry = parseBoundaryGeoJson(text);
    const warnings: string[] = [];
    const parent = await this.parentOf(id);
    let withinParentPct: number | null = null;
    if (parent) {
      const sample = samplePoints(geometry, SAMPLE_POINTS);
      const inside = sample.filter(([lng, lat]) => pointInGeometry(lng, lat, parent.geometry)).length;
      withinParentPct = sample.length ? Math.round((inside / sample.length) * 100) : 0;
      if (withinParentPct < MIN_INSIDE_PARENT_PCT) {
        bad(`Only ${withinParentPct}% of this outline lies inside ${parent.unitName}. It looks like the wrong file for ${unit.name}.`);
      }
      if (withinParentPct < 95) warnings.push(`${100 - withinParentPct}% of the outline's points fall just outside ${parent.unitName}. This is normal near borders when the files were simplified differently.`);
    } else {
      warnings.push('No outline exists above this unit, so it could not be compared with its parent.');
    }

    const bbox = bboxOf(geometry);
    const result: BoundaryUploadResult = {
      dryRun,
      applied: false,
      unitId: id,
      unitName: unit.name,
      polygons: polygonsOf(geometry).length,
      vertices: countVertices(geometry),
      bbox,
      parent: parent ? { unitId: parent.unitId, unitName: parent.unitName } : null,
      withinParentPct,
      warnings,
      geometry
    };
    if (dryRun) return result;

    const source = `Uploaded: ${filename || 'outline.geojson'}`.slice(0, 80);
    await this.ds.transaction(async m => {
      await m.query(
        `INSERT INTO admin_unit_boundaries (unit_id, geometry, min_lng, min_lat, max_lng, max_lat, source)
         VALUES ($1, $2::jsonb, $3, $4, $5, $6, $7)
         ON CONFLICT (unit_id) DO UPDATE SET geometry = EXCLUDED.geometry, min_lng = EXCLUDED.min_lng, min_lat = EXCLUDED.min_lat,
           max_lng = EXCLUDED.max_lng, max_lat = EXCLUDED.max_lat, source = EXCLUDED.source, updated_at = now()`,
        [id, JSON.stringify(geometry), bbox[0], bbox[1], bbox[2], bbox[3], source]
      );
      await this.audit.record(actor, 'UNIT_BOUNDARY_SET', id, { new: { source, vertices: result.vertices, bbox } }, { ...ctx, unitId: id }, m);
    });
    return { ...result, applied: true };
  }

  async remove(actor: AuthUser, id: string, ctx: RequestContext): Promise<{ id: string; removed: boolean }> {
    const unit = await this.units.byId(id);
    assertInScope(actor, await this.units.unitRef(unit), 'unit');
    let removed = false;
    await this.ds.transaction(async m => {
      const res = (await m.query(`DELETE FROM admin_unit_boundaries WHERE unit_id = $1 RETURNING source`, [id])) as Array<{ source: string }>;
      removed = res.length > 0;
      if (removed) await this.audit.record(actor, 'UNIT_BOUNDARY_REMOVED', id, { old: { source: res[0].source } }, { ...ctx, unitId: id }, m);
    });
    return { id, removed };
  }
}
