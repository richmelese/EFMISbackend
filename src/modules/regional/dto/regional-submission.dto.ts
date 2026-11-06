export class QualityIssueDto {
  /** BLOCKING stops "send for approval"; WARNING does not */
  severity: 'BLOCKING' | 'WARNING';
  check: string;
  message: string;
}

export class QualityReportDto {
  passed: boolean;
  checkedAt: string;
  sumOfZonesMT: number;
  regionalTotalMT: number;
  issues: QualityIssueDto[];
}

export class SubmissionVersionDto {
  id: string;
  version: number;
  status: string;
  receiptNo: string;
  payloadHash: string | null;
  payloadSizeBytes: number;
  createdAt: string | null;
  receivedAt: string | null;
  /** Acknowledgement deadline set when MoA received the submission (24 h) */
  ackDueAt: string | null;
  acknowledgedAt: string | null;
  withdrawnAt: string | null;
  withdrawnReason: string | null;
  workflowCaseId: string | null;
  finalComments: string | null;
  dataQuality: QualityReportDto;
  /** Totals by fertilizer type and zone count */
  summary: Record<string, unknown> | null;
  /** Only with `full=true`: the frozen payload */
  payload?: Record<string, unknown>;
}

export class FieldChangeDto {
  field: string;
  from: number;
  to: number;
  delta: number;
}

export class TypeDiffDto {
  fertilizerType: string;
  from: number;
  to: number;
  delta: number;
}

export class ZoneDiffDto {
  zoneId: string;
  zoneName: string;
  change: 'ADDED' | 'REMOVED' | 'CHANGED' | 'SAME';
  fromQtl: number;
  toQtl: number;
  deltaQtl: number;
  byType: TypeDiffDto[];
}

export class CheckPairDto {
  from: QualityIssueDto[];
  to: QualityIssueDto[];
}

export class SubmissionComparisonDto {
  from: number;
  to: number;
  fromStatus: string;
  toStatus: string;
  changes: FieldChangeDto[];
  zones: ZoneDiffDto[];
  commentsChanged: boolean;
  checks: CheckPairDto;
}

export class AcknowledgeResultDto {
  id: string;
  status: string;
}
