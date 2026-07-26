// The plaza: a perpendicular spur past the far end of THE STREET where
// visitors can upload their own .glb models, auto-placed on a grid of
// pedestals. Rendering arbitrary glTF is safe (declarative geometry/material
// data, no embedded script execution) - the real risks (bad files, abuse
// volume) are handled at upload time (magic-byte check, size cap, rate limit).

import type * as THREE from "three";
import type { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import type { Street3DObjectRow } from "@/lib/street3DObjects";
import { AVATAR_HEIGHT } from "./ghosts";

export async function fetchStreet3DObjects(): Promise<Street3DObjectRow[]> {
  try {
    const res = await fetch("/api/street-objects");
    if (!res.ok) return [];
    const data = await res.json();
    return Array.isArray(data.objects) ? data.objects : [];
  } catch {
    return [];
  }
}

export const PEDESTAL_SPACING = 14;
// Max dimension uploaded objects get scaled to fit - twice a ghost avatar's
// height (see AVATAR_HEIGHT), so every upload reads as "about twice as tall
// as a person" regardless of the source file's original units/scale.
export const PLAZA_TARGET_SIZE = AVATAR_HEIGHT * 2;
export const PEDESTAL_HEIGHT = 1.1;
export const PEDESTAL_RADIUS = 1.4;

// A single row of pedestals extending along X, perpendicular to the train
// track (which runs along Z) - a straight spur branching off to the side,
// not a filled-in grid.
export function pedestalPosition(originX: number, originZ: number, slotIndex: number): { x: number; z: number } {
  return { x: originX + slotIndex * PEDESTAL_SPACING, z: originZ };
}

export function createPedestalMesh(T: typeof THREE, x: number, z: number): THREE.Mesh {
  const geo = new T.CylinderGeometry(PEDESTAL_RADIUS, PEDESTAL_RADIUS * 1.15, PEDESTAL_HEIGHT, 20);
  const mat = new T.MeshBasicMaterial({ color: 0x1a0f33 });
  const mesh = new T.Mesh(geo, mat);
  mesh.position.set(x, PEDESTAL_HEIGHT / 2, z);
  return mesh;
}

export interface PlacedObject {
  root: THREE.Object3D;
  pedestal: THREE.Mesh;
}

/**
 * Loads a .glb onto its assigned pedestal, normalizing scale so every upload
 * (regardless of source units) reads as roughly the same size in the plaza.
 */
export async function loadObjectOntoPedestal(
  T: typeof THREE,
  loader: GLTFLoader,
  group: THREE.Group,
  row: Street3DObjectRow,
  originX: number,
  originZ: number
): Promise<PlacedObject> {
  const { x, z } = pedestalPosition(originX, originZ, row.slotIndex);
  const pedestal = createPedestalMesh(T, x, z);
  group.add(pedestal);

  const gltf = await loader.loadAsync(row.modelUrl);
  const root = gltf.scene;

  const box = new T.Box3().setFromObject(root);
  const size = new T.Vector3();
  box.getSize(size);
  const maxDim = Math.max(size.x, size.y, size.z, 0.001);
  const scale = PLAZA_TARGET_SIZE / maxDim;
  root.scale.setScalar(scale);

  // Re-measure after scaling to sit the object's base flush on the pedestal top.
  const scaledBox = new T.Box3().setFromObject(root);
  const minY = scaledBox.min.y;
  root.position.set(x, PEDESTAL_HEIGHT - minY, z);

  group.add(root);
  return { root, pedestal };
}

export function disposeObject3D(obj: THREE.Object3D) {
  obj.traverse((child) => {
    const mesh = child as THREE.Mesh;
    if (mesh.geometry) mesh.geometry.dispose();
    const material = mesh.material as THREE.Material | THREE.Material[] | undefined;
    if (Array.isArray(material)) material.forEach((m) => m.dispose());
    else material?.dispose();
  });
}

// Loading a .glb is a real network fetch + parse, comparable in cost to
// mounting a building embed - unlike ghosts, this needs real lead time to
// finish before the pedestal comes into view, not just enough to cover
// network jitter. Scale by speed for the same reason as embeds: a visitor
// arriving on foot needs far less runway than one covering ground fast.
// Minimums keep a few neighboring pedestals loaded even standing still.
const PLAZA_LOAD_LEAD_SECONDS = 4;
const PLAZA_UNLOAD_LEAD_SECONDS = 6;
const PLAZA_LOAD_DISTANCE_MIN = PEDESTAL_SPACING * 3;
const PLAZA_UNLOAD_DISTANCE_MIN = PEDESTAL_SPACING * 5;

/**
 * Diffs the current placed-object map against the latest DB rows: loads
 * newly-placed objects within the speed-scaled load distance (async,
 * fire-and-forget per row), and removes any whose row disappeared (admin
 * deletion) or that fell outside the (larger, hysteresis-padded) unload
 * distance - not just ones the DB stopped returning.
 */
export function reconcilePlazaObjects(
  T: typeof THREE,
  loader: GLTFLoader,
  group: THREE.Group,
  meshMap: Map<number, PlacedObject | "loading">,
  rows: Street3DObjectRow[],
  originX: number,
  originZ: number,
  cameraX: number,
  cameraZ: number,
  speed: number
) {
  const loadDistance = Math.max(PLAZA_LOAD_DISTANCE_MIN, speed * PLAZA_LOAD_LEAD_SECONDS);
  const unloadDistance = Math.max(PLAZA_UNLOAD_DISTANCE_MIN, speed * PLAZA_UNLOAD_LEAD_SECONDS);
  const rowById = new Map(rows.map((r) => [r.id, r]));
  const distanceTo = (row: Street3DObjectRow) => {
    const { x, z } = pedestalPosition(originX, originZ, row.slotIndex);
    return Math.hypot(x - cameraX, z - cameraZ);
  };

  for (const [id, entry] of meshMap) {
    const row = rowById.get(id);
    if (entry !== "loading" && (!row || distanceTo(row) > unloadDistance)) {
      group.remove(entry.root, entry.pedestal);
      disposeObject3D(entry.root);
      meshMap.delete(id);
    } else if (!row && entry === "loading") {
      meshMap.delete(id);
    }
  }

  for (const row of rows) {
    if (meshMap.has(row.id) || distanceTo(row) > loadDistance) continue;
    meshMap.set(row.id, "loading");
    loadObjectOntoPedestal(T, loader, group, row, originX, originZ)
      .then((placed) => {
        meshMap.set(row.id, placed);
      })
      .catch((err) => {
        console.error("Failed to load street object", row.id, err);
        meshMap.delete(row.id);
      });
  }
}
