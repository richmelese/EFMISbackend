import { RULES } from '../../common/constants/rules';

/** Fractions of a quota that go to each fertilizer product (sum = 1). */
export interface ProductShare {
  NPSB: number;
  UREA: number;
  OTHER: number;
}

export const DEFAULT_SHARE: ProductShare = RULES.productSplit;

const NPSB_TYPES = ['NPS_B', 'NPSB', 'NPS'];

/** Share from a region's approved demand per product. Returns null when there is no demand data. */
export function shareFromDemand(rows: Array<{ fertilizerType: string; quintals: number | string }>): ProductShare | null {
  const qtl = (types: string[]) =>
    rows.filter((r) => types.includes(r.fertilizerType)).reduce((s, r) => s + Number(r.quintals || 0), 0);
  const all = Number(rows.find((r) => r.fertilizerType === 'ALL')?.quintals || 0);
  const npsb = qtl(NPSB_TYPES);
  const urea = qtl(['UREA']);
  const total = all > 0 ? all : npsb + urea;
  if (total <= 0) return null;
  const n = npsb / total;
  const u = urea / total;
  return { NPSB: n, UREA: u, OTHER: Math.max(0, 1 - n - u) };
}

/** Share from product amounts already worked out (e.g. a saved run row or letter). */
export function shareFromAmounts(npsb: number, urea: number, other: number): ProductShare | null {
  const total = npsb + urea + other;
  if (!(total > 0)) return null;
  return { NPSB: npsb / total, UREA: urea / total, OTHER: other / total };
}

const NO_OTHER = 0.0005;

/**
 * Whole-MT split of a total. When a region asked for no "other" products, Other stays 0 and any rounding
 * leftover goes to the larger product instead of showing up as a tiny Other line.
 */
export function splitTotal(total: number, share: ProductShare) {
  const out = { NPSB: Math.round(total * share.NPSB), UREA: Math.round(total * share.UREA), OTHER: 0 };
  const left = total - out.NPSB - out.UREA;
  if (share.OTHER >= NO_OTHER) {
    out.OTHER = Math.max(0, left);
  } else if (left !== 0) {
    out[out.NPSB >= out.UREA ? 'NPSB' : 'UREA'] += left;
  }
  return out;
}

/** Same as splitTotal for a (possibly negative) change. */
export function splitDelta(delta: number, share: ProductShare) {
  const out = { NPSB: Math.round(delta * share.NPSB), UREA: Math.round(delta * share.UREA), OTHER: 0 };
  const left = delta - out.NPSB - out.UREA;
  if (share.OTHER >= NO_OTHER) out.OTHER = left;
  else if (left !== 0) out[Math.abs(out.NPSB) >= Math.abs(out.UREA) ? 'NPSB' : 'UREA'] += left;
  return out;
}
