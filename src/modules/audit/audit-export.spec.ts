import { auditCsv, auditPdf, auditXlsx, changeLines, ExportMeta } from './audit-export';
import { AuditEntryDto } from './dto/audit.dto';

const entry = (over: Partial<AuditEntryDto> = {}): AuditEntryDto => ({
  id: 'AUD-89001', timestamp: '2026-10-31 09:00:00', userId: 'U-ADM-01', user: 'System Administrator', role: 'ADMIN',
  action: 'USER_ROLE_CHANGED', target: 'U-DA-9', unitId: 'KEB-01', unitName: 'Wonji', oldValues: { role: 'DA' }, newValues: { role: 'KEBELE' },
  details: null, source: 'API', ip: '10.0.0.1', hash: 'sha256:abc', ...over
});
const meta: ExportMeta = { generatedBy: 'Auditor (AUDITOR)', generatedAt: '2026-10-31 10:00:00', filters: [['Unit', 'KEB-01']], chain: { valid: true, entries: 1, headHash: 'sha256:abc' } };

describe('audit export', () => {
  it('describes each changed field as old -> new, with — for a field only on one side', () => {
    expect(changeLines(entry({ oldValues: { role: 'DA', title: null }, newValues: { role: 'KEBELE', active: true } }))).toEqual([
      'role: DA -> KEBELE', 'title: (empty) -> —', 'active: — -> true'
    ]);
    expect(changeLines(entry({ oldValues: null, newValues: null }))).toEqual([]);
    expect(changeLines(entry({ newValues: { note: 'x'.repeat(50) }, oldValues: null }), 10)[0]).toBe('note: — -> xxxxxxxxx…');
  });

  it('CSV has the unit and the structured values', () => {
    const csv = auditCsv([entry()]).toString('utf8');
    expect(csv.split('\n')[0]).toContain('Unit,Old values,New values');
    expect(csv).toContain('Wonji (KEB-01)');
    expect(csv).toContain('"{""role"":""DA""}"');
  });

  it('Excel and PDF render (including an empty result)', async () => {
    expect((await auditXlsx([entry()], meta)).subarray(0, 2).toString()).toBe('PK');
    expect((await auditPdf([entry(), entry({ details: { reason: 'r'.repeat(500) } })], meta)).subarray(0, 5).toString()).toBe('%PDF-');
    expect((await auditPdf([], { ...meta, filters: [], chain: { valid: false, entries: 3, brokenAt: 'AUD-2' } })).subarray(0, 5).toString()).toBe('%PDF-');
  });
});
