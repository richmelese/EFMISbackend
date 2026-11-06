import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { AuthUser } from '../../common/types/auth-user';
import { Errors } from '../../common/utils/errors';
import { nowStamp, round } from '../../common/utils/helpers';
import { ExportDocument, ExportTable, renderTableExport, TABLE_EXPORT_TYPES, TableExportFormat, exportRowCount } from '../../common/utils/table-export';
import { AlertsService } from '../alerts/alerts.service';
import { WorkflowService } from '../workflow/workflow.service';
import { ALL_TYPES } from '../aggregation/entities/demand-total.entity';
import { RegionalSubmission } from './entities/regional-submission.entity';
import { RegionalAnalysisService } from './analysis/regional-analysis.service';
import { RegionalService } from './regional.service';

export interface RegionalFile {
  body: Buffer;
  type: string;
  fileName: string;
  rows: number;
  regionId: string;
}

const DEFINITIONS: Array<[string, string]> = [
  ['Approved demand', 'Demand approved by the region (zone packages approved at regional review), in quintals (qtl); 1 MT = 10 qtl'],
  ['Soil-based need', 'NSIS recommended NPSB + urea rates (kg/ha) × registered area of the farmers whose demand the region approved'],
  ['Difference', '(approved demand − soil-based need) ÷ soil-based need; flagged beyond ±30 %'],
  ['Hotspot', 'Approved demand above the soil-based need on low-fertility soil (P deficiency ≥ 70 % or acidic area ≥ 40 %)'],
  ['Confidence', 'From the NSIS soil sample count: High ≥ 200, Medium ≥ 100, Low below']
];

const status = (s: string | null | undefined) => (s ?? '').replace(/_/g, ' ').toLowerCase();

/** Analysis report and submission package as PDF, Excel or CSV (REQ-1.2-005, REQ-1.2-007); built on the shared table export. */
@Injectable()
export class RegionalReportsService {
  constructor(
    @InjectRepository(RegionalSubmission) private readonly submissions: Repository<RegionalSubmission>,
    private readonly regional: RegionalService,
    private readonly analysis: RegionalAnalysisService,
    private readonly alerts: AlertsService,
    private readonly workflow: WorkflowService
  ) {}

  private doc(user: AuthUser, title: string, filters: Array<[string, string]>, tables: ExportTable[]): ExportDocument {
    return { title, generatedBy: user.name, generatedAt: nowStamp(), filters, definitions: DEFINITIONS, tables };
  }

  private async file(doc: ExportDocument, format: TableExportFormat, name: string, regionId: string): Promise<RegionalFile> {
    return { body: await renderTableExport(doc, format), type: TABLE_EXPORT_TYPES[format], fileName: `${name}.${format}`, rows: exportRowCount(doc), regionId };
  }

  /** Overlay, hotspots, trends and the open expert alerts of a region and season. */
  async analysisReport(user: AuthUser, regionId: string, seasonIdQuery: string | undefined, level: 'zone' | 'woreda', format: TableExportFormat): Promise<RegionalFile> {
    const region = await this.regional.regionRow(regionId, user);
    const seasonId = await this.regional.seasonOf(seasonIdQuery);
    const overlay = await this.analysis.soilOverlay(region, seasonId, 'DEMAND_VS_SOIL', level);
    const trends = await this.analysis.trends(region, ALL_TYPES);
    const alerts = (await this.alerts.repo.find({ where: { sourceType: 'REGIONAL_ANALYSIS', sourceId: region.id, resolved: false } })).map(a => this.alerts.toFrontend(a));
    const byId = new Map(overlay.units.map(u => [u.unitId, u]));
    const ranked = overlay.ranking.map(id => byId.get(id)!);
    const overlayRow = (u: (typeof ranked)[number]) => [
      u.name, round(u.demandQtl / 10, 2), u.farmAreaHa, u.soilNeedQtl === null ? 'n/a' : round(u.soilNeedQtl / 10, 2), u.differencePct ?? 'n/a', u.suggestion ?? 'n/a',
      u.confidence ?? 'n/a', u.droughtRisk ?? 'n/a', u.soilSource ?? 'n/a', u.dataVersion ?? 'n/a', u.soilUpdated ?? 'n/a'
    ];
    const header = ['Unit', 'Approved demand (MT)', 'Farm area (ha)', 'Soil-based need (MT)', 'Difference (%)', 'Suggestion', 'Confidence', 'Drought risk', 'Soil data source', 'NSIS version', 'Updated'];
    const doc = this.doc(user, `Regional analysis: ${region.name} (${seasonId})`, [['Region', region.name], ['Season', seasonId], ['Level', level], ...(overlay.notice ? [['Soil data', overlay.notice] as [string, string]] : [])], [
      { name: `Demand vs soil need (${level})`, headers: header, rows: ranked.map(overlayRow) },
      { name: 'Hotspots', headers: header, rows: ranked.filter(u => u.hotspot).map(overlayRow) },
      {
        name: 'Trend - approved demand per season (MT)',
        headers: ['Unit', ...trends.seasons.map(s => s.name)],
        rows: [[region.name, ...trends.regionSeries.map(p => p.demandMT)], ...trends.zones.map(z => [z.zone, ...z.series.map(p => p.demandMT)])]
      },
      { name: 'Open expert alerts', headers: ['Severity', 'Alert', 'Raised', 'Status'], rows: alerts.map(a => [a.severity, a.title, a.timestamp, a.status]) }
    ]);
    return this.file(doc, format, `efmis-regional-analysis-${region.id}-${seasonId}-${level}`, region.id);
  }

  /** The frozen submission: summary, zones, checks, approval history and receipt. */
  async submissionPackage(user: AuthUser, regionId: string, sid: string, format: TableExportFormat): Promise<RegionalFile> {
    const region = await this.regional.regionRow(regionId, user);
    const sub = await this.submissions.findOne({ where: { id: sid, regionId: region.id } });
    if (!sub) throw Errors.notFound('Regional submission');
    const zones: Array<{ zoneName: string; totalQtl: number; lines: Record<string, number> }> = sub.payload?.byZone ?? [];
    const types = [...new Set([...Object.keys(sub.payload?.summary?.byFertilizer ?? {}), ...zones.flatMap(z => Object.keys(z.lines ?? {}))])].sort();
    const history = await this.workflow.historyFor(user, 'REGIONAL_SUBMISSION', sub.id);
    const issues: Array<{ severity: string; check: string; message: string }> = sub.dataQuality?.issues ?? [];
    const doc = this.doc(user, `Regional submission v${sub.version}: ${region.name} (${sub.seasonId})`, [['Region', region.name], ['Season', sub.seasonId], ['Version', String(sub.version)], ['Status', status(sub.status)]], [
      { name: 'Receipt', headers: ['Field', 'Value'], rows: [['Receipt number', sub.receiptNo], ['Status', status(sub.status)], ['Payload hash (SHA-256)', sub.payloadHash ?? ''], ['Received by MoA', sub.receivedAt?.toISOString() ?? ''], ['Acknowledged', sub.acknowledgedAt?.toISOString() ?? ''], ['Prepared by', sub.payload?.metadata?.preparedBy ?? '']] },
      { name: 'Summary by fertilizer type (MT)', headers: ['Fertilizer', 'MT'], rows: [...Object.entries<number>(sub.payload?.summary?.byFertilizer ?? {}), ['Total', sub.payload?.summary?.grossDemandMT ?? 0]] },
      { name: 'By zone', headers: ['Zone', 'Total (qtl)', ...types.map(t => `${t} (qtl)`)], rows: zones.map(z => [z.zoneName, z.totalQtl, ...types.map(t => z.lines?.[t] ?? 0)]) },
      { name: 'Pre-submission checks', headers: ['Severity', 'Check', 'Message'], rows: issues.map(i => [i.severity, i.check, i.message]) },
      { name: 'Approval history', headers: ['When', 'Action', 'By', 'Comments', 'Signature'], rows: history.map(h => [h.at, h.action, h.by ?? '', h.comments ?? '', h.signatureId ?? '']) }
    ]);
    return this.file(doc, format, `efmis-regional-submission-${sub.receiptNo}`, region.id);
  }
}
