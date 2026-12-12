import * as THREE from 'three';
import {
  getTerrainBiome,
  getTerrainHeight,
  getTerrainNormal,
  getTerrainSlope,
  isInFreshSpring,
  isNearFreshSpring,
  PLAYER_SPAWN,
  SPRING_CENTER,
  SPRING_RX,
  SPRING_RZ,
  SPRING_WATER_Y,
  TERRAIN_SEGMENTS,
  WATER_LEVEL,
  WORLD_SIZE,
} from '../core/islandMath';
import { clamp, fbm2D, lerp, mulberry32 } from '../core/noise';
import type { SkyUpdateResult } from './sky';
import type { TextureBundle } from './textures';

export interface RockCollider {
  x: number;
  z: number;
  radius: number;
}

const GRASS_VERT = /* glsl */ `
attribute float aBladeHeight;
attribute float aBladeSeed;

uniform float uTime;
uniform float uTrip;

varying float vHeight;
varying vec3 vWorldPos;
varying vec3 vNormalW;
varying vec3 vInstanceCol;

void main() {
  vHeight = aBladeHeight;
  #ifdef USE_INSTANCING_COLOR
    vInstanceCol = instanceColor;
  #else
    vInstanceCol = vec3(0.32, 0.58, 0.22);
  #endif

  vec3 localPos = position;
  vec4 worldCenter = modelMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0);
  vec4 worldPos = modelMatrix * instanceMatrix * vec4(localPos, 1.0);

  // Wind gust waves travelling across the island
  float gust1 = sin(uTime * 1.85 + worldCenter.x * 0.24 + worldCenter.z * 0.19);
  float gust2 = cos(uTime * 2.9 - worldCenter.x * 0.42 + worldCenter.z * 0.37) * 0.45;
  float flutter = sin(uTime * 5.2 + aBladeSeed * 19.0) * 0.18;
  float bend = pow(aBladeHeight, 1.55);

  float windStrength = (0.14 + uTrip * 0.12) * bend;
  worldPos.x += (gust1 * 0.72 + gust2 * 0.45 + flutter) * windStrength;
  worldPos.z += (gust1 * 0.52 - gust2 * 0.55 + flutter * 0.7) * windStrength;
  worldPos.y -= abs(gust1 + gust2) * 0.035 * bend;

  vWorldPos = worldPos.xyz;
  vNormalW = normalize(mat3(modelMatrix) * mat3(instanceMatrix) * normal);

  gl_Position = projectionMatrix * viewMatrix * worldPos;
}
`;

const GRASS_FRAG = /* glsl */ `
uniform float uTime;
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform vec3 uAmbientColor;
uniform vec3 uFogColor;
uniform float uFogDensity;
uniform vec3 uFirePos;
uniform float uFireIntensity;
uniform float uTrip;

varying float vHeight;
varying vec3 vWorldPos;
varying vec3 vNormalW;
varying vec3 vInstanceCol;

void main() {
  vec3 viewVec = cameraPosition - vWorldPos;
  float viewDist = length(viewVec);
  vec3 V = viewVec / max(viewDist, 0.0001);

  vec3 N = normalize(vNormalW);
  if (!gl_FrontFacing) N = -N;
  // Blend upward normal for soft turf shading
  vec3 shadeN = normalize(mix(N, vec3(0.0, 1.0, 0.0), 0.58));

  float sunUp = clamp(uSunDir.y * 2.5 + 0.15, 0.0, 1.0);
  float ndotl = max(dot(shadeN, normalize(uSunDir)), 0.0);
  // Translucent backlit sun glow through grass tips
  float backlit = pow(max(dot(V, -normalize(uSunDir)), 0.0), 3.0) * vHeight * 0.55;

  // Root ambient occlusion -> sunlit golden-green tips
  vec3 rootCol = vInstanceCol * 0.42;
  vec3 tipCol = vInstanceCol * vec3(1.18, 1.24, 0.92);
  vec3 albedo = mix(rootCol, tipCol, smoothstep(0.0, 1.0, vHeight));

  if (uTrip > 0.001) {
    float wave = vWorldPos.x * 0.12 + vWorldPos.z * 0.12 - uTime * 1.4;
    vec3 neon = 0.5 + 0.5 * cos(wave + vec3(0.0, 2.094, 4.188));
    albedo = mix(albedo, albedo * (0.65 + neon * 0.95), uTrip * 0.55);
  }

  vec3 lighting = uAmbientColor * 0.72 + uSunColor * ((ndotl * 0.85 + backlit) * sunUp);

  // Warm campfire illumination
  if (uFireIntensity > 0.001) {
    vec3 toFire = uFirePos - vWorldPos;
    float d2 = dot(toFire, toFire);
    float atten = uFireIntensity / (1.0 + 0.085 * d2);
    float fireDiff = 0.45 + 0.55 * max(dot(shadeN, normalize(toFire)), 0.0);
    lighting += vec3(1.0, 0.52, 0.18) * (atten * fireDiff * 1.55);
  }

  vec3 color = albedo * lighting;

  float fogFactor = 1.0 - exp(-pow(viewDist * uFogDensity, 2.0));
  color = mix(color, uFogColor, clamp(fogFactor, 0.0, 1.0));

  gl_FragColor = vec4(color, 1.0);
}
`;

const SPRING_VERT = /* glsl */ `
varying vec3 vWorldPos;
varying vec2 vLocalUV;

void main() {
  vLocalUV = uv;
  vec4 worldPos = modelMatrix * vec4(position, 1.0);
  vWorldPos = worldPos.xyz;
  gl_Position = projectionMatrix * viewMatrix * worldPos;
}
`;

const SPRING_FRAG = /* glsl */ `
uniform float uTime;
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform vec3 uAmbientColor;
uniform vec3 uFogColor;
uniform float uFogDensity;
uniform float uIsNight;
uniform float uTrip;

varying vec3 vWorldPos;
varying vec2 vLocalUV;

void main() {
  vec2 centered = (vLocalUV - 0.5) * 2.0;
  float radial = length(centered);

  vec3 viewVec = cameraPosition - vWorldPos;
  float viewDist = length(viewVec);
  vec3 V = viewVec / max(viewDist, 0.0001);

  // Soft concentric & cross ripples on spring surface
  float r1 = sin(radial * 22.0 - uTime * 1.85);
  float r2 = sin(vWorldPos.x * 2.4 + vWorldPos.z * 2.1 + uTime * 1.5);
  float r3 = cos(vWorldPos.x * 3.1 - vWorldPos.z * 2.8 - uTime * 1.9);

  float nx = (r2 * 0.028 + r3 * 0.022 + (centered.x / max(radial, 0.05)) * r1 * 0.015);
  float nz = (r2 * 0.022 - r3 * 0.028 + (centered.y / max(radial, 0.05)) * r1 * 0.015);
  vec3 N = normalize(vec3(nx, 1.0, nz));

  float fresnel = pow(1.0 - max(dot(N, V), 0.0), 3.6);
  fresnel = clamp(0.06 + 0.88 * fresnel, 0.0, 0.94);

  vec3 R = reflect(-V, N);
  vec3 skyCol = mix(uAmbientColor * 1.05, vec3(0.05, 0.09, 0.2), uIsNight * 0.78);
  vec3 reflectCol = mix(uFogColor, skyCol, smoothstep(0.0, 0.5, max(R.y, 0.0)));

  vec3 waterTint = mix(vec3(0.16, 0.68, 0.66), vec3(0.08, 0.28, 0.36), uIsNight * 0.72);
  waterTint *= (0.45 + 0.55 * (uAmbientColor + uSunColor * 0.45));

  vec3 lightDir = normalize(uSunDir.y > 0.0 ? uSunDir : vec3(-uSunDir.x, 0.35, -uSunDir.z));
  vec3 H = normalize(lightDir + V);
  float spec = pow(max(dot(N, H), 0.0), 180.0) * mix(1.3, 0.35, uIsNight);

  vec3 color = mix(waterTint, reflectCol, fresnel) + uSunColor * spec;

  // Delicate shoreline meniscus sparkle
  float rimSparkle = smoothstep(0.84, 0.99, radial) * (0.55 + 0.45 * sin(radial * 35.0 - uTime * 2.2));
  color = mix(color, vec3(0.86, 0.97, 0.96) * (0.4 + 0.6 * uAmbientColor), rimSparkle * 0.42);

  if (uTrip > 0.001) {
    vec3 prism = 0.5 + 0.5 * cos(radial * 8.0 - uTime * 1.8 + vec3(0.0, 2.094, 4.188));
    color = mix(color, color * 0.6 + prism * 0.7, uTrip * 0.48);
  }

  float fogFactor = 1.0 - exp(-pow(viewDist * uFogDensity, 2.0));
  color = mix(color, uFogColor, clamp(fogFactor, 0.0, 1.0));

  float edgeFade = 1.0 - smoothstep(0.95, 1.0, radial);
  float alpha = clamp(mix(0.28, 0.72, fresnel) * edgeFade, 0.0, 0.85);

  gl_FragColor = vec4(color, alpha);
}
`;

function createGrassClusterGeometry(): THREE.BufferGeometry {
  const bladeCount = 6;
  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  const heights: number[] = [];
  const seeds: number[] = [];
  const indices: number[] = [];

  const rand = mulberry32(4409);

  for (let b = 0; b < bladeCount; b++) {
    const angle = (b / bladeCount) * Math.PI * 2 + (rand() - 0.5) * 0.45;
    const dist = 0.03 + rand() * 0.14;
    const ox = Math.cos(angle) * dist;
    const oz = Math.sin(angle) * dist;

    const leanAngle = angle + (rand() - 0.5) * 0.6;
    const lean = 0.10 + rand() * 0.18;
    const bladeH = 0.34 + rand() * 0.24;
    const halfW = 0.045 + rand() * 0.025;
    const bladeSeed = rand();

    // Tangent across blade width (perpendicular to lean direction)
    const tx = -Math.sin(leanAngle);
    const tz = Math.cos(leanAngle);
    const lx = Math.cos(leanAngle);
    const lz = Math.sin(leanAngle);

    // Normal facing roughly outward/upward
    const nx = lx * 0.4;
    const ny = 0.9;
    const nz = lz * 0.4;

    const baseVertex = positions.length / 3;

    // Row 0: root (2 vertices)
    positions.push(ox - tx * halfW, 0.0, oz - tz * halfW);
    normals.push(nx, ny, nz);
    uvs.push(0, 0);
    heights.push(0.0);
    seeds.push(bladeSeed);

    positions.push(ox + tx * halfW, 0.0, oz + tz * halfW);
    normals.push(nx, ny, nz);
    uvs.push(1, 0);
    heights.push(0.0);
    seeds.push(bladeSeed);

    // Row 1: mid (2 vertices)
    const midW = halfW * 0.65;
    const midLean = lean * 0.38;
    positions.push(ox + lx * midLean - tx * midW, bladeH * 0.52, oz + lz * midLean - tz * midW);
    normals.push(nx, ny, nz);
    uvs.push(0.15, 0.5);
    heights.push(0.5);
    seeds.push(bladeSeed);

    positions.push(ox + lx * midLean + tx * midW, bladeH * 0.52, oz + lz * midLean + tz * midW);
    normals.push(nx, ny, nz);
    uvs.push(0.85, 0.5);
    heights.push(0.5);
    seeds.push(bladeSeed);

    // Row 2: tapered tip (1 vertex)
    positions.push(ox + lx * lean, bladeH, oz + lz * lean);
    normals.push(nx, ny, nz);
    uvs.push(0.5, 1.0);
    heights.push(1.0);
    seeds.push(bladeSeed);

    indices.push(
      baseVertex, baseVertex + 1, baseVertex + 2,
      baseVertex + 1, baseVertex + 3, baseVertex + 2,
      baseVertex + 2, baseVertex + 3, baseVertex + 4,
    );
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setAttribute('aBladeHeight', new THREE.Float32BufferAttribute(heights, 1));
  geo.setAttribute('aBladeSeed', new THREE.Float32BufferAttribute(seeds, 1));
  geo.setIndex(indices);
  return geo;
}

function createSculptedBoulderGeometry(seed: number): THREE.BufferGeometry {
  const geo = new THREE.IcosahedronGeometry(1, 2);
  const pos = geo.getAttribute('position') as THREE.BufferAttribute;

  for (let i = 0; i < pos.count; i++) {
    let x = pos.getX(i);
    let y = pos.getY(i);
    let z = pos.getZ(i);

    const n1 = fbm2D(x * 1.45 + y * 0.7, z * 1.45 - y * 0.5, 3, 2.0, 0.5, seed);
    const n2 = fbm2D(z * 2.6 - x * 0.9, y * 2.2 + x * 0.8, 2, 2.0, 0.5, seed + 41);
    const scale = 0.84 + n1 * 0.24 + n2 * 0.1;

    x *= scale * 1.08;
    z *= scale * 1.04;
    y *= scale * 0.76;

    // Flatten underside so boulders sit naturally in terrain
    if (y < -0.22) {
      y = lerp(y, -0.28, 0.55);
    }

    pos.setXYZ(i, x, y, z);
  }

  pos.needsUpdate = true;
  geo.computeVertexNormals();
  return geo;
}

function createDriftwoodGeometry(seed: number): THREE.BufferGeometry {
  const geo = new THREE.CylinderGeometry(0.16, 0.23, 3.2, 10, 8);
  geo.rotateZ(Math.PI / 2);
  const pos = geo.getAttribute('position') as THREE.BufferAttribute;

  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    let y = pos.getY(i);
    let z = pos.getZ(i);
    const curve = Math.sin(x * 0.85 + seed) * 0.14;
    const warp = fbm2D(x * 1.2, y * 2.5 + z * 2.5, 2, 2.0, 0.5, seed) * 0.045;
    y += curve * 0.35 + warp;
    z += curve + warp;
    pos.setXYZ(i, x, y, z);
  }

  pos.needsUpdate = true;
  geo.computeVertexNormals();
  return geo;
}

function createFernRosetteGeometry(): THREE.BufferGeometry {
  const frondCount = 7;
  const segsY = 4;
  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  for (let f = 0; f < frondCount; f++) {
    const yaw = (f / frondCount) * Math.PI * 2 + (f % 2) * 0.18;
    const cosY = Math.cos(yaw);
    const sinY = Math.sin(yaw);
    const length = 0.72 + (f % 3) * 0.11;
    const width = 0.38;
    const archPeak = 0.34 + (f % 2) * 0.08;

    const baseIdx = positions.length / 3;
    for (let s = 0; s <= segsY; s++) {
      const t = s / segsY;
      const dist = t * length;
      const y = Math.sin(t * Math.PI * 0.86) * archPeak - t * t * 0.06 + 0.04;
      const halfW = width * 0.5 * (0.45 + 0.55 * Math.sin(t * Math.PI * 0.92 + 0.15));

      const cx = cosY * dist;
      const cz = sinY * dist;
      const rx = -sinY * halfW;
      const rz = cosY * halfW;

      positions.push(cx - rx, y, cz - rz);
      normals.push(cosY * 0.25, 0.94, sinY * 0.25);
      uvs.push(0, t);

      positions.push(cx + rx, y, cz + rz);
      normals.push(cosY * 0.25, 0.94, sinY * 0.25);
      uvs.push(1, t);
    }

    for (let s = 0; s < segsY; s++) {
      const row = baseIdx + s * 2;
      indices.push(row, row + 1, row + 2);
      indices.push(row + 1, row + 3, row + 2);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  return geo;
}

export class IslandTerrain {
  readonly terrainMesh: THREE.Mesh;
  readonly rockColliders: RockCollider[] = [];

  private readonly scene: THREE.Scene;
  private readonly terrainGeometry: THREE.BufferGeometry;
  private readonly terrainMaterial: THREE.MeshStandardMaterial;

  private readonly springMesh: THREE.Mesh;
  private readonly springGeometry: THREE.BufferGeometry;
  private readonly springMaterial: THREE.ShaderMaterial;

  private readonly grassMesh: THREE.InstancedMesh;
  private readonly grassGeometry: THREE.BufferGeometry;
  private readonly grassMaterial: THREE.ShaderMaterial;

  private readonly propGroup = new THREE.Group();
  private readonly disposables: Array<{ dispose(): void }> = [];

  constructor(scene: THREE.Scene, textures: TextureBundle, mobileQuality = false) {
    this.scene = scene;

    // 1. Displaced Island Terrain Mesh
    this.terrainGeometry = new THREE.PlaneGeometry(
      WORLD_SIZE,
      WORLD_SIZE,
      TERRAIN_SEGMENTS,
      TERRAIN_SEGMENTS,
    );
    this.terrainGeometry.rotateX(-Math.PI / 2);

    const posAttr = this.terrainGeometry.getAttribute('position') as THREE.BufferAttribute;
    for (let i = 0; i < posAttr.count; i++) {
      const x = posAttr.getX(i);
      const z = posAttr.getZ(i);
      posAttr.setY(i, getTerrainHeight(x, z));
    }
    posAttr.needsUpdate = true;
    this.terrainGeometry.computeVertexNormals();

    this.terrainMaterial = new THREE.MeshStandardMaterial({
      map: textures.terrainAlbedo,
      bumpMap: textures.terrainBump,
      bumpScale: 0.24,
      roughnessMap: textures.terrainRoughness,
      roughness: 1.0,
      metalness: 0.02,
    });

    this.terrainMesh = new THREE.Mesh(this.terrainGeometry, this.terrainMaterial);
    this.terrainMesh.receiveShadow = true;
    this.terrainMesh.castShadow = false;
    this.scene.add(this.terrainMesh);

    // 2. Freshwater Spring Pond Surface
    this.springGeometry = new THREE.CircleGeometry(1, 56);
    this.springGeometry.rotateX(-Math.PI / 2);
    this.springMaterial = new THREE.ShaderMaterial({
      uniforms: {
        uTime: { value: 0 },
        uSunDir: { value: new THREE.Vector3(0.4, 0.7, 0.3).normalize() },
        uSunColor: { value: new THREE.Color(0xfff4de) },
        uAmbientColor: { value: new THREE.Color(0x88c4f4) },
        uFogColor: { value: new THREE.Color(0xa2d2ec) },
        uFogDensity: { value: 0.0032 },
        uIsNight: { value: 0 },
        uTrip: { value: 0 },
      },
      vertexShader: SPRING_VERT,
      fragmentShader: SPRING_FRAG,
      transparent: true,
      depthWrite: false,
    });

    this.springMesh = new THREE.Mesh(this.springGeometry, this.springMaterial);
    this.springMesh.position.set(SPRING_CENTER.x, SPRING_WATER_Y, SPRING_CENTER.z);
    this.springMesh.scale.set(SPRING_RX * 1.02, 1, SPRING_RZ * 1.02);
    this.springMesh.renderOrder = 3;
    this.scene.add(this.springMesh);

    // 3. Sculpted Basalt Boulders, Spring Mossy Boulders, Driftwood & Ferns
    this.scene.add(this.propGroup);
    this.buildRocksAndProps(textures);

    // 4. ~2,400 Instanced Wind-Swaying Coastal Grass Clusters
    this.grassGeometry = createGrassClusterGeometry();
    this.grassMaterial = new THREE.ShaderMaterial({
      uniforms: {
        uTime: { value: 0 },
        uSunDir: { value: new THREE.Vector3(0.4, 0.7, 0.3).normalize() },
        uSunColor: { value: new THREE.Color(0xfff4de) },
        uAmbientColor: { value: new THREE.Color(0x88c4f4) },
        uFogColor: { value: new THREE.Color(0xa2d2ec) },
        uFogDensity: { value: 0.0032 },
        uFirePos: { value: new THREE.Vector3(0, -100, 0) },
        uFireIntensity: { value: 0 },
        uTrip: { value: 0 },
      },
      vertexShader: GRASS_VERT,
      fragmentShader: GRASS_FRAG,
      side: THREE.DoubleSide,
    });

    const targetGrassCount = mobileQuality ? 1200 : 2400;
    this.grassMesh = new THREE.InstancedMesh(this.grassGeometry, this.grassMaterial, targetGrassCount);
    this.grassMesh.castShadow = false;
    this.grassMesh.receiveShadow = false;
    this.populateGrassInstances(targetGrassCount);
    this.scene.add(this.grassMesh);
  }

  private isBlockedByRock(x: number, z: number, extraMargin = 0): boolean {
    for (let i = 0; i < this.rockColliders.length; i++) {
      const c = this.rockColliders[i];
      const dx = x - c.x;
      const dz = z - c.z;
      const limit = c.radius + extraMargin;
      if (dx * dx + dz * dz < limit * limit) {
        return true;
      }
    }
    return false;
  }

  private buildRocksAndProps(textures: TextureBundle): void {
    const rand = mulberry32(2026);

    const rockGeos = [
      createSculptedBoulderGeometry(101),
      createSculptedBoulderGeometry(202),
      createSculptedBoulderGeometry(303),
    ];
    for (const g of rockGeos) this.disposables.push(g);

    const basaltMat = new THREE.MeshStandardMaterial({
      map: textures.rock,
      bumpMap: textures.rockBump,
      bumpScale: 0.25,
      roughness: 0.88,
      metalness: 0.05,
    });
    const mossyRockMat = new THREE.MeshStandardMaterial({
      map: textures.rock,
      bumpMap: textures.rockBump,
      bumpScale: 0.24,
      color: new THREE.Color(0x8fa87e),
      roughness: 0.84,
      metalness: 0.03,
    });
    this.disposables.push(basaltMat, mossyRockMat);

    const placeBoulder = (
      x: number,
      z: number,
      scaleX: number,
      scaleY: number,
      scaleZ: number,
      mossy: boolean,
      addCollider: boolean,
    ): void => {
      const y = getTerrainHeight(x, z);
      const geo = rockGeos[Math.floor(rand() * rockGeos.length)];
      const mesh = new THREE.Mesh(geo, mossy ? mossyRockMat : basaltMat);
      mesh.position.set(x, y + scaleY * 0.24, z);
      mesh.rotation.set((rand() - 0.5) * 0.3, rand() * Math.PI * 2, (rand() - 0.5) * 0.3);
      mesh.scale.set(scaleX, scaleY, scaleZ);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      this.propGroup.add(mesh);

      if (addCollider) {
        const horizRadius = Math.max(scaleX, scaleZ) * 0.82;
        this.rockColliders.push({ x, z, radius: horizRadius });
      }
    };

    // Spring mossy boulder ring (leaving generous walkable openings on S/E/W rims)
    const springArcs: Array<[number, number, number]> = [
      [-2.8, -1.6, 5],
      [-0.8, 0.3, 4],
      [1.0, 2.2, 4],
    ];
    for (const [a0, a1, count] of springArcs) {
      for (let i = 0; i < count; i++) {
        const t = count > 1 ? i / (count - 1) : 0.5;
        const ang = lerp(a0, a1, t) + (rand() - 0.5) * 0.14;
        const rimFactor = 1.07 + rand() * 0.14;
        const bx = SPRING_CENTER.x + Math.cos(ang) * SPRING_RX * rimFactor;
        const bz = SPRING_CENTER.z + Math.sin(ang) * SPRING_RZ * rimFactor;
        const s = 0.52 + rand() * 0.55;
        placeBoulder(bx, bz, s * (1 + rand() * 0.35), s * (0.65 + rand() * 0.3), s * (1 + rand() * 0.3), true, s > 0.65);
      }
    }

    // NW bluff rocky outcrops & boulders
    let bluffPlaced = 0;
    for (let attempt = 0; attempt < 220 && bluffPlaced < 26; attempt++) {
      const ang = rand() * Math.PI * 2;
      const dist = 2.0 + Math.pow(rand(), 0.75) * 20.0;
      const x = -25 + Math.cos(ang) * dist;
      const z = -23 + Math.sin(ang) * dist;
      const h = getTerrainHeight(x, z);
      if (h < 3.6 || isNearFreshSpring(x, z, 2.2)) continue;
      if (this.isBlockedByRock(x, z, 1.5)) continue;

      const s = 0.85 + rand() * 1.45;
      placeBoulder(x, z, s * (1 + rand() * 0.4), s * (0.7 + rand() * 0.45), s * (1 + rand() * 0.35), false, true);
      bluffPlaced++;
    }

    // Scattered island boulders & coastal outcrops
    let scatteredPlaced = 0;
    for (let attempt = 0; attempt < 320 && scatteredPlaced < 22; attempt++) {
      const ang = rand() * Math.PI * 2;
      const dist = 12 + rand() * 48;
      const x = Math.cos(ang) * dist;
      const z = Math.sin(ang) * dist;
      const h = getTerrainHeight(x, z);
      if (h < WATER_LEVEL + 0.15) continue;
      if (isNearFreshSpring(x, z, 3.0)) continue;
      if (Math.hypot(x - PLAYER_SPAWN.x, z - PLAYER_SPAWN.z) < 5.5) continue;
      if (this.isBlockedByRock(x, z, 2.2)) continue;

      const s = 0.65 + rand() * 1.1;
      placeBoulder(x, z, s * (1 + rand() * 0.35), s * (0.62 + rand() * 0.35), s * (1 + rand() * 0.35), h > 2.4 && rand() < 0.35, true);
      scatteredPlaced++;
    }

    // Beach driftwood logs
    const driftwoodGeo = createDriftwoodGeometry(77);
    const driftwoodMat = new THREE.MeshStandardMaterial({
      map: textures.palmWood,
      color: new THREE.Color(0xc2b8a8),
      roughness: 0.92,
      metalness: 0.02,
    });
    this.disposables.push(driftwoodGeo, driftwoodMat);

    let logsPlaced = 0;
    for (let attempt = 0; attempt < 260 && logsPlaced < 12; attempt++) {
      const ang = rand() * Math.PI * 2;
      const dist = 42 + rand() * 20;
      const x = Math.cos(ang) * dist;
      const z = Math.sin(ang) * dist;
      const h = getTerrainHeight(x, z);
      const slope = getTerrainSlope(x, z);
      if (h < 0.38 || h > 1.65 || slope > 0.15) continue;
      if (Math.hypot(x - PLAYER_SPAWN.x, z - PLAYER_SPAWN.z) < 5.0) continue;
      if (this.isBlockedByRock(x, z, 2.0)) continue;

      const n = getTerrainNormal(x, z);
      const log = new THREE.Mesh(driftwoodGeo, driftwoodMat);
      log.position.set(x, h + 0.09, z);
      const yaw = ang + Math.PI * 0.5 + (rand() - 0.5) * 0.7;
      log.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), new THREE.Vector3(n.x, n.y, n.z));
      log.rotateY(yaw);
      const sc = 0.72 + rand() * 0.55;
      log.scale.set(sc, sc * (0.85 + rand() * 0.25), sc * (0.85 + rand() * 0.25));
      log.castShadow = true;
      log.receiveShadow = true;
      this.propGroup.add(log);
      logsPlaced++;
    }

    // Lush Tropical Ferns around Spring Rim + Inland Shrubbery
    const fernGeo = createFernRosetteGeometry();
    const fernMat = new THREE.MeshStandardMaterial({
      map: textures.palmFrond,
      alphaTest: 0.4,
      side: THREE.DoubleSide,
      roughness: 0.78,
      metalness: 0.02,
      color: new THREE.Color(0xdcf5c8),
    });
    this.disposables.push(fernGeo, fernMat);

    const fernTransforms: Array<{ x: number; y: number; z: number; yaw: number; scale: number; tint: number }> = [];

    // Dense ferns around the spring rim
    for (let i = 0; i < 34; i++) {
      const ang = (i / 34) * Math.PI * 2 + (rand() - 0.5) * 0.15;
      const rim = 1.04 + rand() * 0.28;
      const x = SPRING_CENTER.x + Math.cos(ang) * SPRING_RX * rim;
      const z = SPRING_CENTER.z + Math.sin(ang) * SPRING_RZ * rim;
      const y = getTerrainHeight(x, z);
      if (y < SPRING_WATER_Y + 0.05) continue;
      if (this.isBlockedByRock(x, z, 0.45)) continue;
      fernTransforms.push({
        x,
        y: y - 0.03,
        z,
        yaw: rand() * Math.PI * 2,
        scale: 0.78 + rand() * 0.55,
        tint: 0.85 + rand() * 0.28,
      });
    }

    // Scattered inland meadow & bluff ferns
    for (let attempt = 0; attempt < 360 && fernTransforms.length < 95; attempt++) {
      const ang = rand() * Math.PI * 2;
      const dist = 5 + rand() * 44;
      const x = Math.cos(ang) * dist;
      const z = Math.sin(ang) * dist;
      if (isInFreshSpring(x, z)) continue;
      if (Math.hypot(x - PLAYER_SPAWN.x, z - PLAYER_SPAWN.z) < 3.5) continue;
      if (this.isBlockedByRock(x, z, 0.55)) continue;
      const biome = getTerrainBiome(x, z);
      if (biome !== 'grass') continue;
      const slope = getTerrainSlope(x, z);
      if (slope > 0.22) continue;

      fernTransforms.push({
        x,
        y: getTerrainHeight(x, z) - 0.03,
        z,
        yaw: rand() * Math.PI * 2,
        scale: 0.7 + rand() * 0.65,
        tint: 0.8 + rand() * 0.3,
      });
    }

    const fernInstanced = new THREE.InstancedMesh(fernGeo, fernMat, fernTransforms.length);
    fernInstanced.castShadow = false;
    fernInstanced.receiveShadow = true;
    const dummy = new THREE.Object3D();
    const tintColor = new THREE.Color();

    for (let i = 0; i < fernTransforms.length; i++) {
      const f = fernTransforms[i];
      dummy.position.set(f.x, f.y, f.z);
      dummy.rotation.set((rand() - 0.5) * 0.14, f.yaw, (rand() - 0.5) * 0.14);
      dummy.scale.setScalar(f.scale);
      dummy.updateMatrix();
      fernInstanced.setMatrixAt(i, dummy.matrix);
      tintColor.setRGB(f.tint * 0.92, f.tint, f.tint * 0.84);
      fernInstanced.setColorAt(i, tintColor);
    }
    fernInstanced.instanceMatrix.needsUpdate = true;
    if (fernInstanced.instanceColor) fernInstanced.instanceColor.needsUpdate = true;
    this.propGroup.add(fernInstanced);
  }

  private populateGrassInstances(targetCount: number): void {
    const rand = mulberry32(8821);
    const dummy = new THREE.Object3D();
    const color = new THREE.Color();
    const up = new THREE.Vector3(0, 1, 0);
    const surfNormal = new THREE.Vector3();
    const slopeQuat = new THREE.Quaternion();
    const yawQuat = new THREE.Quaternion();

    let placed = 0;
    const maxAttempts = targetCount * 14;

    for (let attempt = 0; attempt < maxAttempts && placed < targetCount; attempt++) {
      const ang = rand() * Math.PI * 2;
      const dist = Math.sqrt(rand()) * 57.5;
      const x = Math.cos(ang) * dist;
      const z = Math.sin(ang) * dist;

      if (isInFreshSpring(x, z) || isNearFreshSpring(x, z, 0.25)) continue;

      const h = getTerrainHeight(x, z);
      if (h < WATER_LEVEL + 1.85) continue;

      const slope = getTerrainSlope(x, z);
      if (slope > 0.20) continue;

      const biome = getTerrainBiome(x, z);
      if (biome !== 'grass') continue;

      if (Math.hypot(x - PLAYER_SPAWN.x, z - PLAYER_SPAWN.z) < 2.2) continue;
      if (this.isBlockedByRock(x, z, 0.28)) continue;

      const n = getTerrainNormal(x, z);
      surfNormal.set(n.x, n.y, n.z);
      // Blend gently toward world up so grass stays upright on gentle hills
      surfNormal.lerp(up, 0.65).normalize();
      slopeQuat.setFromUnitVectors(up, surfNormal);
      yawQuat.setFromAxisAngle(up, rand() * Math.PI * 2);

      dummy.position.set(x, h - 0.02, z);
      dummy.quaternion.multiplyQuaternions(slopeQuat, yawQuat);

      const sXZ = 0.78 + rand() * 0.68;
      const sY = 0.72 + rand() * 0.76;
      dummy.scale.set(sXZ, sY, sXZ);
      dummy.updateMatrix();
      this.grassMesh.setMatrixAt(placed, dummy.matrix);

      // Rich tropical grass variation (olive, emerald, sun-warmed coastal green)
      const hue = 0.24 + (rand() - 0.5) * 0.065;
      const sat = 0.44 + rand() * 0.22;
      const lit = 0.34 + rand() * 0.14;
      color.setHSL(hue, sat, lit);
      this.grassMesh.setColorAt(placed, color);

      placed++;
    }

    this.grassMesh.count = placed;
    this.grassMesh.instanceMatrix.needsUpdate = true;
    if (this.grassMesh.instanceColor) {
      this.grassMesh.instanceColor.needsUpdate = true;
    }
  }

  update(
    time: number,
    sky: SkyUpdateResult,
    nearestFirePos: THREE.Vector3,
    nearestFireIntensity: number,
    tripIntensity: number,
  ): void {
    const trip = clamp(tripIntensity, 0, 1);
    const fogDensity =
      this.scene.fog instanceof THREE.FogExp2 ? this.scene.fog.density : 0.0032;

    const su = this.springMaterial.uniforms;
    su['uTime'].value = time;
    su['uSunDir'].value.copy(sky.sunDirection);
    su['uSunColor'].value.copy(sky.sunColor);
    su['uAmbientColor'].value.copy(sky.ambientColor);
    su['uFogColor'].value.copy(sky.fogColor);
    su['uFogDensity'].value = fogDensity;
    su['uIsNight'].value = sky.isNightFactor;
    su['uTrip'].value = trip;

    const gu = this.grassMaterial.uniforms;
    gu['uTime'].value = time;
    gu['uSunDir'].value.copy(sky.sunDirection);
    gu['uSunColor'].value.copy(sky.sunColor);
    gu['uAmbientColor'].value.copy(sky.ambientColor);
    gu['uFogColor'].value.copy(sky.fogColor);
    gu['uFogDensity'].value = fogDensity;
    gu['uFirePos'].value.copy(nearestFirePos);
    gu['uFireIntensity'].value = nearestFireIntensity;
    gu['uTrip'].value = trip;
  }

  dispose(): void {
    this.scene.remove(this.terrainMesh, this.springMesh, this.grassMesh, this.propGroup);

    this.terrainGeometry.dispose();
    this.terrainMaterial.dispose();
    this.springGeometry.dispose();
    this.springMaterial.dispose();
    this.grassGeometry.dispose();
    this.grassMaterial.dispose();

    for (const item of this.disposables) {
      item.dispose();
    }
    this.disposables.length = 0;
  }
}
