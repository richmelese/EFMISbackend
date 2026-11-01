import { QualityFlagsService } from './quality-flags.service';
import { Farmer } from '../farmers/entities/farmer.entity';
import { Farm } from '../farmers/entities/farm.entity';

describe('QualityFlagsService', () => {
  let service: QualityFlagsService;
  let submissionsRepo: any;
  let farmsRepo: any;

  beforeEach(() => {
    submissionsRepo = {
      createQueryBuilder: jest.fn()
    };
    farmsRepo = {
      find: jest.fn()
    };
    service = new QualityFlagsService(submissionsRepo, farmsRepo);
  });

  describe('Rule 1: OVER_CAPACITY', () => {
    it('flags OVER_CAPACITY with WARNING severity when requested exceeds recommended by > 15%', async () => {
      const farmer = {
        id: 'FARM-001',
        creditArrearsEtb: 0
      } as Farmer;

      const lines = [
        { fertilizerType: 'UREA', requestedQtl: 12.0, recommendedQtl: 10.0 }, // +20% -> triggers
        { fertilizerType: 'NPS_B', requestedQtl: 10.0, recommendedQtl: 10.0 }  // normal
      ];

      const result = await service.evaluate({
        farmer,
        lines,
        farms: [{ landCertStatus: 'VERIFIED' } as Farm],
        historicalAverageQtl: 25.0
      });

      expect(result.submissionFlags).toContainEqual(
        expect.objectContaining({
          code: 'OVER_CAPACITY',
          severity: 'WARNING'
        })
      );

      expect(result.lineFlags.UREA).toContainEqual(
        expect.objectContaining({
          code: 'OVER_CAPACITY',
          severity: 'WARNING'
        })
      );
      expect(result.lineFlags.NPS_B).toEqual([]);
    });

    it('does NOT flag OVER_CAPACITY when requested quantity is within 15% threshold', async () => {
      const farmer = {
        id: 'FARM-001',
        creditArrearsEtb: 0
      } as Farmer;

      const lines = [
        { fertilizerType: 'UREA', requestedQtl: 11.5, recommendedQtl: 10.0 } // +15% exact -> passes
      ];

      const result = await service.evaluate({
        farmer,
        lines,
        farms: [{ landCertStatus: 'VERIFIED' } as Farm],
        historicalAverageQtl: 20.0
      });

      expect(result.submissionFlags.some(f => f.code === 'OVER_CAPACITY')).toBe(false);
      expect(result.lineFlags.UREA).toEqual([]);
    });
  });

  describe('Rule 2: EXCESS_DEMAND', () => {
    it('flags EXCESS_DEMAND with WARNING severity when total requested exceeds 3-year historical average by > 30%', async () => {
      const farmer = {
        id: 'FARM-001',
        creditArrearsEtb: 0
      } as Farmer;

      const lines = [
        { fertilizerType: 'UREA', requestedQtl: 7.0, recommendedQtl: 7.0 },
        { fertilizerType: 'NPS_B', requestedQtl: 7.0, recommendedQtl: 7.0 }
      ]; // Total 14.0 qtl

      const result = await service.evaluate({
        farmer,
        lines,
        farms: [{ landCertStatus: 'VERIFIED' } as Farm],
        historicalAverageQtl: 10.0 // 14.0 > 10.0 * 1.30 (13.0) -> +40% spike
      });

      expect(result.submissionFlags).toContainEqual(
        expect.objectContaining({
          code: 'EXCESS_DEMAND',
          severity: 'WARNING',
          reason: expect.stringContaining('30%')
        })
      );
    });

    it('does not flag EXCESS_DEMAND when request is within 30% of historical average', async () => {
      const farmer = {
        id: 'FARM-001',
        creditArrearsEtb: 0
      } as Farmer;

      const lines = [
        { fertilizerType: 'UREA', requestedQtl: 6.0, recommendedQtl: 6.0 },
        { fertilizerType: 'NPS_B', requestedQtl: 6.5, recommendedQtl: 6.5 }
      ]; // Total 12.5 qtl <= 10 * 1.30 (13.0)

      const result = await service.evaluate({
        farmer,
        lines,
        farms: [{ landCertStatus: 'VERIFIED' } as Farm],
        historicalAverageQtl: 10.0
      });

      expect(result.submissionFlags.some(f => f.code === 'EXCESS_DEMAND')).toBe(false);
    });
  });

  describe('Rule 3: CREDIT_ARREARS', () => {
    it('flags CREDIT_ARREARS with CRITICAL severity when farmer has unpaid arrears', async () => {
      const farmer = {
        id: 'FARM-001',
        creditArrearsEtb: 4250.5
      } as Farmer;

      const lines = [{ fertilizerType: 'UREA', requestedQtl: 2.0, recommendedQtl: 2.0 }];

      const result = await service.evaluate({
        farmer,
        lines,
        farms: [{ landCertStatus: 'VERIFIED' } as Farm],
        historicalAverageQtl: 5.0
      });

      expect(result.submissionFlags).toContainEqual(
        expect.objectContaining({
          code: 'CREDIT_ARREARS',
          severity: 'CRITICAL',
          reason: expect.stringContaining('4,250.5')
        })
      );
    });

    it('does not flag CREDIT_ARREARS when arrears are 0', async () => {
      const farmer = {
        id: 'FARM-001',
        creditArrearsEtb: 0
      } as Farmer;

      const result = await service.evaluate({
        farmer,
        lines: [{ fertilizerType: 'UREA', requestedQtl: 2.0, recommendedQtl: 2.0 }],
        farms: [{ landCertStatus: 'VERIFIED' } as Farm],
        historicalAverageQtl: 5.0
      });

      expect(result.submissionFlags.some(f => f.code === 'CREDIT_ARREARS')).toBe(false);
    });
  });

  describe('Rule 4: LAND_SIZE_UNVERIFIED', () => {
    it('flags LAND_SIZE_UNVERIFIED with INFO severity when farm plots have pending land certs', async () => {
      const farmer = {
        id: 'FARM-001',
        creditArrearsEtb: 0
      } as Farmer;

      const farms = [
        { id: 'PLOT-01', landCertStatus: 'VERIFIED' } as Farm,
        { id: 'PLOT-02', landCertStatus: 'PENDING' } as Farm
      ];

      const result = await service.evaluate({
        farmer,
        lines: [{ fertilizerType: 'UREA', requestedQtl: 2.0, recommendedQtl: 2.0 }],
        farms,
        historicalAverageQtl: 5.0
      });

      expect(result.submissionFlags).toContainEqual(
        expect.objectContaining({
          code: 'LAND_SIZE_UNVERIFIED',
          severity: 'INFO',
          reason: expect.stringContaining('1 plot(s)')
        })
      );
    });

    it('does not flag LAND_SIZE_UNVERIFIED when all plots are verified', async () => {
      const farmer = {
        id: 'FARM-001',
        creditArrearsEtb: 0
      } as Farmer;

      const farms = [{ id: 'PLOT-01', landCertStatus: 'VERIFIED' } as Farm];

      const result = await service.evaluate({
        farmer,
        lines: [{ fertilizerType: 'UREA', requestedQtl: 2.0, recommendedQtl: 2.0 }],
        farms,
        historicalAverageQtl: 5.0
      });

      expect(result.submissionFlags.some(f => f.code === 'LAND_SIZE_UNVERIFIED')).toBe(false);
    });
  });

  describe('Combined quality flag evaluation', () => {
    it('evaluates all 4 rules concurrently and returns combined flags with correct severities', async () => {
      const farmer = {
        id: 'FARM-001',
        creditArrearsEtb: 8000
      } as Farmer;

      const farms = [
        { id: 'PLOT-01', landCertStatus: 'PENDING' } as Farm
      ];

      const lines = [
        { fertilizerType: 'UREA', requestedQtl: 20.0, recommendedQtl: 10.0 } // OVER_CAPACITY + EXCESS_DEMAND
      ];

      const result = await service.evaluate({
        farmer,
        lines,
        farms,
        historicalAverageQtl: 10.0
      });

      const codes = result.submissionFlags.map(f => f.code);
      expect(codes).toContain('OVER_CAPACITY');
      expect(codes).toContain('EXCESS_DEMAND');
      expect(codes).toContain('CREDIT_ARREARS');
      expect(codes).toContain('LAND_SIZE_UNVERIFIED');

      expect(result.submissionFlags.find(f => f.code === 'CREDIT_ARREARS')?.severity).toBe('CRITICAL');
      expect(result.submissionFlags.find(f => f.code === 'OVER_CAPACITY')?.severity).toBe('WARNING');
      expect(result.submissionFlags.find(f => f.code === 'LAND_SIZE_UNVERIFIED')?.severity).toBe('INFO');
    });
  });
});

