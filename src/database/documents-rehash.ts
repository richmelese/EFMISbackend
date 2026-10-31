import { createHash } from 'crypto';
import { DataSource } from 'typeorm';
import { StorageService } from '../modules/storage/storage.service';

export interface RehashReport {
  updated: string[];
  unchanged: string[];
  missing: string[];
}

/**
 * Phase 2 Stage C: farmer document hashes become the SHA-256 of the file's bytes (they were taken over the base64
 * text). Reads every stored farmer document from MinIO and writes the byte hash where it differs. Rerunnable: a second
 * run changes nothing. Deleted documents (no file) are skipped.
 */
export async function rehashFarmerDocuments(ds: DataSource, storage: StorageService): Promise<RehashReport> {
  const rows: Array<{ id: string; key: string; sha256: string }> = await ds.query(
    `SELECT id, storage_key AS key, sha256 FROM farmer_documents WHERE status <> 'DELETED' ORDER BY id`
  );
  const report: RehashReport = { updated: [], unchanged: [], missing: [] };
  for (const r of rows) {
    let obj;
    try {
      obj = await storage.get('FARMER_DOCUMENTS', r.key);
    } catch {
      report.missing.push(`${r.id} (${r.key})`);
      continue;
    }
    const hash = createHash('sha256');
    for await (const chunk of obj.stream) hash.update(chunk as Buffer);
    const raw = hash.digest('hex');
    if (raw === r.sha256) {
      report.unchanged.push(r.id);
      continue;
    }
    await ds.query(`UPDATE farmer_documents SET sha256 = $2 WHERE id = $1`, [r.id, raw]);
    report.updated.push(r.id);
  }
  return report;
}
