import { buildArea } from './build-area';

/** East Shewa (Oromia): Adama woreda, Wonji Gefersa and Koka Negewo kebeles, 10 registered farmers per kebele. */
export const EAST_SHEWA = buildArea({
  zone: { id: 'ZONE-OR-ESHEWA', name: 'East Shewa Zone' },
  woreda: { id: 'WOR-OR-ADAMA', name: 'Adama' },
  code: 'ES',
  idBase: '6100',
  farmerPrefix: '06',
  farmerPhone: '098',
  userPhone: '097',
  kebeles: [
    { id: 'KEB-OR-ES-01', name: 'Wonji Gefersa', da: 'Bekele Tadesse', officer: 'Wonji Gefersa Kebele Officer' },
    { id: 'KEB-OR-ES-02', name: 'Koka Negewo', da: 'Derese Gudeta', officer: 'Koka Negewo Kebele Officer' }
  ],
  woredaOfficer: 'Adama Woreda Agronomist',
  zoneOfficer: 'East Shewa Zone Director',
  submissionDate: '2026-11-07'
});
