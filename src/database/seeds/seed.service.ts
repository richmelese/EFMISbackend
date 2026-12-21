import { Injectable, Logger } from '@nestjs/common';
import { ensureKebelePcs, ensureWoredaUnions } from '../../modules/admin-units/pc-provision';
import { ConfigService } from '@nestjs/config';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, EntityManager } from 'typeorm';
import * as bcrypt from 'bcryptjs';
import { REGION_SEEDS } from './regions';
import { REGION_SEED_PASSWORD } from './region-seed';
import { REGION_BASE, SYSTEM_METADATA, seedReference } from './reference/reference.seed';
import { USERS } from './users/users.seed';
import { LOGISTICS_USERS, seedLogistics } from './logistics/logistics.seed';
import { RULES } from '../../common/constants/rules';
import { parseStamp } from '../../common/utils/helpers';
import { backfillAdminUnits, backfillUserUnits } from '../../modules/admin-units/admin-unit-backfill';
import { StorageService } from '../../modules/storage/storage.service';
import { TotalsService } from '../../modules/aggregation/totals.service';
import { seasonFromName } from '../../modules/seasons/season-calendar';
import { RbacService } from '../../modules/users/rbac.service';
import { User } from '../../modules/users/entities/user.entity';
import { Region } from '../../modules/admin-units/entities/region.entity';
import { applyRegionBoundaries } from '../../modules/admin-units/region-boundaries';
import { Zone } from '../../modules/admin-units/entities/zone.entity';
import { Woreda } from '../../modules/admin-units/entities/woreda.entity';
import { Kebele } from '../../modules/admin-units/entities/kebele.entity';
import { NsisSoilProfile } from '../../modules/admin-units/entities/nsis-soil-profile.entity';
import { Farmer } from '../../modules/farmers/entities/farmer.entity';
import { FarmerDemand } from '../../modules/farmers/entities/farmer-demand.entity';
import { Farm } from '../../modules/farmers/entities/farm.entity';
import { DemandSubmission } from '../../modules/demand/entities/demand-submission.entity';
import { DemandLine } from '../../modules/demand/entities/demand-line.entity';
import { irrigationOf } from '../../modules/farmers/farmers.service';
import { Warehouse } from '../../modules/logistics/warehouses/entities/warehouse.entities';

export const DEMO_PASSWORD = 'Efmis@2026';
export const DEMO_PIN = '1234';

type Units = {
  kebele: Record<string, { regionId: string; zoneId: string; woredaId: string }>;
  woreda: Record<string, { regionId: string; zoneId: string }>;
  zone: Record<string, { regionId: string }>;
  kebeleByName: Record<string, string>;
};

@Injectable()
export class SeedService {
  private readonly logger = new Logger('Seed');

  constructor(
    @InjectDataSource() private readonly ds: DataSource,
    private readonly config: ConfigService,
    private readonly rbac: RbacService,
    private readonly storage: StorageService,
    private readonly totals: TotalsService
  ) {}

  async isEmpty(): Promise<boolean> {
    return (await this.ds.getRepository(Region).count()) === 0;
  }

  async seedIfEmpty(): Promise<boolean> {
    if (!(await this.isEmpty())) return false;
    await this.seed();
    return true;
  }

  async reset(): Promise<void> {
    await this.ds.dropDatabase();
    await this.ds.runMigrations();
  }

  /** Clean start: Amhara and Oromia units, users and registered farmers, reference data and logistics setup. No demo operations. */
  async seed(): Promise<void> {
    this.logger.log('Seeding EFMIS master data...');
    await this.rbac.syncCatalog();
    await this.ds.transaction(async m => {
      await seedReference(m, this.config.get<number>('kebeleEscalationDays') ?? 7);
      const units = await this.seedHierarchy(m);
      await backfillAdminUnits(m);
      await this.seedSoilProfiles(m);
      await applyRegionBoundaries(m);
      await this.seedUsers(m, units);
      await backfillUserUnits(m);
      await this.seedFarmers(m, units);
      await ensureKebelePcs(m, bcrypt.hashSync(REGION_SEED_PASSWORD, 10), bcrypt.hashSync(DEMO_PIN, 10));
      await ensureWoredaUnions(m, bcrypt.hashSync(DEMO_PASSWORD, 10), bcrypt.hashSync(DEMO_PIN, 10));
      await seedLogistics(m, this.storage);
      for (const [id, , , , , , whCode] of LOGISTICS_USERS) {
        if (whCode) await m.getRepository(User).update({ id }, { warehouseId: (await m.getRepository(Warehouse).findOneByOrFail({ code: whCode })).id });
      }
    });
    await this.rbac.syncCatalog();
    await this.totals.rebuildAll();
    this.logger.log(`Seed complete. Demo password: ${DEMO_PASSWORD} | e-signature PIN: ${DEMO_PIN}`);
  }

  private async seedHierarchy(m: EntityManager): Promise<Units> {
    const units: Units = { kebele: {}, woreda: {}, zone: {}, kebeleByName: {} };
    let zs = 0, ws = 0, ks = 0;
    for (const [i, r] of REGION_BASE.entries()) {
      const rs = REGION_SEEDS.find(x => x.regionId === r.id)!;
      await m.getRepository(Region).insert({
        id: r.id, name: r.name, code: r.code, registeredFarmers: rs.farmers.length, soilDeficiency: r.soilDeficiency,
        historicalUptakeMt: r.historicalUptakeMt, soilNeedIndex: r.soilNeedIndex, creditArrearsEtb: r.creditArrearsEtb, maxFarmSizeHa: RULES.defaultMaxFarmSizeHa, sort: i
      });
      const s = r.soil;
      await m.getRepository(NsisSoilProfile).insert({
        regionId: r.id, nDeficiencyPct: s[0], pDeficiencyPct: s[1], sDeficiencyPct: s[2], bDeficiencyPct: s[3], znDeficiencyPct: s[4], kDeficiencyPct: s[5],
        acidicAreaPct: s[6], avgPh: s[7], organicMatterPct: s[8], droughtRisk: s[9], rainfallAnomalyPct: s[10], recommendedNpsbKgHa: s[11],
        recommendedUreaKgHa: s[12], confidence: s[13], verifiedPct: s[14], soilCores: s[15], dataVersion: 'NSIS-2026.2'
      });
      for (const z of rs.zones) {
        await m.getRepository(Zone).insert({ id: z.id, regionId: r.id, name: z.name, status: 'PENDING', sort: zs++ });
        units.zone[z.id] = { regionId: r.id };
        for (const w of z.woredas) {
          await m.getRepository(Woreda).insert({ id: w.id, zoneId: z.id, name: w.name, status: 'PENDING', sort: ws++ });
          units.woreda[w.id] = { regionId: r.id, zoneId: z.id };
          for (const k of w.kebeles) {
            await m.getRepository(Kebele).insert({ id: k.id, woredaId: w.id, name: k.name, daName: k.da, farmers: k.farmers, demandMt: k.demandMT, status: 'PENDING', sort: ks++ });
            units.kebele[k.id] = { regionId: r.id, zoneId: z.id, woredaId: w.id };
            units.kebeleByName[k.name] = k.id;
          }
        }
      }
    }
    return units;
  }

  /** Each region's seed soil values become its own soil profile, visible and editable on the Agronomy screen. */
  private async seedSoilProfiles(m: EntityManager) {
    for (const r of REGION_BASE) {
      const s = r.soil;
      const profile = {
        deficiencies: { N: s[0], P: s[1], S: s[2], B: s[3], Zn: s[4], K: s[5] },
        acidity: { averagePh: s[7], acidicAreaPct: s[6] },
        organicMatterPct: s[8],
        recommendedRatesKgHa: { NPSB: s[11], UREA: s[12] },
        soilType: 'Nitisol / Vertisol',
        confidence: s[13]
      };
      await m.query(
        `INSERT INTO admin_unit_soil_profiles (unit_id, profile, updated_by) VALUES ($1, $2::jsonb, 'system') ON CONFLICT (unit_id) DO NOTHING`,
        [r.id, JSON.stringify(profile)]
      );
    }
  }

  private async seedUsers(m: EntityManager, units: Units) {
    const passwordHash = bcrypt.hashSync(DEMO_PASSWORD, 10);
    const pinHash = bcrypt.hashSync(DEMO_PIN, 10);
    const regionHash = bcrypt.hashSync(REGION_SEED_PASSWORD, 10);
    const everyone = [
      ...USERS.map(u => ({ u, hash: passwordHash })),
      ...REGION_SEEDS.flatMap(rs => rs.users).map(([id, fullName, email, phone, role, scope]) => ({ u: [id, fullName, email, phone, null, role, '', scope] as (typeof USERS)[number], hash: regionHash }))
    ];
    for (const { u: [id, fullName, email, phone, faydaId, role, title, scope], hash } of everyone) {
      let regionId = scope.region || null, zoneId = scope.zone || null, woredaId = scope.woreda || null;
      const kebeleId = scope.kebele || null;
      if (kebeleId) ({ regionId, zoneId, woredaId } = units.kebele[kebeleId]);
      else if (woredaId) ({ regionId, zoneId } = units.woreda[woredaId]);
      else if (zoneId) ({ regionId } = units.zone[zoneId]);
      await m.getRepository(User).insert({ id, fullName, email, phone, faydaId, passwordHash: hash, pinHash, role, title: title || null, regionId, zoneId, woredaId, kebeleId });
    }
    for (const [id, fullName, email, phone, role, title] of LOGISTICS_USERS) {
      await m.getRepository(User).insert({ id, fullName, email, phone, passwordHash, pinHash, role, title });
    }
  }

  private async seedFarmers(m: EntityManager, units: Units) {
    const seasonId = seasonFromName(SYSTEM_METADATA.currentSeason)?.id || 'MEHER-2026';
    const farmers = REGION_SEEDS.flatMap(rs => rs.farmers);
    // Keep seeded submissions fresh: newest one is 1 day old, others keep their relative gaps (so the 7-day SLA isn't already breached).
    const DAY = 864e5;
    const dayOf = (d: string) => Date.parse(`${d}T00:00:00Z`);
    const newest = Math.max(...farmers.map(f => dayOf(f.submissionDate)));
    const todayUtc = Date.parse(new Date().toISOString().slice(0, 10) + 'T00:00:00Z');
    const freshDate = (d: string) => new Date(todayUtc - DAY - (newest - dayOf(d))).toISOString().slice(0, 10);
    for (const f of farmers) {
      f.submissionDate = freshDate(f.submissionDate);
      const kebeleId = f.kebeleId ?? units.kebeleByName[f.kebele];
      const chain = units.kebele[kebeleId];
      const [first, middle, ...rest] = String(f.name).split(' ');
      const da = await m.getRepository(User).findOne({ where: { fullName: f.daName, role: 'DA' } });
      const created = parseStamp(`${f.submissionDate} 09:00:00`);
      await m.getRepository(Farmer).insert({
        id: f.id, firstName: first, middleName: middle, lastName: rest.join(' '), name: f.name, faydaId: f.faydaId, faydaStatus: f.faydaStatus,
        nationalIdNumber: f.nationalIdNumber, phone: f.phone, gender: f.gender, ageGroup: f.ageGroup, householdSize: f.householdSize,
        educationLevel: f.educationLevel, primaryOccupation: f.primaryOccupation, regionId: chain.regionId, zoneId: chain.zoneId, woredaId: chain.woredaId,
        kebeleId, adminUnitId: kebeleId, region: f.region, zone: f.zone, woreda: f.woreda, kebele: f.kebele, cooperative: f.cooperative,
        submissionDate: f.submissionDate, daUserId: da?.id ?? null, daName: f.daName, creditScore: f.creditScore, creditArrearsEtb: f.creditArrearsETB,
        telebirrPhone: f.telebirrPhone, cbeAccount: f.cbeAccount, photoUrl: f.photoUrl, notes: f.notes, consentGiven: true,
        createdAt: created, updatedAt: created
      });
      const irrigation = /^\s*yes/i.test(f.irrigationAccess || '') ? irrigationOf(true, /\(([^)]*)\)/.exec(f.irrigationAccess)?.[1]) : irrigationOf(false);
      await m.getRepository(Farm).insert({
        id: f.id.replace(/^FARM-/, 'PLOT-'), farmerId: f.id, landCertNumber: f.landCertNumber, landCertStatus: 'VERIFIED', sizeHa: f.farmSizeHa,
        tenure: f.landTenure, ...irrigation, crops: f.crops, createdAt: created, updatedAt: created
      });
      await m.getRepository(FarmerDemand).insert(f.demands.map(d => ({
        farmerId: f.id, type: d.type, requestedQtl: d.requestedQtl, recommendedQtl: d.recommendedQtl, approvedQtl: d.approvedQtl, status: d.status
      })));

      const subId = f.id.replace(/^FARM-/, 'SUB-');
      const totalReq = Number(f.demands.reduce((s, d) => s + (d.requestedQtl || 0), 0).toFixed(2));
      const totalRec = Number(f.demands.reduce((s, d) => s + (d.recommendedQtl || 0), 0).toFixed(2));
      const totalApp = f.demands.some(d => d.approvedQtl !== null && d.approvedQtl !== undefined)
        ? Number(f.demands.reduce((s, d) => s + (d.approvedQtl || 0), 0).toFixed(2))
        : null;

      let subStatus: any = 'SUBMITTED';
      if (/Approved/i.test(f.approvalLevel)) subStatus = 'KEBELE_APPROVED';
      else if (/Revision/i.test(f.approvalLevel)) subStatus = 'REVISION_REQUESTED';
      else if (/Reject/i.test(f.approvalLevel)) subStatus = 'REJECTED';

      await m.getRepository(DemandSubmission).insert({
        id: subId,
        farmerId: f.id,
        seasonId,
        adminUnitId: kebeleId,
        status: subStatus,
        qualityFlags: f.demands.some(d => d.status === 'FLAGGED_ANOMALY')
          ? [{ code: 'EXCESS_DEMAND', severity: 'WARNING', reason: 'Requested quantity exceeds historical uptake' }]
          : [],
        notes: f.notes || null,
        totalRequestedQtl: totalReq,
        totalRecommendedQtl: totalRec,
        totalApprovedQtl: totalApp,
        submittedAt: created,
        submittedBy: da?.id ?? null,
        createdAt: created,
        updatedAt: created
      });

      await m.getRepository(DemandLine).insert(f.demands.map(d => {
        const fertType = d.type === 'NPSB' || d.type === 'NPS' ? 'NPS_B' : d.type;
        return {
          id: `${subId}-${fertType}`,
          submissionId: subId,
          fertilizerType: fertType,
          requestedQtl: d.requestedQtl,
          recommendedQtl: d.recommendedQtl,
          approvedQtl: d.approvedQtl ?? null,
          qualityFlags: d.status === 'FLAGGED_ANOMALY' ? [{ code: 'ANOMALY', severity: 'WARNING' }] : [],
          createdAt: created,
          updatedAt: created
        };
      }));
    }
  }
}
