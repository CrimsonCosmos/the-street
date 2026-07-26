import { STREET_HALF_WIDTH, SIDE_FACES, type Box3D } from "./buildings";

/**
 * The wireframe filler skyline's building list, as pure data - no THREE
 * import, so this is safe to call from a server route (app/api/city-images/
 * route.ts) to independently re-derive the same deterministic layout the
 * client built, for validating an upload placement against.
 *
 * These are the buildings visitors paste images onto: dark-solid-body +
 * neon-wireframe-edge backdrop, kept out of the "downtown" content-building
 * cluster so they never overlap it. Unlike content buildings (buildings.ts),
 * there's no page embed reserving one wall, so all 4 side faces are upload-
 * eligible.
 */

const NEON_COLORS = [0x00fff2, 0xff2e88, 0x8b5cf6, 0x00fff2, 0xff2e88, 0x39ff14, 0xffe15a];
const BLOCK_DEPTH = 26;

function makeRng(seed: number) {
  let s = seed;
  return () => {
    s = (s * 16807) % 2147483647;
    return (s - 1) / 2147483646;
  };
}

export interface FillerBuilding extends Box3D {
  color: number;
}

/**
 * Same formula the original SnowCrashCity/production city used (26-unit
 * block depth, 12% skip chance, same width/height/setback ranges), seeded
 * deterministically (seed 7) so client and server always agree on the exact
 * same list for the same (trackHalfLength, excludeHalfLength) inputs - see
 * lib/streetContent.ts's TRACK_HALF_LENGTH/DOWNTOWN_HALF_LENGTH, the values
 * both sides must pass in.
 */
export function generateFillerBuildings(trackHalfLength: number, excludeHalfLength: number): FillerBuilding[] {
  const rand = makeRng(7);
  const buildings: FillerBuilding[] = [];
  for (const side of [-1, 1]) {
    for (let z = -trackHalfLength; z <= trackHalfLength; z += BLOCK_DEPTH) {
      if (Math.abs(z) < excludeHalfLength) continue;
      if (rand() < 0.12) continue;
      const width = 6 + rand() * 14;
      const depth = 6 + rand() * 14;
      const height = 10 + Math.pow(rand(), 2.2) * 150;
      const setback = STREET_HALF_WIDTH + width / 2 + rand() * 6;
      const x = side * setback;
      const zJitter = z + (rand() - 0.5) * BLOCK_DEPTH * 0.4;
      const color = NEON_COLORS[Math.floor(rand() * NEON_COLORS.length)];
      buildings.push({ x, y: height / 2, z: zJitter, width, height, depth, color });
    }
  }
  return buildings;
}

// Prefixed (unlike content buildings' getBuildingId) so a saved row's
// building_id is self-describing in the DB, and so the two ID schemes can
// never collide even if a future change lets their coordinate ranges
// overlap (today they can't: filler buildings are always outside the
// downtown exclusion zone content buildings live inside).
export function getFillerBuildingId(fb: FillerBuilding): string {
  return `f_${Math.round(fb.x * 100)}_${Math.round(fb.z * 100)}`;
}

/** No street face to reserve here - any of the 4 side faces is fair game. */
export function isFillerUploadEligibleFace(boxFace: number): boolean {
  return SIDE_FACES.includes(boxFace);
}

// A filler building's face isn't a shared multi-tenant wall the way a
// content building's was (this repo's old cap - 1/5 of the building's
// smallest 3D dimension - was sized for spacing many small images across a
// uniform 75-unit content-building face; applied to filler buildings, whose
// faces are typically only 6-20 world units wide, it capped a single image
// at ~15-20% of the wall). One visitor's image can reasonably cover nearly
// the whole face here; this is a flat fraction of THIS face's own
// width/height, so it scales with each building's own size automatically.
// Kept just under 1 so it doesn't touch the roofline/edge exactly, and
// stays clear of the placement API's u+width<=1.001 bounds check.
export const FILLER_MAX_IMAGE_FRACTION = 0.95;
