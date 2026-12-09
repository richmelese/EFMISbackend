import { EntityManager } from 'typeorm';
import { RULES } from '../../../common/constants/rules';
import { Setting } from '../../../modules/settings/entities/setting.entity';
import { Season } from '../../../modules/seasons/entities/season.entity';
import { seasonFromName, seasonStatusRelativeTo } from '../../../modules/seasons/season-calendar';
import { RoleEntity } from '../../../modules/users/entities/role.entity';
import { FertilizerType } from '../../../modules/admin-units/entities/fertilizer-type.entity';
import { LOGISTICS_ROLES } from '../logistics/logistics.seed';

export const SYSTEM_METADATA = {
  version: '2.4.0-Enterprise',
  releaseDate: 'August 2026',
  proclamationRef: 'Proclamation No. 1078/2018 (Digital Signatures)',
  currentSeason: 'Meher 2026',
  seasons: ['Meher 2026', 'Belg 2026', 'Irrigation 2026-27']
};

const ROLES = [
  { id: 'DA', name: 'Development Agent (DA)', level: 'Kebele', desc: 'Farmer data capture, offline registration & demand intake' },
  { id: 'KEBELE', name: 'Kebele Agricultural Officer', level: 'Kebele', desc: 'First-line verification, anomaly detection, kebele signoff' },
  { id: 'WOREDA', name: 'Woreda Agricultural Officer', level: 'Woreda', desc: 'Woreda aggregation, adjustment notes, kebele disaggregation' },
  { id: 'ZONE', name: 'Zone Agricultural Bureau', level: 'Zone', desc: 'Zonal review, NSIS map overlay, scenario modeling' },
  { id: 'REGION', name: 'Regional Bureau of Agriculture (BoA)', level: 'Region', desc: 'Regional demand finalization, quota requests, MoA submission' },
  { id: 'MOA', name: 'Ministry of Agriculture (MoA)', level: 'National', desc: 'Gross national forecast, carry-over deduction, official signoff' },
  { id: 'FTWG', name: 'Fertilizer Technical Working Group', level: 'National', desc: 'Collaborative technical review, voting, consensus & minutes' },
  { id: 'EABC', name: 'EABC Procurement Directorate', level: 'Enterprise', desc: 'Purchase order execution, tenders, supplier contracts, LC & forex' },
  { id: 'PMO', name: "Prime Minister's Office (PMO)", level: 'Executive', desc: 'Executive KPI monitoring, national food security, critical alert SLA' },
  { id: 'ATI', name: 'Agricultural Transformation Institute', level: 'National', desc: 'Demand document co-signatory, farmer registry custodian' },
  { id: 'ECAE', name: 'Ethiopian Conformity Assessment Enterprise', level: 'Enterprise', desc: 'Quality lab results, Certificates of Conformity' },
  { id: 'ADMIN', name: 'Super Admin', level: 'System', desc: 'System administration and user management' },
  { id: 'AUDITOR', name: 'Auditor', level: 'System', desc: 'Read-only access to audit trail and compliance reports' }
];

export const FERTILIZER_TYPES = [
  { code: 'NPS', name: 'NPS (19-38-0+7S)', unit: 'Quintals / MT', color: '#10B981', priceEtbPerQtl: 4700, desc: 'Nitrogen-Phosphorus-Sulfur complex blend' },
  { code: 'NPSB', name: 'NPSB (18.9-37.7-0+6.95S+0.1B)', unit: 'Quintals / MT', color: '#059669', priceEtbPerQtl: 4800, desc: 'Boron-fortified blend for deficient soils' },
  { code: 'UREA', name: 'Urea Granular (46% N)', unit: 'Quintals / MT', color: '#3B82F6', priceEtbPerQtl: 4600, desc: 'High-nitrogen top dressing fertilizer' },
  { code: 'DAP', name: 'DAP (18-46-0)', unit: 'Quintals / MT', color: '#8B5CF6', priceEtbPerQtl: 4900, desc: 'Diammonium Phosphate basal application' },
  { code: 'NPK_ZN', name: 'NPK + Zinc Blends', unit: 'Quintals / MT', color: '#F59E0B', priceEtbPerQtl: 5000, desc: 'Multi-nutrient specialized soil blend' }
];

type SoilRow = [number, number, number, number, number, number, number, number, number, string, number, number, number, string, number, number];

/** The two live regions: base row, quota-factor inputs and the NSIS soil profile. Demand, quota and farmer counts are never seeded. */
export const REGION_BASE: Array<{
  id: string; name: string; code: string; soilDeficiency: string;
  historicalUptakeMt: number; soilNeedIndex: number; creditArrearsEtb: number; soil: SoilRow;
}> = [
  {
    id: 'REG-OROMIA', name: 'Oromia Region', code: 'OR', soilDeficiency: 'N, P, S (High), B (Moderate)',
    historicalUptakeMt: 1002000, soilNeedIndex: 1.0, creditArrearsEtb: 1_200_000_000,
    soil: [72, 81, 64, 38, 29, 6, 31, 5.8, 2.1, 'MODERATE', -8, 100, 120, 'HIGH', 94.2, 6200]
  },
  {
    id: 'REG-AMHARA', name: 'Amhara Region', code: 'AM', soilDeficiency: 'N, P (Very High), S, Zn',
    historicalUptakeMt: 731500, soilNeedIndex: 1.15, creditArrearsEtb: 900_000_000,
    soil: [78, 88, 61, 33, 47, 5, 42, 5.5, 1.8, 'MODERATE', -12, 110, 130, 'HIGH', 93.1, 5100]
  }
];

/** Real configuration only: settings, seasons, roles and fertilizer types. No demo summaries. */
export async function seedReference(m: EntityManager, kebeleEscalationDays: number): Promise<void> {
  const meta = SYSTEM_METADATA;
  const settings: Record<string, unknown> = {
    systemMetadata: { version: meta.version, releaseDate: meta.releaseDate, proclamationRef: meta.proclamationRef, currentSeason: meta.currentSeason, seasons: meta.seasons },
    quotaWeights: RULES.defaultQuotaWeights,
    anomalyThresholdPct: RULES.anomalyThresholdPct,
    maxFarmSizeHa: { default: RULES.defaultMaxFarmSizeHa },
    kebeleEscalationDays
  };
  await m.getRepository(Setting).save(Object.entries(settings).map(([key, value]) => ({ key, value, updatedBy: 'seed' })));

  const current = seasonFromName(meta.currentSeason);
  for (const name of new Set([meta.currentSeason, ...meta.seasons])) {
    const s = seasonFromName(name);
    if (s) await m.getRepository(Season).insert({ ...s, status: seasonStatusRelativeTo(s, current), isCurrent: s.id === current?.id });
  }

  await m.getRepository(RoleEntity).save([...ROLES, ...LOGISTICS_ROLES].map(r => ({ id: r.id, name: r.name, level: r.level, description: r.desc, baseRole: r.id, isSystem: true, active: true })));
  await m.getRepository(FertilizerType).save(
    FERTILIZER_TYPES.map((f, i) => {
      const builtIn = f.code === 'NPSB' || f.code === 'UREA';
      return {
        code: f.code,
        name: f.name,
        unit: f.unit,
        color: f.color,
        priceEtbPerQtl: f.priceEtbPerQtl,
        description: f.desc,
        builtIn,
        active: builtIn,
        sort: builtIn ? (f.code === 'NPSB' ? 1 : 2) : 100 + i
      };
    })
  );
}
