export type RiderState = "walking" | "train";

export interface RiderRecord {
  x: number;
  z: number;
  yaw: number;
  state: RiderState;
  boardedAt: string | null;
  geoTag: string;
}

/** Item stored in the per-corridor partition - what a nearby-riders Query returns directly, no second lookup needed to broadcast. */
export interface RiderItem extends RiderRecord {
  pk: string; // CORRIDOR#<id>
  sk: string; // <positionBucket>#<connectionId>
  connectionId: string;
  corridorId: number;
  lastSeen: string;
  ttl: number; // epoch seconds
}

/** Reverse-lookup item ($disconnect only gets a connectionId, not a corridor) - also the canonical "current state" record a move handler reads before deciding what changed. */
export interface ConnectionItem extends RiderRecord {
  pk: string; // CONNECTION#<connectionId>
  sk: "META";
  connectionId: string;
  corridorId: number;
  connectedAt: string;
  lastSeen: string;
  ttl: number;
}

export function riderPayload(id: string, r: RiderRecord) {
  return { id, x: r.x, z: r.z, yaw: r.yaw, state: r.state, boardedAt: r.boardedAt, geoTag: r.geoTag };
}
