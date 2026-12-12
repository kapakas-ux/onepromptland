import * as THREE from 'three';
import { SoundEngine } from '../audio/soundEngine';
import { ITEM_DEFS } from '../core/inventory';
import { clamp, lerp, mulberry32 } from '../core/noise';
import type { TextureBundle } from '../graphics/textures';
import type { ItemId } from '../types';

export interface FireInfo {
  position: THREE.Vector3;
  intensity: number;
  radius: number;
}

const CAMPFIRE_BURN_SECONDS = 260;
const CAMPFIRE_FUEL_BURN_RATE = 100 / CAMPFIRE_BURN_SECONDS;
const COOK_DURATION = 4.0;
const MAX_ACTIVE_POINT_LIGHTS = 6;

const RAW_MEAT_COLOR = new THREE.Color(0xcf4346);
const SEARED_MEAT_COLOR = new THREE.Color(0x7a3b18);

const FLAME_VERT = /* glsl */ `
uniform float uTime;
uniform float uSeed;
uniform float uIntensity;

varying vec2 vUv;

void main() {
  vUv = uv;
  vec3 pos = position;
  float h = uv.y;
  float sway = sin(uTime * 5.2 + uSeed * 6.2831 + h * 4.5) * 0.055 * h * clamp(uIntensity, 0.2, 1.2);
  float swayZ = cos(uTime * 4.1 + uSeed * 9.42 + h * 3.8) * 0.04 * h * clamp(uIntensity, 0.2, 1.2);
  pos.x += sway;
  pos.z += swayZ;
  pos.x *= mix(1.0, 0.68, h * h);
  gl_Position = projectionMatrix * modelViewMatrix * vec4(pos, 1.0);
}
`;

const FLAME_FRAG = /* glsl */ `
uniform float uTime;
uniform float uSeed;
uniform float uIntensity;

varying vec2 vUv;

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

float fbm(vec2 p) {
  float v = 0.0;
  float a = 0.5;
  for (int i = 0; i < 3; i++) {
    v += a * vnoise(p);
    p *= 2.04;
    a *= 0.5;
  }
  return v;
}

void main() {
  if (uIntensity <= 0.01) discard;

  float xCentered = (vUv.x - 0.5) * 2.0;
  float y = vUv.y;

  float n1 = fbm(vec2(vUv.x * 3.4 + uSeed * 5.0, y * 2.8 - uTime * 2.9));
  float n2 = fbm(vec2(vUv.x * 6.2 - uSeed * 3.0, y * 5.0 - uTime * 4.4));
  float turb = n1 * 0.65 + n2 * 0.35;

  // Teardrop taper + licking flame tongues
  float widthProfile = mix(0.95, 0.14, pow(y, 0.72));
  float xWarp = xCentered + (turb - 0.5) * 0.42 * (0.35 + y);
  float shape = 1.0 - smoothstep(widthProfile * 0.32, widthProfile, abs(xWarp));

  // Vertical flame height modulation with flickering tips
  float maxHeight = clamp(0.68 + turb * 0.46 * clamp(uIntensity, 0.3, 1.15), 0.25, 1.0);
  float topMask = 1.0 - smoothstep(maxHeight - 0.24, maxHeight, y);
  float bottomMask = smoothstep(0.0, 0.14, y);

  float density = shape * topMask * bottomMask * clamp(uIntensity, 0.0, 1.25);
  if (density < 0.02) discard;

  vec3 innerCore = vec3(1.0, 0.96, 0.74);
  vec3 midFlame = vec3(1.0, 0.54, 0.10);
  vec3 outerTip = vec3(0.86, 0.16, 0.03);

  float coreMask = smoothstep(0.45, 0.92, density) * (1.0 - y * 0.75);
  vec3 col = mix(outerTip, midFlame, smoothstep(0.12, 0.62, density));
  col = mix(col, innerCore, coreMask);

  float alpha = clamp(density * 1.15, 0.0, 0.96);
  gl_FragColor = vec4(col * (1.1 + coreMask * 0.5), alpha);
}
`;

const PARTICLE_VERT = /* glsl */ `
attribute float aSize;
attribute float aAlpha;
attribute vec3 aColor;

varying float vAlpha;
varying vec3 vColor;

void main() {
  vAlpha = aAlpha;
  vColor = aColor;
  vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
  gl_PointSize = clamp(aSize * (290.0 / max(0.8, -mvPosition.z)), 1.5, 92.0);
  gl_Position = projectionMatrix * mvPosition;
}
`;

const PARTICLE_FRAG = /* glsl */ `
uniform sampler2D uMap;

varying float vAlpha;
varying vec3 vColor;

void main() {
  if (vAlpha <= 0.005) discard;
  vec4 tex = texture2D(uMap, gl_PointCoord);
  float alpha = tex.a * vAlpha;
  if (alpha <= 0.005) discard;
  gl_FragColor = vec4(vColor * tex.rgb, alpha);
}
`;

interface ParticleSlot {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  age: number;
  life: number;
  size: number;
}

interface ParticleLayer {
  points: THREE.Points;
  geometry: THREE.BufferGeometry;
  material: THREE.ShaderMaterial;
  posAttr: THREE.BufferAttribute;
  sizeAttr: THREE.BufferAttribute;
  alphaAttr: THREE.BufferAttribute;
  colorAttr: THREE.BufferAttribute;
  slots: ParticleSlot[];
}

interface FireInstance {
  id: string;
  kind: 'campfire' | 'standing_torch';
  position: THREE.Vector3;
  root: THREE.Group;
  hitbox: THREE.Mesh;
  light: THREE.PointLight;
  flameGroup: THREE.Group;
  flameMaterial: THREE.ShaderMaterial;
  emberMat: THREE.MeshStandardMaterial | null;
  sparks: ParticleLayer;
  smoke: ParticleLayer;
  fuel: number;
  lit: boolean;
  seed: number;
  intensity: number;
  radius: number;
  warmthWeight: number;
  cookingItem: ItemId | null;
  cookOutput: ItemId | null;
  cookElapsed: number;
  sizzleMidPlayed: boolean;
  meatMesh: THREE.Mesh | null;
  meatMat: THREE.MeshStandardMaterial | null;
}

function createSculptedStoneGeometry(): THREE.BufferGeometry {
  const geo = new THREE.DodecahedronGeometry(0.17, 1);
  const pos = geo.getAttribute('position') as THREE.BufferAttribute;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    const n = Math.sin(x * 19.0 + z * 13.0) * 0.08 + Math.cos(y * 17.0 - x * 11.0) * 0.06;
    const s = 1.0 + n;
    pos.setXYZ(i, x * s, y * 0.72 * s, z * s);
  }
  pos.needsUpdate = true;
  geo.computeVertexNormals();
  return geo;
}

export class CampfireManager {
  readonly raycastTargets: THREE.Object3D[] = [];

  private readonly scene: THREE.Scene;
  private readonly textures: TextureBundle;
  private readonly audio: SoundEngine;
  private readonly fires = new Map<string, FireInstance>();

  // Shared geometries & materials
  private readonly stoneGeo: THREE.BufferGeometry;
  private readonly ashGeo: THREE.BufferGeometry;
  private readonly emberGeo: THREE.BufferGeometry;
  private readonly logGeo: THREE.BufferGeometry;
  private readonly postGeo: THREE.BufferGeometry;
  private readonly forkGeo: THREE.BufferGeometry;
  private readonly skewerGeo: THREE.BufferGeometry;
  private readonly meatGeo: THREE.BufferGeometry;
  private readonly flamePlaneGeo: THREE.BufferGeometry;
  private readonly torchFlamePlaneGeo: THREE.BufferGeometry;
  private readonly torchPoleGeo: THREE.BufferGeometry;
  private readonly torchHeadGeo: THREE.BufferGeometry;
  private readonly campfireHitGeo: THREE.BufferGeometry;
  private readonly torchHitGeo: THREE.BufferGeometry;

  private readonly stoneMat: THREE.MeshStandardMaterial;
  private readonly ashMat: THREE.MeshStandardMaterial;
  private readonly charredLogMat: THREE.MeshStandardMaterial;
  private readonly woodStandMat: THREE.MeshStandardMaterial;
  private readonly torchHeadMat: THREE.MeshStandardMaterial;
  private readonly hitMat: THREE.MeshBasicMaterial;

  // Scratch allocations for warmth queries & light sorting
  private readonly scratchNearestPos = new THREE.Vector3();
  private readonly scratchActivePositions: THREE.Vector3[] = [];
  private readonly scratchPosPool: THREE.Vector3[] = [];
  private readonly scratchLightSort: Array<{ fire: FireInstance; distSq: number }> = [];

  constructor(scene: THREE.Scene, textures: TextureBundle, audio: SoundEngine) {
    this.scene = scene;
    this.textures = textures;
    this.audio = audio;

    this.stoneGeo = createSculptedStoneGeometry();
    this.ashGeo = new THREE.CylinderGeometry(0.46, 0.53, 0.06, 14);
    this.emberGeo = new THREE.IcosahedronGeometry(0.24, 1);
    this.logGeo = new THREE.CylinderGeometry(0.058, 0.074, 0.84, 8);
    this.postGeo = new THREE.CylinderGeometry(0.024, 0.032, 0.78, 7);
    this.forkGeo = new THREE.CylinderGeometry(0.014, 0.018, 0.16, 6);
    this.skewerGeo = new THREE.CylinderGeometry(0.014, 0.014, 1.38, 6);
    this.meatGeo = new THREE.SphereGeometry(0.11, 12, 9);
    this.meatGeo.scale(1.35, 0.68, 0.92);

    this.flamePlaneGeo = new THREE.PlaneGeometry(0.68, 0.88, 4, 8);
    this.flamePlaneGeo.translate(0, 0.44, 0);

    this.torchFlamePlaneGeo = new THREE.PlaneGeometry(0.36, 0.52, 4, 6);
    this.torchFlamePlaneGeo.translate(0, 0.26, 0);

    this.torchPoleGeo = new THREE.CylinderGeometry(0.05, 0.072, 2.02, 8);
    this.torchHeadGeo = new THREE.CylinderGeometry(0.088, 0.068, 0.26, 10);

    this.campfireHitGeo = new THREE.CylinderGeometry(0.86, 0.86, 0.95, 10);
    this.torchHitGeo = new THREE.CylinderGeometry(0.28, 0.28, 2.25, 8);

    this.stoneMat = new THREE.MeshStandardMaterial({
      map: textures.rock,
      bumpMap: textures.rockBump,
      bumpScale: 0.035,
      roughness: 0.88,
      metalness: 0.04,
    });
    this.ashMat = new THREE.MeshStandardMaterial({
      color: 0x262220,
      roughness: 0.98,
      metalness: 0.0,
    });
    this.charredLogMat = new THREE.MeshStandardMaterial({
      map: textures.palmBark,
      bumpMap: textures.palmBarkBump,
      bumpScale: 0.025,
      color: 0x6b4e38,
      roughness: 0.92,
      metalness: 0.02,
    });
    this.woodStandMat = new THREE.MeshStandardMaterial({
      map: textures.palmWood,
      roughness: 0.82,
      metalness: 0.02,
    });
    this.torchHeadMat = new THREE.MeshStandardMaterial({
      map: textures.thatch,
      color: 0x9b7a4a,
      roughness: 0.9,
      metalness: 0.02,
    });
    this.hitMat = new THREE.MeshBasicMaterial({
      visible: false,
    });
  }

  private hashSeed(id: string): number {
    let h = 2166136261;
    for (let i = 0; i < id.length; i++) {
      h ^= id.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return ((h >>> 0) % 10000) / 10000;
  }

  private tagRecursive(obj: THREE.Object3D, id: string): void {
    obj.userData.fireId = id;
    for (const child of obj.children) {
      this.tagRecursive(child, id);
    }
  }

  private findFireByMesh(obj: THREE.Object3D | null): FireInstance | null {
    let cur: THREE.Object3D | null = obj;
    while (cur) {
      const id = cur.userData?.fireId;
      if (typeof id === 'string') {
        return this.fires.get(id) ?? null;
      }
      cur = cur.parent;
    }
    return null;
  }

  private createParticleLayer(
    count: number,
    additive: boolean,
    isSmoke: boolean,
    rand: () => number,
    originY: number,
    spread: number,
  ): ParticleLayer {
    const positions = new Float32Array(count * 3);
    const sizes = new Float32Array(count);
    const alphas = new Float32Array(count);
    const colors = new Float32Array(count * 3);
    const slots: ParticleSlot[] = [];

    for (let i = 0; i < count; i++) {
      const life = isSmoke ? 1.6 + rand() * 1.1 : 0.75 + rand() * 0.75;
      const age = rand() * life;
      slots.push({
        x: (rand() - 0.5) * spread,
        y: originY + age * (isSmoke ? 0.55 : 0.9),
        z: (rand() - 0.5) * spread,
        vx: (rand() - 0.5) * (isSmoke ? 0.18 : 0.25),
        vy: isSmoke ? 0.45 + rand() * 0.28 : 0.85 + rand() * 0.65,
        vz: (rand() - 0.5) * (isSmoke ? 0.18 : 0.25),
        age,
        life,
        size: isSmoke ? 0.28 + rand() * 0.18 : 0.075 + rand() * 0.05,
      });
    }

    const geometry = new THREE.BufferGeometry();
    const posAttr = new THREE.BufferAttribute(positions, 3);
    const sizeAttr = new THREE.BufferAttribute(sizes, 1);
    const alphaAttr = new THREE.BufferAttribute(alphas, 1);
    const colorAttr = new THREE.BufferAttribute(colors, 3);
    geometry.setAttribute('position', posAttr);
    geometry.setAttribute('aSize', sizeAttr);
    geometry.setAttribute('aAlpha', alphaAttr);
    geometry.setAttribute('aColor', colorAttr);

    const material = new THREE.ShaderMaterial({
      uniforms: {
        uMap: { value: this.textures.softParticle },
      },
      vertexShader: PARTICLE_VERT,
      fragmentShader: PARTICLE_FRAG,
      transparent: true,
      depthWrite: false,
      blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending,
    });

    const points = new THREE.Points(geometry, material);
    points.frustumCulled = false;
    points.renderOrder = isSmoke ? 4 : 5;

    return {
      points,
      geometry,
      material,
      posAttr,
      sizeAttr,
      alphaAttr,
      colorAttr,
      slots,
    };
  }

  private createFlameGroup(
    planeGeo: THREE.BufferGeometry,
    seed: number,
  ): { group: THREE.Group; material: THREE.ShaderMaterial } {
    const material = new THREE.ShaderMaterial({
      uniforms: {
        uTime: { value: 0 },
        uSeed: { value: seed },
        uIntensity: { value: 1.0 },
      },
      vertexShader: FLAME_VERT,
      fragmentShader: FLAME_FRAG,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
    });

    const group = new THREE.Group();
    for (let i = 0; i < 3; i++) {
      const plane = new THREE.Mesh(planeGeo, material);
      plane.rotation.y = (i * Math.PI) / 3;
      plane.renderOrder = 3;
      group.add(plane);
    }

    return { group, material };
  }

  addCampfire(id: string, x: number, y: number, z: number): void {
    this.removeById(id);

    const seed = this.hashSeed(id);
    const rand = mulberry32(Math.floor(seed * 99991) + 17);
    const root = new THREE.Group();
    root.position.set(x, y, z);

    // Ring of 9 sculpted stones
    const stoneCount = 9;
    for (let i = 0; i < stoneCount; i++) {
      const angle = (i / stoneCount) * Math.PI * 2 + (rand() - 0.5) * 0.12;
      const radius = 0.56 + (rand() - 0.5) * 0.06;
      const stone = new THREE.Mesh(this.stoneGeo, this.stoneMat);
      stone.position.set(Math.cos(angle) * radius, 0.08 + rand() * 0.02, Math.sin(angle) * radius);
      stone.rotation.set(rand() * 0.4, rand() * Math.PI * 2, rand() * 0.4);
      const sx = 0.85 + rand() * 0.42;
      const sy = 0.72 + rand() * 0.35;
      const sz = 0.85 + rand() * 0.42;
      stone.scale.set(sx, sy, sz);
      stone.castShadow = true;
      stone.receiveShadow = true;
      root.add(stone);
    }

    // Ash bed
    const ash = new THREE.Mesh(this.ashGeo, this.ashMat);
    ash.position.y = 0.025;
    ash.receiveShadow = true;
    root.add(ash);

    // Pulsating glowing ember core
    const emberMat = new THREE.MeshStandardMaterial({
      color: 0x3a180d,
      emissive: 0xff4c0d,
      emissiveIntensity: 1.5,
      roughness: 0.85,
      metalness: 0.05,
    });
    const emberCore = new THREE.Mesh(this.emberGeo, emberMat);
    emberCore.position.y = 0.05;
    emberCore.scale.set(1.35, 0.36, 1.35);
    root.add(emberCore);

    // Crossed charred logs
    const logCount = 5;
    for (let i = 0; i < logCount; i++) {
      const a = (i / logCount) * Math.PI * 2 + 0.28;
      const log = new THREE.Mesh(this.logGeo, this.charredLogMat);
      log.position.set(Math.cos(a) * 0.16, 0.13 + (i % 2) * 0.02, Math.sin(a) * 0.16);
      log.rotation.order = 'YXZ';
      log.rotation.y = a;
      log.rotation.z = 1.18 + (rand() - 0.5) * 0.12;
      log.castShadow = true;
      log.receiveShadow = true;
      root.add(log);
    }

    // Forked wooden skewer stand
    for (const side of [-1, 1] as const) {
      const post = new THREE.Mesh(this.postGeo, this.woodStandMat);
      post.position.set(side * 0.64, 0.36, 0);
      post.rotation.z = side * -0.05;
      post.castShadow = true;
      post.receiveShadow = true;
      root.add(post);

      const fork = new THREE.Mesh(this.forkGeo, this.woodStandMat);
      fork.position.set(side * 0.61, 0.69, 0.03);
      fork.rotation.x = 0.55;
      fork.castShadow = true;
      root.add(fork);
    }

    const skewer = new THREE.Mesh(this.skewerGeo, this.woodStandMat);
    skewer.position.set(0, 0.68, 0);
    skewer.rotation.z = Math.PI / 2;
    skewer.castShadow = true;
    root.add(skewer);

    // Cooking meat mesh (mounted on skewer, hidden until cooking starts)
    const meatMat = new THREE.MeshStandardMaterial({
      color: RAW_MEAT_COLOR.clone(),
      roughness: 0.48,
      metalness: 0.04,
    });
    const meatMesh = new THREE.Mesh(this.meatGeo, meatMat);
    meatMesh.position.set(0, 0.68, 0);
    meatMesh.castShadow = true;
    meatMesh.visible = false;
    root.add(meatMesh);

    // Multi-plane licking flames
    const flame = this.createFlameGroup(this.flamePlaneGeo, seed);
    flame.group.position.y = 0.08;
    root.add(flame.group);

    // Rising ember sparks & soft smoke puffs
    const sparks = this.createParticleLayer(16, true, false, rand, 0.18, 0.34);
    const smoke = this.createParticleLayer(9, false, true, rand, 0.65, 0.24);
    root.add(sparks.points);
    root.add(smoke.points);

    // Warm flickering PointLight (castShadow = false to stay within WebGL limits)
    const light = new THREE.PointLight(0xff8a32, 3.4, 15, 1.45);
    light.castShadow = false;
    light.position.set(0, 0.65, 0);
    root.add(light);

    // Raycast hitbox
    const hitbox = new THREE.Mesh(this.campfireHitGeo, this.hitMat);
    hitbox.position.y = 0.48;
    root.add(hitbox);

    this.tagRecursive(root, id);
    this.scene.add(root);
    this.raycastTargets.push(hitbox);

    this.fires.set(id, {
      id,
      kind: 'campfire',
      position: new THREE.Vector3(x, y, z),
      root,
      hitbox,
      light,
      flameGroup: flame.group,
      flameMaterial: flame.material,
      emberMat,
      sparks,
      smoke,
      fuel: 100,
      lit: true,
      seed,
      intensity: 1,
      radius: 9.0,
      warmthWeight: 1.0,
      cookingItem: null,
      cookOutput: null,
      cookElapsed: 0,
      sizzleMidPlayed: false,
      meatMesh,
      meatMat,
    });
  }

  addStandingTorch(id: string, x: number, y: number, z: number): void {
    this.removeById(id);

    const seed = this.hashSeed(id);
    const rand = mulberry32(Math.floor(seed * 99991) + 43);
    const root = new THREE.Group();
    root.position.set(x, y, z);

    const pole = new THREE.Mesh(this.torchPoleGeo, this.charredLogMat);
    pole.position.y = 1.01;
    pole.castShadow = true;
    pole.receiveShadow = true;
    root.add(pole);

    const head = new THREE.Mesh(this.torchHeadGeo, this.torchHeadMat);
    head.position.y = 1.96;
    head.castShadow = true;
    root.add(head);

    const flame = this.createFlameGroup(this.torchFlamePlaneGeo, seed);
    flame.group.position.y = 2.04;
    root.add(flame.group);

    const sparks = this.createParticleLayer(8, true, false, rand, 2.12, 0.16);
    const smoke = this.createParticleLayer(5, false, true, rand, 2.38, 0.12);
    root.add(sparks.points);
    root.add(smoke.points);

    const light = new THREE.PointLight(0xff9638, 2.4, 12.5, 1.5);
    light.castShadow = false;
    light.position.set(0, 2.25, 0);
    root.add(light);

    const hitbox = new THREE.Mesh(this.torchHitGeo, this.hitMat);
    hitbox.position.y = 1.12;
    root.add(hitbox);

    this.tagRecursive(root, id);
    this.scene.add(root);
    this.raycastTargets.push(hitbox);

    this.fires.set(id, {
      id,
      kind: 'standing_torch',
      position: new THREE.Vector3(x, y, z),
      root,
      hitbox,
      light,
      flameGroup: flame.group,
      flameMaterial: flame.material,
      emberMat: null,
      sparks,
      smoke,
      fuel: 100,
      lit: true,
      seed,
      intensity: 0.92,
      radius: 5.5,
      warmthWeight: 0.45,
      cookingItem: null,
      cookOutput: null,
      cookElapsed: 0,
      sizzleMidPlayed: false,
      meatMesh: null,
      meatMat: null,
    });
  }

  removeById(id: string): void {
    const fire = this.fires.get(id);
    if (!fire) return;

    this.scene.remove(fire.root);
    const targetIdx = this.raycastTargets.indexOf(fire.hitbox);
    if (targetIdx !== -1) {
      this.raycastTargets.splice(targetIdx, 1);
    }

    fire.flameMaterial.dispose();
    fire.emberMat?.dispose();
    fire.meatMat?.dispose();
    fire.sparks.geometry.dispose();
    fire.sparks.material.dispose();
    fire.smoke.geometry.dispose();
    fire.smoke.material.dispose();
    this.fires.delete(id);
  }

  refuelByMesh(obj: THREE.Object3D, fuelAmount: number): boolean {
    const fire = this.findFireByMesh(obj);
    if (!fire || fire.kind !== 'campfire' || fuelAmount <= 0) return false;
    if (fire.lit && fire.fuel >= 99.5) return false;

    fire.fuel = clamp(fire.fuel + fuelAmount, 0, 100);
    fire.lit = fire.fuel > 0;
    return true;
  }

  startCookingByMesh(obj: THREE.Object3D, rawItem: ItemId): boolean {
    const fire = this.findFireByMesh(obj);
    if (!fire || fire.kind !== 'campfire' || !fire.lit || fire.cookingItem !== null) {
      return false;
    }

    const cookOutput = ITEM_DEFS[rawItem]?.cookOutput;
    if (!cookOutput) return false;

    fire.cookingItem = rawItem;
    fire.cookOutput = cookOutput;
    fire.cookElapsed = 0;
    fire.sizzleMidPlayed = false;

    if (fire.meatMesh && fire.meatMat) {
      fire.meatMat.color.copy(RAW_MEAT_COLOR);
      fire.meatMat.roughness = 0.46;
      fire.meatMesh.rotation.set(0, 0, 0);
      fire.meatMesh.visible = true;
    }

    this.audio.playSizzle();
    return true;
  }

  getPromptForMesh(
    obj: THREE.Object3D,
    hasFuel: boolean,
    hasRawMeat: boolean,
  ): { key: string; label: string } | null {
    const fire = this.findFireByMesh(obj);
    if (!fire || fire.kind !== 'campfire') return null;

    if (fire.cookingItem) {
      const pct = Math.min(99, Math.round((fire.cookElapsed / COOK_DURATION) * 100));
      const itemLabel = ITEM_DEFS[fire.cookingItem].shortName;
      if (hasFuel && fire.fuel < 95) {
        return { key: 'E', label: `Roasting ${itemLabel} (${pct}%) / [E] Add Fuel` };
      }
      return { key: '', label: `Roasting ${itemLabel}... (${pct}%)` };
    }

    if (!fire.lit) {
      return hasFuel
        ? { key: 'E', label: 'Relight Campfire' }
        : { key: 'E', label: 'Campfire Out (Need Wood)' };
    }

    const fuelPct = Math.round(fire.fuel);
    if (hasRawMeat && hasFuel) {
      return { key: 'F', label: `Roast Meat / [E] Add Fuel (${fuelPct}%)` };
    }
    if (hasRawMeat) {
      return { key: 'F', label: `Roast Meat (${fuelPct}% fuel)` };
    }
    if (hasFuel) {
      return { key: 'E', label: `Add Fuel (${fuelPct}%)` };
    }
    return { key: 'E', label: `Campfire (${fuelPct}% fuel)` };
  }

  getWarmthAt(pos: THREE.Vector3): {
    warmth: number;
    nearestPos: THREE.Vector3;
    nearestIntensity: number;
    activeFirePositions: THREE.Vector3[];
  } {
    let warmth = 0;
    let nearestDistSq = Infinity;
    let nearestIntensity = 0;
    this.scratchActivePositions.length = 0;
    this.scratchNearestPos.set(0, -999, 0);

    let poolIdx = 0;
    for (const fire of this.fires.values()) {
      if (!fire.lit || fire.intensity <= 0.01) continue;

      let pooled = this.scratchPosPool[poolIdx];
      if (!pooled) {
        pooled = new THREE.Vector3();
        this.scratchPosPool.push(pooled);
      }
      pooled.copy(fire.position);
      this.scratchActivePositions.push(pooled);
      poolIdx++;

      const dx = pos.x - fire.position.x;
      const dy = pos.y - fire.position.y;
      const dz = pos.z - fire.position.z;
      const distSq = dx * dx + dy * dy + dz * dz;

      if (distSq < nearestDistSq) {
        nearestDistSq = distSq;
        this.scratchNearestPos.copy(fire.position);
        nearestIntensity = fire.intensity;
      }

      if (distSq < fire.radius * fire.radius) {
        const dist = Math.sqrt(distSq);
        const falloff = Math.pow(1 - dist / fire.radius, 1.45);
        warmth += falloff * fire.intensity * fire.warmthWeight;
      }
    }

    return {
      warmth: clamp(warmth, 0, 1),
      nearestPos: this.scratchNearestPos,
      nearestIntensity,
      activeFirePositions: this.scratchActivePositions,
    };
  }

  private updateParticles(
    layer: ParticleLayer,
    dt: number,
    time: number,
    active: boolean,
    isSmoke: boolean,
    originY: number,
    spread: number,
    intensity: number,
  ): void {
    const posArr = layer.posAttr.array as Float32Array;
    const sizeArr = layer.sizeAttr.array as Float32Array;
    const alphaArr = layer.alphaAttr.array as Float32Array;
    const colArr = layer.colorAttr.array as Float32Array;
    const slots = layer.slots;

    for (let i = 0; i < slots.length; i++) {
      const p = slots[i];
      p.age += dt;
      if (p.age >= p.life) {
        p.age = 0;
        const angle = (i * 2.39996 + time * 3.7) % (Math.PI * 2);
        const r = ((i * 0.618 + time) % 1) * spread * 0.5;
        p.x = Math.cos(angle) * r;
        p.y = originY;
        p.z = Math.sin(angle) * r;
      }

      const t = p.age / p.life;
      if (active) {
        const swirl = Math.sin(time * 3.5 + i * 1.9 + p.age * 4.0) * (isSmoke ? 0.22 : 0.35);
        p.x += (p.vx + swirl * 0.4) * dt;
        p.y += p.vy * dt * (isSmoke ? 1.0 : 0.75 + 0.45 * intensity);
        p.z += (p.vz + Math.cos(time * 2.9 + i * 2.3) * 0.14) * dt;
      }

      const i3 = i * 3;
      posArr[i3] = p.x;
      posArr[i3 + 1] = p.y;
      posArr[i3 + 2] = p.z;

      if (!active) {
        alphaArr[i] = 0;
        sizeArr[i] = 0;
        continue;
      }

      if (isSmoke) {
        const fadeIn = clamp(t / 0.2, 0, 1);
        const fadeOut = 1 - clamp((t - 0.3) / 0.7, 0, 1);
        alphaArr[i] = fadeIn * fadeOut * 0.28 * clamp(intensity, 0.35, 1.0);
        sizeArr[i] = p.size * (0.65 + t * 1.75);
        const shade = lerp(0.42, 0.62, t);
        colArr[i3] = shade;
        colArr[i3 + 1] = shade * 0.96;
        colArr[i3 + 2] = shade * 0.92;
      } else {
        const fadeOut = 1 - t * t;
        alphaArr[i] = fadeOut * 0.92 * clamp(intensity, 0.25, 1.1);
        sizeArr[i] = p.size * (1.0 - t * 0.55);
        colArr[i3] = 1.0;
        colArr[i3 + 1] = lerp(0.78, 0.22, t);
        colArr[i3 + 2] = lerp(0.28, 0.02, t);
      }
    }

    layer.posAttr.needsUpdate = true;
    layer.sizeAttr.needsUpdate = true;
    layer.alphaAttr.needsUpdate = true;
    layer.colorAttr.needsUpdate = true;
  }

  update(
    dt: number,
    time: number,
    playerPos: THREE.Vector3,
    onCookComplete: (cookedItem: ItemId) => void,
  ): void {
    const stepDt = Math.min(Math.max(dt, 0), 0.1);
    this.scratchLightSort.length = 0;

    for (const fire of this.fires.values()) {
      // Fuel consumption on campfires
      if (fire.kind === 'campfire' && fire.lit) {
        fire.fuel = Math.max(0, fire.fuel - stepDt * CAMPFIRE_FUEL_BURN_RATE);
        if (fire.fuel <= 0) {
          fire.lit = false;
        }
      }

      // Flickering intensity
      if (fire.lit) {
        const fuelScale = fire.kind === 'campfire' ? 0.45 + 0.55 * clamp(fire.fuel / 100, 0, 1) : 0.92;
        const flicker =
          1.0 +
          0.11 * Math.sin(time * 9.5 + fire.seed * 31.0) +
          0.07 * Math.sin(time * 16.3 + fire.seed * 17.0) +
          0.05 * Math.cos(time * 23.1 + fire.seed * 7.0);
        fire.intensity = clamp(fuelScale * flicker, 0.25, 1.2);
      } else {
        fire.intensity = 0;
      }

      // Update flame shader uniforms
      fire.flameGroup.visible = fire.lit;
      fire.flameMaterial.uniforms['uTime'].value = time;
      fire.flameMaterial.uniforms['uIntensity'].value = fire.intensity;

      // Update ember bed glow
      if (fire.emberMat) {
        fire.emberMat.emissiveIntensity = fire.lit ? 0.9 + fire.intensity * 1.1 : 0.0;
      }

      // Update cooking progress
      if (fire.kind === 'campfire' && fire.lit && fire.cookingItem && fire.cookOutput) {
        fire.cookElapsed += stepDt;
        const progress = clamp(fire.cookElapsed / COOK_DURATION, 0, 1);

        if (fire.meatMesh && fire.meatMat) {
          fire.meatMat.color.lerpColors(RAW_MEAT_COLOR, SEARED_MEAT_COLOR, progress);
          fire.meatMat.roughness = lerp(0.46, 0.68, progress);
          fire.meatMesh.rotation.x = Math.sin(time * 1.6) * 0.35;
          fire.meatMesh.position.y = 0.68 + Math.sin(time * 24.0) * 0.004;
        }

        if (!fire.sizzleMidPlayed && fire.cookElapsed >= 1.9) {
          fire.sizzleMidPlayed = true;
          if (playerPos.distanceToSquared(fire.position) < 18 * 18) {
            this.audio.playSizzle();
          }
        }

        if (fire.cookElapsed >= COOK_DURATION) {
          const finishedItem = fire.cookOutput;
          fire.cookingItem = null;
          fire.cookOutput = null;
          fire.cookElapsed = 0;
          fire.sizzleMidPlayed = false;
          if (fire.meatMesh) {
            fire.meatMesh.visible = false;
          }
          onCookComplete(finishedItem);
        }
      }

      // Particle updates (skip if very far from player)
      const dx = fire.position.x - playerPos.x;
      const dy = fire.position.y - playerPos.y;
      const dz = fire.position.z - playerPos.z;
      const distSq = dx * dx + dy * dy + dz * dz;

      if (distSq < 55 * 55) {
        const sparkOriginY = fire.kind === 'campfire' ? 0.16 : 2.1;
        const smokeOriginY = fire.kind === 'campfire' ? 0.65 : 2.35;
        const spread = fire.kind === 'campfire' ? 0.34 : 0.16;

        this.updateParticles(fire.sparks, stepDt, time, fire.lit, false, sparkOriginY, spread, fire.intensity);
        this.updateParticles(fire.smoke, stepDt, time, fire.lit, true, smokeOriginY, spread * 0.75, fire.intensity);
      }

      // Light intensity & sorting queue
      if (fire.lit) {
        const baseLight = fire.kind === 'campfire' ? 3.2 : 2.2;
        fire.light.intensity = baseLight * fire.intensity;
        this.scratchLightSort.push({ fire, distSq });
      } else {
        fire.light.visible = false;
        fire.light.intensity = 0;
      }
    }

    // Only keep the closest MAX_ACTIVE_POINT_LIGHTS active so WebGL shader uniforms stay well under limits
    this.scratchLightSort.sort((a, b) => a.distSq - b.distSq);
    for (let i = 0; i < this.scratchLightSort.length; i++) {
      this.scratchLightSort[i].fire.light.visible = i < MAX_ACTIVE_POINT_LIGHTS;
    }
  }

  reset(): void {
    const ids = Array.from(this.fires.keys());
    for (const id of ids) {
      this.removeById(id);
    }
  }

  dispose(): void {
    this.reset();
    this.stoneGeo.dispose();
    this.ashGeo.dispose();
    this.emberGeo.dispose();
    this.logGeo.dispose();
    this.postGeo.dispose();
    this.forkGeo.dispose();
    this.skewerGeo.dispose();
    this.meatGeo.dispose();
    this.flamePlaneGeo.dispose();
    this.torchFlamePlaneGeo.dispose();
    this.torchPoleGeo.dispose();
    this.torchHeadGeo.dispose();
    this.campfireHitGeo.dispose();
    this.torchHitGeo.dispose();

    this.stoneMat.dispose();
    this.ashMat.dispose();
    this.charredLogMat.dispose();
    this.woodStandMat.dispose();
    this.torchHeadMat.dispose();
    this.hitMat.dispose();
  }
}
