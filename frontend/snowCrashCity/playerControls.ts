// Shared first-person walk/look controls, used by both SnowCrashCity.tsx (the
// multiplayer homepage widget) and StreetDemo.tsx (the full-screen live-page
// street). Plain functions, not React - matches the style of train.ts/ghosts.ts,
// called from inside each component's own effect where the THREE.Camera lives.

import type * as THREE from "three";

export const LOOK_SPEED = 1.6;
export const PITCH_LIMIT = 0.9;
export const MOVE_SPEED = 9;
export const BOARD_THRESHOLD = 1.5;
export const DISMOUNT_COOLDOWN_MS = 1200;
export const JOYSTICK_DISMOUNT_THRESHOLD = 8;

export interface MoveState {
  forward: number;
  back: number;
  left: number;
  right: number;
}

export interface LookState {
  yawLeft: number;
  yawRight: number;
  pitchUp: number;
  pitchDown: number;
}

export interface PadState {
  active: boolean;
  dx: number;
  dy: number;
}

export function isTypingTarget(t: EventTarget | null): boolean {
  const el = t as HTMLElement | null;
  return !!el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.isContentEditable);
}

/** WASD + arrow-key handlers. `onEnterDown` fires once per keydown on Enter (used to board/dismount a ride). */
export function createKeyHandlers(move: MoveState, look: LookState, onEnterDown?: () => void) {
  const onKeyDown = (e: KeyboardEvent) => {
    if (isTypingTarget(e.target)) return;
    if (e.code === "Enter" || e.code === "NumpadEnter") {
      if (!e.repeat) onEnterDown?.();
      return;
    }
    switch (e.code) {
      case "KeyW": move.forward = 1; break;
      case "KeyS": move.back = 1; break;
      case "KeyA": move.left = 1; break;
      case "KeyD": move.right = 1; break;
      case "ArrowLeft": look.yawLeft = 1; e.preventDefault(); break;
      case "ArrowRight": look.yawRight = 1; e.preventDefault(); break;
      case "ArrowUp": look.pitchUp = 1; e.preventDefault(); break;
      case "ArrowDown": look.pitchDown = 1; e.preventDefault(); break;
      default: return;
    }
  };
  const onKeyUp = (e: KeyboardEvent) => {
    switch (e.code) {
      case "KeyW": move.forward = 0; break;
      case "KeyS": move.back = 0; break;
      case "KeyA": move.left = 0; break;
      case "KeyD": move.right = 0; break;
      case "ArrowLeft": look.yawLeft = 0; break;
      case "ArrowRight": look.yawRight = 0; break;
      case "ArrowUp": look.pitchUp = 0; break;
      case "ArrowDown": look.pitchDown = 0; break;
    }
  };
  return { onKeyDown, onKeyUp };
}

/**
 * Applies keyboard + touch look-pad input to the camera and returns the new yaw/pitch
 * for the caller to keep in its own closure.
 *
 * Sets `camera.rotation.order = "YXZ"` every call. Three.js's default Euler order is
 * "XYZ", which decouples pitch from a non-zero yaw - e.g. turn 90 degrees, then press
 * "look up", and the view doesn't tilt up at all (verified: at yaw=90deg the resulting
 * look direction has zero vertical component under "XYZ"). "YXZ" applies yaw first,
 * then pitch relative to the new heading, matching how turning your head actually works.
 */
export function updateLook(
  camera: THREE.Camera,
  yaw: number,
  pitch: number,
  look: LookState,
  lookPad: PadState,
  delta: number
): { yaw: number; pitch: number } {
  yaw += (look.yawLeft - look.yawRight) * LOOK_SPEED * delta;
  pitch += (look.pitchUp - look.pitchDown) * LOOK_SPEED * delta;
  if (lookPad.active) {
    yaw -= (lookPad.dx / 60) * LOOK_SPEED * delta * 4;
    pitch += (lookPad.dy / 60) * LOOK_SPEED * delta * 4;
  }
  pitch = Math.max(-PITCH_LIMIT, Math.min(PITCH_LIMIT, pitch));
  camera.rotation.order = "YXZ";
  camera.rotation.y = yaw;
  camera.rotation.x = pitch;
  return { yaw, pitch };
}

export function computeWalkVector(move: MoveState, moveJoystick: PadState): { fwd: number; strafe: number } {
  let fwd = move.forward - move.back;
  let strafe = move.right - move.left;
  if (moveJoystick.active) {
    fwd += -moveJoystick.dy / 40;
    strafe += moveJoystick.dx / 40;
  }
  fwd = Math.max(-1, Math.min(1, fwd));
  strafe = Math.max(-1, Math.min(1, strafe));
  return { fwd, strafe };
}

export function applyWalkMovement(
  T: typeof THREE,
  camera: THREE.Camera,
  yaw: number,
  fwd: number,
  strafe: number,
  delta: number,
  moveSpeed: number = MOVE_SPEED
): void {
  if (fwd === 0 && strafe === 0) return;
  const forwardVec = new T.Vector3(-Math.sin(yaw), 0, -Math.cos(yaw));
  const rightVec = new T.Vector3(Math.cos(yaw), 0, -Math.sin(yaw));
  camera.position.addScaledVector(forwardVec, fwd * moveSpeed * delta);
  camera.position.addScaledVector(rightVec, strafe * moveSpeed * delta);
}

export function shouldDismountFromJoystick(moveJoystick: PadState): boolean {
  return moveJoystick.active && (Math.abs(moveJoystick.dx) > JOYSTICK_DISMOUNT_THRESHOLD || Math.abs(moveJoystick.dy) > JOYSTICK_DISMOUNT_THRESHOLD);
}
