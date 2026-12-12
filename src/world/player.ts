import * as THREE from 'three';
import { SoundEngine } from '../audio/soundEngine';
import {
  getTerrainBiome,
  getTerrainHeight,
  isInFreshSpring,
  PLAYER_SPAWN,
  SPRING_WATER_Y,
  WATER_LEVEL,
} from '../core/islandMath';
import { clamp, lerp } from '../core/noise';
import { computeJoystickSteering } from '../core/touchMath';
import { getOceanWaveHeight } from '../graphics/ocean';
import type { SurfaceType } from '../types';
import type { WallCollider } from './buildingSystem';

export interface CircleCollider {
  x: number;
  z: number;
  radius: number;
}

export interface PlayerUpdateResult {
  moveSpeed: number;
  isSprinting: boolean;
  isGrounded: boolean;
  isInWater: boolean;
  isUnderwater: boolean;
  lookDeltaX: number;
  lookDeltaY: number;
  hitBoundary: boolean;
  surface: SurfaceType;
}

const EYE_HEIGHT = 1.7;
const PLAYER_RADIUS = 0.42;
const WALK_SPEED = 5.4;
const SPRINT_SPEED = 8.4;
const SWIM_SPEED = 3.7;
const SWIM_SPRINT_SPEED = 4.9;
const GRAVITY = 22.0;
const JUMP_SPEED = 7.6;
const BOUNDARY_RADIUS = 76.0;
const MAX_HARD_RADIUS = 79.0;
const LOOK_SENSITIVITY = 0.0021;
const TOUCH_LOOK_SENSITIVITY = 0.0044;
const TOUCH_JOYSTICK_TURN_SPEED = 2.05;
const MAX_STEP_UP = 0.68;

export class PlayerController {
  private readonly camera: THREE.PerspectiveCamera;
  private readonly domElement: HTMLElement;
  private readonly audio: SoundEngine;
  private readonly baseFov: number;

  private readonly position = new THREE.Vector3();
  private readonly eyePosition = new THREE.Vector3();
  private readonly velocity = new THREE.Vector3();
  private readonly keys = new Set<string>();

  private yaw = 0;
  private pitch = 0;
  private roll = 0;
  private enabled = true;
  private touchMode = false;
  private isGrounded = true;

  private pendingLookX = 0;
  private pendingLookY = 0;

  private touchForward = 0;
  private touchRight = 0;
  private touchSprint = false;
  private touchJump = false;

  private bobPhase = 0;
  private bobBlend = 0;
  private stepOffsetY = 0;
  private footstepDistance = 0;

  private readonly onKeyDownBound: (e: KeyboardEvent) => void;
  private readonly onKeyUpBound: (e: KeyboardEvent) => void;
  private readonly onMouseMoveBound: (e: MouseEvent) => void;
  private readonly onWindowBlurBound: () => void;
  private readonly onPointerLockChangeBound: () => void;

  constructor(camera: THREE.PerspectiveCamera, domElement: HTMLElement, audio: SoundEngine) {
    this.camera = camera;
    this.domElement = domElement;
    this.audio = audio;
    this.baseFov = camera.fov || 72;

    this.camera.rotation.order = 'YXZ';

    this.onKeyDownBound = (e: KeyboardEvent) => this.handleKeyDown(e);
    this.onKeyUpBound = (e: KeyboardEvent) => this.handleKeyUp(e);
    this.onMouseMoveBound = (e: MouseEvent) => this.handleMouseMove(e);
    this.onWindowBlurBound = () => this.keys.clear();
    this.onPointerLockChangeBound = () => {
      if (!this.isLocked()) {
        this.keys.clear();
      }
    };

    window.addEventListener('keydown', this.onKeyDownBound);
    window.addEventListener('keyup', this.onKeyUpBound);
    window.addEventListener('blur', this.onWindowBlurBound);
    document.addEventListener('mousemove', this.onMouseMoveBound);
    document.addEventListener('pointerlockchange', this.onPointerLockChangeBound);

    this.resetToSpawn();
  }

  private handleKeyDown(e: KeyboardEvent): void {
    if (!this.enabled) return;
    if (
      e.code === 'Space' ||
      e.code === 'ArrowUp' ||
      e.code === 'ArrowDown' ||
      e.code === 'ArrowLeft' ||
      e.code === 'ArrowRight'
    ) {
      if (this.isLocked()) {
        e.preventDefault();
      }
    }
    this.keys.add(e.code);
  }

  private handleKeyUp(e: KeyboardEvent): void {
    this.keys.delete(e.code);
  }

  private handleMouseMove(e: MouseEvent): void {
    if (!this.enabled || !this.isLocked()) return;

    const dx = clamp(e.movementX || 0, -240, 240);
    const dy = clamp(e.movementY || 0, -240, 240);

    this.pendingLookX += dx;
    this.pendingLookY += dy;

    this.yaw -= dx * LOOK_SENSITIVITY;
    this.pitch = clamp(this.pitch - dy * LOOK_SENSITIVITY, -Math.PI * 0.47, Math.PI * 0.47);
  }

  lock(): void {
    if (!this.enabled || this.touchMode) return;
    if (typeof this.domElement.requestPointerLock !== 'function') return;
    try {
      const maybePromise = this.domElement.requestPointerLock() as unknown;
      Promise.resolve(maybePromise).catch(() => {});
    } catch {
      // Ignore synchronous pointer lock rejections
    }
  }

  unlock(): void {
    if (document.pointerLockElement === this.domElement) {
      document.exitPointerLock();
    }
  }

  isLocked(): boolean {
    return document.pointerLockElement === this.domElement;
  }

  setTouchMode(active: boolean): void {
    this.touchMode = active;
    if (active) {
      this.unlock();
    } else {
      this.resetTouchInput();
    }
  }

  isTouchMode(): boolean {
    return this.touchMode;
  }

  setTouchMove(forward: number, right: number, sprint: boolean): void {
    if (!this.enabled) {
      this.touchForward = 0;
      this.touchRight = 0;
      this.touchSprint = false;
      return;
    }
    this.touchForward = Number.isFinite(forward) ? clamp(forward, -1, 1) : 0;
    this.touchRight = Number.isFinite(right) ? clamp(right, -1, 1) : 0;
    this.touchSprint = Boolean(sprint);
  }

  setTouchJump(held: boolean): void {
    this.touchJump = this.enabled ? Boolean(held) : false;
  }

  addLookDelta(dx: number, dy: number): void {
    if (!this.enabled) return;

    const clampedDx = clamp(Number.isFinite(dx) ? dx : 0, -180, 180);
    const clampedDy = clamp(Number.isFinite(dy) ? dy : 0, -180, 180);
    const swayScale = TOUCH_LOOK_SENSITIVITY / LOOK_SENSITIVITY;

    this.pendingLookX += clampedDx * swayScale;
    this.pendingLookY += clampedDy * swayScale;

    this.yaw -= clampedDx * TOUCH_LOOK_SENSITIVITY;
    this.pitch = clamp(
      this.pitch - clampedDy * TOUCH_LOOK_SENSITIVITY,
      -Math.PI * 0.47,
      Math.PI * 0.47,
    );
  }

  private resetTouchInput(): void {
    this.touchForward = 0;
    this.touchRight = 0;
    this.touchSprint = false;
    this.touchJump = false;
  }

  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    if (!enabled) {
      this.keys.clear();
      this.pendingLookX = 0;
      this.pendingLookY = 0;
      this.resetTouchInput();
    }
  }

  getPosition(): THREE.Vector3 {
    return this.position;
  }

  getEyePosition(): THREE.Vector3 {
    return this.eyePosition;
  }

  resetToSpawn(): void {
    const spawnY = getTerrainHeight(PLAYER_SPAWN.x, PLAYER_SPAWN.z);
    this.position.set(PLAYER_SPAWN.x, spawnY, PLAYER_SPAWN.z);
    this.eyePosition.set(PLAYER_SPAWN.x, spawnY + EYE_HEIGHT, PLAYER_SPAWN.z);
    this.velocity.set(0, 0, 0);
    this.keys.clear();
    this.resetTouchInput();
    this.yaw = 0.06;
    this.pitch = -0.05;
    this.roll = 0;
    this.isGrounded = true;
    this.pendingLookX = 0;
    this.pendingLookY = 0;
    this.bobPhase = 0;
    this.bobBlend = 0;
    this.stepOffsetY = 0;
    this.footstepDistance = 0;

    this.camera.position.copy(this.eyePosition);
    this.camera.rotation.set(this.pitch, this.yaw, 0, 'YXZ');
    if (Math.abs(this.camera.fov - this.baseFov) > 0.01) {
      this.camera.fov = this.baseFov;
      this.camera.updateProjectionMatrix();
    }
  }

  private getWaterSurfaceY(x: number, z: number, time: number): number {
    if (isInFreshSpring(x, z)) {
      return SPRING_WATER_Y;
    }
    return WATER_LEVEL + getOceanWaveHeight(x, z, time);
  }

  private resolveHorizontalCollisions(
    circles: readonly CircleCollider[],
    walls: readonly WallCollider[],
  ): void {
    let px = this.position.x;
    let pz = this.position.z;

    // 1. Circle colliders (palms, boulders)
    for (let i = 0; i < circles.length; i++) {
      const c = circles[i];
      const dx = px - c.x;
      const dz = pz - c.z;
      const minDist = PLAYER_RADIUS + c.radius;
      const distSq = dx * dx + dz * dz;
      if (distSq < minDist * minDist) {
        const dist = Math.sqrt(distSq);
        let nx: number;
        let nz: number;
        if (dist > 1e-5) {
          nx = dx / dist;
          nz = dz / dist;
        } else {
          nx = 1;
          nz = 0;
        }
        const push = minDist - dist;
        px += nx * push;
        pz += nz * push;

        const vn = this.velocity.x * nx + this.velocity.z * nz;
        if (vn < 0) {
          this.velocity.x -= vn * nx;
          this.velocity.z -= vn * nz;
        }
      }
    }

    // 2. Oriented bounding box wall colliders
    for (let i = 0; i < walls.length; i++) {
      const w = walls[i];
      const cos = Math.cos(w.yaw);
      const sin = Math.sin(w.yaw);
      const dx = px - w.cx;
      const dz = pz - w.cz;

      // Transform into wall local space (matches buildingMath.ts worldToLocal)
      const lx = dx * cos - dz * sin;
      const lz = dx * sin + dz * cos;

      const clx = clamp(lx, -w.halfW, w.halfW);
      const clz = clamp(lz, -w.halfD, w.halfD);
      const dlx = lx - clx;
      const dlz = lz - clz;
      const distSq = dlx * dlx + dlz * dlz;

      if (distSq >= PLAYER_RADIUS * PLAYER_RADIUS) continue;

      let pushLx = 0;
      let pushLz = 0;

      if (distSq > 1e-8) {
        const dist = Math.sqrt(distSq);
        const pen = PLAYER_RADIUS - dist;
        pushLx = (dlx / dist) * pen;
        pushLz = (dlz / dist) * pen;
      } else {
        // Player center is inside the wall box: push out through the closest face
        const penX = w.halfW - Math.abs(lx);
        const penZ = w.halfD - Math.abs(lz);
        if (penX < penZ) {
          pushLx = (lx >= 0 ? 1 : -1) * (penX + PLAYER_RADIUS);
        } else {
          pushLz = (lz >= 0 ? 1 : -1) * (penZ + PLAYER_RADIUS);
        }
      }

      // Convert push back to world space (matches buildingMath.ts localToWorld)
      const wx = pushLx * cos + pushLz * sin;
      const wz = -pushLx * sin + pushLz * cos;
      px += wx;
      pz += wz;

      const pushLen = Math.hypot(wx, wz);
      if (pushLen > 1e-6) {
        const nx = wx / pushLen;
        const nz = wz / pushLen;
        const vn = this.velocity.x * nx + this.velocity.z * nz;
        if (vn < 0) {
          this.velocity.x -= vn * nx;
          this.velocity.z -= vn * nz;
        }
      }
    }

    this.position.x = px;
    this.position.z = pz;
  }

  update(
    dt: number,
    time: number,
    colliders: {
      circles: CircleCollider[];
      walls: WallCollider[];
      getFloorHeight: (x: number, z: number, footY: number) => number;
    },
    tripIntensity: number,
  ): PlayerUpdateResult {
    const stepDt = clamp(dt, 0, 0.06);
    let lookDeltaX = this.pendingLookX;
    const lookDeltaY = this.pendingLookY;
    this.pendingLookX = 0;
    this.pendingLookY = 0;

    // Input axes
    let forwardInput = 0;
    let rightInput = 0;
    let jumpHeld = false;
    let sprintHeld = false;

    if (this.enabled) {
      if (this.keys.has('KeyW') || this.keys.has('ArrowUp')) forwardInput += 1;
      if (this.keys.has('KeyS') || this.keys.has('ArrowDown')) forwardInput -= 1;
      if (this.keys.has('KeyD') || this.keys.has('ArrowRight')) rightInput += 1;
      if (this.keys.has('KeyA') || this.keys.has('ArrowLeft')) rightInput -= 1;

      if (this.touchForward !== 0 || this.touchRight !== 0) {
        const steering = computeJoystickSteering(this.touchForward, this.touchRight);
        const joystickYawDelta = steering.turnRate * TOUCH_JOYSTICK_TURN_SPEED * stepDt;
        this.yaw -= joystickYawDelta;
        lookDeltaX += (joystickYawDelta / LOOK_SENSITIVITY) * 0.25;
        forwardInput += steering.moveForward;
      }

      jumpHeld = this.keys.has('Space') || this.touchJump;
      sprintHeld = this.keys.has('ShiftLeft') || this.keys.has('ShiftRight') || this.touchSprint;
    }

    const inputLen = Math.hypot(forwardInput, rightInput);
    if (inputLen > 1) {
      forwardInput /= inputLen;
      rightInput /= inputLen;
    }

    const prevFootY = this.position.y;
    const waterY = this.getWaterSurfaceY(this.position.x, this.position.z, time);
    const terrainY = getTerrainHeight(this.position.x, this.position.z);
    const structFloorY = colliders.getFloorHeight(this.position.x, this.position.z, this.position.y);
    const groundY = Math.max(terrainY, structFloorY);

    const onDryDeck = structFloorY >= waterY - 0.04 && this.position.y >= structFloorY - 0.15;
    const waterAboveGround = waterY - groundY;
    const isInWater = !onDryDeck && waterAboveGround > 0.14 && this.position.y < waterY - 0.12;
    const submersion = waterY - this.position.y;
    const isSwimming = isInWater && submersion > 1.02;

    const isMoving = inputLen > 0.05;
    const isSprinting = isMoving && sprintHeld && !isSwimming;
    const targetMaxSpeed = isSwimming
      ? sprintHeld
        ? SWIM_SPRINT_SPEED
        : SWIM_SPEED
      : isInWater
        ? (sprintHeld ? SPRINT_SPEED : WALK_SPEED) * 0.72
        : isSprinting
          ? SPRINT_SPEED
          : WALK_SPEED;

    // World-space desired horizontal velocity
    const sinY = Math.sin(this.yaw);
    const cosY = Math.cos(this.yaw);
    const wishX = (-sinY * forwardInput + cosY * rightInput) * targetMaxSpeed;
    const wishZ = (-cosY * forwardInput - sinY * rightInput) * targetMaxSpeed;

    const accelRate = this.isGrounded ? (isMoving ? 24 : 18) : isSwimming ? 9 : 7;
    const blend = 1 - Math.exp(-accelRate * stepDt);
    this.velocity.x = lerp(this.velocity.x, wishX, blend);
    this.velocity.z = lerp(this.velocity.z, wishZ, blend);

    // Vertical physics (buoyancy / swimming vs gravity / jumping)
    if (isSwimming) {
      const floatTargetY = waterY - 1.24;
      const depthError = floatTargetY - this.position.y;
      const buoyancyAccel = clamp(depthError * 18.0, -8.0, 22.0);
      this.velocity.y += buoyancyAccel * stepDt;
      if (jumpHeld) {
        this.velocity.y = lerp(this.velocity.y, 3.2, 1 - Math.exp(-8 * stepDt));
      }
      this.velocity.y *= Math.exp(-4.8 * stepDt);
      this.isGrounded = false;
    } else {
      if (this.isGrounded && jumpHeld) {
        this.velocity.y = JUMP_SPEED;
        this.isGrounded = false;
      }
      this.velocity.y -= GRAVITY * stepDt;
    }

    // Substepped horizontal displacement + collision sliding
    const dispX = this.velocity.x * stepDt;
    const dispZ = this.velocity.z * stepDt;
    const dispLen = Math.hypot(dispX, dispZ);
    const substeps = Math.max(1, Math.min(4, Math.ceil(dispLen / 0.18)));

    for (let s = 0; s < substeps; s++) {
      this.position.x += dispX / substeps;
      this.position.z += dispZ / substeps;
      this.resolveHorizontalCollisions(colliders.circles, colliders.walls);
    }

    // Soft ocean boundary pushback (r > 76m)
    let hitBoundary = false;
    const r = Math.hypot(this.position.x, this.position.z);
    if (r > BOUNDARY_RADIUS && r > 1e-4) {
      hitBoundary = true;
      const nx = this.position.x / r;
      const nz = this.position.z / r;
      const excess = r - BOUNDARY_RADIUS;
      const targetR = Math.min(MAX_HARD_RADIUS, r - Math.min(excess, excess * Math.min(1, stepDt * 8.5)));
      this.position.x = nx * targetR;
      this.position.z = nz * targetR;

      const vr = this.velocity.x * nx + this.velocity.z * nz;
      if (vr > 0) {
        this.velocity.x -= vr * nx;
        this.velocity.z -= vr * nz;
      }
    }

    // Apply vertical displacement & ground/floor resolution
    this.position.y += this.velocity.y * stepDt;

    const newTerrainY = getTerrainHeight(this.position.x, this.position.z);
    const newStructFloorY = colliders.getFloorHeight(this.position.x, this.position.z, prevFootY);
    const floorY = Math.max(newTerrainY, newStructFloorY);

    if (this.position.y <= floorY + 0.015) {
      const rise = floorY - prevFootY;
      if (this.velocity.y <= 0.1 && rise <= MAX_STEP_UP) {
        this.position.y = floorY;
        this.velocity.y = 0;
        this.isGrounded = true;
        if (rise > 0.04) {
          this.stepOffsetY = clamp(this.stepOffsetY - rise, -0.45, 0);
        }
      } else if (this.velocity.y <= 0) {
        this.position.y = floorY;
        this.velocity.y = 0;
        this.isGrounded = true;
      }
    } else if (!isSwimming && this.position.y > floorY + 0.08) {
      this.isGrounded = false;
    }

    // Re-evaluate water & surface state at final position
    const finalWaterY = this.getWaterSurfaceY(this.position.x, this.position.z, time);
    const finalOnDryDeck =
      newStructFloorY >= finalWaterY - 0.04 && this.position.y >= newStructFloorY - 0.12;
    const finalInWater =
      !finalOnDryDeck &&
      finalWaterY - floorY > 0.14 &&
      this.position.y < finalWaterY - 0.12;
    const finalSwimming = finalInWater && finalWaterY - this.position.y > 1.02;
    const isUnderwater = finalInWater && this.position.y + EYE_HEIGHT < finalWaterY - 0.03;

    let surface: SurfaceType;
    if (finalOnDryDeck || (newStructFloorY >= newTerrainY - 0.04 && newStructFloorY > -Infinity && !finalInWater)) {
      surface = 'wood';
    } else if (finalInWater) {
      surface = 'water';
    } else {
      const biome = getTerrainBiome(this.position.x, this.position.z);
      surface = biome === 'grass' ? 'grass' : 'sand';
    }

    const horizSpeed = Math.hypot(this.velocity.x, this.velocity.z);

    // Footstep cadence on ground or shallow wading
    if ((this.isGrounded || (finalInWater && !finalSwimming)) && horizSpeed > 0.65) {
      this.footstepDistance += horizSpeed * stepDt;
      const stride = isSprinting ? 2.55 : finalInWater ? 1.85 : 2.15;
      if (this.footstepDistance >= stride) {
        this.footstepDistance %= stride;
        this.audio.playFootstep(surface);
      }
    } else {
      this.footstepDistance = 0;
    }

    // Smooth step-up offset decay & head bob
    this.stepOffsetY = lerp(this.stepOffsetY, 0, 1 - Math.exp(-16 * stepDt));
    const bobTarget = (this.isGrounded || finalSwimming) && horizSpeed > 0.4 ? 1 : 0;
    this.bobBlend = lerp(this.bobBlend, bobTarget, 1 - Math.exp(-10 * stepDt));
    this.bobPhase += stepDt * (isSprinting ? 12.2 : finalSwimming ? 5.6 : 8.8) * (0.4 + 0.6 * clamp(horizSpeed / WALK_SPEED, 0, 1.3));

    const bobAmpY = finalSwimming ? 0.035 : isSprinting ? 0.055 : 0.032;
    const bobY = Math.sin(this.bobPhase) * bobAmpY * this.bobBlend;
    const bobX = Math.cos(this.bobPhase * 0.5) * bobAmpY * 0.45 * this.bobBlend;

    // Eye & camera update
    this.eyePosition.set(this.position.x, this.position.y + EYE_HEIGHT + this.stepOffsetY + bobY, this.position.z);
    this.camera.position.set(
      this.eyePosition.x + Math.cos(this.yaw) * bobX,
      this.eyePosition.y,
      this.eyePosition.z - Math.sin(this.yaw) * bobX,
    );

    // Subtle comfortable camera roll & breathing FOV during mushroom hallucinations
    const trip = clamp(tripIntensity, 0, 1);
    const targetRoll = trip > 0.001 ? Math.sin(time * 1.15) * 0.032 * trip : 0;
    this.roll = lerp(this.roll, targetRoll, 1 - Math.exp(-6 * stepDt));
    this.camera.rotation.set(this.pitch, this.yaw, this.roll, 'YXZ');

    const sprintFov = isSprinting ? 3.5 : 0;
    const tripFov = trip > 0.001 ? (Math.sin(time * 0.9) * 3.2 + 2.2) * trip : 0;
    const targetFov = this.baseFov + sprintFov + tripFov;
    if (Math.abs(this.camera.fov - targetFov) > 0.02) {
      this.camera.fov = lerp(this.camera.fov, targetFov, 1 - Math.exp(-8 * stepDt));
      this.camera.updateProjectionMatrix();
    }

    return {
      moveSpeed: horizSpeed,
      isSprinting,
      isGrounded: this.isGrounded,
      isInWater: finalInWater,
      isUnderwater,
      lookDeltaX,
      lookDeltaY,
      hitBoundary,
      surface,
    };
  }

  dispose(): void {
    window.removeEventListener('keydown', this.onKeyDownBound);
    window.removeEventListener('keyup', this.onKeyUpBound);
    window.removeEventListener('blur', this.onWindowBlurBound);
    document.removeEventListener('mousemove', this.onMouseMoveBound);
    document.removeEventListener('pointerlockchange', this.onPointerLockChangeBound);
    this.keys.clear();
    this.resetTouchInput();
  }
}
