import type { FillerBuilding } from "./fillerBuildings";

// Scene dressing for THE STREET: the wireframe filler skyline (dark solid +
// neon wireframe edges), plus occasional Matrix-style falling code on the
// horizon. The filler building *list* is pure data generated separately
// (fillerBuildings.ts's generateFillerBuildings, safe to call server-side
// too) - this file only turns that list into THREE geometry, and exposes
// the merged solid mesh so TheStreet.tsx can raycast against it: filler
// buildings are the paste-an-image targets (see isFillerUploadEligibleFace).

type ThreeModule = typeof import("three");

// --- Filler buildings -------------------------------------------------------

/**
 * Dark-solid-body + neon-wireframe-edge mesh built from a pre-generated
 * FillerBuilding[] (see fillerBuildings.ts). Built in the same array order
 * as `fillerBuildings`, one BoxGeometry per entry, so the merged solid
 * mesh's raycast faceIndex maps back to `fillerBuildings[buildingIndex]`
 * the exact same way content buildings' buildingsMesh does (faceIndex/12 -
 * see TheStreet.tsx's click handler).
 */
export function createStreetFiller(
  THREE: ThreeModule,
  BufferGeometryUtils: typeof import("three/examples/jsm/utils/BufferGeometryUtils.js"),
  fillerBuildings: FillerBuilding[]
) {
  const solidGeoms: InstanceType<ThreeModule["BoxGeometry"]>[] = [];
  const edgeGeoms: InstanceType<ThreeModule["EdgesGeometry"]>[] = [];
  const tmpColor = new THREE.Color();

  for (const fb of fillerBuildings) {
    const solidGeo = new THREE.BoxGeometry(fb.width, fb.height, fb.depth);
    solidGeo.translate(fb.x, fb.y, fb.z);
    solidGeoms.push(solidGeo);

    const edgesGeo = new THREE.EdgesGeometry(new THREE.BoxGeometry(fb.width, fb.height, fb.depth));
    edgesGeo.translate(fb.x, fb.y, fb.z);
    const count = edgesGeo.attributes.position.count;
    const colors = new Float32Array(count * 3);
    tmpColor.set(fb.color);
    for (let i = 0; i < count; i++) {
      colors[i * 3] = tmpColor.r;
      colors[i * 3 + 1] = tmpColor.g;
      colors[i * 3 + 2] = tmpColor.b;
    }
    edgesGeo.setAttribute("color", new THREE.BufferAttribute(colors, 3));
    edgeGeoms.push(edgesGeo);
  }

  const mergedSolid = solidGeoms.length ? BufferGeometryUtils.mergeGeometries(solidGeoms) : new THREE.BufferGeometry();
  const mergedEdges = edgeGeoms.length ? BufferGeometryUtils.mergeGeometries(edgeGeoms) : new THREE.BufferGeometry();
  const solidMesh = new THREE.Mesh(mergedSolid, new THREE.MeshBasicMaterial({ color: 0x030014 }));
  const edgesMesh = new THREE.LineSegments(mergedEdges, new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.9 }));
  const group = new THREE.Group();
  group.add(solidMesh, edgesMesh);

  return {
    group,
    solidMesh, // exposed for raycasting - see TheStreet.tsx's click handler
    dispose: () => {
      mergedSolid.dispose();
      mergedEdges.dispose();
    },
  };
}

// --- Matrix rain -----------------------------------------------------------

const MATRIX_CHARS = "アイウエオカキクケコサシスセソタチツテト0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ";

function makeMatrixCanvas(): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.width = 64;
  canvas.height = 512;
  const ctx = canvas.getContext("2d")!;
  ctx.clearRect(0, 0, 64, 512);
  ctx.font = "28px monospace";
  ctx.textAlign = "center";
  const rows = 18;
  for (let row = 0; row < rows; row++) {
    const y = row * 28 + 20;
    const fade = row / rows;
    const alpha = Math.max(0, 1 - fade);
    ctx.fillStyle = `rgba(120,255,150,${alpha.toFixed(2)})`;
    ctx.fillText(MATRIX_CHARS[Math.floor(Math.random() * MATRIX_CHARS.length)], 32, y);
  }
  return canvas;
}

/**
 * A ring of vertical "curtain" planes on the horizon, each a canvas texture
 * of falling green code. They cascade continuously (texture offset scroll)
 * but fade in/out on a staggered timer so the effect reads as occasional,
 * not a constant wall of text.
 */
export function createMatrixRain(THREE: ThreeModule) {
  const group = new THREE.Group();
  const COUNT = 14;
  const RADIUS = 850;
  const planes: {
    material: InstanceType<ThreeModule["MeshBasicMaterial"]>;
    texture: InstanceType<ThreeModule["CanvasTexture"]>;
    geometry: InstanceType<ThreeModule["PlaneGeometry"]>;
    phase: number;
    period: number;
  }[] = [];

  for (let i = 0; i < COUNT; i++) {
    const angle = (i / COUNT) * Math.PI * 2;
    const texture = new THREE.CanvasTexture(makeMatrixCanvas());
    texture.wrapT = THREE.RepeatWrapping;
    const material = new THREE.MeshBasicMaterial({
      map: texture,
      transparent: true,
      opacity: 0,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    const geometry = new THREE.PlaneGeometry(60, 260);
    const mesh = new THREE.Mesh(geometry, material);
    mesh.position.set(Math.cos(angle) * RADIUS, 140, Math.sin(angle) * RADIUS);
    mesh.lookAt(0, 140, 0);
    group.add(mesh);
    planes.push({ material, texture, geometry, phase: Math.random() * 40, period: 25 + Math.random() * 20 });
  }

  let elapsed = 0;
  const update = (delta: number) => {
    elapsed += delta;
    for (const p of planes) {
      p.texture.offset.y = (p.texture.offset.y + delta * 0.15) % 1;
      const t = (elapsed + p.phase) % p.period;
      const visibleWindow = 8;
      let opacity = 0;
      if (t < visibleWindow) {
        const half = visibleWindow / 2;
        opacity = t < half ? t / half : (visibleWindow - t) / half;
      }
      p.material.opacity = Math.max(0, Math.min(1, opacity)) * 0.55;
    }
  };

  const dispose = () => {
    for (const p of planes) {
      p.geometry.dispose();
      p.material.dispose();
      p.texture.dispose();
    }
  };

  return { group, update, dispose };
}
