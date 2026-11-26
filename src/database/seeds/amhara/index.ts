import { RegionSeed } from '../region-seed';
import { CENTRAL_GONDAR } from './central-gondar';
import { EAST_GOJJAM } from './east-gojjam';

/** Amhara: its units, users and farmers live here (the base region row is in reference/reference.seed.ts). Add zones to this list. */
const AREAS = [CENTRAL_GONDAR, EAST_GOJJAM];

export const AMHARA: RegionSeed = {
  regionId: 'REG-AMHARA',
  zones: AREAS.map(a => a.zone),
  users: AREAS.flatMap(a => a.users),
  farmers: AREAS.flatMap(a => a.farmers)
};
