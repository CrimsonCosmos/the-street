import type * as THREE from "three";
import { faceUVRectToWorld, FACE_PZ, FACE_NZ, type Box3D } from "./buildings";
import type { BuildingImageRow } from "./buildingImages";

// Box3D, not Building: a placed image's owning "building" may be a content
// building (historical images from before uploads moved to filler
// buildings) or a filler building (today's upload target) - both are
// Box3D-shaped, and that's all the placement math below needs.
export function createCityImageMesh(
  T: typeof THREE,
  loader: InstanceType<typeof THREE.TextureLoader>,
  building: Box3D,
  row: BuildingImageRow
): THREE.Mesh {
  const boxFace = row.face;
  const { position, rotationY } = faceUVRectToWorld(building, boxFace, row.u, row.v, row.width, row.height);
  const faceSpan = boxFace === FACE_PZ || boxFace === FACE_NZ ? building.width : building.depth;
  const worldWidth = Math.max(0.1, row.width * faceSpan);
  const worldHeight = Math.max(0.1, row.height * building.height);

  const texture = loader.load(row.imageUrl);
  texture.colorSpace = T.SRGBColorSpace;
  const material = new T.MeshBasicMaterial({ map: texture, transparent: true, side: T.DoubleSide });
  const mesh = new T.Mesh(new T.PlaneGeometry(worldWidth, worldHeight), material);
  mesh.position.set(position.x, position.y, position.z);
  mesh.rotation.y = rotationY;
  return mesh;
}

export function disposeCityImageMesh(mesh: THREE.Mesh) {
  mesh.geometry.dispose();
  const mat = mesh.material as InstanceType<typeof THREE.MeshBasicMaterial>;
  mat.map?.dispose();
  mat.dispose();
}

/** Adds meshes for new rows, removes meshes whose row is gone (the only way that happens is an admin deletion). */
export function reconcileCityImageMeshes(
  T: typeof THREE,
  loader: InstanceType<typeof THREE.TextureLoader>,
  group: THREE.Group,
  buildingsById: Map<string, Box3D>,
  meshMap: Map<number, THREE.Mesh>,
  rows: BuildingImageRow[]
) {
  const seen = new Set(rows.map((r) => r.id));
  for (const [id, mesh] of meshMap) {
    if (!seen.has(id)) {
      group.remove(mesh);
      disposeCityImageMesh(mesh);
      meshMap.delete(id);
    }
  }
  for (const row of rows) {
    if (meshMap.has(row.id)) continue;
    const building = buildingsById.get(row.buildingId);
    if (!building) continue;
    const mesh = createCityImageMesh(T, loader, building, row);
    group.add(mesh);
    meshMap.set(row.id, mesh);
  }
}
