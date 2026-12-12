import { HallucinationState, ItemId, VitalsState } from '../types';
import { ITEM_DEFS } from './inventory';
import { clamp, lerp, smoothstep } from './noise';

export const DAY_LENGTH_SECONDS = 480;

export type DayPhase =
  | 'DAWN'
  | 'MORNING'
  | 'MIDDAY'
  | 'AFTERNOON'
  | 'SUNSET'
  | 'NIGHT';

export interface SurvivalStepInput {
  isSprinting: boolean;
  isInWater: boolean;
  fireWarmth: number;
  shelterFactor: number;
  holdingLitTorch: boolean;
}

function emptyHallucination(): HallucinationState {
  return {
    remainingSeconds: 0,
    totalSeconds: 0,
    peakStrength: 0,
    intensity: 0,
    phase: 'none',
  };
}

export function createInitialVitals(): VitalsState {
  const initialTime = 8.5;
  return {
    health: 100,
    hunger: 88,
    thirst: 85,
    warmth: 84,
    bodyTempC: 36.8,
    ambientTempC: getAmbientTempC(initialTime, 36),
    wetness: 0,
    fireWarmth: 0,
    shelterFactor: 0,
    timeOfDay: initialTime,
    day: 1,
    alive: true,
    causeOfDeath: null,
    hallucination: emptyHallucination(),
  };
}

/**
 * Diurnal tropical-island air temperature in °C:
 * - Warm midday peak around 14:00 (~28-29°C)
 * - Chilly night trough around 03:30 (~4.5-5.5°C)
 * - Slightly cooler coastal breeze at larger distFromCenter
 */
export function getAmbientTempC(timeOfDay: number, distFromCenter = 0): number {
  const t = ((timeOfDay % 24) + 24) % 24;
  let wave: number;

  if (t >= 3.5 && t <= 14.0) {
    const u = (t - 3.5) / 10.5;
    wave = -Math.cos(u * Math.PI);
  } else {
    const dtAfterPeak = t > 14.0 ? t - 14.0 : t + 10.0;
    const u = dtAfterPeak / 13.5;
    wave = Math.cos(u * Math.PI);
  }

  const baseTemp = 17.0 + 11.8 * wave;
  const coastalBreeze = clamp(distFromCenter / 70, 0, 1) * 0.85;
  return baseTemp - coastalBreeze;
}

export function getDayPhase(timeOfDay: number): DayPhase {
  const t = ((timeOfDay % 24) + 24) % 24;
  if (t >= 5.5 && t < 8.0) return 'DAWN';
  if (t >= 8.0 && t < 11.5) return 'MORNING';
  if (t >= 11.5 && t < 15.0) return 'MIDDAY';
  if (t >= 15.0 && t < 18.0) return 'AFTERNOON';
  if (t >= 18.0 && t < 20.5) return 'SUNSET';
  return 'NIGHT';
}

export function formatClock(timeOfDay: number): string {
  const wrapped = ((timeOfDay % 24) + 24) % 24;
  const totalMinutes = Math.floor(wrapped * 60 + 1e-6) % (24 * 60);
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}`;
}

function evaluateHallucination(
  remainingSeconds: number,
  totalSeconds: number,
  peakStrength: number,
): HallucinationState {
  if (remainingSeconds <= 0 || totalSeconds <= 0 || peakStrength <= 0) {
    return emptyHallucination();
  }

  const elapsed = Math.max(0, totalSeconds - remainingSeconds);
  const onsetDuration = Math.min(5.0, totalSeconds * 0.2);
  const comedownDuration = Math.min(14.0, totalSeconds * 0.45);

  if (elapsed < onsetDuration) {
    const t = onsetDuration > 0 ? elapsed / onsetDuration : 1;
    return {
      remainingSeconds,
      totalSeconds,
      peakStrength,
      intensity: clamp(peakStrength * smoothstep(0, 1, t), 0, 1),
      phase: 'onset',
    };
  }

  if (remainingSeconds <= comedownDuration) {
    const t = comedownDuration > 0 ? remainingSeconds / comedownDuration : 0;
    return {
      remainingSeconds,
      totalSeconds,
      peakStrength,
      intensity: clamp(peakStrength * smoothstep(0, 1, t), 0, 1),
      phase: 'comedown',
    };
  }

  const wave = 0.88 + 0.12 * Math.sin(elapsed * 1.15);
  return {
    remainingSeconds,
    totalSeconds,
    peakStrength,
    intensity: clamp(peakStrength * wave, 0, 1),
    phase: 'peak',
  };
}

export function triggerHallucination(
  state: VitalsState,
  strength: number,
  durationSeconds: number,
): VitalsState {
  const clampedStrength = clamp(strength, 0.05, 1.0);
  const dur = Math.max(5, durationSeconds);
  const prev = state.hallucination;

  if (prev.remainingSeconds > 0 && prev.totalSeconds > 0) {
    const newRemaining = Math.min(180, prev.remainingSeconds + dur * 0.75);
    const newTotal = Math.max(prev.totalSeconds, newRemaining);
    const newPeak = clamp(
      Math.max(prev.peakStrength, clampedStrength) +
        Math.min(prev.peakStrength, clampedStrength) * 0.25,
      0,
      1.0,
    );
    const nextHal = evaluateHallucination(newRemaining, newTotal, newPeak);
    nextHal.intensity = Math.max(nextHal.intensity, prev.intensity);
    return {
      ...state,
      hallucination: nextHal,
    };
  }

  return {
    ...state,
    hallucination: {
      remainingSeconds: dur,
      totalSeconds: dur,
      peakStrength: clampedStrength,
      intensity: 0.02,
      phase: 'onset',
    },
  };
}

export function stepSurvival(
  state: VitalsState,
  input: SurvivalStepInput,
  dt: number,
): VitalsState {
  if (!state.alive || dt <= 0) {
    return {
      ...state,
      hallucination: { ...state.hallucination },
    };
  }

  const rawNewTime = state.timeOfDay + (dt / DAY_LENGTH_SECONDS) * 24;
  const dayAdvance = Math.floor(rawNewTime / 24);
  const timeOfDay = rawNewTime - dayAdvance * 24;
  const day = state.day + dayAdvance;

  const fireWarmth = clamp(input.fireWarmth, 0, 1);
  const shelterFactor = clamp(input.shelterFactor, 0, 1);
  const ambientTempC = getAmbientTempC(timeOfDay);

  // Wetness rises rapidly in water and dries faster near fire or daytime sun
  let wetness = state.wetness;
  if (input.isInWater) {
    wetness = clamp(wetness + dt * 0.45, 0, 1);
  } else {
    const sunDry = ambientTempC > 22 ? 0.045 : 0.012;
    const dryRate = 0.03 + fireWarmth * 0.28 + sunDry;
    wetness = clamp(wetness - dt * dryRate, 0, 1);
  }

  // Perceived temperature
  const feltTemp =
    ambientTempC +
    fireWarmth * 26 +
    (input.holdingLitTorch ? 4.5 : 0) -
    wetness * 7.5 * (1 - fireWarmth) +
    shelterFactor * Math.max(0, 18 - ambientTempC) * 0.6;

  // Warmth & core body temperature
  const targetWarmth = clamp(((feltTemp - 4.0) / (21.0 - 4.0)) * 100, 0, 100);
  let warmth = state.warmth;
  if (targetWarmth > warmth) {
    const heatRate = 2.0 + fireWarmth * 14.0;
    warmth = Math.min(targetWarmth, warmth + heatRate * dt);
  } else if (targetWarmth < warmth) {
    const coolRate = 0.75 + wetness * 1.1;
    warmth = Math.max(targetWarmth, warmth - coolRate * dt);
  }
  warmth = clamp(warmth, 0, 100);

  const targetBodyTemp =
    warmth >= 50
      ? lerp(36.4, 37.2, (warmth - 50) / 50)
      : lerp(32.0, 36.4, warmth / 50);
  const bodyBlend = 1 - Math.exp(-dt * 0.08);
  const bodyTempC = clamp(lerp(state.bodyTempC, targetBodyTemp, bodyBlend), 32.0, 37.5);

  // Hallucination progression
  let hallucination: HallucinationState;
  if (state.hallucination.remainingSeconds > 0) {
    const nextRem = Math.max(0, state.hallucination.remainingSeconds - dt);
    hallucination = evaluateHallucination(
      nextRem,
      state.hallucination.totalSeconds,
      state.hallucination.peakStrength,
    );
  } else {
    hallucination = emptyHallucination();
  }

  // Hunger & thirst drain
  const hungerDrain = input.isSprinting ? 0.28 : 0.18;
  const heatThirstMult = 1 + Math.max(0, ambientTempC - 22) * 0.045;
  const sprintThirstMult = input.isSprinting ? 1.45 : 1.0;
  const comedownThirstExtra = hallucination.phase === 'comedown' ? 0.08 : 0;
  const thirstDrain = 0.23 * heatThirstMult * sprintThirstMult + comedownThirstExtra;

  const hunger = clamp(state.hunger - hungerDrain * dt, 0, 100);
  const thirst = clamp(state.thirst - thirstDrain * dt, 0, 100);

  // Health regeneration or drain
  let health = state.health;
  let alive: boolean = state.alive;
  let causeOfDeath = state.causeOfDeath;

  if (hunger > 60 && thirst > 60 && warmth > 55) {
    health = clamp(health + 1.2 * dt, 0, 100);
  } else {
    const starveDmg = hunger <= 0 ? 2.4 : 0;
    const dehydrateDmg = thirst <= 0 ? 2.8 : 0;
    const hypoDmg = warmth <= 10 ? 1.8 + (10 - warmth) * 0.15 : 0;
    const totalDmgRate = starveDmg + dehydrateDmg + hypoDmg;

    if (totalDmgRate > 0) {
      health = clamp(health - totalDmgRate * dt, 0, 100);
      if (health <= 0) {
        alive = false;
        if (hypoDmg >= starveDmg && hypoDmg >= dehydrateDmg) {
          causeOfDeath = 'Hypothermia';
        } else if (dehydrateDmg >= starveDmg) {
          causeOfDeath = 'Dehydration';
        } else {
          causeOfDeath = 'Starvation';
        }
      }
    }
  }

  return {
    health,
    hunger,
    thirst,
    warmth,
    bodyTempC,
    ambientTempC,
    wetness,
    fireWarmth,
    shelterFactor,
    timeOfDay,
    day,
    alive,
    causeOfDeath,
    hallucination,
  };
}

export function applyConsumableEffect(
  state: VitalsState,
  itemId: ItemId,
): {
  state: VitalsState;
  consumed: boolean;
  message: string;
  isTrip: boolean;
  isWarn: boolean;
} {
  const def = ITEM_DEFS[itemId];
  if (!def || !def.edible || !state.alive) {
    return {
      state,
      consumed: false,
      message: `${def ? def.name : 'Item'} cannot be consumed.`,
      isTrip: false,
      isWarn: false,
    };
  }

  let next: VitalsState = {
    ...state,
    hunger: clamp(state.hunger + (def.hunger ?? 0), 0, 100),
    thirst: clamp(state.thirst + (def.thirst ?? 0), 0, 100),
    warmth: clamp(state.warmth + (def.warmth ?? 0), 0, 100),
    hallucination: { ...state.hallucination },
  };

  let isTrip = false;
  let isWarn = false;
  let message = `Consumed ${def.name}.`;

  if (def.hallucinationStrength && def.hallucinationDuration) {
    next = triggerHallucination(next, def.hallucinationStrength, def.hallucinationDuration);
    isTrip = true;
    message = `Ate ${def.name}... Colors begin to breathe and shimmer.`;
  } else if (def.cookOutput) {
    next.health = clamp(next.health - 5, 0, 100);
    isWarn = true;
    if (next.health <= 0) {
      next.alive = false;
      next.causeOfDeath = 'Food Poisoning';
    }
    message = `Ate ${def.name} raw — cook meat over a campfire! (-5 Health)`;
  } else {
    const parts: string[] = [];
    if (def.hunger) parts.push(`+${def.hunger} Hunger`);
    if (def.thirst) parts.push(`+${def.thirst} Thirst`);
    if (def.warmth) parts.push(`+${def.warmth} Warmth`);
    if (parts.length > 0) {
      message = `Consumed ${def.name} (${parts.join(', ')}).`;
    }
  }

  return {
    state: next,
    consumed: true,
    message,
    isTrip,
    isWarn,
  };
}

export function drinkFreshWater(state: VitalsState): { state: VitalsState; message: string } {
  const thirst = clamp(state.thirst + 42, 0, 100);
  return {
    state: {
      ...state,
      thirst,
      hallucination: { ...state.hallucination },
    },
    message: 'Drank clear fresh spring water (+42 Thirst).',
  };
}

export function drinkSaltWater(state: VitalsState): { state: VitalsState; message: string } {
  const thirst = clamp(state.thirst - 18, 0, 100);
  const health = clamp(state.health - 8, 0, 100);
  const alive = health > 0 ? state.alive : false;
  const causeOfDeath = alive ? state.causeOfDeath : 'Saltwater Poisoning';

  return {
    state: {
      ...state,
      thirst,
      health,
      alive,
      causeOfDeath,
      hallucination: { ...state.hallucination },
    },
    message: 'Drank seawater — salty! (-18 Thirst, -8 Health)',
  };
}
