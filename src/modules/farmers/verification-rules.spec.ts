import { FAYDA_MESSAGES, FaydaRecord } from '../external/connectors/types';
import { SimulatedAti, SimulatedFayda, SimulatedNrlais, simulatedCitizen } from '../external/connectors/simulated';
import { ageGroupFromDob, ATI_MESSAGES, atiOutcome, faydaOutcome, LAND_MESSAGES, landOutcome } from './verification-rules';

const record = (over: Partial<FaydaRecord> = {}): FaydaRecord => ({
  faydaId: 'FAN-1234-5678-9012', firstName: 'Abebe', middleName: 'Kebede', lastName: 'Tadesse', dateOfBirth: '1980-05-01', gender: 'Male',
  placeOfBirth: null, regionOfOrigin: null, nationalIdNumber: 'NID-ET-1', fatherName: null, maritalStatus: null, photoAvailable: false, ...over
});
const ati = (over = {}) => ({
  atiFarmerId: 'ATI-1', fullName: 'Abebe Kebede', faydaId: null, phone: null, region: null, woreda: null, kebele: null, kebeleId: 'KEB-01',
  status: 'ACTIVE' as const, registeredAt: null, ...over
});

describe('Fayda outcome (REQ-1.1-003)', () => {
  it('a malformed or unknown ID is invalid, with the spec message', () => {
    expect(faydaOutcome('FAN-12-34', null)).toEqual({ status: 'INVALID', message: FAYDA_MESSAGES.INVALID });
    expect(faydaOutcome('FAN-1234-5678-0000', { status: 'NOT_FOUND' })).toEqual({ status: 'INVALID', message: FAYDA_MESSAGES.INVALID });
  });

  it('unavailable means "verification pending"', () => {
    expect(faydaOutcome('123456789', { status: 'UNAVAILABLE', reason: 'TIMEOUT' })).toEqual({ status: 'UNAVAILABLE', message: FAYDA_MESSAGES.UNAVAILABLE });
  });

  it('a first name or gender that differs from Fayda is a mismatch; case and spaces do not count', () => {
    const found = { status: 'FOUND' as const, record: record() };
    expect(faydaOutcome('123456789', found, { firstName: 'Kebede', gender: 'Female' })).toMatchObject({ status: 'MISMATCH', fields: ['firstName', 'gender'] });
    expect(faydaOutcome('123456789', found, { firstName: ' abebe ', gender: 'Male' })).toMatchObject({ status: 'VERIFIED', missing: [] });
    expect(faydaOutcome('123456789', found)).toMatchObject({ status: 'VERIFIED' });
  });

  it('a record without some required fields is partial (verified, with the missing fields listed)', () => {
    const r = faydaOutcome('123456789', { status: 'FOUND', record: record({ gender: null, dateOfBirth: null }) }, { gender: 'Female' });
    expect(r).toMatchObject({ status: 'VERIFIED', missing: ['gender', 'dateOfBirth'] });
  });
});

describe('NRLAIS outcome', () => {
  it('found, not found, unavailable', () => {
    expect(landOutcome({ status: 'FOUND', certificate: { landCertNumber: 'X', registeredAreaHa: 2.5, holderName: null, holderFaydaId: null } })).toEqual({ status: 'VERIFIED', registeredAreaHa: 2.5 });
    expect(landOutcome({ status: 'NOT_FOUND' })).toEqual({ status: 'NOT_FOUND', message: LAND_MESSAGES.NOT_FOUND });
    expect(landOutcome({ status: 'UNAVAILABLE', reason: 'HTTP_503' })).toEqual({ status: 'UNAVAILABLE', message: LAND_MESSAGES.UNAVAILABLE });
  });
});

describe('ATI outcome (REQ-1.5-003)', () => {
  it('no active match is no match; inactive records are ignored', () => {
    expect(atiOutcome({ status: 'OK', matches: [] }, 'KEB-01')).toEqual({ status: 'NO_MATCH' });
    expect(atiOutcome({ status: 'OK', matches: [ati({ kebeleId: 'KEB-11', status: 'INACTIVE' })] }, 'KEB-01')).toEqual({ status: 'NO_MATCH' });
  });

  it('an active farmer in another kebele blocks; in the same kebele (or unknown kebele) is a match to link', () => {
    expect(atiOutcome({ status: 'OK', matches: [ati({ kebeleId: 'KEB-11' })] }, 'KEB-01')).toMatchObject({ status: 'REGISTERED_ELSEWHERE', message: ATI_MESSAGES.ELSEWHERE });
    expect(atiOutcome({ status: 'OK', matches: [ati()] }, 'KEB-01')).toMatchObject({ status: 'MATCH', record: { atiFarmerId: 'ATI-1' } });
    expect(atiOutcome({ status: 'OK', matches: [ati({ kebeleId: null })] }, 'KEB-01')).toMatchObject({ status: 'MATCH' });
  });

  it('unavailable', () => {
    expect(atiOutcome({ status: 'UNAVAILABLE', reason: 'TIMEOUT' }, 'KEB-01')).toEqual({ status: 'UNAVAILABLE', message: ATI_MESSAGES.UNAVAILABLE });
  });
});

describe('age group from the date of birth', () => {
  const on = new Date('2026-10-31');
  it('uses the REQ-1.1-001 groups, counting the birthday', () => {
    expect(ageGroupFromDob('1990-10-31', on)).toBe('36-45');
    expect(ageGroupFromDob('1990-11-01', on)).toBe('26-35');
    expect(ageGroupFromDob('1950-01-01', on)).toBe('65+');
    expect(ageGroupFromDob('2010-01-01', on)).toBeNull();
    expect(ageGroupFromDob(null, on)).toBeNull();
    expect(ageGroupFromDob('not a date', on)).toBeNull();
  });
});

describe('simulated registries (fixed answers for demos and tests)', () => {
  const fayda = new SimulatedFayda(() => false);
  const nrlais = new SimulatedNrlais(() => false);
  const atiSim = new SimulatedAti(() => false);

  it('Fayda: found (deterministic), not found, unavailable, partial; seeded farmers keep their names', async () => {
    expect(await fayda.lookup('FAN-1234-5678-9012')).toEqual({ status: 'FOUND', record: simulatedCitizen('FAN-1234-5678-9012') });
    expect(await fayda.lookup('FAN-1234-5678-0000')).toEqual({ status: 'NOT_FOUND' });
    expect((await fayda.lookup('FAN-1234-5678-5030')).status).toBe('UNAVAILABLE');
    expect(await fayda.lookup('FAN-1234-5678-9999')).toMatchObject({ status: 'FOUND', record: { gender: null, dateOfBirth: null, nationalIdNumber: null } });
    expect(await fayda.lookup('FAN-9482-1049-3821')).toMatchObject({ record: { firstName: 'Girma', lastName: 'Aragaw', gender: 'Male' } });
    expect((await new SimulatedFayda(() => true).lookup('FAN-1234-5678-9012')).status).toBe('UNAVAILABLE');
  });

  it('NRLAIS: well-formed certificates are found, serial 50300 is unavailable', async () => {
    expect(await nrlais.lookup('NRLAIS-OR-AD-99001-2025')).toMatchObject({ status: 'FOUND', certificate: { registeredAreaHa: expect.any(Number) } });
    expect(await nrlais.lookup('LAND-123')).toEqual({ status: 'NOT_FOUND' });
    expect((await nrlais.lookup('NRLAIS-OR-AD-50300-2025')).status).toBe('UNAVAILABLE');
  });

  it('ATI: 7777 elsewhere, 5555 here, 5031 unavailable, anything else no match', async () => {
    expect(await atiSim.search({ faydaId: 'FAN-1234-5678-9012', kebeleId: 'KEB-01' })).toEqual({ status: 'OK', matches: [] });
    expect(await atiSim.search({ faydaId: 'FAN-1234-5678-7777', kebeleId: 'KEB-01' })).toMatchObject({ status: 'OK', matches: [{ kebeleId: 'KEB-11' }] });
    expect(await atiSim.search({ faydaId: 'FAN-1234-5678-5555', kebeleId: 'KEB-01' })).toMatchObject({ status: 'OK', matches: [{ kebeleId: 'KEB-01' }] });
    expect((await atiSim.search({ faydaId: 'FAN-1234-5678-5031' })).status).toBe('UNAVAILABLE');
    expect(await atiSim.search({ fullName: 'Abebe Kebede', kebeleId: 'KEB-01' })).toEqual({ status: 'OK', matches: [] });
  });
});
