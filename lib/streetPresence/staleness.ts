/**
 * Client-side staleness contract for AWS-backed presence rows.
 *
 * The corridor-sharded backend (infra/lambda/*) broadcasts a rider's moves
 * only to riders near the mover's NEW position, and their leave only to
 * riders near their FINAL position - so a client's row for a rider who
 * exited its notify window is never corrected by the server. PartyKit's
 * single-room broadcast kept every client's map globally fresh by
 * construction; sharding removed that invariant, so the client must expire
 * rows itself or departed riders freeze into permanent phantoms (including
 * ghost train cars - "train"-state rows are rendered as extra train cars by
 * train.ts until a "leave" that may never arrive).
 *
 * What makes pruning sound: every connected client sends a move at least
 * every NET_KEEPALIVE_INTERVAL_MS even when standing still (TheStreet.tsx's
 * send loop), so any row not updated within PRESENCE_STALE_MS is provably
 * either out of notify range or gone - safe to drop either way.
 * PRESENCE_STALE_MS is deliberately > 3 keepalive intervals so two
 * consecutive lost/late messages don't flicker a live rider out. These two
 * constants only make sense relative to each other - re-derive one if you
 * change the other.
 */
export const NET_KEEPALIVE_INTERVAL_MS = 2000;
export const PRESENCE_STALE_MS = 7000;

/** Ids whose last update is older than staleMs - the rows a client should drop. */
export function staleRowIds(lastUpdatedMs: Map<string, number>, nowMs: number, staleMs: number = PRESENCE_STALE_MS): string[] {
  const ids: string[] = [];
  for (const [id, updatedAt] of lastUpdatedMs) {
    if (nowMs - updatedAt > staleMs) ids.push(id);
  }
  return ids;
}
