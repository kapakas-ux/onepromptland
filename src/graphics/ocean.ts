import * as THREE from 'three';
import { getTerrainHeight, WATER_LEVEL, WORLD_SIZE } from '../core/islandMath';
import { clamp } from '../core/noise';
import type { SkyUpdateResult } from './sky';

const W1_DX = 0.82;
const W1_DZ = 0.57;
const W1_FREQ = 0.14;
const W1_SPEED = 1.25;
const W1_AMP = 0.085;

const W2_DX = -0.48;
const W2_DZ = 0.88;
const W2_FREQ = 0.21;
const W2_SPEED = 1.55;
const W2_AMP = 0.055;

const W3_DX = 0.28;
const W3_DZ = -0.96;
const W3_FREQ = 0.31;
const W3_SPEED = 1.95;
const W3_AMP = 0.032;

const W4_DX = -0.91;
const W4_DZ = -0.41;
const W4_FREQ = 0.43;
const W4_SPEED = 2.35;
const W4_AMP = 0.018;

export function getOceanWaveHeight(x: number, z: number, time: number): number {
  const p1 = (x * W1_DX + z * W1_DZ) * W1_FREQ + time * W1_SPEED;
  const p2 = (x * W2_DX + z * W2_DZ) * W2_FREQ + time * W2_SPEED;
  const p3 = (x * W3_DX + z * W3_DZ) * W3_FREQ + time * W3_SPEED;
  const p4 = (x * W4_DX + z * W4_DZ) * W4_FREQ + time * W4_SPEED;

  return (
    Math.sin(p1) * W1_AMP +
    Math.sin(p2) * W2_AMP +
    Math.sin(p3) * W3_AMP +
    Math.sin(p4) * W4_AMP
  );
}

function createTerrainHeightDataTexture(): THREE.DataTexture {
  const size = 256;
  const data = new Uint16Array(size * size * 4);
  const oneHalf = THREE.DataUtils.toHalfFloat(1.0);

  for (let j = 0; j < size; j++) {
    const worldZ = (j / (size - 1) - 0.5) * WORLD_SIZE;
    const row = j * size;
    for (let i = 0; i < size; i++) {
      const worldX = (i / (size - 1) - 0.5) * WORLD_SIZE;
      const h = getTerrainHeight(worldX, worldZ);
      const halfH = THREE.DataUtils.toHalfFloat(h);
      const idx = (row + i) * 4;
      data[idx] = halfH;
      data[idx + 1] = halfH;
      data[idx + 2] = halfH;
      data[idx + 3] = oneHalf;
    }
  }

  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat, THREE.HalfFloatType);
  tex.flipY = false;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.needsUpdate = true;
  return tex;
}

const OCEAN_VERT = /* glsl */ `
uniform sampler2D uTerrainMap;
uniform float uTime;
uniform float uWorldSize;
uniform float uWaterLevel;

varying vec3 vWorldPos;
varying vec3 vWaveNormal;

float evalWave(vec2 xz, float t) {
  float p1 = (xz.x * 0.82 + xz.y * 0.57) * 0.14 + t * 1.25;
  float p2 = (xz.x * -0.48 + xz.y * 0.88) * 0.21 + t * 1.55;
  float p3 = (xz.x * 0.28 + xz.y * -0.96) * 0.31 + t * 1.95;
  float p4 = (xz.x * -0.91 + xz.y * -0.41) * 0.43 + t * 2.35;
  return sin(p1) * 0.085 + sin(p2) * 0.055 + sin(p3) * 0.032 + sin(p4) * 0.018;
}

vec2 evalWaveGrad(vec2 xz, float t) {
  float p1 = (xz.x * 0.82 + xz.y * 0.57) * 0.14 + t * 1.25;
  float p2 = (xz.x * -0.48 + xz.y * 0.88) * 0.21 + t * 1.55;
  float p3 = (xz.x * 0.28 + xz.y * -0.96) * 0.31 + t * 1.95;
  float p4 = (xz.x * -0.91 + xz.y * -0.41) * 0.43 + t * 2.35;

  float d1 = cos(p1) * 0.085 * 0.14;
  float d2 = cos(p2) * 0.055 * 0.21;
  float d3 = cos(p3) * 0.032 * 0.31;
  float d4 = cos(p4) * 0.018 * 0.43;

  return vec2(
    d1 * 0.82 + d2 * -0.48 + d3 * 0.28 + d4 * -0.91,
    d1 * 0.57 + d2 * 0.88 + d3 * -0.96 + d4 * -0.41
  );
}

void main() {
  vec4 worldBase = modelMatrix * vec4(position, 1.0);
  vec2 uv = clamp(worldBase.xz / uWorldSize + 0.5, 0.0, 1.0);
  float terrainH = texture2D(uTerrainMap, uv).r;

  float shoreDamp = smoothstep(0.15, -0.55, terrainH);
  float waveH = evalWave(worldBase.xz, uTime) * shoreDamp;
  vec2 grad = evalWaveGrad(worldBase.xz, uTime) * shoreDamp;

  worldBase.y = uWaterLevel + waveH;
  vWorldPos = worldBase.xyz;
  vWaveNormal = normalize(vec3(-grad.x, 1.0, -grad.y));

  gl_Position = projectionMatrix * viewMatrix * worldBase;
}
`;

const OCEAN_FRAG = /* glsl */ `
uniform sampler2D uTerrainMap;
uniform float uTime;
uniform float uWorldSize;
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform vec3 uAmbientColor;
uniform vec3 uFogColor;
uniform float uFogDensity;
uniform float uIsNight;
uniform float uTrip;

varying vec3 vWorldPos;
varying vec3 vWaveNormal;

float hash21(vec2 p) {
  p = fract(p * vec2(127.1, 311.7));
  p += dot(p, p + 34.5);
  return fract(p.x * p.y);
}

float vnoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(hash21(i), hash21(i + vec2(1.0, 0.0)), u.x),
    mix(hash21(i + vec2(0.0, 1.0)), hash21(i + vec2(1.0, 1.0)), u.x),
    u.y
  );
}

float rippleHeight(vec2 xz, float t) {
  float r1 = vnoise(xz * 0.55 + vec2(t * 0.35, -t * 0.28));
  float r2 = vnoise(xz * 1.35 + vec2(-t * 0.52, t * 0.44)) * 0.5;
  float r3 = vnoise(xz * 3.1 + vec2(t * 0.78, t * 0.61)) * 0.25;
  return r1 + r2 + r3;
}

void main() {
  vec2 terrainUv = clamp(vWorldPos.xz / uWorldSize + 0.5, 0.0, 1.0);
  float terrainH = texture2D(uTerrainMap, terrainUv).r;
  float depth = vWorldPos.y - terrainH;

  // Avoid drawing ocean inside island interior or overlapping dry sand
  if (depth < -0.05) {
    discard;
  }

  vec3 viewVec = cameraPosition - vWorldPos;
  float viewDist = length(viewVec);
  vec3 V = viewVec / max(viewDist, 0.0001);

  // Multi-octave ripple normal perturbation
  float eps = 0.18;
  float hC = rippleHeight(vWorldPos.xz, uTime);
  float hX = rippleHeight(vWorldPos.xz + vec2(eps, 0.0), uTime);
  float hZ = rippleHeight(vWorldPos.xz + vec2(0.0, eps), uTime);
  float rippleStrength = mix(0.28, 0.08, smoothstep(25.0, 180.0, viewDist));
  vec3 rippleN = vec3((hC - hX) * rippleStrength / eps, 1.0, (hC - hZ) * rippleStrength / eps);
  vec3 N = normalize(vWaveNormal + vec3(rippleN.x, 0.0, rippleN.z));

  // Depth-based water absorption: turquoise shallows -> emerald reef -> cobalt-navy deep
  float dShallow = smoothstep(0.0, 1.4, depth);
  float dDeep = smoothstep(1.1, 4.8, depth);

  vec3 dayShallow = vec3(0.18, 0.78, 0.74);
  vec3 dayMid = vec3(0.05, 0.46, 0.56);
  vec3 dayDeep = vec3(0.02, 0.14, 0.32);

  vec3 waterBody = mix(dayShallow, dayMid, dShallow);
  waterBody = mix(waterBody, dayDeep, dDeep);

  // Modulate water illumination by sun/ambient/night
  float sunUp = clamp(uSunDir.y * 2.4 + 0.25, 0.0, 1.0);
  vec3 lightScale = uAmbientColor * 0.85 + uSunColor * (0.68 * sunUp);
  waterBody *= mix(vec3(0.18, 0.24, 0.38), lightScale, 1.0 - uIsNight * 0.72);

  // Fresnel sky reflection
  float fresnel = pow(1.0 - max(dot(N, V), 0.0), 4.0);
  fresnel = clamp(0.04 + 0.92 * fresnel, 0.0, 0.96);

  vec3 R = reflect(-V, N);
  vec3 skyZenith = mix(uAmbientColor * 0.95, vec3(0.03, 0.06, 0.15), uIsNight);
  vec3 skyHorizon = mix(uFogColor, vec3(0.07, 0.11, 0.22), uIsNight * 0.7);
  vec3 reflectCol = mix(skyHorizon, skyZenith, smoothstep(0.0, 0.55, max(R.y, 0.0)));

  // Sun & moon specular highlights
  vec3 lightDir = normalize(uSunDir.y > -0.02 ? uSunDir : vec3(-uSunDir.x, max(0.18, -uSunDir.y), -uSunDir.z));
  vec3 specColor = uSunDir.y > -0.02 ? uSunColor : vec3(0.62, 0.76, 1.0);
  float specPower = uSunDir.y > -0.02 ? 220.0 : 95.0;
  float specGain = uSunDir.y > -0.02 ? 1.65 : 0.48 * uIsNight;

  vec3 H = normalize(lightDir + V);
  float spec = pow(max(dot(N, H), 0.0), specPower) * specGain;
  float broadGlint = pow(max(dot(N, H), 0.0), 28.0) * 0.14 * (1.0 - uIsNight * 0.65);

  vec3 color = mix(waterBody, reflectCol, fresnel) + specColor * (spec + broadGlint);

  // Animated frothy shoreline surf foam
  float foamZone = 1.0 - smoothstep(0.08, 0.85, depth);
  if (foamZone > 0.001) {
    float foamNoise = vnoise(vWorldPos.xz * 1.7 + vec2(uTime * 0.45, -uTime * 0.35));
    float surfWave = sin(depth * 17.5 - uTime * 2.5 + foamNoise * 3.8);
    float surfBand = smoothstep(0.28, 0.88, surfWave) * foamZone;
    float edgeLip = (1.0 - smoothstep(0.0, 0.22, depth)) * (0.55 + 0.45 * foamNoise);
    float foamMask = clamp(max(surfBand * 0.82, edgeLip), 0.0, 1.0);

    vec3 foamColor = mix(vec3(0.95, 0.98, 1.0) * (0.45 + 0.55 * lightScale), vec3(0.32, 0.42, 0.56), uIsNight * 0.78);
    color = mix(color, foamColor, foamMask * 0.88);
  }

  // Iridescent psychedelic shimmer during mushroom hallucinations
  if (uTrip > 0.001) {
    float phase = hC * 4.5 + vWorldPos.x * 0.08 + vWorldPos.z * 0.08 - uTime * 1.3;
    vec3 prism = 0.5 + 0.5 * cos(phase + vec3(0.0, 2.094, 4.188));
    float shimmerMask = (0.35 + 0.65 * fresnel) * uTrip;
    color = mix(color, color * 0.65 + prism * 0.75, shimmerMask * 0.55);
  }

  // Exponential distance fog matching THREE.FogExp2
  float fogFactor = 1.0 - exp(-pow(viewDist * uFogDensity, 2.0));
  color = mix(color, uFogColor, clamp(fogFactor, 0.0, 1.0));

  // Translucent shallow shore -> deeper opaque ocean
  float edgeAlpha = smoothstep(-0.04, 0.16, depth);
  float depthAlpha = mix(0.36, 0.93, smoothstep(0.05, 2.6, depth));
  float alpha = clamp(edgeAlpha * max(depthAlpha, fresnel * 0.85), 0.0, 0.97);

  gl_FragColor = vec4(color, alpha);
}
`;

export class OceanWater {
  private readonly scene: THREE.Scene;
  private readonly mesh: THREE.Mesh;
  private readonly geometry: THREE.BufferGeometry;
  private readonly material: THREE.ShaderMaterial;
  private readonly terrainMap: THREE.DataTexture;

  constructor(scene: THREE.Scene) {
    this.scene = scene;
    this.terrainMap = createTerrainHeightDataTexture();

    // 900m x 900m grid warped smoothly so island & shore zone have dense ~1.2-2.6m resolution
    const segs = 230;
    this.geometry = new THREE.PlaneGeometry(2, 2, segs, segs);
    this.geometry.rotateX(-Math.PI / 2);

    const posAttr = this.geometry.getAttribute('position') as THREE.BufferAttribute;
    for (let i = 0; i < posAttr.count; i++) {
      const nx = posAttr.getX(i);
      const nz = posAttr.getZ(i);
      const wx = 95 * nx + 355 * nx * nx * nx;
      const wz = 95 * nz + 355 * nz * nz * nz;
      posAttr.setXYZ(i, wx, 0, wz);
    }
    posAttr.needsUpdate = true;
    this.geometry.computeBoundingBox();
    this.geometry.computeBoundingSphere();

    this.material = new THREE.ShaderMaterial({
      uniforms: {
        uTerrainMap: { value: this.terrainMap },
        uTime: { value: 0 },
        uWorldSize: { value: WORLD_SIZE },
        uWaterLevel: { value: WATER_LEVEL },
        uSunDir: { value: new THREE.Vector3(0.4, 0.7, 0.3).normalize() },
        uSunColor: { value: new THREE.Color(0xfff4de) },
        uAmbientColor: { value: new THREE.Color(0x88c4f4) },
        uFogColor: { value: new THREE.Color(0xa2d2ec) },
        uFogDensity: { value: 0.0032 },
        uIsNight: { value: 0 },
        uTrip: { value: 0 },
      },
      vertexShader: OCEAN_VERT,
      fragmentShader: OCEAN_FRAG,
      transparent: true,
      depthWrite: false,
    });

    this.mesh = new THREE.Mesh(this.geometry, this.material);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 2;
    this.scene.add(this.mesh);
  }

  update(time: number, sky: SkyUpdateResult, tripIntensity: number): void {
    const u = this.material.uniforms;
    u['uTime'].value = time;
    u['uSunDir'].value.copy(sky.sunDirection);
    u['uSunColor'].value.copy(sky.sunColor);
    u['uAmbientColor'].value.copy(sky.ambientColor);
    u['uFogColor'].value.copy(sky.fogColor);
    u['uFogDensity'].value =
      this.scene.fog instanceof THREE.FogExp2 ? this.scene.fog.density : 0.0032;
    u['uIsNight'].value = sky.isNightFactor;
    u['uTrip'].value = clamp(tripIntensity, 0, 1);
  }

  dispose(): void {
    this.scene.remove(this.mesh);
    this.geometry.dispose();
    this.material.dispose();
    this.terrainMap.dispose();
  }
}
