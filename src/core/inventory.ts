import { InventorySlot, ItemCost, ItemDef, ItemId } from '../types';

export const HOTBAR_SIZE = 8;

export const ITEM_DEFS: Record<ItemId, ItemDef> = {
  hatchet: {
    id: 'hatchet',
    name: 'Stone Hatchet',
    shortName: 'Hatchet',
    icon: '🪓',
    category: 'tool',
    maxStack: 1,
  },
  hammer: {
    id: 'hammer',
    name: 'Builder Hammer',
    shortName: 'Hammer',
    icon: '🔨',
    category: 'tool',
    maxStack: 1,
  },
  torch: {
    id: 'torch',
    name: 'Hand Torch',
    shortName: 'Torch',
    icon: '🔥',
    category: 'tool',
    maxStack: 1,
    fuelValue: 30,
  },
  palm_log: {
    id: 'palm_log',
    name: 'Palm Log',
    shortName: 'Log',
    icon: '🪵',
    category: 'resource',
    maxStack: 20,
    fuelValue: 45,
  },
  palm_frond: {
    id: 'palm_frond',
    name: 'Palm Frond',
    shortName: 'Frond',
    icon: '🌿',
    category: 'resource',
    maxStack: 24,
    fuelValue: 18,
  },
  stone: {
    id: 'stone',
    name: 'Island Stone',
    shortName: 'Stone',
    icon: '🪨',
    category: 'resource',
    maxStack: 24,
  },
  coconut: {
    id: 'coconut',
    name: 'Fresh Coconut',
    shortName: 'Coconut',
    icon: '🥥',
    category: 'food',
    maxStack: 10,
    edible: true,
    hunger: 16,
    thirst: 26,
  },
  mushroom_red: {
    id: 'mushroom_red',
    name: 'Crimson Island Cap',
    shortName: 'Red Cap',
    icon: '🍄',
    category: 'mushroom',
    maxStack: 12,
    edible: true,
    hunger: 8,
    thirst: 4,
    hallucinationStrength: 0.72,
    hallucinationDuration: 42,
  },
  mushroom_blue: {
    id: 'mushroom_blue',
    name: 'Azure Mooncap',
    shortName: 'Blue Cap',
    icon: '💠',
    category: 'mushroom',
    maxStack: 12,
    edible: true,
    hunger: 6,
    thirst: 8,
    hallucinationStrength: 0.92,
    hallucinationDuration: 55,
  },
  raw_beef: {
    id: 'raw_beef',
    name: 'Raw Beef',
    shortName: 'Raw Beef',
    icon: '🥩',
    category: 'food',
    maxStack: 10,
    edible: true,
    hunger: 12,
    thirst: -6,
    cookOutput: 'cooked_beef',
  },
  cooked_beef: {
    id: 'cooked_beef',
    name: 'Seared Steak',
    shortName: 'Steak',
    icon: '🍖',
    category: 'food',
    maxStack: 10,
    edible: true,
    hunger: 42,
    warmth: 6,
  },
  raw_pork: {
    id: 'raw_pork',
    name: 'Raw Pork',
    shortName: 'Raw Pork',
    icon: '🥓',
    category: 'food',
    maxStack: 10,
    edible: true,
    hunger: 10,
    thirst: -5,
    cookOutput: 'cooked_pork',
  },
  cooked_pork: {
    id: 'cooked_pork',
    name: 'Roasted Pork',
    shortName: 'Pork',
    icon: '🍗',
    category: 'food',
    maxStack: 10,
    edible: true,
    hunger: 38,
    warmth: 5,
  },
  raw_chicken: {
    id: 'raw_chicken',
    name: 'Raw Poultry',
    shortName: 'Raw Bird',
    icon: '🍗',
    category: 'food',
    maxStack: 10,
    edible: true,
    hunger: 9,
    thirst: -4,
    cookOutput: 'cooked_chicken',
  },
  cooked_chicken: {
    id: 'cooked_chicken',
    name: 'Grilled Poultry',
    shortName: 'Poultry',
    icon: '🍲',
    category: 'food',
    maxStack: 10,
    edible: true,
    hunger: 32,
    warmth: 4,
  },
};

export interface CraftRecipe {
  id: string;
  output: ItemId;
  outputQty: number;
  name: string;
  description: string;
  cost: ItemCost;
}

export const CRAFT_RECIPES: CraftRecipe[] = [
  {
    id: 'torch',
    output: 'torch',
    outputQty: 1,
    name: 'Hand Torch',
    description: 'Provides warm light in the dark and wards off chill.',
    cost: {
      palm_log: 1,
      palm_frond: 1,
    },
  },
];

export class Inventory {
  private slots: InventorySlot[] = [];
  private overflow: InventorySlot[] = [];
  private selectedIndex = 0;

  constructor() {
    this.reset();
  }

  reset(): void {
    this.slots = Array.from({ length: HOTBAR_SIZE }, () => ({
      itemId: null,
      quantity: 0,
    }));
    this.slots[0] = { itemId: 'hatchet', quantity: 1 };
    this.slots[1] = { itemId: 'hammer', quantity: 1 };
    this.slots[2] = { itemId: 'coconut', quantity: 1 };
    this.overflow = [];
    this.selectedIndex = 0;
  }

  getSlots(): readonly InventorySlot[] {
    return this.slots.map((s) => ({ ...s }));
  }

  getSelectedIndex(): number {
    return this.selectedIndex;
  }

  selectSlot(index: number): void {
    if (!Number.isFinite(index)) return;
    this.selectedIndex = Math.max(0, Math.min(HOTBAR_SIZE - 1, Math.floor(index)));
  }

  getSelectedItem(): InventorySlot {
    const slot = this.slots[this.selectedIndex];
    return slot ? { ...slot } : { itemId: null, quantity: 0 };
  }

  addItem(itemId: ItemId, quantity = 1): number {
    const amt = Math.floor(quantity);
    if (amt <= 0) return 0;

    const maxStack = ITEM_DEFS[itemId].maxStack;
    let remaining = amt;

    // 1. Stack onto existing matching hotbar slots
    for (const slot of this.slots) {
      if (remaining <= 0) break;
      if (slot.itemId === itemId && slot.quantity < maxStack) {
        const space = maxStack - slot.quantity;
        const add = Math.min(space, remaining);
        slot.quantity += add;
        remaining -= add;
      }
    }

    // 2. Stack onto existing overflow slots
    for (const slot of this.overflow) {
      if (remaining <= 0) break;
      if (slot.itemId === itemId && slot.quantity < maxStack) {
        const space = maxStack - slot.quantity;
        const add = Math.min(space, remaining);
        slot.quantity += add;
        remaining -= add;
      }
    }

    // 3. Fill empty hotbar slots
    for (const slot of this.slots) {
      if (remaining <= 0) break;
      if (slot.itemId === null || slot.quantity === 0) {
        const add = Math.min(maxStack, remaining);
        slot.itemId = itemId;
        slot.quantity = add;
        remaining -= add;
      }
    }

    // 4. Fill overflow slots if hotbar is full
    while (remaining > 0) {
      const add = Math.min(maxStack, remaining);
      this.overflow.push({ itemId, quantity: add });
      remaining -= add;
    }

    return amt - remaining;
  }

  removeItem(itemId: ItemId, quantity = 1): number {
    const amt = Math.floor(quantity);
    if (amt <= 0) return 0;

    let remaining = amt;

    // Prioritize selected slot if it holds the item
    const sel = this.slots[this.selectedIndex];
    if (sel && sel.itemId === itemId && sel.quantity > 0) {
      const take = Math.min(sel.quantity, remaining);
      sel.quantity -= take;
      remaining -= take;
      if (sel.quantity <= 0) {
        sel.itemId = null;
        sel.quantity = 0;
      }
    }

    // Then scan hotbar slots
    for (const slot of this.slots) {
      if (remaining <= 0) break;
      if (slot.itemId === itemId && slot.quantity > 0) {
        const take = Math.min(slot.quantity, remaining);
        slot.quantity -= take;
        remaining -= take;
        if (slot.quantity <= 0) {
          slot.itemId = null;
          slot.quantity = 0;
        }
      }
    }

    // Then scan overflow slots
    for (let i = 0; i < this.overflow.length && remaining > 0; i++) {
      const slot = this.overflow[i];
      if (slot.itemId === itemId && slot.quantity > 0) {
        const take = Math.min(slot.quantity, remaining);
        slot.quantity -= take;
        remaining -= take;
      }
    }

    this.overflow = this.overflow.filter((s) => s.itemId !== null && s.quantity > 0);
    this.pullOverflowToHotbar();

    return amt - remaining;
  }

  private pullOverflowToHotbar(): void {
    if (this.overflow.length === 0) return;

    for (const slot of this.slots) {
      if (this.overflow.length === 0) break;
      if (slot.itemId === null || slot.quantity === 0) {
        const next = this.overflow.shift();
        if (next && next.itemId) {
          slot.itemId = next.itemId;
          slot.quantity = next.quantity;
        }
      }
    }
  }

  countItem(itemId: ItemId): number {
    let total = 0;
    for (const slot of this.slots) {
      if (slot.itemId === itemId) total += slot.quantity;
    }
    for (const slot of this.overflow) {
      if (slot.itemId === itemId) total += slot.quantity;
    }
    return total;
  }

  hasCost(cost: ItemCost): boolean {
    for (const [key, req] of Object.entries(cost)) {
      if (req === undefined || req <= 0) continue;
      if (this.countItem(key as ItemId) < req) {
        return false;
      }
    }
    return true;
  }

  consumeCost(cost: ItemCost): boolean {
    if (!this.hasCost(cost)) return false;
    for (const [key, req] of Object.entries(cost)) {
      if (req === undefined || req <= 0) continue;
      this.removeItem(key as ItemId, req);
    }
    return true;
  }

  getFirstRawMeat(): ItemId | null {
    for (const slot of this.slots) {
      if (slot.itemId && slot.quantity > 0 && ITEM_DEFS[slot.itemId].cookOutput) {
        return slot.itemId;
      }
    }
    for (const slot of this.overflow) {
      if (slot.itemId && slot.quantity > 0 && ITEM_DEFS[slot.itemId].cookOutput) {
        return slot.itemId;
      }
    }
    return null;
  }

  getCookOutput(itemId: ItemId): ItemId | null {
    return ITEM_DEFS[itemId]?.cookOutput ?? null;
  }

  craft(recipeId: string): { crafted: boolean; output?: ItemId; message: string } {
    const recipe = CRAFT_RECIPES.find((r) => r.id === recipeId);
    if (!recipe) {
      return { crafted: false, message: `Unknown recipe: ${recipeId}` };
    }
    if (!this.hasCost(recipe.cost)) {
      const missing = Object.entries(recipe.cost)
        .filter(([id, req]) => (req ?? 0) > this.countItem(id as ItemId))
        .map(([id, req]) => `${(req ?? 0) - this.countItem(id as ItemId)} ${ITEM_DEFS[id as ItemId].shortName}`)
        .join(', ');
      return { crafted: false, message: `Missing materials: ${missing}` };
    }

    this.consumeCost(recipe.cost);
    this.addItem(recipe.output, recipe.outputQty);
    return {
      crafted: true,
      output: recipe.output,
      message: `Crafted ${recipe.name}!`,
    };
  }
}
