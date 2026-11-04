/** Published (in the deleting transaction) when a farmer is deleted: their approved requests leave the totals. */
export class FarmerDeleted {
  constructor(readonly farmerId: string, readonly kebeleId: string) {}
}
