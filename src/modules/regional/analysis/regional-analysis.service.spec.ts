import { confidenceOf, suggestionOf } from './regional-analysis.service';

describe('soil overlay rules', () => {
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
});
