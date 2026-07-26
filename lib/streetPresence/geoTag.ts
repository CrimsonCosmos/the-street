/**
 * Ported from party/presence.ts (coarseGeoTag/hashString/CODENAME_WORDS) -
 * kept byte-for-byte identical so a visitor's nameplate doesn't change when
 * their connection moves from PartyKit to this backend. Pure function of the
 * IP, so no DB lookup needed and it's deterministic across reconnects.
 */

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

export function coarseGeoTag(ip: string): string {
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
