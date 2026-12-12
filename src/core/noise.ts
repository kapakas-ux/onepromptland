/**
 * Pure deterministic PRNG, smoothing helpers, and 2D gradient noise.
 * noise2D and fbm2D return values in [-1, 1].
 */

export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function clamp(val: number, min: number, max: number): number {
  if (val < min) return min;
  if (val > max) return max;
  return val;
}

export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

export function smoothstep(edge0: number, edge1: number, x: number): number {
  if (edge0 === edge1) return x < edge0 ? 0 : 1;
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

function quintic(t: number): number {
  return t * t * t * (t * (t * 6 - 15) + 10);
}

function hash2D(ix: number, iz: number, seed: number): number {
  let h = (Math.imul(ix, 374761393) + Math.imul(iz, 668265263) + Math.imul(seed, 1442695041)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h = h ^ (h >>> 16);
  return h >>> 0;
}

const GRADIENTS: readonly [number, number][] = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
  [Math.SQRT1_2, Math.SQRT1_2],
  [-Math.SQRT1_2, Math.SQRT1_2],
  [Math.SQRT1_2, -Math.SQRT1_2],
  [-Math.SQRT1_2, -Math.SQRT1_2],
];

function gradDot(ix: number, iz: number, dx: number, dz: number, seed: number): number {
  const g = GRADIENTS[hash2D(ix, iz, seed) & 7];
  return g[0] * dx + g[1] * dz;
}

/**
 * Smooth 2D gradient noise returning values in [-1, 1].
 */
export function noise2D(x: number, z: number, seed = 0): number {
  const x0 = Math.floor(x);
  const z0 = Math.floor(z);
  const x1 = x0 + 1;
  const z1 = z0 + 1;

  const fx = x - x0;
  const fz = z - z0;

  const u = quintic(fx);
  const v = quintic(fz);

  const n00 = gradDot(x0, z0, fx, fz, seed);
  const n10 = gradDot(x1, z0, fx - 1, fz, seed);
  const n01 = gradDot(x0, z1, fx, fz - 1, seed);
  const n11 = gradDot(x1, z1, fx - 1, fz - 1, seed);

  const nx0 = lerp(n00, n10, u);
  const nx1 = lerp(n01, n11, u);
  // Scale factor ~1.35 maps max gradient dot product nicely within [-1, 1]
  return clamp(lerp(nx0, nx1, v) * 1.35, -1, 1);
}

/**
 * Multi-octave fractional Brownian motion in [-1, 1].
 */
export function fbm2D(
  x: number,
  z: number,
  octaves = 4,
  lacunarity = 2.0,
  gain = 0.5,
  seed = 0,
): number {
  let sum = 0;
  let amplitude = 1;
  let frequency = 1;
  let maxAmplitude = 0;

  for (let i = 0; i < octaves; i++) {
    sum += amplitude * noise2D(x * frequency, z * frequency, seed + i * 101);
    maxAmplitude += amplitude;
    amplitude *= gain;
    frequency *= lacunarity;
  }

  return maxAmplitude > 0 ? clamp(sum / maxAmplitude, -1, 1) : 0;
}
