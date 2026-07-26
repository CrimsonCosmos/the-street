/**
 * Spatial partitioning for THE STREET's live presence data.
 *
 * The old single-room PartyKit design broadcasts every rider's move to every
 * other connected rider - O(N^2) fan-out that doesn't survive past a few
 * hundred concurrent visitors. This shards riders into "corridors" (fixed
 * slices of the street's z-axis) so a move only ever queries/broadcasts to
 * riders within notify range, not the whole population.
 *
 * Sizing is derived from real numbers already in the client, not guessed:
 * - Track + plaza z-range comes from TRACK_HALF_LENGTH/PLAZA_MAX_Z in
 *   components/TheStreet.tsx (2333 / 2533). The old PartyKit server
 *   (party/presence.ts) clamps to TRACK_HALF_LENGTH+50 = 2383, which is
 *   actually too tight - it cuts off the last ~150m of the plaza. This
 *   module uses the correct full range instead of propagating that bug.
 * - NOTIFY_RADIUS covers the worst-case ghost unload distance from
 *   components/snowCrashCity/ghosts.ts: GHOST_RENDER_DISTANCE (100) +
 *   TRAIN_SPEED_DEFAULT (140) * GHOST_LOAD_LEAD_SECONDS (1) +
 *   GHOST_UNLOAD_HYSTERESIS (30) = 270, at the fastest travel speed (the
 *   train). 300 adds a small safety margin on top of that.
 * - CORRIDOR_WIDTH is deliberately >= NOTIFY_RADIUS so a rider's notify
 *   window never spans more than a small, bounded number of corridors -
 *   see corridorIdsInRange, which computes the actual span rather than
 *   assuming "current + 1 neighbor" the way a fixed-width-only design would.
 */
export declare const Z_MIN = -2383;
export declare const Z_MAX = 2533;
export declare const NOTIFY_RADIUS = 300;
export declare const CORRIDOR_WIDTH = 400;
export declare const CORRIDOR_COUNT: number;
/** Which corridor a given z position falls into, clamped to the valid range. */
export declare function corridorIdForPosition(z: number): number;
/**
 * Every corridor id whose range overlaps [zLow, zHigh]. Computed from the
 * actual window bounds (not assumed to be "at most 2 corridors") so it stays
 * correct regardless of how NOTIFY_RADIUS and CORRIDOR_WIDTH relate.
 */
export declare function corridorIdsInRange(zLow: number, zHigh: number): number[];
export declare function corridorPartitionKey(corridorId: number): string;
export declare function riderSortKey(z: number, connectionId: string): string;
/** True when a position update would land in the same sort-key bucket as before - callers can UpdateItem in place instead of delete+write. */
export declare function sameSortKeyBucket(zBefore: number, zAfter: number): boolean;
export interface SortKeyRange {
    low: string;
    high: string;
}
/** Inclusive sort-key bounds for a Query's KeyConditionExpression, covering every connectionId at any position in [zLow, zHigh] (padded by one bucket so no boundary rider is missed by rounding). */
export declare function sortKeyRangeForQuery(zLow: number, zHigh: number): SortKeyRange;
