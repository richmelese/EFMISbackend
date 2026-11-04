import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Not, Repository } from 'typeorm';
import { roundTo } from '../../common/utils/decimal';
import { Farmer } from '../farmers/entities/farmer.entity';
import { Farm } from '../farmers/entities/farm.entity';
import { DemandSubmission, QualityFlag } from './entities/demand-submission.entity';

export interface EvaluateLineInput {
  fertilizerType: string;
  requestedQtl: number;
  recommendedQtl?: number;
}

export interface EvaluateQualityFlagsInput {
  farmer: Farmer;
  seasonId?: string;
  lines: EvaluateLineInput[];
  farms?: Farm[];
  historicalAverageQtl?: number;
}

export interface EvaluatedQualityFlagsResult {
  submissionFlags: QualityFlag[];
  lineFlags: Record<string, QualityFlag[]>;
}

@Injectable()
export class QualityFlagsService {
  constructor(
    @InjectRepository(DemandSubmission) private readonly submissionsRepo: Repository<DemandSubmission>,
    @InjectRepository(Farm) private readonly farmsRepo: Repository<Farm>
  ) {}

  async getHistoricalAverageUptake(farmerId: string, currentSeasonId?: string): Promise<number | null> {
    const qb = this.submissionsRepo
      .createQueryBuilder('ds')
      .where('ds.farmer_id = :farmerId', { farmerId })
      .andWhere("ds.status != 'REJECTED'");

    if (currentSeasonId) {
      qb.andWhere('ds.season_id != :currentSeasonId', { currentSeasonId });
    }

    qb.orderBy('ds.created_at', 'DESC').limit(3);

    const past = await qb.getMany();
    if (!past.length) return null;

    const values = past.map(s => {
      const val = s.totalApprovedQtl !== null && s.totalApprovedQtl !== undefined
        ? Number(s.totalApprovedQtl)
        : Number(s.totalRequestedQtl);
      return isNaN(val) ? 0 : val;
    });

    const sum = values.reduce((acc, curr) => acc + curr, 0);
    return roundTo(sum / values.length, 2);
  }

  async evaluate(input: EvaluateQualityFlagsInput): Promise<EvaluatedQualityFlagsResult> {
    const { farmer, seasonId, lines } = input;
    const submissionFlags: QualityFlag[] = [];
    const lineFlags: Record<string, QualityFlag[]> = {};

    let anyLineOverCapacity = false;
    let totalRequested = 0;
    let totalRecommended = 0;

    for (const line of lines) {
      const flags: QualityFlag[] = [];
      const req = Number(line.requestedQtl) || 0;
      const rec = Number(line.recommendedQtl) || 0;
      totalRequested += req;
      totalRecommended += rec;

      if (rec > 0 && req > roundTo(rec * 1.15, 2)) {
        flags.push({
          code: 'OVER_CAPACITY',
          severity: 'WARNING',
          reason: `Requested ${line.fertilizerType} (${req} qtl) exceeds recommended agronomic ceiling (${rec} qtl) by more than 15%`
        });
        anyLineOverCapacity = true;
      }

      lineFlags[line.fertilizerType] = flags;
    }

    totalRequested = roundTo(totalRequested, 2);
    totalRecommended = roundTo(totalRecommended, 2);

    if (anyLineOverCapacity || (totalRecommended > 0 && totalRequested > roundTo(totalRecommended * 1.15, 2))) {
      submissionFlags.push({
        code: 'OVER_CAPACITY',
        severity: 'WARNING',
        reason: `Requested fertilizer quantity exceeds recommended agronomic ceiling by more than 15%`
      });
    }

    let histAvg = input.historicalAverageQtl;
    if (histAvg === undefined) {
      histAvg = await this.getHistoricalAverageUptake(farmer.id, seasonId) ?? undefined;
    }

    if (histAvg !== undefined && histAvg > 0 && totalRequested > roundTo(histAvg * 1.30, 2)) {
      submissionFlags.push({
        code: 'EXCESS_DEMAND',
        severity: 'WARNING',
        reason: `Requested total demand (${totalRequested} qtl) exceeds 3-year historical average uptake (${histAvg} qtl) by more than 30%`
      });
    }

    const arrears = Number(farmer.creditArrearsEtb) || 0;
    if (arrears > 0) {
      submissionFlags.push({
        code: 'CREDIT_ARREARS',
        severity: 'CRITICAL',
        reason: `Farmer has outstanding credit arrears of ${arrears.toLocaleString('en-US')} ETB`
      });
    }

    let farms = input.farms;
    if (!farms) {
      farms = await this.farmsRepo.find({ where: { farmerId: farmer.id, active: true } });
    }

    const unverifiedFarms = farms.filter(f => f.landCertStatus !== 'VERIFIED');
    if (unverifiedFarms.length > 0) {
      submissionFlags.push({
        code: 'LAND_SIZE_UNVERIFIED',
        severity: 'INFO',
        reason: `Farmer has ${unverifiedFarms.length} plot(s) with unverified land certificates pending NRLAIS validation`
      });
    }

    return {
      submissionFlags,
      lineFlags
    };
  }
}

