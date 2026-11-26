import { RegionSeed } from './region-seed';
import { AMHARA } from './amhara';
import { OROMIA } from './oromia';

/** Every region with its own seed module. SeedService seeds these zones, users and farmers; add new regions here. */
export const REGION_SEEDS: RegionSeed[] = [AMHARA, OROMIA];
