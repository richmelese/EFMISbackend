import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { DemandEscalationService } from './demand-escalation.service';
import { DemandSubmission } from './entities/demand-submission.entity';
import { AdminUnitsService } from '../admin-units/admin-units.service';
import { NotificationsService } from '../notifications/notifications.service';
import { AlertsService } from '../alerts/alerts.service';
import { AuditService } from '../audit/audit.service';
import { Role } from '../../common/constants/permissions';

describe('DemandEscalationService', () => {
  let service: DemandEscalationService;
  let mockSubmissionsRepo: any;
  let mockAdminUnits: any;
  let mockNotifications: any;
  let mockAlerts: any;
  let mockAudit: any;

  beforeEach(async () => {
    mockSubmissionsRepo = {
      find: jest.fn(),
      save: jest.fn(entity => Promise.resolve(entity))
    };

    mockAdminUnits = {
      unitRef: jest.fn().mockResolvedValue({
        kebeleId: 'KEB-001',
        woredaId: 'WOR-001',
        zoneId: 'ZON-001',
        regionId: 'REG-001'
      }),
      findById: jest.fn().mockResolvedValue({
        id: 'KEB-001',
        name: 'Gimbichu Central'
      })
    };

    mockNotifications = {
      notify: jest.fn().mockResolvedValue(undefined)
    };

    mockAlerts = {
      raise: jest.fn().mockResolvedValue({ id: 'ALT-2026-0001', created: true })
    };

    mockAudit = {
      record: jest.fn().mockResolvedValue(undefined)
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        DemandEscalationService,
        { provide: getRepositoryToken(DemandSubmission), useValue: mockSubmissionsRepo },
        { provide: AdminUnitsService, useValue: mockAdminUnits },
        { provide: NotificationsService, useValue: mockNotifications },
        { provide: AlertsService, useValue: mockAlerts },
        { provide: AuditService, useValue: mockAudit }
      ]
    }).compile();

    service = module.get<DemandEscalationService>(DemandEscalationService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  it('should ignore submissions less than 3 days old', async () => {
    const now = new Date('2026-06-10T12:00:00Z');
    mockSubmissionsRepo.find.mockResolvedValue([
      {
        id: 'SUB-2026-0001',
        status: 'SUBMITTED',
        adminUnitId: 'KEB-001',
        farmer: { firstName: 'Abebe', lastName: 'Bikila' },
        adminUnit: { name: 'Gimbichu Central' },
        submittedAt: new Date('2026-06-09T12:00:00Z'), // 1 day old
        qualityFlags: []
      }
    ]);

    const summary = await service.processEscalations(now);
    expect(summary.scanned).toBe(1);
    expect(summary.remindersSent).toBe(0);
    expect(summary.woredaEscalations).toBe(0);
    expect(summary.zoneEscalations).toBe(0);
    expect(summary.regionEscalations).toBe(0);
    expect(mockNotifications.notify).not.toHaveBeenCalled();
    expect(mockAlerts.raise).not.toHaveBeenCalled();
  });

  it('should send Day 3 reminder to Kebele Agricultural Officer when pending >= 3 days', async () => {
    const now = new Date('2026-06-10T12:00:00Z');
    mockSubmissionsRepo.find.mockResolvedValue([
      {
        id: 'SUB-2026-0002',
        status: 'SUBMITTED',
        adminUnitId: 'KEB-001',
        farmer: { firstName: 'Hirut', lastName: 'Ayana' },
        adminUnit: { name: 'Gimbichu Central' },
        submittedAt: new Date('2026-06-06T12:00:00Z'), // 4 days old
        qualityFlags: []
      }
    ]);

    const summary = await service.processEscalations(now);
    expect(summary.scanned).toBe(1);
    expect(summary.remindersSent).toBe(1);
    expect(summary.woredaEscalations).toBe(0);
    expect(mockNotifications.notify).toHaveBeenCalledWith(
      expect.objectContaining({
        role: Role.KEBELE,
        unitId: 'KEB-001',
        title: expect.stringContaining('Reminder')
      })
    );
    expect(mockAlerts.raise).not.toHaveBeenCalled();
  });

  it('should escalate to Woreda and flag SLA_BREACHED when pending >= 7 days', async () => {
    const now = new Date('2026-06-15T12:00:00Z');
    const submission = {
      id: 'SUB-2026-0003',
      status: 'SUBMITTED',
      adminUnitId: 'KEB-001',
      farmer: { firstName: 'Dawit', lastName: 'Kebede' },
      adminUnit: { name: 'Gimbichu Central' },
      submittedAt: new Date('2026-06-07T12:00:00Z'), // 8 days old
      qualityFlags: []
    };
    mockSubmissionsRepo.find.mockResolvedValue([submission]);

    const summary = await service.processEscalations(now);
    expect(summary.scanned).toBe(1);
    expect(summary.remindersSent).toBe(1);
    expect(summary.woredaEscalations).toBe(1);
    expect(summary.slaBreachedCount).toBe(1);

    // Verified SLA_BREACHED flag added
    expect(mockSubmissionsRepo.save).toHaveBeenCalledWith(
      expect.objectContaining({
        qualityFlags: expect.arrayContaining([
          expect.objectContaining({ code: 'SLA_BREACHED' })
        ])
      })
    );

    // Verified Woreda alert raised
    expect(mockAlerts.raise).toHaveBeenCalledWith(
      expect.objectContaining({
        severity: 'HIGH_ORANGE',
        category: 'Pending Approvals',
        unitId: 'WOR-001',
        actionRequired: expect.stringContaining('Woreda supervisor'),
        dedupeKey: 'DEMAND-SLA-SUB-2026-0003-WOREDA'
      })
    );

    // Verified Woreda notified
    expect(mockNotifications.notify).toHaveBeenCalledWith(
      expect.objectContaining({
        role: Role.WOREDA,
        unitId: 'WOR-001'
      })
    );
  });

  it('should escalate to Zone when pending >= 10 days', async () => {
    const now = new Date('2026-06-20T12:00:00Z');
    mockSubmissionsRepo.find.mockResolvedValue([
      {
        id: 'SUB-2026-0004',
        status: 'SUBMITTED',
        adminUnitId: 'KEB-001',
        farmer: { firstName: 'Chala', lastName: 'Geda' },
        adminUnit: { name: 'Gimbichu Central' },
        submittedAt: new Date('2026-06-09T12:00:00Z'), // 11 days old
        qualityFlags: [{ code: 'SLA_BREACHED', severity: 'WARNING' }]
      }
    ]);

    const summary = await service.processEscalations(now);
    expect(summary.woredaEscalations).toBe(1);
    expect(summary.zoneEscalations).toBe(1);
    expect(summary.regionEscalations).toBe(0);

    expect(mockAlerts.raise).toHaveBeenCalledWith(
      expect.objectContaining({
        severity: 'HIGH_ORANGE',
        unitId: 'ZON-001',
        dedupeKey: 'DEMAND-SLA-SUB-2026-0004-ZONE'
      })
    );
    expect(mockNotifications.notify).toHaveBeenCalledWith(
      expect.objectContaining({
        role: Role.ZONE,
        unitId: 'ZON-001'
      })
    );
  });

  it('should escalate to Regional Bureau with CRITICAL_RED alert when pending >= 14 days', async () => {
    const now = new Date('2026-06-25T12:00:00Z');
    mockSubmissionsRepo.find.mockResolvedValue([
      {
        id: 'SUB-2026-0005',
        status: 'SUBMITTED',
        adminUnitId: 'KEB-001',
        farmer: { firstName: 'Fatuma', lastName: 'Robba' },
        adminUnit: { name: 'Gimbichu Central' },
        submittedAt: new Date('2026-06-10T12:00:00Z'), // 15 days old
        qualityFlags: [{ code: 'SLA_BREACHED', severity: 'WARNING' }]
      }
    ]);

    const summary = await service.processEscalations(now);
    expect(summary.woredaEscalations).toBe(1);
    expect(summary.zoneEscalations).toBe(1);
    expect(summary.regionEscalations).toBe(1);

    expect(mockAlerts.raise).toHaveBeenCalledWith(
      expect.objectContaining({
        severity: 'CRITICAL_RED',
        unitId: 'REG-001',
        dedupeKey: 'DEMAND-SLA-SUB-2026-0005-REGION'
      })
    );
    expect(mockNotifications.notify).toHaveBeenCalledWith(
      expect.objectContaining({
        role: Role.REGION,
        unitId: 'REG-001',
        channels: ['IN_APP', 'EMAIL', 'SMS', 'PUSH']
      })
    );
  });

  it('should not duplicate notifications if alert was already created (dedupe test)', async () => {
    const now = new Date('2026-06-18T12:00:00Z');
    mockAlerts.raise.mockResolvedValue({ id: 'ALT-2026-0001', created: false }); // existing alert

    mockSubmissionsRepo.find.mockResolvedValue([
      {
        id: 'SUB-2026-0006',
        status: 'SUBMITTED',
        adminUnitId: 'KEB-001',
        farmer: { firstName: 'Almaz', lastName: 'Ayana' },
        adminUnit: { name: 'Gimbichu Central' },
        submittedAt: new Date('2026-06-10T12:00:00Z'), // 8 days old
        qualityFlags: [{ code: 'SLA_BREACHED', severity: 'WARNING' }]
      }
    ]);

    const summary = await service.processEscalations(now);
    expect(summary.woredaEscalations).toBe(0); // not incremented because created: false
  });
});

