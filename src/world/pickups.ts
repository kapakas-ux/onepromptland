import * as THREE from 'three';
import { getTerrainBiome, getTerrainHeight, isInFreshSpring, isNearFreshSpring } from '../core/islandMath';
import { ITEM_DEFS } from '../core/inventory';
import { clamp, mulberry32 } from '../core/noise';
import { TextureBundle } from '../graphics/textures';
import { ItemId } from '../types';

interface ActivePickup {
  id: number;
  itemId: ItemId;
  quantity: number;
  group: THREE.Group;
  hitbox: THREE.Mesh;
  vy: number;
  grounded: boolean;
  restOffsetY: number;
  seedPhase: number;
}

const GRAVITY = 19.6;

export class PickupManager {
  public readonly raycastTargets: THREE.Object3D[] = [];

  private readonly scene: THREE.Scene;
  private readonly textures: TextureBundle;
  private readonly pickups = new Map<number, ActivePickup>();
  private nextId = 1;

  // Shared geometries & materials
  private readonly hitboxGeo: THREE.SphereGeometry;
  private readonly hitboxMat: THREE.MeshBasicMaterial;
  private readonly stoneGeo: THREE.DodecahedronGeometry;
  private readonly stoneMat: THREE.MeshStandardMaterial;
  private readonly coconutGeo: THREE.SphereGeometry;
  private readonly coconutMat: THREE.MeshStandardMaterial;
  private readonly coconutCapGeo: THREE.SphereGeometry;
  private readonly coconutCapMat: THREE.MeshStandardMaterial;
  private readonly logGeo: THREE.CylinderGeometry;
  private readonly logBarkMat: THREE.MeshStandardMaterial;
  private readonly logWoodMat: THREE.MeshStandardMaterial;
  private readonly frondGeo: THREE.PlaneGeometry;
  private readonly frondMat: THREE.MeshStandardMaterial;
  private readonly meatGeo: THREE.CylinderGeometry;
  private readonly chickenBodyGeo: THREE.SphereGeometry;
  private readonly chickenLegGeo: THREE.CylinderGeometry;
  private readonly rawBeefMat: THREE.MeshStandardMaterial;
  private readonly cookedBeefMat: THREE.MeshStandardMaterial;
  private readonly rawPorkMat: THREE.MeshStandardMaterial;
  private readonly cookedPorkMat: THREE.MeshStandardMaterial;
  private readonly rawChickenMat: THREE.MeshStandardMaterial;
  private readonly cookedChickenMat: THREE.MeshStandardMaterial;
  private readonly mushroomStemGeo: THREE.CylinderGeometry;
  private readonly mushroomStemMat: THREE.MeshStandardMaterial;
  private readonly mushroomCapGeo: THREE.SphereGeometry;
  private readonly mushroomRedMat: THREE.MeshStandardMaterial;
  private readonly mushroomBlueMat: THREE.MeshStandardMaterial;
  private readonly fallbackToolGeo: THREE.BoxGeometry;
  private readonly fallbackToolMat: THREE.MeshStandardMaterial;

  constructor(scene: THREE.Scene, textures: TextureBundle) {
    this.scene = scene;
    this.textures = textures;

    this.hitboxGeo = new THREE.SphereGeometry(0.45, 8, 6);
    this.hitboxMat = new THREE.MeshBasicMaterial({
      transparent: true,
      opacity: 0,
      depthWrite: false,
      colorWrite: false,
    });

    // Irregular faceted island stone
    this.stoneGeo = new THREE.DodecahedronGeometry(0.18, 1);
    this.perturbStoneGeometry(this.stoneGeo);
    this.stoneMat = new THREE.MeshStandardMaterial({
      map: this.textures.rock,
      bumpMap: this.textures.rockBump,
      bumpScale: 0.03,
      roughness: 0.88,
      metalness: 0.04,
    });

    // Coconut husk
    this.coconutGeo = new THREE.SphereGeometry(0.145, 14, 12);
    this.coconutGeo.scale(1.0, 1.18, 0.96);
    this.coconutMat = new THREE.MeshStandardMaterial({
      color: 0x5c3a21,
      bumpMap: this.textures.palmBarkBump,
      bumpScale: 0.02,
      roughness: 0.9,
      metalness: 0.02,
    });
    this.coconutCapGeo = new THREE.SphereGeometry(0.055, 8, 6);
    this.coconutCapGeo.scale(1.2, 0.5, 1.2);
    this.coconutCapMat = new THREE.MeshStandardMaterial({
      color: 0x4b5c2c,
      roughness: 0.85,
    });

    // Palm log (bark barrel + wood cut ends)
    this.logGeo = new THREE.CylinderGeometry(0.125, 0.135, 0.72, 12);
    this.logGeo.rotateZ(Math.PI * 0.5);
    this.logBarkMat = new THREE.MeshStandardMaterial({
      map: this.textures.palmBark,
      bumpMap: this.textures.palmBarkBump,
      bumpScale: 0.04,
      roughness: 0.92,
      metalness: 0.02,
    });
    this.logWoodMat = new THREE.MeshStandardMaterial({
      map: this.textures.palmWood,
      roughness: 0.82,
      metalness: 0.02,
    });

    // Arched palm frond pickup
    this.frondGeo = new THREE.PlaneGeometry(0.58, 0.98, 4, 8);
    this.archFrondGeometry(this.frondGeo);
    this.frondMat = new THREE.MeshStandardMaterial({
      map: this.textures.palmFrond,
      alphaTest: 0.35,
      side: THREE.DoubleSide,
      roughness: 0.72,
      metalness: 0.02,
    });

    // Meat cuts
    this.meatGeo = new THREE.CylinderGeometry(0.16, 0.17, 0.075, 9);
    this.meatGeo.scale(1.25, 1.0, 0.88);
    this.chickenBodyGeo = new THREE.SphereGeometry(0.11, 10, 8);
    this.chickenBodyGeo.scale(1.3, 0.85, 0.9);
    this.chickenLegGeo = new THREE.CylinderGeometry(0.025, 0.045, 0.16, 7);
    this.chickenLegGeo.rotateZ(Math.PI * 0.45);

    this.rawBeefMat = new THREE.MeshStandardMaterial({ color: 0x9b2c2c, roughness: 0.55 });
    this.cookedBeefMat = new THREE.MeshStandardMaterial({ color: 0x56311d, roughness: 0.72 });
    this.rawPorkMat = new THREE.MeshStandardMaterial({ color: 0xd88383, roughness: 0.58 });
    this.cookedPorkMat = new THREE.MeshStandardMaterial({ color: 0x9c5a2b, roughness: 0.7 });
    this.rawChickenMat = new THREE.MeshStandardMaterial({ color: 0xe6b9a8, roughness: 0.6 });
    this.cookedChickenMat = new THREE.MeshStandardMaterial({ color: 0xb8702e, roughness: 0.68 });

    // Mushroom fallback pickups
    this.mushroomStemGeo = new THREE.CylinderGeometry(0.025, 0.032, 0.14, 8);
    this.mushroomStemMat = new THREE.MeshStandardMaterial({ color: 0xf1e8d6, roughness: 0.8 });
    this.mushroomCapGeo = new THREE.SphereGeometry(0.095, 12, 8, 0, Math.PI * 2, 0, Math.PI * 0.56);
    this.mushroomRedMat = new THREE.MeshStandardMaterial({
      map: this.textures.mushroomRed,
      roughness: 0.6,
    });
    this.mushroomBlueMat = new THREE.MeshStandardMaterial({
      map: this.textures.mushroomBlue,
      emissive: 0x1e5cff,
      emissiveMap: this.textures.mushroomBlue,
      emissiveIntensity: 0.45,
      roughness: 0.52,
    });

    this.fallbackToolGeo = new THREE.BoxGeometry(0.32, 0.08, 0.12);
    this.fallbackToolMat = new THREE.MeshStandardMaterial({
      map: this.textures.palmWood,
      roughness: 0.8,
    });
  }

  public seedInitialResources(): void {
    const rand = mulberry32(104729);

    // 1. ~28 beach & spring-bank stones
    let stonesPlaced = 0;
    let attempts = 0;
    while (stonesPlaced < 28 && attempts < 700) {
      attempts++;
      // Bias ~10 stones near spring rim/banks and rest along beach/rocky terrain
      let x: number;
      let z: number;
      if (stonesPlaced < 10) {
        const ang = rand() * Math.PI * 2;
        const rad = 5.6 + rand() * 5.2;
        x = -12 + Math.cos(ang) * rad;
        z = -9 + Math.sin(ang) * rad;
      } else {
        const ang = rand() * Math.PI * 2;
        const rad = 14 + rand() * 44;
        x = Math.cos(ang) * rad;
        z = Math.sin(ang) * rad;
      }

      const h = getTerrainHeight(x, z);
      if (h <= 0.25 || isInFreshSpring(x, z)) continue;

      const biome = getTerrainBiome(x, z);
      if (stonesPlaced >= 10 && biome === 'grass' && rand() < 0.65) continue;

      this.spawnGrounded(
        'stone',
        x,
        h,
        z,
        1,
        rand() * Math.PI * 2,
        0.82 + rand() * 0.45,
      );
      stonesPlaced++;
    }

    // 2. ~10 fallen coconuts near palm-friendly beach edges & grassy borders
    let coconutsPlaced = 0;
    attempts = 0;
    while (coconutsPlaced < 10 && attempts < 500) {
      attempts++;
      const ang = rand() * Math.PI * 2;
      const rad = 20 + rand() * 34;
      const x = Math.cos(ang) * rad;
      const z = Math.sin(ang) * rad;
      const h = getTerrainHeight(x, z);
      if (h <= 0.55 || h > 3.6 || isInFreshSpring(x, z) || isNearFreshSpring(x, z, 1.5)) continue;

      this.spawnGrounded(
        'coconut',
        x,
        h,
        z,
        1,
        rand() * Math.PI * 2,
        0.92 + rand() * 0.2,
      );
      coconutsPlaced++;
    }

    // 3. ~8 washed-up driftwood palm_log & palm_frond along dry shore
    let driftwoodPlaced = 0;
    attempts = 0;
    while (driftwoodPlaced < 8 && attempts < 600) {
      attempts++;
      const ang = rand() * Math.PI * 2;
      const rad = 42 + rand() * 20;
      const x = Math.cos(ang) * rad;
      const z = Math.sin(ang) * rad;
      const h = getTerrainHeight(x, z);
      if (h <= 0.25 || h > 1.55 || isInFreshSpring(x, z)) continue;

      const itemId: ItemId = driftwoodPlaced % 2 === 0 ? 'palm_log' : 'palm_frond';
      this.spawnGrounded(
        itemId,
        x,
        h,
        z,
        1,
        rand() * Math.PI * 2,
        0.9 + rand() * 0.25,
      );
      driftwoodPlaced++;
    }
  }

  public spawnItem(itemId: ItemId, x: number, y: number, z: number, qty = 1): void {
    const quantity = Math.max(1, Math.floor(qty));
    const groundY = getTerrainHeight(x, z);
    const restOffset = this.getRestOffsetY(itemId);
    const startY = Math.max(y, groundY + restOffset);
    const isAirborne = startY > groundY + restOffset + 0.04;

    const pickup = this.createPickupInstance(
      itemId,
      x,
      startY,
      z,
      quantity,
      Math.random() * Math.PI * 2,
      1.0,
      !isAirborne,
      isAirborne ? 1.4 + Math.random() * 1.4 : 0,
    );

    this.pickups.set(pickup.id, pickup);
  }

  public collectByMesh(obj: THREE.Object3D): { itemId: ItemId; quantity: number } | null {
    const pickup = this.findPickupFromObject(obj);
    if (!pickup) return null;

    const result = {
      itemId: pickup.itemId,
      quantity: pickup.quantity,
    };

    this.removePickup(pickup);
    return result;
  }

  public getPromptForMesh(obj: THREE.Object3D): { key: string; label: string } | null {
    const pickup = this.findPickupFromObject(obj);
    if (!pickup) return null;

    const def = ITEM_DEFS[pickup.itemId];
    const label =
      pickup.quantity > 1
        ? `Pick up ${def.name} (x${pickup.quantity})`
        : `Pick up ${def.name}`;

    return { key: 'E', label };
  }

  public update(dt: number, time: number): void {
    const clampedDt = Math.min(dt, 0.05);
    if (clampedDt <= 0) return;

    for (const pickup of this.pickups.values()) {
      if (!pickup.grounded) {
        pickup.vy -= GRAVITY * clampedDt;
        pickup.group.position.y += pickup.vy * clampedDt;

        const targetY =
          getTerrainHeight(pickup.group.position.x, pickup.group.position.z) + pickup.restOffsetY;

        if (pickup.group.position.y <= targetY) {
          pickup.group.position.y = targetY;
          if (Math.abs(pickup.vy) > 2.2) {
            pickup.vy = -pickup.vy * 0.24;
          } else {
            pickup.vy = 0;
            pickup.grounded = true;
          }
        } else {
          pickup.group.rotation.y += clampedDt * 1.6;
        }
      } else if (pickup.itemId === 'mushroom_blue') {
        // Gentle shimmer pulse for dropped bluecaps
        const pulse = 0.42 + Math.sin(time * 2.6 + pickup.seedPhase) * 0.14;
        this.mushroomBlueMat.emissiveIntensity = pulse;
      }
    }
  }

  public reset(): void {
    this.clearAllPickups();
    this.seedInitialResources();
  }

  public dispose(): void {
    this.clearAllPickups();

    this.hitboxGeo.dispose();
    this.hitboxMat.dispose();
    this.stoneGeo.dispose();
    this.stoneMat.dispose();
    this.coconutGeo.dispose();
    this.coconutMat.dispose();
    this.coconutCapGeo.dispose();
    this.coconutCapMat.dispose();
    this.logGeo.dispose();
    this.logBarkMat.dispose();
    this.logWoodMat.dispose();
    this.frondGeo.dispose();
    this.frondMat.dispose();
    this.meatGeo.dispose();
    this.chickenBodyGeo.dispose();
    this.chickenLegGeo.dispose();
    this.rawBeefMat.dispose();
    this.cookedBeefMat.dispose();
    this.rawPorkMat.dispose();
    this.cookedPorkMat.dispose();
    this.rawChickenMat.dispose();
    this.cookedChickenMat.dispose();
    this.mushroomStemGeo.dispose();
    this.mushroomStemMat.dispose();
    this.mushroomCapGeo.dispose();
    this.mushroomRedMat.dispose();
    this.mushroomBlueMat.dispose();
    this.fallbackToolGeo.dispose();
    this.fallbackToolMat.dispose();
  }

  private spawnGrounded(
    itemId: ItemId,
    x: number,
    terrainY: number,
    z: number,
    qty: number,
    yaw: number,
    scale: number,
  ): void {
    const restOffset = this.getRestOffsetY(itemId) * scale;
    const pickup = this.createPickupInstance(
      itemId,
      x,
      terrainY + restOffset,
      z,
      qty,
      yaw,
      scale,
      true,
      0,
    );
    this.pickups.set(pickup.id, pickup);
  }

  private createPickupInstance(
    itemId: ItemId,
    x: number,
    y: number,
    z: number,
    quantity: number,
    yaw: number,
    scale: number,
    grounded: boolean,
    vy: number,
  ): ActivePickup {
    const id = this.nextId++;
    const group = new THREE.Group();
    group.position.set(x, y, z);
    group.rotation.y = yaw;
    group.scale.setScalar(scale);
    group.userData.pickupId = id;

    const visual = this.buildVisualForItem(itemId);
    group.add(visual);

    const hitbox = new THREE.Mesh(this.hitboxGeo, this.hitboxMat);
    hitbox.position.set(0, 0.14, 0);
    hitbox.userData.pickupId = id;
    group.add(hitbox);

    this.scene.add(group);
    this.raycastTargets.push(hitbox);

    return {
      id,
      itemId,
      quantity,
      group,
      hitbox,
      vy,
      grounded,
      restOffsetY: this.getRestOffsetY(itemId) * scale,
      seedPhase: id * 1.37,
    };
  }

  private buildVisualForItem(itemId: ItemId): THREE.Object3D {
    switch (itemId) {
      case 'stone': {
        const mesh = new THREE.Mesh(this.stoneGeo, this.stoneMat);
        mesh.scale.set(1.15, 0.72, 0.95);
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        return mesh;
      }

      case 'coconut': {
        const container = new THREE.Group();
        const body = new THREE.Mesh(this.coconutGeo, this.coconutMat);
        body.rotation.z = 0.28;
        body.castShadow = true;
        body.receiveShadow = true;
        container.add(body);

        const cap = new THREE.Mesh(this.coconutCapGeo, this.coconutCapMat);
        cap.position.set(-0.04, 0.145, 0);
        cap.rotation.z = 0.28;
        container.add(cap);
        return container;
      }

      case 'palm_log': {
        const mesh = new THREE.Mesh(this.logGeo, [
          this.logBarkMat,
          this.logWoodMat,
          this.logWoodMat,
        ]);
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        return mesh;
      }

      case 'palm_frond': {
        const mesh = new THREE.Mesh(this.frondGeo, this.frondMat);
        mesh.rotation.x = -Math.PI * 0.48;
        mesh.position.y = 0.04;
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        return mesh;
      }

      case 'raw_beef':
      case 'cooked_beef': {
        const mat = itemId === 'raw_beef' ? this.rawBeefMat : this.cookedBeefMat;
        const mesh = new THREE.Mesh(this.meatGeo, mat);
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        return mesh;
      }

      case 'raw_pork':
      case 'cooked_pork': {
        const mat = itemId === 'raw_pork' ? this.rawPorkMat : this.cookedPorkMat;
        const mesh = new THREE.Mesh(this.meatGeo, mat);
        mesh.scale.set(0.92, 0.95, 0.92);
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        return mesh;
      }

      case 'raw_chicken':
      case 'cooked_chicken': {
        const mat = itemId === 'raw_chicken' ? this.rawChickenMat : this.cookedChickenMat;
        const container = new THREE.Group();
        const body = new THREE.Mesh(this.chickenBodyGeo, mat);
        body.castShadow = true;
        body.receiveShadow = true;
        container.add(body);

        const leg = new THREE.Mesh(this.chickenLegGeo, mat);
        leg.position.set(0.11, 0.02, 0.05);
        leg.castShadow = true;
        container.add(leg);
        return container;
      }

      case 'mushroom_red':
      case 'mushroom_blue': {
        const container = new THREE.Group();
        const stem = new THREE.Mesh(this.mushroomStemGeo, this.mushroomStemMat);
        stem.position.y = 0.07;
        stem.castShadow = true;
        container.add(stem);

        const cap = new THREE.Mesh(
          this.mushroomCapGeo,
          itemId === 'mushroom_red' ? this.mushroomRedMat : this.mushroomBlueMat,
        );
        cap.position.y = 0.13;
        cap.castShadow = true;
        container.add(cap);
        return container;
      }

      default: {
        const mesh = new THREE.Mesh(this.fallbackToolGeo, this.fallbackToolMat);
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        return mesh;
      }
    }
  }

  private getRestOffsetY(itemId: ItemId): number {
    switch (itemId) {
      case 'stone':
        return 0.09;
      case 'coconut':
        return 0.13;
      case 'palm_log':
        return 0.12;
      case 'palm_frond':
        return 0.03;
      case 'raw_beef':
      case 'cooked_beef':
      case 'raw_pork':
      case 'cooked_pork':
        return 0.04;
      case 'raw_chicken':
      case 'cooked_chicken':
        return 0.085;
      case 'mushroom_red':
      case 'mushroom_blue':
        return 0.0;
      default:
        return 0.05;
    }
  }

  private findPickupFromObject(obj: THREE.Object3D): ActivePickup | null {
    let curr: THREE.Object3D | null = obj;
    while (curr) {
      const id = curr.userData?.pickupId as number | undefined;
      if (id !== undefined) {
        return this.pickups.get(id) ?? null;
      }
      curr = curr.parent;
    }
    return null;
  }

  private removePickup(pickup: ActivePickup): void {
    this.pickups.delete(pickup.id);
    this.scene.remove(pickup.group);
    const idx = this.raycastTargets.indexOf(pickup.hitbox);
    if (idx !== -1) {
      this.raycastTargets.splice(idx, 1);
    }
  }

  private clearAllPickups(): void {
    for (const pickup of this.pickups.values()) {
      this.scene.remove(pickup.group);
    }
    this.pickups.clear();
    this.raycastTargets.length = 0;
  }

  private perturbStoneGeometry(geo: THREE.BufferGeometry): void {
    const pos = geo.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      const vx = pos.getX(i);
      const vy = pos.getY(i);
      const vz = pos.getZ(i);
      const n =
        Math.sin(vx * 18.7 + vy * 11.3) * 0.14 +
        Math.cos(vz * 15.1 - vx * 9.2) * 0.12;
      const scale = clamp(1 + n, 0.76, 1.24);
      pos.setXYZ(i, vx * scale, vy * scale, vz * scale);
    }
    geo.computeVertexNormals();
  }

  private archFrondGeometry(geo: THREE.PlaneGeometry): void {
    const pos = geo.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i);
      const y = pos.getY(i); // -0.49 to +0.49
      const t = (y + 0.49) / 0.98;
      const archZ = Math.sin(t * Math.PI) * 0.08 - t * t * 0.04;
      const vFold = -Math.abs(x) * 0.14;
      pos.setZ(i, archZ + vFold);
    }
    geo.computeVertexNormals();
  }
}
