import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { KebeleReviewService } from './kebele-review.service';
import { DemandSubmission } from '../demand/entities/demand-submission.entity';
import { DemandLine } from '../demand/entities/demand-line.entity';
import { Farmer } from '../farmers/entities/farmer.entity';
import { FarmerDemand } from '../farmers/entities/farmer-demand.entity';
import { Farm } from '../farmers/entities/farm.entity';
import { Season } from '../seasons/entities/season.entity';
import { AdminUnitsService } from '../admin-units/admin-units.service';
import { SeasonsService } from '../seasons/seasons.service';
import { SignaturesService } from '../signatures/signatures.service';
import { WorkflowService } from '../workflow/workflow.service';
import { OutboxService } from '../outbox/outbox.service';
import { AuditService } from '../audit/audit.service';
import { NotificationsService } from '../notifications/notifications.service';
import { DomainEvents } from '../../common/events';
import { AuthUser } from '../../common/types/auth-user';

describe('KebeleReviewService (Stage E - reviews module)', () => {
  let service: KebeleReviewService;
  let mockDs: any;
  let mockSubmissionsRepo: any;
  let mockLinesRepo: any;
  let mockFarmersRepo: any;
  let mockFarmsRepo: any;
  let mockFarmerDemandRepo: any;
  let mockSeasonsRepo: any;
  let mockAdminUnits: any;
  let mockSeasons: any;
  let mockSignatures: any;
  let mockWorkflow: any;
  let mockOutbox: any;
  let mockAudit: any;
  let mockNotifications: any;
  let mockEvents: any;

  const testUser: AuthUser = {
    id: 'USR-KEBELE-001',
    name: 'Kebele Officer',
    email: 'kebele@lemat.et',
    phone: null,
    title: null,
    preferredLanguage: 'en',
    role: 'KEBELE',
    adminUnitId: 'KEB-01',
    kebeleId: 'KEB-01',
    woredaId: 'WOR-01',
    zoneId: 'ZON-01',
    regionId: 'REG-01'
  };

  const testSeason = {
    id: 'MEHER-2026',
    name: 'Meher 2026',
    type: 'MEHER',
    year: 2026,
    active: true
  };

  beforeEach(async () => {
    // the farmer's current demand lines (one per fertilizer, registry names)
    mockFarmerDemandRepo = {
      findOne: jest.fn(async ({ where }: any) => ({ farmerId: where.farmerId, type: where.type, reviewComment: null })),
      save: jest.fn(async (e) => e)
    };
    mockDs = {
      transaction: jest.fn(async (cb) => {
        const mockManager = {
          getRepository: jest.fn((entity) => {
            if (entity === DemandSubmission) return mockSubmissionsRepo;
            if (entity === DemandLine) return mockLinesRepo;
            if (entity === Farmer) return mockFarmersRepo;
            if (entity === Farm) return mockFarmsRepo;
            if (entity === FarmerDemand) return mockFarmerDemandRepo;
            return {
              findOne: jest.fn().mockResolvedValue(null),
              save: jest.fn(async (e) => e),
              update: jest.fn().mockResolvedValue({ affected: 1 })
            };
          })
        };
        return cb(mockManager);
      })
    };

    mockSubmissionsRepo = {
      findOne: jest.fn(),
      find: jest.fn(),
      save: jest.fn(async (s) => s),
      createQueryBuilder: jest.fn()
    };

    mockLinesRepo = {
      save: jest.fn(async (l) => l)
    };

    mockFarmersRepo = {
      findOne: jest.fn(),
      update: jest.fn()
    };

    mockFarmsRepo = {
      find: jest.fn().mockResolvedValue([{ id: 'FARM-1', farmerId: 'FARM-001', sizeHa: 2.5, active: true }])
    };

    mockSeasonsRepo = {
      findOne: jest.fn().mockResolvedValue(testSeason)
    };

    mockAdminUnits = {
      byId: jest.fn().mockResolvedValue({ id: 'KEB-01', name: 'Kebele 01', type: 'KEBELE', path: 'ETH.OR.AD.KEB01' }),
      unitRef: jest.fn().mockResolvedValue({
        id: 'KEB-01',
        kebeleId: 'KEB-01',
        woredaId: 'WOR-01',
        zoneId: 'ZON-01',
        regionId: 'REG-01',
        type: 'KEBELE',
        path: 'ETH.OR.AD.KEB01'
      })
    };

    mockSeasons = {
      current: jest.fn().mockResolvedValue(testSeason)
    };

    mockSignatures = {
      sign: jest.fn().mockResolvedValue({ id: 'SIG-2026-001', hash: 'sha256:abc1234' })
    };

    mockWorkflow = {
      act: jest.fn().mockResolvedValue(undefined)
    };

    mockOutbox = {
      enqueue: jest.fn().mockResolvedValue('OBX-001')
    };

    mockAudit = {
      record: jest.fn().mockResolvedValue(undefined)
    };

    mockNotifications = {
      notify: jest.fn().mockResolvedValue(undefined)
    };

    mockEvents = {
      publish: jest.fn().mockResolvedValue(undefined)
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        KebeleReviewService,
        { provide: DataSource, useValue: mockDs },
        { provide: getRepositoryToken(DemandSubmission), useValue: mockSubmissionsRepo },
        { provide: getRepositoryToken(DemandLine), useValue: mockLinesRepo },
        { provide: getRepositoryToken(Farmer), useValue: mockFarmersRepo },
        { provide: getRepositoryToken(Farm), useValue: mockFarmsRepo },
        { provide: getRepositoryToken(Season), useValue: mockSeasonsRepo },
        { provide: AdminUnitsService, useValue: mockAdminUnits },
        { provide: SeasonsService, useValue: mockSeasons },
        { provide: SignaturesService, useValue: mockSignatures },
        { provide: WorkflowService, useValue: mockWorkflow },
        { provide: OutboxService, useValue: mockOutbox },
        { provide: AuditService, useValue: mockAudit },
        { provide: NotificationsService, useValue: mockNotifications },
        { provide: DomainEvents, useValue: mockEvents }
      ]
    }).compile();

    service = module.get<KebeleReviewService>(KebeleReviewService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  describe('review (REQ-1.1-007)', () => {
    const mockSubmission: any = {
      id: 'SUB-2026-001',
      farmerId: 'FARM-001',
      seasonId: 'MEHER-2026',
      adminUnitId: 'KEB-01',
      status: 'SUBMITTED',
      totalRequestedQtl: 10,
      totalRecommendedQtl: 9,
      totalApprovedQtl: null,
      submittedBy: 'DA-001',
      lines: [
        { id: 'L-1', submissionId: 'SUB-2026-001', fertilizerType: 'UREA', requestedQtl: 5, recommendedQtl: 4, approvedQtl: null },
        { id: 'L-2', submissionId: 'SUB-2026-001', fertilizerType: 'NPS_B', requestedQtl: 5, recommendedQtl: 5, approvedQtl: null }
      ],
      farmer: { id: 'FARM-001', name: 'Abebe Bikila', firstName: 'Abebe', lastName: 'Bikila', kebele: 'Kebele 01' },
      season: testSeason
    };

    it('approves submission with PIN signature and updates total approved quantity', async () => {
      mockSubmissionsRepo.findOne.mockResolvedValue({ ...mockSubmission });

      const result = await service.review(testUser, 'SUB-2026-001', {
        action: 'APPROVE',
        pin: '1234',
        comments: 'Fully approved'
      });

      expect(mockSignatures.sign).toHaveBeenCalledWith(
        testUser,
        { pin: '1234' },
        'DEMAND_SUBMISSION',
        'SUB-2026-001',
        expect.any(Object),
        expect.any(Object)
      );
      expect(result.status).toBe('KEBELE_APPROVED');
      expect(result.totalApprovedQtl).toBe(10);
      expect(mockAudit.record).toHaveBeenCalled();
      expect(mockNotifications.notify).toHaveBeenCalled();
    });

    it('moves the farmer on with the decision on the current season\'s request', async () => {
      mockSubmissionsRepo.findOne.mockResolvedValue({ ...mockSubmission, season: { ...testSeason, isCurrent: true } });
      await service.review(testUser, 'SUB-2026-001', { action: 'APPROVE', pin: '1234' });
      expect(mockFarmersRepo.update).toHaveBeenCalledWith({ id: 'FARM-001' }, { approvalLevel: 'Kebele Approved • Forwarded to Woreda' });

      mockFarmersRepo.update.mockClear();
      mockSubmissionsRepo.findOne.mockResolvedValue({ ...mockSubmission, season: { ...testSeason, isCurrent: true } });
      await service.review(testUser, 'SUB-2026-001', { action: 'REQUEST_REVISION', comments: 'Check the land size' });
      expect(mockFarmersRepo.update).toHaveBeenCalledWith({ id: 'FARM-001' }, { approvalLevel: 'Returned for Revision' });
    });

    it('partially approves: approved lines are locked with their amount, the others return to the DA', async () => {
      const sub = { ...mockSubmission, season: { ...testSeason, isCurrent: true }, lines: mockSubmission.lines.map((l: any) => ({ ...l, status: null })) };
      mockSubmissionsRepo.findOne.mockResolvedValue(sub);
      const result = await service.review(testUser, 'SUB-2026-001', {
        action: 'PARTIAL_APPROVE',
        pin: '1234',
        comments: 'Urea above the soil recommendation',
        lines: [
          { fertilizerType: 'NPS_B', decision: 'APPROVE', approvedQtl: 4 },
          { fertilizerType: 'UREA', decision: 'REVISION', comments: 'Check the farm size' }
        ]
      });
      expect(result.status).toBe('PARTIALLY_APPROVED');
      expect(result.totalApprovedQtl).toBe(4);
      expect(sub.lines.find((l: any) => l.fertilizerType === 'NPS_B')).toMatchObject({ status: 'APPROVED', approvedQtl: 4 });
      expect(sub.lines.find((l: any) => l.fertilizerType === 'UREA')).toMatchObject({ status: 'REVISION_REQUESTED', approvedQtl: null, reviewComment: 'Check the farm size' });
      expect(mockSignatures.sign).toHaveBeenCalled();
      expect(mockFarmersRepo.update).toHaveBeenCalledWith({ id: 'FARM-001' }, { approvalLevel: 'Partially Approved • Revision Requested' });
      // each fertilizer keeps its own note on the farmer's demand lines: none on the approved one
      const saved = mockFarmerDemandRepo.save.mock.calls.map((c: any[]) => c[0]);
      expect(saved.find((d: any) => d.type === 'NPSB')?.reviewComment).toBeNull();
      expect(saved.find((d: any) => d.type === 'UREA')?.reviewComment).toBe('Check the farm size');
    });

    it('partial approval needs a decision for each open line and both outcomes', async () => {
      const fresh = () => ({ ...mockSubmission, lines: mockSubmission.lines.map((l: any) => ({ ...l, status: null })) });
      mockSubmissionsRepo.findOne.mockResolvedValue(fresh());
      await expect(service.review(testUser, 'SUB-2026-001', {
        action: 'PARTIAL_APPROVE', pin: '1234', comments: 'x', lines: [{ fertilizerType: 'NPS_B', decision: 'APPROVE' }]
      })).rejects.toThrow(/every open line/);
      mockSubmissionsRepo.findOne.mockResolvedValue(fresh());
      await expect(service.review(testUser, 'SUB-2026-001', {
        action: 'PARTIAL_APPROVE', pin: '1234', comments: 'x',
        lines: [{ fertilizerType: 'NPS_B', decision: 'APPROVE' }, { fertilizerType: 'UREA', decision: 'APPROVE' }]
      })).rejects.toThrow(/approves some lines and returns the others/);
    });

    it('only a submitted request can be reviewed', async () => {
      mockSubmissionsRepo.findOne.mockResolvedValue({ ...mockSubmission, status: 'PARTIALLY_APPROVED' });
      await expect(service.review(testUser, 'SUB-2026-001', { action: 'APPROVE', pin: '1234' })).rejects.toThrow(/Only a submitted request/);
    });

    it('leaves the farmer as is for a decision on another season\'s request', async () => {
      mockSubmissionsRepo.findOne.mockResolvedValue({ ...mockSubmission, season: { ...testSeason, isCurrent: false } });
      await service.review(testUser, 'SUB-2026-001', { action: 'APPROVE', pin: '1234' });
      expect(mockFarmersRepo.update).not.toHaveBeenCalled();
    });

    it('supports partial line-level approved quantities', async () => {
      mockSubmissionsRepo.findOne.mockResolvedValue({
        ...mockSubmission,
        lines: [
          { id: 'L-1', submissionId: 'SUB-2026-001', fertilizerType: 'UREA', requestedQtl: 5, recommendedQtl: 4, approvedQtl: null },
          { id: 'L-2', submissionId: 'SUB-2026-001', fertilizerType: 'NPS_B', requestedQtl: 5, recommendedQtl: 5, approvedQtl: null }
        ]
      });

      const result = await service.review(testUser, 'SUB-2026-001', {
        action: 'APPROVE',
        pin: '1234',
        lines: [
          { fertilizerType: 'UREA', approvedQtl: 4, comments: 'Capped to recommendation' },
          { fertilizerType: 'NPS_B', approvedQtl: 5 }
        ]
      });

      expect(result.totalApprovedQtl).toBe(9);
      expect(result.lines.find(l => l.fertilizerType === 'UREA')?.approvedQtl).toBe(4);
    });

    it('throws error when approving without PIN', async () => {
      mockSubmissionsRepo.findOne.mockResolvedValue({ ...mockSubmission });

      await expect(
        service.review(testUser, 'SUB-2026-001', {
          action: 'APPROVE',
          comments: 'No PIN'
        })
      ).rejects.toThrow(/PIN/i);
    });

    it('rejects submission with mandatory comments and zeroes approved total', async () => {
      mockSubmissionsRepo.findOne.mockResolvedValue({ ...mockSubmission });

      const result = await service.review(testUser, 'SUB-2026-001', {
        action: 'REJECT',
        comments: 'Arrears not cleared'
      });

      expect(result.status).toBe('REJECTED');
      expect(result.totalApprovedQtl).toBe(0);
      expect(mockSignatures.sign).not.toHaveBeenCalled();
    });

    it('throws error when rejecting without comments', async () => {
      mockSubmissionsRepo.findOne.mockResolvedValue({ ...mockSubmission });

      await expect(
        service.review(testUser, 'SUB-2026-001', {
          action: 'REJECT',
          comments: ''
        })
      ).rejects.toThrow(/Comments/i);
    });
  });

  describe('bulkReview (REQ-1.1-007)', () => {
    const mockBatchSubmissions = [
      {
        id: 'SUB-001',
        farmerId: 'FARM-001',
        seasonId: 'MEHER-2026',
        adminUnitId: 'KEB-01',
        status: 'SUBMITTED',
        totalRequestedQtl: 5,
        lines: [{ fertilizerType: 'UREA', requestedQtl: 5, approvedQtl: null }]
      },
      {
        id: 'SUB-002',
        farmerId: 'FARM-002',
        seasonId: 'MEHER-2026',
        adminUnitId: 'KEB-01',
        status: 'SUBMITTED',
        totalRequestedQtl: 7,
        lines: [{ fertilizerType: 'NPS_B', requestedQtl: 7, approvedQtl: null }]
      }
    ];
    // fresh copies: a review changes the submissions it is given
    const freshBatch = () => mockBatchSubmissions.map((sub: any) => ({ ...sub, lines: (sub.lines || []).map((l: any) => ({ ...l })) }));

    it('approves up to 100 submissions atomically with one PIN signature', async () => {
      mockSubmissionsRepo.find.mockResolvedValue(freshBatch());

      const result = await service.bulkReview(testUser, {
        submissionIds: ['SUB-001', 'SUB-002'],
        action: 'APPROVE',
        pin: '1234',
        targetAdminUnitId: 'KEB-01',
        targetSeasonId: 'MEHER-2026',
        commonComments: 'Batch verified'
      });

      expect(result.totalProcessed).toBe(2);
      expect(result.successCount).toBe(2);
      expect(result.totalApprovedQtl).toBe(12);
      expect(mockSignatures.sign).toHaveBeenCalledTimes(1);
    });

    it('throws error when submission list exceeds 100 (batch ceiling)', async () => {
      const overlimit = Array.from({ length: 101 }, (_, i) => `SUB-${i}`);

      await expect(
        service.bulkReview(testUser, {
          submissionIds: overlimit,
          action: 'APPROVE',
          pin: '1234',
          targetAdminUnitId: 'KEB-01',
          targetSeasonId: 'MEHER-2026'
        })
      ).rejects.toThrow(/100/);
    });

    it('throws error when approving without PIN signature', async () => {
      mockSubmissionsRepo.find.mockResolvedValue(freshBatch());

      await expect(
        service.bulkReview(testUser, {
          submissionIds: ['SUB-001', 'SUB-002'],
          action: 'APPROVE',
          targetAdminUnitId: 'KEB-01',
          targetSeasonId: 'MEHER-2026'
        })
      ).rejects.toThrow(/PIN/i);
    });

    it('rejects batch and applies common comments and zero approved quantities', async () => {
      mockSubmissionsRepo.find.mockResolvedValue(freshBatch());

      const result = await service.bulkReview(testUser, {
        submissionIds: ['SUB-001', 'SUB-002'],
        action: 'REJECT',
        targetAdminUnitId: 'KEB-01',
        targetSeasonId: 'MEHER-2026',
        commonComments: 'Batch rejected for missing documentation'
      });

      expect(result.totalProcessed).toBe(2);
      expect(result.totalApprovedQtl).toBe(0);
      expect(mockSignatures.sign).not.toHaveBeenCalled();
    });

    it('throws error when rejecting without commonComments', async () => {
      await expect(
        service.bulkReview(testUser, {
          submissionIds: ['SUB-001'],
          action: 'REJECT',
          targetAdminUnitId: 'KEB-01',
          targetSeasonId: 'MEHER-2026',
          commonComments: ''
        })
      ).rejects.toThrow(/Common comments/i);
    });
  });

  describe('getKebeleMetrics (REQ-1.1-007)', () => {
    it('calculates counts, approvalRatePct, SLA hours, and anomaly breakdown accurately', async () => {
      const now = new Date();
      const tenHoursAgo = new Date(now.getTime() - 10 * 36e5);

      mockSubmissionsRepo.find.mockResolvedValue([
        {
          id: 'SUB-1',
          status: 'SUBMITTED',
          totalRequestedQtl: 10,
          qualityFlags: [{ code: 'OVER_CAPACITY' }],
          lines: [{ fertilizerType: 'UREA', requestedQtl: 10, recommendedQtl: 5 }]
        },
        {
          id: 'SUB-2',
          status: 'KEBELE_APPROVED',
          totalRequestedQtl: 8,
          totalApprovedQtl: 8,
          submittedAt: tenHoursAgo,
          updatedAt: now,
          lines: [{ fertilizerType: 'UREA', requestedQtl: 8, recommendedQtl: 8 }]
        },
        {
          id: 'SUB-3',
          status: 'REVISION_REQUESTED',
          totalRequestedQtl: 6,
          lines: []
        },
        {
          id: 'SUB-4',
          status: 'REJECTED',
          totalRequestedQtl: 4,
          lines: []
        }
      ]);

      const metrics = await service.getKebeleMetrics(testUser, {
        adminUnitId: 'KEB-01',
        seasonId: 'MEHER-2026'
      });

      expect(metrics.totalSubmissions).toBe(4);
      expect(metrics.pendingCount).toBe(1);
      expect(metrics.approvedCount).toBe(1);
      expect(metrics.revisionCount).toBe(1);
      expect(metrics.rejectedCount).toBe(1);
      expect(metrics.approvalRatePct).toBe(25);
      expect(metrics.anomalyCount).toBe(1);
      expect(metrics.avgTimeToApprovalHours).toBe(10);
      expect(metrics.totalRequestedQtl).toBe(28);
      expect(metrics.totalApprovedQtl).toBe(8);
    });
  });
});
