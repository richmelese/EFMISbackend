import { splitDelta, splitTotal } from './product-split';

describe('product split', () => {
  it('keeps Other at 0 when nothing "other" was requested; rounding goes to the larger product', () => {
    const r = splitTotal(54.28, { NPSB: 0.464, UREA: 0.536, OTHER: 0 });
    expect(r.OTHER).toBe(0);
    expect(r.NPSB + r.UREA).toBeCloseTo(54.28, 6);
  });

  it('gives Other the remainder when "other" products were requested', () => {
    const r = splitTotal(100, { NPSB: 0.58, UREA: 0.38, OTHER: 0.04 });
    expect(r).toEqual({ NPSB: 58, UREA: 38, OTHER: 4 });
  });

  it('splits a negative change without creating an Other line', () => {
    const r = splitDelta(-5, { NPSB: 0.464, UREA: 0.536, OTHER: 0 });
    expect(r.OTHER).toBe(0);
    expect(r.NPSB + r.UREA).toBe(-5);
  });
});
