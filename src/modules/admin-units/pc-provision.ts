import { ltreeLabel } from './admin-unit-backfill';

interface Runner {
  query(sql: string, params?: unknown[]): Promise<unknown>;
}

const slug = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '.')
    .replace(/^\.+|\.+$/g, '');

/**
 * Gives every kebele one Primary Cooperative (PC) and one PC login, and attaches the kebele's farmers to it.
 * Safe to run again: existing PCs, users and farmer links are left alone.
 * PC id `PC-<kebeleId>`, login `<kebele>.<woreda>.pc@gmail.com`.
 */
export async function ensureKebelePcs(q: Runner, passwordHash: string, pinHash: string): Promise<number> {
  const kebeles = (await q.query(
    `SELECT au.id, au.name, au.path::text AS path, au.sort, k.woreda_id, w.name AS woreda_name, w.zone_id, z.region_id
       FROM admin_units au
       JOIN kebeles k ON k.id = au.id
       JOIN woredas w ON w.id = k.woreda_id
       JOIN zones z ON z.id = w.zone_id
      WHERE au.type = 'KEBELE'
      ORDER BY au.sort, au.id`
  )) as Array<{ id: string; name: string; path: string; sort: number; woreda_id: string; woreda_name: string; zone_id: string; region_id: string }>;

  const used = new Set(((await q.query(`SELECT lower(email) AS e FROM users WHERE email IS NOT NULL`)) as Array<{ e: string }>).map((r) => r.e));
  let created = 0;

  for (const k of kebeles) {
    const pcId = `PC-${k.id}`;
    const exists = ((await q.query(`SELECT 1 FROM admin_units WHERE id = $1`, [pcId])) as unknown[]).length > 0;
    if (!exists) {
      await q.query(
        `INSERT INTO admin_units (id, type, code, name, parent_id, path, sort)
         VALUES ($1::varchar, 'PC', $1::varchar, $2, $3, ($4::text || '.' || $5::text)::ltree, $6)`,
        [pcId, `${k.name} Primary Cooperative`, k.id, k.path, ltreeLabel(pcId), k.sort]
      );
      created++;
    }

    const userId = `U-${pcId}`;
    const hasUser = ((await q.query(`SELECT 1 FROM users WHERE id = $1`, [userId])) as unknown[]).length > 0;
    if (!hasUser) {
      let email = `${slug(k.name)}.${slug(k.woreda_name)}.pc@gmail.com`;
      if (used.has(email)) email = `${slug(k.name)}.${slug(k.id)}.pc@gmail.com`;
      used.add(email);
      await q.query(
        `INSERT INTO users (id, full_name, email, password_hash, pin_hash, role, title, region_id, zone_id, woreda_id, kebele_id, admin_unit_id)
         VALUES ($1, $2, $3, $4, $5, 'PC', $6, $7, $8, $9, $10, $11)`,
        [userId, `${k.name} PC Storekeeper`, email, passwordHash, pinHash, `Storekeeper, ${k.name} Primary Cooperative`, k.region_id, k.zone_id, k.woreda_id, k.id, pcId]
      );
    }
  }

  // Farmers without a PC join their kebele's PC.
  await q.query(`UPDATE farmers SET pc_id = 'PC-' || kebele_id WHERE pc_id IS NULL AND kebele_id IS NOT NULL AND EXISTS (SELECT 1 FROM admin_units WHERE id = 'PC-' || farmers.kebele_id)`);
  // The profile shows the cooperative's name, so keep it in step with the link.
  await q.query(`UPDATE farmers f SET cooperative = a.name FROM admin_units a WHERE a.id = f.pc_id AND (f.cooperative IS NULL OR f.cooperative = '')`);
  return created;
}

/**
 * Ensures every Woreda has at least one Cooperative Union (UNION) admin unit, links unlinked PCs
 * under that Woreda's kebeles to that Union (admin_units.union_id), and points matching UNION_STORE
 * warehouses onto the Union admin unit.
 */
export async function ensureWoredaUnions(q: Runner, passwordHash?: string, pinHash?: string): Promise<number> {
  const woredas = (await q.query(
    `SELECT w.id, w.name, w.path::text AS path, w.sort, wr.zone_id, z.region_id
       FROM admin_units w
       LEFT JOIN woredas wr ON wr.id = w.id
       LEFT JOIN zones z ON z.id = wr.zone_id
      WHERE w.type = 'WOREDA' AND w.active = true
      ORDER BY w.sort, w.id`
  )) as Array<{ id: string; name: string; path: string; sort: number; zone_id: string | null; region_id: string | null }>;

  let created = 0;
  for (const w of woredas) {
    const existing = (await q.query(
      `SELECT id FROM admin_units WHERE type = 'UNION' AND parent_id = $1 ORDER BY sort, id LIMIT 1`,
      [w.id]
    )) as Array<{ id: string }>;

    let unionId = existing[0]?.id;
    if (!unionId) {
      unionId = `UNI-${w.id.replace(/^WOR-/, '')}`;
      await q.query(
        `INSERT INTO admin_units (id, type, code, name, parent_id, path, active, sort)
         VALUES ($1::varchar, 'UNION', $1::varchar, $2, $3, ($4::text || '.' || $5::text)::ltree, true, 1)
         ON CONFLICT (id) DO NOTHING`,
        [unionId, `${w.name} Cooperative Union`, w.id, w.path, ltreeLabel(unionId)]
      );
      created++;
    }

    if (passwordHash && pinHash) {
      const userId = `U-${unionId}`;
      const email = `union.${slug(w.name)}@efmis.gov.et`;
      await q.query(
        `INSERT INTO users (id, full_name, email, password_hash, pin_hash, role, title, region_id, zone_id, woreda_id, admin_unit_id, active, must_change_password)
         SELECT $1::varchar, $2, $3::varchar, $4, $5, 'UNION', $6, $7, $8, $9, $10, true, false
         WHERE NOT EXISTS (SELECT 1 FROM users WHERE id = $1 OR email = $3)`,
        [userId, `${w.name} Cooperative Union Officer`, email, passwordHash, pinHash, `Coordinator, ${w.name} Cooperative Union`, w.region_id, w.zone_id, w.id, unionId]
      );
    }

    await q.query(
      `UPDATE admin_units
          SET union_id = $1
        WHERE type = 'PC'
          AND union_id IS NULL
          AND path <@ CAST($2 AS ltree)`,
      [unionId, w.path]
    );

    await q.query(
      `UPDATE warehouses SET admin_unit_id = $1 WHERE kind = 'UNION_STORE' AND admin_unit_id = $2`,
      [unionId, w.id]
    );
  }
  return created;
}
