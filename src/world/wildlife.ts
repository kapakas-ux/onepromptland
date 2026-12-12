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
import { AnimalSpecies, ItemId } from '../types';
import { PickupManager } from './pickups';

type GroundSpecies = 'cow' | 'pig' | 'chicken';

interface GroundAnimal {
  id: number;
  species: GroundSpecies;
  hp: number;
  maxHp: number;
  dropItem: ItemId;
  dropQty: number;
  group: THREE.Group;
  bodyTiltGroup: THREE.Group;
  hitbox: THREE.Mesh;
  bodyMat: THREE.MeshStandardMaterial;
  neckPivot: THREE.Group;
  tailPivot: THREE.Group | null;
  legs: THREE.Group[];
  wings: THREE.Group[];
  state: 'idle' | 'wander' | 'flee';
  stateTimer: number;
  targetX: number;
  targetZ: number;
  yaw: number;
  walkPhase: number;
  callTimer: number;
  flashTimer: number;
  variantPhase: number;
}

type SeagullState =
  | 'entering'
  | 'circling'
  | 'gliding_to_perch'
  | 'perched'
  | 'leaving';

interface Seagull {
  id: number;
  hp: number;
  maxHp: number;
  group: THREE.Group;
  bodyGroup: THREE.Group;
  hitbox: THREE.Mesh;
  bodyMat: THREE.MeshStandardMaterial;
  neckPivot: THREE.Group;
  leftInner: THREE.Group;
  leftOuter: THREE.Group;
  rightInner: THREE.Group;
  rightOuter: THREE.Group;
  state: SeagullState;
  stateTimer: number;
  orbitCenterX: number;
  orbitCenterZ: number;
  orbitRadius: number;
  orbitAngle: number;
  orbitSpeed: number;
  targetAltitude: number;
  perchX: number;
  perchY: number;
  perchZ: number;
  leaveDirX: number;
  leaveDirZ: number;
  flapPhase: number;
  glideTimer: number;
  isGliding: boolean;
  callTimer: number;
  flashTimer: number;
  yaw: number;
}

const TARGET_COUNTS: Record<GroundSpecies, number> = {
  cow: 4,
  pig: 4,
  chicken: 6,
};

const RESPAWN_INTERVAL = 150;

export class WildlifeManager {
  public readonly raycastTargets: THREE.Object3D[] = [];

  private readonly scene: THREE.Scene;
  private readonly textures: TextureBundle;
  private readonly pickups: PickupManager;
  private readonly audio: SoundEngine;

  private readonly animals = new Map<number, GroundAnimal>();
  private readonly seagulls = new Map<number, Seagull>();
  private nextId = 1;

  private respawnTimers: Record<GroundSpecies, number> = {
    cow: 0,
    pig: 0,
    chicken: 0,
  };
  private flockTimer = 15;

  // Shared non-flashing detail materials & hitbox material
  private readonly hitboxMat: THREE.MeshBasicMaterial;
  private readonly cowHitboxGeo: THREE.SphereGeometry;
  private readonly pigHitboxGeo: THREE.SphereGeometry;
  private readonly chickenHitboxGeo: THREE.SphereGeometry;
  private readonly seagullHitboxGeo: THREE.SphereGeometry;

  private readonly hoofMat: THREE.MeshStandardMaterial;
  private readonly hornMat: THREE.MeshStandardMaterial;
  private readonly snoutMat: THREE.MeshStandardMaterial;
  private readonly combMat: THREE.MeshStandardMaterial;
  private readonly beakMat: THREE.MeshStandardMaterial;
  private readonly eyeMat: THREE.MeshStandardMaterial;
  private readonly gullWingMat: THREE.MeshStandardMaterial;
  private readonly gullWingTipMat: THREE.MeshStandardMaterial;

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

    this.hitboxMat = new THREE.MeshBasicMaterial({
      transparent: true,
      opacity: 0,
      depthWrite: false,
      colorWrite: false,
    });
    this.cowHitboxGeo = new THREE.SphereGeometry(0.95, 8, 6);
    this.pigHitboxGeo = new THREE.SphereGeometry(0.65, 8, 6);
    this.chickenHitboxGeo = new THREE.SphereGeometry(0.48, 8, 6);
    this.seagullHitboxGeo = new THREE.SphereGeometry(0.55, 8, 6);

    this.hoofMat = new THREE.MeshStandardMaterial({ color: 0x2a2521, roughness: 0.85 });
    this.hornMat = new THREE.MeshStandardMaterial({ color: 0xdfd3b8, roughness: 0.65 });
    this.snoutMat = new THREE.MeshStandardMaterial({ color: 0xeba3a6, roughness: 0.62 });
    this.combMat = new THREE.MeshStandardMaterial({ color: 0xc82424, roughness: 0.55 });
    this.beakMat = new THREE.MeshStandardMaterial({ color: 0xeba01d, roughness: 0.5 });
    this.eyeMat = new THREE.MeshStandardMaterial({ color: 0x181818, roughness: 0.35 });
    this.gullWingMat = new THREE.MeshStandardMaterial({ color: 0xbac3cd, roughness: 0.72 });
    this.gullWingTipMat = new THREE.MeshStandardMaterial({ color: 0x2c323b, roughness: 0.72 });

    this.spawnInitialWildlife();
  }

  public hitAnimalByMesh(
    obj: THREE.Object3D,
    playerPos: THREE.Vector3,
  ): { hit: boolean; killed: boolean; species: AnimalSpecies | null } {
    const id = this.findAnimalId(obj);
    if (id === null) {
      return { hit: false, killed: false, species: null };
    }

    const ground = this.animals.get(id);
    if (ground) {
      ground.hp = Math.max(0, ground.hp - 1);
      ground.flashTimer = 0.18;
      const dist = ground.group.position.distanceTo(playerPos);
      this.audio.playAnimalSound(ground.species, dist);

      if (ground.hp <= 0) {
        this.dropMeat(ground.dropItem, ground.dropQty, ground.group.position);
        this.removeGroundAnimal(ground);
        return { hit: true, killed: true, species: ground.species };
      }

      // Flee directly away from player
      ground.state = 'flee';
      ground.stateTimer = 5.5;
      const dx = ground.group.position.x - playerPos.x;
      const dz = ground.group.position.z - playerPos.z;
      const len = Math.hypot(dx, dz) || 1;
      ground.targetX = ground.group.position.x + (dx / len) * 18;
      ground.targetZ = ground.group.position.z + (dz / len) * 18;

      return { hit: true, killed: false, species: ground.species };
    }

    const gull = this.seagulls.get(id);
    if (gull) {
      gull.hp = Math.max(0, gull.hp - 1);
      gull.flashTimer = 0.18;
      const dist = gull.group.position.distanceTo(playerPos);
      this.audio.playAnimalSound('seagull', dist);

      if (gull.hp <= 0) {
        this.dropMeat('raw_chicken', 1, gull.group.position);
        this.removeSeagull(gull);
        return { hit: true, killed: true, species: 'seagull' };
      }

      gull.state = 'leaving';
      gull.stateTimer = 14;
      return { hit: true, killed: false, species: 'seagull' };
    }

    return { hit: false, killed: false, species: null };
  }

  public getPromptForMesh(obj: THREE.Object3D): { key: string; label: string } | null {
    const id = this.findAnimalId(obj);
    if (id === null) return null;

    const ground = this.animals.get(id);
    if (ground) {
      const name =
        ground.species === 'cow'
          ? 'Island Cow'
          : ground.species === 'pig'
            ? 'Wild Pig'
            : 'Jungle Chicken';
      return {
        key: 'LMB',
        label: `Hunt ${name} (${ground.hp}/${ground.maxHp})`,
      };
    }

    const gull = this.seagulls.get(id);
    if (gull) {
      return {
        key: 'LMB',
        label: `Hunt Seagull (${gull.hp}/${gull.maxHp})`,
      };
    }

    return null;
  }

  public update(
    dt: number,
    time: number,
    playerPos: THREE.Vector3,
    firePositions: THREE.Vector3[],
    tripIntensity: number,
  ): void {
    const clampedDt = Math.min(dt, 0.05);
    if (clampedDt <= 0) return;

    const counts: Record<GroundSpecies, number> = { cow: 0, pig: 0, chicken: 0 };

    for (const animal of this.animals.values()) {
      counts[animal.species]++;
      this.updateGroundAnimal(animal, clampedDt, time, playerPos, firePositions, tripIntensity);
    }

    // Gradual species respawn after ~150s if population drops low
    for (const species of ['cow', 'pig', 'chicken'] as const) {
      if (counts[species] < TARGET_COUNTS[species]) {
        this.respawnTimers[species] += clampedDt;
        if (this.respawnTimers[species] >= RESPAWN_INTERVAL) {
          this.respawnTimers[species] = 0;
          this.respawnGroundAnimal(species, playerPos);
        }
      } else {
        this.respawnTimers[species] = 0;
      }
    }

    // Periodic seagull flocks every 35-70s (first flock at 15s)
    this.flockTimer -= clampedDt;
    if (this.flockTimer <= 0) {
      this.flockTimer = 35 + Math.random() * 35;
      if (this.seagulls.size < 4) {
        const count = 1 + Math.floor(Math.random() * 3);
        this.spawnSeagullFlock(count);
      }
    }

    for (const gull of this.seagulls.values()) {
      this.updateSeagull(gull, clampedDt, time, playerPos, tripIntensity);
    }
  }

  public reset(): void {
    this.clearAll();
    this.respawnTimers = { cow: 0, pig: 0, chicken: 0 };
    this.flockTimer = 15;
    this.spawnInitialWildlife();
  }

  public dispose(): void {
    this.clearAll();

    this.hitboxMat.dispose();
    this.cowHitboxGeo.dispose();
    this.pigHitboxGeo.dispose();
    this.chickenHitboxGeo.dispose();
    this.seagullHitboxGeo.dispose();
    this.hoofMat.dispose();
    this.hornMat.dispose();
    this.snoutMat.dispose();
    this.combMat.dispose();
    this.beakMat.dispose();
    this.eyeMat.dispose();
    this.gullWingMat.dispose();
    this.gullWingTipMat.dispose();
  }

  private spawnInitialWildlife(): void {
    const rand = mulberry32(314159);
    const placed: { x: number; z: number }[] = [];

    const spawnBatch = (species: GroundSpecies, count: number): void => {
      let spawned = 0;
      let attempts = 0;
      while (spawned < count && attempts < 600) {
        attempts++;
        const ang = rand() * Math.PI * 2;
        const rad = 8 + rand() * 38;
        const x = Math.cos(ang) * rad;
        const z = Math.sin(ang) * rad;
        if (!this.isValidGroundSpot(x, z, placed, 4.5)) continue;

        placed.push({ x, z });
        this.createGroundAnimal(species, x, z, rand);
        spawned++;
      }
    };

    spawnBatch('cow', TARGET_COUNTS.cow);
    spawnBatch('pig', TARGET_COUNTS.pig);
    spawnBatch('chicken', TARGET_COUNTS.chicken);
  }

  private respawnGroundAnimal(species: GroundSpecies, playerPos: THREE.Vector3): void {
    const rand = mulberry32((Date.now() ^ (this.nextId * 9973)) >>> 0);
    for (let attempt = 0; attempt < 250; attempt++) {
      const ang = rand() * Math.PI * 2;
      const rad = 10 + rand() * 36;
      const x = Math.cos(ang) * rad;
      const z = Math.sin(ang) * rad;
      if (Math.hypot(x - playerPos.x, z - playerPos.z) < 20) continue;
      if (!this.isValidGroundSpot(x, z, [], 0)) continue;

      this.createGroundAnimal(species, x, z, rand);
      return;
    }
  }

  private isValidGroundSpot(
    x: number,
    z: number,
    existing: { x: number; z: number }[],
    minDist: number,
  ): boolean {
    const h = getTerrainHeight(x, z);
    if (h <= 0.7 || h > 6.2) return false;
    if (isInFreshSpring(x, z) || isNearFreshSpring(x, z, 1.5)) return false;
    if (getTerrainSlope(x, z) > 0.36) return false;
    if (Math.hypot(x - PLAYER_SPAWN.x, z - PLAYER_SPAWN.z) < 6.5) return false;

    for (const p of existing) {
      if (Math.hypot(x - p.x, z - p.z) < minDist) return false;
    }
    return true;
  }

  private createGroundAnimal(
    species: GroundSpecies,
    x: number,
    z: number,
    rand: () => number,
  ): void {
    const id = this.nextId++;
    const y = getTerrainHeight(x, z);
    const group = new THREE.Group();
    group.position.set(x, y, z);
    group.userData.animalId = id;

    const bodyTiltGroup = new THREE.Group();
    group.add(bodyTiltGroup);

    let bodyMat: THREE.MeshStandardMaterial;
    let neckPivot: THREE.Group;
    let tailPivot: THREE.Group | null = null;
    const legs: THREE.Group[] = [];
    const wings: THREE.Group[] = [];
    let hitbox: THREE.Mesh;
    let hp = 1;
    let dropItem: ItemId = 'raw_chicken';
    let dropQty = 1;

    if (species === 'cow') {
      hp = 4;
      dropItem = 'raw_beef';
      dropQty = 3;
      const tex = rand() > 0.45 ? this.textures.cowBlackWhite : this.textures.cowBrownWhite;
      bodyMat = new THREE.MeshStandardMaterial({ map: tex, roughness: 0.86 });

      // Torso & deeper chest
      const torso = new THREE.Mesh(new THREE.BoxGeometry(0.68, 0.68, 1.24), bodyMat);
      torso.position.set(0, 0.84, -0.05);
      torso.castShadow = true;
      torso.receiveShadow = true;
      bodyTiltGroup.add(torso);

      const chest = new THREE.Mesh(new THREE.BoxGeometry(0.72, 0.74, 0.56), bodyMat);
      chest.position.set(0, 0.82, 0.34);
      chest.castShadow = true;
      chest.receiveShadow = true;
      bodyTiltGroup.add(chest);

      // Neck & head
      neckPivot = new THREE.Group();
      neckPivot.position.set(0, 0.96, 0.56);
      bodyTiltGroup.add(neckPivot);

      const neck = new THREE.Mesh(new THREE.BoxGeometry(0.36, 0.38, 0.38), bodyMat);
      neck.position.set(0, 0.08, 0.14);
      neck.rotation.x = -0.35;
      neck.castShadow = true;
      neckPivot.add(neck);

      const head = new THREE.Mesh(new THREE.BoxGeometry(0.4, 0.42, 0.46), bodyMat);
      head.position.set(0, 0.18, 0.38);
      head.castShadow = true;
      neckPivot.add(head);

      const snout = new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.2, 0.18), this.snoutMat);
      snout.position.set(0, 0.06, 0.62);
      neckPivot.add(snout);

      for (const side of [-1, 1] as const) {
        const ear = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.08, 0.12), bodyMat);
        ear.position.set(side * 0.25, 0.28, 0.3);
        ear.rotation.z = side * -0.35;
        neckPivot.add(ear);

        const horn = new THREE.Mesh(new THREE.ConeGeometry(0.04, 0.22, 7), this.hornMat);
        horn.position.set(side * 0.17, 0.42, 0.32);
        horn.rotation.z = side * -0.55;
        horn.rotation.x = 0.25;
        neckPivot.add(horn);

        const eye = new THREE.Mesh(new THREE.SphereGeometry(0.032, 6, 6), this.eyeMat);
        eye.position.set(side * 0.205, 0.25, 0.48);
        neckPivot.add(eye);
      }

      // 4 articulated legs with hooves
      const legGeo = new THREE.CylinderGeometry(0.075, 0.062, 0.52, 8);
      const hoofGeo = new THREE.CylinderGeometry(0.068, 0.075, 0.09, 8);
      const legCoords: [number, number][] = [
        [-0.22, 0.42],
        [0.22, 0.42],
        [-0.22, -0.46],
        [0.22, -0.46],
      ];
      for (const [lx, lz] of legCoords) {
        const legPivot = new THREE.Group();
        legPivot.position.set(lx, 0.56, lz);
        const legMesh = new THREE.Mesh(legGeo, bodyMat);
        legMesh.position.y = -0.24;
        legMesh.castShadow = true;
        legPivot.add(legMesh);

        const hoof = new THREE.Mesh(hoofGeo, this.hoofMat);
        hoof.position.y = -0.51;
        legPivot.add(hoof);

        bodyTiltGroup.add(legPivot);
        legs.push(legPivot);
      }

      // Swishing tail
      tailPivot = new THREE.Group();
      tailPivot.position.set(0, 1.04, -0.66);
      const tailStick = new THREE.Mesh(
        new THREE.CylinderGeometry(0.024, 0.018, 0.56, 6),
        bodyMat,
      );
      tailStick.position.set(0, -0.26, -0.06);
      tailStick.rotation.x = 0.22;
      tailPivot.add(tailStick);

      const tuft = new THREE.Mesh(new THREE.ConeGeometry(0.055, 0.14, 6), this.hoofMat);
      tuft.position.set(0, -0.54, -0.12);
      tuft.rotation.x = Math.PI;
      tailPivot.add(tuft);
      bodyTiltGroup.add(tailPivot);

      hitbox = new THREE.Mesh(this.cowHitboxGeo, this.hitboxMat);
      hitbox.position.set(0, 0.85, 0.05);
    } else if (species === 'pig') {
      hp = 3;
      dropItem = 'raw_pork';
      dropQty = 2;
      bodyMat = new THREE.MeshStandardMaterial({
        map: this.textures.pigSkin,
        roughness: 0.78,
      });

      const torso = new THREE.Mesh(new THREE.BoxGeometry(0.54, 0.48, 0.86), bodyMat);
      torso.position.set(0, 0.48, 0);
      torso.castShadow = true;
      torso.receiveShadow = true;
      bodyTiltGroup.add(torso);

      neckPivot = new THREE.Group();
      neckPivot.position.set(0, 0.5, 0.4);
      bodyTiltGroup.add(neckPivot);

      const head = new THREE.Mesh(new THREE.BoxGeometry(0.4, 0.38, 0.36), bodyMat);
      head.position.set(0, 0.02, 0.14);
      head.castShadow = true;
      neckPivot.add(head);

      const snout = new THREE.Mesh(
        new THREE.CylinderGeometry(0.11, 0.12, 0.1, 10),
        this.snoutMat,
      );
      snout.rotation.x = Math.PI * 0.5;
      snout.position.set(0, -0.03, 0.34);
      neckPivot.add(snout);

      for (const side of [-1, 1] as const) {
        const ear = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.16, 0.06), bodyMat);
        ear.position.set(side * 0.18, 0.18, 0.14);
        ear.rotation.set(0.45, 0, side * -0.4);
        neckPivot.add(ear);

        const eye = new THREE.Mesh(new THREE.SphereGeometry(0.025, 6, 6), this.eyeMat);
        eye.position.set(side * 0.18, 0.08, 0.28);
        neckPivot.add(eye);
      }

      // 4 short legs
      const legGeo = new THREE.CylinderGeometry(0.058, 0.048, 0.28, 7);
      const legCoords: [number, number][] = [
        [-0.17, 0.28],
        [0.17, 0.28],
        [-0.17, -0.28],
        [0.17, -0.28],
      ];
      for (const [lx, lz] of legCoords) {
        const legPivot = new THREE.Group();
        legPivot.position.set(lx, 0.3, lz);
        const legMesh = new THREE.Mesh(legGeo, bodyMat);
        legMesh.position.y = -0.14;
        legMesh.castShadow = true;
        legPivot.add(legMesh);

        const trotter = new THREE.Mesh(
          new THREE.CylinderGeometry(0.048, 0.052, 0.05, 7),
          this.hoofMat,
        );
        trotter.position.y = -0.27;
        legPivot.add(trotter);

        bodyTiltGroup.add(legPivot);
        legs.push(legPivot);
      }

      // Curly tail
      tailPivot = new THREE.Group();
      tailPivot.position.set(0, 0.56, -0.44);
      const curlyTail = new THREE.Mesh(
        new THREE.TorusGeometry(0.065, 0.018, 6, 12, Math.PI * 1.55),
        this.snoutMat,
      );
      curlyTail.rotation.y = Math.PI * 0.5;
      curlyTail.position.set(0, 0.03, -0.05);
      tailPivot.add(curlyTail);
      bodyTiltGroup.add(tailPivot);

      hitbox = new THREE.Mesh(this.pigHitboxGeo, this.hitboxMat);
      hitbox.position.set(0, 0.48, 0.05);
    } else {
      // Chicken
      hp = 1;
      dropItem = 'raw_chicken';
      dropQty = 1;
      const tex = rand() > 0.45 ? this.textures.chickenWhite : this.textures.chickenBrown;
      bodyMat = new THREE.MeshStandardMaterial({ map: tex, roughness: 0.82 });

      const bodyGeo = new THREE.SphereGeometry(0.16, 10, 8);
      bodyGeo.scale(0.88, 0.92, 1.28);
      const body = new THREE.Mesh(bodyGeo, bodyMat);
      body.position.set(0, 0.26, 0);
      body.castShadow = true;
      body.receiveShadow = true;
      bodyTiltGroup.add(body);

      // Tail fan
      const tailFan = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.18, 0.14), bodyMat);
      tailFan.position.set(0, 0.34, -0.2);
      tailFan.rotation.x = -0.55;
      tailFan.castShadow = true;
      bodyTiltGroup.add(tailFan);

      // Neck & head
      neckPivot = new THREE.Group();
      neckPivot.position.set(0, 0.31, 0.14);
      bodyTiltGroup.add(neckPivot);

      const neck = new THREE.Mesh(new THREE.CylinderGeometry(0.052, 0.072, 0.13, 7), bodyMat);
      neck.position.set(0, 0.06, 0.03);
      neck.rotation.x = 0.22;
      neckPivot.add(neck);

      const head = new THREE.Mesh(new THREE.SphereGeometry(0.075, 8, 7), bodyMat);
      head.position.set(0, 0.14, 0.06);
      head.castShadow = true;
      neckPivot.add(head);

      const beak = new THREE.Mesh(new THREE.ConeGeometry(0.03, 0.08, 5), this.beakMat);
      beak.rotation.x = Math.PI * 0.5;
      beak.position.set(0, 0.13, 0.15);
      neckPivot.add(beak);

      const comb = new THREE.Mesh(new THREE.BoxGeometry(0.028, 0.065, 0.085), this.combMat);
      comb.position.set(0, 0.22, 0.06);
      neckPivot.add(comb);

      const wattle = new THREE.Mesh(new THREE.SphereGeometry(0.028, 6, 5), this.combMat);
      wattle.position.set(0, 0.09, 0.11);
      neckPivot.add(wattle);

      for (const side of [-1, 1] as const) {
        const eye = new THREE.Mesh(new THREE.SphereGeometry(0.014, 5, 5), this.eyeMat);
        eye.position.set(side * 0.065, 0.16, 0.09);
        neckPivot.add(eye);
      }

      // 2 flapping wings
      const wingGeo = new THREE.BoxGeometry(0.04, 0.14, 0.24);
      for (const side of [-1, 1] as const) {
        const wingPivot = new THREE.Group();
        wingPivot.position.set(side * 0.14, 0.29, 0.02);
        const wingMesh = new THREE.Mesh(wingGeo, bodyMat);
        wingMesh.position.set(side * 0.02, -0.05, -0.04);
        wingMesh.castShadow = true;
        wingPivot.add(wingMesh);
        bodyTiltGroup.add(wingPivot);
        wings.push(wingPivot);
      }

      // 2 yellow-orange legs
      const legGeo = new THREE.CylinderGeometry(0.016, 0.014, 0.16, 6);
      for (const side of [-1, 1] as const) {
        const legPivot = new THREE.Group();
        legPivot.position.set(side * 0.065, 0.16, 0.0);
        const legMesh = new THREE.Mesh(legGeo, this.beakMat);
        legMesh.position.y = -0.08;
        legPivot.add(legMesh);
        bodyTiltGroup.add(legPivot);
        legs.push(legPivot);
      }

      hitbox = new THREE.Mesh(this.chickenHitboxGeo, this.hitboxMat);
      hitbox.position.set(0, 0.28, 0.02);
    }

    hitbox.userData.animalId = id;
    group.add(hitbox);
    this.tagAnimalIdRecursive(group, id);

    const yaw = rand() * Math.PI * 2;
    group.rotation.y = yaw;
    this.scene.add(group);
    this.raycastTargets.push(hitbox);

    this.animals.set(id, {
      id,
      species,
      hp,
      maxHp: hp,
      dropItem,
      dropQty,
      group,
      bodyTiltGroup,
      hitbox,
      bodyMat,
      neckPivot,
      tailPivot,
      legs,
      wings,
      state: 'idle',
      stateTimer: 1.5 + rand() * 4,
      targetX: x,
      targetZ: z,
      yaw,
      walkPhase: rand() * Math.PI * 2,
      callTimer: 6 + rand() * 18,
      flashTimer: 0,
      variantPhase: rand() * Math.PI * 2,
    });
  }

  private updateGroundAnimal(
    animal: GroundAnimal,
    dt: number,
    time: number,
    playerPos: THREE.Vector3,
    firePositions: THREE.Vector3[],
    tripIntensity: number,
  ): void {
    const pos = animal.group.position;
    const distToPlayer = Math.hypot(pos.x - playerPos.x, pos.z - playerPos.z);

    // Hit flash & subtle psychedelic aura
    if (animal.flashTimer > 0) {
      animal.flashTimer = Math.max(0, animal.flashTimer - dt);
      animal.bodyMat.emissive.setHex(0xff3322);
      animal.bodyMat.emissiveIntensity = (animal.flashTimer / 0.18) * 0.85;
    } else if (tripIntensity > 0.2) {
      const hue = (time * 0.22 + animal.variantPhase) % 1;
      animal.bodyMat.emissive.setHSL(hue, 0.85, 0.5);
      animal.bodyMat.emissiveIntensity = (tripIntensity - 0.2) * 0.35;
    } else {
      animal.bodyMat.emissiveIntensity = 0;
    }

    // Periodic spatialized animal calls
    animal.callTimer -= dt;
    if (animal.callTimer <= 0) {
      animal.callTimer =
        animal.species === 'chicken'
          ? 10 + Math.random() * 14
          : 15 + Math.random() * 20;
      if (distToPlayer < 58) {
        this.audio.playAnimalSound(animal.species, distToPlayer);
      }
    }

    // Startle flee check if player approaches very closely
    const startleRadius =
      animal.species === 'chicken' ? 4.2 : animal.species === 'pig' ? 3.4 : 2.5;
    if (distToPlayer < startleRadius && animal.state !== 'flee') {
      animal.state = 'flee';
      animal.stateTimer = 4.5 + Math.random() * 2.0;
      const dx = pos.x - playerPos.x;
      const dz = pos.z - playerPos.z;
      const len = Math.hypot(dx, dz) || 1;
      animal.targetX = pos.x + (dx / len) * 16;
      animal.targetZ = pos.z + (dz / len) * 16;
      this.audio.playAnimalSound(animal.species, distToPlayer);
    }

    // State transitions
    animal.stateTimer -= dt;
    if (animal.stateTimer <= 0) {
      if (animal.state === 'flee' || animal.state === 'wander') {
        animal.state = 'idle';
        animal.stateTimer = 2.5 + Math.random() * 4.5;
      } else {
        animal.state = 'wander';
        animal.stateTimer = 4.0 + Math.random() * 5.0;
        this.pickWanderTarget(animal, firePositions);
      }
    }

    // Movement
    let speed = 0;
    if (animal.state === 'wander') {
      speed = animal.species === 'pig' ? 1.75 : animal.species === 'cow' ? 1.45 : 1.35;
    } else if (animal.state === 'flee') {
      speed = animal.species === 'pig' ? 4.4 : animal.species === 'cow' ? 3.8 : 3.6;
    }

    if (speed > 0) {
      let dirX: number;
      let dirZ: number;
      let shouldStop = false;

      if (animal.state === 'flee') {
        const fx = pos.x - playerPos.x;
        const fz = pos.z - playerPos.z;
        const fLen = Math.hypot(fx, fz) || 1;
        dirX = fx / fLen;
        dirZ = fz / fLen;
      } else {
        const dx = animal.targetX - pos.x;
        const dz = animal.targetZ - pos.z;
        const distToTarget = Math.hypot(dx, dz);
        if (distToTarget < 1.2) {
          animal.state = 'idle';
          animal.stateTimer = 2.2 + Math.random() * 3.8;
          shouldStop = true;
          dirX = 0;
          dirZ = 0;
        } else {
          dirX = dx / (distToTarget || 1);
          dirZ = dz / (distToTarget || 1);
        }
      }

      if (!shouldStop) {

        // Steer away from campfires
        for (const fire of firePositions) {
          const fx = pos.x - fire.x;
          const fz = pos.z - fire.z;
          const fDist = Math.hypot(fx, fz);
          if (fDist < 6.0 && fDist > 0.01) {
            const push = (6.0 - fDist) / 6.0;
            dirX += (fx / fDist) * push * 2.2;
            dirZ += (fz / fDist) * push * 2.2;
          }
        }

        // Steer away from ocean / fresh spring
        const lookAhead = 2.2;
        const aheadX = pos.x + dirX * lookAhead;
        const aheadZ = pos.z + dirZ * lookAhead;
        if (
          getTerrainHeight(aheadX, aheadZ) < 0.72 ||
          isInFreshSpring(aheadX, aheadZ) ||
          isNearFreshSpring(aheadX, aheadZ, 1.1)
        ) {
          // Turn back toward safe interior or pick new target
          const inwardLen = Math.hypot(-pos.x, -pos.z) || 1;
          dirX = (-pos.x / inwardLen) * 0.85 - dirZ * 0.4;
          dirZ = (-pos.z / inwardLen) * 0.85 + dirX * 0.4;
          animal.targetX = pos.x + dirX * 10;
          animal.targetZ = pos.z + dirZ * 10;
        }

        const norm = Math.hypot(dirX, dirZ) || 1;
        dirX /= norm;
        dirZ /= norm;

        const targetYaw = Math.atan2(dirX, dirZ);
        let diff = targetYaw - animal.yaw;
        while (diff > Math.PI) diff -= Math.PI * 2;
        while (diff < -Math.PI) diff += Math.PI * 2;
        animal.yaw += diff * Math.min(1, dt * 6.5);

        const nextX = pos.x + Math.sin(animal.yaw) * speed * dt;
        const nextZ = pos.z + Math.cos(animal.yaw) * speed * dt;

        if (getTerrainHeight(nextX, nextZ) > 0.62 && !isInFreshSpring(nextX, nextZ)) {
          pos.x = nextX;
          pos.z = nextZ;
        } else {
          animal.yaw += Math.PI * 0.5;
        }
      }
    }

    pos.y = getTerrainHeight(pos.x, pos.z);
    animal.group.rotation.y = animal.yaw;

    // Gentle terrain pitch alignment
    const fwdX = Math.sin(animal.yaw) * 0.55;
    const fwdZ = Math.cos(animal.yaw) * 0.55;
    const hFront = getTerrainHeight(pos.x + fwdX, pos.z + fwdZ);
    const hBack = getTerrainHeight(pos.x - fwdX, pos.z - fwdZ);
    const pitch = clamp(Math.atan2(hBack - hFront, 1.1), -0.35, 0.35);
    animal.bodyTiltGroup.rotation.x = lerp(animal.bodyTiltGroup.rotation.x, pitch, dt * 8);

    // Limb, head, wing, and tail animations
    if (speed > 0) {
      const cycleRate = animal.species === 'chicken' ? speed * 5.2 : speed * 3.4;
      animal.walkPhase += dt * cycleRate;

      if (animal.legs.length === 4) {
        // Diagonal quadruped gait (FL/BR together, FR/BL opposite)
        const amp = animal.state === 'flee' ? 0.52 : 0.36;
        const swingA = Math.sin(animal.walkPhase) * amp;
        const swingB = Math.sin(animal.walkPhase + Math.PI) * amp;
        animal.legs[0].rotation.x = swingA; // FL
        animal.legs[1].rotation.x = swingB; // FR
        animal.legs[2].rotation.x = swingB; // BL
        animal.legs[3].rotation.x = swingA; // BR
      } else if (animal.legs.length === 2) {
        const amp = animal.state === 'flee' ? 0.65 : 0.45;
        animal.legs[0].rotation.x = Math.sin(animal.walkPhase) * amp;
        animal.legs[1].rotation.x = Math.sin(animal.walkPhase + Math.PI) * amp;
      }

      // Head bob when walking, wing flutter when fleeing chicken
      animal.neckPivot.rotation.x =
        animal.species === 'chicken'
          ? Math.sin(animal.walkPhase * 2) * 0.16
          : Math.sin(animal.walkPhase) * 0.07;

      for (let i = 0; i < animal.wings.length; i++) {
        const side = i === 0 ? -1 : 1;
        const flap =
          animal.state === 'flee' ? 0.42 + Math.sin(time * 22) * 0.48 : 0.08;
        animal.wings[i].rotation.z = side * flap;
      }
    } else {
      // Smoothly return legs to neutral & graze/peck
      for (const leg of animal.legs) {
        leg.rotation.x = lerp(leg.rotation.x, 0, dt * 8);
      }
      for (const wing of animal.wings) {
        wing.rotation.z = lerp(wing.rotation.z, 0, dt * 8);
      }

      if (animal.species === 'chicken') {
        const peck = Math.max(0, Math.sin(time * 3.2 + animal.variantPhase));
        animal.neckPivot.rotation.x = Math.pow(peck, 4) * 0.72;
      } else {
        const graze = Math.sin(time * 1.1 + animal.variantPhase) * 0.5 + 0.5;
        animal.neckPivot.rotation.x =
          0.35 + graze * 0.38 + Math.sin(time * 4.5 + animal.variantPhase) * 0.05;
      }
    }

    if (animal.tailPivot) {
      animal.tailPivot.rotation.z =
        Math.sin(time * 2.4 + animal.variantPhase) * 0.24;
    }
  }

  private pickWanderTarget(animal: GroundAnimal, firePositions: THREE.Vector3[]): void {
    const pos = animal.group.position;
    for (let attempt = 0; attempt < 18; attempt++) {
      const ang = Math.random() * Math.PI * 2;
      const dist = 5 + Math.random() * 13;
      const tx = pos.x + Math.cos(ang) * dist;
      const tz = pos.z + Math.sin(ang) * dist;

      if (getTerrainHeight(tx, tz) <= 0.78) continue;
      if (isInFreshSpring(tx, tz) || isNearFreshSpring(tx, tz, 1.4)) continue;

      let nearFire = false;
      for (const fire of firePositions) {
        if (Math.hypot(tx - fire.x, tz - fire.z) < 5.5) {
          nearFire = true;
          break;
        }
      }
      if (nearFire) continue;

      animal.targetX = tx;
      animal.targetZ = tz;
      return;
    }
    animal.targetX = 0;
    animal.targetZ = 0;
  }

  private spawnSeagullFlock(count: number): void {
    const entryAngle = Math.random() * Math.PI * 2;
    const baseDist = 92;
    const orbitCenterX = (Math.random() - 0.5) * 24;
    const orbitCenterZ = (Math.random() - 0.5) * 24;

    for (let i = 0; i < count; i++) {
      const spreadAng = entryAngle + (i - (count - 1) * 0.5) * 0.14;
      const r = baseDist + i * 4.5;
      const sx = Math.cos(spreadAng) * r;
      const sz = Math.sin(spreadAng) * r;
      const alt = 15 + Math.random() * 6;

      this.createSeagull(
        sx,
        alt,
        sz,
        orbitCenterX + (Math.random() - 0.5) * 8,
        orbitCenterZ + (Math.random() - 0.5) * 8,
        14 + Math.random() * 14,
      );
    }
  }

  private createSeagull(
    x: number,
    y: number,
    z: number,
    orbitCenterX: number,
    orbitCenterZ: number,
    orbitRadius: number,
  ): void {
    const id = this.nextId++;
    const group = new THREE.Group();
    group.position.set(x, y, z);
    group.userData.animalId = id;

    const bodyGroup = new THREE.Group();
    group.add(bodyGroup);

    const bodyMat = new THREE.MeshStandardMaterial({
      color: 0xf6f8fa,
      roughness: 0.65,
    });
    const wingMat = this.gullWingMat;

    // Sleek body
    const bodyGeo = new THREE.SphereGeometry(0.14, 10, 8);
    bodyGeo.scale(0.85, 0.85, 2.2);
    const body = new THREE.Mesh(bodyGeo, bodyMat);
    body.castShadow = true;
    bodyGroup.add(body);

    // Tail fan
    const tail = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.025, 0.26), bodyMat);
    tail.position.set(0, 0.02, -0.34);
    tail.rotation.x = 0.08;
    bodyGroup.add(tail);

    // Neck & head
    const neckPivot = new THREE.Group();
    neckPivot.position.set(0, 0.05, 0.24);
    bodyGroup.add(neckPivot);

    const head = new THREE.Mesh(new THREE.SphereGeometry(0.085, 8, 7), bodyMat);
    head.position.set(0, 0.04, 0.08);
    neckPivot.add(head);

    const beak = new THREE.Mesh(new THREE.ConeGeometry(0.026, 0.14, 6), this.beakMat);
    beak.rotation.x = Math.PI * 0.5;
    beak.position.set(0, 0.03, 0.2);
    neckPivot.add(beak);

    for (const side of [-1, 1] as const) {
      const eye = new THREE.Mesh(new THREE.SphereGeometry(0.014, 5, 5), this.eyeMat);
      eye.position.set(side * 0.068, 0.055, 0.11);
      neckPivot.add(eye);
    }

    // Articulated 2-segment sweeping wings
    const buildWing = (side: -1 | 1): { inner: THREE.Group; outer: THREE.Group } => {
      const inner = new THREE.Group();
      inner.position.set(side * 0.09, 0.04, 0.06);

      const innerMesh = new THREE.Mesh(
        new THREE.BoxGeometry(0.36, 0.026, 0.2),
        wingMat,
      );
      innerMesh.position.set(side * 0.18, 0, -0.02);
      innerMesh.rotation.y = side * -0.14;
      innerMesh.castShadow = true;
      inner.add(innerMesh);

      const outer = new THREE.Group();
      outer.position.set(side * 0.35, 0, -0.04);
      inner.add(outer);

      const outerMid = new THREE.Mesh(
        new THREE.BoxGeometry(0.24, 0.02, 0.15),
        wingMat,
      );
      outerMid.position.set(side * 0.12, 0, -0.04);
      outerMid.rotation.y = side * 0.25;
      outerMid.castShadow = true;
      outer.add(outerMid);

      const outerTip = new THREE.Mesh(
        new THREE.BoxGeometry(0.2, 0.016, 0.09),
        this.gullWingTipMat,
      );
      outerTip.position.set(side * 0.3, 0, -0.09);
      outerTip.rotation.y = side * 0.36;
      outerTip.castShadow = true;
      outer.add(outerTip);

      bodyGroup.add(inner);
      return { inner, outer };
    };

    const leftWing = buildWing(-1);
    const rightWing = buildWing(1);

    const hitbox = new THREE.Mesh(this.seagullHitboxGeo, this.hitboxMat);
    hitbox.userData.animalId = id;
    group.add(hitbox);
    this.tagAnimalIdRecursive(group, id);

    this.scene.add(group);
    this.raycastTargets.push(hitbox);

    const leaveAng = Math.random() * Math.PI * 2;

    this.seagulls.set(id, {
      id,
      hp: 1,
      maxHp: 1,
      group,
      bodyGroup,
      hitbox,
      bodyMat,
      neckPivot,
      leftInner: leftWing.inner,
      leftOuter: leftWing.outer,
      rightInner: rightWing.inner,
      rightOuter: rightWing.outer,
      state: 'entering',
      stateTimer: 16,
      orbitCenterX,
      orbitCenterZ,
      orbitRadius,
      orbitAngle: Math.atan2(z - orbitCenterZ, x - orbitCenterX),
      orbitSpeed: (Math.random() > 0.5 ? 1 : -1) * (0.34 + Math.random() * 0.18),
      targetAltitude: y,
      perchX: 0,
      perchY: 0,
      perchZ: 0,
      leaveDirX: Math.cos(leaveAng),
      leaveDirZ: Math.sin(leaveAng),
      flapPhase: Math.random() * Math.PI * 2,
      glideTimer: 2 + Math.random() * 3,
      isGliding: false,
      callTimer: 4 + Math.random() * 6,
      flashTimer: 0,
      yaw: 0,
    });
  }

  private updateSeagull(
    gull: Seagull,
    dt: number,
    time: number,
    playerPos: THREE.Vector3,
    tripIntensity: number,
  ): void {
    const pos = gull.group.position;
    const distToPlayer = pos.distanceTo(playerPos);

    if (gull.flashTimer > 0) {
      gull.flashTimer = Math.max(0, gull.flashTimer - dt);
      gull.bodyMat.emissive.setHex(0xff3322);
      gull.bodyMat.emissiveIntensity = (gull.flashTimer / 0.18) * 0.85;
    } else if (tripIntensity > 0.25) {
      const hue = (time * 0.3 + gull.flapPhase) % 1;
      gull.bodyMat.emissive.setHSL(hue, 0.9, 0.6);
      gull.bodyMat.emissiveIntensity = (tripIntensity - 0.25) * 0.45;
    } else {
      gull.bodyMat.emissiveIntensity = 0;
    }

    // Periodic seagull cries
    gull.callTimer -= dt;
    if (gull.callTimer <= 0 && gull.state !== 'perched') {
      gull.callTimer = 6 + Math.random() * 9;
      if (distToPlayer < 85) {
        this.audio.playAnimalSound('seagull', distToPlayer);
      }
    }

    let vx = 0;
    let vy = 0;
    let vz = 0;
    let bankRoll = 0;

    if (gull.state === 'entering') {
      const dx = gull.orbitCenterX - pos.x;
      const dz = gull.orbitCenterZ - pos.z;
      const dist = Math.hypot(dx, dz) || 1;
      const speed = 13.5;
      vx = (dx / dist) * speed;
      vz = (dz / dist) * speed;
      vy = (gull.targetAltitude - pos.y) * 0.8;

      if (dist < gull.orbitRadius + 8) {
        gull.state = 'circling';
        gull.stateTimer = 14 + Math.random() * 14;
        gull.orbitAngle = Math.atan2(pos.z - gull.orbitCenterZ, pos.x - gull.orbitCenterX);
        gull.targetAltitude = 10 + Math.random() * 11;
      }
    } else if (gull.state === 'circling') {
      gull.stateTimer -= dt;
      gull.orbitAngle += gull.orbitSpeed * dt;
      const desiredX = gull.orbitCenterX + Math.cos(gull.orbitAngle) * gull.orbitRadius;
      const desiredZ = gull.orbitCenterZ + Math.sin(gull.orbitAngle) * gull.orbitRadius;
      const desiredY =
        Math.max(getTerrainHeight(desiredX, desiredZ) + 7, gull.targetAltitude) +
        Math.sin(time * 0.8 + gull.flapPhase) * 1.1;

      const dx = desiredX - pos.x;
      const dz = desiredZ - pos.z;
      const speed = 10.5;
      const len = Math.hypot(dx, dz) || 1;
      vx = (dx / len) * speed;
      vz = (dz / len) * speed;
      vy = clamp((desiredY - pos.y) * 1.4, -4, 4);
      bankRoll = (gull.orbitSpeed > 0 ? -1 : 1) * 0.34;

      if (gull.stateTimer <= 0) {
        if (Math.random() < 0.65 && this.pickBeachPerch(gull)) {
          gull.state = 'gliding_to_perch';
          gull.isGliding = true;
        } else {
          gull.state = 'leaving';
          gull.stateTimer = 18;
        }
      }
    } else if (gull.state === 'gliding_to_perch') {
      const dx = gull.perchX - pos.x;
      const dy = gull.perchY - pos.y;
      const dz = gull.perchZ - pos.z;
      const horizDist = Math.hypot(dx, dz);

      if (horizDist < 0.65 && Math.abs(dy) < 0.45) {
        pos.set(gull.perchX, gull.perchY + 0.14, gull.perchZ);
        gull.state = 'perched';
        gull.stateTimer = 8 + Math.random() * 8;
        gull.isGliding = false;
      } else {
        const speed = clamp(horizDist * 0.9, 3.8, 9.5);
        const hLen = horizDist || 1;
        vx = (dx / hLen) * speed;
        vz = (dz / hLen) * speed;
        vy = clamp(dy * 1.3, -5.5, 2.0);
        gull.isGliding = horizDist > 2.8;
      }
    } else if (gull.state === 'perched') {
      gull.stateTimer -= dt;
      gull.neckPivot.rotation.y = Math.sin(time * 1.4 + gull.flapPhase) * 0.45;
      gull.bodyGroup.rotation.z = lerp(gull.bodyGroup.rotation.z, 0, dt * 8);
      gull.bodyGroup.rotation.x = lerp(gull.bodyGroup.rotation.x, 0, dt * 8);

      // Folded wings while perched on beach sand
      gull.leftInner.rotation.z = lerp(gull.leftInner.rotation.z, -0.78, dt * 8);
      gull.leftOuter.rotation.z = lerp(gull.leftOuter.rotation.z, 0.55, dt * 8);
      gull.rightInner.rotation.z = lerp(gull.rightInner.rotation.z, 0.78, dt * 8);
      gull.rightOuter.rotation.z = lerp(gull.rightOuter.rotation.z, -0.55, dt * 8);

      // Startle back into flight if player approaches within 7m
      if (distToPlayer < 7.0 || gull.stateTimer <= 0) {
        gull.state = 'leaving';
        gull.stateTimer = 18;
        gull.isGliding = false;
        gull.neckPivot.rotation.y = 0;
        const awayX = pos.x - playerPos.x;
        const awayZ = pos.z - playerPos.z;
        const awayLen = Math.hypot(awayX, awayZ) || 1;
        gull.leaveDirX = awayX / awayLen;
        gull.leaveDirZ = awayZ / awayLen;
        this.audio.playAnimalSound('seagull', distToPlayer);
      }
      return;
    } else if (gull.state === 'leaving') {
      const speed = 14.5;
      vx = gull.leaveDirX * speed;
      vz = gull.leaveDirZ * speed;
      const targetAlt = 19;
      vy = clamp((targetAlt - pos.y) * 1.2, -2, 6);

      if (Math.hypot(pos.x, pos.z) > 108) {
        this.removeSeagull(gull);
        return;
      }
    }

    pos.x += vx * dt;
    pos.y += vy * dt;
    pos.z += vz * dt;

    if (Math.hypot(vx, vz) > 0.1) {
      const targetYaw = Math.atan2(vx, vz);
      let diff = targetYaw - gull.yaw;
      while (diff > Math.PI) diff -= Math.PI * 2;
      while (diff < -Math.PI) diff += Math.PI * 2;
      gull.yaw += diff * Math.min(1, dt * 4.5);
    }

    gull.group.rotation.y = gull.yaw;
    gull.bodyGroup.rotation.z = lerp(gull.bodyGroup.rotation.z, bankRoll, dt * 4);
    gull.bodyGroup.rotation.x = lerp(
      gull.bodyGroup.rotation.x,
      clamp(-vy * 0.045, -0.35, 0.35),
      dt * 5,
    );

    // Alternate natural flap bursts and glides
    gull.glideTimer -= dt;
    if (gull.glideTimer <= 0 && gull.state !== 'gliding_to_perch') {
      gull.isGliding = !gull.isGliding;
      gull.glideTimer = gull.isGliding
        ? 2.2 + Math.random() * 2.5
        : 2.5 + Math.random() * 3.0;
    }

    if (gull.isGliding) {
      gull.leftInner.rotation.z = lerp(gull.leftInner.rotation.z, 0.12, dt * 6);
      gull.leftOuter.rotation.z = lerp(gull.leftOuter.rotation.z, -0.1, dt * 6);
      gull.rightInner.rotation.z = lerp(gull.rightInner.rotation.z, -0.12, dt * 6);
      gull.rightOuter.rotation.z = lerp(gull.rightOuter.rotation.z, 0.1, dt * 6);
    } else {
      gull.flapPhase += dt * 9.5;
      const innerFlap = Math.sin(gull.flapPhase) * 0.56;
      const outerFlap = Math.sin(gull.flapPhase - 0.55) * 0.48;
      gull.leftInner.rotation.z = -innerFlap;
      gull.leftOuter.rotation.z = -outerFlap;
      gull.rightInner.rotation.z = innerFlap;
      gull.rightOuter.rotation.z = outerFlap;
    }
  }

  private pickBeachPerch(gull: Seagull): boolean {
    for (let attempt = 0; attempt < 40; attempt++) {
      const ang = Math.random() * Math.PI * 2;
      const rad = 40 + Math.random() * 20;
      const px = Math.cos(ang) * rad;
      const pz = Math.sin(ang) * rad;
      const py = getTerrainHeight(px, pz);
      if (py > 0.35 && py < 2.2 && !isInFreshSpring(px, pz) && getTerrainSlope(px, pz) < 0.28) {
        gull.perchX = px;
        gull.perchY = py;
        gull.perchZ = pz;
        return true;
      }
    }
    return false;
  }

  private dropMeat(itemId: ItemId, qty: number, origin: THREE.Vector3): void {
    for (let i = 0; i < qty; i++) {
      const ang = (i / Math.max(1, qty)) * Math.PI * 2 + Math.random() * 0.7;
      const dist = qty === 1 ? 0 : 0.35 + Math.random() * 0.35;
      const dx = origin.x + Math.cos(ang) * dist;
      const dz = origin.z + Math.sin(ang) * dist;
      const dy = Math.max(origin.y + 0.4, getTerrainHeight(dx, dz) + 0.45);
      this.pickups.spawnItem(itemId, dx, dy, dz, 1);
    }
  }

  private findAnimalId(obj: THREE.Object3D): number | null {
    let curr: THREE.Object3D | null = obj;
    while (curr) {
      const id = curr.userData?.animalId as number | undefined;
      if (id !== undefined) {
        return id;
      }
      curr = curr.parent;
    }
    return null;
  }

  private tagAnimalIdRecursive(root: THREE.Object3D, id: number): void {
    root.traverse((child) => {
      child.userData.animalId = id;
    });
  }

  private disposeUniqueGeometries(root: THREE.Object3D): void {
    root.traverse((child) => {
      if (child instanceof THREE.Mesh) {
        const geo = child.geometry;
        if (
          geo !== this.cowHitboxGeo &&
          geo !== this.pigHitboxGeo &&
          geo !== this.chickenHitboxGeo &&
          geo !== this.seagullHitboxGeo
        ) {
          geo.dispose();
        }
      }
    });
  }

  private removeGroundAnimal(animal: GroundAnimal): void {
    this.animals.delete(animal.id);
    this.scene.remove(animal.group);
    this.disposeUniqueGeometries(animal.group);
    animal.bodyMat.dispose();
    const idx = this.raycastTargets.indexOf(animal.hitbox);
    if (idx !== -1) {
      this.raycastTargets.splice(idx, 1);
    }
  }

  private removeSeagull(gull: Seagull): void {
    this.seagulls.delete(gull.id);
    this.scene.remove(gull.group);
    this.disposeUniqueGeometries(gull.group);
    gull.bodyMat.dispose();
    const idx = this.raycastTargets.indexOf(gull.hitbox);
    if (idx !== -1) {
      this.raycastTargets.splice(idx, 1);
    }
  }

  private clearAll(): void {
    for (const animal of this.animals.values()) {
      this.scene.remove(animal.group);
      this.disposeUniqueGeometries(animal.group);
      animal.bodyMat.dispose();
    }
    this.animals.clear();

    for (const gull of this.seagulls.values()) {
      this.scene.remove(gull.group);
      this.disposeUniqueGeometries(gull.group);
      gull.bodyMat.dispose();
    }
    this.seagulls.clear();

    this.raycastTargets.length = 0;
  }
}
