import * as THREE from 'three';
import {
  getTerrainHeight,
  getTerrainSlope,
  isInFreshSpring,
  isNearFreshSpring,
  PLAYER_SPAWN,
} from '../core/islandMath';
import { clamp, lerp, mulberry32 } from '../core/noise';
import { SoundEngine } from '../audio/soundEngine';
import { TextureBundle } from '../graphics/textures';
import { PickupManager } from './pickups';

export interface TreeCollider {
  x: number;
  z: number;
  radius: number;
}

interface FrondInstance {
  mesh: THREE.Mesh;
  basePitch: number;
  baseRoll: number;
  phase: number;
}

interface PalmTree {
  id: number;
  x: number;
  z: number;
  groundY: number;
  trunkHeight: number;
  hp: number;
  maxHp: number;
  state: 'standing' | 'falling' | 'felled';
  rootGroup: THREE.Group;
  fallPivot: THREE.Group;
  crownGroup: THREE.Group;
  trunkMeshes: THREE.Mesh[];
  fronds: FrondInstance[];
  shakeTime: number;
  shakeDirX: number;
  shakeDirZ: number;
  fallAxis: THREE.Vector3;
  fallDirX: number;
  fallDirZ: number;
  fallAngle: number;
  fallVel: number;
  targetFallAngle: number;
  growthScale: number;
  windPhase: number;
}

interface BurstParticle {
  mesh: THREE.Mesh;
  vx: number;
  vy: number;
  vz: number;
  rx: number;
  ry: number;
  rz: number;
  age: number;
  life: number;
}

const TARGET_INITIAL_TREES = 24;
const MIN_STANDING_TREES = 14;
const TREE_MAX_HP = 5;
const TRUNK_SEGMENTS = 7;

export class PalmTreeManager {
  public readonly raycastTargets: THREE.Object3D[] = [];

  private readonly scene: THREE.Scene;
  private readonly textures: TextureBundle;
  private readonly pickups: PickupManager;
  private readonly audio: SoundEngine;

  private readonly trees = new Map<number, PalmTree>();
  private readonly particles: BurstParticle[] = [];
  private nextTreeId = 1;
  private regrowthTimer = 0;

  // Shared materials & geometries
  private readonly barkMat: THREE.MeshStandardMaterial;
  private readonly frondMat: THREE.MeshStandardMaterial;
  private readonly coconutMat: THREE.MeshStandardMaterial;
  private readonly chipMat: THREE.MeshStandardMaterial;
  private readonly leafChipMat: THREE.MeshStandardMaterial;
  private readonly stumpGeo: THREE.CylinderGeometry;
  private readonly frondGeo: THREE.PlaneGeometry;
  private readonly coconutGeo: THREE.SphereGeometry;
  private readonly chipGeo: THREE.BoxGeometry;
  private readonly leafChipGeo: THREE.PlaneGeometry;
  private readonly segmentGeos: THREE.CylinderGeometry[] = [];

  constructor(
    scene: THREE.Scene,
    textures: TextureBundle,
    pickups: PickupManager,
    audio: SoundEngine,
  ) {
    this.scene = scene;
    this.textures = textures;
    this.pickups = pickups;
    this.audio = audio;

    this.barkMat = new THREE.MeshStandardMaterial({
      map: this.textures.palmBark,
      bumpMap: this.textures.palmBarkBump,
      bumpScale: 0.045,
      roughness: 0.92,
      metalness: 0.02,
    });

    this.frondMat = new THREE.MeshStandardMaterial({
      map: this.textures.palmFrond,
      alphaTest: 0.4,
      side: THREE.DoubleSide,
      roughness: 0.72,
      metalness: 0.02,
    });

    this.coconutMat = new THREE.MeshStandardMaterial({
      color: 0x5c4022,
      bumpMap: this.textures.palmBarkBump,
      bumpScale: 0.015,
      roughness: 0.88,
    });

    this.chipMat = new THREE.MeshStandardMaterial({
      map: this.textures.palmWood,
      roughness: 0.84,
    });

    this.leafChipMat = new THREE.MeshStandardMaterial({
      color: 0x528f2e,
      side: THREE.DoubleSide,
      roughness: 0.75,
    });

    // Stump sunk -0.25m into ground (height 0.74, centered at y = 0.12 -> bottom at -0.25)
    this.stumpGeo = new THREE.CylinderGeometry(0.225, 0.3, 0.74, 10);
    this.stumpGeo.translate(0, 0.12, 0);

    // Pre-build 7 normalized tapered segment geometries (unit height 1.0, scaled per tree)
    for (let i = 0; i < TRUNK_SEGMENTS; i++) {
      const t0 = i / TRUNK_SEGMENTS;
      const t1 = (i + 1) / TRUNK_SEGMENTS;
      const r0 = lerp(0.22, 0.105, t0);
      const r1 = lerp(0.22, 0.105, t1);
      const segGeo = new THREE.CylinderGeometry(r1, r0, 1.0, 9);
      this.segmentGeos.push(segGeo);
    }

    this.frondGeo = this.createArchedFrondGeometry();
    this.coconutGeo = new THREE.SphereGeometry(0.145, 10, 8);
    this.coconutGeo.scale(0.95, 1.18, 0.95);

    this.chipGeo = new THREE.BoxGeometry(0.08, 0.035, 0.05);
    this.leafChipGeo = new THREE.PlaneGeometry(0.24, 0.12);

    this.spawnInitialTrees();
  }

  public getColliders(): TreeCollider[] {
    const colliders: TreeCollider[] = [];
    for (const tree of this.trees.values()) {
      if (tree.state === 'standing') {
        colliders.push({
          x: tree.x,
          z: tree.z,
          radius: 0.34 * tree.growthScale,
        });
      }
    }
    return colliders;
  }

  public hitTreeByMesh(
    obj: THREE.Object3D,
    hitPoint: THREE.Vector3,
    playerPos: THREE.Vector3,
  ): { hit: boolean; felled: boolean } {
    const tree = this.findTreeFromObject(obj);
    if (!tree || tree.state !== 'standing') {
      return { hit: false, felled: false };
    }

    tree.hp = Math.max(0, tree.hp - 1);
    this.audio.playChop();
    this.spawnWoodChipBurst(hitPoint, 10);

    // Away from player horizontal vector
    let dx = tree.x - playerPos.x;
    let dz = tree.z - playerPos.z;
    const len = Math.hypot(dx, dz);
    if (len > 0.001) {
      dx /= len;
      dz /= len;
    } else {
      dx = 1;
      dz = 0;
    }

    tree.shakeTime = 0.42;
    tree.shakeDirX = dx;
    tree.shakeDirZ = dz;

    if (tree.hp <= 0) {
      this.startTreeFall(tree, dx, dz);
      return { hit: true, felled: true };
    }

    return { hit: true, felled: false };
  }

  public getPromptForMesh(obj: THREE.Object3D): { key: string; label: string } | null {
    const tree = this.findTreeFromObject(obj);
    if (!tree || tree.state !== 'standing') return null;

    return {
      key: 'LMB',
      label: `Chop Palm Tree (${tree.hp}/${tree.maxHp})`,
    };
  }

  public update(dt: number, time: number, tripIntensity: number): void {
    const clampedDt = Math.min(dt, 0.05);
    if (clampedDt <= 0) return;

    let standingCount = 0;

    for (const tree of this.trees.values()) {
      if (tree.state === 'standing') {
        standingCount++;

        // Sapling growth
        if (tree.growthScale < 1.0) {
          tree.growthScale = Math.min(1.0, tree.growthScale + clampedDt * 0.065);
          tree.rootGroup.scale.setScalar(tree.growthScale);
        }

        // Tropical breeze sway on fronds (organically amplified during hallucination)
        const tripBoost = 1 + tripIntensity * 1.45;
        const windAmp = (0.048 + Math.sin(time * 0.7 + tree.windPhase) * 0.018) * tripBoost;

        for (const frond of tree.fronds) {
          const localWave = Math.sin(time * 1.9 + frond.phase + tree.windPhase) * windAmp;
          const twistWave = Math.cos(time * 1.35 + frond.phase * 1.7) * windAmp * 0.55;
          frond.mesh.rotation.x = frond.basePitch + localWave;
          frond.mesh.rotation.z = frond.baseRoll + twistWave;
        }

        // Hit shake impulse
        if (tree.shakeTime > 0) {
          tree.shakeTime = Math.max(0, tree.shakeTime - clampedDt);
          const decay = tree.shakeTime / 0.42;
          const osc = Math.sin(tree.shakeTime * 36) * 0.075 * decay;
          tree.fallPivot.rotation.set(tree.shakeDirZ * osc, 0, -tree.shakeDirX * osc);
        } else {
          // Subtle whole-crown breathing sway
          const sway = Math.sin(time * 0.85 + tree.windPhase) * 0.016 * tripBoost;
          tree.fallPivot.rotation.set(sway, 0, sway * 0.6);
        }
      } else if (tree.state === 'falling') {
        // Gravity-accelerated tipping rotation
        const gravityTorque = Math.max(0.28, Math.sin(tree.fallAngle + 0.18));
        tree.fallVel += gravityTorque * 3.1 * clampedDt;
        tree.fallAngle = Math.min(tree.targetFallAngle, tree.fallAngle + tree.fallVel * clampedDt);

        tree.fallPivot.setRotationFromAxisAngle(tree.fallAxis, tree.fallAngle);

        if (tree.fallAngle >= tree.targetFallAngle) {
          this.completeTreeFall(tree);
        }
      }
    }

    // Update wood-chip & leaf burst particles
    for (let i = this.particles.length - 1; i >= 0; i--) {
      const p = this.particles[i];
      p.age += clampedDt;
      if (p.age >= p.life) {
        this.scene.remove(p.mesh);
        this.particles.splice(i, 1);
        continue;
      }

      p.vy -= 16.5 * clampedDt;
      p.mesh.position.x += p.vx * clampedDt;
      p.mesh.position.y += p.vy * clampedDt;
      p.mesh.position.z += p.vz * clampedDt;
      p.mesh.rotation.x += p.rx * clampedDt;
      p.mesh.rotation.y += p.ry * clampedDt;
      p.mesh.rotation.z += p.rz * clampedDt;

      const floorY = getTerrainHeight(p.mesh.position.x, p.mesh.position.z) + 0.03;
      if (p.mesh.position.y < floorY) {
        p.mesh.position.y = floorY;
        p.vy = -p.vy * 0.25;
        p.vx *= 0.65;
        p.vz *= 0.65;
      }

      const fade = 1 - p.age / p.life;
      p.mesh.scale.setScalar(clamp(fade * 1.2, 0.05, 1));
    }

    // Slow sapling regrowth if island tree count drops below 14
    if (standingCount < MIN_STANDING_TREES) {
      this.regrowthTimer += clampedDt;
      if (this.regrowthTimer >= 26) {
        this.regrowthTimer = 0;
        this.regrowOneSapling();
      }
    } else {
      this.regrowthTimer = 0;
    }
  }

  public reset(): void {
    this.clearAllTreesAndParticles();
    this.regrowthTimer = 0;
    this.spawnInitialTrees();
  }

  public dispose(): void {
    this.clearAllTreesAndParticles();

    this.barkMat.dispose();
    this.frondMat.dispose();
    this.coconutMat.dispose();
    this.chipMat.dispose();
    this.leafChipMat.dispose();
    this.stumpGeo.dispose();
    this.frondGeo.dispose();
    this.coconutGeo.dispose();
    this.chipGeo.dispose();
    this.leafChipGeo.dispose();
    for (const geo of this.segmentGeos) {
      geo.dispose();
    }
  }

  private spawnInitialTrees(): void {
    const rand = mulberry32(82193);
    const positions: { x: number; z: number }[] = [];
    let attempts = 0;

    while (positions.length < TARGET_INITIAL_TREES && attempts < 1400) {
      attempts++;

      // Mix of sandy beach perimeter (first 14) and grassy interior (remaining 10)
      const isBeachRing = positions.length < 14;
      const angle = rand() * Math.PI * 2;
      const radius = isBeachRing ? 36 + rand() * 21 : 12 + rand() * 26;
      const x = Math.cos(angle) * radius;
      const z = Math.sin(angle) * radius;

      if (!this.isValidTreeSpot(x, z, positions, 6.4)) continue;

      positions.push({ x, z });
      this.createPalmTree(x, z, rand, 1.0);
    }
  }

  private isValidTreeSpot(
    x: number,
    z: number,
    existing: { x: number; z: number }[],
    minSpacing: number,
  ): boolean {
    const h = getTerrainHeight(x, z);
    if (h < 0.65 || h > 5.8) return false;
    if (isInFreshSpring(x, z) || isNearFreshSpring(x, z, 2.0)) return false;
    if (getTerrainSlope(x, z) > 0.35) return false;
    if (Math.hypot(x - PLAYER_SPAWN.x, z - PLAYER_SPAWN.z) < 6.0) return false;

    for (const pos of existing) {
      if (Math.hypot(x - pos.x, z - pos.z) < minSpacing) {
        return false;
      }
    }
    return true;
  }

  private createPalmTree(
    x: number,
    z: number,
    rand: () => number,
    initialScale: number,
  ): PalmTree {
    const id = this.nextTreeId++;
    const groundY = getTerrainHeight(x, z);

    const rootGroup = new THREE.Group();
    rootGroup.position.set(x, groundY, z);
    rootGroup.scale.setScalar(initialScale);
    rootGroup.userData.treeId = id;

    // Stump base sunk -0.25m into ground
    const stump = new THREE.Mesh(this.stumpGeo, this.barkMat);
    stump.castShadow = true;
    stump.receiveShadow = true;
    stump.userData.treeId = id;
    rootGroup.add(stump);

    // Fall pivot right at top of stump
    const fallPivot = new THREE.Group();
    fallPivot.position.set(0, 0.44, 0);
    fallPivot.userData.treeId = id;
    rootGroup.add(fallPivot);

    // Curved 7-segment tapered trunk
    const trunkHeight = 5.8 + rand() * 2.4;
    const leanAzimuth = rand() * Math.PI * 2;
    const leanAmount = 0.65 + rand() * 0.95;
    const leanCos = Math.cos(leanAzimuth);
    const leanSin = Math.sin(leanAzimuth);

    const trunkMeshes: THREE.Mesh[] = [];
    const upVec = new THREE.Vector3(0, 1, 0);
    let topPos = new THREE.Vector3(0, trunkHeight, 0);

    for (let i = 0; i < TRUNK_SEGMENTS; i++) {
      const t0 = i / TRUNK_SEGMENTS;
      const t1 = (i + 1) / TRUNK_SEGMENTS;

      const p0 = new THREE.Vector3(
        leanCos * leanAmount * t0 * t0,
        trunkHeight * t0,
        leanSin * leanAmount * t0 * t0,
      );
      const p1 = new THREE.Vector3(
        leanCos * leanAmount * t1 * t1,
        trunkHeight * t1,
        leanSin * leanAmount * t1 * t1,
      );

      const dir = new THREE.Vector3().subVectors(p1, p0);
      const segLen = dir.length();
      dir.normalize();

      const segMesh = new THREE.Mesh(this.segmentGeos[i], this.barkMat);
      segMesh.position.copy(p0).addScaledVector(dir, segLen * 0.5);
      segMesh.scale.set(1, segLen * 1.06, 1);
      segMesh.quaternion.setFromUnitVectors(upVec, dir);
      segMesh.castShadow = true;
      segMesh.receiveShadow = true;
      segMesh.userData.treeId = id;

      fallPivot.add(segMesh);
      trunkMeshes.push(segMesh);
      this.raycastTargets.push(segMesh);
      topPos = p1;
    }

    // Crown at top of trunk
    const crownGroup = new THREE.Group();
    crownGroup.position.copy(topPos);
    crownGroup.userData.treeId = id;
    fallPivot.add(crownGroup);

    // 10 drooping arched serrated palm fronds
    const fronds: FrondInstance[] = [];
    const frondCount = 10;
    for (let i = 0; i < frondCount; i++) {
      const isUpperTier = i >= 6;
      const yaw =
        (i / frondCount) * Math.PI * 2 +
        (isUpperTier ? 0.28 : 0) +
        (rand() - 0.5) * 0.25;

      const frondHolder = new THREE.Group();
      frondHolder.rotation.y = yaw;
      crownGroup.add(frondHolder);

      const frondMesh = new THREE.Mesh(this.frondGeo, this.frondMat);
      const basePitch = isUpperTier ? -0.32 + rand() * 0.18 : 0.14 + rand() * 0.22;
      const baseRoll = (rand() - 0.5) * 0.18;
      frondMesh.rotation.x = basePitch;
      frondMesh.rotation.z = baseRoll;
      const lenScale = isUpperTier ? 0.86 + rand() * 0.15 : 0.98 + rand() * 0.18;
      frondMesh.scale.set(lenScale, lenScale, lenScale);
      frondMesh.castShadow = true;
      frondHolder.add(frondMesh);

      fronds.push({
        mesh: frondMesh,
        basePitch,
        baseRoll,
        phase: rand() * Math.PI * 2,
      });
    }

    // 2–3 hanging coconuts under the crown
    const coconutCount = 2 + (rand() > 0.45 ? 1 : 0);
    for (let i = 0; i < coconutCount; i++) {
      const cAng = (i / coconutCount) * Math.PI * 2 + rand() * 0.5;
      const coconut = new THREE.Mesh(this.coconutGeo, this.coconutMat);
      coconut.position.set(
        Math.cos(cAng) * 0.19,
        -0.18 - rand() * 0.08,
        Math.sin(cAng) * 0.19,
      );
      coconut.rotation.set(rand() * 0.4, cAng, rand() * 0.4);
      coconut.castShadow = true;
      crownGroup.add(coconut);
    }

    this.scene.add(rootGroup);

    const tree: PalmTree = {
      id,
      x,
      z,
      groundY,
      trunkHeight,
      hp: TREE_MAX_HP,
      maxHp: TREE_MAX_HP,
      state: 'standing',
      rootGroup,
      fallPivot,
      crownGroup,
      trunkMeshes,
      fronds,
      shakeTime: 0,
      shakeDirX: 0,
      shakeDirZ: 0,
      fallAxis: new THREE.Vector3(1, 0, 0),
      fallDirX: 1,
      fallDirZ: 0,
      fallAngle: 0,
      fallVel: 0,
      targetFallAngle: Math.PI * 0.48,
      growthScale: initialScale,
      windPhase: rand() * Math.PI * 2,
    };

    this.trees.set(id, tree);
    return tree;
  }

  private startTreeFall(tree: PalmTree, dirX: number, dirZ: number): void {
    tree.state = 'falling';
    tree.fallDirX = dirX;
    tree.fallDirZ = dirZ;
    tree.fallAngle = 0;
    tree.fallVel = 0.25;

    // Horizontal axis perpendicular to (dirX, 0, dirZ) so positive rotation tips along +dir
    tree.fallAxis.set(dirZ, 0, -dirX).normalize();

    const tipX = tree.x + dirX * tree.trunkHeight;
    const tipZ = tree.z + dirZ * tree.trunkHeight;
    const groundDelta = getTerrainHeight(tipX, tipZ) - tree.groundY;
    tree.targetFallAngle = clamp(
      Math.PI * 0.5 - Math.atan2(groundDelta, tree.trunkHeight),
      1.12,
      1.84,
    );

    // Immediately remove trunk segments from raycastTargets while falling
    for (const seg of tree.trunkMeshes) {
      const idx = this.raycastTargets.indexOf(seg);
      if (idx !== -1) {
        this.raycastTargets.splice(idx, 1);
      }
    }

    this.audio.playTreeFall();
  }

  private completeTreeFall(tree: PalmTree): void {
    tree.state = 'felled';

    // Remove trunk and canopy, leaving the stump behind
    tree.rootGroup.remove(tree.fallPivot);

    const dirX = tree.fallDirX;
    const dirZ = tree.fallDirZ;
    const perpX = -dirZ;
    const perpZ = dirX;
    const reach = tree.trunkHeight * 0.92;

    // Leaf burst at canopy impact site
    const crownX = tree.x + dirX * reach;
    const crownZ = tree.z + dirZ * reach;
    const crownY = getTerrainHeight(crownX, crownZ) + 0.5;
    this.spawnLeafBurst(new THREE.Vector3(crownX, crownY, crownZ), 22);

    // Drop 4 palm_log along the fallen trunk line
    const logDists = [1.3, 2.4, 3.55, 4.7];
    for (let i = 0; i < logDists.length; i++) {
      const d = logDists[i];
      const lat = (i % 2 === 0 ? 1 : -1) * 0.22;
      const lx = tree.x + dirX * d + perpX * lat;
      const lz = tree.z + dirZ * d + perpZ * lat;
      const ly = getTerrainHeight(lx, lz) + 0.35;
      this.pickups.spawnItem('palm_log', lx, ly, lz, 1);
    }

    // Drop 3 palm_frond near the fallen crown
    const frondOffsets: [number, number][] = [
      [reach - 0.3, -0.55],
      [reach + 0.45, 0.5],
      [reach + 0.85, -0.15],
    ];
    for (const [d, lat] of frondOffsets) {
      const fx = tree.x + dirX * d + perpX * lat;
      const fz = tree.z + dirZ * d + perpZ * lat;
      const fy = getTerrainHeight(fx, fz) + 0.55;
      this.pickups.spawnItem('palm_frond', fx, fy, fz, 1);
    }

    // Drop 2 coconuts near the fallen crown
    const coconutOffsets: [number, number][] = [
      [reach - 0.1, 0.48],
      [reach + 0.55, -0.45],
    ];
    for (const [d, lat] of coconutOffsets) {
      const cx = tree.x + dirX * d + perpX * lat;
      const cz = tree.z + dirZ * d + perpZ * lat;
      const cy = getTerrainHeight(cx, cz) + 0.65;
      this.pickups.spawnItem('coconut', cx, cy, cz, 1);
    }
  }

  private regrowOneSapling(): void {
    const existingPositions: { x: number; z: number }[] = [];
    let felledTree: PalmTree | null = null;

    for (const t of this.trees.values()) {
      if (t.state === 'felled' && !felledTree) {
        felledTree = t;
      } else if (t.state === 'standing' || t.state === 'falling') {
        existingPositions.push({ x: t.x, z: t.z });
      }
    }

    const rand = mulberry32((Date.now() ^ (this.nextTreeId * 7919)) >>> 0);

    if (felledTree) {
      this.scene.remove(felledTree.rootGroup);
      this.trees.delete(felledTree.id);
      this.createPalmTree(felledTree.x, felledTree.z, rand, 0.18);
      return;
    }

    // Fallback: find a new valid spot
    for (let attempt = 0; attempt < 250; attempt++) {
      const ang = rand() * Math.PI * 2;
      const rad = 14 + rand() * 42;
      const x = Math.cos(ang) * rad;
      const z = Math.sin(ang) * rad;
      if (this.isValidTreeSpot(x, z, existingPositions, 6.0)) {
        this.createPalmTree(x, z, rand, 0.18);
        return;
      }
    }
  }

  private spawnWoodChipBurst(origin: THREE.Vector3, count: number): void {
    for (let i = 0; i < count; i++) {
      const mesh = new THREE.Mesh(this.chipGeo, this.chipMat);
      mesh.position.copy(origin);
      mesh.castShadow = true;
      this.scene.add(mesh);

      const angle = Math.random() * Math.PI * 2;
      const speed = 1.8 + Math.random() * 2.8;
      this.particles.push({
        mesh,
        vx: Math.cos(angle) * speed,
        vy: 1.8 + Math.random() * 2.6,
        vz: Math.sin(angle) * speed,
        rx: (Math.random() - 0.5) * 14,
        ry: (Math.random() - 0.5) * 14,
        rz: (Math.random() - 0.5) * 14,
        age: 0,
        life: 0.65 + Math.random() * 0.35,
      });
    }
  }

  private spawnLeafBurst(origin: THREE.Vector3, count: number): void {
    for (let i = 0; i < count; i++) {
      const mesh = new THREE.Mesh(this.leafChipGeo, this.leafChipMat);
      mesh.position.set(
        origin.x + (Math.random() - 0.5) * 2.2,
        origin.y + Math.random() * 0.8,
        origin.z + (Math.random() - 0.5) * 2.2,
      );
      this.scene.add(mesh);

      const angle = Math.random() * Math.PI * 2;
      const speed = 1.2 + Math.random() * 3.2;
      this.particles.push({
        mesh,
        vx: Math.cos(angle) * speed,
        vy: 2.2 + Math.random() * 3.4,
        vz: Math.sin(angle) * speed,
        rx: (Math.random() - 0.5) * 9,
        ry: (Math.random() - 0.5) * 9,
        rz: (Math.random() - 0.5) * 9,
        age: 0,
        life: 0.95 + Math.random() * 0.55,
      });
    }
  }

  private findTreeFromObject(obj: THREE.Object3D): PalmTree | null {
    let curr: THREE.Object3D | null = obj;
    while (curr) {
      const id = curr.userData?.treeId as number | undefined;
      if (id !== undefined) {
        return this.trees.get(id) ?? null;
      }
      curr = curr.parent;
    }
    return null;
  }

  private clearAllTreesAndParticles(): void {
    for (const tree of this.trees.values()) {
      this.scene.remove(tree.rootGroup);
    }
    this.trees.clear();
    this.raycastTargets.length = 0;

    for (const p of this.particles) {
      this.scene.remove(p.mesh);
    }
    this.particles.length = 0;
  }

  private createArchedFrondGeometry(): THREE.PlaneGeometry {
    // Base at z = 0, extending outward along +Z with an organic upward arch then droop
    const width = 1.18;
    const length = 2.85;
    const geo = new THREE.PlaneGeometry(width, length, 4, 10);
    const pos = geo.attributes.position;

    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i);
      const yOrig = pos.getY(i); // -length/2 (v=0 base) to +length/2 (v=1 tip)
      const t = (yOrig + length * 0.5) / length;

      const z = t * length;
      const archY = Math.sin(t * Math.PI * 0.72) * 0.48 - Math.pow(t, 2.1) * 1.18;
      const vFold = -Math.abs(x) * (0.14 + t * 0.12);

      pos.setXYZ(i, x, archY + vFold, z);
    }

    geo.computeVertexNormals();
    return geo;
  }
}
