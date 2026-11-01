/**
 * Emitted when a seasonal demand submission is submitted by a DA or farmer.
 * Triggers workflow case creation and outbox notification.
 */
export class DemandSubmittedEvent {
  constructor(
    readonly submissionId: string,
    readonly farmerId: string,
    readonly seasonId: string,
    readonly adminUnitId: string,
    readonly totalRequestedQtl: number,
    readonly submittedBy?: string | null,
    readonly submittedAt?: Date | null
  ) {}
}

