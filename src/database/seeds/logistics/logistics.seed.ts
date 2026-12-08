import { createHash } from 'crypto';
import { EntityManager } from 'typeorm';
import { DEFAULT_LOGISTICS_THRESHOLDS } from '../../../modules/logistics/logistics.constants';
import { Setting } from '../../../modules/settings/entities/setting.entity';
import { Driver, DriverDocument } from '../../../modules/logistics/drivers/entities/driver.entities';
import { GpsDevice, GpsDeviceAssignment, Truck, TruckLocation, VehicleType } from '../../../modules/logistics/fleet/entities/fleet.entities';
import { Product, Warehouse } from '../../../modules/logistics/warehouses/entities/warehouse.entities';
import { Geofence, Route, RouteMilestone } from '../../../modules/logistics/routing/entities/routing.entities';
import { polylineLengthKm, LatLng } from '../../../common/utils/geo';
import { StorageService } from '../../../modules/storage/storage.service';
import { objectKey } from '../../../modules/storage/storage.types';

function placeholderPdf(title: string): Buffer {
  const text = title.replace(/[()\\]/g, '');
  return Buffer.from(`%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 300 120]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>endobj\n4 0 obj<</Length ${text.length + 40}>>stream\nBT /F1 12 Tf 20 60 Td (${text}) Tj ET\nendstream endobj\n5 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n`, 'latin1');
}

/** Amhara and Oromia hubs plus the Djibouti port that every import corridor starts from. No stock is seeded: balances start at zero. */
const WAREHOUSES: Array<{ code: string; name: string; kind: string; lat: number; lng: number; capacity: number; regionId: string | null; adminUnitId: string; address: string }> = [
  { code: 'WH-MOJO', name: 'Mojo Central Mega-Hub', kind: 'CENTRAL_HUB', lat: 8.5873, lng: 39.1213, capacity: 150000, regionId: 'REG-OROMIA', adminUnitId: 'ET', address: 'Mojo Dry Port, East Shewa' },
  { code: 'WH-NAZRET', name: 'Nazret Buffer Depot', kind: 'REGIONAL_DEPOT', lat: 8.5263, lng: 39.2583, capacity: 100000, regionId: 'REG-OROMIA', adminUnitId: 'REG-OROMIA', address: 'Adama (Nazret) industrial zone' },
  { code: 'WH-ADAMA-UNION', name: 'Adama Union Store (PC-882 hub)', kind: 'UNION_STORE', lat: 8.5510, lng: 39.2890, capacity: 8000, regionId: 'REG-OROMIA', adminUnitId: 'UNI-OR-ADAMA', address: 'Adama Farmers Cooperative Union' },
  { code: 'WH-ASELLA-UNION', name: 'Asella Union Store (Oromia PC Hub)', kind: 'UNION_STORE', lat: 7.9500, lng: 39.1330, capacity: 5000, regionId: 'REG-OROMIA', adminUnitId: 'UNI-OR-ASELLA', address: 'Asella, Arsi Zone, Oromia' },
  { code: 'WH-KOMBOLCHA', name: 'Kombolcha Regional Hub', kind: 'REGIONAL_DEPOT', lat: 11.0849, lng: 39.7292, capacity: 80000, regionId: 'REG-AMHARA', adminUnitId: 'REG-AMHARA', address: 'Kombolcha, South Wollo' },
  { code: 'WH-DEBREM-UNION', name: 'Debre Markos Union Store (Amhara PC Hub)', kind: 'UNION_STORE', lat: 10.3340, lng: 37.7270, capacity: 5000, regionId: 'REG-AMHARA', adminUnitId: 'UNI-AM-DEBREM', address: 'Debre Markos Zuria, East Gojjam, Amhara' },
  { code: 'WH-ALEFA-UNION', name: 'Alefa Union Store (Amhara PC Hub)', kind: 'UNION_STORE', lat: 11.8830, lng: 36.9330, capacity: 4000, regionId: 'REG-AMHARA', adminUnitId: 'UNI-AM-ALEFA', address: 'Alefa, Central Gondar, Amhara' },
  { code: 'WH-DJIBOUTI', name: 'Djibouti DMP Port Terminal', kind: 'PORT', lat: 11.5951, lng: 43.1253, capacity: 300000, regionId: null, adminUnitId: 'ET', address: 'Doraleh Multipurpose Port, Djibouti' }
];

const PRODUCTS: Array<[string, string]> = [
  ['NPSB', 'NPSB (18.9-37.7-0+6.95S+0.1B)'],
  ['UREA', 'Urea Granular (46% N)'],
  ['NPS', 'NPS (19-38-0+7S)'],
  ['DAP', 'DAP (18-46-0)']
];

const CORRIDOR = {
  djiboutiToAdama: [[11.5951, 43.1253], [11.72, 41.83], [11.505, 41.2], [9.35, 40.13], [8.98, 40.17], [8.54, 39.27], [8.5873, 39.1213]] as LatLng[],
  djiboutiToKombolcha: [[11.5951, 43.1253], [11.72, 41.83], [11.75, 40.98], [11.1, 39.95], [11.0849, 39.7292]] as LatLng[],
  mojoToNazret: [[8.5873, 39.1213], [8.5263, 39.2583]] as LatLng[],
  nazretToAdamaUnion: [[8.5263, 39.2583], [8.551, 39.289]] as LatLng[],
  nazretToAsellaUnion: [[8.5263, 39.2583], [7.95, 39.133]] as LatLng[],
  kombolchaToDebrem: [[11.0849, 39.7292], [10.334, 37.727]] as LatLng[],
  kombolchaToAlefa: [[11.0849, 39.7292], [11.883, 36.933]] as LatLng[]
};

const now = () => new Date();

/** Setup plus a sample fleet and drivers, all AVAILABLE. No stock, shipments or trips. */
export async function seedLogistics(m: EntityManager, storage: StorageService): Promise<void> {
  await m.getRepository(Setting).save({ key: 'logisticsThresholds', value: DEFAULT_LOGISTICS_THRESHOLDS, updatedBy: 'seed' });

  await m.getRepository(Product).save(PRODUCTS.map(([sku, name]) => ({ sku, name, unit: 'MT', cargoType: 'BAGGED_FERTILIZER' })));

  const wh: Record<string, Warehouse> = {};
  for (const [i, w] of WAREHOUSES.entries()) {
    // Migration 1793800005000 already inserts some union stores (e.g. WH-ASELLA-UNION) on a fresh database: update those instead of inserting duplicates.
    const existing = await m.getRepository(Warehouse).findOneBy({ code: w.code });
    wh[w.code] = await m.getRepository(Warehouse).save({
      ...(existing ? { id: existing.id } : {}),
      code: w.code, name: w.name, kind: w.kind, address: w.address, latitude: w.lat, longitude: w.lng, capacityMt: w.capacity, regionId: w.regionId, adminUnitId: w.adminUnitId, status: 'ACTIVE', sort: i
    });
  }

  const gf: Record<string, Geofence> = {};
  for (const w of Object.values(wh)) {
    gf[w.code] = await m.getRepository(Geofence).save({
      name: `${w.name} gate`, kind: w.kind === 'PORT' ? 'PORT' : 'WAREHOUSE', shape: 'CIRCLE', centerLat: w.latitude, centerLng: w.longitude, radiusM: 1500, warehouseId: w.id, minConsecutivePoints: 2
    });
  }
  gf.GALAFI = await m.getRepository(Geofence).save({ name: 'Galafi Border Crossing', kind: 'BORDER', shape: 'CIRCLE', centerLat: 11.72, centerLng: 41.83, radiusM: 2000, minConsecutivePoints: 2 });
  gf.AWASH = await m.getRepository(Geofence).save({ name: 'Awash Weighbridge Checkpoint', kind: 'CHECKPOINT', shape: 'CIRCLE', centerLat: 8.98, centerLng: 40.17, radiusM: 1500, minConsecutivePoints: 2 });
  gf.MILLE = await m.getRepository(Geofence).save({ name: 'Mille Weighbridge', kind: 'CHECKPOINT', shape: 'CIRCLE', centerLat: 11.505, centerLng: 41.2, radiusM: 1500, minConsecutivePoints: 2 });

  const mkRoute = async (code: string, name: string, from: string, to: string, geometry: LatLng[], milestones: Array<[string, Geofence, number]>) => {
    const distanceKm = Math.round(polylineLengthKm(geometry) * 10) / 10;
    const route = await m.getRepository(Route).save({
      code, name, originWarehouseId: wh[from].id, destinationWarehouseId: wh[to].id, geometry, distanceKm,
      estimatedDurationMin: Math.round((distanceKm / DEFAULT_LOGISTICS_THRESHOLDS.averageSpeedKmh) * 60), corridorWidthKm: 3, geometrySource: 'MANUAL', createdBy: 'seed'
    });
    for (const [i, [mname, geofence, offset]] of milestones.entries()) {
      await m.getRepository(RouteMilestone).insert({ routeId: route.id, sequence: i + 1, name: mname, geofenceId: geofence.id, expectedOffsetMin: offset, toleranceMin: 90 });
    }
  };
  await mkRoute('RT-DJI-MOJO', 'Djibouti DMP → Mojo Central Hub', 'WH-DJIBOUTI', 'WH-MOJO', CORRIDOR.djiboutiToAdama,
    [['Galafi border', gf.GALAFI, 240], ['Mille weighbridge', gf.MILLE, 330], ['Awash weighbridge', gf.AWASH, 840], ['Mojo hub gate', gf['WH-MOJO'], 1080]]);
  await mkRoute('RT-DJI-KOMB', 'Djibouti DMP → Kombolcha Hub', 'WH-DJIBOUTI', 'WH-KOMBOLCHA', CORRIDOR.djiboutiToKombolcha,
    [['Galafi border', gf.GALAFI, 240], ['Kombolcha hub gate', gf['WH-KOMBOLCHA'], 900]]);
  await mkRoute('RT-MOJO-NAZ', 'Mojo Central → Nazret Buffer Depot', 'WH-MOJO', 'WH-NAZRET', CORRIDOR.mojoToNazret,
    [['Nazret depot gate', gf['WH-NAZRET'], 45]]);
  await mkRoute('RT-NAZ-ADAMA', 'Nazret Depot → Adama Union Store', 'WH-NAZRET', 'WH-ADAMA-UNION', CORRIDOR.nazretToAdamaUnion,
    [['Adama Union gate', gf['WH-ADAMA-UNION'], 25]]);
  await mkRoute('RT-NAZ-ASELLA', 'Nazret Buffer → Asella Union Store', 'WH-NAZRET', 'WH-ASELLA-UNION', CORRIDOR.nazretToAsellaUnion,
    [['Asella Union gate', gf['WH-ASELLA-UNION'], 90]]);
  await mkRoute('RT-KOMB-DEBREM', 'Kombolcha Regional → Debre Markos Union Store', 'WH-KOMBOLCHA', 'WH-DEBREM-UNION', CORRIDOR.kombolchaToDebrem,
    [['Debre Markos Union gate', gf['WH-DEBREM-UNION'], 540]]);
  await mkRoute('RT-KOMB-ALEFA', 'Kombolcha Regional → Alefa Union Store', 'WH-KOMBOLCHA', 'WH-ALEFA-UNION', CORRIDOR.kombolchaToAlefa,
    [['Alefa Union gate', gf['WH-ALEFA-UNION'], 480]]);

  const heavy = await m.getRepository(VehicleType).save({ code: 'HGV-40', name: 'Heavy goods truck & trailer', maxCapacityValue: 55, capacityUnit: 'MT', allowedLicenceClasses: ['CE'], cargoTypes: ['BAGGED_FERTILIZER', 'BULK'] });
  await m.getRepository(VehicleType).save({ code: 'MGV-20', name: 'Medium rigid truck (20 MT)', maxCapacityValue: 25, capacityUnit: 'MT', allowedLicenceClasses: ['C', 'CE'], cargoTypes: ['BAGGED_FERTILIZER'] });

  const licenceExpiry = (days: number) => new Date(Date.now() + days * 864e5).toISOString().slice(0, 10);
  const driverSpecs: Array<[string, string, string, string, string, string, string, number, string | null]> = [
    ['ESLSE-DRV-0418', 'Tadesse', 'Hailu', '0911804418', 'ET-DL-0418-2019', 'CE', 'ESLSE', 900, 'U-DRV-01'],
    ['ESLSE-DRV-0522', 'Kibret', 'Mengistu', '0911800522', 'ET-DL-0522-2018', 'CE', 'ESLSE', 700, 'U-DRV-02'],
    ['TRN-DRV-1093', 'Ahmed', 'Nur', '0911801093', 'ET-DL-1093-2020', 'CE', 'Awash Transport PLC', 600, null],
    ['TRN-DRV-1381', 'Girma', 'Belay', '0911801381', 'ET-DL-1381-2017', 'CE', 'Abay Logistics PLC', 500, null],
    ['ESLSE-DRV-0610', 'Solomon', 'Kebede', '0911800610', 'ET-DL-0610-2021', 'CE', 'ESLSE', 820, 'U-DRV-03'],
    ['ESLSE-DRV-0733', 'Hana', 'Tesfaye', '0911800733', 'ET-DL-0733-2016', 'C', 'ESLSE', 20, null]
  ];
  for (const [employeeNumber, firstName, lastName, phone, licenceNumber, licenceClass, employer, days, userId] of driverSpecs) {
    const d = await m.getRepository(Driver).save({
      employeeNumber, firstName, lastName, phone, licenceNumber, licenceClass, licenceExpiryDate: licenceExpiry(days), employer, userId,
      verificationStatus: 'VERIFIED', employmentStatus: 'ACTIVE', availabilityStatus: 'AVAILABLE',
      emergencyContactName: `${firstName} family`, emergencyContactPhone: '0911000999', certifications: [{ name: 'Dangerous & bulk cargo handling', expiresAt: licenceExpiry(days + 200) }]
    });
    const pdf = placeholderPdf(`Demo driving licence ${licenceNumber} - ${firstName} ${lastName}`);
    const hash = createHash('sha256').update(pdf).digest('hex');
    const stored = await storage.put('DRIVER_DOCUMENTS', objectKey(d.id, 'licence-demo.pdf'), pdf, { mimeType: 'application/pdf', sha256: hash });
    await m.getRepository(DriverDocument).insert({
      driverId: d.id, documentType: 'LICENCE', secureStorageKey: stored.key, fileName: `${employeeNumber}-licence.pdf`, mimeType: 'application/pdf',
      sizeBytes: pdf.length, sha256: hash, issuedAt: '2022-01-15', expiresAt: d.licenceExpiryDate, verificationStatus: 'VERIFIED', verifiedBy: 'seed', verifiedAt: now()
    });
  }

  const fleet: Array<{ fleetCode: string; plate: string; ownership: string; transporter: string | null; at: string; imei: string }> = [
    { fleetCode: 'ESLSE-TRK-8819', plate: '3-ET-89412', ownership: 'ESLSE', transporter: null, at: 'WH-MOJO', imei: '352093100004418' },
    { fleetCode: 'ESLSE-TRK-9042', plate: '3-ET-71028', ownership: 'ESLSE', transporter: null, at: 'WH-KOMBOLCHA', imei: '352093100004419' },
    { fleetCode: 'PRIVATE-TRK-109', plate: '3-ET-65419', ownership: 'PRIVATE_TRANSPORTER', transporter: 'Awash Transport PLC', at: 'WH-NAZRET', imei: '352093100004420' },
    { fleetCode: 'PRIVATE-TRK-381', plate: '3-ET-48190', ownership: 'PRIVATE_TRANSPORTER', transporter: 'Abay Logistics PLC', at: 'WH-KOMBOLCHA', imei: '352093100004421' },
    { fleetCode: 'ESLSE-TRK-9100', plate: '3-ET-90011', ownership: 'ESLSE', transporter: null, at: 'WH-MOJO', imei: '352093100009100' }
  ];
  for (const [i, s] of fleet.entries()) {
    const at = wh[s.at];
    const t = await m.getRepository(Truck).save({
      fleetCode: s.fleetCode, plateNumber: s.plate, vehicleTypeId: heavy.id, capacityValue: 50, capacityUnit: 'MT', ownership: s.ownership, transporterName: s.transporter,
      operationalStatus: 'ACTIVE', availabilityStatus: 'AVAILABLE', lastLat: at.latitude, lastLng: at.longitude, lastSpeedKmh: 0, lastHeading: 0, lastPositionAt: now(), stationarySince: null
    });
    const device = await m.getRepository(GpsDevice).save({
      provider: 'TRACCAR', providerDeviceId: s.imei, imei: s.imei, model: i % 2 ? 'Teltonika FMC130' : 'Teltonika FMB920', simNumber: `09${String(10000000 + i * 7919).slice(0, 8)}`,
      truckId: t.id, deviceStatus: 'ACTIVE', connectivity: 'ONLINE', lastSeenAt: now(), lastPositionRecordedAt: now()
    });
    await m.getRepository(GpsDeviceAssignment).insert({ deviceId: device.id, truckId: t.id, assignedAt: new Date(Date.now() - 30 * 864e5), assignedBy: 'seed', reason: 'Initial installation' });
    await m.getRepository(TruckLocation).insert({
      truckId: t.id, deviceId: device.id, latitude: at.latitude!, longitude: at.longitude!, speedKmh: 0, heading: 0, recordedAt: now(), receivedAt: now(), source: 'TRACCAR_WEBHOOK', providerPositionId: `seed-${i}`
    });
  }
}

export const LOGISTICS_USERS: Array<[string, string, string, string, string, string, string | null]> = [
  ['U-LOG-01', 'ESLSE Logistics Manager', 'logistics.manager@eslse.gov.et', '0911000021', 'LOGISTICS_MANAGER', 'Logistics Manager, ESLSE', null],
  ['U-DSP-01', 'Corridor Dispatcher', 'dispatch@eslse.gov.et', '0911000022', 'DISPATCHER', 'Dispatcher, Djibouti–Mojo corridor', null],
  ['U-FLT-01', 'Fleet & GPS Manager', 'fleet@eslse.gov.et', '0911000023', 'FLEET_MANAGER', 'Fleet Manager, ESLSE', null],
  ['U-DRV-01', 'Tadesse Hailu', 'tadesse.hailu@eslse.gov.et', '0911804418', 'DRIVER', 'Driver ESLSE-DRV-0418', null],
  ['U-DRV-02', 'Kibret Mengistu', 'kibret.mengistu@eslse.gov.et', '0911800522', 'DRIVER', 'Driver ESLSE-DRV-0522', null],
  ['U-DRV-03', 'Solomon Kebede', 'solomon.kebede@eslse.gov.et', '0911800610', 'DRIVER', 'Driver ESLSE-DRV-0610', null],
  ['U-WHO-01', 'Mojo Hub Warehouse Operator', 'store.mojo@eslse.gov.et', '0911000024', 'WAREHOUSE_OPERATOR', 'Storekeeper, Mojo Central Mega-Hub', 'WH-MOJO'],
  ['U-WHO-02', 'Adama Union Storekeeper', 'store.adamaunion@efmis.gov.et', '0911000025', 'WAREHOUSE_OPERATOR', 'Storekeeper, Adama Union', 'WH-ADAMA-UNION'],
  ['U-WH-OR-02', 'Asella Union Storekeeper', 'store.asella@efmis.gov.et', '0911000026', 'WAREHOUSE_OPERATOR', 'Storekeeper, Asella Union', 'WH-ASELLA-UNION'],
  ['U-WH-AM-KOMB', 'Kombolcha Regional Hub Storekeeper', 'store.kombolcha@eslse.gov.et', '0911000027', 'WAREHOUSE_OPERATOR', 'Storekeeper, Kombolcha Regional Hub', 'WH-KOMBOLCHA'],
  ['U-WH-OR-NAZ', 'Nazret Buffer Depot Storekeeper', 'store.nazret@eslse.gov.et', '0911000028', 'WAREHOUSE_OPERATOR', 'Storekeeper, Nazret Buffer Depot', 'WH-NAZRET'],
  ['U-WH-DJIB', 'Djibouti Port Terminal Storekeeper', 'store.djibouti@eslse.gov.et', '0911000029', 'WAREHOUSE_OPERATOR', 'Storekeeper, Djibouti Port Terminal', 'WH-DJIBOUTI'],
  ['U-WH-AM-01', 'Debre Markos Union Storekeeper', 'store.debremarkos@efmis.gov.et', '0911000030', 'WAREHOUSE_OPERATOR', 'Storekeeper, Debre Markos Union', 'WH-DEBREM-UNION'],
  ['U-WH-AM-02', 'Alefa Union Storekeeper', 'store.alefa@efmis.gov.et', '0911000031', 'WAREHOUSE_OPERATOR', 'Storekeeper, Alefa Union', 'WH-ALEFA-UNION']
];

export const LOGISTICS_ROLES = [
  { id: 'LOGISTICS_MANAGER', name: 'Logistics Manager', level: 'Enterprise', desc: 'Operations, shipments, drivers and fleet oversight' },
  { id: 'DISPATCHER', name: 'Dispatcher', level: 'Enterprise', desc: 'Assign trucks/drivers, dispatch and monitor trips' },
  { id: 'FLEET_MANAGER', name: 'Fleet Manager', level: 'Enterprise', desc: 'Truck/device status, maintenance and GPS device mapping' },
  { id: 'DRIVER', name: 'Driver', level: 'Field', desc: 'Own assigned trips: acceptance, pre-trip checks, incidents' },
  { id: 'WAREHOUSE_OPERATOR', name: 'Warehouse Operator', level: 'Facility', desc: 'Loading, stock movements and receipt confirmation for one warehouse' }
];
