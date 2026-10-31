import { Logger } from '@nestjs/common';
import {
  AtiConnector, AtiFarmer, AtiLookup, AtiQuery, FaydaConnector, FaydaLookup, FaydaRecord, LandLookup, NrlaisConnector
} from './types';

/** Address and OAuth 2.0 client credentials of one national registry API. */
export interface RegistryApiConfig {
  url: string;
  tokenUrl: string;
  clientId: string;
  clientSecret: string;
  timeoutMs: number;
}

class Unavailable extends Error {}

/**
 * HTTPS JSON client with the OAuth 2.0 client-credentials grant (REQ-1.1-003 "Authentication: OAuth 2.0 with client
 * credentials"). The token is cached until shortly before it expires. Timeouts, network errors and 5xx answers are
 * "unavailable", so registration falls back to "verification pending" instead of failing.
 */
export class RegistryClient {
  private token: { value: string; expiresAt: number } | null = null;
  private readonly logger: Logger;

  constructor(private readonly name: string, private readonly cfg: RegistryApiConfig) {
    this.logger = new Logger(`${name}Api`);
  }

  private async send(url: string, init: RequestInit): Promise<Response> {
    try {
      return await fetch(url, { ...init, signal: AbortSignal.timeout(this.cfg.timeoutMs) });
    } catch (e) {
      this.logger.warn(`${this.name} unreachable: ${(e as Error).message}`);
      throw new Unavailable((e as Error).name === 'TimeoutError' ? 'TIMEOUT' : 'NETWORK_ERROR');
    }
  }

  private async accessToken(): Promise<string> {
    if (this.token && this.token.expiresAt > Date.now() + 30_000) return this.token.value;
    const res = await this.send(this.cfg.tokenUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'client_credentials', client_id: this.cfg.clientId, client_secret: this.cfg.clientSecret })
    });
    if (!res.ok) throw new Unavailable(`TOKEN_HTTP_${res.status}`);
    const body = (await res.json()) as { access_token: string; expires_in?: number };
    this.token = { value: body.access_token, expiresAt: Date.now() + (body.expires_in ?? 300) * 1000 };
    return this.token.value;
  }

  /** GET a JSON resource; null on 404. */
  async get<T>(path: string, query: Record<string, string> = {}): Promise<T | null> {
    const qs = new URLSearchParams(Object.entries(query).filter(([, v]) => v)).toString();
    const url = `${this.cfg.url.replace(/\/+$/, '')}${path}${qs ? `?${qs}` : ''}`;
    const res = await this.send(url, { headers: { Authorization: `Bearer ${await this.accessToken()}`, Accept: 'application/json' } });
    if (res.status === 404) return null;
    if (res.status === 401) this.token = null;
    if (!res.ok) throw new Unavailable(`HTTP_${res.status}`);
    return (await res.json()) as T;
  }
}

const reasonOf = (e: unknown): string => {
  if (e instanceof Unavailable) return e.message;
  throw e;
};

// The request paths and field names below follow the registries' draft interface descriptions; align them when MoA
// issues the final API specifications (decision 6). Only the mapping functions change.

export class HttpFayda implements FaydaConnector {
  readonly source = 'API';
  constructor(private readonly client: RegistryClient) {}

  async lookup(faydaId: string): Promise<FaydaLookup> {
    try {
      const r = await this.client.get<Record<string, any>>(`/identities/${encodeURIComponent(faydaId)}`);
      if (!r) return { status: 'NOT_FOUND' };
      const name = r.fullName ?? {};
      const record: FaydaRecord = {
        faydaId,
        firstName: name.first ?? r.firstName ?? null,
        middleName: name.middle ?? r.middleName ?? null,
        lastName: name.last ?? r.lastName ?? null,
        dateOfBirth: r.dateOfBirth ?? null,
        gender: r.gender === 'M' || r.gender === 'Male' ? 'Male' : r.gender === 'F' || r.gender === 'Female' ? 'Female' : null,
        placeOfBirth: r.placeOfBirth ?? null,
        regionOfOrigin: r.regionOfOrigin ?? null,
        nationalIdNumber: r.nationalIdNumber ?? null,
        fatherName: r.fatherName ?? null,
        maritalStatus: r.maritalStatus ?? null,
        photoAvailable: !!r.photo
      };
      return { status: 'FOUND', record };
    } catch (e) {
      return { status: 'UNAVAILABLE', reason: reasonOf(e) };
    }
  }
}

export class HttpNrlais implements NrlaisConnector {
  readonly source = 'API';
  constructor(private readonly client: RegistryClient) {}

  async lookup(landCertNumber: string): Promise<LandLookup> {
    try {
      const r = await this.client.get<Record<string, any>>(`/certificates/${encodeURIComponent(landCertNumber)}`);
      if (!r) return { status: 'NOT_FOUND' };
      return {
        status: 'FOUND',
        certificate: {
          landCertNumber,
          registeredAreaHa: Number(r.areaHa ?? r.registeredAreaHa ?? 0),
          holderName: r.holder?.name ?? null,
          holderFaydaId: r.holder?.faydaId ?? null
        }
      };
    } catch (e) {
      return { status: 'UNAVAILABLE', reason: reasonOf(e) };
    }
  }
}

export class HttpAti implements AtiConnector {
  readonly source = 'API';
  constructor(private readonly client: RegistryClient) {}

  async search(q: AtiQuery): Promise<AtiLookup> {
    try {
      const r = await this.client.get<{ items?: Array<Record<string, any>> }>('/farmers', {
        faydaId: q.faydaId ?? '', name: q.faydaId ? '' : q.fullName ?? '', kebele: q.kebeleId ?? ''
      });
      const matches: AtiFarmer[] = (r?.items ?? []).map(x => ({
        atiFarmerId: String(x.id),
        fullName: x.fullName ?? '',
        faydaId: x.faydaId ?? null,
        phone: x.phone ?? null,
        region: x.region ?? null,
        woreda: x.woreda ?? null,
        kebele: x.kebele ?? null,
        kebeleId: x.kebeleCode ?? null,
        status: x.status === 'INACTIVE' ? 'INACTIVE' : 'ACTIVE',
        registeredAt: x.registeredAt ?? null
      }));
      return { status: 'OK', matches };
    } catch (e) {
      return { status: 'UNAVAILABLE', reason: reasonOf(e) };
    }
  }
}
