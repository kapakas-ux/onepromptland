import './style.css';
import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';

import { SoundEngine } from './audio/soundEngine';
import { getBuildingRecipe } from './core/buildingMath';
import { HOTBAR_SIZE, ITEM_DEFS, Inventory } from './core/inventory';
import { isNearFreshSpring, isNearOceanWater } from './core/islandMath';
import { clamp } from './core/noise';
import {
  applyConsumableEffect,
  createInitialVitals,
  drinkFreshWater,
  drinkSaltWater,
  stepSurvival,
} from './core/survival';
import { createHallucinationPass } from './graphics/hallucinationPass';
import { OceanWater } from './graphics/ocean';
import { IslandSky } from './graphics/sky';
import { IslandTerrain } from './graphics/terrain';
import { createTextureBundle } from './graphics/textures';
import { FirstPersonViewmodel } from './graphics/viewmodel';
import type { GameStats, ItemId, MilestonesState, VitalsState } from './types';
import {
  enterFullscreen,
  isFullscreenActive,
  isFullscreenSupported,
  isStandalonePWA,
  onFullscreenChange,
  toggleFullscreen,
} from './ui/fullscreen';
import { GameHUD } from './ui/hud';
import { TouchControls } from './ui/touchControls';
import { BuildingSystem } from './world/buildingSystem';
import { CampfireManager } from './world/campfire';
import { MushroomManager } from './world/mushrooms';
import { PalmTreeManager } from './world/palmTrees';
import { PickupManager } from './world/pickups';
import { CircleCollider, PlayerController } from './world/player';
import { WildlifeManager } from './world/wildlife';

type GameMode = 'start' | 'playing' | 'pause' | 'death';

function createInitialStats(): GameStats {
  return {
    daysSurvived: 1,
    treesFelled: 0,
    structuresBuilt: 0,
    firesLit: 0,
    mushroomsEaten: 0,
    animalsHunted: 0,
  };
}

function createInitialMilestones(): MilestonesState {
  return {
    gatheredMaterials: false,
    drankFreshWater: false,
    builtCampfire: false,
    builtShelter: false,
    survivedNight: false,
  };
}

function main(): void {
  const canvasEl = document.getElementById('game-canvas');
  if (!(canvasEl instanceof HTMLCanvasElement)) {
    throw new Error('Missing #game-canvas element');
  }
  const canvas = canvasEl;

  const touchControlsEl = document.getElementById('touch-controls');
  if (!(touchControlsEl instanceof HTMLElement)) {
    throw new Error('Missing #touch-controls element');
  }

  const isCoarsePointer = window.matchMedia?.('(pointer: coarse)').matches ?? false;
  const hasTouch = 'ontouchstart' in window || (navigator.maxTouchPoints ?? 0) > 0;
  const isSmallViewport = Math.min(window.innerWidth, window.innerHeight) <= 900;
  const isIosDevice =
    /iPhone|iPad|iPod/i.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && (navigator.maxTouchPoints ?? 0) > 1);
  let touchMode = isCoarsePointer || (hasTouch && isSmallViewport);
  const mobileQuality = touchMode;

  const getViewportSize = (): { width: number; height: number } => ({
    width: Math.max(1, Math.round(window.visualViewport?.width || window.innerWidth)),
    height: Math.max(1, Math.round(window.visualViewport?.height || window.innerHeight)),
  });

  const getTargetPixelRatio = (): number =>
    mobileQuality
      ? Math.min(window.devicePixelRatio || 1, 1.5)
      : Math.min(window.devicePixelRatio || 1, 2);

  const { width: initialWidth, height: initialHeight } = getViewportSize();
  const initialPixelRatio = getTargetPixelRatio();

  // 1. Renderer, Scene, Camera & Post-Processing Pipeline
  const renderer = new THREE.WebGLRenderer({
    canvas,
    antialias: true,
    powerPreference: 'high-performance',
  });
  renderer.setPixelRatio(initialPixelRatio);
  renderer.setSize(initialWidth, initialHeight, false);
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.0;
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(68, initialWidth / initialHeight, 0.08, 600);
  scene.add(camera);

  const useSafeRenderTarget = mobileQuality || !renderer.capabilities.isWebGL2;
  const renderTarget = new THREE.WebGLRenderTarget(
    initialWidth,
    initialHeight,
    useSafeRenderTarget
      ? { type: THREE.UnsignedByteType, samples: 0 }
      : { type: THREE.HalfFloatType, samples: 4 },
  );
  const composer = new EffectComposer(renderer, renderTarget);
  composer.setPixelRatio(initialPixelRatio);
  composer.setSize(initialWidth, initialHeight);

  const renderPass = new RenderPass(scene, camera);
  const bloomPass = new UnrealBloomPass(
    new THREE.Vector2(initialWidth, initialHeight),
    0.25,
    0.4,
    0.92,
  );
  const outputPass = new OutputPass();
  const hallucination = createHallucinationPass();

  composer.addPass(renderPass);
  composer.addPass(bloomPass);
  composer.addPass(outputPass);
  composer.addPass(hallucination.pass);

  // 2. World & Subsystem Initialization
  const textures = createTextureBundle(renderer.capabilities.getMaxAnisotropy(), mobileQuality);
  const audio = new SoundEngine();
  const sky = new IslandSky(scene, mobileQuality);
  const ocean = new OceanWater(scene);
  const terrain = new IslandTerrain(scene, textures, mobileQuality);
  const pickups = new PickupManager(scene, textures);
  pickups.seedInitialResources();

  const palmTrees = new PalmTreeManager(scene, textures, pickups, audio);
  const mushrooms = new MushroomManager(scene, textures);
  const wildlife = new WildlifeManager(scene, textures, pickups, audio);
  const campfires = new CampfireManager(scene, textures, audio);
  const building = new BuildingSystem(scene, textures, campfires, audio);
  const player = new PlayerController(camera, canvas, audio);
  player.setTouchMode(touchMode);
  const viewmodel = new FirstPersonViewmodel(camera, textures);
  const inventory = new Inventory();

  // Game State
  let mode: GameMode = 'start';
  let vitals: VitalsState = createInitialVitals();
  let stats: GameStats = createInitialStats();
  let milestones: MilestonesState = createInitialMilestones();

  let attackCooldown = 0;
  let consumeCooldown = 0;
  let boundaryToastCooldown = 0;
  let prevHealth = vitals.health;
  let hurtPassPulse = 0;
  let isFirstStart = true;
  let lastPromptTriggersPrimary = false;

  // Preallocated scratch objects (zero per-frame heap churn in main loop)
  const raycaster = new THREE.Raycaster();
  const screenCenter = new THREE.Vector2(0, 0);
  const scratchForward = new THREE.Vector3();
  const scratchCircles: CircleCollider[] = [];
  const scratchCirclePool: CircleCollider[] = [];
  const scratchChopTargets: THREE.Object3D[] = [];
  const scratchInteractTargets: THREE.Object3D[] = [];
  const playerColliders = {
    circles: scratchCircles,
    walls: building.getWallColliders(),
    getFloorHeight: (x: number, z: number, footY: number): number =>
      building.getFloorHeight(x, z, footY),
  };

  function syncHeldItem(): void {
    if (mode !== 'playing') {
      viewmodel.setHeldItem(null);
      return;
    }
    const sel = inventory.getSelectedItem();
    viewmodel.setHeldItem(sel.itemId && sel.quantity > 0 ? sel.itemId : null);
  }

  function selectHotbarSlot(index: number): void {
    inventory.selectSlot(index);
    const shouldBuild = index === 1 || inventory.getSelectedItem().itemId === 'hammer';
    if (building.isActive() !== shouldBuild) {
      building.setActive(shouldBuild);
    }
    syncHeldItem();
  }

  function toggleBuildMode(): void {
    const next = !building.isActive();
    building.setActive(next);
    if (next && inventory.getSlots()[1]?.itemId === 'hammer') {
      inventory.selectSlot(1);
    } else if (!next && inventory.getSelectedIndex() === 1) {
      inventory.selectSlot(0);
    }
    syncHeldItem();
  }

  function demolishTargetedStructure(): void {
    if (!building.isActive()) return;
    const res = building.tryDemolish(camera, inventory);
    if (res.demolished) {
      hud.pushToast(
        res.refundText ? `Demolished (${res.refundText})` : 'Structure demolished.',
      );
      syncHeldItem();
    }
  }

  function syncTouchControlsVisibility(): void {
    const active = touchMode && mode === 'playing' && !hud.isCraftDrawerOpen();
    touchControls.setEnabled(active);
    touchControls.setVisible(active);
    if (!active) {
      touchControls.resetInput();
    }
  }

  function syncFullscreenUI(): void {
    hud.setFullscreenState(
      isFullscreenActive(),
      isStandalonePWA(),
      touchMode && !isFullscreenSupported() && isIosDevice,
    );
  }

  function enableTouchMode(): void {
    if (touchMode) return;
    touchMode = true;
    player.setTouchMode(true);
    hud.setTouchMode(true);
    syncTouchControlsVisibility();
    syncFullscreenUI();
  }

  function pauseGame(): void {
    if (mode !== 'playing') return;
    mode = 'pause';
    hud.setCraftDrawerOpen(false);
    hud.setScreen('pause');
    hud.setInteractPrompt(null, null, false);
    player.setEnabled(false);
    if (!touchMode) {
      player.unlock();
    }
    syncTouchControlsVisibility();
  }

  function checkDeath(): boolean {
    if (vitals.alive || mode === 'death') return !vitals.alive;
    mode = 'death';
    player.setEnabled(false);
    if (!touchMode) {
      player.unlock();
    }
    syncTouchControlsVisibility();
    viewmodel.setHeldItem(null);
    hud.setInteractPrompt(null, null, false);
    hud.showDeath(vitals.causeOfDeath ?? 'Lost on the island', stats);
    return true;
  }

  function openCraftDrawer(): void {
    if (mode !== 'playing') return;
    hud.setCraftDrawerOpen(true);
    hud.updateCraftRecipes(inventory);
    hud.setInteractPrompt(null, null, false);
    player.setEnabled(false);
    if (!touchMode) {
      player.unlock();
    }
    syncTouchControlsVisibility();
  }

  function closeCraftDrawer(): void {
    hud.setCraftDrawerOpen(false);
    if (mode === 'playing') {
      player.setEnabled(true);
      if (!touchMode) {
        player.lock();
      }
    }
    syncTouchControlsVisibility();
  }

  function resetGameWorld(): void {
    vitals = createInitialVitals();
    inventory.reset();
    stats = createInitialStats();
    milestones = createInitialMilestones();
    attackCooldown = 0;
    consumeCooldown = 0;
    boundaryToastCooldown = 0;
    prevHealth = vitals.health;
    hurtPassPulse = 0;
    lastPromptTriggersPrimary = false;

    player.resetToSpawn();
    pickups.reset();
    palmTrees.reset();
    mushrooms.reset();
    wildlife.reset();
    building.reset();
    campfires.reset();
    building.setActive(false);
    hud.setCraftDrawerOpen(false);
    hud.setInteractPrompt(null, null, false);
    syncTouchControlsVisibility();
  }

  function beginPlaying(): void {
    mode = 'playing';
    hud.setScreen('playing');
    player.setEnabled(true);
    if (!touchMode) {
      player.lock();
    }
    syncTouchControlsVisibility();
    syncHeldItem();
    hud.updateHotbar(inventory.getSlots(), inventory.getSelectedIndex());
    hud.updateBuildStrip(building.isActive(), building.getSelectedType(), inventory);
    hud.updateVitals(vitals, false);
    hud.updateMilestones(milestones);
  }

  const hud = new GameHUD({
    onPlay: () => {
      audio.init();
      hud.setAudioMuted(audio.isMuted());
      if (touchMode && isFullscreenSupported() && !isFullscreenActive() && !isStandalonePWA()) {
        void enterFullscreen();
      }
      if (isFirstStart) {
        isFirstStart = false;
        player.resetToSpawn();
      } else {
        resetGameWorld();
      }
      beginPlaying();
      hud.pushToast(
        touchMode
          ? 'Washed ashore. Use the left stick to move, drag to look, and tap action buttons to survive.'
          : 'Washed ashore. Gather wood & stone, find fresh water, and build shelter.',
      );
    },
    onResume: () => {
      audio.init();
      hud.setAudioMuted(audio.isMuted());
      if (touchMode && isFullscreenSupported() && !isFullscreenActive() && !isStandalonePWA()) {
        void enterFullscreen();
      }
      mode = 'playing';
      hud.setScreen('playing');
      player.setEnabled(true);
      if (!touchMode) {
        player.lock();
      }
      syncTouchControlsVisibility();
      syncHeldItem();
    },
    onRestart: () => {
      audio.init();
      hud.setAudioMuted(audio.isMuted());
      isFirstStart = false;
      resetGameWorld();
      beginPlaying();
      hud.pushToast('Washed ashore anew. Survive the island!');
    },
    onToggleAudio: () => {
      audio.init();
      hud.setAudioMuted(audio.toggleMute());
    },
    onCraft: (recipeId: string) => {
      const res = inventory.craft(recipeId);
      if (res.crafted) {
        audio.playBuild();
        hud.pushToast(res.message);
        hud.updateCraftRecipes(inventory);
        hud.updateHotbar(inventory.getSlots(), inventory.getSelectedIndex());
        syncHeldItem();
      } else {
        hud.pushToast(res.message, 'warn');
      }
    },
    onCloseCraft: () => {
      closeCraftDrawer();
    },
    onSelectSlot: (idx) => {
      audio.init();
      if (mode === 'playing') selectHotbarSlot(idx);
    },
    onSelectBuildType: (type) => {
      audio.init();
      if (mode !== 'playing') return;
      building.selectType(type);
      if (!building.isActive()) {
        building.setActive(true);
        syncHeldItem();
      }
    },
    onInteractPromptTap: () => {
      audio.init();
      if (mode !== 'playing' || hud.isCraftDrawerOpen()) return;
      if (lastPromptTriggersPrimary) handlePrimaryAction();
      else handleInteractE();
    },
    onPause: () => pauseGame(),
    onToggleBuild: () => {
      audio.init();
      if (mode === 'playing' && !hud.isCraftDrawerOpen()) toggleBuildMode();
    },
    onToggleCraft: () => {
      audio.init();
      if (mode !== 'playing') return;
      if (hud.isCraftDrawerOpen()) closeCraftDrawer();
      else openCraftDrawer();
    },
    onTorch: () => {
      audio.init();
      if (mode === 'playing' && !hud.isCraftDrawerOpen()) handleTorchShortcut();
    },
    onToggleFullscreen: () => {
      void toggleFullscreen().then((status) => {
        syncFullscreenUI();
        if (status === 'unsupported') {
          hud.pushToast(
            'For fullscreen on iPhone: tap Share → Add to Home Screen (or AA → Hide Toolbar).',
          );
        }
      });
    },
  });
  hud.setTouchMode(touchMode);
  syncFullscreenUI();

  const touchControls = new TouchControls(touchControlsEl, canvas, {
    onMove: (forward, right, sprint) => player.setTouchMove(forward, right, sprint),
    onLook: (dx, dy) => player.addLookDelta(dx, dy),
    onJumpChange: (held) => player.setTouchJump(held),
    onPrimaryAction: () => {
      audio.init();
      handlePrimaryAction();
    },
    onInteract: () => {
      audio.init();
      handleInteractE();
    },
    onRoast: () => {
      audio.init();
      handleInteractF();
    },
    onRotateBuild: () => {
      if (building.isActive()) building.rotatePreview(1);
    },
    onDemolishBuild: () => {
      if (building.isActive()) demolishTargetedStructure();
    },
  });

  // Initial Title Screen setup
  player.setEnabled(false);
  viewmodel.setHeldItem(null);
  hud.setScreen('start');
  hud.setAudioMuted(audio.isMuted());
  hud.updateMilestones(milestones);
  syncTouchControlsVisibility();

  // Shared consumption helper for LMB (edible held) & F (fallback edible)
  function consumeItem(itemId: ItemId): boolean {
    if (consumeCooldown > 0 || !vitals.alive) return false;
    if (inventory.countItem(itemId) <= 0) return false;

    const res = applyConsumableEffect(vitals, itemId);
    if (!res.consumed) return false;

    inventory.removeItem(itemId, 1);
    vitals = res.state;
    consumeCooldown = 0.5;
    viewmodel.triggerConsume();

    if (itemId === 'coconut') {
      audio.playDrink();
    } else {
      audio.playEat();
    }

    if (res.isTrip) {
      audio.playHallucinationOnset();
      stats.mushroomsEaten++;
      hud.pushToast(res.message, 'trip');
    } else if (res.isWarn) {
      hud.pushToast(res.message, 'warn');
    } else {
      hud.pushToast(res.message);
    }

    syncHeldItem();
    checkDeath();
    return true;
  }

  function hasAnyCampfireFuel(): boolean {
    return inventory.countItem('palm_log') > 0 || inventory.countItem('palm_frond') > 0;
  }

  function findClosestHitIn(
    targets: readonly THREE.Object3D[],
    maxDist: number,
  ): THREE.Intersection | null {
    if (targets.length === 0) return null;
    raycaster.setFromCamera(screenCenter, camera);
    raycaster.near = 0.05;
    raycaster.far = maxDist;
    const hits = raycaster.intersectObjects(targets as THREE.Object3D[], false);
    return hits.length > 0 ? hits[0] : null;
  }

  function handleInteractE(): void {
    // 1. Mushrooms (4.2m)
    const mushHit = findClosestHitIn(mushrooms.raycastTargets, 4.2);
    // 2. Ground pickups (4.2m)
    const pickupHit = findClosestHitIn(pickups.raycastTargets, 4.2);
    // 3. Campfires (4.6m)
    const fireHit = findClosestHitIn(campfires.raycastTargets, 4.6);

    const hasFuel = hasAnyCampfireFuel();
    const hasRawMeat = inventory.getFirstRawMeat() !== null;
    const fireIsCampfire =
      fireHit !== null && campfires.getPromptForMesh(fireHit.object, hasFuel, hasRawMeat) !== null;

    // Pick whichever interactable is closest along the center ray
    const mushDist = mushHit ? mushHit.distance : Infinity;
    const pickupDist = pickupHit ? pickupHit.distance : Infinity;
    const fireDist = fireIsCampfire && fireHit ? fireHit.distance : Infinity;
    const minDist = Math.min(mushDist, pickupDist, fireDist);

    if (minDist < Infinity) {
      if (minDist === mushDist && mushHit) {
        const picked = mushrooms.pickByMesh(mushHit.object);
        if (picked) {
          inventory.addItem(picked, 1);
          audio.playPickup();
          hud.pushToast(`Picked ${ITEM_DEFS[picked].name}.`);
          syncHeldItem();
          return;
        }
      } else if (minDist === pickupDist && pickupHit) {
        const collected = pickups.collectByMesh(pickupHit.object);
        if (collected) {
          inventory.addItem(collected.itemId, collected.quantity);
          audio.playPickup();
          const qtyText = collected.quantity > 1 ? ` x${collected.quantity}` : '';
          hud.pushToast(`Picked up ${ITEM_DEFS[collected.itemId].name}${qtyText}.`);
          syncHeldItem();
          return;
        }
      } else if (fireIsCampfire && fireHit) {
        const fuelItem: ItemId | null =
          inventory.countItem('palm_log') > 0
            ? 'palm_log'
            : inventory.countItem('palm_frond') > 0
              ? 'palm_frond'
              : null;
        if (!fuelItem) {
          hud.pushToast('Need a Palm Log or Palm Frond to add fuel.', 'warn');
          return;
        }
        const fuelAmount = fuelItem === 'palm_log' ? 42 : 22;
        if (campfires.refuelByMesh(fireHit.object, fuelAmount)) {
          inventory.removeItem(fuelItem, 1);
          audio.playBuild();
          hud.pushToast(`Fueled campfire with ${ITEM_DEFS[fuelItem].name}.`);
          syncHeldItem();
        } else {
          hud.pushToast('Campfire fuel is already full.');
        }
        return;
      }
    }

    // 4. Freshwater spring
    const pos = player.getPosition();
    if (isNearFreshSpring(pos.x, pos.z)) {
      const res = drinkFreshWater(vitals);
      vitals = res.state;
      audio.playDrink();
      milestones.drankFreshWater = true;
      hud.pushToast(res.message);
      return;
    }

    // 5. Ocean seawater when looking down
    camera.getWorldDirection(scratchForward);
    if (isNearOceanWater(pos.x, pos.z) && scratchForward.y < -0.15) {
      const res = drinkSaltWater(vitals);
      vitals = res.state;
      audio.playDrink();
      hud.pushToast(res.message, 'warn');
      checkDeath();
    }
  }

  function handleInteractF(): void {
    // 1. Roast raw meat on campfire (4.6m)
    const fireHit = findClosestHitIn(campfires.raycastTargets, 4.6);
    if (fireHit) {
      const rawMeat = inventory.getFirstRawMeat();
      const isCampfire =
        campfires.getPromptForMesh(fireHit.object, hasAnyCampfireFuel(), rawMeat !== null) !== null;
      if (isCampfire) {
        if (!rawMeat) {
          hud.pushToast('No raw meat in inventory to roast.', 'warn');
          return;
        }
        if (campfires.startCookingByMesh(fireHit.object, rawMeat)) {
          inventory.removeItem(rawMeat, 1);
          hud.pushToast(`Roasting ${ITEM_DEFS[rawMeat].name} over the fire...`);
          syncHeldItem();
        } else {
          hud.pushToast('Campfire is busy or needs relighting.', 'warn');
        }
        return;
      }
    }

    // 2. Fallback: consume currently selected edible item
    const sel = inventory.getSelectedItem();
    if (sel.itemId && sel.quantity > 0 && ITEM_DEFS[sel.itemId].edible) {
      consumeItem(sel.itemId);
    }
  }

  function handleTorchShortcut(): void {
    const slots = inventory.getSlots();
    const existingIdx = slots.findIndex((s) => s.itemId === 'torch' && s.quantity > 0);
    if (existingIdx !== -1) {
      selectHotbarSlot(existingIdx);
      return;
    }

    const res = inventory.craft('torch');
    if (res.crafted) {
      audio.playBuild();
      hud.pushToast(res.message);
      hud.updateCraftRecipes(inventory);
      const updatedIdx = inventory
        .getSlots()
        .findIndex((s) => s.itemId === 'torch' && s.quantity > 0);
      if (updatedIdx !== -1) {
        selectHotbarSlot(updatedIdx);
      } else {
        syncHeldItem();
      }
    } else {
      hud.pushToast(res.message, 'warn');
    }
  }

  function handlePrimaryAction(): void {
    if (mode !== 'playing' || hud.isCraftDrawerOpen()) return;
    if (!touchMode && !player.isLocked()) {
      player.lock();
      return;
    }

    if (building.isActive()) {
      const res = building.tryPlace(inventory);
      if (res.placed && res.type) {
        stats.structuresBuilt++;
        if (res.type === 'campfire') {
          stats.firesLit++;
          milestones.builtCampfire = true;
        }
        if (res.type === 'leanto' || res.type === 'roof' || res.type === 'wall') {
          milestones.builtShelter = true;
        }
        hud.pushToast(`Built ${getBuildingRecipe(res.type).name}.`);
        syncHeldItem();
      } else {
        hud.pushToast(res.reason ?? 'Cannot place structure here.', 'warn');
      }
      return;
    }

    const sel = inventory.getSelectedItem();
    if (sel.itemId === 'hatchet') {
      if (attackCooldown > 0) return;
      attackCooldown = 0.42;
      viewmodel.triggerSwing();

      scratchChopTargets.length = 0;
      for (let i = 0; i < palmTrees.raycastTargets.length; i++) {
        scratchChopTargets.push(palmTrees.raycastTargets[i]);
      }
      for (let i = 0; i < wildlife.raycastTargets.length; i++) {
        scratchChopTargets.push(wildlife.raycastTargets[i]);
      }

      const hit = findClosestHitIn(scratchChopTargets, 3.8);
      if (hit) {
        const treeRes = palmTrees.hitTreeByMesh(hit.object, hit.point, player.getPosition());
        if (treeRes.hit) {
          if (treeRes.felled) {
            stats.treesFelled++;
            hud.pushToast('Palm tree felled! Collect the logs, fronds, and coconuts.');
          }
          return;
        }

        const animalRes = wildlife.hitAnimalByMesh(hit.object, player.getPosition());
        if (animalRes.hit && animalRes.killed) {
          stats.animalsHunted++;
          hud.pushToast('Wildlife hunted! Pick up the raw meat and roast it on a campfire.');
        }
      }
      return;
    }

    if (sel.itemId && sel.quantity > 0 && ITEM_DEFS[sel.itemId].edible) {
      consumeItem(sel.itemId);
    }
  }

  function getDefaultPrimaryLabel(): string {
    if (building.isActive()) return 'PLACE';
    const sel = inventory.getSelectedItem();
    if (sel.itemId && sel.quantity > 0) {
      if (sel.itemId === 'coconut') return 'DRINK';
      if (ITEM_DEFS[sel.itemId].edible) return 'EAT';
      if (sel.itemId === 'hatchet') return 'SWING';
    }
    return 'USE';
  }

  function updateInteractPrompt(): void {
    const defaultPrimaryLabel = getDefaultPrimaryLabel();

    if (mode !== 'playing' || hud.isCraftDrawerOpen() || building.isActive()) {
      lastPromptTriggersPrimary = false;
      hud.setInteractPrompt(null, null, false);
      touchControls.updateContext({
        buildMode: building.isActive(),
        primaryLabel: defaultPrimaryLabel,
        canInteract: false,
        interactLabel: 'USE',
        canRoast: false,
      });
      return;
    }

    scratchInteractTargets.length = 0;
    for (let i = 0; i < mushrooms.raycastTargets.length; i++) {
      scratchInteractTargets.push(mushrooms.raycastTargets[i]);
    }
    for (let i = 0; i < pickups.raycastTargets.length; i++) {
      scratchInteractTargets.push(pickups.raycastTargets[i]);
    }
    for (let i = 0; i < campfires.raycastTargets.length; i++) {
      scratchInteractTargets.push(campfires.raycastTargets[i]);
    }
    for (let i = 0; i < palmTrees.raycastTargets.length; i++) {
      scratchInteractTargets.push(palmTrees.raycastTargets[i]);
    }
    for (let i = 0; i < wildlife.raycastTargets.length; i++) {
      scratchInteractTargets.push(wildlife.raycastTargets[i]);
    }

    raycaster.setFromCamera(screenCenter, camera);
    raycaster.near = 0.05;
    raycaster.far = 4.6;
    const hits = raycaster.intersectObjects(scratchInteractTargets, false);

    const hasFuel = hasAnyCampfireFuel();
    const hasRawMeat = inventory.getFirstRawMeat() !== null;
    const holdingHatchet = inventory.getSelectedItem().itemId === 'hatchet';

    let promptKey: string | null = null;
    let promptLabel: string | null = null;
    let highlightCrosshair = false;
    let primaryTriggers = false;
    let primaryLabel = defaultPrimaryLabel;
    let canInteract = false;
    let interactLabel = 'USE';
    let canRoast = false;
    let matchedTarget = false;

    for (let i = 0; i < hits.length; i++) {
      const hit = hits[i];
      const dist = hit.distance;

      if (dist <= 4.2) {
        const mushPrompt = mushrooms.getPromptForMesh(hit.object);
        if (mushPrompt) {
          promptKey = mushPrompt.key;
          promptLabel = mushPrompt.label;
          highlightCrosshair = true;
          canInteract = true;
          interactLabel = 'PICK';
          matchedTarget = true;
          break;
        }
        const pickupPrompt = pickups.getPromptForMesh(hit.object);
        if (pickupPrompt) {
          promptKey = pickupPrompt.key;
          promptLabel = pickupPrompt.label;
          highlightCrosshair = true;
          canInteract = true;
          interactLabel = 'PICK';
          matchedTarget = true;
          break;
        }
      }

      if (dist <= 4.6) {
        const firePrompt = campfires.getPromptForMesh(hit.object, hasFuel, hasRawMeat);
        if (firePrompt) {
          promptKey = firePrompt.key;
          promptLabel = firePrompt.label;
          highlightCrosshair = true;
          canRoast = hasRawMeat && firePrompt.key === 'F';
          canInteract =
            firePrompt.label.includes('Add Fuel') ||
            firePrompt.label.includes('Relight') ||
            firePrompt.label.includes('Campfire Out');
          interactLabel = 'FUEL';
          matchedTarget = true;
          break;
        }
      }

      if (dist <= 3.8) {
        const treePrompt = palmTrees.getPromptForMesh(hit.object);
        if (treePrompt) {
          if (holdingHatchet) {
            promptKey = treePrompt.key;
            promptLabel = treePrompt.label;
            highlightCrosshair = true;
            primaryTriggers = true;
            primaryLabel = 'CHOP';
          } else {
            promptKey = '1';
            promptLabel = `${treePrompt.label} (Equip Hatchet)`;
          }
          matchedTarget = true;
          break;
        }

        const animalPrompt = wildlife.getPromptForMesh(hit.object);
        if (animalPrompt) {
          if (holdingHatchet) {
            promptKey = animalPrompt.key;
            promptLabel = animalPrompt.label;
            highlightCrosshair = true;
            primaryTriggers = true;
            primaryLabel = 'HUNT';
          } else {
            promptKey = '1';
            promptLabel = `${animalPrompt.label} (Equip Hatchet)`;
          }
          matchedTarget = true;
          break;
        }
      }
    }

    if (!matchedTarget) {
      const pos = player.getPosition();
      camera.getWorldDirection(scratchForward);
      const sel = inventory.getSelectedItem();

      if (isNearFreshSpring(pos.x, pos.z)) {
        promptKey = 'E';
        promptLabel = 'Drink Fresh Spring Water';
        highlightCrosshair = true;
        canInteract = true;
        interactLabel = 'DRINK';
      } else if (isNearOceanWater(pos.x, pos.z) && scratchForward.y < -0.15) {
        promptKey = 'E';
        promptLabel = 'Drink Seawater (Salty!)';
        canInteract = true;
        interactLabel = 'DRINK';
      } else if (sel.itemId && sel.quantity > 0 && ITEM_DEFS[sel.itemId].edible) {
        promptKey = 'LMB';
        promptLabel = `${sel.itemId === 'coconut' ? 'Drink' : 'Eat'} ${ITEM_DEFS[sel.itemId].name}`;
        primaryTriggers = true;
      }
    }

    lastPromptTriggersPrimary = primaryTriggers;
    hud.setInteractPrompt(promptKey, promptLabel, highlightCrosshair);
    touchControls.updateContext({
      buildMode: false,
      primaryLabel,
      canInteract,
      interactLabel,
      canRoast,
    });
  }

  function updateMilestonesState(): void {
    const hasWood = inventory.countItem('palm_log') + inventory.countItem('palm_frond') >= 1;
    const hasStone = inventory.countItem('stone') >= 1;
    if (hasWood && hasStone) {
      milestones.gatheredMaterials = true;
    }
    if (vitals.day >= 2) {
      milestones.survivedNight = true;
    }
    stats.daysSurvived = vitals.day;
  }

  // Event Listeners
  const onResize = (): void => {
    const { width: w, height: h } = getViewportSize();
    const pr = getTargetPixelRatio();

    camera.aspect = w / h;
    camera.updateProjectionMatrix();

    renderer.setPixelRatio(pr);
    renderer.setSize(w, h, false);

    composer.setPixelRatio(pr);
    composer.setSize(w, h);
    bloomPass.setSize(w, h);
  };

  const onPointerLockChange = (): void => {
    if (touchMode) return;
    if (mode === 'playing' && !hud.isCraftDrawerOpen() && !player.isLocked()) {
      pauseGame();
    }
  };

  const onCanvasClick = (): void => {
    if (touchMode) return;
    if (mode === 'playing' && !hud.isCraftDrawerOpen() && !player.isLocked()) {
      player.lock();
    }
  };

  const onMouseDown = (e: MouseEvent): void => {
    if (touchMode) return;
    if (mode !== 'playing' || hud.isCraftDrawerOpen()) return;
    if (e.target !== canvas) return;

    if (e.button === 0) {
      handlePrimaryAction();
    } else if (e.button === 2) {
      if (!player.isLocked()) return;
      demolishTargetedStructure();
    }
  };

  const onContextMenu = (e: MouseEvent): void => {
    if (mode === 'playing' || e.target === canvas) {
      e.preventDefault();
    }
  };

  const onWheel = (e: WheelEvent): void => {
    if (mode !== 'playing' || hud.isCraftDrawerOpen()) return;
    if (Math.abs(e.deltaY) < 1) return;

    const dir = e.deltaY > 0 ? 1 : -1;
    if (building.isActive()) {
      building.cycleType(dir);
    } else {
      const nextSlot = (inventory.getSelectedIndex() + dir + HOTBAR_SIZE) % HOTBAR_SIZE;
      selectHotbarSlot(nextSlot);
    }
  };

  const onKeyDown = (e: KeyboardEvent): void => {
    if (e.code === 'Tab' && mode === 'playing') {
      e.preventDefault();
    }
    if (e.repeat) return;

    if (e.code === 'KeyM' && (mode === 'playing' || mode === 'pause')) {
      audio.init();
      hud.setAudioMuted(audio.toggleMute());
      return;
    }

    if (mode !== 'playing') return;

    if (e.code === 'KeyC' || e.code === 'Tab') {
      if (hud.isCraftDrawerOpen()) {
        closeCraftDrawer();
      } else {
        openCraftDrawer();
      }
      return;
    }

    if (e.code === 'Escape' && hud.isCraftDrawerOpen()) {
      closeCraftDrawer();
      return;
    }

    if (hud.isCraftDrawerOpen()) return;

    // Hotbar 1-8
    if (e.code.startsWith('Digit')) {
      const num = Number(e.code.slice(5));
      if (num >= 1 && num <= HOTBAR_SIZE) {
        selectHotbarSlot(num - 1);
        return;
      }
    }

    if (e.code === 'KeyB') {
      toggleBuildMode();
      return;
    }

    if (building.isActive()) {
      if (e.code === 'KeyQ') {
        building.cycleType(-1);
        return;
      }
      if (e.code === 'KeyE') {
        building.cycleType(1);
        return;
      }
      if (e.code === 'KeyR') {
        building.rotatePreview(1);
        return;
      }
    } else if (e.code === 'KeyE') {
      handleInteractE();
      return;
    }

    if (e.code === 'KeyF') {
      handleInteractF();
      return;
    }

    if (e.code === 'KeyT') {
      handleTorchShortcut();
    }
  };

  window.addEventListener('resize', onResize);
  window.visualViewport?.addEventListener('resize', onResize);
  window.addEventListener('orientationchange', onResize);
  window.addEventListener('touchstart', enableTouchMode, { passive: true, once: true });
  onFullscreenChange(() => {
    syncFullscreenUI();
    onResize();
    window.setTimeout(onResize, 120);
  });
  document.addEventListener('pointerlockchange', onPointerLockChange);
  canvas.addEventListener('click', onCanvasClick);
  window.addEventListener('mousedown', onMouseDown);
  window.addEventListener('contextmenu', onContextMenu);
  window.addEventListener('wheel', onWheel, { passive: true });
  window.addEventListener('keydown', onKeyDown);

  // Main Animation Loop
  let lastTime = performance.now();
  let elapsedTime = 0;

  const animate = (now: number): void => {
    requestAnimationFrame(animate);

    const dt = Math.min(Math.max((now - lastTime) / 1000, 0), 0.05);
    lastTime = now;
    elapsedTime += dt;

    attackCooldown = Math.max(0, attackCooldown - dt);
    consumeCooldown = Math.max(0, consumeCooldown - dt);
    boundaryToastCooldown = Math.max(0, boundaryToastCooldown - dt);

    const tripIntensity = vitals.hallucination.intensity;

    if (mode === 'start') {
      // Live sunlit island diorama orbit
      const orbitAngle = elapsedTime * 0.085;
      camera.position.set(
        Math.cos(orbitAngle) * 54,
        17 + Math.sin(elapsedTime * 0.22) * 1.1,
        Math.sin(orbitAngle) * 54,
      );
      camera.lookAt(0, 3.5, 0);

      const warmthInfo = campfires.getWarmthAt(player.getPosition());
      const skyResult = sky.update(vitals.timeOfDay, 0, elapsedTime);
      ocean.update(elapsedTime, skyResult, 0);
      terrain.update(
        elapsedTime,
        skyResult,
        warmthInfo.nearestPos,
        warmthInfo.nearestIntensity,
        0,
      );
      palmTrees.update(dt, elapsedTime, 0);
      mushrooms.update(dt, elapsedTime, player.getPosition(), 0);
      wildlife.update(dt, elapsedTime, player.getPosition(), warmthInfo.activeFirePositions, 0);
      pickups.update(dt, elapsedTime);
      viewmodel.update(dt, elapsedTime, 0, true, 0, 0, 0);
      hallucination.update({
        time: elapsedTime,
        trip: 0,
        cold: 0,
        hurt: 0,
        underwater: 0,
      });

      composer.render();
      return;
    }

    if (mode === 'playing') {
      const playerPos = player.getPosition();
      const warmthInfo = campfires.getWarmthAt(playerPos);
      const shelterFactor = building.getShelterFactor(playerPos);

      // Build circle colliders (rocks + standing palms + active campfires) without allocations
      scratchCircles.length = 0;
      let poolIdx = 0;
      const pushCircle = (x: number, z: number, radius: number): void => {
        let c = scratchCirclePool[poolIdx];
        if (!c) {
          c = { x, z, radius };
          scratchCirclePool.push(c);
        } else {
          c.x = x;
          c.z = z;
          c.radius = radius;
        }
        scratchCircles.push(c);
        poolIdx++;
      };

      for (let i = 0; i < terrain.rockColliders.length; i++) {
        const rc = terrain.rockColliders[i];
        pushCircle(rc.x, rc.z, rc.radius);
      }
      const treeCols = palmTrees.getColliders();
      for (let i = 0; i < treeCols.length; i++) {
        const tc = treeCols[i];
        pushCircle(tc.x, tc.z, tc.radius);
      }
      for (let i = 0; i < warmthInfo.activeFirePositions.length; i++) {
        const fp = warmthInfo.activeFirePositions[i];
        pushCircle(fp.x, fp.z, 0.58);
      }

      playerColliders.walls = building.getWallColliders();

      const playerResult = player.update(dt, elapsedTime, playerColliders, tripIntensity);
      if (playerResult.hitBoundary && boundaryToastCooldown <= 0) {
        boundaryToastCooldown = 5.0;
        hud.pushToast('Strong ocean currents push you back toward the island.', 'warn');
      }

      vitals = stepSurvival(
        vitals,
        {
          isSprinting: playerResult.isSprinting,
          isInWater: playerResult.isInWater,
          fireWarmth: warmthInfo.warmth,
          shelterFactor,
          holdingLitTorch: viewmodel.isTorchLit(),
        },
        dt,
      );

      if (vitals.health < prevHealth - 0.1) {
        hurtPassPulse = Math.min(1, hurtPassPulse + 0.55);
      } else if (hurtPassPulse > 0) {
        hurtPassPulse = Math.max(0, hurtPassPulse - dt * 2.2);
      }
      prevHealth = vitals.health;

      const updatedTrip = vitals.hallucination.intensity;
      const skyResult = sky.update(vitals.timeOfDay, updatedTrip, elapsedTime);
      ocean.update(elapsedTime, skyResult, updatedTrip);
      terrain.update(
        elapsedTime,
        skyResult,
        warmthInfo.nearestPos,
        warmthInfo.nearestIntensity,
        updatedTrip,
      );
      palmTrees.update(dt, elapsedTime, updatedTrip);
      mushrooms.update(dt, elapsedTime, playerPos, updatedTrip);
      wildlife.update(dt, elapsedTime, playerPos, warmthInfo.activeFirePositions, updatedTrip);
      pickups.update(dt, elapsedTime);
      campfires.update(dt, elapsedTime, playerPos, (cookedItem: ItemId) => {
        inventory.addItem(cookedItem, 1);
        audio.playPickup();
        hud.pushToast(`Finished roasting ${ITEM_DEFS[cookedItem].name}!`);
        syncHeldItem();
      });

      building.updatePreview(camera, playerPos, inventory);
      viewmodel.update(
        dt,
        elapsedTime,
        playerResult.moveSpeed,
        playerResult.isGrounded,
        playerResult.lookDeltaX,
        playerResult.lookDeltaY,
        updatedTrip,
      );

      const radialDist = Math.hypot(playerPos.x, playerPos.z);
      const distToShore = playerResult.isInWater ? 0 : Math.max(0, 59.5 - radialDist);
      audio.updateAmbient({
        dt,
        distToShore,
        isNight: skyResult.isNightFactor,
        fireProximity: warmthInfo.warmth,
        tripIntensity: updatedTrip,
        underwater: playerResult.isUnderwater,
      });

      const coldLevel = vitals.warmth < 38 ? clamp((38 - vitals.warmth) / 38, 0, 1) : 0;
      const lowHealthHurt = vitals.health < 35 ? clamp((35 - vitals.health) / 35, 0, 1) * 0.72 : 0;
      hallucination.update({
        time: elapsedTime,
        trip: updatedTrip,
        cold: coldLevel,
        hurt: Math.max(hurtPassPulse, lowHealthHurt),
        underwater: playerResult.isUnderwater ? 1 : 0,
      });

      updateMilestonesState();
      hud.updateVitals(vitals, playerResult.isUnderwater);
      hud.updateHotbar(inventory.getSlots(), inventory.getSelectedIndex());
      hud.updateBuildStrip(building.isActive(), building.getSelectedType(), inventory);
      hud.updateMilestones(milestones);
      if (hud.isCraftDrawerOpen()) {
        hud.updateCraftRecipes(inventory);
      }
      updateInteractPrompt();

      checkDeath();
      composer.render();
      return;
    }

    // 'pause' or 'death': keep ocean waves & lighting subtly alive without advancing survival state
    const warmthInfo = campfires.getWarmthAt(player.getPosition());
    const skyResult = sky.update(vitals.timeOfDay, tripIntensity, elapsedTime);
    ocean.update(elapsedTime, skyResult, tripIntensity);
    terrain.update(
      elapsedTime,
      skyResult,
      warmthInfo.nearestPos,
      warmthInfo.nearestIntensity,
      tripIntensity,
    );
    composer.render();
  };

  requestAnimationFrame(animate);
}

main();
