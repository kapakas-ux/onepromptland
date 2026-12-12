import { BuildingRecipe, BuildingType, PlacedStructure, Vec3 } from '../types';

export const BUILDING_RECIPES: Record<BuildingType, BuildingRecipe> = {
  foundation: {
    type: 'foundation',
    name: 'Timber Foundation',
    shortName: 'Found.',
    cost: { palm_log: 2 },
    width: 3.2,
    depth: 3.2,
    height: 0.4,
    description: 'Sturdy raised deck that snaps edge-to-edge on sand or shallows.',
  },
  wall: {
    type: 'wall',
    name: 'Timber Wall',
    shortName: 'Wall',
    cost: { palm_log: 2 },
    width: 3.2,
    depth: 0.28,
    height: 2.6,
    description: 'Wind-blocking palm log wall that snaps to foundation edges.',
  },
  doorway: {
    type: 'doorway',
    name: 'Timber Doorway',
    shortName: 'Door',
    cost: { palm_log: 2 },
    width: 3.2,
    depth: 0.28,
    height: 2.6,
    description: 'Walk-through framed doorway that snaps to foundation edges.',
  },
  roof: {
    type: 'roof',
    name: 'Thatch Roof',
    shortName: 'Roof',
    cost: { palm_log: 1, palm_frond: 2 },
    width: 3.4,
    depth: 3.4,
    height: 0.35,
    description: 'Overhead palm-frond roof providing shelter from night chill.',
  },
  leanto: {
    type: 'leanto',
    name: 'Lean-To Shelter',
    shortName: 'Lean-To',
    cost: { palm_log: 3, palm_frond: 3 },
    width: 3.0,
    depth: 2.6,
    height: 2.1,
    description: 'Quick wilderness A-frame shelter for surviving cold nights.',
  },
  campfire: {
    type: 'campfire',
    name: 'Stone Campfire',
    shortName: 'Fire',
    cost: { palm_log: 3, stone: 2 },
    width: 1.4,
    depth: 1.4,
    height: 0.45,
    description: 'Radiates warmth, dries wetness, and cooks raw meat.',
  },
  fence: {
    type: 'fence',
    name: 'Palisade Fence',
    shortName: 'Fence',
    cost: { palm_log: 1 },
    width: 3.2,
    depth: 0.24,
    height: 1.15,
    description: 'Low wooden perimeter rail for marking camp boundaries.',
  },
  standing_torch: {
    type: 'standing_torch',
    name: 'Standing Torch',
    shortName: 'Torch',
    cost: { palm_log: 1, palm_frond: 1 },
    width: 0.4,
    depth: 0.4,
    height: 2.1,
    description: 'Permanent camp beacon that illuminates your base at night.',
  },
};

export const BUILDING_ORDER: BuildingType[] = [
  'foundation',
  'wall',
  'doorway',
  'roof',
  'leanto',
  'campfire',
  'fence',
  'standing_torch',
];

export function getBuildingRecipe(type: BuildingType): BuildingRecipe {
  return BUILDING_RECIPES[type];
}

export interface PlacementResult {
  x: number;
  y: number;
  z: number;
  yaw: number;
  valid: boolean;
  snapped: boolean;
  reason?: string;
}

function localToWorld(lx: number, lz: number, yaw: number): { wx: number; wz: number } {
  const c = Math.cos(yaw);
  const s = Math.sin(yaw);
  return {
    wx: lx * c + lz * s,
    wz: -lx * s + lz * c,
  };
}

function worldToLocal(dx: number, dz: number, yaw: number): { lx: number; lz: number } {
  const c = Math.cos(yaw);
  const s = Math.sin(yaw);
  return {
    lx: dx * c - dz * s,
    lz: dx * s + dz * c,
  };
}

function computeTerrainSlope(
  x: number,
  z: number,
  getHeight: (x: number, z: number) => number,
): number {
  const eps = 0.35;
  const dx = (getHeight(x + eps, z) - getHeight(x - eps, z)) / (2 * eps);
  const dz = (getHeight(x, z + eps) - getHeight(x, z - eps)) / (2 * eps);
  const ny = 1 / Math.sqrt(dx * dx + 1 + dz * dz);
  return 1 - ny;
}

function isConflictingType(a: BuildingType, b: BuildingType): boolean {
  if (a === b) return true;
  const aWall = a === 'wall' || a === 'doorway';
  const bWall = b === 'wall' || b === 'doorway';
  return aWall && bWall;
}

export function computePlacementSnap(
  type: BuildingType,
  rawPos: Vec3,
  rawYaw: number,
  existingStructures: readonly PlacedStructure[],
  getHeight: (x: number, z: number) => number,
): PlacementResult {
  let x = rawPos.x;
  let z = rawPos.z;
  let y = getHeight(x, z);
  let yaw = rawYaw;
  let snapped = false;

  if (type === 'foundation') {
    y = getHeight(x, z) + 0.18;
    const neighborOffsets: readonly [number, number][] = [
      [3.2, 0],
      [-3.2, 0],
      [0, 3.2],
      [0, -3.2],
    ];

    let bestDist = 2.4;
    for (const f of existingStructures) {
      if (f.type !== 'foundation') continue;
      if (Math.hypot(rawPos.x - f.x, rawPos.z - f.z) > 4.9) continue;

      for (const [olx, olz] of neighborOffsets) {
        const { wx, wz } = localToWorld(olx, olz, f.yaw);
        const cx = f.x + wx;
        const cz = f.z + wz;
        const d = Math.hypot(rawPos.x - cx, rawPos.z - cz);
        if (d < bestDist) {
          const occupied = existingStructures.some(
            (s) =>
              s.type === 'foundation' &&
              Math.hypot(s.x - cx, s.z - cz) < 0.65 &&
              Math.abs(s.y - f.y) < 0.8,
          );
          if (!occupied) {
            bestDist = d;
            x = cx;
            z = cz;
            y = f.y;
            yaw = f.yaw;
            snapped = true;
          }
        }
      }
    }
  } else if (type === 'wall' || type === 'doorway') {
    const edgeDefs: readonly { lx: number; lz: number; yawOffset: number }[] = [
      { lx: 0, lz: 1.6, yawOffset: 0 },
      { lx: 0, lz: -1.6, yawOffset: Math.PI },
      { lx: 1.6, lz: 0, yawOffset: Math.PI / 2 },
      { lx: -1.6, lz: 0, yawOffset: -Math.PI / 2 },
    ];

    let bestDist = 2.1;
    for (const f of existingStructures) {
      if (f.type !== 'foundation') continue;
      if (Math.hypot(rawPos.x - f.x, rawPos.z - f.z) > 3.8) continue;

      for (const edge of edgeDefs) {
        const { wx, wz } = localToWorld(edge.lx, edge.lz, f.yaw);
        const cx = f.x + wx;
        const cz = f.z + wz;
        const d = Math.hypot(rawPos.x - cx, rawPos.z - cz);
        if (d < bestDist) {
          bestDist = d;
          x = cx;
          z = cz;
          y = f.y + 0.15;
          yaw = f.yaw + edge.yawOffset;
          snapped = true;
        }
      }
    }
  } else if (type === 'roof') {
    let bestDist = 2.8;
    for (const f of existingStructures) {
      if (f.type !== 'foundation') continue;
      const d = Math.hypot(rawPos.x - f.x, rawPos.z - f.z);
      if (d < bestDist) {
        bestDist = d;
        x = f.x;
        z = f.z;
        y = f.y + 2.6;
        yaw = f.yaw;
        snapped = true;
      }
    }

    if (!snapped) {
      let bestWallDist = 2.5;
      for (const w of existingStructures) {
        if (w.type !== 'wall' && w.type !== 'doorway') continue;
        const d = Math.hypot(rawPos.x - w.x, rawPos.z - w.z);
        if (d < bestWallDist) {
          bestWallDist = d;
          const { lz } = worldToLocal(rawPos.x - w.x, rawPos.z - w.z, w.yaw);
          const sign = lz >= 0 ? 1 : -1;
          const { wx, wz } = localToWorld(0, sign * 1.6, w.yaw);
          x = w.x + wx;
          z = w.z + wz;
          y = w.y - 0.15 + 2.6;
          yaw = w.yaw;
          snapped = true;
        }
      }
    }
  } else if (type === 'standing_torch') {
    const floorY = getWalkableFloorHeight(x, z, y + 0.5, existingStructures);
    if (floorY !== null) {
      y = floorY;
      snapped = true;
    }
  }

  // Validation checks
  const groundY = getHeight(x, z);
  if (type === 'foundation') {
    if (groundY < -0.45) {
      return {
        x,
        y,
        z,
        yaw,
        valid: false,
        snapped,
        reason: 'Water is too deep for a foundation.',
      };
    }
  } else if (!snapped && groundY < 0.05) {
    return {
      x,
      y,
      z,
      yaw,
      valid: false,
      snapped,
      reason: 'Cannot place structures underwater.',
    };
  }

  if (!snapped) {
    const slope = computeTerrainSlope(x, z, getHeight);
    if (slope > 0.38) {
      return {
        x,
        y,
        z,
        yaw,
        valid: false,
        snapped,
        reason: 'Terrain slope is too steep.',
      };
    }
  }

  for (const s of existingStructures) {
    if (!isConflictingType(s.type, type)) continue;
    if (Math.hypot(s.x - x, s.z - z) < 0.65 && Math.abs(s.y - y) < 0.8) {
      return {
        x,
        y,
        z,
        yaw,
        valid: false,
        snapped,
        reason: 'Overlaps an existing structure.',
      };
    }
  }

  return {
    x,
    y,
    z,
    yaw,
    valid: true,
    snapped,
  };
}

/**
 * Computes shelter protection factor in [0, 0.88]:
 * - Inside a lean-to: +0.72
 * - Under a roof: +0.55
 * - Nearby wall/doorway within 3.6m: +0.12 per sheltered side (up to 4 sides)
 */
export function computeShelterFactor(
  playerPos: Vec3,
  structures: readonly PlacedStructure[],
): number {
  let factor = 0;
  let insideLeanto = false;
  let underRoof = false;
  const shelteredSectors = new Set<number>();

  for (const s of structures) {
    if (s.type === 'leanto' && !insideLeanto) {
      const { lx, lz } = worldToLocal(playerPos.x - s.x, playerPos.z - s.z, s.yaw);
      if (
        Math.abs(lx) <= 1.55 &&
        Math.abs(lz) <= 1.35 &&
        playerPos.y >= s.y - 0.6 &&
        playerPos.y <= s.y + 2.3
      ) {
        insideLeanto = true;
        factor += 0.72;
      }
    } else if (s.type === 'roof' && !underRoof) {
      const { lx, lz } = worldToLocal(playerPos.x - s.x, playerPos.z - s.z, s.yaw);
      if (
        Math.abs(lx) <= 1.75 &&
        Math.abs(lz) <= 1.75 &&
        playerPos.y <= s.y + 0.4 &&
        playerPos.y >= s.y - 3.3
      ) {
        underRoof = true;
        factor += 0.55;
      }
    } else if (s.type === 'wall' || s.type === 'doorway') {
      const dx = s.x - playerPos.x;
      const dz = s.z - playerPos.z;
      const dist = Math.hypot(dx, dz);
      if (dist <= 3.6 && Math.abs(playerPos.y - s.y) <= 3.0) {
        const angle = Math.atan2(dz, dx) + Math.PI + Math.PI / 4;
        const sector = Math.floor((angle % (Math.PI * 2)) / (Math.PI / 2)) & 3;
        shelteredSectors.add(sector);
      }
    }
  }

  factor += shelteredSectors.size * 0.12;
  return Math.min(0.88, factor);
}

/**
 * Returns the walkable top surface Y of a foundation or roof underneath (x, z)
 * when reachable within stepUp = 1.25m above playerFootY, or null if none.
 */
export function getWalkableFloorHeight(
  x: number,
  z: number,
  playerFootY: number,
  structures: readonly PlacedStructure[],
): number | null {
  const stepUp = 1.25;
  let bestY: number | null = null;

  for (const s of structures) {
    if (s.type !== 'foundation' && s.type !== 'roof') continue;
    const halfSpan = s.type === 'foundation' ? 1.62 : 1.72;
    const topOffset = s.type === 'foundation' ? 0.22 : 0.18;

    const { lx, lz } = worldToLocal(x - s.x, z - s.z, s.yaw);
    if (Math.abs(lx) <= halfSpan && Math.abs(lz) <= halfSpan) {
      const topY = s.y + topOffset;
      if (topY <= playerFootY + stepUp) {
        if (bestY === null || topY > bestY) {
          bestY = topY;
        }
      }
    }
  }

  return bestY;
}
