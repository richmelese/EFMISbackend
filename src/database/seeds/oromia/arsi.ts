import { buildArea } from './build-area';

/** Arsi (Oromia): Asella woreda, Kebele 01 and Kebele 02, 10 registered farmers per kebele. */
export const ARSI = buildArea({
  zone: { id: 'ZONE-OR-ARSI', name: 'Arsi Zone (Asella)' },
  woreda: { id: 'WOR-OR-ASELLA', name: 'Asella' },
  code: 'AR',
  idBase: '6200',
  farmerPrefix: '07',
  farmerPhone: '099',
  userPhone: '092',
  kebeles: [
    { id: 'KEB-OR-AR-01', name: 'Kebele 01', da: 'Tolera Bekele', officer: 'Asella Kebele 01 Officer' },
    { id: 'KEB-OR-AR-02', name: 'Kebele 02', da: 'Chaltu Abdi', officer: 'Asella Kebele 02 Officer' }
  ],
  woredaOfficer: 'Asella Woreda Agronomist',
  zoneOfficer: 'Arsi Zone Director',
  submissionDate: '2026-11-07'
});
