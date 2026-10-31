import { Controller, Get, Query, Res } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiProduces, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { CurrentUser, ReqCtx, RequirePermissions } from '../../common/decorators';
import { AuthUser, RequestContext } from '../../common/types/auth-user';
import { nowStamp } from '../../common/utils/helpers';
import { AuditService } from './audit.service';
import { auditCsv, auditPdf, auditXlsx, EXPORT_LIMITS, EXPORT_TYPES, ExportMeta } from './audit-export';
import {
  AuditDashboardDto,
  AuditDashboardQueryDto,
  AuditExportQueryDto,
  AuditFilterDto,
  AuditPageDto,
  AuditQueryDto,
  ChainVerificationDto
} from './dto/audit.dto';

/** Labels of the filters written into an export file. */
const FILTER_LABELS: Array<[keyof AuditFilterDto, string]> = [
  ['userId', 'User id'], ['user', 'User'], ['action', 'Action'], ['target', 'Target'], ['role', 'Role'], ['unitId', 'Unit'],
  ['includeSubunits', 'Include sub-units'], ['source', 'Source'], ['from', 'From'], ['to', 'To'], ['q', 'Search']
];

/**
 * The audit trail for auditors (REQ-1.7-002): search, export, dashboard and chain verification. Entries are limited
 * to the reader's area: national roles see everything, others their unit's subtree.
 */
@ApiTags('Audit Trail (REQ-1.7-002)')
@ApiBearerAuth()
@Controller('audit')
@RequirePermissions('audit:read')
export class AuditController {
  constructor(private readonly audit: AuditService) {}

  @Get()
  @ApiOperation({ summary: 'Search the audit trail: user, action(s), unit (with sub-units), dates, source, free text; paginated' })
  @ApiOkResponse({ type: AuditPageDto })
  list(@Query() q: AuditQueryDto, @CurrentUser() user: AuthUser): Promise<AuditPageDto> {
    return this.audit.search(user, q);
  }

  @Get('actions')
  @ApiOperation({ summary: 'Action names present in the trail (for the action filter)' })
  @ApiOkResponse({ type: String, isArray: true })
  actions(): Promise<string[]> {
    return this.audit.actions();
  }

  @Get('dashboard')
  @ApiOperation({ summary: 'Auditor dashboard: activity per day and action, privileged changes, failed sign-ins (default: last 30 days)' })
  @ApiOkResponse({ type: AuditDashboardDto })
  dashboard(@Query() q: AuditDashboardQueryDto, @CurrentUser() user: AuthUser): Promise<AuditDashboardDto> {
    return this.audit.dashboard(user, q);
  }

  @Get('verify')
  @ApiOperation({ summary: 'Verify the SHA-256 hash chain (tamper detection)' })
  @ApiOkResponse({ type: ChainVerificationDto })
  verify(): Promise<ChainVerificationDto> {
    return this.audit.verifyChain();
  }

  @Get('export')
  @ApiOperation({ summary: 'Export the filtered trail as CSV, Excel (.xlsx) or PDF (the export itself is audited)' })
  @ApiProduces(...Object.values(EXPORT_TYPES))
  @ApiOkResponse({ description: 'The file (attachment)', schema: { type: 'string', format: 'binary' } })
  async export(@Query() q: AuditExportQueryDto, @CurrentUser() user: AuthUser, @ReqCtx() ctx: RequestContext, @Res() res: Response) {
    const { format = 'csv', ...filters } = q;
    const rows = await this.audit.forExport(user, filters, EXPORT_LIMITS[format]);
    const meta: ExportMeta = {
      generatedBy: `${user.name} (${user.roleId ?? user.role})`,
      generatedAt: nowStamp(),
      filters: FILTER_LABELS.filter(([k]) => filters[k]).map(([k, label]) => [label, String(filters[k])]),
      chain: await this.audit.verifyChain()
    };
    const file = format === 'pdf' ? await auditPdf(rows, meta) : format === 'xlsx' ? await auditXlsx(rows, meta) : auditCsv(rows);
    await this.audit.record(user, 'DATA_EXPORT', 'AUDIT_TRAIL', { format, rows: rows.length, filters: Object.fromEntries(meta.filters) }, ctx);
    res.attachment(`efmis-audit-${meta.generatedAt.slice(0, 10)}.${format}`).type(EXPORT_TYPES[format]).send(file);
  }
}
