import { FarmerRegistrySyncService } from './registry-sync.service';
import { AuthUser, RequestContext } from '../../common/types/auth-user';

describe('Offline Bundle Sync (Phase 3 Stage D)', () => {
  let service: FarmerRegistrySyncService;
  let mockDs: any;
  let mockFarmerRepo: any;
  let mockProposalsRepo: any;
  let mockFarmersService: any;
  let mockVerificationService: any;
  let mockHierarchyService: any;
  let mockAuditService: any;
  let mockNotificationsService: any;
  let mockConfigService: any;
  let mockDemandService: any;

  const mockUser: AuthUser = {
    id: 'U-DA-01',
    role: 'DA',
    name: 'DA Bekele',
    email: null,
    phone: '0911000001',
    title: null,
    preferredLanguage: 'en',
    adminUnitId: 'KEB-01',
    unitPath: 'ETH.OR.AD.KEB01',
    regionId: null,
    zoneId: null,
    woredaId: null,
    kebeleId: 'KEB-01',
    permissions: ['farmers:create', 'farmers:update']
  };

  const mockContext: RequestContext = {
    source: 'WEB'
  };

  const mockFarmer = {
    id: 'FARM-2026-00001',
    name: 'Abebe Bikila',
    adminUnitId: 'KEB-01',
    deleted: false
  };

  const mockSeason = {
    id: '2026-MEHER',
    name: 'Meher 2026/27',
    status: 'ACTIVE'
  };

  beforeEach(() => {
    mockFarmerRepo = {
      findOne: jest.fn().mockResolvedValue(mockFarmer)
    };
    mockProposalsRepo = {};
    mockFarmersService = {
      sync: jest.fn().mockResolvedValue({ results: [] })
    };
    mockVerificationService = {};
    mockHierarchyService = {
      adminUnits: {
        unitRef: jest.fn().mockResolvedValue({
          id: 'KEB-01',
          kebeleId: 'KEB-01',
          path: 'ETH.OR.AD.KEB01',
          level: 'KEBELE'
        })
      },
      unitRef: jest.fn().mockResolvedValue({
        id: 'KEB-01',
        kebeleId: 'KEB-01',
        path: 'ETH.OR.AD.KEB01',
        level: 'KEBELE'
      })
    };
    mockAuditService = {
      record: jest.fn().mockResolvedValue(undefined)
    };
    mockNotificationsService = {};
    mockConfigService = {
      get: jest.fn().mockReturnValue(true)
    };
    mockDemandService = {
      createOrUpdate: jest.fn().mockResolvedValue({
        id: 'SUB-2026-00001',
        farmerId: 'FARM-2026-00001',
        seasonId: '2026-MEHER',
        status: 'PENDING_KEBELE_REVIEW'
      })
    };

    const mockSubRepo = {
      findOne: jest.fn().mockResolvedValue(null)
    };
    const mockSeasonRepo = {
      findOne: jest.fn().mockResolvedValue(mockSeason)
    };

    mockDs = {
      getRepository: jest.fn().mockImplementation((entity: any) => {
        if (entity.name === 'Season' || entity === mockSeason.constructor) return mockSeasonRepo;
        return mockSubRepo;
      })
    };

    service = new FarmerRegistrySyncService(
      mockDs,
      mockFarmerRepo,
      mockProposalsRepo,
      mockFarmersService,
      mockVerificationService,
      mockHierarchyService,
      mockAuditService,
      mockNotificationsService,
      mockConfigService,
      mockDemandService
    );
  });

  it('creates new demand submission from offline bundle and returns server IDs', async () => {
    const bundle = {
      deviceId: 'DEV-DA-01',
      demandSubmissions: [
        {
          clientUuid: 'offline-sub-1',
          farmerId: 'FARM-2026-00001',
          seasonId: '2026-MEHER',
          status: 'PENDING_KEBELE_REVIEW',
          notes: 'Offline demand collection',
          lines: [
            { fertilizerType: 'NPS_B', requestedQtl: 2.5, recommendedQtl: 2.0 },
            { fertilizerType: 'UREA', requestedQtl: 3.0, recommendedQtl: 2.4 }
          ]
        }
      ]
    };

    const response = await service.syncOfflineBundle(mockUser, bundle as any, mockContext);

    expect(response.deviceId).toBe('DEV-DA-01');
    expect(response.summary.CREATED).toBe(1);
    expect(response.results).toHaveLength(1);
    expect(response.results[0]).toMatchObject({
      clientUuid: 'offline-sub-1',
      status: 'CREATED',
      submissionId: 'SUB-2026-00001',
      farmerId: 'FARM-2026-00001',
      seasonId: '2026-MEHER'
    });
    expect(mockDemandService.createOrUpdate).toHaveBeenCalledWith(
      mockUser,
      expect.objectContaining({
        farmerId: 'FARM-2026-00001',
        seasonId: '2026-MEHER',
        notes: 'Offline demand collection'
      })
    );
  });

  it('detects conflict and reports CONFLICT_SERVER_WINS if server submission is KEBELE_APPROVED', async () => {
    const existingSubmission = {
      id: 'SUB-2026-00001',
      farmerId: 'FARM-2026-00001',
      seasonId: '2026-MEHER',
      status: 'KEBELE_APPROVED',
      updatedAt: new Date('2026-10-01T10:00:00Z')
    };

    mockDs.getRepository = jest.fn().mockImplementation((entity: any) => {
      if (entity.name === 'Season') {
        return { findOne: jest.fn().mockResolvedValue(mockSeason) };
      }
      return { findOne: jest.fn().mockResolvedValue(existingSubmission) };
    });

    const bundle = {
      deviceId: 'DEV-DA-01',
      demandSubmissions: [
        {
          clientUuid: 'offline-sub-2',
          farmerId: 'FARM-2026-00001',
          seasonId: '2026-MEHER',
          status: 'DRAFT',
          clientUpdatedAt: '2026-09-30 08:00:00',
          lines: [{ fertilizerType: 'NPS_B', requestedQtl: 5.0 }]
        }
      ]
    };

    const response = await service.syncOfflineBundle(mockUser, bundle as any, mockContext);

    expect(response.summary.CONFLICT_SERVER_WINS).toBe(1);
    expect(response.results[0].status).toBe('CONFLICT_SERVER_WINS');
    expect(response.results[0].submissionId).toBe('SUB-2026-00001');
    expect(mockDemandService.createOrUpdate).not.toHaveBeenCalled();
    expect(mockAuditService.record).toHaveBeenCalledWith(
      mockUser,
      'SYNC_CONFLICT_SERVER_WINS',
      'SUB-2026-00001',
      expect.any(Object),
      expect.any(Object)
    );
  });

  it('updates submission (last-write-wins) when existing submission is not approved and client is current', async () => {
    const existingSubmission = {
      id: 'SUB-2026-00001',
      farmerId: 'FARM-2026-00001',
      seasonId: '2026-MEHER',
      status: 'DRAFT',
      updatedAt: new Date('2026-08-01T10:00:00Z')
    };

    mockDs.getRepository = jest.fn().mockImplementation((entity: any) => {
      if (entity.name === 'Season') {
        return { findOne: jest.fn().mockResolvedValue(mockSeason) };
      }
      return { findOne: jest.fn().mockResolvedValue(existingSubmission) };
    });

    const bundle = {
      deviceId: 'DEV-DA-01',
      demandSubmissions: [
        {
          clientUuid: 'offline-sub-3',
          farmerId: 'FARM-2026-00001',
          seasonId: '2026-MEHER',
          status: 'PENDING_KEBELE_REVIEW',
          clientUpdatedAt: '2026-08-05 12:00:00',
          lines: [{ fertilizerType: 'NPS_B', requestedQtl: 2.5 }]
        }
      ]
    };

    const response = await service.syncOfflineBundle(mockUser, bundle as any, mockContext);

    expect(response.summary.UPDATED).toBe(1);
    expect(response.results[0].status).toBe('UPDATED');
    expect(mockDemandService.createOrUpdate).toHaveBeenCalled();
  });
});
