import * as THREE from 'three';
import { SoundEngine } from '../audio/soundEngine';
import {
  BUILDING_ORDER,
  computePlacementSnap,
  computeShelterFactor,
  getBuildingRecipe,
  getWalkableFloorHeight,
  type PlacementResult,
} from '../core/buildingMath';
import { Inventory, ITEM_DEFS } from '../core/inventory';
import { getTerrainHeight } from '../core/islandMath';
import { clamp } from '../core/noise';
import type { TextureBundle } from '../graphics/textures';
import type { BuildingType, ItemId, PlacedStructure } from '../types';
import { CampfireManager } from './campfire';

export interface WallCollider {
  cx: number;
  cz: number;
  halfW: number;
  halfD: number;
  yaw: number;
}

interface PlacedEntry {
  data: PlacedStructure;
  root: THREE.Group;
  targets: THREE.Object3D[];
}

function localToWorldXZ(lx: number, lz: number, yaw: number): { wx: number; wz: number } {
  const c = Math.cos(yaw);
  const s = Math.sin(yaw);
  return {
    wx: lx * c + lz * s,
    wz: -lx * s + lz * c,
  };
}

export class BuildingSystem {
  readonly raycastTargets: THREE.Object3D[] = [];

  private readonly scene: THREE.Scene;
  private readonly campfires: CampfireManager;
  private readonly audio: SoundEngine;

  private active = false;
  private selectedIndex = 0;
  private previewYaw = 0;
  private nextId = 1;

  private readonly entries = new Map<string, PlacedEntry>();
  private readonly structures: PlacedStructure[] = [];
  private readonly previewGroups = new Map<BuildingType, THREE.Group>();
  private currentPreviewGroup: THREE.Group | null = null;
  private lastPlacement: (PlacementResult & { affordable: boolean }) | null = null;

  // Shared materials
  private readonly woodMat: THREE.MeshStandardMaterial;
  private readonly barkMat: THREE.MeshStandardMaterial;
  private readonly thatchMat: THREE.MeshStandardMaterial;
  private readonly rockMat: THREE.MeshStandardMaterial;
  private readonly ropeMat: THREE.MeshStandardMaterial;
  private readonly hitMat: THREE.MeshBasicMaterial;
  private readonly ghostValidMat: THREE.MeshStandardMaterial;
  private readonly ghostInvalidMat: THREE.MeshStandardMaterial;

  private readonly disposables: Array<{ dispose(): void }> = [];
  private readonly raycaster = new THREE.Raycaster();
  private readonly scratchOrigin = new THREE.Vector3();
  private readonly scratchDir = new THREE.Vector3();
  private readonly scratchCenter = new THREE.Vector2(0, 0);

  constructor(
    scene: THREE.Scene,
    textures: TextureBundle,
    campfires: CampfireManager,
    audio: SoundEngine,
  ) {
    this.scene = scene;
    this.campfires = campfires;
    this.audio = audio;

    this.woodMat = this.track(
      new THREE.MeshStandardMaterial({
        map: textures.palmWood,
        roughness: 0.8,
        metalness: 0.04,
      }),
    );
    this.barkMat = this.track(
      new THREE.MeshStandardMaterial({
        map: textures.palmBark,
        bumpMap: textures.palmBarkBump,
        bumpScale: 0.025,
        roughness: 0.9,
        metalness: 0.02,
      }),
    );
    this.thatchMat = this.track(
      new THREE.MeshStandardMaterial({
        map: textures.thatch,
        roughness: 0.92,
        metalness: 0.0,
        side: THREE.DoubleSide,
      }),
    );
    this.rockMat = this.track(
      new THREE.MeshStandardMaterial({
        map: textures.rock,
        bumpMap: textures.rockBump,
        bumpScale: 0.03,
        roughness: 0.88,
        metalness: 0.05,
      }),
    );
    this.ropeMat = this.track(
      new THREE.MeshStandardMaterial({
        color: 0x8f7048,
        roughness: 0.95,
      }),
    );
    this.hitMat = this.track(
      new THREE.MeshBasicMaterial({
        visible: false,
      }),
    );
    this.ghostValidMat = this.track(
      new THREE.MeshStandardMaterial({
        color: 0x39e57b,
        emissive: 0x136e36,
        emissiveIntensity: 0.55,
        transparent: true,
        opacity: 0.46,
        depthWrite: false,
        roughness: 0.5,
      }),
    );
    this.ghostInvalidMat = this.track(
      new THREE.MeshStandardMaterial({
        color: 0xf0483a,
        emissive: 0x8a1812,
        emissiveIntensity: 0.55,
        transparent: true,
        opacity: 0.46,
        depthWrite: false,
        roughness: 0.5,
      }),
    );

    this.buildSharedGeometries();
    this.ensurePreviewForType(this.getSelectedType());
  }

  private track<T extends { dispose(): void }>(item: T): T {
    this.disposables.push(item);
    return item;
  }

  // Shared geometries built once
  private plankGeo!: THREE.BufferGeometry;
  private rimBeamXGeo!: THREE.BufferGeometry;
  private rimBeamZGeo!: THREE.BufferGeometry;
  private stiltGeo!: THREE.BufferGeometry;
  private wallPostGeo!: THREE.BufferGeometry;
  private wallLogGeo!: THREE.BufferGeometry;
  private doorSideLogGeo!: THREE.BufferGeometry;
  private doorJambGeo!: THREE.BufferGeometry;
  private roofFrameXGeo!: THREE.BufferGeometry;
  private roofFrameZGeo!: THREE.BufferGeometry;
  private roofSlopeGeo!: THREE.BufferGeometry;
  private roofRidgeGeo!: THREE.BufferGeometry;
  private leantoLegGeo!: THREE.BufferGeometry;
  private leantoRidgeGeo!: THREE.BufferGeometry;
  private leantoSideThatchGeo!: THREE.BufferGeometry;
  private leantoBackThatchGeo!: THREE.BufferGeometry;
  private fencePostGeo!: THREE.BufferGeometry;
  private fenceRailGeo!: THREE.BufferGeometry;
  private fencePicketGeo!: THREE.BufferGeometry;
  private previewStoneGeo!: THREE.BufferGeometry;
  private previewFireLogGeo!: THREE.BufferGeometry;
  private previewTorchPoleGeo!: THREE.BufferGeometry;
  private previewTorchHeadGeo!: THREE.BufferGeometry;
  private campfireHitGeo!: THREE.BufferGeometry;
  private torchHitGeo!: THREE.BufferGeometry;

  private buildSharedGeometries(): void {
    this.plankGeo = this.track(new THREE.BoxGeometry(3.16, 0.12, 0.36));
    this.rimBeamXGeo = this.track(new THREE.BoxGeometry(3.18, 0.16, 0.16));
    this.rimBeamZGeo = this.track(new THREE.BoxGeometry(0.16, 0.16, 2.88));
    this.stiltGeo = this.track(new THREE.CylinderGeometry(0.11, 0.12, 2.38, 8));

    this.wallPostGeo = this.track(new THREE.CylinderGeometry(0.11, 0.12, 2.58, 8));
    this.wallLogGeo = this.track(new THREE.CylinderGeometry(0.115, 0.125, 3.16, 8));
    this.doorSideLogGeo = this.track(new THREE.CylinderGeometry(0.11, 0.12, 0.94, 8));
    this.doorJambGeo = this.track(new THREE.CylinderGeometry(0.095, 0.105, 2.18, 8));

    this.roofFrameXGeo = this.track(new THREE.BoxGeometry(3.38, 0.12, 0.14));
    this.roofFrameZGeo = this.track(new THREE.BoxGeometry(0.14, 0.12, 3.38));
    this.roofSlopeGeo = this.track(new THREE.BoxGeometry(3.44, 0.08, 1.76));
    this.roofRidgeGeo = this.track(new THREE.CylinderGeometry(0.09, 0.09, 3.44, 8));

    this.leantoLegGeo = this.track(new THREE.CylinderGeometry(0.075, 0.095, 2.52, 8));
    this.leantoRidgeGeo = this.track(new THREE.CylinderGeometry(0.075, 0.08, 2.66, 8));
    this.leantoSideThatchGeo = this.track(new THREE.BoxGeometry(2.58, 0.07, 2.56));
    this.leantoBackThatchGeo = this.track(new THREE.ConeGeometry(1.48, 2.02, 3));

    this.fencePostGeo = this.track(new THREE.CylinderGeometry(0.085, 0.1, 1.18, 8));
    this.fenceRailGeo = this.track(new THREE.CylinderGeometry(0.055, 0.06, 3.16, 7));
    this.fencePicketGeo = this.track(new THREE.CylinderGeometry(0.04, 0.048, 1.02, 6));

    this.previewStoneGeo = this.track(new THREE.DodecahedronGeometry(0.15, 0));
    this.previewFireLogGeo = this.track(new THREE.CylinderGeometry(0.055, 0.07, 0.82, 7));
    this.previewTorchPoleGeo = this.track(new THREE.CylinderGeometry(0.05, 0.07, 2.0, 8));
    this.previewTorchHeadGeo = this.track(new THREE.CylinderGeometry(0.085, 0.068, 0.26, 8));

    this.campfireHitGeo = this.track(new THREE.CylinderGeometry(0.86, 0.86, 0.95, 10));
    this.torchHitGeo = this.track(new THREE.CylinderGeometry(0.3, 0.3, 2.25, 8));
  }

  private createStructureGroup(type: BuildingType, isPreview: boolean): THREE.Group {
    const group = new THREE.Group();
    const previewMat = this.ghostValidMat;
    const wood = isPreview ? previewMat : this.woodMat;
    const bark = isPreview ? previewMat : this.barkMat;
    const thatch = isPreview ? previewMat : this.thatchMat;
    const rock = isPreview ? previewMat : this.rockMat;
    const rope = isPreview ? previewMat : this.ropeMat;

    const addMesh = (
      geo: THREE.BufferGeometry,
      mat: THREE.Material,
      x: number,
      y: number,
      z: number,
      rx = 0,
      ry = 0,
      rz = 0,
    ): THREE.Mesh => {
      const m = new THREE.Mesh(geo, mat);
      m.position.set(x, y, z);
      m.rotation.set(rx, ry, rz);
      if (!isPreview) {
        m.castShadow = true;
        m.receiveShadow = true;
      }
      group.add(m);
      return m;
    };

    switch (type) {
      case 'foundation': {
        // Deck planks with top surface at localY = +0.22 (matches getWalkableFloorHeight)
        for (let i = 0; i < 8; i++) {
          const z = -1.4 + i * 0.4;
          addMesh(this.plankGeo, wood, 0, 0.16, z);
        }
        // Perimeter support beams
        addMesh(this.rimBeamXGeo, bark, 0, 0.03, -1.48);
        addMesh(this.rimBeamXGeo, bark, 0, 0.03, 1.48);
        addMesh(this.rimBeamZGeo, bark, -1.48, 0.03, 0);
        addMesh(this.rimBeamZGeo, bark, 1.48, 0.03, 0);
        // 4 corner stilts extending 2.2m below foundation origin so sloped terrain never leaves gaps
        for (const sx of [-1.42, 1.42]) {
          for (const sz of [-1.42, 1.42]) {
            addMesh(this.stiltGeo, bark, sx, -1.01, sz);
          }
        }
        break;
      }

      case 'wall': {
        // Two corner posts
        addMesh(this.wallPostGeo, bark, -1.48, 1.24, 0);
        addMesh(this.wallPostGeo, bark, 1.48, 1.24, 0);
        // Stacked horizontal palm logs (3.2m wide x 2.55m tall)
        const logCount = 10;
        for (let i = 0; i < logCount; i++) {
          const y = 0.08 + i * 0.255;
          addMesh(this.wallLogGeo, i % 2 === 0 ? bark : wood, 0, y, 0, 0, 0, Math.PI / 2);
        }
        // Center vertical lashing batten
        addMesh(this.wallPostGeo, rope, 0, 1.24, 0).scale.set(0.35, 0.96, 1.25);
        break;
      }

      case 'doorway': {
        // Outer posts
        addMesh(this.wallPostGeo, bark, -1.48, 1.24, 0);
        addMesh(this.wallPostGeo, bark, 1.48, 1.24, 0);
        // Inner archway jambs leaving 1.25m center passage (-0.625 .. +0.625)
        addMesh(this.doorJambGeo, bark, -0.66, 1.04, 0);
        addMesh(this.doorJambGeo, bark, 0.66, 1.04, 0);
        // Left & right stacked log wall segments
        for (let i = 0; i < 8; i++) {
          const y = 0.08 + i * 0.255;
          const mat = i % 2 === 0 ? bark : wood;
          addMesh(this.doorSideLogGeo, mat, -1.11, y, 0, 0, 0, Math.PI / 2);
          addMesh(this.doorSideLogGeo, mat, 1.11, y, 0, 0, 0, Math.PI / 2);
        }
        // Overhead lintel logs spanning full 3.2m width above archway (y = 2.12 .. 2.52)
        addMesh(this.wallLogGeo, bark, 0, 2.18, 0, 0, 0, Math.PI / 2);
        addMesh(this.wallLogGeo, wood, 0, 2.43, 0, 0, 0, Math.PI / 2);
        break;
      }

      case 'roof': {
        // Timber rafters & frame
        addMesh(this.roofFrameXGeo, bark, 0, -0.02, -1.56);
        addMesh(this.roofFrameXGeo, bark, 0, -0.02, 1.56);
        addMesh(this.roofFrameZGeo, bark, -1.56, -0.02, 0);
        addMesh(this.roofFrameZGeo, bark, 0, 0.01, 0);
        addMesh(this.roofFrameZGeo, bark, 1.56, -0.02, 0);
        // Angled thatch roof slopes meeting at center ridge (top surface ~+0.18)
        addMesh(this.roofSlopeGeo, thatch, 0, 0.14, -0.84, 0.12, 0, 0);
        addMesh(this.roofSlopeGeo, thatch, 0, 0.14, 0.84, -0.12, 0, 0);
        addMesh(this.roofRidgeGeo, bark, 0, 0.25, 0, 0, 0, Math.PI / 2);
        break;
      }

      case 'leanto': {
        // Iconic A-frame palm-log & thatch shelter (open front +Z, sheltered inside)
        const zPosts = [-1.14, 1.14];
        for (const zp of zPosts) {
          addMesh(this.leantoLegGeo, bark, -0.76, 1.0, zp, 0, 0, -0.61);
          addMesh(this.leantoLegGeo, bark, 0.76, 1.0, zp, 0, 0, 0.61);
        }
        // Ridge pole at top
        addMesh(this.leantoRidgeGeo, bark, 0, 2.04, 0, Math.PI / 2, 0, 0);
        // Side ground anchor logs
        addMesh(this.leantoRidgeGeo, bark, -1.44, 0.06, 0, Math.PI / 2, 0, 0);
        addMesh(this.leantoRidgeGeo, bark, 1.44, 0.06, 0, Math.PI / 2, 0, 0);
        // Sloped thatch A-frame panels
        addMesh(this.leantoSideThatchGeo, thatch, -0.78, 1.04, 0, 0, 0, 0.96);
        addMesh(this.leantoSideThatchGeo, thatch, 0.78, 1.04, 0, 0, 0, -0.96);
        // Rear windbreak thatch panel (leaves front +Z wide open)
        addMesh(this.leantoBackThatchGeo, thatch, 0, 1.0, -1.16, 0, Math.PI / 6, 0).scale.set(1.05, 1.0, 0.08);
        break;
      }

      case 'fence': {
        addMesh(this.fencePostGeo, bark, -1.48, 0.56, 0);
        addMesh(this.fencePostGeo, bark, 0, 0.56, 0);
        addMesh(this.fencePostGeo, bark, 1.48, 0.56, 0);
        addMesh(this.fenceRailGeo, wood, 0, 0.36, 0, 0, 0, Math.PI / 2);
        addMesh(this.fenceRailGeo, wood, 0, 0.88, 0, 0, 0, Math.PI / 2);
        for (let i = -3; i <= 3; i++) {
          if (i === 0) continue;
          addMesh(this.fencePicketGeo, bark, i * 0.42, 0.52, 0.04);
        }
        break;
      }

      case 'campfire': {
        // Preview-only geometry (placed campfires are managed by CampfireManager)
        for (let i = 0; i < 8; i++) {
          const a = (i / 8) * Math.PI * 2;
          addMesh(this.previewStoneGeo, rock, Math.cos(a) * 0.54, 0.08, Math.sin(a) * 0.54);
        }
        for (let i = 0; i < 4; i++) {
          const a = (i / 4) * Math.PI * 2 + 0.3;
          addMesh(this.previewFireLogGeo, bark, Math.cos(a) * 0.14, 0.14, Math.sin(a) * 0.14, 0, a, 1.15);
        }
        break;
      }

      case 'standing_torch': {
        // Preview-only geometry (placed torches are managed by CampfireManager)
        addMesh(this.previewTorchPoleGeo, bark, 0, 1.0, 0);
        addMesh(this.previewTorchHeadGeo, thatch, 0, 1.95, 0);
        break;
      }
    }

    return group;
  }

  private ensurePreviewForType(type: BuildingType): THREE.Group {
    let group = this.previewGroups.get(type);
    if (!group) {
      group = this.createStructureGroup(type, true);
      group.visible = false;
      this.scene.add(group);
      this.previewGroups.set(type, group);
    }
    return group;
  }

  private setPreviewTint(group: THREE.Group, valid: boolean): void {
    const mat = valid ? this.ghostValidMat : this.ghostInvalidMat;
    for (const child of group.children) {
      if (child instanceof THREE.Mesh) {
        child.material = mat;
      }
    }
  }

  setActive(active: boolean): void {
    this.active = active;
    if (this.currentPreviewGroup) {
      this.currentPreviewGroup.visible = active;
    }
    if (!active) {
      this.lastPlacement = null;
      for (const g of this.previewGroups.values()) {
        g.visible = false;
      }
    } else {
      this.currentPreviewGroup = this.ensurePreviewForType(this.getSelectedType());
      this.currentPreviewGroup.visible = true;
    }
  }

  isActive(): boolean {
    return this.active;
  }

  getSelectedType(): BuildingType {
    return BUILDING_ORDER[this.selectedIndex];
  }

  cycleType(dir: number): void {
    const step = dir >= 0 ? 1 : -1;
    this.selectedIndex = (this.selectedIndex + step + BUILDING_ORDER.length) % BUILDING_ORDER.length;
    this.switchPreviewGroup();
  }

  selectType(type: BuildingType): void {
    const idx = BUILDING_ORDER.indexOf(type);
    if (idx !== -1) {
      this.selectedIndex = idx;
      this.switchPreviewGroup();
    }
  }

  private switchPreviewGroup(): void {
    for (const g of this.previewGroups.values()) {
      g.visible = false;
    }
    const next = this.ensurePreviewForType(this.getSelectedType());
    next.visible = this.active;
    this.currentPreviewGroup = next;
  }

  rotatePreview(step = 1): void {
    const delta = Math.abs(step) === 1 ? step * (Math.PI / 4) : step;
    this.previewYaw += delta;
  }

  updatePreview(
    camera: THREE.PerspectiveCamera,
    playerPos: THREE.Vector3,
    inventory: Inventory,
  ): void {
    if (!this.active) {
      if (this.currentPreviewGroup) {
        this.currentPreviewGroup.visible = false;
      }
      return;
    }

    const type = this.getSelectedType();
    const previewGroup = this.ensurePreviewForType(type);
    if (this.currentPreviewGroup && this.currentPreviewGroup !== previewGroup) {
      this.currentPreviewGroup.visible = false;
    }
    this.currentPreviewGroup = previewGroup;

    camera.getWorldPosition(this.scratchOrigin);
    camera.getWorldDirection(this.scratchDir);

    // Raymarch forward 2.5m..8.5m to find terrain or existing walkable deck hit
    let hitDist = 5.2;
    let hitFound = false;
    const minDist = 2.5;
    const maxDist = 8.5;

    for (let t = minDist; t <= maxDist; t += 0.22) {
      const px = this.scratchOrigin.x + this.scratchDir.x * t;
      const py = this.scratchOrigin.y + this.scratchDir.y * t;
      const pz = this.scratchOrigin.z + this.scratchDir.z * t;
      const terrY = getTerrainHeight(px, pz);
      const floorY = getWalkableFloorHeight(px, pz, py + 0.5, this.structures);
      const surfY = floorY !== null ? Math.max(terrY, floorY) : terrY;

      if (py <= surfY) {
        let lo = Math.max(minDist, t - 0.22);
        let hi = t;
        for (let k = 0; k < 3; k++) {
          const mid = 0.5 * (lo + hi);
          const mx = this.scratchOrigin.x + this.scratchDir.x * mid;
          const my = this.scratchOrigin.y + this.scratchDir.y * mid;
          const mz = this.scratchOrigin.z + this.scratchDir.z * mid;
          const mTerr = getTerrainHeight(mx, mz);
          const mFloor = getWalkableFloorHeight(mx, mz, my + 0.5, this.structures);
          const mSurf = mFloor !== null ? Math.max(mTerr, mFloor) : mTerr;
          if (my <= mSurf) hi = mid;
          else lo = mid;
        }
        hitDist = hi;
        hitFound = true;
        break;
      }
    }

    let rawX: number;
    let rawZ: number;
    if (hitFound) {
      rawX = this.scratchOrigin.x + this.scratchDir.x * hitDist;
      rawZ = this.scratchOrigin.z + this.scratchDir.z * hitDist;
      // Clamp horizontal reach from playerPos to [2.5, 8.5]
      const dx = rawX - playerPos.x;
      const dz = rawZ - playerPos.z;
      const horizDist = Math.hypot(dx, dz);
      if (horizDist > maxDist && horizDist > 1e-4) {
        const s = maxDist / horizDist;
        rawX = playerPos.x + dx * s;
        rawZ = playerPos.z + dz * s;
      } else if (horizDist < minDist && horizDist > 1e-4) {
        const s = minDist / horizDist;
        rawX = playerPos.x + dx * s;
        rawZ = playerPos.z + dz * s;
      }
    } else {
      const hLen = Math.hypot(this.scratchDir.x, this.scratchDir.z) || 1;
      const hx = this.scratchDir.x / hLen;
      const hz = this.scratchDir.z / hLen;
      const dist = clamp(5.2, minDist, maxDist);
      rawX = playerPos.x + hx * dist;
      rawZ = playerPos.z + hz * dist;
    }

    const rawY = getTerrainHeight(rawX, rawZ);
    const snap = computePlacementSnap(
      type,
      { x: rawX, y: rawY, z: rawZ },
      this.previewYaw,
      this.structures,
      getTerrainHeight,
    );

    const recipe = getBuildingRecipe(type);
    const affordable = inventory.hasCost(recipe.cost);

    this.lastPlacement = {
      ...snap,
      affordable,
    };

    previewGroup.visible = true;
    previewGroup.position.set(snap.x, snap.y, snap.z);
    previewGroup.rotation.y = snap.yaw;
    this.setPreviewTint(previewGroup, snap.valid && affordable);
  }

  tryPlace(inventory: Inventory): { placed: boolean; type?: BuildingType; reason?: string } {
    if (!this.active || !this.lastPlacement) {
      return { placed: false, reason: 'Build mode is not active.' };
    }

    const type = this.getSelectedType();
    const { x, y, z, yaw, valid, reason } = this.lastPlacement;

    if (!valid) {
      return { placed: false, type, reason: reason ?? 'Cannot place structure here.' };
    }

    const recipe = getBuildingRecipe(type);
    if (!inventory.hasCost(recipe.cost)) {
      return { placed: false, type, reason: 'Missing required materials.' };
    }

    inventory.consumeCost(recipe.cost);

    const id = `struct_${this.nextId++}`;
    const data: PlacedStructure = { id, type, x, y, z, yaw };
    this.structures.push(data);

    const root = new THREE.Group();
    root.position.set(x, y, z);
    root.rotation.y = yaw;
    const targets: THREE.Object3D[] = [];

    if (type === 'campfire' || type === 'standing_torch') {
      if (type === 'campfire') {
        this.campfires.addCampfire(id, x, y, z);
      } else {
        this.campfires.addStandingTorch(id, x, y, z);
      }

      const hitGeo = type === 'campfire' ? this.campfireHitGeo : this.torchHitGeo;
      const hitMesh = new THREE.Mesh(hitGeo, this.hitMat);
      hitMesh.position.y = type === 'campfire' ? 0.48 : 1.12;
      hitMesh.userData.structureId = id;
      root.add(hitMesh);
      this.scene.add(root);
      targets.push(hitMesh);
      this.raycastTargets.push(hitMesh);
    } else {
      const built = this.createStructureGroup(type, false);
      root.add(built);
      this.scene.add(root);

      built.traverse((child) => {
        child.userData.structureId = id;
        if (child instanceof THREE.Mesh) {
          targets.push(child);
          this.raycastTargets.push(child);
        }
      });
    }

    this.entries.set(id, { data, root, targets });
    this.audio.playBuild();

    return { placed: true, type };
  }

  tryDemolish(
    camera: THREE.PerspectiveCamera,
    inventory: Inventory,
  ): { demolished: boolean; refundText?: string } {
    if (this.raycastTargets.length === 0) {
      return { demolished: false };
    }

    this.raycaster.setFromCamera(this.scratchCenter, camera);
    this.raycaster.far = 9.0;
    const hits = this.raycaster.intersectObjects(this.raycastTargets, false);
    if (hits.length === 0) {
      return { demolished: false };
    }

    let targetId: string | null = null;
    for (const hit of hits) {
      let cur: THREE.Object3D | null = hit.object;
      while (cur) {
        if (typeof cur.userData?.structureId === 'string') {
          targetId = cur.userData.structureId;
          break;
        }
        cur = cur.parent;
      }
      if (targetId) break;
    }

    if (!targetId) {
      return { demolished: false };
    }

    const entry = this.entries.get(targetId);
    if (!entry) {
      return { demolished: false };
    }

    // Remove visual meshes & raycast targets
    this.scene.remove(entry.root);
    for (const t of entry.targets) {
      const idx = this.raycastTargets.indexOf(t);
      if (idx !== -1) {
        this.raycastTargets.splice(idx, 1);
      }
    }

    if (entry.data.type === 'campfire' || entry.data.type === 'standing_torch') {
      this.campfires.removeById(entry.data.id);
    }

    const structIdx = this.structures.findIndex((s) => s.id === targetId);
    if (structIdx !== -1) {
      this.structures.splice(structIdx, 1);
    }
    this.entries.delete(targetId);

    // Refund 50% (rounded up, at least 1 if cost >= 2) of palm_log / palm_frond / stone
    const recipe = getBuildingRecipe(entry.data.type);
    const refundableIds: readonly ItemId[] = ['palm_log', 'palm_frond', 'stone'];
    const refundParts: string[] = [];

    for (const itemId of refundableIds) {
      const costQty = recipe.cost[itemId];
      if (costQty === undefined || costQty <= 0) continue;
      const refundQty = costQty >= 2 ? Math.max(1, Math.ceil(costQty * 0.5)) : 0;
      if (refundQty > 0) {
        inventory.addItem(itemId, refundQty);
        refundParts.push(`+${refundQty} ${ITEM_DEFS[itemId].shortName}`);
      }
    }

    this.audio.playBuild();

    return {
      demolished: true,
      refundText: refundParts.length > 0 ? refundParts.join(', ') : undefined,
    };
  }

  getShelterFactor(playerPos: THREE.Vector3): number {
    return computeShelterFactor(playerPos, this.structures);
  }

  getFloorHeight(x: number, z: number, footY: number): number {
    return getWalkableFloorHeight(x, z, footY, this.structures) ?? -Infinity;
  }

  getWallColliders(): WallCollider[] {
    const colliders: WallCollider[] = [];

    for (const s of this.structures) {
      if (s.type === 'wall') {
        colliders.push({
          cx: s.x,
          cz: s.z,
          halfW: 1.6,
          halfD: 0.18,
          yaw: s.yaw,
        });
      } else if (s.type === 'doorway') {
        // Two side-post colliders leaving a clean 1.25m center archway
        const left = localToWorldXZ(-1.1125, 0, s.yaw);
        const right = localToWorldXZ(1.1125, 0, s.yaw);
        colliders.push(
          {
            cx: s.x + left.wx,
            cz: s.z + left.wz,
            halfW: 0.4875,
            halfD: 0.18,
            yaw: s.yaw,
          },
          {
            cx: s.x + right.wx,
            cz: s.z + right.wz,
            halfW: 0.4875,
            halfD: 0.18,
            yaw: s.yaw,
          },
        );
      } else if (s.type === 'fence') {
        colliders.push({
          cx: s.x,
          cz: s.z,
          halfW: 1.6,
          halfD: 0.16,
          yaw: s.yaw,
        });
      } else if (s.type === 'leanto') {
        // Keep side/rear thatch solid while leaving front (+Z) open to enter
        const leftSide = localToWorldXZ(-1.42, 0, s.yaw);
        const rightSide = localToWorldXZ(1.42, 0, s.yaw);
        const backWall = localToWorldXZ(0, -1.18, s.yaw);
        colliders.push(
          {
            cx: s.x + leftSide.wx,
            cz: s.z + leftSide.wz,
            halfW: 0.12,
            halfD: 1.2,
            yaw: s.yaw,
          },
          {
            cx: s.x + rightSide.wx,
            cz: s.z + rightSide.wz,
            halfW: 0.12,
            halfD: 1.2,
            yaw: s.yaw,
          },
          {
            cx: s.x + backWall.wx,
            cz: s.z + backWall.wz,
            halfW: 1.42,
            halfD: 0.12,
            yaw: s.yaw,
          },
        );
      }
    }

    return colliders;
  }

  getStructureCount(): number {
    return this.structures.length;
  }

  reset(): void {
    for (const entry of this.entries.values()) {
      this.scene.remove(entry.root);
      if (entry.data.type === 'campfire' || entry.data.type === 'standing_torch') {
        this.campfires.removeById(entry.data.id);
      }
    }
    this.entries.clear();
    this.structures.length = 0;
    this.raycastTargets.length = 0;
    this.lastPlacement = null;
    this.previewYaw = 0;
    this.nextId = 1;
    this.setActive(false);
  }

  dispose(): void {
    this.reset();
    for (const g of this.previewGroups.values()) {
      this.scene.remove(g);
    }
    this.previewGroups.clear();
    this.currentPreviewGroup = null;

    for (const d of this.disposables) {
      d.dispose();
    }
    this.disposables.length = 0;
  }
}
