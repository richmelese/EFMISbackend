import type { AtiFarmer, FaydaRecord } from '../external/connectors/types';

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
const phone = (v: string | null | undefined) => (v ?? '').replace(/\D/g, '').replace(/^251/, '0');

export function faydaDifferences(farmer: FarmerValues, record: FaydaRecord): Difference[] {
  const out: Difference[] = [];
  for (const field of FAYDA_FIELDS) {
    const proposed = record[field];
    if (proposed === null || proposed === undefined || proposed === '') continue;
    if (norm(farmer[field]) !== norm(proposed)) out.push({ field, current: farmer[field] ?? null, proposed });
  }
  return out;
}

export function atiDifferences(farmer: FarmerValues, ati: AtiFarmer): Difference[] {
  if (!ati.phone || phone(farmer.phone) === phone(ati.phone)) return [];
  return [{ field: 'phone', current: farmer.phone ?? null, proposed: phone(ati.phone) }];
}

export const nameOf = (first: string | null, middle: string | null, last: string | null) => [first, middle, last].filter(Boolean).join(' ').trim();
