import type { AtiFarmer, FaydaRecord } from '../external/connectors/types';

/** Farmer fields Fayda is the authority for, and the one ATI is compared on (REQ-1.1-004, REQ-1.5-003). */
export const FAYDA_FIELDS = ['firstName', 'middleName', 'lastName', 'gender', 'nationalIdNumber'] as const;
export const ATI_FIELDS = ['phone'] as const;
export type ChangeField = (typeof FAYDA_FIELDS)[number] | (typeof ATI_FIELDS)[number];

export interface Difference {
  field: ChangeField;
  current: string | null;
  proposed: string;
}

type FarmerValues = Partial<Record<ChangeField, string | null>>;

const norm = (v: string | null | undefined) => (v ?? '').trim().replace(/\s+/g, ' ').toLowerCase();
/** Ethiopian mobile number in local form (+2519… / 2519… / 09…) for comparison. */
const phone = (v: string | null | undefined) => (v ?? '').replace(/\D/g, '').replace(/^251/, '0');

/**
 * Fields where Fayda holds a different value than the farmer record. A field Fayda did not return is no difference;
 * case and spacing do not count.
 */
export function faydaDifferences(farmer: FarmerValues, record: FaydaRecord): Difference[] {
  const out: Difference[] = [];
  for (const field of FAYDA_FIELDS) {
    const proposed = record[field];
    if (proposed === null || proposed === undefined || proposed === '') continue;
    if (norm(farmer[field]) !== norm(proposed)) out.push({ field, current: farmer[field] ?? null, proposed });
  }
  return out;
}

/** The phone number ATI holds, when it differs from the farmer's (in any written form). */
export function atiDifferences(farmer: FarmerValues, ati: AtiFarmer): Difference[] {
  if (!ati.phone || phone(farmer.phone) === phone(ati.phone)) return [];
  return [{ field: 'phone', current: farmer.phone ?? null, proposed: phone(ati.phone) }];
}

/** The display name from its parts (first, father's, grandfather's). */
export const nameOf = (first: string | null, middle: string | null, last: string | null) => [first, middle, last].filter(Boolean).join(' ').trim();
