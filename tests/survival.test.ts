import { describe, expect, it } from 'vitest';
import {
  DAY_LENGTH_SECONDS,
  applyConsumableEffect,
  createInitialVitals,
  drinkFreshWater,
  drinkSaltWater,
  formatClock,
  getAmbientTempC,
  getDayPhase,
  stepSurvival,
  triggerHallucination,
} from '../src/core/survival';

const CALM_DAY_INPUT = {
  isSprinting: false,
  isInWater: false,
  fireWarmth: 0,
  shelterFactor: 0,
  holdingLitTorch: false,
};

describe('survival', () => {
  it('initializes Day 1 at 08:30 with healthy vitals', () => {
    const v = createInitialVitals();
    expect(v.day).toBe(1);
    expect(v.timeOfDay).toBe(8.5);
    expect(v.health).toBe(100);
    expect(v.hunger).toBe(88);
    expect(v.thirst).toBe(85);
    expect(v.warmth).toBe(84);
    expect(v.alive).toBe(true);
    expect(v.causeOfDeath).toBeNull();
    expect(v.hallucination.phase).toBe('none');
    expect(formatClock(v.timeOfDay)).toBe('08:30');
  });

  it('models diurnal ambient temperature, day phases, and clock formatting', () => {
    const midday = getAmbientTempC(14.0, 0);
    const night = getAmbientTempC(3.5, 0);
    const coastMidday = getAmbientTempC(14.0, 60);

    expect(midday).toBeGreaterThanOrEqual(28);
    expect(midday).toBeLessThanOrEqual(29.5);
    expect(night).toBeGreaterThanOrEqual(4.5);
    expect(night).toBeLessThanOrEqual(5.6);
    expect(coastMidday).toBeLessThan(midday);

    expect(getDayPhase(6.0)).toBe('DAWN');
    expect(getDayPhase(9.0)).toBe('MORNING');
    expect(getDayPhase(13.0)).toBe('MIDDAY');
    expect(getDayPhase(16.0)).toBe('AFTERNOON');
    expect(getDayPhase(19.0)).toBe('SUNSET');
    expect(getDayPhase(23.0)).toBe('NIGHT');
    expect(getDayPhase(2.0)).toBe('NIGHT');

    expect(formatClock(0)).toBe('00:00');
    expect(formatClock(14.5)).toBe('14:30');
    expect(formatClock(24.25)).toBe('00:15');
  });

  it('advances timeOfDay and rolls over day count', () => {
    let v = createInitialVitals();
    v = stepSurvival(v, CALM_DAY_INPUT, DAY_LENGTH_SECONDS);
    expect(v.day).toBe(2);
    expect(v.timeOfDay).toBeCloseTo(8.5, 3);
  });

  it('increases wetness in water and dries faster near a campfire', () => {
    let v = createInitialVitals();
    v = stepSurvival(v, { ...CALM_DAY_INPUT, isInWater: true }, 5);
    expect(v.wetness).toBe(1);

    const dryNoFire = stepSurvival(v, CALM_DAY_INPUT, 3);
    const dryWithFire = stepSurvival(v, { ...CALM_DAY_INPUT, fireWarmth: 0.9 }, 3);
    expect(dryWithFire.wetness).toBeLessThan(dryNoFire.wetness);
  });

  it('cools warmth in cold night air and warms up quickly near a fire or shelter', () => {
    const nightVitals = { ...createInitialVitals(), timeOfDay: 2.5, warmth: 50 };
    const coldStep = stepSurvival(nightVitals, CALM_DAY_INPUT, 20);
    const shelterStep = stepSurvival(
      nightVitals,
      { ...CALM_DAY_INPUT, shelterFactor: 0.72 },
      20,
    );
    const fireStep = stepSurvival(nightVitals, { ...CALM_DAY_INPUT, fireWarmth: 0.9 }, 20);

    expect(coldStep.warmth).toBeLessThan(nightVitals.warmth);
    expect(shelterStep.warmth).toBeGreaterThan(coldStep.warmth);
    expect(fireStep.warmth).toBeGreaterThan(nightVitals.warmth);
  });

  it('progresses mushroom hallucination through onset, peak, comedown, and stacking', () => {
    let v = createInitialVitals();
    const res = applyConsumableEffect(v, 'mushroom_red');
    expect(res.consumed).toBe(true);
    expect(res.isTrip).toBe(true);
    v = res.state;
    expect(v.hallucination.phase).toBe('onset');

    v = stepSurvival(v, CALM_DAY_INPUT, 2);
    expect(v.hallucination.phase).toBe('onset');
    expect(v.hallucination.intensity).toBeGreaterThan(0);

    v = stepSurvival(v, CALM_DAY_INPUT, 10);
    expect(v.hallucination.phase).toBe('peak');
    expect(v.hallucination.intensity).toBeGreaterThan(0.5);

    // Stack another mushroom mid-trip
    const beforeStackRem = v.hallucination.remainingSeconds;
    const beforeStackPeak = v.hallucination.peakStrength;
    v = triggerHallucination(v, 0.92, 55);
    expect(v.hallucination.remainingSeconds).toBeGreaterThan(beforeStackRem);
    expect(v.hallucination.peakStrength).toBeGreaterThan(beforeStackPeak);

    // Advance into comedown and completion
    while (v.hallucination.remainingSeconds > 10) {
      v = stepSurvival(v, CALM_DAY_INPUT, 2);
    }
    expect(v.hallucination.phase).toBe('comedown');

    v = stepSurvival(v, CALM_DAY_INPUT, 20);
    expect(v.hallucination.phase).toBe('none');
    expect(v.hallucination.intensity).toBe(0);
  });

  it('handles fresh vs saltwater drinking and raw vs cooked food', () => {
    const v = { ...createInitialVitals(), thirst: 30, hunger: 40, health: 80 };
    const fresh = drinkFreshWater(v);
    expect(fresh.state.thirst).toBe(72);

    const salt = drinkSaltWater(v);
    expect(salt.state.thirst).toBe(12);
    expect(salt.state.health).toBe(72);

    const rawEat = applyConsumableEffect(v, 'raw_beef');
    expect(rawEat.consumed).toBe(true);
    expect(rawEat.isWarn).toBe(true);
    expect(rawEat.state.health).toBe(75);

    const cookedEat = applyConsumableEffect(v, 'cooked_beef');
    expect(cookedEat.consumed).toBe(true);
    expect(cookedEat.isWarn).toBe(false);
    expect(cookedEat.state.hunger).toBe(82);

    const toolEat = applyConsumableEffect(v, 'hatchet');
    expect(toolEat.consumed).toBe(false);
  });

  it('triggers starvation and hypothermia death with specific causeOfDeath', () => {
    let starving = { ...createInitialVitals(), hunger: 0, thirst: 50, warmth: 70, health: 10 };
    for (let i = 0; i < 10 && starving.alive; i++) {
      starving = stepSurvival(starving, CALM_DAY_INPUT, 1);
    }
    expect(starving.alive).toBe(false);
    expect(starving.causeOfDeath).toBe('Starvation');

    let freezing = {
      ...createInitialVitals(),
      timeOfDay: 3.0,
      hunger: 70,
      thirst: 70,
      warmth: 0,
      health: 10,
    };
    for (let i = 0; i < 10 && freezing.alive; i++) {
      freezing = stepSurvival(freezing, CALM_DAY_INPUT, 1);
    }
    expect(freezing.alive).toBe(false);
    expect(freezing.causeOfDeath).toBe('Hypothermia');
  });
});
