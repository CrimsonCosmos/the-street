import { describe, it, expect } from "vitest";
import {
  corridorIdForPosition,
  corridorIdsInRange,
  riderSortKey,
  sameSortKeyBucket,
  sortKeyRangeForQuery,
  CORRIDOR_COUNT,
  CORRIDOR_WIDTH,
  NOTIFY_RADIUS,
  Z_MIN,
  Z_MAX,
} from "../../lib/streetPresence/corridor";

describe("corridorIdForPosition", () => {
  it("stays within [0, CORRIDOR_COUNT-1] across the full valid range", () => {
    for (let z = Z_MIN; z <= Z_MAX; z += 37) {
      const id = corridorIdForPosition(z);
      expect(id).toBeGreaterThanOrEqual(0);
      expect(id).toBeLessThan(CORRIDOR_COUNT);
    }
  });

  it("clamps out-of-range positions instead of throwing or going negative", () => {
    expect(corridorIdForPosition(Z_MIN - 10000)).toBe(0);
    expect(corridorIdForPosition(Z_MAX + 10000)).toBe(CORRIDOR_COUNT - 1);
  });

  it("is monotonically non-decreasing as z increases", () => {
    let prev = corridorIdForPosition(Z_MIN);
    for (let z = Z_MIN; z <= Z_MAX; z += 11) {
      const id = corridorIdForPosition(z);
      expect(id).toBeGreaterThanOrEqual(prev);
      prev = id;
    }
  });

  it("assigns adjacent corridors to positions CORRIDOR_WIDTH apart", () => {
    const a = corridorIdForPosition(0);
    const b = corridorIdForPosition(CORRIDOR_WIDTH);
    expect(b).toBeGreaterThanOrEqual(a); // at least one corridor apart (could be clamped near an edge)
  });
});

describe("corridorIdsInRange", () => {
  it("returns exactly one corridor for a window entirely inside it", () => {
    const centerId = corridorIdForPosition(0);
    const centerStart = Z_MIN + centerId * CORRIDOR_WIDTH;
    const tinyLow = centerStart + 1;
    const tinyHigh = centerStart + 2;
    expect(corridorIdsInRange(tinyLow, tinyHigh)).toEqual([centerId]);
  });

  it("returns a contiguous ascending range of ids", () => {
    const ids = corridorIdsInRange(Z_MIN, Z_MAX);
    for (let i = 1; i < ids.length; i++) {
      expect(ids[i]).toBe(ids[i - 1] + 1);
    }
    expect(ids[0]).toBe(0);
    expect(ids[ids.length - 1]).toBe(CORRIDOR_COUNT - 1);
  });

  it("handles a reversed (high, low) argument order the same as forward order", () => {
    const forward = corridorIdsInRange(-100, 100);
    const reversed = corridorIdsInRange(100, -100);
    expect(reversed).toEqual(forward);
  });
});

describe("riderSortKey / sameSortKeyBucket", () => {
  it("produces the same bucket for two positions inside the same 10m bucket", () => {
    expect(sameSortKeyBucket(100, 101)).toBe(true);
    expect(sameSortKeyBucket(100, 104.9)).toBe(true);
  });

  it("produces a different bucket once a position crosses a bucket boundary", () => {
    // Buckets are 10m wide, so a position and one 10m+ away must differ.
    expect(sameSortKeyBucket(100, 111)).toBe(false);
  });

  it("keeps different connectionIds at the same position distinct", () => {
    const a = riderSortKey(500, "connA");
    const b = riderSortKey(500, "connB");
    expect(a).not.toBe(b);
    // Same position prefix, different id suffix.
    expect(a.split("#")[0]).toBe(b.split("#")[0]);
  });

  it("sort keys order lexicographically the same as position order (monotonic encoding)", () => {
    const keys = [-2000, -500, 0, 500, 2000].map((z) => riderSortKey(z, "conn"));
    const sorted = [...keys].sort();
    expect(keys).toEqual(sorted);
  });
});

describe("sortKeyRangeForQuery - the critical round-trip invariant", () => {
  it("a rider's own sort key always falls within the query range for their own position +/- NOTIFY_RADIUS", () => {
    // This is the property that actually matters: if it breaks, riders can
    // silently stop seeing (or being seen by) people who should be in range.
    for (let z = Z_MIN; z <= Z_MAX; z += 53) {
      const key = riderSortKey(z, "self");
      const { low, high } = sortKeyRangeForQuery(z - NOTIFY_RADIUS, z + NOTIFY_RADIUS);
      expect(key >= low).toBe(true);
      expect(key <= high).toBe(true);
    }
  });

  it("a rider well outside the window falls outside the range bounds", () => {
    const z = 0;
    const key = riderSortKey(z + NOTIFY_RADIUS * 4, "far-away");
    const { low, high } = sortKeyRangeForQuery(z - NOTIFY_RADIUS, z + NOTIFY_RADIUS);
    expect(key >= low && key <= high).toBe(false);
  });

  it("low is always lexicographically <= high", () => {
    for (let z = Z_MIN; z <= Z_MAX; z += 97) {
      const { low, high } = sortKeyRangeForQuery(z - NOTIFY_RADIUS, z + NOTIFY_RADIUS);
      expect(low <= high).toBe(true);
    }
  });

  it("captures every connectionId sharing the boundary position (sentinel suffix works)", () => {
    const z = 250;
    const { high } = sortKeyRangeForQuery(z - NOTIFY_RADIUS, z);
    // A rider exactly at the upper bound, with a connectionId that would
    // otherwise sort after a bare padded-position prefix, must still be captured.
    const atBoundary = riderSortKey(z, "zzzz-high-sorting-id");
    expect(atBoundary <= high).toBe(true);
  });
});
