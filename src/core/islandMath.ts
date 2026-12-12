import { TerrainBiome, Vec2, Vec3 } from '../types';
import { fbm2D, lerp, smoothstep } from './noise';

export const WORLD_SIZE = 240;
export const TERRAIN_SEGMENTS = 180;
export const WATER_LEVEL = 0.0;

export const SPRING_CENTER: Vec2 = { x: -12, z: -9 };
export const SPRING_RX = 6.2;
export const SPRING_RZ = 4.9;
export const SPRING_WATER_Y = 2.35;

export const PLAYER_SPAWN: Vec2 = { x: 2, z: 36 };

function getSpringNormDist(x: number, z: number): number {
  const dx = (x - SPRING_CENTER.x) / SPRING_RX;
  const dz = (z - SPRING_CENTER.z) / SPRING_RZ;
  return Math.hypot(dx, dz);
}

/**
 * Deterministic, continuous island heightfield.
 * - Organic island coastline ~54-66m radius
 * - Seabed < -2.5m for radial distance r > 72m (down to ~-6.5m)
 * - Gentle beach terrace (0.0m-1.8m), rolling grassy interior (2.5m-5.8m)
 * - Rocky NW bluff/ridge rising to ~8.0m-10.0m
 * - Smooth carved elliptical freshwater spring basin at SPRING_CENTER
 */
export function getTerrainHeight(x: number, z: number): number {
  const r = Math.hypot(x, z);
  const angle = Math.atan2(z, x);
  const angFade = smoothstep(0, 10, r);

  const coastNoise = fbm2D(Math.cos(angle) * 1.35, Math.sin(angle) * 1.35, 3, 2.0, 0.5, 17);
  const islandRadius =
    59.5 +
    angFade *
      (3.2 * Math.sin(angle * 2 + 0.5) + 2.4 * Math.cos(angle * 3 - 0.7) + 2.8 * coastNoise);

  const u = r / islandRadius;
  const detailNoise = fbm2D(x * 0.036, z * 0.036, 4, 2.0, 0.5, 42);

  // Beach terrace sloping down to shoreline at u = 1.0
  const beachHeight = 1.75 * (1 - smoothstep(0.68, 1.0, u));

  // Rolling grassy interior hills
  const interiorLift = 3.15 * (1 - smoothstep(0.12, 0.58, u));
  const beachDetail = 0.16 * detailNoise * (1 - smoothstep(0.75, 1.0, u));
  const interiorDetail = 0.85 * detailNoise * (1 - smoothstep(0.45, 0.70, u));

  // Drop into surrounding ocean seabed outside u = 1.0
  const seabed =
    -3.45 * smoothstep(0.99, 1.055, u) -
    3.05 * smoothstep(1.055, 1.45, u) +
    0.22 * detailNoise * smoothstep(1.0, 1.2, u);

  // Scenic rocky bluff/ridge on the NW side around (-26, -24)
  const dxB = x - -26;
  const dzB = z - -24;
  const cosB = Math.cos(0.6);
  const sinB = Math.sin(0.6);
  const rxB = dxB * cosB + dzB * sinB;
  const rzB = -dxB * sinB + dzB * cosB;
  const bluffDist = Math.hypot(rxB / 13.5, rzB / 9.5);
  const bluffNoise = fbm2D(x * 0.08, z * 0.08, 3, 2.0, 0.5, 91);
  const bluffLift = (1 - smoothstep(0.0, 1.0, bluffDist)) * (6.9 + 1.05 * bluffNoise);

  let h = beachHeight + interiorLift + beachDetail + interiorDetail + seabed + bluffLift;

  // Fresh spring basin + elevated containment rim
  const sd = getSpringNormDist(x, z);
  if (sd < 2.3) {
    const rimNoise = fbm2D(x * 0.14, z * 0.14, 2, 2.0, 0.5, 73);
    const rimFloor = 3.05 + Math.max(0, rimNoise * 0.25);
    const rimBlend = 1 - smoothstep(1.38, 2.25, sd);
    h = lerp(h, Math.max(h, rimFloor), rimBlend);

    const carve = 1 - smoothstep(0.55, 1.14, sd);
    const basinDepth = 1.45 + 0.06 * fbm2D(x * 0.2, z * 0.2, 2, 2.0, 0.5, 113);
    h = lerp(h, basinDepth, carve);
  }

  return h;
}

export function getTerrainNormal(x: number, z: number): Vec3 {
  const eps = 0.35;
  const hL = getTerrainHeight(x - eps, z);
  const hR = getTerrainHeight(x + eps, z);
  const hD = getTerrainHeight(x, z - eps);
  const hU = getTerrainHeight(x, z + eps);

  const nx = hL - hR;
  const ny = 2 * eps;
  const nz = hD - hU;
  const len = Math.hypot(nx, ny, nz) || 1;

  return {
    x: nx / len,
    y: ny / len,
    z: nz / len,
  };
}

export function getTerrainSlope(x: number, z: number): number {
  const n = getTerrainNormal(x, z);
  return 1 - n.y;
}

export function isInFreshSpring(x: number, z: number): boolean {
  const sd = getSpringNormDist(x, z);
  if (sd >= 1.0) return false;
  return getTerrainHeight(x, z) < SPRING_WATER_Y;
}

export function isNearFreshSpring(x: number, z: number, margin = 2.6): boolean {
  const dx = (x - SPRING_CENTER.x) / (SPRING_RX + margin);
  const dz = (z - SPRING_CENTER.z) / (SPRING_RZ + margin);
  return Math.hypot(dx, dz) <= 1.0;
}

export function isNearOceanWater(x: number, z: number): boolean {
  if (isNearFreshSpring(x, z, 0.5)) return false;
  return getTerrainHeight(x, z) <= WATER_LEVEL + 0.85;
}

export function getTerrainBiome(x: number, z: number): TerrainBiome {
  const h = getTerrainHeight(x, z);
  const sd = getSpringNormDist(x, z);
  if (sd < 1.0 && h < SPRING_WATER_Y + 0.1) {
    return 'spring_bed';
  }
  if (h < WATER_LEVEL - 0.15) {
    return 'seabed';
  }
  if (h < WATER_LEVEL + 0.35) {
    return 'wet_sand';
  }
  const slope = getTerrainSlope(x, z);
  if (h < 2.25 && slope < 0.25) {
    return 'sand';
  }
  if (slope > 0.24 || h > 6.3) {
    return 'rock';
  }
  return 'grass';
}
