// Shared between both presence backends (partyKitPresence.ts and
// awsPresence.ts) so TheStreet.tsx's contract never has to know or care
// which one is actually connected - see presence.ts for the dispatcher.

const SESSION_KEY = "city_presence_session";

export function getCitySessionId(): string {
  if (typeof window === "undefined") return "";
  let id = sessionStorage.getItem(SESSION_KEY);
  if (!id) {
    id = Math.random().toString(36).slice(2) + Date.now().toString(36);
    sessionStorage.setItem(SESSION_KEY, id);
  }
  return id;
}

export type RiderState = "walking" | "train";

export interface PresenceRow {
  sessionId: string;
  x: number;
  z: number;
  yaw: number;
  state: RiderState;
  boardedAt: string | null;
  // IP-address-styled nameplate: real first two octets (coarse geolocation)
  // + a codename derived from a hash of the visitor's full IP standing in
  // for the digits we never send to other clients. Computed identically by
  // both backends - see party/presence.ts (PartyKit) and
  // infra/lambda/shared/geoTag.ts (AWS), kept byte-for-byte in sync.
  geoTag: string;
}

export interface RiderWireData {
  id: string;
  x: number;
  z: number;
  yaw: number;
  state: RiderState;
  boardedAt: string | null;
  geoTag: string;
}

export type ServerMessage =
  | { type: "snapshot"; riders: RiderWireData[] }
  | { type: "join"; rider: RiderWireData }
  | { type: "move"; rider: RiderWireData }
  | { type: "leave"; id: string };

export function toPresenceRow(r: RiderWireData): PresenceRow {
  return { sessionId: r.id, x: r.x, z: r.z, yaw: r.yaw, state: r.state, boardedAt: r.boardedAt, geoTag: r.geoTag };
}

export interface PresenceConnection {
  send: (x: number, z: number, yaw: number, state: RiderState) => void;
  disconnect: () => void;
}
