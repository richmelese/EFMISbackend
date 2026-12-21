import { roundTo } from '../../common/utils/decimal';

interface Line {
  fertilizerType: string;
  recommendedQtl?: number | null;
}

/**
 * The lines whose recommendation, worked out on a phone without signal, differs from the server's own calculation
 * (soil and season weather at the farm). One note per changed line, for the device to show after sync.
 */
export function recommendationChanges(sent: Line[], saved: Line[]): string[] {
  const notes: string[] = [];
  for (const line of sent) {
    if (line.recommendedQtl === undefined || line.recommendedQtl === null) continue;
    const server = saved.find(s => s.fertilizerType === line.fertilizerType);
    if (!server || server.recommendedQtl === undefined || server.recommendedQtl === null) continue;
    const before = roundTo(Number(line.recommendedQtl), 2);
    const after = roundTo(Number(server.recommendedQtl), 2);
    if (Math.abs(after - before) < 0.01) continue;
    const name = line.fertilizerType === 'NPS_B' ? 'NPSB' : line.fertilizerType;
    notes.push(`${name} recommendation updated by the server: ${before} → ${after} qtl (soil and weather at the farm).`);
  }
  return notes;
}
