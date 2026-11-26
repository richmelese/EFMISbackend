import { RegionSeed } from '../region-seed';
import { EAST_SHEWA } from './east-shewa';
import { ARSI } from './arsi';

/** Oromia: its units, users and farmers live here (the base region row is in reference/reference.seed.ts). Add zones to this list. */
const AREAS = [EAST_SHEWA, ARSI];

export const OROMIA: RegionSeed = {
  regionId: 'REG-OROMIA',
  zones: AREAS.map(a => a.zone),
  users: AREAS.flatMap(a => a.users),
  farmers: AREAS.flatMap(a => a.farmers)
};
