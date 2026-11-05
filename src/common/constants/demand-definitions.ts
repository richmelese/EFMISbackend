/** Meaning of the demand totals' stages and units, shown in drill-down and package exports. */
export const DEMAND_DEFINITIONS: Array<[string, string]> = [
  ['Quantities', 'Quintals (qtl) and metric tonnes (MT); 1 MT = 10 qtl'],
  ['KEBELE_APPROVED', 'Requests the kebele approved (approved lines); pending, partially approved, returned and rejected requests and deleted farmers are left out'],
  ['WOREDA_APPROVED', 'Kebele packages the woreda approved, after the woreda adjustments'],
  ['ZONE_APPROVED', 'Woreda packages the zone approved, after the zone adjustments (from the woreda level up)'],
  ['Farmers', 'Distinct farmers whose approved demand is counted'],
  ['Source', 'demand_totals, kept up to date on every approval and rebuilt and reconciled nightly']
];
