export type UserScope = { region?: string; zone?: string; woreda?: string; kebele?: string };
/** id, full name, email, phone, fayda id, role, title, scope */
export type UserRow = [string, string, string, string, string | null, string, string, UserScope];

/** Federal / system accounts and the two regional bureaus. Zone, woreda, kebele and DA users come from each region's seed module. */
export const USERS: UserRow[] = [
  ['U-ADMIN-01', 'EFMIS System Administrator', 'admin@efmis.gov.et', '0911000001', null, 'ADMIN', 'Super Admin', {}],
  ['U-MOA-01', 'Dr. Melesse Mekonnen', 'melesse.mekonnen@moa.gov.et', '0911000002', 'FAN-1000-2000-3001', 'MOA', 'State Minister, Ministry of Agriculture (FDRE)', {}],
  ['U-MOA-02', 'MoA National Planning Officer', 'admin.moa@efmis.gov.et', '0911234567', 'FAYDA-ETH-8829-4921', 'MOA', 'National Input Planning Directorate', {}],
  ['U-FTWG-01', 'Dr. Kassa Mengistu', 'kassa.mengistu@ftwg.gov.et', '0911000003', null, 'FTWG', 'Chairperson, Fertilizer Technical Working Group', {}],
  ['U-FTWG-02', 'Dr. Tigist Alemu (EIAR)', 'tigist.alemu@ftwg.gov.et', '0911000013', null, 'FTWG', 'FTWG Member, Soil Fertility', {}],
  ['U-ATI-01', 'Dr. Mandefro Nigussie', 'mandefro.nigussie@ati.gov.et', '0911000004', null, 'ATI', 'Director General, Agricultural Transformation Institute', {}],
  ['U-EABC-01', 'EABC Procurement Director', 'procurement@eabc.gov.et', '0911000005', null, 'EABC', 'EABC Procurement Directorate', {}],
  ['U-PMO-01', 'PMO Delivery Unit Analyst', 'delivery@pmo.gov.et', '0911000006', null, 'PMO', "Prime Minister's Office", {}],
  ['U-ECAE-01', 'ECAE Chief Chemist', 'lab@ecae.gov.et', '0911000007', null, 'ECAE', 'ECAE Central Quality Lab', {}],
  ['U-AUD-01', 'Federal Auditor General Office', 'auditor@efmis.gov.et', '0911000008', null, 'AUDITOR', 'Auditor (read-only)', {}],
  ['U-REG-01', 'Oromia BoA Bureau Head', 'boa.oromia@efmis.gov.et', '0911000009', null, 'REGIONAL_BUREAU_HEAD', 'Head, Oromia Bureau of Agriculture', { region: 'REG-OROMIA' }],
  ['U-REG-02', 'Amhara BoA Bureau Head', 'boa.amhara@efmis.gov.et', '0911000010', null, 'REGIONAL_BUREAU_HEAD', 'Head, Amhara Bureau of Agriculture', { region: 'REG-AMHARA' }],
  ['U-REG-EXP-01', 'Oromia Regional Expert', 'expert.oromia@efmis.gov.et', '0911000019', null, 'REGIONAL_EXPERT', 'Oromia Regional Fertilizer & Soil Expert', { region: 'REG-OROMIA' }],
  ['U-REG-EXP-02', 'Amhara Regional Expert', 'expert.amhara@efmis.gov.et', '0911000020', null, 'REGIONAL_EXPERT', 'Amhara Regional Fertilizer & Soil Expert', { region: 'REG-AMHARA' }]
];
