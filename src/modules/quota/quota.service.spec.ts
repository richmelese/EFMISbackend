import { QuotaService } from './quota.service';

function makeService(overrides: Partial<{
  dsQuery: jest.Mock;
  allocations: any;
  amendments: any;
}> = {}) {
  const ds = {
    query: overrides.dsQuery ?? jest.fn().mockResolvedValue([]),
    transaction: jest.fn(async (cb: any) =>
      cb({
        getRepository: () => ({
          find: jest.fn().mockResolvedValue([]),
          findOneBy: jest.fn().mockResolvedValue(null),
          insert: jest.fn().mockResolvedValue({}),
          update: jest.fn().mockResolvedValue({}),
          createQueryBuilder: () => ({
            select: jest.fn().mockReturnThis(),
            addSelect: jest.fn().mockReturnThis(),
            where: jest.fn().mockReturnThis(),
            andWhere: jest.fn().mockReturnThis(),
            getRawOne: jest.fn().mockResolvedValue({ npsb: 0, urea: 0, other: 0 })
          })
        })
      })
    )
  };
  const allocations = overrides.allocations ?? {
    findOneBy: jest.fn(),
    find: jest.fn().mockResolvedValue([]),
    findBy: jest.fn().mockResolvedValue([]),
    createQueryBuilder: () => ({
      select: jest.fn().mockReturnThis(),
      addSelect: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      getRawOne: jest.fn().mockResolvedValue({ npsb: 0, urea: 0, other: 0 })
    })
  };
  const amendments = overrides.amendments ?? { find: jest.fn().mockResolvedValue([]) };
  const audit = { record: jest.fn().mockResolvedValue(undefined), list: jest.fn().mockResolvedValue([]) };
  const signatures = { sign: jest.fn().mockResolvedValue({ id: 'SIG-1' }) };
  const notifications = { notify: jest.fn().mockResolvedValue(undefined) };
  const alerts = { raise: jest.fn().mockResolvedValue(undefined) };
  const adminUnits = { byIds: jest.fn().mockResolvedValue([]) };

  return new QuotaService(
    ds as any,
    allocations as any,
    amendments as any,
    audit as any,
    signatures as any,
    notifications as any,
    alerts as any,
    adminUnits as any
  );
}

describe('QuotaService (Phase 9 Stage A)', () => {
  it('recommendChildren uses 70/30 split and conserves exact parent totals via largest-remainder', async () => {
    const svc = makeService({
      dsQuery: jest.fn().mockResolvedValue([
        { id: 'Z-1', name: 'East Shewa', nameAm: null, type: 'ZONE', hist: '700' },
        { id: 'Z-2', name: 'West Shewa', nameAm: null, type: 'ZONE', hist: '200' },
        { id: 'Z-3', name: 'Arsi', nameAm: null, type: 'ZONE', hist: '100' }
      ])
    });

    const res = await svc.recommendChildren({
      id: 'QA-REG-1',
      level: 'REGION',
      unitId: 'REG-OROMIA',
      season: 'Meher 2026',
      npsbMt: 1000,
      ureaMt: 500,
      otherMt: 0
    } as any);

    expect(res.level).toBe('ZONE');
    expect(res.recommendations).toHaveLength(3);
    const sumNpsb = res.recommendations.reduce((s, r) => s + r.npsbMT, 0);
    const sumUrea = res.recommendations.reduce((s, r) => s + r.ureaMT, 0);
    expect(sumNpsb).toBe(1000);
    expect(sumUrea).toBe(500);
    // Z-1 (70% of hist): 0.7 * 0.7 + 0.3 * (1/3) = 0.49 + 0.10 = 0.59 => 59%
    expect(res.recommendations[0].sharePercent).toBeCloseTo(59, 1);
  });

  it('recommendChildren falls back to equal share when historical demand is 0', async () => {
    const svc = makeService({
      dsQuery: jest.fn().mockResolvedValue([
        { id: 'W-1', name: 'Adama', nameAm: null, type: 'WOREDA', hist: '0' },
        { id: 'W-2', name: 'Lume', nameAm: null, type: 'WOREDA', hist: '0' },
        { id: 'W-3', name: 'Dugda', nameAm: null, type: 'WOREDA', hist: '0' }
      ])
    });

    const res = await svc.recommendChildren({
      id: 'QA-Z-1',
      level: 'ZONE',
      unitId: 'Z-1',
      season: 'Meher 2026',
      npsbMt: 100,
      ureaMt: 10,
      otherMt: 0
    } as any);

    expect(res.recommendations.reduce((s, r) => s + r.npsbMT, 0)).toBe(100);
    expect(res.recommendations.reduce((s, r) => s + r.ureaMT, 0)).toBe(10);
  });

  it('createChildrenBulk rejects when total exceeds remaining parent quota', async () => {
    const allocations = {
      findOneBy: jest.fn().mockResolvedValue({
        id: 'QA-REG-1',
        level: 'REGION',
        parentId: null,
        regionId: 'REG-OROMIA',
        unitId: 'REG-OROMIA',
        season: 'Meher 2026',
        npsbMt: 1000,
        ureaMt: 500,
        otherMt: 0,
        approvalStatus: 'APPROVED'
      }),
      find: jest.fn().mockResolvedValue([]),
      findBy: jest.fn().mockResolvedValue([])
    };
    const svc = makeService({ allocations });

    await expect(
      svc.createChildrenBulk(
        { id: 'U-1', name: 'MoA', role: 'MOA' } as any,
        'QA-REG-1',
        {
          items: [
            { unitId: 'Z-1', recipientName: 'East Shewa', npsbMT: 700, ureaMT: 300 },
            { unitId: 'Z-2', recipientName: 'West Shewa', npsbMT: 400, ureaMT: 200 }
          ]
        },
        {} as any
      )
    ).rejects.toThrow(/exceeds the remaining quota/i);
  });

  it('createChildrenBulk rejects >10% deviation without justification', async () => {
    const allocations = {
      findOneBy: jest.fn().mockResolvedValue({
        id: 'QA-REG-1',
        level: 'REGION',
        parentId: null,
        regionId: 'REG-OROMIA',
        unitId: 'REG-OROMIA',
        season: 'Meher 2026',
        npsbMt: 1000,
        ureaMt: 500,
        otherMt: 0,
        approvalStatus: 'APPROVED'
      }),
      find: jest.fn().mockResolvedValue([]),
      findBy: jest.fn().mockResolvedValue([]),
      createQueryBuilder: () => ({
        select: jest.fn().mockReturnThis(),
        addSelect: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        andWhere: jest.fn().mockReturnThis(),
        getRawOne: jest.fn().mockResolvedValue({ npsb: 0, urea: 0, other: 0 })
      })
    };
    const svc = makeService({
      allocations,
      dsQuery: jest.fn().mockResolvedValue([
        { id: 'Z-1', name: 'East Shewa', nameAm: null, type: 'ZONE', hist: '500' },
        { id: 'Z-2', name: 'West Shewa', nameAm: null, type: 'ZONE', hist: '500' }
      ])
    });

    await expect(
      svc.createChildrenBulk(
        { id: 'U-1', name: 'MoA', role: 'MOA' } as any,
        'QA-REG-1',
        {
          items: [
            { unitId: 'Z-1', recipientName: 'East Shewa', npsbMT: 800, ureaMT: 250 }
          ]
        },
        {} as any
      )
    ).rejects.toThrow(/deviates >10%/i);
  });

  it('previewAmendment flags belowReceivedMT and significant change percentage', async () => {
    const allocations = {
      findOneBy: jest.fn().mockResolvedValue({
        id: 'QA-Z-1',
        level: 'ZONE',
        parentId: null,
        regionId: 'REG-OROMIA',
        unitId: 'Z-1',
        recipientName: 'East Shewa',
        season: 'Meher 2026',
        npsbMt: 1000,
        ureaMt: 500,
        otherMt: 0,
        receivedMt: 1200,
        status: 'Partially Delivered',
        version: 1
      }),
      find: jest.fn().mockResolvedValue([]),
      createQueryBuilder: () => ({
        select: jest.fn().mockReturnThis(),
        addSelect: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        andWhere: jest.fn().mockReturnThis(),
        getRawOne: jest.fn().mockResolvedValue({ npsb: 0, urea: 0, other: 0 })
      })
    };
    const svc = makeService({ allocations });

    const preview = await svc.previewAmendment(
      { id: 'U-1', name: 'MoA', role: 'MOA' } as any,
      'QA-Z-1',
      {
        type: 'QUANTITY_REDUCTION',
        proposed: { npsbMT: 600, ureaMT: 400 },
        justification: 'Port vessel delay reduced regional dispatch'
      }
    );

    expect(preview.impact.deltaMT).toBe(-500);
    expect(preview.impact.significant).toBe(true);
    expect(preview.impact.belowReceivedMT).toBe(true);
    expect(preview.impact.deliveryAffected).toBe(true);
  });

  it('createAmendment rejects reduction below already received MT unless correction type', async () => {
    const allocations = {
      findOneBy: jest.fn().mockResolvedValue({
        id: 'QA-Z-1',
        level: 'ZONE',
        parentId: null,
        regionId: 'REG-OROMIA',
        unitId: 'Z-1',
        recipientName: 'East Shewa',
        season: 'Meher 2026',
        npsbMt: 1000,
        ureaMt: 500,
        otherMt: 0,
        receivedMt: 1200,
        status: 'Partially Delivered',
        version: 1
      }),
      find: jest.fn().mockResolvedValue([]),
      createQueryBuilder: () => ({
        select: jest.fn().mockReturnThis(),
        addSelect: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        andWhere: jest.fn().mockReturnThis(),
        getRawOne: jest.fn().mockResolvedValue({ npsb: 0, urea: 0, other: 0 })
      })
    };
    const svc = makeService({ allocations });

    await expect(
      svc.createAmendment(
        { id: 'U-1', name: 'MoA', role: 'MOA' } as any,
        'QA-Z-1',
        {
          type: 'QUANTITY_REDUCTION',
          proposed: { npsbMT: 600, ureaMT: 400 },
          justification: 'Supply shortfall on current vessel'
        },
        {} as any
      )
    ).rejects.toThrow(/already received 1200 MT/i);
  });

  it('getAllocationVersions reconstructs initial and amended versions in order', async () => {
    const allocations = {
      findOneBy: jest.fn().mockResolvedValue({
        id: 'QA-Z-1',
        level: 'ZONE',
        regionId: 'REG-OROMIA',
        npsbMt: 1200,
        ureaMt: 500,
        otherMt: 0,
        version: 2,
        createdBy: 'Region Head',
        createdAt: new Date('2026-08-01T10:00:00Z')
      })
    };
    const amendments = {
      find: jest.fn().mockResolvedValue([
        {
          id: 'AMD-1',
          allocationId: 'QA-Z-1',
          amendmentType: 'QUANTITY_INCREASE',
          beforeState: { npsbMT: 1000, ureaMT: 500, otherMT: 0, version: 1 },
          proposedState: { npsbMT: 1200, ureaMT: 500, otherMT: 0 },
          justification: 'Additional irrigation scheme',
          decidedBy: 'MoA Officer',
          targetVersion: 2,
          decidedAt: new Date('2026-08-10T10:00:00Z')
        }
      ])
    };
    const svc = makeService({ allocations, amendments });

    const versions = await svc.getAllocationVersions(
      { id: 'U-1', name: 'MoA', role: 'MOA' } as any,
      'QA-Z-1'
    );

    expect(versions).toHaveLength(2);
    expect(versions[0].version).toBe(1);
    expect(versions[0].isCurrent).toBe(false);
    expect(versions[1].version).toBe(2);
    expect(versions[1].isCurrent).toBe(true);
    expect(versions[1].state.npsbMT).toBe(1200);
  });

  it('myAllocation returns readOnly view with source redacted for PC/UNION roles', async () => {
    const allocations = {
      find: jest.fn().mockResolvedValue([
        {
          id: 'QA-PC-1',
          level: 'PC',
          parentId: 'QA-KEB-1',
          regionId: 'REG-OROMIA',
          unitId: 'PC-882',
          recipientName: 'Wonji Primary Cooperative',
          recipientNameAm: 'ወንጂ ህብረት ስራ ማህበር',
          season: 'Meher 2026',
          npsbMt: 980,
          ureaMt: 640,
          otherMt: 0,
          allocationSource: 'CONFIDENTIAL_FEDERAL_LOT_01',
          deliveryWindow: 'Sep 15 - Sep 30',
          status: 'Scheduled Dispatch',
          receivedMt: 200,
          reconciliationStatus: 'Pending',
          approvalStatus: 'APPROVED',
          notes: 'Internal zone note',
          version: 1
        }
      ])
    };
    const svc = makeService({ allocations });

    const rows = await svc.myAllocation(
      { id: 'U-PC-1', name: 'Wonji PC', role: 'PC', kebeleId: 'PC-882' } as any,
      'en',
      'Meher 2026'
    );

    expect(rows).toHaveLength(1);
    expect(rows[0].readOnly).toBe(true);
    expect((rows[0] as any).source).toBeUndefined();
    expect((rows[0] as any).notes).toBeUndefined();
    expect(rows[0].quintals).toEqual({ npsb: 9800, urea: 6400 });
    expect(rows[0].contactInfo).toContain('*804#');
  });
});
