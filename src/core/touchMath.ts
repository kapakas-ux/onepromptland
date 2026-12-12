import { clamp } from './noise';

export interface JoystickOutput {
  forward: number;
  right: number;
  magnitude: number;
  sprint: boolean;
  clampedX: number;
  clampedY: number;
}

function normalizeZero(value: number): number {
  return value === 0 ? 0 : value;
}

/**
 * Computes normalized movement axes, rescaled analog magnitude, sprint state,
 * and radially clamped knob coordinates from a screen-space joystick drag offset.
 */
export function computeJoystickVector(
  dx: number,
  dy: number,
  maxRadius: number,
  deadzone = 0.14,
  sprintThreshold = 0.82,
): JoystickOutput {
  if (
    !Number.isFinite(dx) ||
    !Number.isFinite(dy) ||
    !Number.isFinite(maxRadius) ||
    maxRadius <= 0
  ) {
    return {
      forward: 0,
      right: 0,
      magnitude: 0,
      sprint: false,
      clampedX: 0,
      clampedY: 0,
    };
  }

  const safeRadius = Math.max(1e-5, maxRadius);
  const dist = Math.hypot(dx, dy);

  let clampedX = dx;
  let clampedY = dy;
  if (dist > safeRadius && dist > 0) {
    const scale = safeRadius / dist;
    clampedX = dx * scale;
    clampedY = dy * scale;
  }

  clampedX = normalizeZero(clampedX);
  clampedY = normalizeZero(clampedY);

  const rawNorm = Math.min(1, dist / safeRadius);
  const safeDeadzone = Number.isFinite(deadzone) ? clamp(deadzone, 0, 1) : 0.14;
  const safeSprintThreshold = Number.isFinite(sprintThreshold)
    ? clamp(sprintThreshold, 0, 1)
    : 0.82;

  if (rawNorm <= safeDeadzone || dist <= 1e-8) {
    return {
      forward: 0,
      right: 0,
      magnitude: 0,
      sprint: false,
      clampedX,
      clampedY,
    };
  }

  const denom = Math.max(1e-5, 1 - safeDeadzone);
  const magnitude = clamp((rawNorm - safeDeadzone) / denom, 0, 1);
  const forward = normalizeZero((-dy / dist) * magnitude);
  const right = normalizeZero((dx / dist) * magnitude);
  const sprint = rawNorm >= safeSprintThreshold;

  return {
    forward,
    right,
    magnitude,
    sprint,
    clampedX,
    clampedY,
  };
}
