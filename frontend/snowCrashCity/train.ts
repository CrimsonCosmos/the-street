// The train's position is a pure, stateless function of wall-clock time, so
// every client (and every car's trailing offset along that same curve) stays
// perfectly in sync with no server round-trip and no drift to correct for.

import type * as THREE from "three";
import { WAIST_HEIGHT, GHOST_HEAD_Y, NAMEPLATE_Y_OFFSET, type GhostAvatar } from "./ghosts";

export const TRAIN_SPEED_DEFAULT = 140; // m/s - "very fast", Snow Crash style
export const CAR_SPACING = 6;
const CAR_WIDTH = 2.4;
const CAR_LENGTH = 4;

/** Triangle-wave ping-pong along [-trackHalfLength, trackHalfLength]. */
export function getTrainPosition(t: number, trackHalfLength: number, speed: number): number {
  const L = 2 * trackHalfLength;
  const period = (2 * L) / speed;
  let tm = t % period;
  if (tm < 0) tm += period;
  const raw = tm * speed;
  const m = raw % (2 * L);
  return m < L ? -trackHalfLength + m : trackHalfLength - (m - L);
}

export interface RiderSlot {
  sessionId: string;
  boardedAtMs: number;
}

interface Car {
  mesh: THREE.LineSegments;
  displaySlot: number;
}

export interface TrainSystem {
  group: THREE.Group;
  carGeo: THREE.BufferGeometry;
  engineMat: THREE.LineBasicMaterial;
  carMat: THREE.LineBasicMaterial;
  engine: THREE.LineSegments;
  cars: Map<string, Car>;
}

export function createTrainSystem(T: typeof THREE): TrainSystem {
  const carGeo = new T.EdgesGeometry(new T.BoxGeometry(CAR_WIDTH, WAIST_HEIGHT, CAR_LENGTH));
  carGeo.translate(0, WAIST_HEIGHT / 2, 0);

  const engineMat = new T.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.9 });
  const carMat = new T.LineBasicMaterial({ color: 0x66d9ff, transparent: true, opacity: 0.85 });

  const engine = new T.LineSegments(carGeo, engineMat);
  const group = new T.Group();
  group.add(engine);

  return { group, carGeo, engineMat, carMat, engine, cars: new Map() };
}

export function disposeTrainSystem(sys: TrainSystem) {
  sys.carGeo.dispose();
  sys.engineMat.dispose();
  sys.carMat.dispose();
}

/**
 * Advances the train + its cars one frame. Riders (including the local
 * player, if riding) are passed in as a flat list; ordering by boardedAtMs
 * determines car slot. Each car's displaySlot eases toward its target slot
 * so joins/leaves close the gap smoothly instead of popping.
 */
export function updateTrainSystem(
  T: typeof THREE,
  sys: TrainSystem,
  trackHalfLength: number,
  speed: number,
  delta: number,
  riders: RiderSlot[],
  ghostMeshMap: Map<string, GhostAvatar>
): { headZ: number } {
  const trainT = Date.now() / 1000;
  const headZ = getTrainPosition(trainT, trackHalfLength, speed);
  sys.engine.position.set(0, 0, headZ);

  const sorted = [...riders].sort((a, b) => a.boardedAtMs - b.boardedAtMs);
  const seen = new Set(sorted.map((r) => r.sessionId));

  for (const [id, car] of sys.cars) {
    if (!seen.has(id)) {
      sys.group.remove(car.mesh);
      sys.cars.delete(id);
    }
  }

  const ease = Math.min(1, delta * 2.5);
  sorted.forEach((rider, targetSlot) => {
    let car = sys.cars.get(rider.sessionId);
    if (!car) {
      const mesh = new T.LineSegments(sys.carGeo, sys.carMat);
      sys.group.add(mesh);
      car = { mesh, displaySlot: targetSlot };
      sys.cars.set(rider.sessionId, car);
    }
    car.displaySlot += (targetSlot - car.displaySlot) * ease;
    const carZ = getTrainPosition(trainT - ((car.displaySlot + 1) * CAR_SPACING) / speed, trackHalfLength, speed);
    car.mesh.position.set(0, 0, carZ);

    const ghost = ghostMeshMap.get(rider.sessionId);
    if (ghost) {
      ghost.torso.visible = true;
      ghost.head.visible = true;
      ghost.nameplate.visible = true;
      ghost.torso.position.set(0, WAIST_HEIGHT, carZ);
      ghost.head.position.set(0, GHOST_HEAD_Y, carZ);
      ghost.nameplate.position.set(0, GHOST_HEAD_Y + NAMEPLATE_Y_OFFSET, carZ);
    }
  });

  return { headZ };
}
