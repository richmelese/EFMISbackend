/** Published (in the acting transaction) after a package's status followed its review case. */
export class DemandPackageStatusChanged {
  constructor(
    readonly packageId: string,
    readonly unitType: string,
    readonly adminUnitId: string,
    readonly seasonId: string,
    readonly fromStatus: string,
    readonly toStatus: string
  ) {}
}
