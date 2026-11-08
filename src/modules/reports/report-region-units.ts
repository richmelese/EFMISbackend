export const REPORT_REGION_UNITS: Record<string, string> = {
  oromia: 'REG-OROMIA',
  amhara: 'REG-AMHARA',
  sidama: 'REG-SIDAMA',
  tigray: 'REG-TIGRAY',
  somali: 'REG-SOMALI',
  southEthiopia: 'REG-SOUTH',
  centralEthiopia: 'REG-CENTRAL',
  benishangul: 'REG-BENISHANGUL',
  afar: 'REG-AFAR',
  gambella: 'REG-GAMBELA',
  harari: 'REG-HARARI',
  southWestEthiopia: 'REG-SOUTHWEST'
};

interface Runner {
  query(sql: string, params?: unknown[]): Promise<unknown>;
}

export async function backfillReportRegionUnits(q: Runner): Promise<void> {
  for (const [id, unit] of Object.entries(REPORT_REGION_UNITS)) {
    await q.query(
      `UPDATE report_regions SET admin_unit_id = $2 WHERE id = $1 AND EXISTS (SELECT 1 FROM admin_units WHERE id = $2)`,
      [id, unit]
    );
  }
}
