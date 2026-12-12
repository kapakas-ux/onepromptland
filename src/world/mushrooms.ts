import * as THREE from 'three';
import {
  getTerrainBiome,
  getTerrainHeight,
  getTerrainSlope,
  isInFreshSpring,
  isNearFreshSpring,
  PLAYER_SPAWN,
} from '../core/islandMath';
import { ITEM_DEFS } from '../core/inventory';
import { clamp, mulberry32, smoothstep } from '../core/noise';
import { TextureBundle } from '../graphics/textures';
import { ItemId } from '../types';

type MushroomType = 'mushroom_red' | 'mushroom_blue';
type MirageKind = 'giant_mushroom' | 'spirit_gull' | 'spirit_cow';

interface MushroomCluster {
  id: number;
  itemId: MushroomType;
  x: number;
  z: number;
  groundY: number;
  active: boolean;
  regrowTimer: number;
  growthScale: number;
  group: THREE.Group;
  hitbox: THREE.Mesh;
  blueGillMats: THREE.MeshStandardMaterial[];
  phase: number;
}

interface SporeParticle {
  sprite: THREE.Sprite;
  mat: THREE.SpriteMaterial;
  vx: number;
  vy: number;
  vz: number;
  age: number;
  life: number;
  baseScale: number;
  phase: number;
  isBurst: boolean;
}

interface PhantomMirage {
  kind: MirageKind;
  group: THREE.Group;
  materials: THREE.MeshStandardMaterial[];
  wings?: { left: THREE.Object3D; right: THREE.Object3D };
  orbitAngle: number;
  orbitRadius: number;
  orbitSpeed: number;
  heightOffset: number;
  phase: number;
  hueBase: number;
  age: number;
}

const TARGET_CLUSTERS = 16;
const REGROW_SECONDS = 150;

export class MushroomManager {
  public readonly raycastTargets: THREE.Object3D[] = [];

  private readonly scene: THREE.Scene;
  private readonly textures: TextureBundle;

  private readonly clusters = new Map<number, MushroomCluster>();
  private readonly spores: SporeParticle[] = [];
  private readonly mirages: PhantomMirage[] = [];
  private nextClusterId = 1;
  private mirageCounter = 0;

  // Shared geometries & materials
  private readonly hitboxGeo: THREE.SphereGeometry;
  private readonly hitboxMat: THREE.MeshBasicMaterial;
  private readonly stemGeo: THREE.CylinderGeometry;
  private readonly collarGeo: THREE.TorusGeometry;
  private readonly gillGeo: THREE.ConeGeometry;
  private readonly capGeo: THREE.SphereGeometry;
  private readonly stemMat: THREE.MeshStandardMaterial;
  private readonly collarMat: THREE.MeshStandardMaterial;
  private readonly redGillMat: THREE.MeshStandardMaterial;
  private readonly redCapMat: THREE.MeshStandardMaterial;
  private readonly blueCapMat: THREE.MeshStandardMaterial;

  // Reusable mirage geometries
  private readonly mirageBodyGeo: THREE.BoxGeometry;
  private readonly mirageHeadGeo: THREE.BoxGeometry;
  private readonly mirageLegGeo: THREE.CylinderGeometry;
  private readonly mirageGullBodyGeo: THREE.SphereGeometry;
  private readonly mirageGullWingGeo: THREE.BoxGeometry;

  constructor(scene: THREE.Scene, textures: TextureBundle) {
    this.scene = scene;
    this.textures = textures;

    this.hitboxGeo = new THREE.SphereGeometry(0.48, 8, 6);
    this.hitboxMat = new THREE.MeshBasicMaterial({
      transparent: true,
      opacity: 0,
      depthWrite: false,
      colorWrite: false,
    });

    this.stemGeo = new THREE.CylinderGeometry(0.024, 0.036, 0.16, 9);
    this.stemGeo.translate(0, 0.08, 0);

    this.collarGeo = new THREE.TorusGeometry(0.034, 0.008, 6, 12);
    this.collarGeo.rotateX(Math.PI * 0.5);

    this.gillGeo = new THREE.ConeGeometry(0.098, 0.038, 14, 1, true);
    this.gillGeo.rotateX(Math.PI);

    this.capGeo = new THREE.SphereGeometry(0.105, 16, 10, 0, Math.PI * 2, 0, Math.PI * 0.54);
    this.applyPlanarRadialUVs(this.capGeo, 0.105);

    this.stemMat = new THREE.MeshStandardMaterial({
      color: 0xf1e8d8,
      roughness: 0.78,
    });

    this.collarMat = new THREE.MeshStandardMaterial({
      color: 0xe6dac2,
      roughness: 0.82,
    });

    this.redGillMat = new THREE.MeshStandardMaterial({
      color: 0xe8ddc6,
      side: THREE.DoubleSide,
      roughness: 0.85,
    });

    this.redCapMat = new THREE.MeshStandardMaterial({
      map: this.textures.mushroomRed,
      roughness: 0.55,
      metalness: 0.04,
    });

    this.blueCapMat = new THREE.MeshStandardMaterial({
      map: this.textures.mushroomBlue,
      emissive: 0x2266ff,
      emissiveMap: this.textures.mushroomBlue,
      emissiveIntensity: 0.58,
      roughness: 0.44,
      metalness: 0.08,
    });

    this.mirageBodyGeo = new THREE.BoxGeometry(1.4, 0.8, 0.65);
    this.mirageHeadGeo = new THREE.BoxGeometry(0.48, 0.44, 0.46);
    this.mirageLegGeo = new THREE.CylinderGeometry(0.08, 0.06, 0.75, 7);
    this.mirageGullBodyGeo = new THREE.SphereGeometry(0.24, 10, 8);
    this.mirageGullBodyGeo.scale(1.8, 0.75, 0.75);
    this.mirageGullWingGeo = new THREE.BoxGeometry(0.18, 0.03, 0.85);

    this.spawnInitialClusters();
  }

  public pickByMesh(obj: THREE.Object3D): ItemId | null {
    const cluster = this.findClusterFromObject(obj);
    if (!cluster || !cluster.active) return null;

    cluster.active = false;
    cluster.regrowTimer = REGROW_SECONDS;
    cluster.group.visible = false;

    const idx = this.raycastTargets.indexOf(cluster.hitbox);
    if (idx !== -1) {
      this.raycastTargets.splice(idx, 1);
    }

    return cluster.itemId;
  }

  public getPromptForMesh(obj: THREE.Object3D): { key: string; label: string } | null {
    const cluster = this.findClusterFromObject(obj);
    if (!cluster || !cluster.active) return null;

    const def = ITEM_DEFS[cluster.itemId];
    return {
      key: 'E',
      label: `Pick ${def.name}`,
    };
  }

  public update(
    dt: number,
    time: number,
    playerPos: THREE.Vector3,
    tripIntensity: number,
  ): void {
    const clampedDt = Math.min(dt, 0.05);
    if (clampedDt <= 0) return;

    // 1. Cluster regrowth & bluecap bioluminescent pulse
    const bluePulseBase = 0.5 + tripIntensity * 0.65;
    this.blueCapMat.emissiveIntensity =
      bluePulseBase + Math.sin(time * 2.2) * 0.16;

    for (const cluster of this.clusters.values()) {
      if (!cluster.active) {
        cluster.regrowTimer -= clampedDt;
        if (cluster.regrowTimer <= 0) {
          cluster.active = true;
          cluster.growthScale = 0.15;
          cluster.group.scale.setScalar(0.15);
          cluster.group.visible = true;
          if (!this.raycastTargets.includes(cluster.hitbox)) {
            this.raycastTargets.push(cluster.hitbox);
          }
        }
      } else {
        if (cluster.growthScale < 1.0) {
          cluster.growthScale = Math.min(1.0, cluster.growthScale + clampedDt * 0.45);
          cluster.group.scale.setScalar(cluster.growthScale);
        }

        if (cluster.itemId === 'mushroom_blue') {
          const gillPulse =
            0.7 +
            tripIntensity * 0.8 +
            Math.sin(time * 2.8 + cluster.phase) * 0.25;
          for (const mat of cluster.blueGillMats) {
            mat.emissiveIntensity = gillPulse;
          }
        }
      }
    }

    // 2. Psychedelic spores & phantom mirages when tripping
    if (tripIntensity > 0.12) {
      const targetSpores = Math.floor(42 * clamp(tripIntensity, 0.12, 1));
      let ambientSpores = 0;
      for (const s of this.spores) {
        if (!s.isBurst) ambientSpores++;
      }

      const toSpawn = Math.min(3, targetSpores - ambientSpores);
      for (let i = 0; i < toSpawn; i++) {
        this.spawnAmbientSpore(playerPos, tripIntensity);
      }

      const targetMirages = tripIntensity > 0.55 ? 3 : 2;
      while (this.mirages.length < targetMirages) {
        this.spawnMirage(playerPos, time);
      }
    } else if (this.mirages.length > 0) {
      this.clearMirages();
    }

    // Update spores (ambient + dissolve bursts)
    for (let i = this.spores.length - 1; i >= 0; i--) {
      const s = this.spores[i];
      s.age += clampedDt;
      if (s.age >= s.life) {
        this.scene.remove(s.sprite);
        s.mat.dispose();
        this.spores.splice(i, 1);
        continue;
      }

      const progress = s.age / s.life;
      if (s.isBurst) {
        s.vx *= 0.96;
        s.vy -= 1.2 * clampedDt;
        s.vz *= 0.96;
      } else {
        s.sprite.position.x += Math.sin(time * 1.8 + s.phase) * 0.35 * clampedDt;
        s.sprite.position.z += Math.cos(time * 1.5 + s.phase) * 0.35 * clampedDt;
      }

      s.sprite.position.x += s.vx * clampedDt;
      s.sprite.position.y += s.vy * clampedDt;
      s.sprite.position.z += s.vz * clampedDt;

      const alpha =
        Math.sin(progress * Math.PI) *
        (s.isBurst ? 0.95 : 0.72 * clamp(tripIntensity * 1.2, 0.25, 1));
      s.mat.opacity = clamp(alpha, 0, 1);

      const scaleMul = s.isBurst ? 1 + progress * 0.8 : 0.7 + Math.sin(progress * Math.PI) * 0.6;
      s.sprite.scale.setScalar(s.baseScale * scaleMul);
    }

    // Update phantom mirages
    for (let i = this.mirages.length - 1; i >= 0; i--) {
      const m = this.mirages[i];
      m.age += clampedDt;
      m.orbitAngle += m.orbitSpeed * clampedDt;

      const radialBreath = Math.sin(time * 0.7 + m.phase) * 2.2;
      const r = clamp(m.orbitRadius + radialBreath, 8, 22);
      const tx = playerPos.x + Math.cos(m.orbitAngle) * r;
      const tz = playerPos.z + Math.sin(m.orbitAngle) * r;
      const terrainY = getTerrainHeight(tx, tz);
      const bob = Math.sin(time * 1.4 + m.phase) * 0.45;
      const ty = Math.max(terrainY + 0.4, terrainY + m.heightOffset + bob);

      // Face tangent direction
      const prevX = m.group.position.x;
      const prevZ = m.group.position.z;
      m.group.position.set(tx, ty, tz);

      const moveDx = tx - prevX;
      const moveDz = tz - prevZ;
      if (Math.hypot(moveDx, moveDz) > 0.001) {
        m.group.rotation.y = Math.atan2(moveDx, moveDz);
      }

      if (m.wings) {
        const flap = Math.sin(time * 3.8 + m.phase) * 0.52;
        m.wings.left.rotation.z = flap;
        m.wings.right.rotation.z = -flap;
      }

      // Iridescent shimmer & breathe
      const breathe = 1 + Math.sin(time * 2.1 + m.phase) * 0.1;
      m.group.scale.setScalar(breathe);

      const fadeIn = smoothstep(0, 1.4, m.age);
      const tripVis = smoothstep(0.12, 0.32, tripIntensity);
      const shimmer = 0.36 + Math.sin(time * 3.2 + m.phase) * 0.14;
      const hue = (m.hueBase + time * 0.14) % 1;

      for (const mat of m.materials) {
        mat.color.setHSL(hue, 0.88, 0.65);
        mat.emissive.setHSL((hue + 0.18) % 1, 0.95, 0.55);
        mat.opacity = clamp(shimmer * fadeIn * tripVis, 0, 0.68);
      }

      // Dissolve in sparkle burst when player approaches within 4.5m
      const dist = m.group.position.distanceTo(playerPos);
      if (dist < 4.5) {
        this.spawnDissolveSparkles(m.group.position, hue);
        this.scene.remove(m.group);
        for (const mat of m.materials) {
          mat.dispose();
        }
        this.mirages.splice(i, 1);
      }
    }
  }

  public reset(): void {
    this.clearAllClusters();
    this.clearSpores();
    this.clearMirages();
    this.spawnInitialClusters();
  }

  public dispose(): void {
    this.clearAllClusters();
    this.clearSpores();
    this.clearMirages();

    this.hitboxGeo.dispose();
    this.hitboxMat.dispose();
    this.stemGeo.dispose();
    this.collarGeo.dispose();
    this.gillGeo.dispose();
    this.capGeo.dispose();
    this.stemMat.dispose();
    this.collarMat.dispose();
    this.redGillMat.dispose();
    this.redCapMat.dispose();
    this.blueCapMat.dispose();
    this.mirageBodyGeo.dispose();
    this.mirageHeadGeo.dispose();
    this.mirageLegGeo.dispose();
    this.mirageGullBodyGeo.dispose();
    this.mirageGullWingGeo.dispose();
  }

  private spawnInitialClusters(): void {
    const rand = mulberry32(55109);
    const placed: { x: number; z: number }[] = [];
    let attempts = 0;

    while (placed.length < TARGET_CLUSTERS && attempts < 900) {
      attempts++;

      // Bias ~6 clusters near spring banks, rest in damp/shaded grass & rock edges
      let x: number;
      let z: number;
      if (placed.length < 6) {
        const ang = rand() * Math.PI * 2;
        const rad = 5.4 + rand() * 5.8;
        x = -12 + Math.cos(ang) * rad;
        z = -9 + Math.sin(ang) * rad;
      } else {
        const ang = rand() * Math.PI * 2;
        const rad = 6 + rand() * 38;
        x = Math.cos(ang) * rad;
        z = Math.sin(ang) * rad;
      }

      const h = getTerrainHeight(x, z);
      if (h < 1.85 || isInFreshSpring(x, z)) continue;
      if (getTerrainSlope(x, z) > 0.34) continue;
      if (Math.hypot(x - PLAYER_SPAWN.x, z - PLAYER_SPAWN.z) < 4.5) continue;

      const biome = getTerrainBiome(x, z);
      if (biome !== 'grass' && biome !== 'rock' && !isNearFreshSpring(x, z, 6)) {
        continue;
      }

      let tooClose = false;
      for (const p of placed) {
        if (Math.hypot(x - p.x, z - p.z) < 5.5) {
          tooClose = true;
          break;
        }
      }
      if (tooClose) continue;

      placed.push({ x, z });
      const itemId: MushroomType =
        placed.length % 2 === 1 ? 'mushroom_red' : 'mushroom_blue';
      this.createCluster(itemId, x, z, rand);
    }
  }

  private createCluster(
    itemId: MushroomType,
    x: number,
    z: number,
    rand: () => number,
  ): void {
    const id = this.nextClusterId++;
    const groundY = getTerrainHeight(x, z);

    const group = new THREE.Group();
    group.position.set(x, groundY, z);
    group.userData.mushroomClusterId = id;

    const blueGillMats: THREE.MeshStandardMaterial[] = [];
    const count = 2 + Math.floor(rand() * 3); // 2 to 4 mushrooms per cluster

    for (let i = 0; i < count; i++) {
      const mGroup = new THREE.Group();
      const offsetDist = i === 0 ? 0 : 0.14 + rand() * 0.16;
      const offsetAng = (i / Math.max(1, count - 1)) * Math.PI * 2 + rand() * 0.7;
      const mx = Math.cos(offsetAng) * offsetDist;
      const mz = Math.sin(offsetAng) * offsetDist;
      const localGround = getTerrainHeight(x + mx, z + mz) - groundY;

      mGroup.position.set(mx, localGround - 0.015, mz);
      mGroup.rotation.set(
        (rand() - 0.5) * 0.24,
        rand() * Math.PI * 2,
        (rand() - 0.5) * 0.24,
      );
      const scale = i === 0 ? 1.12 + rand() * 0.22 : 0.68 + rand() * 0.34;
      mGroup.scale.setScalar(scale);

      // Pale stem
      const stem = new THREE.Mesh(this.stemGeo, this.stemMat);
      stem.castShadow = true;
      stem.receiveShadow = true;
      mGroup.add(stem);

      // Collar ring
      const collar = new THREE.Mesh(this.collarGeo, this.collarMat);
      collar.position.y = 0.11;
      collar.rotation.x = Math.PI * 0.5 + (rand() - 0.5) * 0.2;
      mGroup.add(collar);

      // Underside gills
      let gillMat = this.redGillMat;
      if (itemId === 'mushroom_blue') {
        gillMat = new THREE.MeshStandardMaterial({
          color: 0x62d8ff,
          emissive: 0x1ea8ff,
          emissiveIntensity: 0.75,
          side: THREE.DoubleSide,
          roughness: 0.45,
        });
        blueGillMats.push(gillMat);
      }

      const gills = new THREE.Mesh(this.gillGeo, gillMat);
      gills.position.y = 0.132;
      mGroup.add(gills);

      // Textured cap
      const cap = new THREE.Mesh(
        this.capGeo,
        itemId === 'mushroom_red' ? this.redCapMat : this.blueCapMat,
      );
      cap.position.y = 0.125;
      cap.castShadow = true;
      cap.receiveShadow = true;
      mGroup.add(cap);

      group.add(mGroup);
    }

    // Generous invisible raycast hitbox
    const hitbox = new THREE.Mesh(this.hitboxGeo, this.hitboxMat);
    hitbox.position.set(0, 0.18, 0);
    hitbox.userData.mushroomClusterId = id;
    group.add(hitbox);

    this.scene.add(group);
    this.raycastTargets.push(hitbox);

    this.clusters.set(id, {
      id,
      itemId,
      x,
      z,
      groundY,
      active: true,
      regrowTimer: 0,
      growthScale: 1,
      group,
      hitbox,
      blueGillMats,
      phase: rand() * Math.PI * 2,
    });
  }

  private spawnAmbientSpore(playerPos: THREE.Vector3, tripIntensity: number): void {
    const angle = Math.random() * Math.PI * 2;
    const dist = 1.5 + Math.random() * 11.5;
    const x = playerPos.x + Math.cos(angle) * dist;
    const z = playerPos.z + Math.sin(angle) * dist;
    const y = Math.max(getTerrainHeight(x, z), playerPos.y - 1.2) + Math.random() * 2.2;

    const color = new THREE.Color().setHSL(Math.random(), 0.95, 0.65);
    const mat = new THREE.SpriteMaterial({
      map: this.textures.softParticle,
      color,
      transparent: true,
      opacity: 0,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });

    const sprite = new THREE.Sprite(mat);
    sprite.position.set(x, y, z);
    const baseScale = (0.18 + Math.random() * 0.28) * (0.7 + tripIntensity * 0.6);
    sprite.scale.setScalar(baseScale);
    this.scene.add(sprite);

    this.spores.push({
      sprite,
      mat,
      vx: (Math.random() - 0.5) * 0.25,
      vy: 0.45 + Math.random() * 0.85,
      vz: (Math.random() - 0.5) * 0.25,
      age: 0,
      life: 2.2 + Math.random() * 2.0,
      baseScale,
      phase: Math.random() * Math.PI * 2,
      isBurst: false,
    });
  }

  private spawnDissolveSparkles(origin: THREE.Vector3, baseHue: number): void {
    for (let i = 0; i < 20; i++) {
      const hue = (baseHue + Math.random() * 0.28) % 1;
      const color = new THREE.Color().setHSL(hue, 0.98, 0.68);
      const mat = new THREE.SpriteMaterial({
        map: this.textures.softParticle,
        color,
        transparent: true,
        opacity: 0.95,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });

      const sprite = new THREE.Sprite(mat);
      sprite.position.copy(origin);
      const baseScale = 0.26 + Math.random() * 0.34;
      sprite.scale.setScalar(baseScale);
      this.scene.add(sprite);

      const theta = Math.random() * Math.PI * 2;
      const phi = (Math.random() - 0.3) * Math.PI;
      const speed = 2.0 + Math.random() * 3.8;

      this.spores.push({
        sprite,
        mat,
        vx: Math.cos(theta) * Math.cos(phi) * speed,
        vy: Math.sin(phi) * speed + 1.4,
        vz: Math.sin(theta) * Math.cos(phi) * speed,
        age: 0,
        life: 0.8 + Math.random() * 0.55,
        baseScale,
        phase: Math.random() * Math.PI * 2,
        isBurst: true,
      });
    }
  }

  private spawnMirage(playerPos: THREE.Vector3, time: number): void {
    const kinds: MirageKind[] = ['giant_mushroom', 'spirit_gull', 'spirit_cow'];
    const kind = kinds[this.mirageCounter % kinds.length];
    this.mirageCounter++;

    const group = new THREE.Group();
    const materials: THREE.MeshStandardMaterial[] = [];
    const hueBase = Math.random();

    const makeMat = (hueShift: number): THREE.MeshStandardMaterial => {
      const mat = new THREE.MeshStandardMaterial({
        color: new THREE.Color().setHSL((hueBase + hueShift) % 1, 0.9, 0.65),
        emissive: new THREE.Color().setHSL((hueBase + hueShift + 0.15) % 1, 0.95, 0.55),
        emissiveIntensity: 0.95,
        transparent: true,
        opacity: 0,
        depthWrite: false,
        roughness: 0.3,
      });
      materials.push(mat);
      return mat;
    };

    let wings: { left: THREE.Object3D; right: THREE.Object3D } | undefined;
    let heightOffset = 1.2;

    if (kind === 'giant_mushroom') {
      heightOffset = 0.85 + Math.random() * 1.1;
      const stem = new THREE.Mesh(this.stemGeo, makeMat(0));
      stem.scale.set(7.5, 9.5, 7.5);
      group.add(stem);

      const cap = new THREE.Mesh(this.capGeo, makeMat(0.18));
      cap.position.y = 1.22;
      cap.scale.set(9.5, 8.5, 9.5);
      group.add(cap);

      const gills = new THREE.Mesh(this.gillGeo, makeMat(0.35));
      gills.position.y = 1.18;
      gills.scale.set(9.0, 7.5, 9.0);
      group.add(gills);
    } else if (kind === 'spirit_gull') {
      heightOffset = 2.6 + Math.random() * 2.4;
      const body = new THREE.Mesh(this.mirageGullBodyGeo, makeMat(0));
      body.rotation.y = Math.PI * 0.5;
      group.add(body);

      const leftPivot = new THREE.Group();
      leftPivot.position.set(-0.12, 0.05, 0);
      const leftWing = new THREE.Mesh(this.mirageGullWingGeo, makeMat(0.22));
      leftWing.position.set(-0.45, 0, 0);
      leftWing.rotation.y = Math.PI * 0.5;
      leftPivot.add(leftWing);
      group.add(leftPivot);

      const rightPivot = new THREE.Group();
      rightPivot.position.set(0.12, 0.05, 0);
      const rightWing = new THREE.Mesh(this.mirageGullWingGeo, makeMat(0.22));
      rightWing.position.set(0.45, 0, 0);
      rightWing.rotation.y = Math.PI * 0.5;
      rightPivot.add(rightWing);
      group.add(rightPivot);

      wings = { left: leftPivot, right: rightPivot };
    } else {
      heightOffset = 0.65 + Math.random() * 0.6;
      const body = new THREE.Mesh(this.mirageBodyGeo, makeMat(0));
      body.position.y = 0.82;
      body.rotation.y = Math.PI * 0.5;
      group.add(body);

      const head = new THREE.Mesh(this.mirageHeadGeo, makeMat(0.14));
      head.position.set(0, 1.05, 0.82);
      group.add(head);

      const legOffsets: [number, number][] = [
        [-0.22, 0.45],
        [0.22, 0.45],
        [-0.22, -0.45],
        [0.22, -0.45],
      ];
      for (const [lx, lz] of legOffsets) {
        const leg = new THREE.Mesh(this.mirageLegGeo, makeMat(0.26));
        leg.position.set(lx, 0.36, lz);
        group.add(leg);
      }
    }

    const orbitAngle = Math.random() * Math.PI * 2;
    const orbitRadius = 11 + Math.random() * 9;
    const sx = playerPos.x + Math.cos(orbitAngle) * orbitRadius;
    const sz = playerPos.z + Math.sin(orbitAngle) * orbitRadius;
    group.position.set(sx, getTerrainHeight(sx, sz) + heightOffset, sz);
    this.scene.add(group);

    this.mirages.push({
      kind,
      group,
      materials,
      wings,
      orbitAngle,
      orbitRadius,
      orbitSpeed: (Math.random() > 0.5 ? 1 : -1) * (0.14 + Math.random() * 0.16),
      heightOffset,
      phase: time + Math.random() * 6,
      hueBase,
      age: 0,
    });
  }

  private findClusterFromObject(obj: THREE.Object3D): MushroomCluster | null {
    let curr: THREE.Object3D | null = obj;
    while (curr) {
      const id = curr.userData?.mushroomClusterId as number | undefined;
      if (id !== undefined) {
        return this.clusters.get(id) ?? null;
      }
      curr = curr.parent;
    }
    return null;
  }

  private clearAllClusters(): void {
    for (const c of this.clusters.values()) {
      this.scene.remove(c.group);
      for (const mat of c.blueGillMats) {
        mat.dispose();
      }
    }
    this.clusters.clear();
    this.raycastTargets.length = 0;
  }

  private clearSpores(): void {
    for (const s of this.spores) {
      this.scene.remove(s.sprite);
      s.mat.dispose();
    }
    this.spores.length = 0;
  }

  private clearMirages(): void {
    for (const m of this.mirages) {
      this.scene.remove(m.group);
      for (const mat of m.materials) {
        mat.dispose();
      }
    }
    this.mirages.length = 0;
  }

  private applyPlanarRadialUVs(geo: THREE.BufferGeometry, radius: number): void {
    const pos = geo.attributes.position;
    const uv = geo.attributes.uv;
    const invDiam = 1 / (radius * 2);

    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i);
      const z = pos.getZ(i);
      const u = clamp(0.5 + x * invDiam * 0.94, 0.01, 0.99);
      const v = clamp(0.5 + z * invDiam * 0.94, 0.01, 0.99);
      uv.setXY(i, u, v);
    }
    uv.needsUpdate = true;
  }
}
