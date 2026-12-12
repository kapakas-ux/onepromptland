import * as THREE from 'three';
import { getTerrainHeight, SPRING_CENTER, SPRING_RX, SPRING_RZ, SPRING_WATER_Y, WATER_LEVEL, WORLD_SIZE } from '../core/islandMath';
import { clamp, fbm2D, lerp, mulberry32, smoothstep } from '../core/noise';

export interface TextureBundle {
  terrainAlbedo: THREE.CanvasTexture;
  terrainBump: THREE.CanvasTexture;
  terrainRoughness: THREE.CanvasTexture;
  palmBark: THREE.CanvasTexture;
  palmBarkBump: THREE.CanvasTexture;
  palmFrond: THREE.CanvasTexture;
  palmWood: THREE.CanvasTexture;
  thatch: THREE.CanvasTexture;
  rock: THREE.CanvasTexture;
  rockBump: THREE.CanvasTexture;
  cowBlackWhite: THREE.CanvasTexture;
  cowBrownWhite: THREE.CanvasTexture;
  pigSkin: THREE.CanvasTexture;
  chickenWhite: THREE.CanvasTexture;
  chickenBrown: THREE.CanvasTexture;
  mushroomRed: THREE.CanvasTexture;
  mushroomBlue: THREE.CanvasTexture;
  softParticle: THREE.CanvasTexture;
}

function makeCanvas(width: number, height: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Failed to acquire 2D canvas context for procedural texture generation');
  }
  return [canvas, ctx];
}

function finalizeTexture(
  canvas: HTMLCanvasElement,
  isColor: boolean,
  maxAnisotropy: number,
  wrapS: THREE.Wrapping = THREE.RepeatWrapping,
  wrapT: THREE.Wrapping = THREE.RepeatWrapping,
): THREE.CanvasTexture {
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = isColor ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  tex.wrapS = wrapS;
  tex.wrapT = wrapT;
  tex.anisotropy = Math.max(1, maxAnisotropy);
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.needsUpdate = true;
  return tex;
}

function tileableFbm(u: number, v: number, freq: number, octaves: number, seed: number): number {
  const angleU = u * Math.PI * 2;
  const angleV = v * Math.PI * 2;
  const nx = Math.cos(angleU) * freq * 0.5 + Math.sin(angleV) * 0.35;
  const nz = Math.sin(angleU) * freq * 0.5 + Math.cos(angleV) * freq * 0.5;
  const nx2 = Math.cos(angleV) * freq * 0.5 - Math.sin(angleU) * 0.35;
  const nz2 = Math.sin(angleV) * freq * 0.5 + Math.cos(angleU) * freq * 0.5;
  return 0.5 * (fbm2D(nx, nz, octaves, 2.0, 0.5, seed) + fbm2D(nx2, nz2, octaves, 2.0, 0.5, seed + 53));
}

function fastHash2D(x: number, y: number): number {
  let n = Math.imul(x, 374761393) + Math.imul(y, 668265263);
  n = Math.imul(n ^ (n >>> 13), 1274126177);
  return ((n ^ (n >>> 16)) >>> 0) / 4294967295;
}

function createTerrainTextures(
  maxAnisotropy: number,
  size = 2048,
): {
  albedo: THREE.CanvasTexture;
  bump: THREE.CanvasTexture;
  roughness: THREE.CanvasTexture;
} {
  const gridRes = 512;
  const gridStride = gridRes + 1;
  const heights = new Float32Array(gridStride * gridStride);

  for (let gz = 0; gz <= gridRes; gz++) {
    const worldZ = (gz / gridRes - 0.5) * WORLD_SIZE;
    const rowOffset = gz * gridStride;
    for (let gx = 0; gx <= gridRes; gx++) {
      const worldX = (gx / gridRes - 0.5) * WORLD_SIZE;
      heights[rowOffset + gx] = getTerrainHeight(worldX, worldZ);
    }
  }

  const slopes = new Float32Array(gridStride * gridStride);
  const stepMeters = WORLD_SIZE / gridRes;
  const twoStep = stepMeters * 2;
  for (let gz = 0; gz <= gridRes; gz++) {
    const gz0 = Math.max(0, gz - 1);
    const gz1 = Math.min(gridRes, gz + 1);
    const dzDist = gz1 === gz0 ? stepMeters : (gz1 - gz0) * stepMeters;
    for (let gx = 0; gx <= gridRes; gx++) {
      const gx0 = Math.max(0, gx - 1);
      const gx1 = Math.min(gridRes, gx + 1);
      const dxDist = gx1 === gx0 ? stepMeters : (gx1 - gx0) * stepMeters;
      const dhdx = (heights[gz * gridStride + gx1] - heights[gz * gridStride + gx0]) / (dxDist || twoStep);
      const dhdz = (heights[gz1 * gridStride + gx] - heights[gz0 * gridStride + gx]) / (dzDist || twoStep);
      const ny = 1 / Math.sqrt(dhdx * dhdx + 1 + dhdz * dhdz);
      slopes[gz * gridStride + gx] = 1 - ny;
    }
  }

  const [albedoCanvas, albedoCtx] = makeCanvas(size, size);
  const [bumpCanvas, bumpCtx] = makeCanvas(size, size);
  const [roughCanvas, roughCtx] = makeCanvas(size, size);

  const albedoImg = albedoCtx.createImageData(size, size);
  const bumpImg = bumpCtx.createImageData(size, size);
  const roughImg = roughCtx.createImageData(size, size);

  const aData = albedoImg.data;
  const bData = bumpImg.data;
  const rData = roughImg.data;

  const invSize = 1 / size;
  const invRx = 1 / SPRING_RX;
  const invRz = 1 / SPRING_RZ;

  for (let py = 0; py < size; py++) {
    const vNorm = py * invSize;
    const worldZ = (vNorm - 0.5) * WORLD_SIZE;
    const gzF = vNorm * gridRes;
    const gz0 = Math.min(gridRes - 1, Math.floor(gzF));
    const gz1 = gz0 + 1;
    const fz = gzF - gz0;
    const row0 = gz0 * gridStride;
    const row1 = gz1 * gridStride;
    const dzSpring = (worldZ - SPRING_CENTER.z) * invRz;

    for (let px = 0; px < size; px++) {
      const uNorm = px * invSize;
      const worldX = (uNorm - 0.5) * WORLD_SIZE;
      const gxF = uNorm * gridRes;
      const gx0 = Math.min(gridRes - 1, Math.floor(gxF));
      const gx1 = gx0 + 1;
      const fx = gxF - gx0;

      const h00 = heights[row0 + gx0];
      const h10 = heights[row0 + gx1];
      const h01 = heights[row1 + gx0];
      const h11 = heights[row1 + gx1];
      const h = lerp(lerp(h00, h10, fx), lerp(h01, h11, fx), fz);

      const s00 = slopes[row0 + gx0];
      const s10 = slopes[row0 + gx1];
      const s01 = slopes[row1 + gx0];
      const s11 = slopes[row1 + gx1];
      const slope = lerp(lerp(s00, s10, fx), lerp(s01, s11, fx), fz);

      const dxSpring = (worldX - SPRING_CENTER.x) * invRx;
      const sd = Math.sqrt(dxSpring * dxSpring + dzSpring * dzSpring);

      // Multi-scale procedural detail aligned in world space
      const grain = fastHash2D(px, py) * 2 - 1;
      const coarse = Math.sin(worldX * 0.21 + Math.cos(worldZ * 0.17) * 1.4) *
        Math.cos(worldZ * 0.19 - Math.sin(worldX * 0.15) * 1.3);
      const med = Math.sin(worldX * 0.87 + worldZ * 0.63) * Math.cos(worldZ * 0.91 - worldX * 0.54);
      const fine = Math.sin(worldX * 3.1 + worldZ * 2.4) * 0.5 + grain * 0.5;

      // Base dry sand
      let r = 223 + coarse * 10 + med * 6 + grain * 8;
      let g = 201 + coarse * 9 + med * 5 + grain * 7;
      let b = 152 + coarse * 7 + med * 4 + grain * 6;
      let bump = 128 + fine * 16 + med * 10;
      let rough = 222 + grain * 10;

      // Wet shoreline sand (h < WATER_LEVEL + 0.35) and seabed (h < WATER_LEVEL - 0.15)
      if (h < WATER_LEVEL + 0.55) {
        const wetT = 1 - smoothstep(WATER_LEVEL + 0.12, WATER_LEVEL + 0.52, h);
        const ripple = Math.sin(h * 18.0 + coarse * 2.2) * 0.5 + 0.5;
        const wr = 152 + ripple * 12 + grain * 5;
        const wg = 132 + ripple * 10 + grain * 5;
        const wb = 96 + ripple * 7 + grain * 4;
        r = lerp(r, wr, wetT);
        g = lerp(g, wg, wetT);
        b = lerp(b, wb, wetT);
        bump = lerp(bump, 120 + ripple * 22 + fine * 6, wetT);
        rough = lerp(rough, 52 + grain * 8, wetT);

        if (h < WATER_LEVEL - 0.05) {
          const seaT = smoothstep(WATER_LEVEL - 0.05, WATER_LEVEL - 0.75, h);
          const reefTint = Math.max(0, coarse) * 14;
          r = lerp(r, 114 - reefTint * 0.4 + grain * 5, seaT);
          g = lerp(g, 118 + reefTint * 0.5 + grain * 5, seaT);
          b = lerp(b, 92 + reefTint * 0.3 + grain * 4, seaT);
          rough = lerp(rough, 175, seaT);
        }
      }

      // Grass meadow transition (matches getTerrainBiome: h >= 2.25 or slope >= 0.25)
      const grassElevT = smoothstep(1.85, 2.55, h);
      if (grassElevT > 0.001) {
        const patch = 0.5 + 0.5 * Math.sin(worldX * 0.13 + Math.sin(worldZ * 0.11) * 1.9);
        const blade = Math.sin(worldX * 4.3 + grain * 1.4) * Math.cos(worldZ * 4.1 - grain * 1.1);
        const gr = lerp(68, 108, patch) + coarse * 10 + blade * 9 + grain * 7;
        const gg = lerp(118, 146, patch) + coarse * 11 + blade * 11 + grain * 8;
        const gb = lerp(52, 66, patch) + coarse * 6 + blade * 5 + grain * 5;
        r = lerp(r, gr, grassElevT);
        g = lerp(g, gg, grassElevT);
        b = lerp(b, gb, grassElevT);
        bump = lerp(bump, 134 + blade * 24 + med * 14 + grain * 10, grassElevT);
        rough = lerp(rough, 212 + grain * 12, grassElevT);
      }

      // Rocky NW bluff & steep slopes (matches getTerrainBiome: slope > 0.24 || h > 6.3)
      const rockSlopeT = smoothstep(0.18, 0.30, slope);
      const rockHighT = smoothstep(5.8, 6.9, h);
      const rockT = Math.max(rockSlopeT, rockHighT);
      if (rockT > 0.001) {
        const strata = Math.sin(h * 3.8 + worldX * 0.18 + worldZ * 0.14);
        const crag = Math.abs(Math.sin(worldX * 0.95 + worldZ * 0.72) * Math.cos(worldZ * 1.1 - worldX * 0.65));
        const lichen = smoothstep(0.45, 0.85, coarse) * (1 - rockSlopeT * 0.6);
        let rr = 96 + strata * 16 - crag * 22 + grain * 10;
        let rg = 93 + strata * 15 - crag * 20 + grain * 10;
        let rb = 90 + strata * 14 - crag * 18 + grain * 9;
        rr = lerp(rr, 82, lichen * 0.45);
        rg = lerp(rg, 98, lichen * 0.45);
        rb = lerp(rb, 68, lichen * 0.45);
        r = lerp(r, rr, rockT);
        g = lerp(g, rg, rockT);
        b = lerp(b, rb, rockT);
        bump = lerp(bump, 138 + strata * 28 - crag * 44 + grain * 16, rockT);
        rough = lerp(rough, 194 + crag * 24 + grain * 10, rockT);
      }

      // Freshwater spring mossy pebble bed (matches getTerrainBiome: sd < 1.0 && h < SPRING_WATER_Y + 0.1)
      if (sd < 1.18 && h < SPRING_WATER_Y + 0.35) {
        const springRingT = 1 - smoothstep(0.92, 1.16, sd);
        const springDepthT = 1 - smoothstep(SPRING_WATER_Y - 0.15, SPRING_WATER_Y + 0.32, h);
        const springT = springRingT * springDepthT;
        if (springT > 0.001) {
          // Organic river pebbles + mossy stone speckles
          const pCellX = Math.floor(worldX * 4.5);
          const pCellZ = Math.floor(worldZ * 4.5);
          const pFx = worldX * 4.5 - pCellX - 0.5;
          const pFz = worldZ * 4.5 - pCellZ - 0.5;
          const pRand = fastHash2D(pCellX + 1000, pCellZ + 1000);
          const pDist = Math.hypot(pFx + (pRand - 0.5) * 0.35, pFz + (fastHash2D(pCellZ, pCellX) - 0.5) * 0.35);
          const pebble = 1 - smoothstep(0.22, 0.48, pDist);
          const moss = smoothstep(0.15, 0.7, med * 0.5 + 0.5);

          const sr = lerp(118, 92 + pRand * 45, pebble) - moss * 26 + grain * 6;
          const sg = lerp(128, 108 + pRand * 40, pebble) + moss * 14 + grain * 6;
          const sb = lerp(96, 86 + pRand * 32, pebble) - moss * 18 + grain * 5;

          r = lerp(r, sr, springT);
          g = lerp(g, sg, springT);
          b = lerp(b, sb, springT);
          bump = lerp(bump, 108 + pebble * 56 + grain * 8, springT);
          rough = lerp(rough, lerp(115, 78, pebble), springT);
        }
      }

      const idx = (py * size + px) * 4;
      aData[idx] = clamp(Math.round(r), 0, 255);
      aData[idx + 1] = clamp(Math.round(g), 0, 255);
      aData[idx + 2] = clamp(Math.round(b), 0, 255);
      aData[idx + 3] = 255;

      const bVal = clamp(Math.round(bump), 0, 255);
      bData[idx] = bVal;
      bData[idx + 1] = bVal;
      bData[idx + 2] = bVal;
      bData[idx + 3] = 255;

      const rVal = clamp(Math.round(rough), 0, 255);
      rData[idx] = rVal;
      rData[idx + 1] = rVal;
      rData[idx + 2] = rVal;
      rData[idx + 3] = 255;
    }
  }

  albedoCtx.putImageData(albedoImg, 0, 0);
  bumpCtx.putImageData(bumpImg, 0, 0);
  roughCtx.putImageData(roughImg, 0, 0);

  return {
    albedo: finalizeTexture(albedoCanvas, true, maxAnisotropy, THREE.ClampToEdgeWrapping, THREE.ClampToEdgeWrapping),
    bump: finalizeTexture(bumpCanvas, false, maxAnisotropy, THREE.ClampToEdgeWrapping, THREE.ClampToEdgeWrapping),
    roughness: finalizeTexture(roughCanvas, false, maxAnisotropy, THREE.ClampToEdgeWrapping, THREE.ClampToEdgeWrapping),
  };
}

function createPalmBarkTextures(maxAnisotropy: number): {
  albedo: THREE.CanvasTexture;
  bump: THREE.CanvasTexture;
} {
  const size = 512;
  const [albedoCanvas, albedoCtx] = makeCanvas(size, size);
  const [bumpCanvas, bumpCtx] = makeCanvas(size, size);
  const aImg = albedoCtx.createImageData(size, size);
  const bImg = bumpCtx.createImageData(size, size);

  for (let py = 0; py < size; py++) {
    const v = py / size;
    const ringPhase = v * 14.0;
    const ringFrac = ringPhase - Math.floor(ringPhase);
    const ringRidge = smoothstep(0.0, 0.14, ringFrac) * (1 - smoothstep(0.14, 0.42, ringFrac));
    const ringCrease = 1 - smoothstep(0.0, 0.12, ringFrac);

    for (let px = 0; px < size; px++) {
      const u = px / size;
      const fiber = tileableFbm(u, v, 18, 3, 211);
      const streak = Math.sin(u * Math.PI * 2 * 44 + fiber * 3.5) * 0.5 + 0.5;
      const patch = tileableFbm(u, v, 5, 3, 223);
      const waveOffset = Math.sin(u * Math.PI * 2 * 3 + patch * 4.0) * 0.04;
      const localRing = ((v + waveOffset) * 14.0) % 1;
      const localRidge = smoothstep(0.0, 0.15, localRing) * (1 - smoothstep(0.15, 0.45, localRing));

      const baseShade = 0.72 + patch * 0.22 + streak * 0.12 - ringCrease * 0.22 + localRidge * 0.14;
      const r = clamp(Math.round(132 * baseShade + ringRidge * 18), 0, 255);
      const g = clamp(Math.round(104 * baseShade + ringRidge * 13), 0, 255);
      const b = clamp(Math.round(74 * baseShade + ringRidge * 9), 0, 255);

      const bump = clamp(Math.round(128 + localRidge * 64 - ringCrease * 55 + (streak - 0.5) * 32 + fiber * 24), 0, 255);

      const idx = (py * size + px) * 4;
      aImg.data[idx] = r;
      aImg.data[idx + 1] = g;
      aImg.data[idx + 2] = b;
      aImg.data[idx + 3] = 255;

      bImg.data[idx] = bump;
      bImg.data[idx + 1] = bump;
      bImg.data[idx + 2] = bump;
      bImg.data[idx + 3] = 255;
    }
  }

  albedoCtx.putImageData(aImg, 0, 0);
  bumpCtx.putImageData(bImg, 0, 0);
  return {
    albedo: finalizeTexture(albedoCanvas, true, maxAnisotropy),
    bump: finalizeTexture(bumpCanvas, false, maxAnisotropy),
  };
}

function createPalmFrondTexture(maxAnisotropy: number): THREE.CanvasTexture {
  const size = 512;
  const [canvas, ctx] = makeCanvas(size, size);
  ctx.clearRect(0, 0, size, size);

  // Draw central spine (rachis) from bottom (y = size) to top (y = 14)
  const spineGrad = ctx.createLinearGradient(0, size, 0, 12);
  spineGrad.addColorStop(0, '#7c8a3b');
  spineGrad.addColorStop(0.45, '#598229');
  spineGrad.addColorStop(1, '#79a838');

  ctx.strokeStyle = spineGrad;
  ctx.lineCap = 'round';
  for (let y = size - 6; y >= 18; y -= 4) {
    const t = 1 - y / size;
    ctx.lineWidth = lerp(11, 2.2, t);
    ctx.beginPath();
    ctx.moveTo(size * 0.5, y + 3);
    ctx.lineTo(size * 0.5, y - 3);
    ctx.stroke();
  }

  // Draw serrated palm leaflets on both sides
  const leafletCount = 30;
  for (let i = 0; i < leafletCount; i++) {
    const t = (i + 0.5) / leafletCount;
    const baseY = lerp(size - 26, 26, t);
    const span = Math.sin(Math.pow(t, 0.72) * Math.PI * 0.96) * (size * 0.45) + 18;
    const droop = lerp(18, 42, t);
    const width = lerp(14, 7, t);

    for (const side of [-1, 1] as const) {
      const tipX = size * 0.5 + side * span;
      const tipY = baseY - lerp(34, 16, t) + droop * 0.35;
      const ctrlX = size * 0.5 + side * span * 0.58;
      const ctrlY = baseY - lerp(38, 22, t);

      const leafGrad = ctx.createLinearGradient(size * 0.5, baseY, tipX, tipY);
      const toneShift = (i % 3) * 8;
      leafGrad.addColorStop(0, `rgb(${46 + toneShift}, ${106 + toneShift}, 32)`);
      leafGrad.addColorStop(0.6, `rgb(${64 + toneShift}, ${134 + toneShift}, 40)`);
      leafGrad.addColorStop(0.92, `rgb(${98 + toneShift}, ${156 + toneShift}, 46)`);
      leafGrad.addColorStop(1, 'rgb(142, 168, 62)');

      ctx.fillStyle = leafGrad;
      ctx.beginPath();
      ctx.moveTo(size * 0.5, baseY + width * 0.42);
      ctx.quadraticCurveTo(ctrlX, ctrlY + width * 0.48, tipX, tipY);
      ctx.quadraticCurveTo(ctrlX, ctrlY - width * 0.48, size * 0.5, baseY - width * 0.42);
      ctx.closePath();
      ctx.fill();

      // Subtle central vein per leaflet
      ctx.strokeStyle = 'rgba(130, 178, 68, 0.42)';
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(size * 0.5, baseY);
      ctx.quadraticCurveTo(ctrlX, ctrlY, tipX, tipY);
      ctx.stroke();
    }
  }

  return finalizeTexture(
    canvas,
    true,
    maxAnisotropy,
    THREE.ClampToEdgeWrapping,
    THREE.ClampToEdgeWrapping,
  );
}

function createPalmWoodTexture(maxAnisotropy: number): THREE.CanvasTexture {
  const size = 512;
  const [canvas, ctx] = makeCanvas(size, size);
  const img = ctx.createImageData(size, size);

  for (let py = 0; py < size; py++) {
    const v = py / size;
    for (let px = 0; px < size; px++) {
      const u = px / size;
      const n1 = tileableFbm(u, v, 8, 3, 307);
      const grain = Math.sin((u * 26 + n1 * 2.2) * Math.PI * 2) * 0.5 + 0.5;
      const fine = Math.sin((u * 90 + n1 * 4.5) * Math.PI * 2) * 0.5 + 0.5;
      const speckle = fastHash2D(px, py) * 0.08;

      const shade = 0.72 + grain * 0.22 + fine * 0.1 + n1 * 0.12 - speckle;
      const idx = (py * size + px) * 4;
      img.data[idx] = clamp(Math.round(176 * shade), 0, 255);
      img.data[idx + 1] = clamp(Math.round(126 * shade), 0, 255);
      img.data[idx + 2] = clamp(Math.round(74 * shade), 0, 255);
      img.data[idx + 3] = 255;
    }
  }

  ctx.putImageData(img, 0, 0);
  return finalizeTexture(canvas, true, maxAnisotropy);
}

function createThatchTexture(maxAnisotropy: number): THREE.CanvasTexture {
  const size = 512;
  const [canvas, ctx] = makeCanvas(size, size);
  ctx.fillStyle = '#8b7748';
  ctx.fillRect(0, 0, size, size);

  const rand = mulberry32(419);
  const rows = 14;
  for (let row = 0; row < rows; row++) {
    const baseY = (row / rows) * size;
    for (let i = 0; i < 130; i++) {
      const x = rand() * size;
      const y = baseY + (rand() - 0.3) * (size / rows);
      const len = 34 + rand() * 34;
      const angle = (rand() - 0.5) * 0.34;
      const isGreen = rand() < 0.22;
      const tone = 0.78 + rand() * 0.42;

      const r = isGreen ? Math.round(92 * tone) : Math.round(166 * tone);
      const g = isGreen ? Math.round(118 * tone) : Math.round(140 * tone);
      const b = isGreen ? Math.round(52 * tone) : Math.round(78 * tone);

      ctx.strokeStyle = `rgb(${clamp(r, 0, 255)}, ${clamp(g, 0, 255)}, ${clamp(b, 0, 255)})`;
      ctx.lineWidth = 2.2 + rand() * 2.4;
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(x + Math.sin(angle) * len, y + Math.cos(angle) * len);
      ctx.stroke();

      // Seamless wrap across horizontal/vertical borders
      if (x + Math.sin(angle) * len > size || x < 24) {
        const ox = x < size * 0.5 ? x + size : x - size;
        ctx.beginPath();
        ctx.moveTo(ox, y);
        ctx.lineTo(ox + Math.sin(angle) * len, y + Math.cos(angle) * len);
        ctx.stroke();
      }
      if (y + Math.cos(angle) * len > size) {
        ctx.beginPath();
        ctx.moveTo(x, y - size);
        ctx.lineTo(x + Math.sin(angle) * len, y - size + Math.cos(angle) * len);
        ctx.stroke();
      }
    }
  }

  return finalizeTexture(canvas, true, maxAnisotropy);
}

function createRockTextures(maxAnisotropy: number): {
  albedo: THREE.CanvasTexture;
  bump: THREE.CanvasTexture;
} {
  const size = 512;
  const [albedoCanvas, albedoCtx] = makeCanvas(size, size);
  const [bumpCanvas, bumpCtx] = makeCanvas(size, size);
  const aImg = albedoCtx.createImageData(size, size);
  const bImg = bumpCtx.createImageData(size, size);

  for (let py = 0; py < size; py++) {
    const v = py / size;
    for (let px = 0; px < size; px++) {
      const u = px / size;
      const macro = tileableFbm(u, v, 6, 4, 503);
      const detail = tileableFbm(u, v, 20, 3, 521);
      const crack = Math.abs(tileableFbm(u + 0.15, v + 0.35, 10, 3, 541));
      const crackMask = 1 - smoothstep(0.02, 0.14, crack);
      const mineral = fastHash2D(px, py);

      const base = 92 + macro * 26 + detail * 18 - crackMask * 38 + (mineral - 0.5) * 16;
      const warm = macro > 0.1 ? (macro - 0.1) * 14 : 0;

      const idx = (py * size + px) * 4;
      aImg.data[idx] = clamp(Math.round(base + warm), 0, 255);
      aImg.data[idx + 1] = clamp(Math.round(base + warm * 0.4), 0, 255);
      aImg.data[idx + 2] = clamp(Math.round(base + 3), 0, 255);
      aImg.data[idx + 3] = 255;

      const bump = clamp(Math.round(128 + macro * 48 + detail * 38 - crackMask * 72 + (mineral - 0.5) * 18), 0, 255);
      bImg.data[idx] = bump;
      bImg.data[idx + 1] = bump;
      bImg.data[idx + 2] = bump;
      bImg.data[idx + 3] = 255;
    }
  }

  albedoCtx.putImageData(aImg, 0, 0);
  bumpCtx.putImageData(bImg, 0, 0);
  return {
    albedo: finalizeTexture(albedoCanvas, true, maxAnisotropy),
    bump: finalizeTexture(bumpCanvas, false, maxAnisotropy),
  };
}

function createCowTexture(
  baseRgb: [number, number, number],
  patchRgb: [number, number, number],
  seed: number,
  maxAnisotropy: number,
): THREE.CanvasTexture {
  const size = 256;
  const [canvas, ctx] = makeCanvas(size, size);
  const img = ctx.createImageData(size, size);

  for (let py = 0; py < size; py++) {
    const v = py / size;
    for (let px = 0; px < size; px++) {
      const u = px / size;
      const n = tileableFbm(u, v, 3.6, 3, seed);
      const fur = fastHash2D(px, py) * 12 - 6;
      const patchT = smoothstep(0.06, 0.14, n);

      const idx = (py * size + px) * 4;
      img.data[idx] = clamp(Math.round(lerp(baseRgb[0], patchRgb[0], patchT) + fur), 0, 255);
      img.data[idx + 1] = clamp(Math.round(lerp(baseRgb[1], patchRgb[1], patchT) + fur), 0, 255);
      img.data[idx + 2] = clamp(Math.round(lerp(baseRgb[2], patchRgb[2], patchT) + fur), 0, 255);
      img.data[idx + 3] = 255;
    }
  }

  ctx.putImageData(img, 0, 0);
  return finalizeTexture(canvas, true, maxAnisotropy);
}

function createPigSkinTexture(maxAnisotropy: number): THREE.CanvasTexture {
  const size = 256;
  const [canvas, ctx] = makeCanvas(size, size);
  const img = ctx.createImageData(size, size);

  for (let py = 0; py < size; py++) {
    const v = py / size;
    for (let px = 0; px < size; px++) {
      const u = px / size;
      const mottle = tileableFbm(u, v, 5, 3, 631);
      const bristle = fastHash2D(px, py) * 10 - 5;
      const mudSpot = smoothstep(0.32, 0.58, mottle) * 0.25;

      const idx = (py * size + px) * 4;
      img.data[idx] = clamp(Math.round(lerp(228, 178, mudSpot) + mottle * 12 + bristle), 0, 255);
      img.data[idx + 1] = clamp(Math.round(lerp(174, 134, mudSpot) + mottle * 10 + bristle), 0, 255);
      img.data[idx + 2] = clamp(Math.round(lerp(164, 118, mudSpot) + mottle * 9 + bristle), 0, 255);
      img.data[idx + 3] = 255;
    }
  }

  ctx.putImageData(img, 0, 0);
  return finalizeTexture(canvas, true, maxAnisotropy);
}

function createChickenTexture(
  primaryColor: string,
  accentColor: string,
  highlightColor: string,
  maxAnisotropy: number,
): THREE.CanvasTexture {
  const size = 256;
  const [canvas, ctx] = makeCanvas(size, size);
  ctx.fillStyle = primaryColor;
  ctx.fillRect(0, 0, size, size);

  const rows = 16;
  const cols = 12;
  const stepY = size / rows;
  const stepX = size / cols;

  for (let r = -1; r <= rows; r++) {
    const offsetX = (r % 2) * (stepX * 0.5);
    for (let c = -1; c <= cols + 1; c++) {
      const cx = c * stepX + offsetX;
      const cy = r * stepY;

      ctx.fillStyle = (r + c) % 3 === 0 ? accentColor : primaryColor;
      ctx.beginPath();
      ctx.arc(cx, cy, stepX * 0.62, 0, Math.PI, false);
      ctx.fill();

      ctx.strokeStyle = highlightColor;
      ctx.lineWidth = 1.3;
      ctx.beginPath();
      ctx.arc(cx, cy, stepX * 0.58, 0.12 * Math.PI, 0.88 * Math.PI, false);
      ctx.stroke();
    }
  }

  return finalizeTexture(canvas, true, maxAnisotropy);
}

function createMushroomRedTexture(maxAnisotropy: number): THREE.CanvasTexture {
  const size = 256;
  const [canvas, ctx] = makeCanvas(size, size);

  const grad = ctx.createRadialGradient(size * 0.5, size * 0.5, size * 0.06, size * 0.5, size * 0.5, size * 0.52);
  grad.addColorStop(0, '#ff3528');
  grad.addColorStop(0.55, '#d91b14');
  grad.addColorStop(1, '#8c0d0a');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);

  const rand = mulberry32(733);
  for (let i = 0; i < 42; i++) {
    const angle = rand() * Math.PI * 2;
    const dist = (0.12 + Math.pow(rand(), 0.72) * 0.8) * (size * 0.45);
    const sx = size * 0.5 + Math.cos(angle) * dist;
    const sy = size * 0.5 + Math.sin(angle) * dist;
    const rad = lerp(11, 5, dist / (size * 0.45)) * (0.75 + rand() * 0.55);

    ctx.fillStyle = 'rgba(255, 245, 224, 0.94)';
    ctx.beginPath();
    ctx.ellipse(sx, sy, rad, rad * (0.78 + rand() * 0.35), rand() * Math.PI, 0, Math.PI * 2);
    ctx.fill();
  }

  return finalizeTexture(canvas, true, maxAnisotropy, THREE.ClampToEdgeWrapping, THREE.ClampToEdgeWrapping);
}

function createMushroomBlueTexture(maxAnisotropy: number): THREE.CanvasTexture {
  const size = 256;
  const [canvas, ctx] = makeCanvas(size, size);

  const grad = ctx.createRadialGradient(size * 0.5, size * 0.5, size * 0.04, size * 0.5, size * 0.5, size * 0.52);
  grad.addColorStop(0, '#72c4ff');
  grad.addColorStop(0.42, '#2d5bff');
  grad.addColorStop(0.78, '#4a21b8');
  grad.addColorStop(1, '#1c1157');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);

  // Radial iridescent striations
  const rand = mulberry32(857);
  for (let i = 0; i < 64; i++) {
    const angle = (i / 64) * Math.PI * 2 + (rand() - 0.5) * 0.06;
    const r0 = size * (0.12 + rand() * 0.08);
    const r1 = size * (0.44 + rand() * 0.08);
    ctx.strokeStyle = i % 2 === 0 ? 'rgba(130, 232, 255, 0.35)' : 'rgba(195, 130, 255, 0.28)';
    ctx.lineWidth = 1.4 + rand() * 1.4;
    ctx.beginPath();
    ctx.moveTo(size * 0.5 + Math.cos(angle) * r0, size * 0.5 + Math.sin(angle) * r0);
    ctx.lineTo(size * 0.5 + Math.cos(angle) * r1, size * 0.5 + Math.sin(angle) * r1);
    ctx.stroke();
  }

  // Bioluminescent mystic flecks
  for (let i = 0; i < 28; i++) {
    const angle = rand() * Math.PI * 2;
    const dist = (0.14 + rand() * 0.72) * size * 0.45;
    const sx = size * 0.5 + Math.cos(angle) * dist;
    const sy = size * 0.5 + Math.sin(angle) * dist;
    ctx.fillStyle = 'rgba(165, 245, 255, 0.75)';
    ctx.beginPath();
    ctx.arc(sx, sy, 1.8 + rand() * 2.5, 0, Math.PI * 2);
    ctx.fill();
  }

  return finalizeTexture(canvas, true, maxAnisotropy, THREE.ClampToEdgeWrapping, THREE.ClampToEdgeWrapping);
}

function createSoftParticleTexture(maxAnisotropy: number): THREE.CanvasTexture {
  const size = 128;
  const [canvas, ctx] = makeCanvas(size, size);
  const grad = ctx.createRadialGradient(size * 0.5, size * 0.5, 0, size * 0.5, size * 0.5, size * 0.5);
  grad.addColorStop(0, 'rgba(255, 255, 255, 1.0)');
  grad.addColorStop(0.28, 'rgba(255, 248, 235, 0.82)');
  grad.addColorStop(0.62, 'rgba(255, 225, 190, 0.28)');
  grad.addColorStop(1, 'rgba(255, 225, 190, 0.0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);

  return finalizeTexture(canvas, true, maxAnisotropy, THREE.ClampToEdgeWrapping, THREE.ClampToEdgeWrapping);
}

export function createTextureBundle(maxAnisotropy: number, mobileQuality = false): TextureBundle {
  const terrainSize = mobileQuality ? 1024 : 2048;
  const terrain = createTerrainTextures(maxAnisotropy, terrainSize);
  const palmBark = createPalmBarkTextures(maxAnisotropy);
  const rock = createRockTextures(maxAnisotropy);

  return {
    terrainAlbedo: terrain.albedo,
    terrainBump: terrain.bump,
    terrainRoughness: terrain.roughness,
    palmBark: palmBark.albedo,
    palmBarkBump: palmBark.bump,
    palmFrond: createPalmFrondTexture(maxAnisotropy),
    palmWood: createPalmWoodTexture(maxAnisotropy),
    thatch: createThatchTexture(maxAnisotropy),
    rock: rock.albedo,
    rockBump: rock.bump,
    cowBlackWhite: createCowTexture([242, 238, 228], [32, 34, 38], 601, maxAnisotropy),
    cowBrownWhite: createCowTexture([244, 236, 222], [134, 72, 38], 613, maxAnisotropy),
    pigSkin: createPigSkinTexture(maxAnisotropy),
    chickenWhite: createChickenTexture('#f4efe4', '#e5dccb', 'rgba(210, 200, 185, 0.55)', maxAnisotropy),
    chickenBrown: createChickenTexture('#9c5a32', '#7a401f', 'rgba(182, 122, 74, 0.5)', maxAnisotropy),
    mushroomRed: createMushroomRedTexture(maxAnisotropy),
    mushroomBlue: createMushroomBlueTexture(maxAnisotropy),
    softParticle: createSoftParticleTexture(maxAnisotropy),
  };
}

export function disposeTextureBundle(bundle: TextureBundle): void {
  const textures: THREE.Texture[] = [
    bundle.terrainAlbedo,
    bundle.terrainBump,
    bundle.terrainRoughness,
    bundle.palmBark,
    bundle.palmBarkBump,
    bundle.palmFrond,
    bundle.palmWood,
    bundle.thatch,
    bundle.rock,
    bundle.rockBump,
    bundle.cowBlackWhite,
    bundle.cowBrownWhite,
    bundle.pigSkin,
    bundle.chickenWhite,
    bundle.chickenBrown,
    bundle.mushroomRed,
    bundle.mushroomBlue,
    bundle.softParticle,
  ];
  for (const tex of textures) {
    tex.dispose();
  }
}
