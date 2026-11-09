import { confidenceOf, decisionStatusOf, intensityStatusOf, nutrientBalanceOf, suggestionOf } from './regional-analysis.service';

describe('soil overlay and regional decision scorecard rules', () => {
  it('confidence follows the NSIS sample count', () => {
    expect(confidenceOf(250)).toBe('HIGH');
    expect(confidenceOf(200)).toBe('HIGH');
    expect(confidenceOf(150)).toBe('MEDIUM');
    expect(confidenceOf(99)).toBe('LOW');
  });

  it('suggests a change only beyond ±30 %', () => {
    expect(suggestionOf(30)).toBe('MAINTAIN');
    expect(suggestionOf(30.1)).toBe('DECREASE');
    expect(suggestionOf(-30)).toBe('MAINTAIN');
    expect(suggestionOf(-45)).toBe('INCREASE');
  });

  it('evaluates application intensity against normal agronomic envelopes', () => {
    expect(intensityStatusOf(null)).toBeNull();
    expect(intensityStatusOf(0)).toBeNull();
    expect(intensityStatusOf(180)).toBe('NORMAL');
    expect(intensityStatusOf(40)).toBe('DEFICIENT');
    expect(intensityStatusOf(400)).toBe('EXCESSIVE');
  });

  it('checks nutrient ratio balance between urea and basal (NPSB)', () => {
    expect(nutrientBalanceOf(0, 0)).toEqual({ ratio: null, balance: null });
    expect(nutrientBalanceOf(100, 100)).toEqual({ ratio: 1, balance: 'BALANCED' });
    // East Gojjam scenario: 7.41 MT (74.1 qtl) Urea vs 6.27 MT (62.7 qtl) NPS_B
    expect(nutrientBalanceOf(74.1, 62.7)).toEqual({ ratio: 1.18, balance: 'BALANCED' });
    expect(nutrientBalanceOf(250, 100)).toEqual({ ratio: 2.5, balance: 'HIGH_UREA' });
    expect(nutrientBalanceOf(30, 100)).toEqual({ ratio: 0.3, balance: 'HIGH_BASAL' });
  });

  it('derives actionable decision recommendation for regional experts', () => {
    expect(decisionStatusOf('NORMAL', 10, [])).toBe('READY_TO_APPROVE');
    expect(decisionStatusOf('NORMAL', 35, ['DEMAND_SPIKE'])).toBe('FLAGGED_FOR_ADJUSTMENT');
    expect(decisionStatusOf('EXCESSIVE', 10, ['EXCESSIVE_INTENSITY'])).toBe('RETURN_FOR_VERIFICATION');
    expect(decisionStatusOf('NORMAL', 80, ['DEMAND_SPIKE'])).toBe('RETURN_FOR_VERIFICATION');
  });
});
