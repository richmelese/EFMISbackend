import { DemandService } from './demand.service';
import { DemandSubmission } from './entities/demand-submission.entity';
import { DemandLine } from './entities/demand-line.entity';
import { DemandSubmittedEvent } from './events/demand-submitted.event';
import { WorkflowAdvanced } from '../workflow/workflow.types';
import { AuthUser } from '../../common/types/auth-user';

describe('DemandService (Phase 3 Stage C)', () => {
  let service: DemandService;
  let mockDs: any;
  let mockSubmissionsRepo: any;
  let mockLinesRepo: any;
  let mockFarmersRepo: any;
  let mockFarmsRepo: any;
  let mockSeasonsRepo: any;
  let mockAdminUnits: any;
  let mockSeasons: any;
  let mockRecommendations: any;
  let mockQualityFlags: any;
  let mockWorkflow: any;
  let mockOutbox: any;
  let mockEvents: any;
  let mockManager: any;

  const testUser: AuthUser = {
    id: 'USR-DA-01',
    name: 'DA Officer',
    email: 'da@lemat.et',
    phone: '0911001122',
    role: 'DA',
    roles: ['DA'],
    adminUnitId: 'KEB-01',
    unitPath: 'ETH.OR.AD.KEB01',
    kebeleId: 'KEB-01',
    permissions: ['farmers:read', 'farmers:create', 'farmers:update'],
    isSuperAdmin: false
  };

  const testFarmer = {
    id: 'FARM-2026-001',
    name: 'Abebe Bikila',
    fullName: 'Abebe Bikila',
    phone: '0911223344',
    adminUnitId: 'KEB-01',
    deleted: false
  };

  const testSeason = {
    id: 'MEHER-2026',
    name: 'Meher 2026/27',
    year: 2026,
    active: true
  };

  beforeEach(() => {
    mockManager = {
      getRepository: jest.fn((entity) => {
        if (entity === DemandSubmission) return mockSubmissionsRepo;
        if (entity === DemandLine) return mockLinesRepo;
        return {
          findOne: jest.fn().mockResolvedValue(null),
          find: jest.fn().mockResolvedValue([]),
          save: jest.fn(d => d),
          delete: jest.fn()
        };
      })
    };

    mockDs = {
      transaction: jest.fn(async (cb) => cb(mockManager))
    };

    mockSubmissionsRepo = {
      findOne: jest.fn(),
      find: jest.fn(),
      save: jest.fn(async (s) => s),
      create: jest.fn((dto) => dto),
      update: jest.fn(),
      createQueryBuilder: jest.fn()
    };

    mockLinesRepo = {
      save: jest.fn(async (l) => l),
      create: jest.fn((dto) => dto),
      delete: jest.fn()
    };

    mockFarmersRepo = {
      findOne: jest.fn().mockResolvedValue(testFarmer)
    };

    mockFarmsRepo = {
      find: jest.fn().mockResolvedValue([{ id: 'FARM-1', farmerId: 'FARM-2026-001', sizeHa: 2.5, active: true }])
    };

    mockSeasonsRepo = {
      findOne: jest.fn().mockResolvedValue(testSeason)
    };

    mockAdminUnits = {
      byId: jest.fn().mockResolvedValue({ id: 'KEB-01', name: 'Kebele 01', type: 'KEBELE', path: 'ETH.OR.AD.KEB01' }),
      unitRef: jest.fn().mockResolvedValue({ id: 'KEB-01', type: 'KEBELE', path: 'ETH.OR.AD.KEB01' })
    };

    mockSeasons = {
      current: jest.fn().mockResolvedValue(testSeason)
    };

    mockRecommendations = {
      calculateForFarmer: jest.fn().mockResolvedValue({
        farmerId: 'FARM-2026-001',
        totalFarmSizeHa: 2.5,
        recommendations: [
          { fertilizerType: 'UREA', recommendedQtl: 2.5 },
          { fertilizerType: 'NPSB', recommendedQtl: 2.5 }
        ]
      })
    };

    mockQualityFlags = {
      evaluate: jest.fn().mockResolvedValue({
        submissionFlags: [],
        lineFlags: { UREA: [], NPSB: [] }
      })
    };

    mockWorkflow = {
      createCase: jest.fn().mockResolvedValue({ id: 'WFC-001' })
    };

    mockOutbox = {
      enqueue: jest.fn().mockResolvedValue('OBX-001')
    };

    const mockSignatures = {
      sign: jest.fn().mockResolvedValue({ id: 'SIG-001', hash: 'sha256:abc' })
    };

    const mockAudit = {
      record: jest.fn().mockResolvedValue({ id: 'AUD-001' })
    };

    mockEvents = {
      publish: jest.fn().mockResolvedValue(undefined),
      subscribe: jest.fn()
    };

    const mockNotifications = {
      notify: jest.fn().mockResolvedValue(undefined)
    };

    service = new DemandService(
      mockDs,
      mockSubmissionsRepo,
      mockLinesRepo,
      mockFarmersRepo,
      mockFarmsRepo,
      mockSeasonsRepo,
      mockAdminUnits,
      mockSeasons,
      mockRecommendations,
      mockQualityFlags,
      mockWorkflow,
      mockOutbox,
      mockEvents,
      mockSignatures as any,
      mockAudit as any,
      mockNotifications as any
    );
  });

  describe('Workflow and Outbox Integration on SUBMITTED', () => {
    it('creates workflow case, publishes event, and enqueues outbox message on SUBMITTED', async () => {
      // Setup get() response
      mockSubmissionsRepo.findOne.mockImplementation(({ where }) => {
        return Promise.resolve({
          id: 'SUB-2026-001',
          farmerId: testFarmer.id,
          seasonId: testSeason.id,
          adminUnitId: testFarmer.adminUnitId,
          status: 'SUBMITTED',
          totalRequestedQtl: 5.0,
          totalRecommendedQtl: 5.0,
          lines: [
            { id: 'L-1', submissionId: 'SUB-2026-001', fertilizerType: 'UREA', requestedQtl: 2.5, recommendedQtl: 2.5 }
          ],
          farmer: testFarmer,
          season: testSeason,
          createdAt: new Date(),
          updatedAt: new Date()
        });
      });

      const res = await service.createOrUpdate(testUser, {
        farmerId: testFarmer.id,
        seasonId: testSeason.id,
        status: 'SUBMITTED',
        lines: [{ fertilizerType: 'UREA', requestedQtl: 2.5 }]
      });

      expect(res).toBeDefined();
      expect(mockWorkflow.createCase).toHaveBeenCalledWith(
        {
          caseType: 'FARMER_DEMAND_REVIEW',
          targetId: expect.any(String),
          unitId: testFarmer.adminUnitId,
          seasonId: testSeason.id
        },
        mockManager,
        testUser
      );

      expect(mockEvents.publish).toHaveBeenCalledWith(
        expect.any(DemandSubmittedEvent),
        mockManager
      );

      expect(mockOutbox.enqueue).toHaveBeenCalledWith(
        expect.objectContaining({
          channel: 'EMAIL',
          payload: expect.objectContaining({
            submissionId: expect.any(String),
            farmerId: testFarmer.id,
            seasonId: testSeason.id
          })
        }),
        mockManager
      );
    });

    it('does not create workflow case when submission status is DRAFT', async () => {
      mockSubmissionsRepo.findOne.mockResolvedValue({
        id: 'SUB-2026-001',
        farmerId: testFarmer.id,
        seasonId: testSeason.id,
        adminUnitId: testFarmer.adminUnitId,
        status: 'DRAFT',
        lines: [],
        createdAt: new Date(),
        updatedAt: new Date()
      });

      await service.createOrUpdate(testUser, {
        farmerId: testFarmer.id,
        seasonId: testSeason.id,
        status: 'DRAFT',
        lines: [{ fertilizerType: 'UREA', requestedQtl: 2.5 }]
      });

      expect(mockWorkflow.createCase).not.toHaveBeenCalled();
      expect(mockEvents.publish).not.toHaveBeenCalled();
      expect(mockOutbox.enqueue).not.toHaveBeenCalled();
    });
  });

  describe('Multi-Season Demand History', () => {
    it('returns submissions across multiple seasons for a farmer', async () => {
      mockSubmissionsRepo.find.mockResolvedValue([
        {
          id: 'SUB-2026-001',
          farmerId: testFarmer.id,
          seasonId: 'MEHER-2026',
          status: 'SUBMITTED',
          totalRequestedQtl: 6.0,
          lines: [{ id: 'L-1', fertilizerType: 'UREA', requestedQtl: 3.0, recommendedQtl: 3.0 }],
          season: { id: 'MEHER-2026', name: 'Meher 2026/27' },
          createdAt: new Date('2026-05-01')
        },
        {
          id: 'SUB-2025-001',
          farmerId: testFarmer.id,
          seasonId: 'MEHER-2025',
          status: 'KEBELE_APPROVED',
          totalRequestedQtl: 5.0,
          totalApprovedQtl: 5.0,
          lines: [{ id: 'L-2', fertilizerType: 'UREA', requestedQtl: 2.5, recommendedQtl: 2.5, approvedQtl: 2.5 }],
          season: { id: 'MEHER-2025', name: 'Meher 2025/26' },
          createdAt: new Date('2025-05-01')
        }
      ]);

      const history = await service.getHistoryByFarmer(testUser, testFarmer.id);

      expect(history.length).toBe(2);
      expect(history[0].seasonName).toBe('Meher 2026/27');
      expect(history[1].seasonName).toBe('Meher 2025/26');
      expect(history[1].status).toBe('KEBELE_APPROVED');
    });
  });

  describe('Clone from Previous Season', () => {
    it('clones prior season approved quantities into a new draft submission', async () => {
      const priorLines = [
        { fertilizerType: 'UREA', requestedQtl: 4.0, approvedQtl: 3.5 },
        { fertilizerType: 'NPSB', requestedQtl: 4.0, approvedQtl: null }
      ];

      const qbMock = {
        leftJoinAndSelect: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        andWhere: jest.fn().mockReturnThis(),
        orderBy: jest.fn().mockReturnThis(),
        getOne: jest.fn().mockResolvedValue({
          id: 'SUB-2025-001',
          seasonId: 'MEHER-2025',
          season: { id: 'MEHER-2025', name: 'Meher 2025/26' },
          lines: priorLines
        })
      };

      mockSubmissionsRepo.createQueryBuilder.mockReturnValue(qbMock);
      mockSubmissionsRepo.findOne.mockResolvedValue({
        id: 'SUB-2026-001',
        farmerId: testFarmer.id,
        seasonId: testSeason.id,
        status: 'DRAFT',
        lines: [],
        createdAt: new Date(),
        updatedAt: new Date()
      });

      const cloned = await service.cloneFromPreviousSeason(testUser, {
        farmerId: testFarmer.id,
        targetSeasonId: 'MEHER-2026'
      });

      expect(cloned).toBeDefined();
      expect(mockSubmissionsRepo.createQueryBuilder).toHaveBeenCalled();
    });

    it('throws not found when farmer has no prior submissions', async () => {
      const qbMock = {
        leftJoinAndSelect: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        andWhere: jest.fn().mockReturnThis(),
        orderBy: jest.fn().mockReturnThis(),
        getOne: jest.fn().mockResolvedValue(null)
      };

      mockSubmissionsRepo.createQueryBuilder.mockReturnValue(qbMock);

      await expect(
        service.cloneFromPreviousSeason(testUser, { farmerId: testFarmer.id })
      ).rejects.toThrow(/No prior season demand submission found/);
    });
  });

  describe('WorkflowAdvanced Event Subscription', () => {
    it('subscribes to WorkflowAdvanced and updates submission status', async () => {
      let registeredHandler: any;
      mockEvents.subscribe.mockImplementation((eventClass: any, handler: any) => {
        if (eventClass === WorkflowAdvanced) {
          registeredHandler = handler;
        }
      });

      service.onModuleInit();
      expect(registeredHandler).toBeDefined();

      const advancedEvent = new WorkflowAdvanced(
        'WFC-001',
        'FARMER_DEMAND_REVIEW',
        'DEMAND_SUBMISSION',
        'SUB-2026-001',
        'APPROVE',
        'PENDING_KEBELE_REVIEW',
        'KEBELE_APPROVED',
        'KEB-01',
        'USR-APPROVER',
        true
      );

      await registeredHandler(advancedEvent, mockManager);
      expect(mockSubmissionsRepo.update).toHaveBeenCalledWith(
        { id: 'SUB-2026-001' },
        { status: 'KEBELE_APPROVED' }
      );
    });
  });

  describe('review (REQ-1.1-007)', () => {
    const existingSubmission = {
      id: 'SUB-2026-001',
      farmerId: 'FARM-2026-001',
      seasonId: 'MEHER-2026',
      adminUnitId: 'KEB-01',
      status: 'SUBMITTED',
      totalRequestedQtl: 20,
      totalRecommendedQtl: 18,
      totalApprovedQtl: null,
      notes: null,
      lines: [
        { id: 'L-1', submissionId: 'SUB-2026-001', fertilizerType: 'UREA', requestedQtl: 10, recommendedQtl: 9, approvedQtl: null },
        { id: 'L-2', submissionId: 'SUB-2026-001', fertilizerType: 'NPSB', requestedQtl: 10, recommendedQtl: 9, approvedQtl: null }
      ],
      farmer: { id: 'FARM-2026-001', name: 'Abebe Bikila' },
      season: { id: 'MEHER-2026', name: 'Meher 2026' }
    };

    it('approves submission with PIN signature and updates total approved quantity', async () => {
      mockSubmissionsRepo.findOne.mockResolvedValue({ ...existingSubmission });

      const res = await service.review(testUser, 'SUB-2026-001', {
        action: 'APPROVE',
        pin: '1234',
        comments: 'Fully approved within capacity'
      });

      expect(mockLinesRepo.save).toHaveBeenCalled();
      expect(mockSubmissionsRepo.save).toHaveBeenCalledWith(
        expect.objectContaining({
          status: 'KEBELE_APPROVED',
          totalApprovedQtl: 20
        })
      );
      expect(mockEvents.publish).toHaveBeenCalled();
      expect(mockOutbox.enqueue).toHaveBeenCalled();
    });

    it('supports partial line-level approved quantities', async () => {
      mockSubmissionsRepo.findOne.mockResolvedValue({ ...existingSubmission });

      const res = await service.review(testUser, 'SUB-2026-001', {
        action: 'APPROVE',
        pin: '1234',
        lines: [
          { fertilizerType: 'UREA', approvedQtl: 8 },
          { fertilizerType: 'NPSB', approvedQtl: 9 }
        ]
      });

      expect(mockSubmissionsRepo.save).toHaveBeenCalledWith(
        expect.objectContaining({
          status: 'KEBELE_APPROVED',
          totalApprovedQtl: 17
        })
      );
    });

    it('throws error when approving without PIN', async () => {
      mockSubmissionsRepo.findOne.mockResolvedValue({ ...existingSubmission });

      await expect(
        service.review(testUser, 'SUB-2026-001', {
          action: 'APPROVE'
        })
      ).rejects.toThrow('Approval requires an electronic signature PIN');
    });

    it('rejects submission with mandatory comments and zeroes approved total', async () => {
      mockSubmissionsRepo.findOne.mockResolvedValue({ ...existingSubmission });

      const res = await service.review(testUser, 'SUB-2026-001', {
        action: 'REJECT',
        comments: 'Exceeds regional quota allocation'
      });

      expect(mockSubmissionsRepo.save).toHaveBeenCalledWith(
        expect.objectContaining({
          status: 'REJECTED',
          totalApprovedQtl: 0
        })
      );
    });

    it('throws error when rejecting without comments', async () => {
      mockSubmissionsRepo.findOne.mockResolvedValue({ ...existingSubmission });

      await expect(
        service.review(testUser, 'SUB-2026-001', {
          action: 'REJECT',
          comments: ''
        })
      ).rejects.toThrow('Comments are required when requesting revisions or rejecting');
    });
  });

  describe('bulkReview (REQ-1.1-007)', () => {
    const sub1 = {
      id: 'SUB-2026-001',
      farmerId: 'FARM-2026-001',
      seasonId: 'MEHER-2026',
      adminUnitId: 'KEB-01',
      status: 'SUBMITTED',
      totalRequestedQtl: 20,
      totalApprovedQtl: null,
      notes: null,
      lines: [
        { id: 'L-1', submissionId: 'SUB-2026-001', fertilizerType: 'UREA', requestedQtl: 10, recommendedQtl: 9, approvedQtl: null }
      ]
    };

    const sub2 = {
      id: 'SUB-2026-002',
      farmerId: 'FARM-2026-002',
      seasonId: 'MEHER-2026',
      adminUnitId: 'KEB-01',
      status: 'SUBMITTED',
      totalRequestedQtl: 15,
      totalApprovedQtl: null,
      notes: null,
      lines: [
        { id: 'L-2', submissionId: 'SUB-2026-002', fertilizerType: 'NPSB', requestedQtl: 15, recommendedQtl: 14, approvedQtl: null }
      ]
    };

    it('approves up to 100 submissions atomically with one PIN signature', async () => {
      mockSubmissionsRepo.find.mockResolvedValue([{ ...sub1 }, { ...sub2 }]);

      const res = await service.bulkReview(testUser, {
        submissionIds: ['SUB-2026-001', 'SUB-2026-002'],
        action: 'APPROVE',
        pin: '1234',
        targetSeasonId: 'MEHER-2026',
        targetAdminUnitId: 'KEB-01',
        commonComments: 'Batch approved for Kebele 01'
      });

      expect(res.totalCount).toBe(2);
      expect(res.successfulCount).toBe(2);
      expect(res.failedCount).toBe(0);
      expect(res.signatureId).toBe('SIG-001');
      expect(mockSubmissionsRepo.save).toHaveBeenCalledTimes(2);
    });

    it('throws error when submission list exceeds 100 (batch ceiling)', async () => {
      const overLimit = Array.from({ length: 101 }, (_, i) => `SUB-2026-${i}`);
      await expect(
        service.bulkReview(testUser, {
          submissionIds: overLimit,
          action: 'APPROVE',
          pin: '1234',
          targetSeasonId: 'MEHER-2026',
          targetAdminUnitId: 'KEB-01'
        })
      ).rejects.toThrow('Bulk review is capped at a maximum of 100 submissions per batch');
    });

    it('throws error when approving without PIN signature', async () => {
      mockSubmissionsRepo.find.mockResolvedValue([{ ...sub1 }]);

      await expect(
        service.bulkReview(testUser, {
          submissionIds: ['SUB-2026-001'],
          action: 'APPROVE',
          targetSeasonId: 'MEHER-2026',
          targetAdminUnitId: 'KEB-01'
        })
      ).rejects.toThrow('Approval requires an electronic signature PIN');
    });

    it('rejects batch and applies common comments and zero approved quantities', async () => {
      mockSubmissionsRepo.find.mockResolvedValue([{ ...sub1 }, { ...sub2 }]);

      const res = await service.bulkReview(testUser, {
        submissionIds: ['SUB-2026-001', 'SUB-2026-002'],
        action: 'REJECT',
        targetSeasonId: 'MEHER-2026',
        targetAdminUnitId: 'KEB-01',
        commonComments: 'Exceeded seasonal quota'
      });

      expect(res.successfulCount).toBe(2);
      expect(mockSubmissionsRepo.save).toHaveBeenCalledWith(
        expect.objectContaining({
          status: 'REJECTED',
          totalApprovedQtl: 0
        })
      );
    });

    it('throws error when rejecting without commonComments', async () => {
      await expect(
        service.bulkReview(testUser, {
          submissionIds: ['SUB-2026-001'],
          action: 'REJECT',
          targetSeasonId: 'MEHER-2026',
          targetAdminUnitId: 'KEB-01'
        })
      ).rejects.toThrow('Review comments are mandatory when rejecting or requesting revisions');
    });
  });

  describe('getKebeleMetrics (REQ-1.1-007)', () => {
    it('calculates counts, approvalRatePct, SLA hours, and anomaly breakdown accurately', async () => {
      const submissions = [
        {
          id: 'SUB-1',
          adminUnitId: 'KEB-01',
          seasonId: 'MEHER-2026',
          status: 'KEBELE_APPROVED',
          totalRequestedQtl: 10,
          totalApprovedQtl: 10,
          submittedAt: new Date('2026-05-01T08:00:00Z'),
          createdAt: new Date('2026-05-01T08:00:00Z'),
          updatedAt: new Date('2026-05-01T18:00:00Z'), // 10 hours
          qualityFlags: [],
          lines: [{ fertilizerType: 'UREA', requestedQtl: 10, recommendedQtl: 10 }]
        },
        {
          id: 'SUB-2',
          adminUnitId: 'KEB-01',
          seasonId: 'MEHER-2026',
          status: 'SUBMITTED',
          totalRequestedQtl: 20,
          totalApprovedQtl: null,
          submittedAt: new Date('2026-05-02T08:00:00Z'),
          createdAt: new Date('2026-05-02T08:00:00Z'),
          updatedAt: new Date('2026-05-02T08:00:00Z'),
          qualityFlags: [{ code: 'OVER_CAPACITY', severity: 'WARNING' }],
          lines: [{ fertilizerType: 'UREA', requestedQtl: 20, recommendedQtl: 10 }] // > 15%
        },
        {
          id: 'SUB-3',
          adminUnitId: 'KEB-01',
          seasonId: 'MEHER-2026',
          status: 'REJECTED',
          totalRequestedQtl: 15,
          totalApprovedQtl: 0,
          submittedAt: new Date('2026-05-01T10:00:00Z'),
          createdAt: new Date('2026-05-01T10:00:00Z'),
          updatedAt: new Date('2026-05-02T10:00:00Z'), // 24 hours
          qualityFlags: [],
          lines: [{ fertilizerType: 'NPSB', requestedQtl: 15, recommendedQtl: 15 }]
        }
      ];

      mockSubmissionsRepo.find.mockResolvedValue(submissions);

      const metrics = await service.getKebeleMetrics(testUser, {
        adminUnitId: 'KEB-01',
        seasonId: 'MEHER-2026'
      });

      expect(metrics.totalSubmissions).toBe(3);
      expect(metrics.approvedCount).toBe(1);
      expect(metrics.pendingCount).toBe(1);
      expect(metrics.rejectedCount).toBe(1);
      expect(metrics.revisionCount).toBe(0);
      expect(metrics.approvalRatePct).toBe(33.3); // 1 / 3 * 100
      expect(metrics.avgTimeToApprovalHours).toBe(17.0); // (10 + 24) / 2 = 17
      expect(metrics.anomalyCount).toBe(1);
      expect(metrics.totalRequestedQtl).toBe(45);
      expect(metrics.totalApprovedQtl).toBe(10);
    });
  });
});
