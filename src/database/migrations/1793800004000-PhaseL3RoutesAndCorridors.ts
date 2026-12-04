import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Phase L3: Seed standard fertilizer transport corridors across Port -> Central -> Regional -> Union/PC
 * for Amhara and Oromia (idempotent; skips if warehouse codes are absent or routes already exist).
 */
export class PhaseL3RoutesAndCorridors1793800004000 implements MigrationInterface {
  name = 'PhaseL3RoutesAndCorridors1793800004000';

  public async up(q: QueryRunner): Promise<void> {
    const corridors = [
      {
        code: 'RT-MOJO-BDR',
        name: 'Mojo Central → Bahir Dar Regional Depot',
        originCode: 'WH-MOJO',
        destCode: 'WH-BAHIRDAR',
        distanceKm: 580,
        durationMin: 600
      },
      {
        code: 'RT-MOJO-NAZ',
        name: 'Mojo Central → Nazret Buffer Depot',
        originCode: 'WH-MOJO',
        destCode: 'WH-NAZRET',
        distanceKm: 35,
        durationMin: 45
      },
      {
        code: 'RT-NAZ-ADAMA',
        name: 'Nazret Depot → Adama Union Store',
        originCode: 'WH-NAZRET',
        destCode: 'WH-ADAMA-UNION',
        distanceKm: 15,
        durationMin: 25
      },
      {
        code: 'RT-BDR-DEBREM',
        name: 'Bahir Dar Depot → Debre Markos Union Store',
        originCode: 'WH-BAHIRDAR',
        destCode: 'WH-DEBREM-UNION',
        distanceKm: 265,
        durationMin: 300
      }
    ];

    for (const c of corridors) {
      await q.query(
        `
        INSERT INTO "routes" ("code", "name", "origin_warehouse_id", "destination_warehouse_id", "distance_km", "estimated_duration_min", "active", "created_by")
        SELECT $1, $2, o."id", d."id", $3, $4, true, 'dispatch@eslse.gov.et'
        FROM "warehouses" o, "warehouses" d
        WHERE o."code" = $5 AND d."code" = $6
        ON CONFLICT ("code") DO NOTHING
      `,
        [c.code, c.name, c.distanceKm, c.durationMin, c.originCode, c.destCode]
      );
    }
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(
      `DELETE FROM "routes" WHERE "code" IN ('RT-MOJO-BDR', 'RT-MOJO-NAZ', 'RT-NAZ-ADAMA', 'RT-BDR-DEBREM')`
    );
  }
}
