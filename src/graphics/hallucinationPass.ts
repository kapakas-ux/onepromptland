import * as THREE from 'three';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';

export interface HallucinationPassParams {
  time: number;
  trip: number;
  cold: number;
  hurt: number;
  underwater: number;
}

export interface HallucinationPassController {
  pass: ShaderPass;
  update(params: HallucinationPassParams): void;
}

interface HallucinationUniforms {
  tDiffuse: THREE.IUniform<THREE.Texture | null>;
  uTime: THREE.IUniform<number>;
  uTrip: THREE.IUniform<number>;
  uCold: THREE.IUniform<number>;
  uHurt: THREE.IUniform<number>;
  uUnderwater: THREE.IUniform<number>;
}

const VERTEX_SHADER = /* glsl */ `
varying vec2 vUv;

void main() {
  vUv = uv;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

const FRAGMENT_SHADER = /* glsl */ `
uniform sampler2D tDiffuse;
uniform float uTime;
uniform float uTrip;
uniform float uCold;
uniform float uHurt;
uniform float uUnderwater;

varying vec2 vUv;

const vec2 UV_MIN = vec2(0.002);
const vec2 UV_MAX = vec2(0.998);

float hash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

float valueNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);

  float a = hash21(i);
  float b = hash21(i + vec2(1.0, 0.0));
  float c = hash21(i + vec2(0.0, 1.0));
  float d = hash21(i + vec2(1.0, 1.0));

  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}

vec3 hueRotate(vec3 col, float angle) {
  const vec3 k = vec3(0.57735026919);
  float cosA = cos(angle);
  float sinA = sin(angle);
  return col * cosA + cross(k, col) * sinA + k * dot(k, col) * (1.0 - cosA);
}

void main() {
  if (uTrip <= 0.001 && uCold <= 0.001 && uHurt <= 0.001 && uUnderwater <= 0.001) {
    gl_FragColor = texture2D(tDiffuse, vUv);
    return;
  }

  vec2 uv = vUv;
  vec2 centered = uv - 0.5;
  float dist = length(centered);
  vec2 dir = dist > 0.0001 ? centered / dist : vec2(0.0);
  float angle = atan(centered.y, centered.x);

  float uw = clamp(uUnderwater, 0.0, 1.0);
  float tr = clamp(uTrip, 0.0, 1.0);
  float cd = clamp(uCold, 0.0, 1.0);
  float ht = clamp(uHurt, 0.0, 1.0);

  // Subtle underwater wavy UV refraction
  if (uw > 0.001) {
    vec2 uwWave = vec2(
      sin(uv.y * 18.0 + uTime * 2.4) + 0.5 * cos(uv.x * 11.0 - uTime * 1.7),
      cos(uv.x * 15.0 + uTime * 2.1) + 0.5 * sin(uv.y * 13.0 + uTime * 1.5)
    );
    uv += uwWave * (0.0045 * uw);
  }

  // Hallucination breathing radial warp + organic multi-frequency heat-wave ripples
  if (tr > 0.001) {
    float breath = sin(uTime * 1.65) * 0.018 + sin(uTime * 0.73 + 1.1) * 0.01;
    float radialFactor = smoothstep(0.0, 0.72, dist);
    uv -= centered * (breath * tr * (0.45 + 0.55 * radialFactor));

    vec2 ripple = vec2(
      sin(uv.y * 14.0 + uTime * 2.3) * 0.55 +
      cos(uv.x * 23.0 - uTime * 3.1 + sin(uv.y * 7.0 + uTime)) * 0.30 +
      sin(dist * 18.0 - uTime * 2.8 + angle * 3.0) * 0.15,
      cos(uv.x * 13.0 - uTime * 2.0) * 0.55 +
      sin(uv.y * 21.0 + uTime * 2.7 + cos(uv.x * 6.0 - uTime * 0.9)) * 0.30 +
      cos(dist * 16.0 - uTime * 2.5 - angle * 3.0) * 0.15
    );
    uv += ripple * (0.011 * tr);
  }

  uv = clamp(uv, UV_MIN, UV_MAX);

  vec4 baseTex = texture2D(tDiffuse, uv);
  vec3 color = baseTex.rgb;

  // Hallucination RGB chromatic aberration, hue-rotation wave, dream saturation, periphery mandala
  if (tr > 0.001) {
    float caPulse = 0.65 + 0.35 * sin(uTime * 2.9 + dist * 6.0);
    float caStrength = (0.002 + 0.013 * smoothstep(0.05, 0.75, dist)) * tr * caPulse;
    vec2 caOffset = dir * caStrength;

    vec2 uvR = clamp(uv + caOffset, UV_MIN, UV_MAX);
    vec2 uvB = clamp(uv - caOffset, UV_MIN, UV_MAX);
    color.r = texture2D(tDiffuse, uvR).r;
    color.b = texture2D(tDiffuse, uvB).b;

    float hueWave = sin(uTime * 0.85 + dist * 4.5 - angle) * 0.85 + uTime * 0.45;
    vec3 shifted = hueRotate(color, hueWave);
    color = mix(color, shifted, tr * (0.38 + 0.24 * smoothstep(0.15, 0.75, dist)));

    // Dream saturation boost while preserving luminance & terrain readability
    float luma = dot(color, vec3(0.2126, 0.7152, 0.0722));
    color = mix(vec3(luma), color, 1.0 + 0.42 * tr);
    color = clamp(color, 0.0, 1.0);

    // Translucent geometric mandala / radial prism shimmer near the periphery
    float periph = smoothstep(0.32, 0.76, dist);
    float rotA = angle + uTime * 0.22;
    float rotB = angle - uTime * 0.17;
    float petalA = abs(cos(rotA * 6.0 + sin(dist * 16.0 - uTime * 1.4) * 0.6));
    float petalB = abs(sin(rotB * 8.0 - dist * 20.0 + uTime * 1.1));
    float ringPattern = smoothstep(0.68, 0.96, petalA * 0.55 + petalB * 0.45);
    float shimmerWave = 0.5 + 0.5 * sin(dist * 28.0 - uTime * 2.4 + angle * 4.0);
    float mandalaMask = ringPattern * (0.45 + 0.55 * shimmerWave) * periph * tr;

    vec3 prismTint = 0.5 + 0.5 * cos(uTime * 1.1 + angle * 2.0 + dist * 6.0 + vec3(0.0, 2.094, 4.188));
    color = mix(color, clamp(color + prismTint * 0.42, 0.0, 1.0), mandalaMask * 0.34);
  }

  // Cool turquoise-blue underwater tint + subtle edge darkening
  if (uw > 0.001) {
    vec3 uwTint = vec3(0.10, 0.56, 0.68);
    color = mix(color, color * vec3(0.55, 0.92, 1.04) + uwTint * 0.16, uw * 0.62);
    float uwVignette = smoothstep(0.25, 0.85, dist);
    color *= 1.0 - uwVignette * (0.28 * uw);
  }

  // Crisp icy-blue frosted crystalline edge vignette
  if (cd > 0.001) {
    float n1 = valueNoise(vUv * 14.0);
    float n2 = valueNoise(vUv * 34.0 + vec2(n1 * 2.1, -n1 * 1.7));
    float crystal = 1.0 - abs(n2 * 2.0 - 1.0);
    crystal = pow(max(crystal, 0.0), 2.2);
    float frostNoise = n1 * 0.55 + crystal * 0.45;

    float edgeDist = smoothstep(0.66 - 0.36 * cd, 0.92, dist + (frostNoise - 0.5) * 0.24);
    float frostMask = clamp(edgeDist * (0.65 + 0.55 * crystal) * cd, 0.0, 0.9);

    vec3 iceTint = mix(vec3(0.62, 0.86, 0.98), vec3(0.90, 0.97, 1.0), crystal);
    color = mix(color, color * vec3(0.82, 0.94, 1.04), edgeDist * 0.45 * cd);
    color = mix(color, iceTint, frostMask * 0.68);
  }

  // Crimson danger vignette pulse
  if (ht > 0.001) {
    float pulse = 0.78 + 0.22 * sin(uTime * 9.5);
    float hurtEdge = smoothstep(0.28, 0.78, dist);
    float hurtMask = clamp(hurtEdge * ht * pulse, 0.0, 0.88);
    vec3 crimson = vec3(0.78, 0.05, 0.07);
    color = mix(color, crimson, hurtMask * 0.65);
    color *= 1.0 - hurtEdge * ht * 0.18;
  }

  gl_FragColor = vec4(clamp(color, 0.0, 1.0), baseTex.a);
}
`;

function clamp01(value: number): number {
  return Number.isFinite(value) ? THREE.MathUtils.clamp(value, 0, 1) : 0;
}

export function createHallucinationPass(): HallucinationPassController {
  const uniforms: HallucinationUniforms = {
    tDiffuse: { value: null },
    uTime: { value: 0 },
    uTrip: { value: 0 },
    uCold: { value: 0 },
    uHurt: { value: 0 },
    uUnderwater: { value: 0 },
  };

  const pass = new ShaderPass({
    uniforms,
    vertexShader: VERTEX_SHADER,
    fragmentShader: FRAGMENT_SHADER,
  });

  const update = (params: HallucinationPassParams): void => {
    const passUniforms = pass.uniforms as unknown as HallucinationUniforms;
    passUniforms.uTime.value = Number.isFinite(params.time) ? params.time : 0;
    passUniforms.uTrip.value = clamp01(params.trip);
    passUniforms.uCold.value = clamp01(params.cold);
    passUniforms.uHurt.value = clamp01(params.hurt);
    passUniforms.uUnderwater.value = clamp01(params.underwater);
  };

  return { pass, update };
}
