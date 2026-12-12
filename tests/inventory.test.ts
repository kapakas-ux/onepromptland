import { describe, expect, it } from 'vitest';
import { CRAFT_RECIPES, ITEM_DEFS, Inventory } from '../src/core/inventory';

describe('inventory', () => {
  it('defines all 15 item definitions cleanly', () => {
    expect(Object.keys(ITEM_DEFS)).toHaveLength(15);
    expect(ITEM_DEFS.mushroom_red.hallucinationStrength).toBeGreaterThan(0);
    expect(ITEM_DEFS.mushroom_blue.hallucinationDuration).toBeGreaterThan(0);
    expect(ITEM_DEFS.raw_beef.cookOutput).toBe('cooked_beef');
    expect(ITEM_DEFS.raw_pork.cookOutput).toBe('cooked_pork');
    expect(ITEM_DEFS.raw_chicken.cookOutput).toBe('cooked_chicken');
    expect(ITEM_DEFS.palm_log.fuelValue).toBeGreaterThan(0);
    expect(CRAFT_RECIPES.some((r) => r.id === 'torch')).toBe(true);
  });

  it('initializes with 8 hotbar slots and starter kit', () => {
    const inv = new Inventory();
    const slots = inv.getSlots();
    expect(slots).toHaveLength(8);
    expect(slots[0]).toEqual({ itemId: 'hatchet', quantity: 1 });
    expect(slots[1]).toEqual({ itemId: 'hammer', quantity: 1 });
    expect(slots[2]).toEqual({ itemId: 'coconut', quantity: 1 });
    expect(slots[3]).toEqual({ itemId: null, quantity: 0 });
    expect(inv.getSelectedIndex()).toBe(0);
    expect(inv.getSelectedItem()).toEqual({ itemId: 'hatchet', quantity: 1 });
  });

  it('stacks items respecting maxStack across slots and overflow', () => {
    const inv = new Inventory();
    const added = inv.addItem('palm_log', 25);
    expect(added).toBe(25);
    expect(inv.countItem('palm_log')).toBe(25);

    const slots = inv.getSlots();
    expect(slots[3]).toEqual({ itemId: 'palm_log', quantity: 20 });
    expect(slots[4]).toEqual({ itemId: 'palm_log', quantity: 5 });

    // Remove across slots
    const removed = inv.removeItem('palm_log', 22);
    expect(removed).toBe(22);
    expect(inv.countItem('palm_log')).toBe(3);
  });

  it('checks and consumes building/crafting costs atomically', () => {
    const inv = new Inventory();
    inv.addItem('palm_log', 1);
    expect(inv.hasCost({ palm_log: 1, palm_frond: 1 })).toBe(false);
    expect(inv.consumeCost({ palm_log: 1, palm_frond: 1 })).toBe(false);
    expect(inv.countItem('palm_log')).toBe(1);

    inv.addItem('palm_frond', 2);
    const craftRes = inv.craft('torch');
    expect(craftRes.crafted).toBe(true);
    expect(craftRes.output).toBe('torch');
    expect(inv.countItem('torch')).toBe(1);
    expect(inv.countItem('palm_log')).toBe(0);
    expect(inv.countItem('palm_frond')).toBe(1);
  });

  it('detects raw meat and maps cook outputs', () => {
    const inv = new Inventory();
    expect(inv.getFirstRawMeat()).toBeNull();
    inv.addItem('raw_pork', 2);
    expect(inv.getFirstRawMeat()).toBe('raw_pork');
    expect(inv.getCookOutput('raw_pork')).toBe('cooked_pork');
    expect(inv.getCookOutput('stone')).toBeNull();
  });

  it('preserves overflow items and surfaces them when hotbar space frees up', () => {
    const inv = new Inventory();
    inv.addItem('palm_log', 1);
    inv.addItem('palm_frond', 1);
    inv.addItem('stone', 1);
    inv.addItem('mushroom_red', 1);
    inv.addItem('mushroom_blue', 1);
    // All 8 hotbar slots now full; add raw_chicken into overflow
    inv.addItem('raw_chicken', 2);
    expect(inv.countItem('raw_chicken')).toBe(2);
    expect(inv.getFirstRawMeat()).toBe('raw_chicken');

    // Free slot 2 (coconut)
    inv.selectSlot(2);
    inv.removeItem('coconut', 1);
    expect(inv.getSlots()[2]).toEqual({ itemId: 'raw_chicken', quantity: 2 });

    inv.reset();
    expect(inv.countItem('raw_chicken')).toBe(0);
    expect(inv.countItem('coconut')).toBe(1);
  });
});
