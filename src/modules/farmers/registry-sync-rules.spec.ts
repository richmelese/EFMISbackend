import { simulatedCitizen } from '../external/connectors/simulated';
import { atiDifferences, faydaDifferences, nameOf } from './registry-sync-rules';

describe('changes reported by Fayda and ATI (REQ-1.1-004)', () => {
  const fayda = { ...simulatedCitizen('FAN-1234-5678-9012'), firstName: 'Abebe', middleName: 'Kebede', lastName: 'Tadesse', gender: 'Male' as const, nationalIdNumber: 'NID-1' };

  it('lists the fields Fayda holds differently; case and spacing do not count', () => {
    expect(faydaDifferences({ firstName: 'ABEBE ', middleName: 'Kebede', lastName: 'Tadesse', gender: 'Male', nationalIdNumber: 'NID-1' }, fayda)).toEqual([]);
    expect(faydaDifferences({ firstName: 'Abebe', middleName: 'Kebde', lastName: null, gender: 'Female', nationalIdNumber: 'NID-1' }, fayda)).toEqual([
      { field: 'middleName', current: 'Kebde', proposed: 'Kebede' },
      { field: 'lastName', current: null, proposed: 'Tadesse' },
      { field: 'gender', current: 'Female', proposed: 'Male' }
    ]);
  });

  it('a field Fayda did not return is no difference', () => {
    expect(faydaDifferences({ firstName: 'Abebe', gender: 'Female', nationalIdNumber: 'X' }, { ...fayda, middleName: null, lastName: null, gender: null, nationalIdNumber: null })).toEqual([]);
  });

  it('ATI phone: compared in any written form, proposed in local form', () => {
    const ati = { atiFarmerId: 'ATI-1', fullName: 'x', faydaId: null, phone: '+251 911 223 344', region: null, woreda: null, kebele: null, kebeleId: null, status: 'ACTIVE' as const, registeredAt: null };
    expect(atiDifferences({ phone: '0911223344' }, ati)).toEqual([]);
    expect(atiDifferences({ phone: '0911000000' }, ati)).toEqual([{ field: 'phone', current: '0911000000', proposed: '0911223344' }]);
    expect(atiDifferences({ phone: '0911000000' }, { ...ati, phone: null })).toEqual([]);
  });

  it('builds the display name from its parts', () => {
    expect(nameOf('Abebe', null, 'Tadesse')).toBe('Abebe Tadesse');
  });
});
