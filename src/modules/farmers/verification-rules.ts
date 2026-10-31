import { RULES } from '../../common/constants/rules';
import {
  AtiFarmer, AtiLookup, FAYDA_FORMATS, FAYDA_MESSAGES, FaydaLookup, FaydaRecord, LandLookup
} from '../external/connectors/types';

/**
 * What the registries' answers mean for a registration (REQ-1.1-003, REQ-1.1-001, REQ-1.5-003). Pure functions, so
 * every outcome is unit-tested; FarmerVerificationService calls the registries and logs, the farmer service decides.
 */

export const LAND_MESSAGES = {
  NOT_FOUND: 'The land certificate number was not found in NRLAIS. Please check the number and try again.',
  UNAVAILABLE: 'NRLAIS is currently unavailable. You can proceed; the land certificate will be verified later.'
};

export const ATI_MESSAGES = {
  ELSEWHERE: 'This farmer is already registered in another kebele in the national farmer registry (ATI). Registration is not allowed.',
  LINKED: 'This ATI registry record is already linked to another farmer.',
  UNAVAILABLE: 'The national farmer registry (ATI) is currently unavailable. You can proceed; the duplicate check will be repeated later.'
};

export const NO_FAYDA_MESSAGE = 'Registered without a Fayda ID: identity verification is pending.';

/** Fields a registration needs from Fayda; a record without some of them is "partial" (the DA completes them). */
const FAYDA_REQUIRED: Array<keyof FaydaRecord> = ['firstName', 'lastName', 'gender', 'dateOfBirth', 'nationalIdNumber'];

export type FaydaCheck =
  | { status: 'VERIFIED'; record: FaydaRecord; missing: string[] }
  | { status: 'INVALID'; message: string }
  | { status: 'MISMATCH'; message: string; fields: string[]; record: FaydaRecord }
  | { status: 'UNAVAILABLE'; message: string };

export type LandCheck =
  | { status: 'VERIFIED'; registeredAreaHa: number }
  | { status: 'NOT_FOUND'; message: string }
  | { status: 'UNAVAILABLE'; message: string };

export type AtiCheck =
  | { status: 'NO_MATCH' }
  | { status: 'MATCH'; record: AtiFarmer }
  | { status: 'REGISTERED_ELSEWHERE'; record: AtiFarmer; message: string }
  | { status: 'UNAVAILABLE'; message: string };

export const normalizeFaydaId = (id: string): string => String(id || '').trim().toUpperCase();

export const validFaydaFormat = (id: string): boolean => FAYDA_FORMATS.some(r => r.test(id));

/**
 * Fayda answer → outcome. `expected` is what the DA typed: a first name or gender that differs from Fayda is a
 * mismatch (REQ-1.1-003 "Data Mismatch"); fields Fayda did not return make the record partial.
 */
export function faydaOutcome(faydaId: string, lookup: FaydaLookup | null, expected: { firstName?: string; gender?: string } = {}): FaydaCheck {
  if (!validFaydaFormat(faydaId) || !lookup || lookup.status === 'NOT_FOUND') return { status: 'INVALID', message: FAYDA_MESSAGES.INVALID };
  if (lookup.status === 'UNAVAILABLE') return { status: 'UNAVAILABLE', message: FAYDA_MESSAGES.UNAVAILABLE };
  const r = lookup.record;
  const fields: string[] = [];
  if (expected.firstName && r.firstName && expected.firstName.trim().toLowerCase() !== r.firstName.toLowerCase()) fields.push('firstName');
  if (expected.gender && r.gender && expected.gender !== r.gender) fields.push('gender');
  if (fields.length) return { status: 'MISMATCH', message: FAYDA_MESSAGES.MISMATCH, fields, record: r };
  return { status: 'VERIFIED', record: r, missing: FAYDA_REQUIRED.filter(k => r[k] === null || r[k] === '') };
}

export function landOutcome(lookup: LandLookup): LandCheck {
  if (lookup.status === 'FOUND') return { status: 'VERIFIED', registeredAreaHa: lookup.certificate.registeredAreaHa };
  if (lookup.status === 'NOT_FOUND') return { status: 'NOT_FOUND', message: LAND_MESSAGES.NOT_FOUND };
  return { status: 'UNAVAILABLE', message: LAND_MESSAGES.UNAVAILABLE };
}

/**
 * ATI answer → outcome for a registration in `kebeleId`. An active ATI farmer in another kebele blocks the
 * registration (REQ-1.5-003 "Duplicate detected: prevent registration"); one in the same kebele (or with no kebele)
 * is the same farmer, whose record pre-fills the form and is linked. Inactive ATI records are ignored.
 */
export function atiOutcome(lookup: AtiLookup, kebeleId: string | null): AtiCheck {
  if (lookup.status === 'UNAVAILABLE') return { status: 'UNAVAILABLE', message: ATI_MESSAGES.UNAVAILABLE };
  const active = lookup.matches.filter(m => m.status === 'ACTIVE');
  if (!active.length) return { status: 'NO_MATCH' };
  const elsewhere = active.find(m => m.kebeleId && kebeleId && m.kebeleId !== kebeleId);
  if (elsewhere) return { status: 'REGISTERED_ELSEWHERE', record: elsewhere, message: ATI_MESSAGES.ELSEWHERE };
  return { status: 'MATCH', record: active[0] };
}

/** Age group (REQ-1.1-001 list) of a date of birth on `today`; null under 18 or without a valid date. */
export function ageGroupFromDob(dob: string | null | undefined, today = new Date()): string | null {
  if (!dob) return null;
  const d = new Date(dob);
  if (Number.isNaN(d.getTime())) return null;
  let age = today.getFullYear() - d.getFullYear();
  if (today.getMonth() < d.getMonth() || (today.getMonth() === d.getMonth() && today.getDate() < d.getDate())) age--;
  if (age < 18) return null;
  return RULES.ageGroups.find(g => {
    const [lo, hi] = g.replace('+', '-200').split('-').map(Number);
    return age >= lo && age <= hi;
  }) ?? null;
}
