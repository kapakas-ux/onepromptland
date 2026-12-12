import * as THREE from 'three';
import { clamp, lerp } from '../core/noise';
import type { ItemId } from '../types';
import type { TextureBundle } from './textures';

export class FirstPersonViewmodel {
  private readonly camera: THREE.PerspectiveCamera;
  private readonly rootGroup = new THREE.Group();
  private readonly swayGroup = new THREE.Group();
  private readonly animGroup = new THREE.Group();

  private readonly itemGroups = new Map<ItemId, THREE.Group>();
  private readonly disposables: Array<{ dispose(): void }> = [];

  private currentItem: ItemId | null = null;
  private displayedItem: ItemId | null = null;
  private equipTransition = 1.0;

  private swingTimer = 0;
  private readonly swingDuration = 0.34;

  private consumeTimer = 0;
  private readonly consumeDuration = 0.56;

  private bobPhase = 0;
  private bobBlend = 0;
  private swayX = 0;
  private swayY = 0;

  private torchFlameOuter: THREE.Mesh | null = null;
  private torchFlameInner: THREE.Mesh | null = null;
  private torchLight: THREE.PointLight | null = null;

  constructor(camera: THREE.PerspectiveCamera, textures: TextureBundle) {
    this.camera = camera;

    // Positioned in lower-right foreground safely beyond camera.near = 0.08
    this.rootGroup.position.set(0.27, -0.24, -0.46);
    this.rootGroup.add(this.swayGroup);
    this.swayGroup.add(this.animGroup);
    this.camera.add(this.rootGroup);

    this.buildAllItems(textures);
  }

  private track<T extends { dispose(): void }>(obj: T): T {
    this.disposables.push(obj);
    return obj;
  }

  private registerItem(id: ItemId, group: THREE.Group): void {
    group.visible = false;
    this.animGroup.add(group);
    this.itemGroups.set(id, group);
  }

  private buildAllItems(textures: TextureBundle): void {
    const woodMat = this.track(
      new THREE.MeshStandardMaterial({
        map: textures.palmWood,
        roughness: 0.78,
        metalness: 0.05,
      }),
    );
    const barkMat = this.track(
      new THREE.MeshStandardMaterial({
        map: textures.palmBark,
        bumpMap: textures.palmBarkBump,
        bumpScale: 0.02,
        roughness: 0.88,
        metalness: 0.02,
      }),
    );
    const stoneMat = this.track(
      new THREE.MeshStandardMaterial({
        map: textures.rock,
        bumpMap: textures.rockBump,
        bumpScale: 0.03,
        roughness: 0.82,
        metalness: 0.06,
      }),
    );
    const cordMat = this.track(
      new THREE.MeshStandardMaterial({
        color: 0x8b6c46,
        roughness: 0.92,
      }),
    );
    const steelMat = this.track(
      new THREE.MeshStandardMaterial({
        color: 0xaab4be,
        roughness: 0.3,
        metalness: 0.82,
      }),
    );
    const edgeMat = this.track(
      new THREE.MeshStandardMaterial({
        color: 0xd9e2eb,
        roughness: 0.2,
        metalness: 0.9,
      }),
    );

    // 1. Hatchet
    {
      const g = new THREE.Group();
      const handleGeo = this.track(new THREE.CylinderGeometry(0.015, 0.021, 0.36, 12));
      const handle = new THREE.Mesh(handleGeo, woodMat);
      handle.position.set(0, -0.02, 0);
      handle.rotation.x = 0.06;
      g.add(handle);

      const collarGeo = this.track(new THREE.CylinderGeometry(0.022, 0.022, 0.038, 12));
      const collar = new THREE.Mesh(collarGeo, cordMat);
      collar.position.set(0, 0.11, -0.008);
      g.add(collar);

      const headGeo = this.track(new THREE.BoxGeometry(0.026, 0.068, 0.11));
      const head = new THREE.Mesh(headGeo, steelMat);
      head.position.set(0, 0.135, -0.038);
      g.add(head);

      const bladeGeo = this.track(new THREE.ConeGeometry(0.042, 0.055, 4));
      bladeGeo.rotateY(Math.PI / 4);
      bladeGeo.rotateX(-Math.PI / 2);
      bladeGeo.scale(0.35, 1.15, 1.0);
      const blade = new THREE.Mesh(bladeGeo, edgeMat);
      blade.position.set(0, 0.135, -0.105);
      g.add(blade);

      g.rotation.set(-0.22, -0.25, 0.14);
      this.registerItem('hatchet', g);
    }

    // 2. Hammer
    {
      const g = new THREE.Group();
      const handleGeo = this.track(new THREE.CylinderGeometry(0.016, 0.022, 0.35, 12));
      const handle = new THREE.Mesh(handleGeo, woodMat);
      handle.position.set(0, -0.02, 0);
      g.add(handle);

      const headGeo = this.track(new THREE.CylinderGeometry(0.042, 0.046, 0.14, 9));
      headGeo.rotateX(Math.PI / 2);
      const head = new THREE.Mesh(headGeo, stoneMat);
      head.position.set(0, 0.13, -0.01);
      g.add(head);

      const wrapGeo = this.track(new THREE.TorusGeometry(0.036, 0.008, 8, 16));
      const wrap1 = new THREE.Mesh(wrapGeo, cordMat);
      wrap1.position.set(0, 0.125, -0.01);
      wrap1.rotation.y = Math.PI / 4;
      g.add(wrap1);

      const wrap2 = new THREE.Mesh(wrapGeo, cordMat);
      wrap2.position.set(0, 0.125, -0.01);
      wrap2.rotation.y = -Math.PI / 4;
      g.add(wrap2);

      g.rotation.set(-0.2, -0.22, 0.12);
      this.registerItem('hammer', g);
    }

    // 3. Torch (with animated flame + flickering PointLight)
    {
      const g = new THREE.Group();
      const stickGeo = this.track(new THREE.CylinderGeometry(0.017, 0.022, 0.36, 12));
      const stick = new THREE.Mesh(stickGeo, barkMat);
      stick.position.set(0, -0.02, 0);
      g.add(stick);

      const wrapGeo = this.track(new THREE.CylinderGeometry(0.026, 0.021, 0.09, 12));
      const wrapMat = this.track(
        new THREE.MeshStandardMaterial({
          color: 0x5c3c22,
          roughness: 0.95,
        }),
      );
      const wrap = new THREE.Mesh(wrapGeo, wrapMat);
      wrap.position.set(0, 0.15, 0);
      g.add(wrap);

      const emberGeo = this.track(new THREE.SphereGeometry(0.025, 12, 10));
      const emberMat = this.track(
        new THREE.MeshStandardMaterial({
          color: 0x3b180a,
          emissive: new THREE.Color(0xff5a12),
          emissiveIntensity: 1.5,
          roughness: 0.85,
        }),
      );
      const ember = new THREE.Mesh(emberGeo, emberMat);
      ember.position.set(0, 0.195, 0);
      g.add(ember);

      const outerFlameGeo = this.track(new THREE.ConeGeometry(0.032, 0.11, 12));
      outerFlameGeo.translate(0, 0.045, 0);
      const outerFlameMat = this.track(
        new THREE.MeshBasicMaterial({
          color: 0xff7b1c,
          transparent: true,
          opacity: 0.88,
          depthWrite: false,
        }),
      );
      this.torchFlameOuter = new THREE.Mesh(outerFlameGeo, outerFlameMat);
      this.torchFlameOuter.position.set(0, 0.19, 0);
      g.add(this.torchFlameOuter);

      const innerFlameGeo = this.track(new THREE.ConeGeometry(0.017, 0.068, 10));
      innerFlameGeo.translate(0, 0.03, 0);
      const innerFlameMat = this.track(
        new THREE.MeshBasicMaterial({
          color: 0xfff2a8,
          transparent: true,
          opacity: 0.95,
          depthWrite: false,
        }),
      );
      this.torchFlameInner = new THREE.Mesh(innerFlameGeo, innerFlameMat);
      this.torchFlameInner.position.set(0, 0.195, 0);
      g.add(this.torchFlameInner);

      this.torchLight = new THREE.PointLight(0xff923e, 0, 18, 1.45);
      this.torchLight.position.set(0, 0.25, -0.02);
      this.torchLight.visible = false;
      g.add(this.torchLight);

      g.rotation.set(-0.24, -0.18, 0.12);
      this.registerItem('torch', g);
    }

    // 4. Coconut
    {
      const g = new THREE.Group();
      const cocoGeo = this.track(new THREE.SphereGeometry(0.068, 18, 14));
      cocoGeo.scale(0.95, 1.08, 0.95);
      const cocoMat = this.track(
        new THREE.MeshStandardMaterial({
          color: 0x624026,
          bumpMap: textures.palmBarkBump,
          bumpScale: 0.025,
          roughness: 0.88,
        }),
      );
      const coco = new THREE.Mesh(cocoGeo, cocoMat);
      g.add(coco);

      const eyeGeo = this.track(new THREE.SphereGeometry(0.009, 8, 8));
      const eyeMat = this.track(new THREE.MeshStandardMaterial({ color: 0x2a180c, roughness: 0.9 }));
      for (const [ex, ez] of [
        [-0.016, -0.01],
        [0.016, -0.01],
        [0, 0.018],
      ] as const) {
        const eye = new THREE.Mesh(eyeGeo, eyeMat);
        eye.position.set(ex, 0.064, ez);
        g.add(eye);
      }

      g.position.set(-0.02, 0.02, 0.02);
      this.registerItem('coconut', g);
    }

    // 5. Red & Blue Mushrooms
    const buildMushroom = (id: 'mushroom_red' | 'mushroom_blue', tex: THREE.Texture, glow: number) => {
      const g = new THREE.Group();
      const stemGeo = this.track(new THREE.CylinderGeometry(0.012, 0.017, 0.095, 12));
      const stemMat = this.track(
        new THREE.MeshStandardMaterial({
          color: id === 'mushroom_blue' ? 0xc8d8ff : 0xf4ecdc,
          roughness: 0.72,
        }),
      );
      const stem = new THREE.Mesh(stemGeo, stemMat);
      stem.position.set(0, -0.015, 0);
      g.add(stem);

      const capGeo = this.track(new THREE.SphereGeometry(0.056, 20, 12, 0, Math.PI * 2, 0, Math.PI * 0.56));
      capGeo.scale(1.08, 0.72, 1.08);
      const capMat = this.track(
        new THREE.MeshStandardMaterial({
          map: tex,
          roughness: 0.45,
          emissive: new THREE.Color(glow),
          emissiveIntensity: glow > 0 ? 0.5 : 0,
        }),
      );
      const cap = new THREE.Mesh(capGeo, capMat);
      cap.position.set(0, 0.024, 0);
      g.add(cap);

      g.rotation.set(-0.22, 0.2, 0.14);
      g.position.set(-0.02, 0.02, 0.02);
      this.registerItem(id, g);
    };
    buildMushroom('mushroom_red', textures.mushroomRed, 0);
    buildMushroom('mushroom_blue', textures.mushroomBlue, 0x2455d6);

    // 6. Meat cuts (Beef, Pork, Chicken — raw & cooked)
    const buildSteak = (id: ItemId, colorHex: number, fatHex: number, roughness: number) => {
      const g = new THREE.Group();
      const meatGeo = this.track(new THREE.CylinderGeometry(0.062, 0.066, 0.026, 12));
      meatGeo.scale(1.22, 1.0, 0.82);
      const meatMat = this.track(
        new THREE.MeshStandardMaterial({ color: colorHex, roughness, metalness: 0.04 }),
      );
      const meat = new THREE.Mesh(meatGeo, meatMat);
      g.add(meat);

      const rimGeo = this.track(new THREE.BoxGeometry(0.095, 0.016, 0.018));
      const rimMat = this.track(new THREE.MeshStandardMaterial({ color: fatHex, roughness: 0.6 }));
      const rim = new THREE.Mesh(rimGeo, rimMat);
      rim.position.set(0.01, 0.004, 0.028);
      g.add(rim);

      g.rotation.set(0.45, -0.3, 0.22);
      g.position.set(-0.02, 0.01, 0.02);
      this.registerItem(id, g);
    };
    buildSteak('raw_beef', 0x9c2828, 0xf2d9d4, 0.42);
    buildSteak('cooked_beef', 0x5d3018, 0xc2935c, 0.56);
    buildSteak('raw_pork', 0xd67c7e, 0xf7e3df, 0.44);
    buildSteak('cooked_pork', 0x8f532c, 0xd8b17a, 0.54);

    const buildDrumstick = (id: ItemId, colorHex: number, roughness: number) => {
      const g = new THREE.Group();
      const meatGeo = this.track(new THREE.SphereGeometry(0.046, 14, 12));
      meatGeo.scale(1.32, 0.85, 0.88);
      const meatMat = this.track(new THREE.MeshStandardMaterial({ color: colorHex, roughness }));
      const meat = new THREE.Mesh(meatGeo, meatMat);
      meat.position.set(0, 0.01, -0.02);
      g.add(meat);

      const boneGeo = this.track(new THREE.CylinderGeometry(0.009, 0.012, 0.075, 8));
      boneGeo.rotateX(Math.PI / 2);
      const boneMat = this.track(new THREE.MeshStandardMaterial({ color: 0xeee6d5, roughness: 0.65 }));
      const bone = new THREE.Mesh(boneGeo, boneMat);
      bone.position.set(0, 0.008, 0.045);
      g.add(bone);

      g.rotation.set(-0.18, -0.35, 0.16);
      g.position.set(-0.02, 0.01, 0.02);
      this.registerItem(id, g);
    };
    buildDrumstick('raw_chicken', 0xe2b3a3, 0.45);
    buildDrumstick('cooked_chicken', 0xb36429, 0.52);

    // 7. Palm Log
    {
      const g = new THREE.Group();
      const logGeo = this.track(new THREE.CylinderGeometry(0.045, 0.052, 0.24, 12));
      logGeo.rotateX(Math.PI / 2);
      const log = new THREE.Mesh(logGeo, barkMat);
      g.add(log);

      const capGeo = this.track(new THREE.CircleGeometry(0.045, 12));
      const frontCap = new THREE.Mesh(capGeo, woodMat);
      frontCap.position.z = 0.121;
      g.add(frontCap);

      const backCap = new THREE.Mesh(capGeo, woodMat);
      backCap.rotation.y = Math.PI;
      backCap.position.z = -0.121;
      g.add(backCap);

      g.rotation.set(-0.18, -0.35, 0.14);
      g.position.set(-0.02, 0, 0.02);
      this.registerItem('palm_log', g);
    }

    // 8. Palm Frond
    {
      const g = new THREE.Group();
      const frondGeo = this.track(new THREE.PlaneGeometry(0.22, 0.34, 4, 8));
      const pos = frondGeo.getAttribute('position') as THREE.BufferAttribute;
      for (let i = 0; i < pos.count; i++) {
        const y = pos.getY(i);
        const x = pos.getX(i);
        const t = (y + 0.17) / 0.34;
        const arch = Math.sin(t * Math.PI * 0.85) * 0.04 - Math.abs(x) * 0.18;
        pos.setZ(i, arch);
      }
      pos.needsUpdate = true;
      frondGeo.computeVertexNormals();

      const frondMat = this.track(
        new THREE.MeshStandardMaterial({
          map: textures.palmFrond,
          alphaTest: 0.4,
          side: THREE.DoubleSide,
          roughness: 0.75,
        }),
      );
      const frond = new THREE.Mesh(frondGeo, frondMat);
      g.add(frond);
      g.rotation.set(-0.55, -0.25, 0.2);
      g.position.set(-0.02, 0.02, 0.02);
      this.registerItem('palm_frond', g);
    }

    // 9. Stone
    {
      const g = new THREE.Group();
      const rockGeo = this.track(new THREE.DodecahedronGeometry(0.062, 1));
      const pos = rockGeo.getAttribute('position') as THREE.BufferAttribute;
      for (let i = 0; i < pos.count; i++) {
        const x = pos.getX(i);
        const y = pos.getY(i);
        const z = pos.getZ(i);
        const warp = 0.88 + 0.18 * Math.sin(x * 38.0 + y * 29.0) * Math.cos(z * 34.0);
        pos.setXYZ(i, x * warp * 1.12, y * warp * 0.82, z * warp);
      }
      pos.needsUpdate = true;
      rockGeo.computeVertexNormals();
      const stone = new THREE.Mesh(rockGeo, stoneMat);
      g.add(stone);

      g.rotation.set(0.2, 0.4, -0.15);
      g.position.set(-0.02, 0.01, 0.02);
      this.registerItem('stone', g);
    }
  }

  setHeldItem(itemId: ItemId | null): void {
    if (this.currentItem === itemId) return;
    this.currentItem = itemId;
    this.equipTransition = 0;
  }

  triggerSwing(): void {
    this.swingTimer = this.swingDuration;
  }

  triggerConsume(): void {
    this.consumeTimer = this.consumeDuration;
  }

  isTorchLit(): boolean {
    return this.currentItem === 'torch';
  }

  update(
    dt: number,
    time: number,
    moveSpeed: number,
    isGrounded: boolean,
    lookDeltaX: number,
    lookDeltaY: number,
    tripIntensity: number,
  ): void {
    const safeDt = clamp(dt, 0, 0.1);
    const trip = clamp(tripIntensity, 0, 1);

    // Smooth equip drop/swap/raise
    if (this.equipTransition < 1) {
      this.equipTransition = Math.min(1, this.equipTransition + safeDt * 7.5);
    }

    if (this.displayedItem !== this.currentItem) {
      if (this.equipTransition >= 0.4 || this.displayedItem === null) {
        if (this.displayedItem !== null) {
          const prev = this.itemGroups.get(this.displayedItem);
          if (prev) prev.visible = false;
        }
        this.displayedItem = this.currentItem;
        if (this.displayedItem !== null) {
          const next = this.itemGroups.get(this.displayedItem);
          if (next) next.visible = true;
        }
      }
    }

    const equipDrop = Math.sin((1 - this.equipTransition) * Math.PI) * 0.16;

    // Walking bob
    const speedFactor = isGrounded ? clamp(moveSpeed / 5.5, 0, 1.35) : 0;
    this.bobBlend = lerp(this.bobBlend, speedFactor, 1 - Math.exp(-safeDt * 10));
    if (this.bobBlend > 0.01) {
      this.bobPhase += safeDt * (6.8 + speedFactor * 3.2);
    }
    const bobX = Math.sin(this.bobPhase) * 0.014 * this.bobBlend;
    const bobY = (Math.cos(this.bobPhase * 2) * 0.5 - 0.5) * 0.016 * this.bobBlend;

    // Idle breathing + psychedelic dreamy float
    const idleY = Math.sin(time * 2.1) * 0.004;
    const tripFloatX = Math.sin(time * 1.4) * 0.018 * trip;
    const tripFloatY = Math.cos(time * 1.85) * 0.015 * trip;
    const tripRotZ = Math.sin(time * 1.15) * 0.08 * trip;

    // Mouse look inertia sway
    const targetSwayX = clamp(-lookDeltaX * 0.0018, -0.045, 0.045);
    const targetSwayY = clamp(lookDeltaY * 0.0018, -0.045, 0.045);
    const swayLerp = 1 - Math.exp(-safeDt * 12);
    this.swayX = lerp(this.swayX, targetSwayX, swayLerp);
    this.swayY = lerp(this.swayY, targetSwayY, swayLerp);

    this.swayGroup.position.set(
      bobX + this.swayX + tripFloatX,
      bobY + idleY + this.swayY + tripFloatY - equipDrop,
      0,
    );
    this.swayGroup.rotation.set(this.swayY * 1.5, -this.swayX * 1.5, tripRotZ);

    // Swing animation
    let animX = 0;
    let animY = 0;
    let animZ = 0;
    let rotX = 0;
    let rotY = 0;
    let rotZ = 0;

    if (this.swingTimer > 0) {
      this.swingTimer = Math.max(0, this.swingTimer - safeDt);
      const p = 1 - this.swingTimer / this.swingDuration;
      // Quick anticipation (0..0.2), forceful chop (0.2..0.5), smooth recovery (0.5..1.0)
      if (p < 0.2) {
        const t = p / 0.2;
        rotX += t * 0.35;
        rotZ -= t * 0.22;
        animY += t * 0.04;
      } else if (p < 0.5) {
        const t = (p - 0.2) / 0.3;
        const strike = Math.sin(t * Math.PI * 0.5);
        rotX += lerp(0.35, -0.95, strike);
        rotY += strike * 0.38;
        rotZ += lerp(-0.22, 0.42, strike);
        animX -= strike * 0.08;
        animY -= strike * 0.06;
        animZ -= strike * 0.09;
      } else {
        const t = (p - 0.5) / 0.5;
        const ease = 1 - Math.pow(1 - t, 2);
        rotX += lerp(-0.95, 0, ease);
        rotY += lerp(0.38, 0, ease);
        rotZ += lerp(0.42, 0, ease);
        animX += lerp(-0.08, 0, ease);
        animY += lerp(-0.06, 0, ease);
        animZ += lerp(-0.09, 0, ease);
      }
    }

    // Raise-to-mouth consume animation
    if (this.consumeTimer > 0) {
      this.consumeTimer = Math.max(0, this.consumeTimer - safeDt);
      const p = 1 - this.consumeTimer / this.consumeDuration;
      const lift = Math.sin(p * Math.PI);
      const chew = Math.sin(p * Math.PI * 5.0) * 0.014 * lift;
      animX -= lift * 0.16;
      animY += lift * 0.11 + chew;
      animZ += lift * 0.08;
      rotX += lift * 0.38 + chew * 4.0;
      rotY += lift * 0.42;
    }

    this.animGroup.position.set(animX, animY, animZ);
    this.animGroup.rotation.set(rotX, rotY, rotZ);

    // Torch flame flicker & PointLight update
    const torchLit = this.displayedItem === 'torch';
    if (this.torchLight && this.torchFlameOuter && this.torchFlameInner) {
      this.torchLight.visible = torchLit;
      if (torchLit) {
        const flicker =
          0.86 +
          0.14 * Math.sin(time * 13.7) * Math.cos(time * 21.3) +
          0.08 * Math.sin(time * 31.1);
        this.torchLight.intensity = 2.6 * flicker;
        this.torchFlameOuter.scale.set(
          0.92 + 0.12 * Math.sin(time * 16.2),
          0.85 + 0.28 * flicker,
          0.92 + 0.12 * Math.cos(time * 14.5),
        );
        this.torchFlameOuter.rotation.z = Math.sin(time * 11.4) * 0.12;
        this.torchFlameInner.scale.setScalar(0.88 + 0.2 * flicker);
      } else {
        this.torchLight.intensity = 0;
      }
    }
  }

  dispose(): void {
    this.camera.remove(this.rootGroup);
    for (const item of this.disposables) {
      item.dispose();
    }
    this.disposables.length = 0;
    this.itemGroups.clear();
  }
}
