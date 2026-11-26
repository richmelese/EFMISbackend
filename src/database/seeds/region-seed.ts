/**
 * Shape every region seed module (data/<region>/index.ts) exports. SeedService loops over REGION_SEEDS
 * (data/regions.ts) and needs nothing region-specific: to add a region, create its folder and register it there.
 */

/** Password for every account created by a region seed module (demo only). */
export const REGION_SEED_PASSWORD = 'Password123!';

export type SeedScope = { zone?: string; woreda?: string; kebele?: string };
/** id, full name, email, phone, role, scope */
export type SeedUser = [string, string, string, string, string, SeedScope];

export type SeedKebele = { id: string; name: string; da: string; farmers: number; demandMT: number };
export type SeedZone = { id: string; name: string; woredas: Array<{ id: string; name: string; kebeles: SeedKebele[] }> };

export type SeedFarmer = {
  id: string; name: string; faydaId: string; faydaStatus: string; nationalIdNumber: string; phone: string; gender: string; ageGroup: string | null;
  householdSize: number | null; educationLevel: string | null; primaryOccupation: string | null;
  region: string; zone: string; woreda: string; kebele: string; kebeleId: string; cooperative: string | null;
  submissionDate: string; daName: string; creditScore: number | null; creditArrearsETB: number; telebirrPhone: string; cbeAccount: string | null; photoUrl: string | null;
  approvalLevel: string; notes: string | null; landCertNumber: string; farmSizeHa: number; landTenure: string; irrigationAccess: string; crops: string[];
  demands: Array<{ type: string; requestedQtl: number; recommendedQtl: number; approvedQtl: number | null; status: string }>;
};

/** One zone with its own users and farmers (the pieces an area module is assembled from). */
export type ZoneSeed = { zone: SeedZone; users: SeedUser[]; farmers: SeedFarmer[] };

/** A whole region: its zones plus every user and farmer under them. */
export type RegionSeed = { regionId: string; zones: SeedZone[]; users: SeedUser[]; farmers: SeedFarmer[] };

export const round2 = (n: number) => Number(n.toFixed(2));

/** Kebele rows for a zone's woreda, with farmer count and demand (MT) derived from the seeded farmers. */
export const kebeleSummary = (k: { id: string; name: string; da: string }, farmers: SeedFarmer[]): SeedKebele => {
  const mine = farmers.filter(f => f.kebeleId === k.id);
  return { id: k.id, name: k.name, da: k.da, farmers: mine.length, demandMT: round2(mine.reduce((s, f) => s + f.demands.reduce((t, d) => t + d.requestedQtl, 0), 0) / 10) };
};
