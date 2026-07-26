// "Public terminal" style ghost avatars: translucent, visible from about the
// waist up only, no legs. Walking positions are exponentially smoothed toward
// the latest realtime update each frame, so movement reads as continuous even
// though updates only arrive every ~150ms over the wire.

import type * as THREE from "three";
import type { PresenceRow } from "./presence";

const SMOOTH_RATE = 10; // higher = snappier convergence toward the latest target

function lerpAngle(a: number, b: number, t: number): number {
  let diff = ((b - a + Math.PI) % (Math.PI * 2)) - Math.PI;
  if (diff < -Math.PI) diff += Math.PI * 2;
  return a + diff * t;
}

export const WAIST_HEIGHT = 0.85;
const TORSO_HEIGHT = 0.85;
export const GHOST_HEAD_Y = WAIST_HEIGHT + TORSO_HEIGHT + 0.28;
const HEAD_RADIUS = 0.17;
// Ground (y=0, where feet would be) to the top of the head sphere - the
// reference "how tall is a person here" unit for other parts of the scene
// (e.g. the plaza's uploaded-object scale target) to size themselves against.
export const AVATAR_HEIGHT = GHOST_HEAD_Y + HEAD_RADIUS;

const VERTEX_SHADER = `
  varying float vY;
  void main() {
    vY = position.y;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const FRAGMENT_SHADER = `
  uniform vec3 uColor;
  uniform float uOpacity;
  uniform float uFadeHeight;
  varying float vY;
  void main() {
    float a = smoothstep(0.0, uFadeHeight, vY) * uOpacity;
    gl_FragColor = vec4(uColor, a);
  }
`;

export interface GhostAssets {
  torsoGeo: THREE.BufferGeometry;
  headGeo: THREE.BufferGeometry;
  torsoMat: THREE.ShaderMaterial;
  headMat: THREE.MeshBasicMaterial;
}

export function createGhostAssets(T: typeof THREE): GhostAssets {
  const torsoGeo = new T.BoxGeometry(0.46, TORSO_HEIGHT, 0.28);
  torsoGeo.translate(0, TORSO_HEIGHT / 2, 0); // local y 0..TORSO_HEIGHT (0 = waist)
  const headGeo = new T.SphereGeometry(HEAD_RADIUS, 12, 10);

  const torsoMat = new T.ShaderMaterial({
    uniforms: {
      uColor: { value: new T.Color(0x8fe3ff) },
      uOpacity: { value: 0.5 },
      uFadeHeight: { value: TORSO_HEIGHT * 0.45 },
    },
    vertexShader: VERTEX_SHADER,
    fragmentShader: FRAGMENT_SHADER,
    transparent: true,
    depthWrite: false,
    side: T.DoubleSide,
  });

  const headMat = new T.MeshBasicMaterial({
    color: 0xbfe9ff,
    transparent: true,
    opacity: 0.55,
    depthWrite: false,
  });

  return { torsoGeo, headGeo, torsoMat, headMat };
}

export function disposeGhostAssets(assets: GhostAssets) {
  assets.torsoGeo.dispose();
  assets.headGeo.dispose();
  assets.torsoMat.dispose();
  assets.headMat.dispose();
}

/** Disposes each avatar's per-visitor nameplate texture/material (torso/head reuse shared assets, disposed above). */
export function disposeGhostAvatars(meshMap: Map<string, GhostAvatar>) {
  for (const avatar of meshMap.values()) disposeNameplate(avatar.nameplate);
}

export const NAMEPLATE_Y_OFFSET = 0.32;

// A billboard sprite (always faces the camera) showing a visitor's IP-styled
// nameplate above their ghost avatar - see party/presence.ts for how geoTag
// is derived (real coarse-geolocation octets + a codename standing in for
// the digits never sent to other clients).
function createNameplateSprite(T: typeof THREE, geoTag: string): THREE.Sprite {
  const canvas = document.createElement("canvas");
  canvas.width = 320;
  canvas.height = 48;
  const ctx = canvas.getContext("2d")!;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";

  // Shrink the font until the tag actually fits the canvas width (with
  // padding) instead of letting long tags run off the edge and get clipped.
  const maxTextWidth = canvas.width - 24;
  let fontSize = 22;
  ctx.font = `${fontSize}px monospace`;
  while (fontSize > 10 && ctx.measureText(geoTag).width > maxTextWidth) {
    fontSize -= 1;
    ctx.font = `${fontSize}px monospace`;
  }

  ctx.fillStyle = "rgba(143,227,255,0.9)";
  ctx.shadowColor = "rgba(0,255,242,0.8)";
  ctx.shadowBlur = 6;
  ctx.fillText(geoTag, canvas.width / 2, canvas.height / 2);

  const texture = new T.CanvasTexture(canvas);
  const material = new T.SpriteMaterial({ map: texture, transparent: true, depthWrite: false });
  const sprite = new T.Sprite(material);
  sprite.scale.set(1.0, 0.15, 1);
  return sprite;
}

export interface GhostAvatar {
  torso: THREE.Mesh;
  head: THREE.Mesh;
  nameplate: THREE.Sprite;
}

function createGhostAvatar(T: typeof THREE, assets: GhostAssets, geoTag: string): GhostAvatar {
  const torso = new T.Mesh(assets.torsoGeo, assets.torsoMat);
  const head = new T.Mesh(assets.headGeo, assets.headMat);
  const nameplate = createNameplateSprite(T, geoTag);
  return { torso, head, nameplate };
}

function disposeNameplate(sprite: THREE.Sprite) {
  sprite.material.map?.dispose();
  sprite.material.dispose();
}

// Ghost meshes are cheap to create (no network fetch, just primitive
// geometry), so unlike the building embeds this only needs enough lead time
// to cover position-update latency (~150ms, see file header), not asset load
// time. Buffer beyond the fog's visibility distance (~100m, see TheStreet.tsx)
// scaled by speed so a fast-moving train rider still gets covered - a fixed
// buffer sized for walking would be consumed in a fraction of a second at
// train speed (140 u/s). Unload distance adds hysteresis so a ghost sitting
// right at the boundary doesn't thrash create/dispose every frame.
const GHOST_RENDER_DISTANCE = 100;
const GHOST_LOAD_LEAD_SECONDS = 1;
const GHOST_UNLOAD_HYSTERESIS = 30;

/**
 * Reconciles the ghost mesh pool against the latest presence snapshot.
 * Positions/shows 'walking' riders directly; 'train' riders are left in the
 * map (visible) but their transform is owned per-frame by train.ts instead.
 * Rows farther than the speed-scaled load distance from the camera are
 * skipped entirely (no mesh created); existing avatars that fall outside the
 * (larger, hysteresis-padded) unload distance are disposed even if their row
 * is still present in `rows`.
 */
export function updateGhosts(
  T: typeof THREE,
  group: THREE.Group,
  assets: GhostAssets,
  meshMap: Map<string, GhostAvatar>,
  rows: PresenceRow[],
  delta: number,
  cameraX: number,
  cameraZ: number,
  speed: number
) {
  const loadDistance = GHOST_RENDER_DISTANCE + speed * GHOST_LOAD_LEAD_SECONDS;
  const unloadDistance = loadDistance + GHOST_UNLOAD_HYSTERESIS;
  const distanceTo = (row: PresenceRow) => Math.hypot(row.x - cameraX, row.z - cameraZ);

  const rowById = new Map(rows.map((r) => [r.sessionId, r]));
  for (const [id, avatar] of meshMap) {
    const row = rowById.get(id);
    if (!row || distanceTo(row) > unloadDistance) {
      group.remove(avatar.torso, avatar.head, avatar.nameplate);
      disposeNameplate(avatar.nameplate);
      meshMap.delete(id);
    }
  }

  const t = 1 - Math.exp(-SMOOTH_RATE * delta);
  for (const row of rows) {
    let avatar = meshMap.get(row.sessionId);
    if (!avatar && distanceTo(row) > loadDistance) continue;
    let isNew = false;
    if (!avatar) {
      avatar = createGhostAvatar(T, assets, row.geoTag);
      group.add(avatar.torso, avatar.head, avatar.nameplate);
      meshMap.set(row.sessionId, avatar);
      isNew = true;
    }
    avatar.torso.visible = true;
    avatar.head.visible = true;
    avatar.nameplate.visible = true;
    if (row.state === "walking") {
      if (isNew) {
        // Snap on first sight instead of easing in from the origin.
        avatar.torso.position.set(row.x, WAIST_HEIGHT, row.z);
        avatar.head.position.set(row.x, GHOST_HEAD_Y, row.z);
        avatar.torso.rotation.y = row.yaw;
      } else {
        avatar.torso.position.x += (row.x - avatar.torso.position.x) * t;
        avatar.torso.position.z += (row.z - avatar.torso.position.z) * t;
        avatar.torso.position.y = WAIST_HEIGHT;
        avatar.head.position.x = avatar.torso.position.x;
        avatar.head.position.z = avatar.torso.position.z;
        avatar.head.position.y = GHOST_HEAD_Y;
        avatar.torso.rotation.y = lerpAngle(avatar.torso.rotation.y, row.yaw, t);
      }
      avatar.nameplate.position.set(avatar.head.position.x, GHOST_HEAD_Y + NAMEPLATE_Y_OFFSET, avatar.head.position.z);
    }
    // 'train' riders: torso/head position is overwritten every frame by
    // train.ts - the nameplate is repositioned to match there too.
  }
}
