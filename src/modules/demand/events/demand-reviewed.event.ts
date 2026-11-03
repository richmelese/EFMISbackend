/**
 * Emitted when a Kebele officer reviews a demand submission (Approve, Request Revision, Reject).
 */
export class DemandReviewedEvent {
  constructor(
    readonly submissionId: string,
    readonly farmerId: string,
    readonly seasonId: string,
    readonly adminUnitId: string,
    readonly action: 'APPROVE' | 'PARTIAL_APPROVE' | 'REQUEST_REVISION' | 'REJECT',
    readonly totalApprovedQtl: number,
    readonly reviewedBy: string,
    readonly reviewedAt: Date,
    readonly signatureId?: string | null,
    readonly comments?: string | null
  ) {}
}

