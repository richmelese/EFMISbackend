import { irrigationOf } from './farmers.service';

describe('irrigationOf (single-farm registration fields → farm irrigation)', () => {
  it('no irrigation clears type and detail', () => {
    expect(irrigationOf(false, 'River')).toEqual({ irrigation: false, irrigationType: null, irrigationDetail: null });
    expect(irrigationOf(undefined)).toEqual({ irrigation: false, irrigationType: null, irrigationDetail: null });
  });

  it('a known type is kept as the type, without detail (any case)', () => {
    expect(irrigationOf(true, 'dam')).toEqual({ irrigation: true, irrigationType: 'Dam', irrigationDetail: null });
    expect(irrigationOf(true, 'Well')).toEqual({ irrigation: true, irrigationType: 'Well', irrigationDetail: null });
  });

  it('a free-text source is classified and kept as the detail', () => {
    expect(irrigationOf(true, 'Awash River Basin Canal')).toEqual({ irrigation: true, irrigationType: 'River', irrigationDetail: 'Awash River Basin Canal' });
    expect(irrigationOf(true, 'Koka Dam Pump')).toEqual({ irrigation: true, irrigationType: 'Dam', irrigationDetail: 'Koka Dam Pump' });
    expect(irrigationOf(true, 'Community borehole')).toMatchObject({ irrigationType: 'Well' });
    expect(irrigationOf(true, 'Drip')).toEqual({ irrigation: true, irrigationType: 'Other', irrigationDetail: 'Drip' });
  });

  it('a known type keeps a separate detail', () => {
    expect(irrigationOf(true, 'River', ' Awash canal ')).toEqual({ irrigation: true, irrigationType: 'River', irrigationDetail: 'Awash canal' });
  });

  it('irrigation without a type is Other', () => {
    expect(irrigationOf(true)).toEqual({ irrigation: true, irrigationType: 'Other', irrigationDetail: null });
  });
});
