import { describe, it, expect } from "vitest";
import { NET_KEEPALIVE_INTERVAL_MS, PRESENCE_STALE_MS, staleRowIds } from "../../lib/streetPresence/staleness";

describe("staleness contract", () => {
  // The pruning design is only sound if a live-but-stationary rider's
  // keepalives comfortably outpace the prune threshold - see the module
  // header. If this fails, someone changed one constant without re-deriving
  // the other.
  it("tolerates at least two consecutive lost keepalives before pruning", () => {
    expect(PRESENCE_STALE_MS).toBeGreaterThan(3 * NET_KEEPALIVE_INTERVAL_MS);
  });
});

describe("staleRowIds", () => {
  const now = 1_000_000;

  it("returns nothing when every row is fresh", () => {
    const rows = new Map([
      ["a", now - 100],
      ["b", now - NET_KEEPALIVE_INTERVAL_MS],
    ]);
    expect(staleRowIds(rows, now)).toEqual([]);
  });

  it("flags only the rows beyond the threshold", () => {
    const rows = new Map([
      ["fresh", now - 1000],
      ["stale", now - PRESENCE_STALE_MS - 1],
      ["ancient", now - PRESENCE_STALE_MS * 10],
    ]);
    expect(staleRowIds(rows, now).sort()).toEqual(["ancient", "stale"]);
  });

  it("treats exactly-at-threshold as still alive (strict >)", () => {
    const rows = new Map([["edge", now - PRESENCE_STALE_MS]]);
    expect(staleRowIds(rows, now)).toEqual([]);
  });

  it("respects an explicit staleMs override", () => {
    const rows = new Map([["a", now - 500]]);
    expect(staleRowIds(rows, now, 400)).toEqual(["a"]);
    expect(staleRowIds(rows, now, 600)).toEqual([]);
  });
});
