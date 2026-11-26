import { kebeleSummary, round2, SeedFarmer, SeedUser, ZoneSeed } from '../region-seed';

const FIRST = ['Abdi', 'Bontu', 'Chaltu', 'Dawit', 'Gadisa', 'Gemechu', 'Hawi', 'Lelisa', 'Megersa', 'Tolera'];
const FATHER = ['Bekele', 'Tadesse', 'Gudeta', 'Wakjira', 'Dinsa', 'Fikadu', 'Negash', 'Terefe', 'Olana', 'Kumsa'];
const GRAND = ['Roba', 'Gemeda', 'Dugassa', 'Jaleta', 'Tufa'];
const FARMERS_PER_KEBELE = 10;

export interface AreaConfig {
  zone: { id: string; name: string };
  woreda: { id: string; name: string };
  /** Short zone code used inside generated ids, e.g. 'ES' */
  code: string;
  /** Four digits used inside generated Fayda / national / land-certificate numbers */
  idBase: string;
  /** Two digits that start every farmer id: FARM-2026-<farmerPrefix>001 */
  farmerPrefix: string;
  /** Three digits that start each farmer phone, and the same for the officers' phones */
  farmerPhone: string;
  userPhone: string;
  kebeles: Array<{ id: string; name: string; da: string; officer: string }>;
  woredaOfficer: string;
  zoneOfficer: string;
  submissionDate: string;
}

/** One Oromia zone: its woreda with two kebeles, their officers and DAs, and deterministic farmers whose demand waits for kebele review. */
export function buildArea(c: AreaConfig): ZoneSeed {
  const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '.').replace(/^\.|\.$/g, '');
  const user = (n: number, name: string, role: string, scope: SeedUser[5], email: string): SeedUser => [
    `U-${role}-OR-${c.code}-${String(n).padStart(2, '0')}`, name, `${email}@efmis.gov.et`, `${c.userPhone}${String(10000000 + n).slice(1)}`, role, scope
  ];
  const users: SeedUser[] = [
    ...c.kebeles.flatMap((k, i) => [
      user(i * 2 + 1, k.da, 'DA', { kebele: k.id }, `da.${slug(k.da)}`),
      user(i * 2 + 2, k.officer, 'KEBELE', { kebele: k.id }, `kebele.${slug(k.name)}`)
    ]),
    user(7, c.woredaOfficer, 'WOREDA', { woreda: c.woreda.id }, `woreda.${slug(c.woreda.name)}`),
    user(8, c.zoneOfficer, 'ZONE', { zone: c.zone.id }, `zone.${slug(c.zone.name)}`)
  ];

  const farmers: SeedFarmer[] = c.kebeles.flatMap((k, ki) =>
    Array.from({ length: FARMERS_PER_KEBELE }, (_, i) => {
      const n = ki + 1;
      const seq = ki * FARMERS_PER_KEBELE + i;
      const num = String(i + 1).padStart(2, '0');
      const size = round2(0.5 + ((seq * 7) % 15) * 0.2);
      const phone = `${c.farmerPhone}${n}0000${num}`;
      const npsb = round2(size * 1.1), urea = round2(size * 1.3);
      return {
        id: `FARM-2026-${c.farmerPrefix}${String(seq + 1).padStart(3, '0')}`,
        name: `${FIRST[(seq * 4 + n) % FIRST.length]} ${FATHER[(seq * 3 + 1) % FATHER.length]} ${GRAND[(seq * 2 + n) % GRAND.length]}`,
        faydaId: `FAN-${c.idBase}-2026-0${n}${num}`,
        faydaStatus: 'VERIFIED_ACTIVE',
        nationalIdNumber: `NID-ET-${c.idBase}${n}${num}${String((seq * 37) % 1000).padStart(3, '0')}`,
        phone, gender: seq % 3 === 0 ? 'Female' : 'Male', ageGroup: ['26-35', '36-45', '46-55', '56-65'][seq % 4],
        householdSize: null, educationLevel: null, primaryOccupation: null,
        region: 'Oromia Region', zone: c.zone.name, woreda: c.woreda.name, kebele: k.name, kebeleId: k.id, cooperative: null,
        submissionDate: c.submissionDate, daName: k.da, creditScore: null, creditArrearsETB: 0, telebirrPhone: phone, cbeAccount: null, photoUrl: null,
        approvalLevel: 'Pending Kebele Review', notes: null, landCertNumber: `NRLAIS-OR-${c.code}-${c.idBase.slice(0, 2)}${n}${num}-2026`, farmSizeHa: size,
        landTenure: 'Owner', irrigationAccess: 'No', crops: ['Teff', 'Wheat'],
        demands: [
          { type: 'NPSB', requestedQtl: npsb, recommendedQtl: npsb, approvedQtl: null, status: 'PENDING_REVIEW' },
          { type: 'UREA', requestedQtl: urea, recommendedQtl: urea, approvedQtl: null, status: 'PENDING_REVIEW' }
        ]
      };
    })
  );

  return {
    zone: { ...c.zone, woredas: [{ ...c.woreda, kebeles: c.kebeles.map(k => kebeleSummary(k, farmers)) }] },
    users,
    farmers
  };
}
