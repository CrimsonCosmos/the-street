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

export const Z_MIN = -2383; // -TRACK_HALF_LENGTH - 50, matches the existing walk/train z clamp
export const Z_MAX = 2533; // PLAZA_MAX_Z (PLAZA_ORIGIN_Z + 60) - the true far edge of the plaza
export const NOTIFY_RADIUS = 300;
export const CORRIDOR_WIDTH = 400;

const Z_RANGE = Z_MAX - Z_MIN;
export const CORRIDOR_COUNT = Math.ceil(Z_RANGE / CORRIDOR_WIDTH);

function clampZ(z: number): number {
  return Math.min(Z_MAX, Math.max(Z_MIN, z));
}

/** Which corridor a given z position falls into, clamped to the valid range. */
export function corridorIdForPosition(z: number): number {
  const clamped = clampZ(z);
  const id = Math.floor((clamped - Z_MIN) / CORRIDOR_WIDTH);
  return Math.min(CORRIDOR_COUNT - 1, Math.max(0, id));
}

/**
 * Every corridor id whose range overlaps [zLow, zHigh]. Computed from the
 * actual window bounds (not assumed to be "at most 2 corridors") so it stays
 * correct regardless of how NOTIFY_RADIUS and CORRIDOR_WIDTH relate.
 */
export function corridorIdsInRange(zLow: number, zHigh: number): number[] {
  const lowId = corridorIdForPosition(Math.min(zLow, zHigh));
  const highId = corridorIdForPosition(Math.max(zLow, zHigh));
  const ids: number[] = [];
  for (let id = lowId; id <= highId; id++) ids.push(id);
  return ids;
}

export function corridorPartitionKey(corridorId: number): string {
  return `CORRIDOR#${corridorId}`;
}

// Sort key encodes a BUCKETED position first, not the exact continuous
// value - at NET_SEND_INTERVAL=150ms (see TheStreet.tsx) and up to ~33k
// move messages/sec system-wide at the 5,000-concurrent target, keying on
// exact position would force a delete+write (DynamoDB sort keys are part of
// the item's identity) on nearly every single message. Bucketing to 10m
// means most moves stay within the same bucket and become a single cheap
// UpdateItem instead - a train rider (140 u/s) crosses a bucket roughly
// every tick either way, but a walking rider (9 u/s) only crosses one every
// ~7 messages, so this meaningfully cuts write cost for the common case
// without weakening query precision: NOTIFY_RADIUS (300) dwarfs the 10m
// bucket size, so broadcasts still reach everyone who should see them - see
// sortKeyRangeForQuery, which pads the query window by one full bucket to
// account for a rider sitting anywhere within their bucket. The exact
// continuous position is still stored as a regular (non-key) attribute on
// the item and is what's actually sent to other clients - bucketing only
// affects partitioning granularity, never what riders see.
const POSITION_BUCKET_SIZE = 10;
const POSITION_OFFSET = 10000; // shifts [Z_MIN, Z_MAX] to a safely-positive range
const POSITION_DIGITS = 4;
// Sorts after any connectionId character API Gateway actually issues
// (alphanumeric plus - and = in base64url-ish ids), so "bucket#~" as an
// upper bound captures every connection id in that exact bucket.
const SORT_KEY_HIGH_SENTINEL = "~";

function positionBucket(z: number): number {
  return Math.round((clampZ(z) + POSITION_OFFSET) / POSITION_BUCKET_SIZE);
}

function encodeBucket(bucket: number): string {
  return String(bucket).padStart(POSITION_DIGITS, "0");
}

export function riderSortKey(z: number, connectionId: string): string {
  return `${encodeBucket(positionBucket(z))}#${connectionId}`;
}

/** True when a position update would land in the same sort-key bucket as before - callers can UpdateItem in place instead of delete+write. */
export function sameSortKeyBucket(zBefore: number, zAfter: number): boolean {
  return positionBucket(zBefore) === positionBucket(zAfter);
}

export interface SortKeyRange {
  low: string;
  high: string;
}

/** Inclusive sort-key bounds for a Query's KeyConditionExpression, covering every connectionId at any position in [zLow, zHigh] (padded by one bucket so no boundary rider is missed by rounding). */
export function sortKeyRangeForQuery(zLow: number, zHigh: number): SortKeyRange {
  const low = Math.min(zLow, zHigh) - POSITION_BUCKET_SIZE;
  const high = Math.max(zLow, zHigh) + POSITION_BUCKET_SIZE;
  return {
    low: `${encodeBucket(positionBucket(low))}#`,
    high: `${encodeBucket(positionBucket(high))}#${SORT_KEY_HIGH_SENTINEL}`,
  };
}
