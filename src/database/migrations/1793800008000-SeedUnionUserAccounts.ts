import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Provision Cooperative Union (role = 'UNION') main-portal user accounts for the 4 seeded Unions
 * (cloning the standard demo password/PIN hash from store.adamaunion@efmis.gov.et / admin.moa@efmis.gov.et).
 */
export class SeedUnionUserAccounts1793800008000 implements MigrationInterface {
  name = 'SeedUnionUserAccounts1793800008000';

  public async up(q: QueryRunner): Promise<void> {
    const accounts = [
      {
        id: 'U-UNI-AM-DEBREM',
        fullName: 'Debre Markos Cooperative Union Officer',
        email: 'union.debremarkos@efmis.gov.et',
        title: 'Coordinator, Debre Markos Cooperative Union',
        regionId: 'REG-AMHARA',
        zoneId: 'ZONE-AM-EGOJJAM',
        woredaId: 'WOR-AM-DEBREM',
        adminUnitId: 'UNI-AM-DEBREM'
      },
      {
        id: 'U-UNI-AM-ALEFA',
        fullName: 'Alefa Cooperative Union Officer',
        email: 'union.alefa@efmis.gov.et',
        title: 'Coordinator, Alefa Cooperative Union',
        regionId: 'REG-AMHARA',
        zoneId: 'ZONE-ZN-CG',
        woredaId: 'WOR-WD-ALEFA',
        adminUnitId: 'UNI-AM-ALEFA'
      },
      {
        id: 'U-UNI-OR-ADAMA',
        fullName: 'Adama Cooperative Union Officer',
        email: 'union.adama@efmis.gov.et',
        title: 'Coordinator, Adama Cooperative Union',
        regionId: 'REG-OROMIA',
        zoneId: 'ZONE-OR-ESHEWA',
        woredaId: 'WOR-OR-ADAMA',
        adminUnitId: 'UNI-OR-ADAMA'
      },
      {
        id: 'U-UNI-OR-ASELLA',
        fullName: 'Asella Cooperative Union Officer',
        email: 'union.asella@efmis.gov.et',
        title: 'Coordinator, Asella Cooperative Union',
        regionId: 'REG-OROMIA',
        zoneId: 'ZONE-OR-ARSI',
        woredaId: 'WOR-OR-ASELLA',
        adminUnitId: 'UNI-OR-ASELLA'
      }
    ];

    for (const a of accounts) {
      await q.query(
        `
        INSERT INTO "users" ("id", "full_name", "email", "password_hash", "pin_hash", "role", "title", "region_id", "zone_id", "woreda_id", "admin_unit_id", "active", "must_change_password")
        SELECT $1::varchar, $2::varchar, $3::varchar, src."password_hash", src."pin_hash", 'UNION', $4::varchar, $5::varchar, $6::varchar, $7::varchar, $8::varchar, true, false
        FROM "users" src
        WHERE src."email" IN ('admin.moa@efmis.gov.et', 'store.adamaunion@efmis.gov.et')
          AND EXISTS (SELECT 1 FROM "admin_units" au WHERE au."id" = $8::varchar)
          AND NOT EXISTS (SELECT 1 FROM "users" u WHERE u."email" = $3::varchar OR u."id" = $1::varchar)
        ORDER BY CASE WHEN src."email" = 'admin.moa@efmis.gov.et' THEN 0 ELSE 1 END
        LIMIT 1
      `,
        [a.id, a.fullName, a.email, a.title, a.regionId, a.zoneId, a.woredaId, a.adminUnitId]
      );
    }
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(
      `DELETE FROM "users" WHERE "id" IN ('U-UNI-AM-DEBREM', 'U-UNI-AM-ALEFA', 'U-UNI-OR-ADAMA', 'U-UNI-OR-ASELLA')`
    );
  }
}
