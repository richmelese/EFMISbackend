/**
 * National registries EFMIS checks farmers against (REQ-1.1-001, REQ-1.1-003, REQ-1.5-003): Fayda digital ID, the
 * NRLAIS land registry and the ATI national farmer registry. Each has one interface with a simulated and an HTTP
 * implementation (chosen by configuration in ExternalModule). A connector only answers what the registry says;
 * the registration rules and the verification log are in the farmers module.
 */

/** Exact user-facing messages from REQ-1.1-003 Error Handling. */
export const FAYDA_MESSAGES = {
  INVALID: 'The Fayda ID provided is not valid. Please check the number and try again.',
  UNAVAILABLE: 'Fayda verification is currently unavailable. You can proceed with manual registration, but verification will be required later.',
  PARTIAL: 'Fayda provided partial data. Please complete the missing fields.',
  DUPLICATE: 'This Fayda ID is already registered with another farmer. Contact support if this is an error.',
  MISMATCH: 'The information provided does not match Fayda records. Please verify.',
  FACE_MISMATCH: 'The photo provided does not match Fayda records. Please verify identity with additional documentation.'
};

/** Fayda ID formats accepted before asking the registry (FAN-dddd-dddd-dddd, FAYDA-ETH-dddd-dddd, or 9–16 digits). */
export const FAYDA_FORMATS = [/^FAN-\d{4}-\d{4}-\d{4}$/, /^FAYDA-ETH-\d{4}-\d{4}$/, /^\d{9,16}$/];

/** NRLAIS land certificate number: NRLAIS-RR-WW-NNNNN-YYYY (region, woreda, serial, year). */
export const NRLAIS_FORMAT = /^NRLAIS-[A-Z]{2}-[A-Z]{2}-\d{4,6}-\d{4}$/;

/** Demographic data Fayda returns (REQ-1.1-003 "Data Received"); fields Fayda did not return are null. */
export interface FaydaRecord {
  faydaId: string;
  firstName: string | null;
  middleName: string | null;
  lastName: string | null;
  dateOfBirth: string | null;
  gender: 'Male' | 'Female' | null;
  placeOfBirth: string | null;
  regionOfOrigin: string | null;
  nationalIdNumber: string | null;
  fatherName: string | null;
  maritalStatus: string | null;
  photoAvailable: boolean;
}

export type FaydaLookup =
  | { status: 'FOUND'; record: FaydaRecord }
  | { status: 'NOT_FOUND' }
  | { status: 'UNAVAILABLE'; reason: string };

export interface LandCertificate {
  landCertNumber: string;
  /** Registered area in hectares */
  registeredAreaHa: number;
  holderName: string | null;
  holderFaydaId: string | null;
}

export type LandLookup =
  | { status: 'FOUND'; certificate: LandCertificate }
  | { status: 'NOT_FOUND' }
  | { status: 'UNAVAILABLE'; reason: string };

/** A farmer in the ATI national farmer registry (REQ-1.5-003 "Data Consumed"). */
export interface AtiFarmer {
  atiFarmerId: string;
  fullName: string;
  faydaId: string | null;
  phone: string | null;
  region: string | null;
  woreda: string | null;
  kebele: string | null;
  /** EFMIS / admin unit id of the kebele when the registry knows it */
  kebeleId: string | null;
  status: 'ACTIVE' | 'INACTIVE';
  registeredAt: string | null;
}

export interface AtiQuery {
  faydaId?: string | null;
  fullName?: string | null;
  kebeleId?: string | null;
}

export type AtiLookup = { status: 'OK'; matches: AtiFarmer[] } | { status: 'UNAVAILABLE'; reason: string };

export interface FaydaConnector {
  /** 'SIMULATED' or 'API' (recorded with every check) */
  readonly source: string;
  lookup(faydaId: string): Promise<FaydaLookup>;
}

export interface NrlaisConnector {
  readonly source: string;
  lookup(landCertNumber: string): Promise<LandLookup>;
}

export interface AtiConnector {
  readonly source: string;
  search(query: AtiQuery): Promise<AtiLookup>;
}

export const FAYDA_CONNECTOR = Symbol('FAYDA_CONNECTOR');
export const NRLAIS_CONNECTOR = Symbol('NRLAIS_CONNECTOR');
export const ATI_CONNECTOR = Symbol('ATI_CONNECTOR');
