import { DashboardService } from './dashboard.service';

describe('DashboardService (Phase 10 Stage B)', () => {
  function makeService(savedLayout: any = null) {
    const layouts = {
      findOneBy: jest.fn().mockResolvedValue(savedLayout),
      save: jest.fn(async (v: any) => v)
    };
    return new DashboardService(
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      layouts as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any
    );
  }

  it('returns role-specific default layout when no custom layout is saved', async () => {
    const svc = makeService(null);
    const layout = await svc.getLayout({ id: 'U-1', role: 'MOA' } as any);
    expect(layout.length).toBeGreaterThanOrEqual(4);
    expect(layout[0].id).toBe('national');
  });

  it('returns saved layout sorted by order and persists updates', async () => {
    const svc = makeService({
      userId: 'U-1',
      role: 'REGION',
      widgets: [
        { id: 'alerts', title: 'Alerts', visible: true, order: 1 },
        { id: 'unit', title: 'Unit Totals', visible: false, order: 0 }
      ]
    });
    const layout = await svc.getLayout({ id: 'U-1', role: 'REGION' } as any);
    expect(layout[0].id).toBe('unit');
    expect(layout[0].visible).toBe(false);

    const saved = await svc.saveLayout({ id: 'U-1', role: 'REGION' } as any, {
      widgets: [
        { id: 'alerts', title: 'Alerts', visible: true, order: 0 },
        { id: 'unit', title: 'Unit Totals', visible: true, order: 1 }
      ]
    });
    expect(saved[0].id).toBe('alerts');
  });
});
