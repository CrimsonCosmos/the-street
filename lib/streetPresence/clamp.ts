import { Z_MIN, Z_MAX } from "./corridor";

// The old PartyKit server (party/presence.ts) clamped x to
// STREET_HALF_WIDTH(14)+60=74, tighter than the plaza's actual
// PLAZA_HALF_WIDTH=140 (components/TheStreet.tsx) - visitors browsing the
// far end of the plaza had their reported x silently clipped. Using the true
// widest visitable extent here instead of carrying that bug forward.
export const X_MIN = -140;
export const X_MAX = 140;

export function clamp(n: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, n));
}

export function clampX(x: number): number {
  return clamp(x, X_MIN, X_MAX);
}

export function clampZ(z: number): number {
  return clamp(z, Z_MIN, Z_MAX);
}
