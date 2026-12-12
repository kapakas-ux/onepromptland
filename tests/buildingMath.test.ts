import { describe, expect, it } from 'vitest';
import {
  BUILDING_ORDER,
  BUILDING_RECIPES,
  computePlacementSnap,
  computeShelterFactor,
  getBuildingRecipe,
  getWalkableFloorHeight,
} from '../src/core/buildingMath';
import { PlacedStructure } from '../src/types';

const flatGround = (_x: number, _z: number) => 2.0;

describe('buildingMath', () => {
  it('defines all 8 building recipes', () => {
    expect(BUILDING_ORDER).toHaveLength(8);
    for (const type of BUILDING_ORDER) {
      const r = getBuildingRecipe(type);
      expect(r).toBe(BUILDING_RECIPES[type]);
      expect(r.width).toBeGreaterThan(0);
      expect(r.depth).toBeGreaterThan(0);
      expect(r.height).toBeGreaterThan(0);
    }
  });

  it('snaps foundations edge-to-edge along existing foundation yaw', () => {
    const existing: PlacedStructure[] = [
      { id: 'f1', type: 'foundation', x: 0, y: 2.18, z: 0, yaw: 0 },
    ];
    const snap = computePlacementSnap(
      'foundation',
      { x: 2.9, y: 2.0, z: 0.4 },
      0.5,
      existing,
      flatGround,
    );
    expect(snap.valid).toBe(true);
    expect(snap.snapped).toBe(true);
    expect(snap.x).toBeCloseTo(3.2, 4);
    expect(snap.z).toBeCloseTo(0, 4);
    expect(snap.y).toBeCloseTo(2.18, 4);
    expect(snap.yaw).toBe(0);
  });

  it('snaps walls and doorways to foundation edges and roofs above foundations', () => {
    const existing: PlacedStructure[] = [
      { id: 'f1', type: 'foundation', x: 10, y: 2.18, z: 10, yaw: 0 },
    ];
    const wallSnap = computePlacementSnap(
      'wall',
      { x: 10.2, y: 2.0, z: 11.4 },
      0,
      existing,
      flatGround,
    );
    expect(wallSnap.valid).toBe(true);
    expect(wallSnap.snapped).toBe(true);
    expect(wallSnap.x).toBeCloseTo(10, 4);
    expect(wallSnap.z).toBeCloseTo(11.6, 4);
    expect(wallSnap.y).toBeCloseTo(2.33, 4);

    const roofSnap = computePlacementSnap(
      'roof',
      { x: 10.4, y: 2.0, z: 9.7 },
      0,
      existing,
      flatGround,
    );
    expect(roofSnap.valid).toBe(true);
    expect(roofSnap.snapped).toBe(true);
    expect(roofSnap.x).toBeCloseTo(10, 4);
    expect(roofSnap.z).toBeCloseTo(10, 4);
    expect(roofSnap.y).toBeCloseTo(4.78, 4);
  });

  it('rejects deep underwater, steep cliff, and overlapping placements', () => {
    const deepWater = () => -1.5;
    const shallowWater = () => -0.3;
    const steepCliff = (x: number) => x * 1.2;

    expect(
      computePlacementSnap('foundation', { x: 0, y: 0, z: 0 }, 0, [], deepWater).valid,
    ).toBe(false);
    expect(
      computePlacementSnap('foundation', { x: 0, y: 0, z: 0 }, 0, [], shallowWater).valid,
    ).toBe(true);
    expect(
      computePlacementSnap('campfire', { x: 0, y: 0, z: 0 }, 0, [], shallowWater).valid,
    ).toBe(false);
    expect(
      computePlacementSnap('leanto', { x: 0, y: 0, z: 0 }, 0, [], steepCliff).valid,
    ).toBe(false);

    const existing: PlacedStructure[] = [
      { id: 'c1', type: 'campfire', x: 5, y: 2.0, z: 5, yaw: 0 },
    ];
    expect(
      computePlacementSnap('campfire', { x: 5.1, y: 2.0, z: 5.1 }, 0, existing, flatGround).valid,
    ).toBe(false);
  });

  it('computes shelter factor from lean-to, roof, and surrounding walls capped at 0.88', () => {
    expect(computeShelterFactor({ x: 0, y: 2, z: 0 }, [])).toBe(0);

    const leanto: PlacedStructure[] = [
      { id: 'l1', type: 'leanto', x: 0, y: 2, z: 0, yaw: 0 },
    ];
    expect(computeShelterFactor({ x: 0.2, y: 2.1, z: -0.2 }, leanto)).toBeCloseTo(0.72, 4);

    const enclosed: PlacedStructure[] = [
      { id: 'r1', type: 'roof', x: 0, y: 4.78, z: 0, yaw: 0 },
      { id: 'w1', type: 'wall', x: 0, y: 2.33, z: 1.6, yaw: 0 },
      { id: 'w2', type: 'wall', x: 0, y: 2.33, z: -1.6, yaw: Math.PI },
      { id: 'w3', type: 'wall', x: 1.6, y: 2.33, z: 0, yaw: Math.PI / 2 },
      { id: 'w4', type: 'doorway', x: -1.6, y: 2.33, z: 0, yaw: -Math.PI / 2 },
    ];
    expect(computeShelterFactor({ x: 0, y: 2.4, z: 0 }, enclosed)).toBeCloseTo(0.88, 4);
  });

  it('computes walkable floor height on rotated foundations and ignores unreachable roofs', () => {
    const yaw = Math.PI / 4;
    const structures: PlacedStructure[] = [
      { id: 'f1', type: 'foundation', x: 10, y: 2.0, z: 10, yaw },
      { id: 'r1', type: 'roof', x: 10, y: 4.6, z: 10, yaw },
    ];
    expect(getWalkableFloorHeight(10.5, 10.5, 2.0, structures)).toBeCloseTo(2.22, 4);
    expect(getWalkableFloorHeight(10.5, 10.5, 4.5, structures)).toBeCloseTo(4.78, 4);
    expect(getWalkableFloorHeight(20, 20, 2.0, structures)).toBeNull();
  });
});
