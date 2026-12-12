import { describe, expect, it } from 'vitest';
import { computeJoystickVector } from '../src/core/touchMath';

describe('touchMath - computeJoystickVector', () => {
  it('returns zeroed movement at rest and inside the deadzone while keeping clamped nub offsets', () => {
    const rest = computeJoystickVector(0, 0, 50);
    expect(rest).toEqual({
      forward: 0,
      right: 0,
      magnitude: 0,
      sprint: false,
      clampedX: 0,
      clampedY: 0,
    });

    // 5 / 50 = 0.10 <= 0.14 deadzone
    const inside = computeJoystickVector(3, -4, 50);
    expect(inside.forward).toBe(0);
    expect(inside.right).toBe(0);
    expect(inside.magnitude).toBe(0);
    expect(inside.sprint).toBe(false);
    expect(inside.clampedX).toBe(3);
    expect(inside.clampedY).toBe(-4);

    // Exactly at deadzone boundary (7 / 50 = 0.14)
    const boundary = computeJoystickVector(0, -7, 50, 0.14);
    expect(boundary.forward).toBe(0);
    expect(boundary.right).toBe(0);
    expect(boundary.magnitude).toBe(0);
    expect(boundary.sprint).toBe(false);
    expect(boundary.clampedX).toBe(0);
    expect(boundary.clampedY).toBe(-7);
  });

  it('maps cardinal screen-space drags to expected forward/right signs', () => {
    // Dragging up on screen (dy < 0) -> positive forward
    const up = computeJoystickVector(0, -50, 50);
    expect(up.forward).toBeCloseTo(1, 6);
    expect(up.right).toBe(0);
    expect(up.magnitude).toBeCloseTo(1, 6);
    expect(up.sprint).toBe(true);
    expect(up.clampedX).toBe(0);
    expect(up.clampedY).toBe(-50);

    // Dragging down on screen (dy > 0) -> negative forward
    const down = computeJoystickVector(0, 50, 50);
    expect(down.forward).toBeCloseTo(-1, 6);
    expect(down.right).toBe(0);
    expect(down.magnitude).toBeCloseTo(1, 6);

    // Dragging right (dx > 0) -> positive right
    const right = computeJoystickVector(50, 0, 50);
    expect(right.forward).toBe(0);
    expect(right.right).toBeCloseTo(1, 6);
    expect(right.magnitude).toBeCloseTo(1, 6);

    // Dragging left (dx < 0) -> negative right
    const left = computeJoystickVector(-50, 0, 50);
    expect(left.forward).toBe(0);
    expect(left.right).toBeCloseTo(-1, 6);
    expect(left.magnitude).toBeCloseTo(1, 6);
  });

  it('radially clamps drags beyond maxRadius and normalizes diagonal output', () => {
    const diag = computeJoystickVector(100, -100, 48);
    expect(Math.hypot(diag.clampedX, diag.clampedY)).toBeCloseTo(48, 5);
    expect(diag.clampedX).toBeCloseTo(48 * Math.SQRT1_2, 5);
    expect(diag.clampedY).toBeCloseTo(-48 * Math.SQRT1_2, 5);
    expect(diag.forward).toBeCloseTo(Math.SQRT1_2, 5);
    expect(diag.right).toBeCloseTo(Math.SQRT1_2, 5);
    expect(diag.magnitude).toBeCloseTo(1, 6);
    expect(diag.sprint).toBe(true);
  });

  it('smoothly rescales magnitude between deadzone and full radius', () => {
    // Midpoint between deadzone 0.14 and 1.0 is rawNorm = 0.57 -> magnitude = 0.5
    const mid = computeJoystickVector(0, -28.5, 50, 0.14, 0.82);
    expect(mid.magnitude).toBeCloseTo(0.5, 6);
    expect(mid.forward).toBeCloseTo(0.5, 6);
    expect(mid.right).toBe(0);
    expect(mid.sprint).toBe(false);

    // Just outside deadzone starts near 0 rather than jumping to 0.14
    const justOutside = computeJoystickVector(0, -7.5, 50, 0.14, 0.82);
    // rawNorm = 0.15 -> (0.15 - 0.14) / 0.86
    expect(justOutside.magnitude).toBeCloseTo(0.01 / 0.86, 6);
    expect(justOutside.forward).toBeCloseTo(0.01 / 0.86, 6);
  });

  it('triggers sprint at and above sprintThreshold based on raw normalized radius', () => {
    const below = computeJoystickVector(0, -40.5, 50, 0.14, 0.82); // rawNorm = 0.81
    expect(below.sprint).toBe(false);

    const exact = computeJoystickVector(0, -41, 50, 0.14, 0.82); // rawNorm = 0.82
    expect(exact.sprint).toBe(true);

    const above = computeJoystickVector(0, -60, 50, 0.14, 0.82); // clamped rawNorm = 1.0
    expect(above.sprint).toBe(true);

    // Custom threshold
    const customBelow = computeJoystickVector(30, 0, 50, 0.1, 0.7); // rawNorm = 0.6
    expect(customBelow.sprint).toBe(false);
    const customAt = computeJoystickVector(35, 0, 50, 0.1, 0.7); // rawNorm = 0.7
    expect(customAt.sprint).toBe(true);
  });

  it('handles non-positive maxRadius and non-finite inputs safely', () => {
    expect(computeJoystickVector(10, -10, 0)).toEqual({
      forward: 0,
      right: 0,
      magnitude: 0,
      sprint: false,
      clampedX: 0,
      clampedY: 0,
    });
    expect(computeJoystickVector(Number.NaN, 10, 50)).toEqual({
      forward: 0,
      right: 0,
      magnitude: 0,
      sprint: false,
      clampedX: 0,
      clampedY: 0,
    });
    expect(computeJoystickVector(10, Number.POSITIVE_INFINITY, 50)).toEqual({
      forward: 0,
      right: 0,
      magnitude: 0,
      sprint: false,
      clampedX: 0,
      clampedY: 0,
    });
  });
});
