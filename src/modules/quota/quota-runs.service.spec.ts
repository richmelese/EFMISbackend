import { QuotaRunsService } from './quota-runs.service';
import { QuotaEngineService } from './quota-engine.service';
import { RULES } from '../../common/constants/rules';
import { AuthUser } from '../../common/types/auth-user';

describe('QuotaRunsService (Stage A - REQ-1.4-001/005)', () => {
  let service: QuotaRunsService;
  let mockRunsRepo: any;
  let mockRequestsRepo: any;
  let mockRegionsRepo: any;
  let mockDemandTotalsRepo: any;
  let mockSoilProfilesRepo: any;
  let mockDemandDocsRepo: any;
  let mockMeetingsRepo: any;
  let mockDs: any;
  let mockAudit: any;
  let mockSignatures: any;
  let mockNotifications: any;
  let mockSettings: any;
  let mockHierarchy: any;
  let mockAggregation: any;
  let mockComments: any;

  const demoRegions = [
    { id: 'REG-AMHARA', name: 'Amhara', code: 'AM', historicalUptakeMt: 600000, soilNeedIndex: 1.1, creditArrearsEtb: 1000000, quotaAllocationMt: 0, sort: 1 },
    { id: 'REG-OROMIA', name: 'Oromia', code: 'OR', historicalUptakeMt: 800000, soilNeedIndex: 1.0, creditArrearsEtb: 2000000, quotaAllocationMt: 0, sort: 2 }
  ];

  beforeEach(() => {
    mockRunsRepo = {
      find: jest.fn().mockResolvedValue([]),
      findOne: jest.fn().mockResolvedValue(null),
      findOneBy: jest.fn().mockImplementation(({ id }) => {
        if (id === 'RUN-1') {
          return Promise.resolve({
            id: 'RUN-1',
            label: 'Baseline 70/20/10',
            season: 'Meher 2026',
            weights: { historical: 70, soilIndex: 20, arrearsPenalty: 10 },
            nationalTotalMt: 1000000,
            status: 'PUBLISHED',
            results: {
              regions: [
                { regionId: 'REG-AMHARA', regionName: 'Amhara', provisionalQuotaMT: 430000, sharePercent: 43 },
                { regionId: 'REG-OROMIA', regionName: 'Oromia', provisionalQuotaMT: 570000, sharePercent: 57 }
              ]
            }
          });
        }
        if (id === 'RUN-2') {
          return Promise.resolve({
            id: 'RUN-2',
            label: 'Soil Priority 30/50/20',
            season: 'Meher 2026',
            weights: { historical: 30, soilIndex: 50, arrearsPenalty: 20 },
            nationalTotalMt: 1000000,
            status: 'SCENARIO',
            results: {
              regions: [
                { regionId: 'REG-AMHARA', regionName: 'Amhara', provisionalQuotaMT: 460000, sharePercent: 46 },
                { regionId: 'REG-OROMIA', regionName: 'Oromia', provisionalQuotaMT: 540000, sharePercent: 54 }
              ]
            }
          });
        }
        return Promise.resolve(null);
      }),
      save: jest.fn().mockImplementation(run => Promise.resolve(run)),
      create: jest.fn().mockImplementation(dto => dto)
    };

    mockRequestsRepo = {
      find: jest.fn().mockResolvedValue([]),
      createQueryBuilder: jest.fn().mockReturnValue({
        select: jest.fn().mockReturnThis(),
        addSelect: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        groupBy: jest.fn().mockReturnThis(),
        getRawMany: jest.fn().mockResolvedValue([])
      })
    };

    mockRegionsRepo = {
      find: jest.fn().mockResolvedValue(demoRegions),
      findOneBy: jest.fn().mockResolvedValue(demoRegions[0])
    };

    mockDemandTotalsRepo = {
      find: jest.fn().mockResolvedValue([
        { unitId: 'REG-AMHARA', fertilizerType: 'ALL', quintals: 6500000, stage: 'REGION_APPROVED' }
      ])
    };

    mockSoilProfilesRepo = {
      find: jest.fn().mockResolvedValue([
        { regionId: 'REG-AMHARA', nDeficiencyPct: 40, pDeficiencyPct: 50, acidicAreaPct: 30 }
      ])
    };

    mockDemandDocsRepo = {
      findOne: jest.fn().mockResolvedValue({
        content: {
          netImportRequirement: { totalNetImportMT: 1400000 },
          nationalDemand: { totalDemandMT: 1400000 }
        }
      })
    };

    mockMeetingsRepo = {
      find: jest.fn().mockResolvedValue([]),
      findOneBy: jest.fn().mockResolvedValue({
        id: 'QM-1',
        season: 'Meher 2026',
        title: 'Meeting 1',
        agenda: 'Review quotas',
        status: 'SCHEDULED',
        scheduledAt: new Date(),
        attendees: [{ name: 'MoA Chair', role: 'MOA' }],
        agreedAdjustments: []
      }),
      save: jest.fn().mockImplementation(m => Promise.resolve(m)),
      create: jest.fn().mockImplementation(dto => dto),
      update: jest.fn().mockResolvedValue({ affected: 1 }),
      createQueryBuilder: jest.fn().mockReturnValue({
        orderBy: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        getMany: jest.fn().mockResolvedValue([])
      })
    };

    mockDs = {
      transaction: jest.fn().mockImplementation(async cb => cb({
        getRepository: jest.fn().mockImplementation(cls => {
          if (cls?.name === 'QuotaMeeting') return mockMeetingsRepo;
          return mockRunsRepo;
        })
      }))
    };

    mockAudit = { record: jest.fn().mockResolvedValue(undefined) };
    mockSignatures = { sign: jest.fn().mockResolvedValue({ id: 'SIG-1' }) };
    mockNotifications = { notify: jest.fn().mockResolvedValue(undefined) };
    mockSettings = {
      get: jest.fn().mockResolvedValue(RULES.defaultQuotaWeights),
      set: jest.fn().mockResolvedValue(undefined),
      currentSeason: jest.fn().mockResolvedValue('Meher 2026')
    };
    mockHierarchy = { regionToFrontend: jest.fn().mockImplementation(r => ({ id: r.id, name: r.name })) };
    mockAggregation = {
      nationalSummary: jest.fn().mockResolvedValue({
        netImportRequirementMT: 1400000,
        grossNationalDemandMT: 1400000
      })
    };
    mockComments = { list: jest.fn().mockResolvedValue([]) };

    service = new QuotaRunsService(
      mockDs,
      mockRunsRepo,
      mockRequestsRepo,
      mockRegionsRepo,
      mockDemandTotalsRepo,
      mockSoilProfilesRepo,
      mockDemandDocsRepo,
      mockMeetingsRepo,
      new QuotaEngineService(),
      mockAudit,
      mockSignatures,
      mockNotifications,
      mockSettings,
      mockHierarchy,
      mockAggregation,
      mockComments,
      { isConfigured: () => false, createRoomToken: jest.fn() } as any,
      { find: jest.fn().mockResolvedValue([]) } as any
    );
  });

  describe('provisional calculation', () => {
    it('uses live approved demand totals when available and falls back gracefully when absent', async () => {
      const inputs = await service.buildRegionInputs('Meher 2026');
      expect(inputs).toHaveLength(2);

      const amhara = inputs.find(r => r.id === 'REG-AMHARA')!;
      expect(amhara.isLiveDemand).toBe(true);
      expect(amhara.fallbackHistorical).toBe(false);
      expect(amhara.historicalUptakeMt).toBe(650000); // from demandTotals (6,500,000 qtl / 10)

      const oromia = inputs.find(r => r.id === 'REG-OROMIA')!;
      expect(oromia.isLiveDemand).toBe(false);
      expect(oromia.fallbackHistorical).toBe(true);
      expect(oromia.historicalUptakeMt).toBe(800000); // from region historicalUptakeMt fallback
    });

    it('computes provisional quota with 3-month delivery windows and product disaggregation', async () => {
      const res = await service.provisional({ historical: 60, soilIndex: 25, arrearsPenalty: 15, totalMT: 1400000 });
      expect(res.algorithmVersion).toBe('EFMIS-QA-1.0');
      expect(res.nationalTotalMT).toBe(1400000);
      expect(res.validation.equalsNationalTotal).toBe(true);
      expect(res.validation.sumOfQuotasMT).toBe(1400000);

      // Check delivery windows
      expect(res.procurementSchedule.window1MT).toBeGreaterThan(0);
      expect(res.procurementSchedule.window2MT).toBeGreaterThan(0);
      expect(res.procurementSchedule.window3MT).toBeGreaterThan(0);
      expect(res.procurementSchedule.window1MT + res.procurementSchedule.window2MT + res.procurementSchedule.window3MT).toBe(1400000);
    });

    const regionalUser = {
      name: 'Amhara Head',
      role: 'REGIONAL_BUREAU_HEAD',
      regionId: 'REG-AMHARA',
      permissions: ['quota:read']
    } as unknown as AuthUser;

    it('shows a regional head nothing until a run is published', async () => {
      mockRunsRepo.findOne.mockResolvedValueOnce(null);
      const res = await service.provisional({ historical: 60, soilIndex: 25, arrearsPenalty: 15, totalMT: 1400000 }, regionalUser);
      expect(res.regions).toHaveLength(0);
    });

    it('shows a regional head only their own region from the published run', async () => {
      mockRunsRepo.findOne.mockResolvedValueOnce({
        id: 'RUN-1',
        status: 'PUBLISHED',
        results: {
          nationalTotalMT: 1400000,
          regions: [
            { regionId: 'REG-AMHARA', provisionalQuotaMT: 600000 },
            { regionId: 'REG-OROMIA', provisionalQuotaMT: 800000 }
          ]
        }
      });
      const res = await service.provisional({ historical: 60, soilIndex: 25, arrearsPenalty: 15, totalMT: 1400000 }, regionalUser);
      expect(res.regions).toHaveLength(1);
      expect(res.regions[0].regionId).toBe('REG-AMHARA');
    });
  });

  describe('ephemeral simulation (simulateRun)', () => {
    it('returns simulation output with variance vs published baseline without saving to database', async () => {
      mockRunsRepo.findOne.mockResolvedValueOnce({
        id: 'RUN-1',
        season: 'Meher 2026',
        status: 'PUBLISHED',
        results: {
          regions: [
            { regionId: 'REG-AMHARA', provisionalQuotaMT: 600000 },
            { regionId: 'REG-OROMIA', provisionalQuotaMT: 800000 }
          ]
        }
      });

      const user = { name: 'MoA Officer', role: 'MOA', permissions: ['quota:generate'] } as AuthUser;
      const sim = await service.simulateRun({
        weights: { historical: 40, soilIndex: 40, arrearsPenalty: 20 },
        totalMT: 1400000,
        label: 'Simulation Test'
      }, user);

      expect(sim.simulated).toBe(true);
      expect(sim.label).toBe('Simulation Test');
      expect(sim.varianceVsBaseline).toBeDefined();
      expect(sim.varianceVsBaseline).toHaveLength(2);

      // Database save was NOT called
      expect(mockRunsRepo.save).not.toHaveBeenCalled();
    });
  });

  describe('compareRuns', () => {
    it('compares two runs and generates delta matrix with metric tonnage and percentage shifts', async () => {
      const comparison = await service.compareRuns({ runA: 'RUN-1', runB: 'RUN-2' });
      expect(comparison.runs).toHaveLength(2);
      expect(comparison.deltaMatrix).toHaveLength(2);

      const amharaDelta = comparison.deltaMatrix.find(d => d.regionId === 'REG-AMHARA')!;
      expect(amharaDelta).toBeDefined();
      expect(amharaDelta.deltaMT).toBe(30000); // 460000 - 430000
      expect(amharaDelta.deltaPct).toBeCloseTo(6.98, 1);
    });

    it('rejects comparison if fewer than two run IDs provided', async () => {
      await expect(service.compareRuns({ ids: 'RUN-1' })).rejects.toThrow(/Provide \?ids=RUN1,RUN2/);
    });
  });

  describe('Virtual Quota Allocation Meetings (REQ-1.4-003)', () => {
    it('creates a scheduled meeting with attendees and agenda', async () => {
      const user = { name: 'MoA Chair', role: 'MOA' } as AuthUser;
      const meeting = await service.createMeeting(user, {
        season: 'Meher 2026',
        title: 'Virtual Quota Allocation Meeting',
        agenda: 'Review regional provisional quotas'
      }, { ip: '127.0.0.1' });

      expect(meeting).toBeDefined();
      expect(meeting.status).toBe('SCHEDULED');
      expect(meeting.title).toBe('Virtual Quota Allocation Meeting');
      expect(mockMeetingsRepo.save).toHaveBeenCalled();
      expect(mockAudit.record).toHaveBeenCalledWith(user, 'QUOTA_MEETING_SCHEDULED', expect.any(String), expect.any(Object), expect.any(Object), expect.anything());
    });

    it('joins a meeting and auto-generates official meeting minutes', async () => {
      const user = { name: 'Amhara Bureau Head', role: 'REGIONAL_BUREAU_HEAD', regionId: 'REG-AMHARA' } as AuthUser;
      const joined = await service.joinMeeting(user, 'QM-1');
      expect(joined.status).toBe('IN_SESSION');
      expect(joined.attendees.some(a => a.name === 'Amhara Bureau Head')).toBe(true);

      const minutes = await service.generateMeetingMinutes(user, 'QM-1');
      expect(minutes.meetingId).toBe('QM-1');
      expect(minutes.minutesText).toContain('MINISTRY OF AGRICULTURE');
      expect(minutes.minutesText).toContain('VIRTUAL QUOTA ALLOCATION & NEGOTIATION MINUTES');
      expect(minutes.minutesText).toContain('Proclamation No. 1078/2018');
    });

    it('concludes a meeting and updates status with agreed adjustments', async () => {
      const user = { name: 'MoA State Minister', role: 'MOA' } as AuthUser;
      const concluded = await service.concludeMeeting(user, 'QM-1', {
        agreedAdjustments: [{ regionId: 'REG-AMHARA', agreedMT: 15000, note: 'Irrigation addition' }]
      }, { ip: '127.0.0.1' });

      expect(concluded).toBeDefined();
      expect(mockMeetingsRepo.update).toHaveBeenCalledWith(
        { id: 'QM-1' },
        expect.objectContaining({ status: 'CONCLUDED' })
      );
      expect(mockAudit.record).toHaveBeenCalledWith(user, 'QUOTA_MEETING_CONCLUDED', 'QM-1', expect.any(Object), expect.any(Object), expect.anything());
    });
  });
});
