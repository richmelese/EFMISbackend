import { EFMIS_DATA } from './efmis-data';

/**
 * Central Gondar demo area (Amhara): zone, Alefa woreda, Kebele 01 and Kebele 02 with their officers, DAs and 20 registered
 * farmers whose demand waits for kebele review. Captured from the development database on 6 November 2026: ids, emails,
 * phones, farmers and demand quantities unchanged; the zone name "Centerl Gondar" is corrected and the stray PC unit left out.
 * Every account below signs in with GONDAR_PASSWORD and the demo e-signature PIN.
 */
export const GONDAR_PASSWORD = 'Password123!';

const REGION = { id: 'REG-AMHARA', name: 'Amhara Region' };
const ZONE = { id: 'ZONE-ZN-CG', name: 'Central Gondar' };
const WOREDA = { id: 'WOR-WD-ALEFA', name: 'Alefa' };
export const GONDAR_KEBELES = [
  { id: 'KEB-KB-01', name: 'Kebele 01', da: 'Abebe Koyew', crops: ['Teff', 'Wheat'], submissionDate: '2026-11-05' },
  { id: 'KEB-AM-ZN-WD-ALEFA-KB-02', name: 'Kebele 02', da: 'Esubalew Teshager', crops: [] as string[], submissionDate: '2026-11-06' }
];

/** id, full name, email, phone, role, scope */
export const GONDAR_USERS: Array<[string, string, string, string, string, { zone?: string; woreda?: string; kebele?: string }]> = [
  ['U-DA-MW3M3EXPBBDC', 'Abebe Koyew', 'abebe.koyew.da@gmail.com', '0918112122', 'DA', {'kebele': 'KEB-KB-01'}],
  ['U-DA-MW3MBMPQEF1C', 'Esubalew Teshager', 'esuba.teshager.da@gmail.com', '0939121155', 'DA', {'kebele': 'KEB-AM-ZN-WD-ALEFA-KB-02'}],
  ['U-KEBELE-MW3M554U24B7', 'Abebe Koyew', 'abebe.koyew.kb@gmail.com', '0943448822', 'KEBELE', {'kebele': 'KEB-KB-01'}],
  ['U-KEBELE-MW519MV41607', 'Esubalew Teshager', 'esuba.teshager.kb@gmail.com', '0934338877', 'KEBELE', {'kebele': 'KEB-AM-ZN-WD-ALEFA-KB-02'}],
  ['U-WOREDA-MW3M8BMZF038', 'Abebe Koyew', 'abebe.koyew.wd@gmail.com', '0934332213', 'WOREDA', {'woreda': 'WOR-WD-ALEFA'}],
  ['U-ZONE-MW3MAEFQ604D', 'Abebe Koyew', 'abebe.koyew.zn@gmail.com', '0923227766', 'ZONE', {'zone': 'ZONE-ZN-CG'}]
];

/** id, name, fayda id, national id, phone, gender, age group, kebele id, land certificate, size (ha), telebirr phone, [NPSB requested, NPSB recommended, Urea requested, Urea recommended] (qtl) */
type FarmerRow = [string, string, string, string, string, string, string | null, string, string, number, string, [number, number, number, number]];
const FARMERS: FarmerRow[] = [
  ['FARM-2026-04825', 'Lemma Kebede Wolde', 'FAN-4101-2026-0101', 'NID-ET-33492578', '0941010101', 'Male', '56-65', 'KEB-KB-01', 'NRLAIS-AM-CG-41001-2026', 5.3, '0941010101', [5.3, 5.83, 6.36, 6.89]],
  ['FARM-2026-04826', 'Tsehay Kebede Desta', 'FAN-4101-2026-0102', 'NID-ET-79857617', '0941010102', 'Male', '56-65', 'KEB-KB-01', 'NRLAIS-AM-CG-41002-2026', 2.3, '0941010102', [2.53, 2.53, 2.99, 2.99]],
  ['FARM-2026-04827', 'Hirut Ayana Tadesse', 'FAN-4101-2026-0103', 'NID-ET-49276308', '0941010103', 'Male', '56-65', 'KEB-KB-01', 'NRLAIS-AM-CG-41003-2026', 1.4, '0941010103', [1.54, 1.54, 1.82, 1.82]],
  ['FARM-2026-04828', 'Tsehay Girma Wolde', 'FAN-4101-2026-0104', 'NID-ET-30796303', '0941010104', 'Female', '26-35', 'KEB-KB-01', 'NRLAIS-AM-CG-41004-2026', 6.3, '0941010104', [6.93, 6.93, 8.19, 8.19]],
  ['FARM-2026-04829', 'Abebe Kebede Roba', 'FAN-4101-2026-0105', 'NID-ET-86617766', '0941010105', 'Male', '26-35', 'KEB-KB-01', 'NRLAIS-AM-CG-41005-2026', 4.0, '0941010105', [4.4, 4.4, 5.2, 5.2]],
  ['FARM-2026-04830', 'Aster Tolosa Wolde', 'FAN-4101-2026-0106', 'NID-ET-04346098', '0941010106', 'Female', '56-65', 'KEB-KB-01', 'NRLAIS-AM-CG-41006-2026', 0.6, '0941010106', [0.66, 0.66, 0.78, 0.78]],
  ['FARM-2026-04831', 'Abebe Tolosa Wolde', 'FAN-4101-2026-0107', 'NID-ET-06991931', '0941010107', 'Male', '56-65', 'KEB-KB-01', 'NRLAIS-AM-CG-41007-2026', 1.6, '0941010107', [1.76, 1.76, 2.08, 2.08]],
  ['FARM-2026-04832', 'Aster Kebede Alemu', 'FAN-4101-2026-0108', 'NID-ET-26408267', '0941010108', 'Female', '56-65', 'KEB-KB-01', 'NRLAIS-AM-CG-41008-2026', 0.6, '0941010108', [0.66, 0.66, 0.78, 0.78]],
  ['FARM-2026-04833', 'Abebe Ayana Desta', 'FAN-4101-2026-0109', 'NID-ET-61895061', '0941010109', 'Male', '56-65', 'KEB-KB-01', 'NRLAIS-AM-CG-41009-2026', 0.5, '0941010109', [0.55, 0.55, 0.65, 0.65]],
  ['FARM-2026-04834', 'Hirut Ayana Desta', 'FAN-4101-2026-0110', 'NID-ET-77624896', '0941010110', 'Male', '46-55', 'KEB-KB-01', 'NRLAIS-AM-CG-41010-2026', 1.8, '0941010110', [1.98, 1.98, 2.34, 2.34]],
  ['FARM-2026-04835', 'Abebe Tolosa Wolde', 'FAN-7410-2020-1001', 'NID-ET-06467518', '0911200101', 'Male', null, 'KEB-AM-ZN-WD-ALEFA-KB-02', 'NRLAIS-AM-AL-202001-2026', 1.05, '0911200101', [1.16, 1.16, 1.37, 1.37]],
  ['FARM-2026-04836', 'Lemma Kebede Roba', 'FAN-7410-2020-1002', 'NID-ET-74366038', '0911200102', 'Male', null, 'KEB-AM-ZN-WD-ALEFA-KB-02', 'NRLAIS-AM-AL-202002-2026', 1.3, '0911200102', [1.43, 1.43, 1.69, 1.69]],
  ['FARM-2026-04837', 'Dawit Bekele Tadesse', 'FAN-7410-2020-1003', 'NID-ET-74796367', '0911200103', 'Male', null, 'KEB-AM-ZN-WD-ALEFA-KB-02', 'NRLAIS-AM-AL-202003-2026', 1.55, '0911200103', [1.71, 1.71, 2.02, 2.02]],
  ['FARM-2026-04838', 'Hirut Kebede Alemu', 'FAN-7410-2020-1004', 'NID-ET-92284242', '0911200104', 'Male', null, 'KEB-AM-ZN-WD-ALEFA-KB-02', 'NRLAIS-AM-AL-202004-2026', 1.8, '0911200104', [1.98, 1.98, 2.34, 2.34]],
  ['FARM-2026-04839', 'Lemma Haile Wolde', 'FAN-7410-2020-1005', 'NID-ET-72782758', '0911200105', 'Male', null, 'KEB-AM-ZN-WD-ALEFA-KB-02', 'NRLAIS-AM-AL-202005-2026', 2.05, '0911200105', [2.26, 2.26, 2.67, 2.67]],
  ['FARM-2026-04840', 'Abebe Kebede Wolde', 'FAN-7410-2020-1006', 'NID-ET-80502595', '0911200106', 'Female', null, 'KEB-AM-ZN-WD-ALEFA-KB-02', 'NRLAIS-AM-AL-202006-2026', 2.3, '0911200106', [2.53, 2.53, 2.99, 2.99]],
  ['FARM-2026-04841', 'Abebe Haile Tadesse', 'FAN-7410-2020-1007', 'NID-ET-44275101', '0911200107', 'Female', null, 'KEB-AM-ZN-WD-ALEFA-KB-02', 'NRLAIS-AM-AL-202007-2026', 2.55, '0911200107', [2.81, 2.81, 3.32, 3.32]],
  ['FARM-2026-04842', 'Meseret Ayana Tadesse', 'FAN-7410-2020-1008', 'NID-ET-19867933', '0911200108', 'Male', null, 'KEB-AM-ZN-WD-ALEFA-KB-02', 'NRLAIS-AM-AL-202008-2026', 2.8, '0911200108', [3.08, 3.08, 3.64, 3.64]],
  ['FARM-2026-04843', 'Lemma Haile Tadesse', 'FAN-7410-2020-1009', 'NID-ET-76316672', '0911200109', 'Female', null, 'KEB-AM-ZN-WD-ALEFA-KB-02', 'NRLAIS-AM-AL-202009-2026', 3.05, '0911200109', [3.36, 3.36, 3.97, 3.97]],
  ['FARM-2026-04844', 'Meseret Girma Desta', 'FAN-7410-2020-1010', 'NID-ET-33586148', '0911200110', 'Female', null, 'KEB-AM-ZN-WD-ALEFA-KB-02', 'NRLAIS-AM-AL-202010-2026', 3.3, '0911200110', [3.63, 3.63, 4.29, 4.29]]
];

const round = (n: number) => Number(n.toFixed(2));

/** The registry entries in the shape of EFMIS_DATA.farmerRegistry: every request is pending at the kebele. */
export const GONDAR_FARMERS = FARMERS.map(([id, name, faydaId, nationalIdNumber, phone, gender, ageGroup, kebeleId, landCertNumber, farmSizeHa, telebirrPhone, [np, npRec, ur, urRec]]) => {
  const k = GONDAR_KEBELES.find(x => x.id === kebeleId)!;
  return {
    id, name, faydaId, faydaStatus: 'VERIFIED_ACTIVE', nationalIdNumber, phone, gender, ageGroup, householdSize: null, educationLevel: null, primaryOccupation: null,
    region: REGION.name, zone: ZONE.name, woreda: WOREDA.name, kebele: k.name, kebeleId, cooperative: null,
    submissionDate: k.submissionDate, daName: k.da, creditScore: null, creditArrearsETB: 0, telebirrPhone, cbeAccount: null, photoUrl: null,
    approvalLevel: 'Pending Kebele Review', notes: null, landCertNumber, farmSizeHa, landTenure: 'Owner', irrigationAccess: 'No', crops: k.crops,
    demands: [
      { type: 'NPSB', requestedQtl: np, recommendedQtl: npRec, approvedQtl: null, status: 'PENDING_REVIEW' },
      { type: 'UREA', requestedQtl: ur, recommendedQtl: urRec, approvedQtl: null, status: 'PENDING_REVIEW' }
    ]
  };
});

/** The zone in the shape of EFMIS_DATA.regions[].zones[] (the legacy hierarchy the seed turns into admin units). */
export const GONDAR_ZONE = {
  ...ZONE,
  woredas: [{
    ...WOREDA,
    kebeles: GONDAR_KEBELES.map(k => {
      const mine = GONDAR_FARMERS.filter(f => f.kebeleId === k.id);
      return { id: k.id, name: k.name, da: k.da, farmers: mine.length, demandMT: round(mine.reduce((s, f) => s + f.demands.reduce((t, d) => t + d.requestedQtl, 0), 0) / 10) };
    })
  }]
};

/** EFMIS_DATA.regions with the Central Gondar zone added to Amhara. */
export const regionsWithGondar = (regions: typeof EFMIS_DATA.regions): any[] =>
  (regions as any[]).map(r => (r.id === REGION.id ? { ...r, zones: [...r.zones, GONDAR_ZONE] } : r));
