import type * as Party from "partykit/server";

// Keep in sync with the client-side street/track bounds in SnowCrashCity.
const STREET_HALF_WIDTH = 14;
const TRACK_HALF_LENGTH = 2333;

type RiderState = "walking" | "train";

interface RiderRecord {
  x: number;
  z: number;
  yaw: number;
  state: RiderState;
  boardedAt: string | null;
  geoTag: string;
}

function clamp(n: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, n));
}

function riderPayload(id: string, r: RiderRecord) {
  return { id, x: r.x, z: r.z, yaw: r.yaw, state: r.state, boardedAt: r.boardedAt, geoTag: r.geoTag };
}

// The nameplate shown over each visitor's avatar reads like an IP address -
// first two segments are their REAL IP's first two octets (coarse
// geolocation, roughly ISP/region level - not enough to pinpoint anyone),
// the last two segments are a deterministic codename derived from a hash of
// their full IP, standing in for the precise digits we deliberately never
// send to other clients. Pure function of the IP, so it's automatically the
// same nameplate every time that visitor reconnects - no DB needed.
const CODENAME_WORDS = [
  "GHOST", "WRAITH", "FALCON", "VIPER", "CIPHER", "ECHO", "NOVA", "RAVEN",
  "SHADE", "PULSE", "DRIFT", "FLUX", "ORBIT", "VOLT", "ONYX", "AXIOM",
  "CRIMSON", "ZENITH", "VERTEX", "NEON", "GLITCH", "STATIC", "PHANTOM", "RELAY",
  "SIGNAL", "CIRCUIT", "PRISM", "ROGUE", "SPECTER", "TALON", "UMBRA", "ZERO",
];

function hashString(s: string): number {
  let h = 0;
  for (let i = 0; i < s.length; i++) {
    h = (Math.imul(h, 31) + s.charCodeAt(i)) | 0;
  }
  return h >>> 0;
}

function coarseGeoTag(ip: string): string {
  const safeIp = ip && ip !== "unknown" ? ip : "unknown-fallback";
  const h = hashString(safeIp + "::streetgeo");
  const w1 = CODENAME_WORDS[h % CODENAME_WORDS.length];
  const w2 = CODENAME_WORDS[Math.floor(h / CODENAME_WORDS.length) % CODENAME_WORDS.length];

  if (safeIp === "unknown-fallback") return `0.0.${w1}.${w2}`;
  const isIPv6 = ip.includes(":");
  const segments = isIPv6 ? ip.split(":").filter(Boolean) : ip.split(".");
  const seg1 = segments[0] || "0";
  const seg2 = segments[1] || "0";
  return `${seg1}.${seg2}.${w1}.${w2}`;
}

function ipFromRequest(request: { headers: { get(name: string): string | null } }): string {
  return (
    request.headers.get("cf-connecting-ip") ||
    request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
    "unknown"
  );
}

export default class PresenceServer implements Party.Server {
  riders = new Map<string, RiderRecord>();

  constructor(readonly room: Party.Room) {}

  onConnect(connection: Party.Connection, ctx: Party.ConnectionContext) {
    const geoTag = coarseGeoTag(ipFromRequest(ctx.request));
    const initial: RiderRecord = { x: 0, z: 0, yaw: 0, state: "train", boardedAt: new Date().toISOString(), geoTag };
    this.riders.set(connection.id, initial);

    const snapshot = Array.from(this.riders.entries())
      .filter(([id]) => id !== connection.id)
      .map(([id, r]) => riderPayload(id, r));
    connection.send(JSON.stringify({ type: "snapshot", riders: snapshot }));

    this.room.broadcast(JSON.stringify({ type: "join", rider: riderPayload(connection.id, initial) }), [connection.id]);
  }

  onMessage(message: string | ArrayBuffer | ArrayBufferView, sender: Party.Connection) {
    if (typeof message !== "string") return;
    let parsed: { type?: string; x?: number; z?: number; yaw?: number; state?: string };
    try {
      parsed = JSON.parse(message);
    } catch {
      return;
    }
    if (parsed.type !== "move") return;

    const prev = this.riders.get(sender.id);
    const nextState: RiderState = parsed.state === "train" ? "train" : "walking";
    let boardedAt: string | null = null;
    if (nextState === "train") {
      boardedAt = prev?.state === "train" ? prev.boardedAt : new Date().toISOString();
    }

    const updated: RiderRecord = {
      x: clamp(Number(parsed.x) || 0, -STREET_HALF_WIDTH - 60, STREET_HALF_WIDTH + 60),
      z: clamp(Number(parsed.z) || 0, -TRACK_HALF_LENGTH - 50, TRACK_HALF_LENGTH + 50),
      yaw: Number(parsed.yaw) || 0,
      state: nextState,
      boardedAt,
      geoTag: prev?.geoTag ?? coarseGeoTag("unknown"),
    };
    this.riders.set(sender.id, updated);

    this.room.broadcast(JSON.stringify({ type: "move", rider: riderPayload(sender.id, updated) }), [sender.id]);
  }

  onClose(connection: Party.Connection) {
    this.riders.delete(connection.id);
    this.room.broadcast(JSON.stringify({ type: "leave", id: connection.id }));
  }

  onError(connection: Party.Connection) {
    this.riders.delete(connection.id);
    this.room.broadcast(JSON.stringify({ type: "leave", id: connection.id }));
  }
}
