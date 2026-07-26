import { describe, it, expect } from "vitest";
import { clamp, clampX, clampZ, X_MIN, X_MAX } from "../../lib/streetPresence/clamp";
import { Z_MIN, Z_MAX } from "../../lib/streetPresence/corridor";

describe("clamp", () => {
  it("passes values already within range through unchanged", () => {
    expect(clamp(5, 0, 10)).toBe(5);
  });
  it("clamps to the min/max at the boundaries", () => {
    expect(clamp(-5, 0, 10)).toBe(0);
    expect(clamp(15, 0, 10)).toBe(10);
  });
});

describe("clampX - covers the full plaza width, not the old PartyKit clamp", () => {
  it("allows the true widest visitable extent (PLAZA_HALF_WIDTH=140)", () => {
    expect(clampX(140)).toBe(140);
    expect(clampX(-140)).toBe(-140);
  });
  it("clamps beyond the plaza bounds", () => {
    expect(clampX(500)).toBe(X_MAX);
    expect(clampX(-500)).toBe(X_MIN);
  });
});

describe("clampZ - covers the true plaza extent (PLAZA_MAX_Z), not the old tighter clamp", () => {
  it("allows the full track+plaza range", () => {
    expect(clampZ(Z_MAX)).toBe(Z_MAX);
    expect(clampZ(Z_MIN)).toBe(Z_MIN);
  });
  it("clamps beyond range", () => {
    expect(clampZ(Z_MAX + 1000)).toBe(Z_MAX);
    expect(clampZ(Z_MIN - 1000)).toBe(Z_MIN);
  });
});
