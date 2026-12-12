import { BUILDING_ORDER, BUILDING_RECIPES } from '../core/buildingMath';
import { CRAFT_RECIPES, HOTBAR_SIZE, ITEM_DEFS, Inventory } from '../core/inventory';
import { clamp } from '../core/noise';
import { formatClock, getDayPhase } from '../core/survival';
import {
  BuildingType,
  GameStats,
  HallucinationState,
  InventorySlot,
  ItemCost,
  ItemId,
  MilestonesState,
  VitalsState,
} from '../types';

export interface HUDCallbacks {
  onPlay: () => void;
  onResume: () => void;
  onRestart: () => void;
  onToggleAudio: () => void;
  onCraft: (recipeId: string) => void;
  onCloseCraft: () => void;
  onSelectSlot?: (index: number) => void;
  onSelectBuildType?: (type: BuildingType) => void;
  onInteractPromptTap?: () => void;
  onPause?: () => void;
  onToggleBuild?: () => void;
  onToggleCraft?: () => void;
  onTorch?: () => void;
  onToggleFullscreen?: () => void;
}

type ScreenMode = 'start' | 'playing' | 'pause' | 'death';
type ToastVariant = 'normal' | 'warn' | 'trip';

interface ActiveToast {
  el: HTMLDivElement;
  timerId: number;
}

interface MilestoneDef {
  key: keyof MilestonesState;
  label: string;
}

const MILESTONE_DEFS: readonly MilestoneDef[] = [
  { key: 'gatheredMaterials', label: 'Gather wood & stone' },
  { key: 'drankFreshWater', label: 'Drink from the spring' },
  { key: 'builtCampfire', label: 'Light a campfire' },
  { key: 'builtShelter', label: 'Build shelter' },
  { key: 'survivedNight', label: 'Survive a full night' },
];

const TRIP_PHASE_MESSAGES: Record<Exclude<HallucinationState['phase'], 'none'>, string> = {
  onset: 'Colors are breathing — the island hums softly…',
  peak: 'The horizon melts into prism waves & whispering palms…',
  comedown: 'The vision is fading — drink fresh water to steady yourself…',
};

const MAX_TOASTS = 4;
const TOAST_DURATION_MS = 3400;

function requireElement<T extends HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) {
    throw new Error(`Missing required HUD element: #${id}`);
  }
  return el as T;
}

function formatCostSummary(cost: ItemCost): string {
  const parts: string[] = [];
  for (const [key, qty] of Object.entries(cost)) {
    if (!qty || qty <= 0) continue;
    const def = ITEM_DEFS[key as ItemId];
    parts.push(`${qty} ${def ? def.shortName : key}`);
  }
  return parts.join(', ');
}

function formatCraftCost(cost: ItemCost, inventory: Inventory): string {
  const parts: string[] = [];
  for (const [key, qty] of Object.entries(cost)) {
    if (!qty || qty <= 0) continue;
    const itemId = key as ItemId;
    const def = ITEM_DEFS[itemId];
    const owned = inventory.countItem(itemId);
    parts.push(`${qty} ${def ? def.shortName : key} (${owned}/${qty})`);
  }
  return parts.join(', ');
}

export class GameHUD {
  private readonly callbacks: HUDCallbacks;
  private readonly unbindFns: Array<() => void> = [];
  private disposed = false;

  // Screen & modal containers
  private readonly hudRoot: HTMLElement;
  private readonly screenStart: HTMLElement;
  private readonly screenPause: HTMLElement;
  private readonly screenDeath: HTMLElement;
  private readonly craftDrawer: HTMLElement;

  // Overlays
  private readonly overlayFrost: HTMLElement;
  private readonly overlayHurt: HTMLElement;
  private readonly overlayTrip: HTMLElement;
  private readonly overlayWater: HTMLElement;

  // Top-left cluster
  private readonly hudDay: HTMLElement;
  private readonly hudClock: HTMLElement;
  private readonly hudPhase: HTMLElement;
  private readonly hudAirTemp: HTMLElement;
  private readonly hudAudioPill: HTMLElement;
  private readonly btnToggleAudio: HTMLButtonElement;
  private readonly btnHudBuild: HTMLButtonElement;
  private readonly btnHudFullscreen: HTMLButtonElement;
  private readonly btnFullscreenPause: HTMLButtonElement;
  private readonly iosFullscreenTip: HTMLElement;

  // Top-center trip banner & toasts
  private readonly tripBanner: HTMLElement;
  private readonly tripBannerText: HTMLElement;
  private readonly toastFeed: HTMLElement;

  // Top-right milestones
  private readonly milestonesList: HTMLUListElement;

  // Center reticle
  private readonly crosshair: HTMLElement;
  private readonly interactPrompt: HTMLElement;
  private readonly interactKey: HTMLElement;
  private readonly interactText: HTMLElement;

  // Bottom-left vitals
  private readonly valHealth: HTMLElement;
  private readonly barHealth: HTMLElement;
  private readonly valHunger: HTMLElement;
  private readonly barHunger: HTMLElement;
  private readonly valThirst: HTMLElement;
  private readonly barThirst: HTMLElement;
  private readonly valWarmth: HTMLElement;
  private readonly barWarmth: HTMLElement;
  private readonly statusBadges: HTMLElement;

  // Bottom-center hotbar & build strip
  private readonly hotbar: HTMLElement;
  private readonly buildStrip: HTMLElement;
  private readonly buildOptions: HTMLElement;

  // Crafting & death details
  private readonly craftRecipesList: HTMLElement;
  private readonly deathCause: HTMLElement;
  private readonly deathStats: HTMLElement;

  // State & dirty-checking caches
  private currentScreen: ScreenMode | null = null;
  private craftDrawerOpen = false;
  private isTouchMode = false;
  private lastAudioMuted: boolean | null = null;
  private lastPromptKey = '';
  private lastCrosshairActive: boolean | null = null;

  private lastDayText = '';
  private lastClockText = '';
  private lastPhaseText = '';
  private lastAirTempText = '';
  private lastHealthLabel = '';
  private lastHealthWidth = '';
  private lastHungerLabel = '';
  private lastHungerWidth = '';
  private lastThirstLabel = '';
  private lastThirstWidth = '';
  private lastWarmthLabel = '';
  private lastWarmthWidth = '';
  private lastBadgesKey = '';
  private lastTripBannerKey = '';
  private lastFrostOpacity = '';
  private lastHurtOpacity = '';
  private lastTripOpacity = '';
  private lastWaterOpacity = '';

  private lastHealthValue: number | null = null;
  private hurtFlash = 0;

  private lastHotbarKey = '';
  private lastBuildActive: boolean | null = null;
  private lastBuildKey = '';
  private lastCraftKey = '';
  private lastMilestonesKey = '';

  private activeToasts: ActiveToast[] = [];

  constructor(callbacks: HUDCallbacks) {
    this.callbacks = callbacks;

    this.hudRoot = requireElement('hud');
    this.screenStart = requireElement('screen-start');
    this.screenPause = requireElement('screen-pause');
    this.screenDeath = requireElement('screen-death');
    this.craftDrawer = requireElement('craft-drawer');

    this.overlayFrost = requireElement('overlay-frost');
    this.overlayHurt = requireElement('overlay-hurt');
    this.overlayTrip = requireElement('overlay-trip');
    this.overlayWater = requireElement('overlay-water');

    this.hudDay = requireElement('hud-day');
    this.hudClock = requireElement('hud-clock');
    this.hudPhase = requireElement('hud-phase');
    this.hudAirTemp = requireElement('hud-air-temp');
    this.hudAudioPill = requireElement('hud-audio-pill');
    this.btnToggleAudio = requireElement<HTMLButtonElement>('btn-toggle-audio');
    this.btnHudBuild = requireElement<HTMLButtonElement>('btn-hud-build');
    this.btnHudFullscreen = requireElement<HTMLButtonElement>('btn-hud-fullscreen');
    this.btnFullscreenPause = requireElement<HTMLButtonElement>('btn-fullscreen-pause');
    this.iosFullscreenTip = requireElement('ios-fullscreen-tip');

    this.tripBanner = requireElement('trip-banner');
    this.tripBannerText = requireElement('trip-banner-text');
    this.toastFeed = requireElement('toast-feed');

    this.milestonesList = requireElement<HTMLUListElement>('milestones-list');

    this.crosshair = requireElement('crosshair');
    this.interactPrompt = requireElement('interact-prompt');
    this.interactKey = requireElement('interact-key');
    this.interactText = requireElement('interact-text');

    this.valHealth = requireElement('val-health');
    this.barHealth = requireElement('bar-health');
    this.valHunger = requireElement('val-hunger');
    this.barHunger = requireElement('bar-hunger');
    this.valThirst = requireElement('val-thirst');
    this.barThirst = requireElement('bar-thirst');
    this.valWarmth = requireElement('val-warmth');
    this.barWarmth = requireElement('bar-warmth');
    this.statusBadges = requireElement('status-badges');

    this.hotbar = requireElement('hotbar');
    this.buildStrip = requireElement('build-strip');
    this.buildOptions = requireElement('build-options');

    this.craftRecipesList = requireElement('craft-recipes-list');
    this.deathCause = requireElement('death-cause');
    this.deathStats = requireElement('death-stats');

    this.bindButton('btn-play', () => this.callbacks.onPlay());
    this.bindButton('btn-resume', () => this.callbacks.onResume());
    this.bindButton('btn-toggle-audio', () => this.callbacks.onToggleAudio());
    this.bindButton('btn-restart-pause', () => this.callbacks.onRestart());
    this.bindButton('btn-retry', () => this.callbacks.onRestart());
    this.bindButton('btn-close-craft', () => this.callbacks.onCloseCraft());
    this.bindButton('btn-hud-pause', () => this.callbacks.onPause?.());
    this.bindButton('btn-hud-build', () => this.callbacks.onToggleBuild?.());
    this.bindButton('btn-hud-craft', () => this.callbacks.onToggleCraft?.());
    this.bindButton('btn-hud-torch', () => this.callbacks.onTorch?.());
    this.bindButton('btn-hud-fullscreen', () => this.callbacks.onToggleFullscreen?.());
    this.bindButton('btn-fullscreen-pause', () => this.callbacks.onToggleFullscreen?.());

    this.bindClick(this.hudAudioPill, () => this.callbacks.onToggleAudio());
    this.bindClick(this.interactPrompt, () => this.callbacks.onInteractPromptTap?.());

    this.bindClick(this.hotbar, (event) => {
      const target = event.target;
      if (!(target instanceof Element)) return;
      const slotEl = target.closest<HTMLElement>('[data-slot-index]');
      if (!slotEl) return;
      const idx = Number(slotEl.dataset.slotIndex);
      if (Number.isInteger(idx) && idx >= 0 && idx < HOTBAR_SIZE) {
        this.callbacks.onSelectSlot?.(idx);
      }
    });

    this.bindClick(this.buildOptions, (event) => {
      const target = event.target;
      if (!(target instanceof Element)) return;
      const chip = target.closest<HTMLElement>('[data-build-type]');
      if (!chip) return;
      const type = chip.dataset.buildType as BuildingType | undefined;
      if (type && type in BUILDING_RECIPES) {
        this.callbacks.onSelectBuildType?.(type);
      }
    });

    this.bindClick(this.craftRecipesList, (event) => {
      const target = event.target;
      if (!(target instanceof Element)) return;
      const btn = target.closest<HTMLButtonElement>('button[data-recipe-id]');
      if (!btn || btn.disabled) return;
      const recipeId = btn.dataset.recipeId;
      if (recipeId) {
        this.callbacks.onCraft(recipeId);
      }
    });
  }

  private bindClick(el: HTMLElement, handler: (event: Event) => void): void {
    el.addEventListener('click', handler);
    this.unbindFns.push(() => {
      el.removeEventListener('click', handler);
    });
  }

  private bindButton(id: string, handler: () => void): void {
    const btn = requireElement<HTMLButtonElement>(id);
    this.bindClick(btn, () => handler());
  }

  setScreen(mode: ScreenMode): void {
    if (this.currentScreen === mode) return;
    this.currentScreen = mode;

    this.screenStart.classList.toggle('hidden', mode !== 'start');
    this.screenPause.classList.toggle('hidden', mode !== 'pause');
    this.screenDeath.classList.toggle('hidden', mode !== 'death');
    this.hudRoot.classList.toggle('hidden', mode === 'start' || mode === 'death');

    if (mode === 'start' || mode === 'death') {
      this.setCraftDrawerOpen(false);
    }
  }

  setCraftDrawerOpen(open: boolean): void {
    if (this.craftDrawerOpen === open && !this.craftDrawer.classList.contains('hidden') === open) {
      return;
    }
    this.craftDrawerOpen = open;
    this.craftDrawer.classList.toggle('hidden', !open);
  }

  isCraftDrawerOpen(): boolean {
    return this.craftDrawerOpen;
  }

  private updateAudioLabels(muted: boolean): void {
    if (this.isTouchMode) {
      this.hudAudioPill.textContent = muted ? 'Audio Off' : 'Audio On';
    } else {
      this.hudAudioPill.textContent = muted ? 'Audio Muted [M]' : 'Audio On [M]';
    }
    this.btnToggleAudio.textContent = muted ? 'Audio: Off' : 'Audio: On';
  }

  setTouchMode(isTouch: boolean): void {
    this.isTouchMode = isTouch;
    document.body.classList.toggle('touch-mode', isTouch);
    this.updateAudioLabels(this.lastAudioMuted ?? false);
  }

  setFullscreenState(active: boolean, standalone: boolean, showIosTip: boolean): void {
    this.btnHudFullscreen.classList.toggle('hidden', standalone);
    this.btnFullscreenPause.classList.toggle('hidden', standalone);
    this.btnHudFullscreen.classList.toggle('active', active);
    this.btnHudFullscreen.textContent = active ? '⤢' : '⛶';
    this.btnFullscreenPause.textContent = active ? 'Fullscreen: On' : 'Fullscreen';
    this.iosFullscreenTip.classList.toggle('hidden', !showIosTip || standalone);
  }

  setAudioMuted(muted: boolean): void {
    if (this.lastAudioMuted === muted) return;
    this.lastAudioMuted = muted;
    this.updateAudioLabels(muted);
  }

  setInteractPrompt(key: string | null, label: string | null, highlightCrosshair = false): void {
    const active = Boolean(highlightCrosshair);
    if (this.lastCrosshairActive !== active) {
      this.lastCrosshairActive = active;
      this.crosshair.classList.toggle('active', active);
    }

    const visible = Boolean(label && label.length > 0);
    const promptKey = visible ? `${key ?? ''}|${label ?? ''}` : 'hidden';
    if (this.lastPromptKey === promptKey) return;
    this.lastPromptKey = promptKey;

    if (!visible) {
      this.interactPrompt.classList.add('hidden');
      return;
    }

    if (key && key.length > 0) {
      this.interactKey.textContent = key;
      this.interactKey.classList.remove('hidden');
    } else {
      this.interactKey.classList.add('hidden');
    }
    this.interactText.textContent = label ?? '';
    this.interactPrompt.classList.remove('hidden');
  }

  pushToast(message: string, variant: ToastVariant = 'normal'): void {
    if (this.disposed) return;

    while (this.activeToasts.length >= MAX_TOASTS) {
      const oldest = this.activeToasts.shift();
      if (oldest) {
        window.clearTimeout(oldest.timerId);
        oldest.el.remove();
      }
    }

    const el = document.createElement('div');
    el.className = variant === 'normal' ? 'toast-item' : `toast-item ${variant}`;
    el.textContent = message;
    this.toastFeed.appendChild(el);

    const entry: ActiveToast = {
      el,
      timerId: window.setTimeout(() => {
        el.remove();
        this.activeToasts = this.activeToasts.filter((t) => t !== entry);
      }, TOAST_DURATION_MS),
    };
    this.activeToasts.push(entry);
  }

  updateVitals(vitals: VitalsState, isUnderwater: boolean): void {
    // Top-left clock & environment
    const dayText = `DAY ${vitals.day}`;
    if (dayText !== this.lastDayText) {
      this.lastDayText = dayText;
      this.hudDay.textContent = dayText;
    }

    const clockText = formatClock(vitals.timeOfDay);
    if (clockText !== this.lastClockText) {
      this.lastClockText = clockText;
      this.hudClock.textContent = clockText;
    }

    const phaseText = getDayPhase(vitals.timeOfDay);
    if (phaseText !== this.lastPhaseText) {
      this.lastPhaseText = phaseText;
      this.hudPhase.textContent = phaseText;
    }

    const airTempText = `Air ${Math.round(vitals.ambientTempC)}°C`;
    if (airTempText !== this.lastAirTempText) {
      this.lastAirTempText = airTempText;
      this.hudAirTemp.textContent = airTempText;
    }

    // Vitals bars & labels
    const healthClamped = clamp(vitals.health, 0, 100);
    const healthLabel = String(Math.round(healthClamped));
    const healthWidth = `${healthClamped.toFixed(1)}%`;
    if (healthLabel !== this.lastHealthLabel) {
      this.lastHealthLabel = healthLabel;
      this.valHealth.textContent = healthLabel;
    }
    if (healthWidth !== this.lastHealthWidth) {
      this.lastHealthWidth = healthWidth;
      this.barHealth.style.width = healthWidth;
    }

    const hungerClamped = clamp(vitals.hunger, 0, 100);
    const hungerLabel = String(Math.round(hungerClamped));
    const hungerWidth = `${hungerClamped.toFixed(1)}%`;
    if (hungerLabel !== this.lastHungerLabel) {
      this.lastHungerLabel = hungerLabel;
      this.valHunger.textContent = hungerLabel;
    }
    if (hungerWidth !== this.lastHungerWidth) {
      this.lastHungerWidth = hungerWidth;
      this.barHunger.style.width = hungerWidth;
    }

    const thirstClamped = clamp(vitals.thirst, 0, 100);
    const thirstLabel = String(Math.round(thirstClamped));
    const thirstWidth = `${thirstClamped.toFixed(1)}%`;
    if (thirstLabel !== this.lastThirstLabel) {
      this.lastThirstLabel = thirstLabel;
      this.valThirst.textContent = thirstLabel;
    }
    if (thirstWidth !== this.lastThirstWidth) {
      this.lastThirstWidth = thirstWidth;
      this.barThirst.style.width = thirstWidth;
    }

    const warmthClamped = clamp(vitals.warmth, 0, 100);
    const warmthLabel = `${vitals.bodyTempC.toFixed(1)}°C`;
    const warmthWidth = `${warmthClamped.toFixed(1)}%`;
    if (warmthLabel !== this.lastWarmthLabel) {
      this.lastWarmthLabel = warmthLabel;
      this.valWarmth.textContent = warmthLabel;
    }
    if (warmthWidth !== this.lastWarmthWidth) {
      this.lastWarmthWidth = warmthWidth;
      this.barWarmth.style.width = warmthWidth;
    }

    // Status badges
    const hallucinating =
      vitals.hallucination.remainingSeconds > 0 && vitals.hallucination.phase !== 'none';
    const badges: Array<{ cls: string; label: string }> = [];
    if (vitals.fireWarmth > 0.15) {
      badges.push({ cls: 'fire', label: 'Warm by Fire' });
    }
    if (vitals.shelterFactor >= 0.2) {
      badges.push({ cls: 'shelter', label: 'Sheltered' });
    }
    if (vitals.wetness > 0.2) {
      badges.push({ cls: 'wet', label: 'Wet' });
    }
    if (vitals.warmth < 30 || vitals.bodyTempC < 35.2) {
      badges.push({ cls: 'cold', label: 'Freezing' });
    }
    if (hallucinating) {
      badges.push({ cls: 'trip', label: 'Hallucinating' });
    }

    const badgesKey = badges.map((b) => b.cls).join('|');
    if (badgesKey !== this.lastBadgesKey) {
      this.lastBadgesKey = badgesKey;
      this.statusBadges.replaceChildren(
        ...badges.map((b) => {
          const span = document.createElement('span');
          span.className = `status-badge ${b.cls}`;
          span.textContent = b.label;
          return span;
        }),
      );
    }

    // Trip banner
    const tripBannerKey = hallucinating ? vitals.hallucination.phase : 'none';
    if (tripBannerKey !== this.lastTripBannerKey) {
      this.lastTripBannerKey = tripBannerKey;
      if (hallucinating && vitals.hallucination.phase !== 'none') {
        this.tripBannerText.textContent = TRIP_PHASE_MESSAGES[vitals.hallucination.phase];
        this.tripBanner.classList.remove('hidden');
      } else {
        this.tripBanner.classList.add('hidden');
      }
    }

    // Fullscreen overlay opacities
    const frostAlpha = vitals.warmth < 38 ? clamp((38 - vitals.warmth) / 38, 0, 1) * 0.9 : 0;
    this.setOverlayOpacity(this.overlayFrost, frostAlpha, 'frost');

    if (this.lastHealthValue !== null && vitals.health < this.lastHealthValue - 0.1) {
      const dmg = this.lastHealthValue - vitals.health;
      this.hurtFlash = Math.min(1, this.hurtFlash + Math.min(0.65, dmg * 0.05 + 0.3));
    } else if (this.hurtFlash > 0) {
      this.hurtFlash = Math.max(0, this.hurtFlash - 0.035);
    }
    this.lastHealthValue = vitals.health;

    const lowHealthAlpha = vitals.health < 35 ? ((35 - vitals.health) / 35) * 0.72 : 0;
    const hurtAlpha = clamp(Math.max(this.hurtFlash, lowHealthAlpha), 0, 1);
    this.setOverlayOpacity(this.overlayHurt, hurtAlpha, 'hurt');

    const tripAlpha = hallucinating ? clamp(vitals.hallucination.intensity * 0.92, 0, 1) : 0;
    this.setOverlayOpacity(this.overlayTrip, tripAlpha, 'trip');

    const waterAlpha = isUnderwater ? 1 : 0;
    this.setOverlayOpacity(this.overlayWater, waterAlpha, 'water');
  }

  private setOverlayOpacity(
    el: HTMLElement,
    alpha: number,
    slot: 'frost' | 'hurt' | 'trip' | 'water',
  ): void {
    const normalized = alpha < 0.005 ? '0' : clamp(alpha, 0, 1).toFixed(3);
    if (slot === 'frost') {
      if (this.lastFrostOpacity === normalized) return;
      this.lastFrostOpacity = normalized;
    } else if (slot === 'hurt') {
      if (this.lastHurtOpacity === normalized) return;
      this.lastHurtOpacity = normalized;
    } else if (slot === 'trip') {
      if (this.lastTripOpacity === normalized) return;
      this.lastTripOpacity = normalized;
    } else {
      if (this.lastWaterOpacity === normalized) return;
      this.lastWaterOpacity = normalized;
    }
    el.style.opacity = normalized;
  }

  updateHotbar(slots: readonly InventorySlot[], selectedIndex: number): void {
    const keyParts: string[] = [String(selectedIndex)];
    for (let i = 0; i < HOTBAR_SIZE; i++) {
      const slot = slots[i];
      if (slot && slot.itemId && slot.quantity > 0) {
        keyParts.push(`${slot.itemId}:${slot.quantity}`);
      } else {
        keyParts.push('');
      }
    }
    const key = keyParts.join('|');
    if (key === this.lastHotbarKey) return;
    this.lastHotbarKey = key;

    const nodes: HTMLElement[] = [];
    for (let i = 0; i < HOTBAR_SIZE; i++) {
      const slot = slots[i];
      const slotEl = document.createElement('div');
      slotEl.className = i === selectedIndex ? 'hotbar-slot active' : 'hotbar-slot';
      slotEl.dataset.slotIndex = String(i);

      const numEl = document.createElement('span');
      numEl.className = 'slot-num';
      numEl.textContent = String(i + 1);
      slotEl.appendChild(numEl);

      if (slot && slot.itemId && slot.quantity > 0) {
        const def = ITEM_DEFS[slot.itemId];
        slotEl.title = def.name;

        const iconEl = document.createElement('span');
        iconEl.className = 'slot-icon';
        iconEl.textContent = def.icon;
        slotEl.appendChild(iconEl);

        const nameEl = document.createElement('span');
        nameEl.className = 'slot-name';
        nameEl.textContent = def.shortName;
        slotEl.appendChild(nameEl);

        if (def.maxStack > 1 || slot.quantity > 1) {
          const qtyEl = document.createElement('span');
          qtyEl.className = 'slot-qty';
          qtyEl.textContent = String(slot.quantity);
          slotEl.appendChild(qtyEl);
        }
      }

      nodes.push(slotEl);
    }

    this.hotbar.replaceChildren(...nodes);
  }

  updateBuildStrip(active: boolean, selectedType: BuildingType, inventory: Inventory): void {
    if (this.lastBuildActive !== active) {
      this.lastBuildActive = active;
      this.buildStrip.classList.toggle('hidden', !active);
      this.btnHudBuild.classList.toggle('active', active);
    }
    if (!active) return;

    const key = `${selectedType}|${BUILDING_ORDER.map((type) =>
      inventory.hasCost(BUILDING_RECIPES[type].cost) ? '1' : '0',
    ).join('')}`;
    if (key === this.lastBuildKey) return;
    this.lastBuildKey = key;

    const chips = BUILDING_ORDER.map((type) => {
      const recipe = BUILDING_RECIPES[type];
      const affordable = inventory.hasCost(recipe.cost);

      const chip = document.createElement('div');
      const classes = ['build-chip'];
      if (type === selectedType) classes.push('selected');
      if (!affordable) classes.push('unaffordable');
      chip.className = classes.join(' ');
      chip.dataset.buildType = type;
      chip.title = recipe.description;

      const title = document.createElement('span');
      title.textContent = recipe.shortName;
      chip.appendChild(title);

      const cost = document.createElement('span');
      cost.className = 'cost';
      cost.textContent = formatCostSummary(recipe.cost);
      chip.appendChild(cost);

      return chip;
    });

    this.buildOptions.replaceChildren(...chips);
  }

  updateCraftRecipes(inventory: Inventory): void {
    const key = CRAFT_RECIPES.map((recipe) => {
      const canCraft = inventory.hasCost(recipe.cost) ? '1' : '0';
      const counts = Object.entries(recipe.cost)
        .map(([id, req]) => `${id}:${inventory.countItem(id as ItemId)}/${req ?? 0}`)
        .join(',');
      return `${recipe.id}=${canCraft}:${counts}`;
    }).join('|');

    if (key === this.lastCraftKey) return;
    this.lastCraftKey = key;

    const rows = CRAFT_RECIPES.map((recipe) => {
      const canCraft = inventory.hasCost(recipe.cost);
      const outputDef = ITEM_DEFS[recipe.output];

      const row = document.createElement('div');
      row.className = 'craft-item';

      const info = document.createElement('div');

      const title = document.createElement('div');
      title.className = 'craft-item-title';
      title.textContent = `${outputDef.icon} ${recipe.name}${recipe.outputQty > 1 ? ` ×${recipe.outputQty}` : ''}`;
      info.appendChild(title);

      const cost = document.createElement('div');
      cost.className = 'craft-item-cost';
      cost.textContent = `${formatCraftCost(recipe.cost, inventory)} — ${recipe.description}`;
      info.appendChild(cost);

      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = canCraft ? 'btn-primary' : 'btn-secondary';
      btn.dataset.recipeId = recipe.id;
      btn.textContent = 'Craft';
      btn.disabled = !canCraft;
      if (!canCraft) {
        btn.style.opacity = '0.45';
        btn.style.cursor = 'not-allowed';
      }

      row.appendChild(info);
      row.appendChild(btn);
      return row;
    });

    this.craftRecipesList.replaceChildren(...rows);
  }

  updateMilestones(milestones: MilestonesState): void {
    const key = MILESTONE_DEFS.map((m) => (milestones[m.key] ? '1' : '0')).join('');
    if (key === this.lastMilestonesKey) return;
    this.lastMilestonesKey = key;

    const items = MILESTONE_DEFS.map((m) => {
      const done = Boolean(milestones[m.key]);
      const li = document.createElement('li');
      if (done) {
        li.className = 'done';
      }

      const dot = document.createElement('span');
      dot.className = 'milestone-dot';
      li.appendChild(dot);

      const label = document.createElement('span');
      label.textContent = m.label;
      li.appendChild(label);

      return li;
    });

    this.milestonesList.replaceChildren(...items);
  }

  showDeath(cause: string, stats: GameStats): void {
    this.deathCause.textContent = cause || 'Succumbed to the elements';

    const entries: Array<{ label: string; value: number }> = [
      { label: 'Days Survived', value: stats.daysSurvived },
      { label: 'Trees Felled', value: stats.treesFelled },
      { label: 'Structures Built', value: stats.structuresBuilt },
      { label: 'Fires Lit', value: stats.firesLit },
      { label: 'Animals Hunted', value: stats.animalsHunted },
      { label: 'Mushrooms Eaten', value: stats.mushroomsEaten },
    ];

    const boxes = entries.map((entry) => {
      const box = document.createElement('div');
      box.className = 'stat-box';

      const label = document.createElement('div');
      label.className = 'stat-label';
      label.textContent = entry.label;
      box.appendChild(label);

      const value = document.createElement('div');
      value.className = 'stat-value';
      value.textContent = String(entry.value);
      box.appendChild(value);

      return box;
    });

    this.deathStats.replaceChildren(...boxes);
    this.setScreen('death');
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    for (const unbind of this.unbindFns) {
      unbind();
    }
    this.unbindFns.length = 0;

    for (const toast of this.activeToasts) {
      window.clearTimeout(toast.timerId);
      toast.el.remove();
    }
    this.activeToasts = [];
  }
}
