import { kebeleSummary, round2, SeedFarmer, SeedUser, ZoneSeed } from '../region-seed';

/**
 * East Gojjam (Amhara): zone, Debre Markos Zuria woreda, Kebele 01 and Kebele 02, each with a DA and a kebele officer,
 * plus a woreda and a zone officer, and 15 registered farmers per kebele whose demand waits for kebele review.
 */
const REGION = { name: 'Amhara Region' };
const ZONE = { id: 'ZONE-AM-EGOJJAM', name: 'East Gojjam Zone' };
const WOREDA = { id: 'WOR-AM-DEBREM', name: 'Debre Markos Zuria' };
const FARMERS_PER_KEBELE = 15;

const KEBELES = [
  { id: 'KEB-EG-01', name: 'Kebele 01', da: 'Samuel Tiruneh', n: 1, submissionDate: '2026-11-07' },
  { id: 'KEB-EG-02', name: 'Kebele 02', da: 'Salh Seid', n: 2, submissionDate: '2026-11-07' }
];

/** id, full name, email, phone, role, scope */
const USERS: SeedUser[] = [
  ['U-DA-EG-01', 'Samuel Tiruneh', 'samuel.tiruneh.da@gmail.com', '0961000001', 'DA', { kebele: 'KEB-EG-01' }],
  ['U-DA-EG-02', 'Salh Seid', 'salh.seid.da@gmail.com', '0961000002', 'DA', { kebele: 'KEB-EG-02' }],
  ['U-KEBELE-EG-01', 'Samuel Tiruneh', 'samuel.tiruneh.kb@gmail.com', '0961000003', 'KEBELE', { kebele: 'KEB-EG-01' }],
  ['U-KEBELE-EG-02', 'Salh Seid', 'salh.seid.kb@gmail.com', '0961000004', 'KEBELE', { kebele: 'KEB-EG-02' }],
  ['U-WOREDA-EG-01', 'Samuel Tiruneh', 'samuel.tiruneh.wd@gmail.com', '0961000005', 'WOREDA', { woreda: 'WOR-AM-DEBREM' }],
  ['U-ZONE-EG-01', 'Samuel Tiruneh', 'samuel.tiruneh.zn@gmail.com', '0961000006', 'ZONE', { zone: 'ZONE-AM-EGOJJAM' }]
];

const FIRST = ['Abebe', 'Almaz', 'Aster', 'Belay', 'Birhanu', 'Chaltu', 'Dawit', 'Endale', 'Fantu', 'Getachew', 'Hirut', 'Lemma', 'Meseret', 'Tsehay', 'Yohannes'];
const FATHER = ['Kebede', 'Tadesse', 'Alemu', 'Wolde', 'Haile', 'Desta', 'Girma', 'Bekele', 'Mengesha', 'Ayana'];
const GRAND = ['Tadesse', 'Wolde', 'Desta', 'Roba', 'Alemu'];
const round = round2;

/** Deterministic farmers: 15 per kebele, sizes 0.5-3.3 ha, NPSB 110 kg/ha and Urea 130 kg/ha requested. */
const farmers: SeedFarmer[] = KEBELES.flatMap(k =>
  Array.from({ length: FARMERS_PER_KEBELE }, (_, i) => {
    const seq = (k.n - 1) * FARMERS_PER_KEBELE + i;
    const num = String(i + 1).padStart(2, '0');
    const size = round(0.5 + ((seq * 7) % 15) * 0.2);
    const phone = `095${k.n}0000${num}`;
    const npsb = round(size * 1.1), urea = round(size * 1.3);
    return {
      id: `FARM-2026-05${String(seq + 1).padStart(3, '0')}`,
      name: `${FIRST[(seq * 4 + k.n) % FIRST.length]} ${FATHER[(seq * 3 + 1) % FATHER.length]} ${GRAND[(seq * 2 + k.n) % GRAND.length]}`,
      faydaId: `FAN-5200-2026-0${k.n}${num}`,
      faydaStatus: 'VERIFIED_ACTIVE',
      nationalIdNumber: `NID-ET-5200${k.n}${num}${String(seq * 37 % 1000).padStart(3, '0')}`,
      phone, gender: seq % 3 === 0 ? 'Female' : 'Male', ageGroup: ['26-35', '36-45', '46-55', '56-65'][seq % 4],
      householdSize: null, educationLevel: null, primaryOccupation: null,
      region: REGION.name, zone: ZONE.name, woreda: WOREDA.name, kebele: k.name, kebeleId: k.id, cooperative: null,
      submissionDate: k.submissionDate, daName: k.da, creditScore: null, creditArrearsETB: 0, telebirrPhone: phone, cbeAccount: null, photoUrl: null,
      approvalLevel: 'Pending Kebele Review', notes: null, landCertNumber: `NRLAIS-AM-EG-52${k.n}${num}-2026`, farmSizeHa: size,
      landTenure: 'Owner', irrigationAccess: 'No', crops: ['Teff', 'Wheat'],
      demands: [
        { type: 'NPSB', requestedQtl: npsb, recommendedQtl: npsb, approvedQtl: null, status: 'PENDING_REVIEW' },
        { type: 'UREA', requestedQtl: urea, recommendedQtl: urea, approvedQtl: null, status: 'PENDING_REVIEW' }
      ]
    };
  })
);

export const EAST_GOJJAM: ZoneSeed = {
  zone: { ...ZONE, woredas: [{ ...WOREDA, kebeles: KEBELES.map(k => kebeleSummary(k, farmers)) }] },
  users: USERS,
  farmers
};
