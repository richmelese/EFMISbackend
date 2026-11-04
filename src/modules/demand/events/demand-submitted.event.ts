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

