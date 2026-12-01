import { Injectable } from '@nestjs/common';
import { RULES } from '../../common/constants/rules';
import { Errors } from '../../common/utils/errors';
import { round } from '../../common/utils/helpers';
import { ProductShare, splitTotal } from './product-split';

export const ALGORITHM_VERSION = 'EFMIS-QA-1.0';

export interface QuotaWeights {
  historical: number;
  soilIndex: number;
  arrearsPenalty: number;
}

export interface QuotaRegionInput {
  id: string;
  name: string;
  code: string;
  historicalUptakeMt: number;
  soilNeedIndex: number;
  creditArrearsEtb: number;
  quotaAllocationMt: number;
  isLiveDemand?: boolean;
  fallbackHistorical?: boolean;
  /** How this region's demand splits across products; defaults to the national planning split. */
  productShare?: ProductShare;
}

export interface FertilizerWindowBreakdown {
  totalMT: number;
  window1MT: number;
  window2MT: number;
  window3MT: number;
}

@Injectable()
export class QuotaEngineService {
  readonly algorithmVersion = ALGORITHM_VERSION;

  validateWeights(w: Partial<QuotaWeights>): void {
    const sum = (w.historical || 0) + (w.soilIndex || 0) + (w.arrearsPenalty || 0);
    if (Math.abs(sum - 100) > 0.01) throw Errors.unprocessable(`Weights must sum to 100% (got ${sum}%)`);
  }

  compute(weights: QuotaWeights, nationalTotalMT: number, regions: QuotaRegionInput[]) {
    this.validateWeights(weights);
    const split = RULES.productSplit;
    const total = nationalTotalMT;

    if (!regions.length) {
      return {
        algorithmVersion: ALGORITHM_VERSION,
        formula: `share_i = (w_hist·H_i + w_soil·S_i + w_arrears·R_i)/100 ; quota_i = share_i × NationalTotal`,
        weights,
        nationalTotalMT: total,
        validation: {
          sumOfQuotasMT: 0,
          equalsNationalTotal: total === 0,
          minThresholdPct: RULES.minRegionSharePct,
          maxThresholdPct: RULES.maxRegionSharePct,
          dataAvailability: 'MISSING_HISTORICAL_DATA',
          dataCompleteness: { totalRegions: 0, liveDemandRegions: 0, fallbackHistoricalRegions: 0 }
        },
        procurementSchedule: { window1MT: 0, window2MT: 0, window3MT: 0 },
        regions: []
      };
    }

    const sumHist = regions.reduce((s, r) => s + (r.historicalUptakeMt || 0), 0) || 1;
    const sumSoil = regions.reduce((s, r) => s + (r.historicalUptakeMt || 0) * (r.soilNeedIndex || 1), 0) || 1;
    const intensity = regions.map(r => ((r.historicalUptakeMt > 0) ? (r.creditArrearsEtb || 0) / r.historicalUptakeMt : 0));
    const maxInt = Math.max(...intensity, 1);
    const repay = regions.map((r, i) => (r.historicalUptakeMt || 0) * (1 - (intensity[i] / maxInt) * 0.9));
    const sumRepay = repay.reduce((s, v) => s + v, 0) || 1;

    const work = regions.map((r, i) => {
      const H = (r.historicalUptakeMt || 0) / sumHist;
      const S = ((r.historicalUptakeMt || 0) * (r.soilNeedIndex || 1)) / sumSoil;
      const R = repay[i] / sumRepay;
      const share = (weights.historical * H + weights.soilIndex * S + weights.arrearsPenalty * R) / 100;
      return {
        regionId: r.id,
        regionName: r.name,
        code: r.code,
        inputs: {
          historicalUptakeMT: r.historicalUptakeMt,
          soilNeedIndex: r.soilNeedIndex,
          creditArrearsETB: r.creditArrearsEtb,
          arrearsIntensityETBperMT: round(intensity[i], 1),
          isLiveDemand: Boolean(r.isLiveDemand),
          fallbackHistorical: Boolean(r.fallbackHistorical)
        },
        factorShares: { historical: round(H * 100, 3), soilNeed: round(S * 100, 3), repaymentAdjusted: round(R * 100, 3) },
        contributionsMT: {
          historical: Math.round((total * weights.historical * H) / 100),
          soilIndex: Math.round((total * weights.soilIndex * S) / 100),
          arrearsAdjusted: Math.round((total * weights.arrearsPenalty * R) / 100)
        },
        share,
        productShare: r.productShare,
        currentQuotaMT: r.quotaAllocationMt,
        floorApplied: null as 'MIN' | 'MAX' | null
      };
    });

    const minShare = RULES.minRegionSharePct / 100, maxShare = RULES.maxRegionSharePct / 100;
    for (let iter = 0; iter < 10; iter++) {
      let fixed = 0, freeSum = 0;
      for (const r of work) {
        if (r.share < minShare) { r.share = minShare; r.floorApplied = 'MIN'; }
        if (r.share > maxShare) { r.share = maxShare; r.floorApplied = 'MAX'; }
        if (r.floorApplied) fixed += r.share; else freeSum += r.share;
      }
      const scale = freeSum ? (1 - fixed) / freeSum : 1;
      if (Math.abs(scale - 1) < 1e-9) break;
      for (const r of work) if (!r.floorApplied) r.share *= scale;
    }

    const rows = work.map(({ share, ...r }) => {
      const quota = Math.round(share * total);
      const { NPSB: npsbMT, UREA: ureaMT, OTHER: otherMT } = splitTotal(quota, r.productShare ?? split);

      // Agronomic 3-month delivery windows (REQ-1.4-005): 40% basal, 35% main, 25% late/buffer
      const w1 = Math.round(quota * 0.40);
      const w2 = Math.round(quota * 0.35);
      const w3 = Math.max(0, quota - w1 - w2);

      const npsbW1 = Math.round(npsbMT * 0.40);
      const npsbW2 = Math.round(npsbMT * 0.35);
      const npsbW3 = Math.max(0, npsbMT - npsbW1 - npsbW2);

      const ureaW1 = Math.round(ureaMT * 0.40);
      const ureaW2 = Math.round(ureaMT * 0.35);
      const ureaW3 = Math.max(0, ureaMT - ureaW1 - ureaW2);

      const otherW1 = Math.round(otherMT * 0.40);
      const otherW2 = Math.round(otherMT * 0.35);
      const otherW3 = Math.max(0, otherMT - otherW1 - otherW2);

      return {
        ...r,
        sharePercent: round(share * 100, 2),
        provisionalQuotaMT: quota,
        npsbMT,
        ureaMT,
        otherMT,
        deliveryWindows: {
          window1MT: w1,
          window2MT: w2,
          window3MT: w3
        },
        byFertilizer: {
          NPSB: { totalMT: npsbMT, window1MT: npsbW1, window2MT: npsbW2, window3MT: npsbW3 } as FertilizerWindowBreakdown,
          UREA: { totalMT: ureaMT, window1MT: ureaW1, window2MT: ureaW2, window3MT: ureaW3 } as FertilizerWindowBreakdown,
          OTHER: { totalMT: otherMT, window1MT: otherW1, window2MT: otherW2, window3MT: otherW3 } as FertilizerWindowBreakdown
        },
        changeVsCurrentMT: quota - r.currentQuotaMT
      };
    });

    const diff = total - rows.reduce((s, r) => s + r.provisionalQuotaMT, 0);
    if (diff !== 0 && rows.length) {
      const topRow = [...rows].sort((a, b) => b.provisionalQuotaMT - a.provisionalQuotaMT)[0];
      topRow.provisionalQuotaMT += diff;
      topRow.deliveryWindows.window1MT += diff;
    }
    const sum = rows.reduce((s, r) => s + r.provisionalQuotaMT, 0);

    return {
      algorithmVersion: ALGORITHM_VERSION,
      formula: `share_i = (w_hist·H_i + w_soil·S_i + w_arrears·R_i)/100 ; quota_i = share_i × NationalTotal (equity floor ${RULES.minRegionSharePct}%, ceiling ${RULES.maxRegionSharePct}%)`,
      weights,
      nationalTotalMT: total,
      validation: {
        sumOfQuotasMT: sum,
        equalsNationalTotal: sum === total,
        minThresholdPct: RULES.minRegionSharePct,
        maxThresholdPct: RULES.maxRegionSharePct,
        dataAvailability: regions.every(r => r.historicalUptakeMt > 0) ? 'ALL_FACTORS_AVAILABLE' : 'MISSING_HISTORICAL_DATA',
        dataCompleteness: {
          totalRegions: regions.length,
          liveDemandRegions: regions.filter(r => r.isLiveDemand).length,
          fallbackHistoricalRegions: regions.filter(r => r.fallbackHistorical).length
        }
      },
      procurementSchedule: {
        window1MT: rows.reduce((s, r) => s + r.deliveryWindows.window1MT, 0),
        window2MT: rows.reduce((s, r) => s + r.deliveryWindows.window2MT, 0),
        window3MT: rows.reduce((s, r) => s + r.deliveryWindows.window3MT, 0)
      },
      regions: rows
    };
  }
}
