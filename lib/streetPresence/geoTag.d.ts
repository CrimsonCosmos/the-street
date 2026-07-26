/**
 * Ported from party/presence.ts (coarseGeoTag/hashString/CODENAME_WORDS) -
 * kept byte-for-byte identical so a visitor's nameplate doesn't change when
 * their connection moves from PartyKit to this backend. Pure function of the
 * IP, so no DB lookup needed and it's deterministic across reconnects.
 */
export declare function coarseGeoTag(ip: string): string;
