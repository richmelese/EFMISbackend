import { Inject, Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, In, Repository } from 'typeorm';
import { AuthUser } from '../../common/types/auth-user';
import { stamp } from '../../common/utils/helpers';
import {
  ATI_CONNECTOR, AtiConnector, AtiQuery, FAYDA_CONNECTOR, FaydaConnector, NRLAIS_CONNECTOR, NrlaisConnector
} from '../external/connectors/types';
import { FarmerVerification, VerificationKind } from './entities/farmer-verification.entity';
import { AtiCheck, atiOutcome, FaydaCheck, faydaOutcome, LandCheck, landOutcome, normalizeFaydaId, validFaydaFormat } from './verification-rules';

export interface Logged<T> {
  check: T;
  logId: string;
}

export interface CheckContext {
  user: AuthUser | null;
  farmerId?: string | null;
}

@Injectable()
export class FarmerVerificationService {
  constructor(
    @Inject(FAYDA_CONNECTOR) private readonly faydaApi: FaydaConnector,
    @Inject(NRLAIS_CONNECTOR) private readonly nrlaisApi: NrlaisConnector,
    @Inject(ATI_CONNECTOR) private readonly atiApi: AtiConnector,
    @InjectRepository(FarmerVerification) private readonly log: Repository<FarmerVerification>
  ) {}

  private async record(kind: VerificationKind, subject: string, result: string, reason: string | null, source: string, ctx: CheckContext): Promise<string> {
    const row = await this.log.save({ kind, subject: subject.slice(0, 80), result, reason, source, userId: ctx.user?.id ?? null, farmerId: ctx.farmerId ?? null });
    return row.id;
  }

  /** A check the officer confirmed by hand (no registry connected). Logged like any other, with source MANUAL. */
  async manual(kind: VerificationKind, subject: string, ctx: CheckContext): Promise<string> {
    return this.record(kind, subject, 'VERIFIED', 'MANUAL', 'MANUAL', ctx);
  }

  async fayda(rawId: string, ctx: CheckContext & { expected?: { firstName?: string; gender?: string } }): Promise<Logged<FaydaCheck>> {
    const faydaId = normalizeFaydaId(rawId);
    const lookup = validFaydaFormat(faydaId) ? await this.faydaApi.lookup(faydaId) : null;
    const check = faydaOutcome(faydaId, lookup, ctx.expected);
    const reason =
      check.status === 'MISMATCH' ? `fields: ${check.fields.join(', ')}`
      : check.status === 'VERIFIED' && check.missing.length ? `partial: ${check.missing.join(', ')}`
      : lookup?.status === 'UNAVAILABLE' ? lookup.reason
      : !lookup ? 'BAD_FORMAT'
      : lookup.status === 'NOT_FOUND' ? 'NOT_FOUND'
      : null;
    const result = check.status === 'VERIFIED' && check.missing.length ? 'PARTIAL' : check.status;
    return { check, logId: await this.record('FAYDA', faydaId, result, reason, lookup ? this.faydaApi.source : 'LOCAL', ctx) };
  }

  async land(landCertNumber: string, ctx: CheckContext): Promise<Logged<LandCheck>> {
    const lookup = await this.nrlaisApi.lookup(landCertNumber.trim());
    const check = landOutcome(lookup);
    const reason = lookup.status === 'UNAVAILABLE' ? lookup.reason : check.status === 'VERIFIED' ? `registered area ${check.registeredAreaHa} ha` : null;
    return { check, logId: await this.record('NRLAIS', landCertNumber.trim(), check.status, reason, this.nrlaisApi.source, ctx) };
  }

  async ati(query: AtiQuery, ctx: CheckContext): Promise<Logged<AtiCheck>> {
    const lookup = await this.atiApi.search(query);
    const check = atiOutcome(lookup, query.kebeleId ?? null);
    const subject = query.faydaId ? `fayda:${query.faydaId}` : `name:${query.fullName ?? ''}@${query.kebeleId ?? ''}`;
    const reason = lookup.status === 'UNAVAILABLE' ? lookup.reason : 'record' in check ? check.record.atiFarmerId : null;
    return { check, logId: await this.record('ATI', subject, check.status, reason, this.atiApi.source, ctx) };
  }

  async attach(logIds: string[], farmerId: string, m: EntityManager): Promise<void> {
    if (logIds.length) await m.getRepository(FarmerVerification).update({ id: In(logIds) }, { farmerId });
  }

  async historyOf(farmerId: string) {
    const rows = await this.log.find({ where: { farmerId }, order: { id: 'DESC' }, take: 200 });
    return rows.map(r => ({ id: r.id, kind: r.kind, subject: r.subject, result: r.result, reason: r.reason, source: r.source, userId: r.userId, at: stamp(r.createdAt) }));
  }
}
