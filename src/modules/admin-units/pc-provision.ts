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
