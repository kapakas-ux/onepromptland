import { describe, expect, it } from 'vitest';
import {
  PLAYER_SPAWN,
  SPRING_CENTER,
  SPRING_RX,
  SPRING_RZ,
  SPRING_WATER_Y,
  TERRAIN_SEGMENTS,
  WATER_LEVEL,
  WORLD_SIZE,
  getTerrainBiome,
  getTerrainHeight,
  getTerrainNormal,
  getTerrainSlope,
  isInFreshSpring,
  isNearFreshSpring,
  isNearOceanWater,
} from '../src/core/islandMath';

describe('islandMath', () => {
  it('exports expected world constants', () => {
    expect(WORLD_SIZE).toBe(240);
    expect(TERRAIN_SEGMENTS).toBe(180);
    expect(WATER_LEVEL).toBe(0);
    expect(SPRING_WATER_Y).toBe(2.35);
  });

  it('is deterministic and continuous across sample points', () => {
    const h1 = getTerrainHeight(10, -14);
    const h2 = getTerrainHeight(10, -14);
    expect(h1).toBe(h2);

    const hNearby = getTerrainHeight(10.05, -14.05);
    expect(Math.abs(h1 - hNearby)).toBeLessThan(0.15);
  });

  it('places PLAYER_SPAWN on dry sandy beach above water', () => {
    const h = getTerrainHeight(PLAYER_SPAWN.x, PLAYER_SPAWN.z);
    expect(h).toBeGreaterThanOrEqual(0.5);
    expect(h).toBeLessThanOrEqual(2.2);
    expect(getTerrainBiome(PLAYER_SPAWN.x, PLAYER_SPAWN.z)).toBe('sand');
    expect(isNearOceanWater(PLAYER_SPAWN.x, PLAYER_SPAWN.z)).toBe(false);
    expect(isInFreshSpring(PLAYER_SPAWN.x, PLAYER_SPAWN.z)).toBe(false);
  });

  it('slopes cleanly into seabed below -2.5m beyond r > 72m', () => {
    for (let deg = 0; deg < 360; deg += 30) {
      const rad = (deg * Math.PI) / 180;
      const h75 = getTerrainHeight(Math.cos(rad) * 75, Math.sin(rad) * 75);
      const h105 = getTerrainHeight(Math.cos(rad) * 105, Math.sin(rad) * 105);
      expect(h75).toBeLessThan(-2.5);
      expect(h105).toBeLessThan(-5.0);
      expect(h105).toBeGreaterThan(-7.5);
      expect(getTerrainBiome(Math.cos(rad) * 85, Math.sin(rad) * 85)).toBe('seabed');
      expect(isNearOceanWater(Math.cos(rad) * 85, Math.sin(rad) * 85)).toBe(true);
    }
  });

  it('has a rocky bluff/ridge on the NW side rising to ~8.0m-10.0m', () => {
    let maxNW = -Infinity;
    for (let x = -35; x <= -18; x += 2) {
      for (let z = -34; z <= -16; z += 2) {
        maxNW = Math.max(maxNW, getTerrainHeight(x, z));
      }
    }
    expect(maxNW).toBeGreaterThanOrEqual(7.8);
    expect(maxNW).toBeLessThanOrEqual(10.5);
    expect(getTerrainBiome(-26, -24)).toBe('rock');
  });

  it('carves the freshwater spring basin below SPRING_WATER_Y with a dry rim above 2.8m all around', () => {
    const centerH = getTerrainHeight(SPRING_CENTER.x, SPRING_CENTER.z);
    expect(centerH).toBeLessThan(SPRING_WATER_Y);
    expect(centerH).toBeCloseTo(1.45, 1);
    expect(isInFreshSpring(SPRING_CENTER.x, SPRING_CENTER.z)).toBe(true);
    expect(getTerrainBiome(SPRING_CENTER.x, SPRING_CENTER.z)).toBe('spring_bed');
    expect(isNearOceanWater(SPRING_CENTER.x, SPRING_CENTER.z)).toBe(false);

    // Check full 360-degree containment rim around the spring
    for (let deg = 0; deg < 360; deg += 15) {
      const rad = (deg * Math.PI) / 180;
      const rimX = SPRING_CENTER.x + Math.cos(rad) * SPRING_RX * 1.25;
      const rimZ = SPRING_CENTER.z + Math.sin(rad) * SPRING_RZ * 1.25;
      const rimH = getTerrainHeight(rimX, rimZ);
      expect(rimH).toBeGreaterThan(2.8);
      expect(isInFreshSpring(rimX, rimZ)).toBe(false);
      expect(isNearFreshSpring(rimX, rimZ)).toBe(true);
    }
  });

  it('returns unit terrain normals and non-negative slopes', () => {
    const normal = getTerrainNormal(0, 0);
    const mag = Math.hypot(normal.x, normal.y, normal.z);
    expect(mag).toBeCloseTo(1, 5);
    expect(normal.y).toBeGreaterThan(0);

    const slope = getTerrainSlope(0, 0);
    expect(slope).toBeGreaterThanOrEqual(0);
    expect(slope).toBeLessThan(1);
  });
});
