import type { StreetContentEntry } from "@/lib/streetContent";

export const STREET_HALF_WIDTH = 14;

// Every content building is the exact same size, with a square street-facing
// front face (height == depth, since depth is that face's world-space width -
// see faceSpanFor). No auto-scroll, no content-driven variety - what's on
// the page is cropped to whatever fits, except /portfolios which scrolls
// itself independently (app/portfolios/page.tsx), unrelated to this.
export const BUILDING_FACE_SIZE = 75; // height and depth (front face is square)
export const BUILDING_WIDTH = 22; // world-X extent, into the block

/**
 * The minimal shape every face-math helper below actually needs: a box's
 * world center + extents. Shared by content buildings (this file's
 * `Building`) and the wireframe filler buildings
 * (snowCrashCity/fillerBuildings.ts's `FillerBuilding`) - both can paste
 * images onto their walls via the exact same UV/placement math, without
 * either type needing to carry the other's manifest-only fields.
 */
export interface Box3D {
  x: number;
  y: number;
  z: number;
  width: number;
  height: number;
  depth: number;
}

export interface Building extends Box3D {
  color: number;
  side: number;
  title: string;
  path: string;
  kind: "internal" | "external";
  // Slot is reserved (world position/ID stay stable) but nothing should be
  // rendered for it - see the comment on its lib/streetContent.ts entry.
  disabled: boolean;
}

// Deterministic pseudo-random in [0,1) from an integer - no RNG object to thread
// through, so building generation is a pure function of the content manifest.
function hashUnit(i: number): number {
  const x = Math.sin(i * 12.9898 + 78.233) * 43758.5453;
  return x - Math.floor(x);
}

/**
 * One building per manifest entry, paired two-per-slot (one on each side of the
 * street), packed at a fixed close spacing and centered on the track (z=0) - a
 * compact "downtown" like the original iteration's density, rather than
 * stretched thin across the full multi-mile track. No filler/empty buildings -
 * every building here corresponds to a real page or external link.
 */
// Fixed z-distance between consecutive same-side building slots. Must clear
// BUILDING_FACE_SIZE (75) plus its z-jitter to avoid overlap - 100 leaves the
// same relative margin the original 200/150 ratio did, just squished down
// with the smaller building size, so downtown reads tighter/denser overall.
export const STREET_SLOT_SPACING = 100;

/** Distance (world units) between consecutive z-slots - shared with virtualization/load-distance tuning. */
export function getStreetSlotSpacing(): number {
  return STREET_SLOT_SPACING;
}

export function generateBuildings(manifest: StreetContentEntry[]): Building[] {
  const numSlots = Math.ceil(manifest.length / 2);
  const spacing = STREET_SLOT_SPACING;

  return manifest.map((entry, i) => {
    const slotIndex = Math.floor(i / 2);
    const side = i % 2 === 0 ? 1 : -1;
    const hz = hashUnit(i * 5 + 11);
    const hs = hashUnit(i * 7 + 23);

    const depth = BUILDING_FACE_SIZE; // world-Z extent -> the street face's width
    const width = BUILDING_WIDTH; // world-X extent, into the block
    const height = BUILDING_FACE_SIZE;

    const z = numSlots > 1 ? (slotIndex - (numSlots - 1) / 2) * spacing + (hz - 0.5) * spacing * 0.15 : 0;
    const setback = STREET_HALF_WIDTH + width / 2 + hs * 8;
    const x = side * setback;

    return {
      x,
      y: height / 2,
      z,
      width,
      height,
      depth,
      color: entry.color,
      side,
      title: entry.title,
      path: entry.path,
      kind: entry.kind,
      disabled: entry.disabled ?? false,
    };
  });
}

// Box face indices as they appear in a merged BufferGeometry (2 triangles per face,
// in three.js BoxGeometry's fixed build order: +x,-x,+y,-y,+z,-z).
export const FACE_PX = 0;
export const FACE_NX = 1;
export const FACE_PZ = 4;
export const FACE_NZ = 5;
export const SIDE_FACES = [FACE_PX, FACE_NX, FACE_PZ, FACE_NZ];

// Stable building identifier for DB storage, derived from the building's own
// deterministic manifest-driven coordinates (not array index, which is fragile to
// generation-order changes). ACCEPTED RISK: this ID is only stable as long as
// lib/streetContent.ts's STREET_CONTENT order doesn't change - appending new
// entries at the end is safe, reordering/removing existing ones is not (it
// would silently reassign previously-placed images to the wrong building).
export function getBuildingId(b: Building): string {
  return `${Math.round(b.x * 100)}_${Math.round(b.z * 100)}`;
}

/** The single face that faces the street - reserved for the real page embed / signage. */
export function getStreetFace(b: Building): number {
  return b.side > 0 ? FACE_NX : FACE_PX;
}

/** World-space hit point -> normalized face-local (u,v), u=left..right, v=0 (street level)..1 (roofline). */
export function worldPointToFaceUV(b: Box3D, boxFace: number, point: { x: number; y: number; z: number }): { u: number; v: number } {
  let u: number;
  if (boxFace === FACE_NX) {
    u = 1 - (point.z - (b.z - b.depth / 2)) / b.depth;
  } else if (boxFace === FACE_PX) {
    u = (point.z - (b.z - b.depth / 2)) / b.depth;
  } else if (boxFace === FACE_PZ) {
    u = 1 - (point.x - (b.x - b.width / 2)) / b.width;
  } else {
    u = (point.x - (b.x - b.width / 2)) / b.width;
  }
  const v = (point.y - (b.y - b.height / 2)) / b.height;
  return { u: Math.min(0.999, Math.max(0, u)), v: Math.min(0.999, Math.max(0, v)) };
}

/** Inverse of worldPointToFaceUV, for placing an image mesh: rect (u,v,width,height) -> world center position + Y rotation. */
export function faceUVRectToWorld(
  b: Box3D,
  boxFace: number,
  u: number,
  v: number,
  width: number,
  height: number
): { position: { x: number; y: number; z: number }; rotationY: number } {
  const cu = u + width / 2;
  const cv = v + height / 2;
  const y = b.y - b.height / 2 + cv * b.height;
  const normalOffset = 0.04;
  let x: number, z: number, rotationY: number;
  if (boxFace === FACE_NX) {
    z = b.z - b.depth / 2 + (1 - cu) * b.depth;
    x = b.x - b.width / 2 - normalOffset;
    rotationY = -Math.PI / 2;
  } else if (boxFace === FACE_PX) {
    z = b.z - b.depth / 2 + cu * b.depth;
    x = b.x + b.width / 2 + normalOffset;
    rotationY = Math.PI / 2;
  } else if (boxFace === FACE_PZ) {
    x = b.x - b.width / 2 + (1 - cu) * b.width;
    z = b.z + b.depth / 2 + normalOffset;
    rotationY = 0;
  } else {
    x = b.x - b.width / 2 + cu * b.width;
    z = b.z - b.depth / 2 - normalOffset;
    rotationY = Math.PI;
  }
  return { position: { x, y, z }, rotationY };
}

/** Face span (world units) for a given box face - matches the u-axis convention above. */
export function faceSpanFor(b: Box3D, boxFace: number): number {
  return boxFace === FACE_PZ || boxFace === FACE_NZ ? b.width : b.depth;
}
