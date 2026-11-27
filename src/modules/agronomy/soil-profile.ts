import { Errors } from '../../common/utils/errors';

export interface SoilProfileView {
  deficiencies: { N: number; P: number; S: number; B: number; Zn: number; K: number };
  acidity: { averagePh: number; acidicAreaPct: number };
  organicMatterPct: number;
  recommendedRatesKgHa: { NPSB: number; UREA: number };
  soilType: string | null;
  confidence: 'HIGH' | 'MEDIUM' | 'LOW';
}

/** National baseline used when no unit above has a soil profile. */
export const DEFAULT_SOIL_PROFILE: SoilProfileView = {
  deficiencies: { N: 70, P: 75, S: 50, B: 30, Zn: 25, K: 5 },
  acidity: { averagePh: 5.7, acidicAreaPct: 35 },
  organicMatterPct: 2.0,
  recommendedRatesKgHa: { NPSB: 100, UREA: 100 },
  soilType: 'Vertisol / Luvisol',
  confidence: 'MEDIUM'
};

const bad = (message: string): never => {
  throw Errors.unprocessable(message, [{ field: 'file', message }]);
};

const num = (v: unknown, path: string, min: number, max: number): number => {
  if (typeof v !== 'number' || !Number.isFinite(v)) return bad(`${path} must be a number`);
  if (v < min || v > max) return bad(`${path} must be between ${min} and ${max}`);
  return Math.round(v * 100) / 100;
};

const obj = (v: unknown, path: string): Record<string, unknown> => {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return bad(`${path} is missing`);
  return v as Record<string, unknown>;
};

/** Reads the uploaded soil-profile JSON; every value is range-checked. */
export function parseSoilProfile(text: string): { profile: SoilProfileView; warnings: string[] } {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return bad('The file is not valid JSON.');
  }
  const root = obj(json, 'The file');
  const d = obj(root.deficiencies, 'deficiencies');
  const a = obj(root.acidity, 'acidity');
  const r = obj(root.recommendedRatesKgHa, 'recommendedRatesKgHa');
  const warnings: string[] = [];

  const confidenceRaw = typeof root.confidence === 'string' ? root.confidence.toUpperCase() : 'MEDIUM';
  if (!['HIGH', 'MEDIUM', 'LOW'].includes(confidenceRaw)) bad('confidence must be HIGH, MEDIUM or LOW');
  const soilType = typeof root.soilType === 'string' && root.soilType.trim() ? root.soilType.trim().slice(0, 80) : null;
  if (!soilType) warnings.push('No soilType given.');

  const profile: SoilProfileView = {
    deficiencies: {
      N: num(d.N, 'deficiencies.N', 0, 100),
      P: num(d.P, 'deficiencies.P', 0, 100),
      S: num(d.S, 'deficiencies.S', 0, 100),
      B: num(d.B, 'deficiencies.B', 0, 100),
      Zn: num(d.Zn, 'deficiencies.Zn', 0, 100),
      K: num(d.K, 'deficiencies.K', 0, 100)
    },
    acidity: { averagePh: num(a.averagePh, 'acidity.averagePh', 3, 10), acidicAreaPct: num(a.acidicAreaPct, 'acidity.acidicAreaPct', 0, 100) },
    organicMatterPct: num(root.organicMatterPct, 'organicMatterPct', 0, 20),
    recommendedRatesKgHa: { NPSB: num(r.NPSB, 'recommendedRatesKgHa.NPSB', 0, 1000), UREA: num(r.UREA, 'recommendedRatesKgHa.UREA', 0, 1000) },
    soilType,
    confidence: confidenceRaw as SoilProfileView['confidence']
  };
  return { profile, warnings };
}
