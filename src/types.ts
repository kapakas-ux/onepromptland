export type ItemId =
  | 'hatchet'
  | 'hammer'
  | 'torch'
  | 'palm_log'
  | 'palm_frond'
  | 'stone'
  | 'coconut'
  | 'mushroom_red'
  | 'mushroom_blue'
  | 'raw_beef'
  | 'cooked_beef'
  | 'raw_pork'
  | 'cooked_pork'
  | 'raw_chicken'
  | 'cooked_chicken';

export type BuildingType =
  | 'foundation'
  | 'wall'
  | 'doorway'
  | 'roof'
  | 'leanto'
  | 'campfire'
  | 'fence'
  | 'standing_torch';

export type AnimalSpecies = 'cow' | 'pig' | 'chicken' | 'seagull';

export type TerrainBiome =
  | 'seabed'
  | 'wet_sand'
  | 'sand'
  | 'grass'
  | 'rock'
  | 'spring_bed';

export type SurfaceType = 'sand' | 'grass' | 'wood' | 'water';

export interface Vec2 {
  x: number;
  z: number;
}

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export type ItemCost = Partial<Record<ItemId, number>>;

export interface ItemDef {
  id: ItemId;
  name: string;
  shortName: string;
  icon: string;
  category: 'tool' | 'resource' | 'food' | 'mushroom';
  maxStack: number;
  edible?: boolean;
  hunger?: number;
  thirst?: number;
  warmth?: number;
  hallucinationStrength?: number;
  hallucinationDuration?: number;
  cookOutput?: ItemId;
  fuelValue?: number;
}

export interface InventorySlot {
  itemId: ItemId | null;
  quantity: number;
}

export interface HallucinationState {
  remainingSeconds: number;
  totalSeconds: number;
  peakStrength: number;
  intensity: number;
  phase: 'none' | 'onset' | 'peak' | 'comedown';
}

export interface VitalsState {
  health: number;
  hunger: number;
  thirst: number;
  warmth: number;
  bodyTempC: number;
  ambientTempC: number;
  wetness: number;
  fireWarmth: number;
  shelterFactor: number;
  timeOfDay: number;
  day: number;
  alive: boolean;
  causeOfDeath: string | null;
  hallucination: HallucinationState;
}

export interface BuildingRecipe {
  type: BuildingType;
  name: string;
  shortName: string;
  cost: ItemCost;
  width: number;
  depth: number;
  height: number;
  description: string;
}

export interface PlacedStructure {
  id: string;
  type: BuildingType;
  x: number;
  y: number;
  z: number;
  yaw: number;
}

export interface GameStats {
  daysSurvived: number;
  treesFelled: number;
  structuresBuilt: number;
  firesLit: number;
  mushroomsEaten: number;
  animalsHunted: number;
}

export interface MilestonesState {
  gatheredMaterials: boolean;
  drankFreshWater: boolean;
  builtCampfire: boolean;
  builtShelter: boolean;
  survivedNight: boolean;
}
