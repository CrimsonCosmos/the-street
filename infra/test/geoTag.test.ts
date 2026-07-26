import { describe, it, expect } from "vitest";
import { coarseGeoTag } from "../../lib/streetPresence/geoTag";

describe("coarseGeoTag", () => {
  it("is deterministic - same IP always produces the same tag (no DB needed to stay consistent across reconnects)", () => {
    const a = coarseGeoTag("203.0.113.42");
    const b = coarseGeoTag("203.0.113.42");
    expect(a).toBe(b);
  });

  it("exposes only the first two octets of an IPv4 address", () => {
    const tag = coarseGeoTag("203.0.113.42");
    expect(tag.startsWith("203.0.")).toBe(true);
    expect(tag).not.toContain("113");
    expect(tag).not.toContain("42");
  });

  it("falls back to a fixed placeholder for an unknown IP without throwing", () => {
    expect(() => coarseGeoTag("unknown")).not.toThrow();
    expect(coarseGeoTag("unknown")).toBe(coarseGeoTag("unknown"));
  });

  it("different IPs produce different tags in the common case", () => {
    expect(coarseGeoTag("203.0.113.42")).not.toBe(coarseGeoTag("198.51.100.7"));
  });
});
