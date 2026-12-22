export interface McVersion {
  id: number;
  name: string;
}

export interface FeatureInfo {
  id: number;
  key: string;
  dim: number;
}

/** 一座古城的箱子求值结果（ancientCityChests op）。 */
export interface CityChest {
  x: number;
  y: number;
  z: number;
  kind: number;
  silence: boolean;
  ward: boolean;
  swiftSneakLevels: number[];
  goldenApples: number;
  /** Music disc/fragment bits, see `LOOT_DISC` in map.ts. */
  discKinds: number;
  /** Banner/egg/golden-apple bits, see `LOOT_MISC` in map.ts. */
  miscKinds: number;
  discFragments: number;
  lootSeed: string;
}

export interface CityChestInfo {
  x: number;
  z: number;
  chunkX: number;
  chunkZ: number;
  exists: boolean;
  pieces: number;
  bounds: Bounds3;
  chests: CityChest[];
}

export interface Placed {
  type: number;
  x: number;
  z: number;
  variant?: number;
  /** World Y when known (overworld fossils). */
  y?: number;
  /** Terrain height gate failed; icon is drawn translucent. */
  heightRejected?: boolean;
  /** Nether fortress full bounds and every generated piece (only for fortresses). */
  large?: Bounds3;
  pieces?: Bounds3[];
}

export interface Bounds3 {
  minX: number;
  minY: number;
  minZ: number;
  maxX: number;
  maxY: number;
  maxZ: number;
}

export interface StructureBoundsData {
  large: Bounds3;
  start?: Bounds3;
  small?: Bounds3;
  pieces?: Bounds3[];
}

/** One host room that contains at least one trial cage; already padded by one block. */
export interface TrialFrame extends Bounds3 {
  spawners: number;
  slowSpawners: number;
}

/** One trial spawner cage; `slow` marks the slow-spawner pool. */
export interface TrialSpawner {
  x: number;
  y: number;
  z: number;
  slow: boolean;
}

/**
 * Portal room data for one stronghold, from the `strongholdPortals` op.
 *
 * Y is exact. The backend ports vanilla's `StrongholdPieces` and reproduces the
 * post-layout vertical placement (`moveBelowSeaLevel`), which depends only on
 * the constant sea level / min Y and the layout RNG state — never on the terrain
 * heightmap — so the reported Y is the real world Y rather than an estimate.
 */
export interface StrongholdPortalInfo {
  x: number;
  z: number;
  chunkX: number;
  chunkZ: number;
  /** Portal room was generated and located. */
  ok: boolean;
  /** Piece cap hit before the portal room was found; coordinates unusable. */
  truncated: boolean;
  pieces: number;
  /** Inclusive bounds of the 3x3 end_portal block area (ok only). */
  portalX?: number;
  portalZ?: number;
  /** World Y of the 3x3 end portal frame (ok only). Exact. */
  portalY?: number;
  /** World Y bounds of the whole portal room (ok only). Exact. */
  roomMinY?: number;
  roomMaxY?: number;
  /** True when Y came from the exact vertical-placement model. */
  yExact?: boolean;
  frame?: { minX: number; minZ: number; maxX: number; maxZ: number };
  /** Whole-stronghold planar coverage (union of every piece). */
  footprint?: { minX: number; minZ: number; maxX: number; maxZ: number; area: number };
  /** Eyes already generated (0..12); null when the version predates the salt config. */
  eyes?: number | null;
}

/** One decorated pot that holds a Creator music box. */
export interface TrialCreatorPot {
  x: number;
  y: number;
  z: number;
  lootSeed: string;
  /** 陶片位掩码（loots::LootSherdBits）；0 = 无纹样（Creator 八音盒陶罐）。 */
  sherd: number;
  /** 该陶罐的 corridor 战利品表会掉落 Creator 八音盒。 */
  creator: boolean;
}

/** Per-chamber map overlay data returned by the `trialChambers` op. */
export interface TrialChamberInfo {
  x: number;
  z: number;
  chunkX: number;
  chunkZ: number;
  exists: boolean;
  pieces: number;
  /** Outermost extent of every piece, already padded by one block. */
  bounds: Bounds3;
  frames: TrialFrame[];
  spawners: TrialSpawner[];
  /** Decorated pots whose loot roll yields `music_disc_creator_music_box`. */
  pots: TrialCreatorPot[];
}


declare global {
  interface Window {
    /**
     * Injected by the desktop shell (native/host/web/bridge.js). Routes an op to
     * the engine and resolves with its JSON result (binary ops resolve to a
     * Uint8Array). Undefined when the page runs in a plain browser.
     */
    __AIO_RPC__?: (op: string, args?: unknown) => Promise<unknown>;
  }
}

export function call<T>(op: string, args?: unknown): Promise<T> {
  const rpc = window.__AIO_RPC__;
  if (typeof rpc !== 'function') {
    return Promise.reject(new Error('native-host-unavailable'));
  }
  return rpc(op, args) as Promise<T>;
}

/** lootChests op：一个结构实例里所有箱子的战利品判定。 */
export interface LootChest {
  x: number;
  /** 0 = 该结构/版本没有精确 Y。 */
  y: number;
  z: number;
  trim: boolean;
  /** Silence armor trim, drawn with the highest highlight. */
  silence: boolean;
  /** Ward armor trim (ancient city). */
  ward: boolean;
  netheriteUpgrade: boolean;
  goldenApples: number;
  snifferEgg: boolean;
  /** Piglin banner pattern ("snout" shape) found in this chest. */
  piglinBanner: boolean;
  /** 纹饰位掩码，见 loots::TrimKind；0 = 无。 */
  trimKinds: number;
  /** 唱片/碎片位掩码，见 `LOOT_DISC`。 */
  discKinds: number;
  /** 杂项位掩码，见 `LOOT_MISC`。 */
  miscKinds: number;
  /** 陶片位掩码，见 `LOOT_SHERD`（loots::LootSherdBits）。 */
  sherdKinds: number;
  discFragments: number;
  /** 0 = chest, 1 = barrel, 2 = decorated pot, 3 = suspicious block. */
  container: number;
  /** 箱子矿车等近似坐标（废弃矿井）。 */
  approximate: boolean;
  /** 迅捷潜行等级，每本一项。 */
  swiftSneakLevels: number[];
}

export interface MonumentSpongeRoom {
  x: number;
  y: number;
  z: number;
}

export interface MonumentSpongeInfo {
  x: number;
  z: number;
  rooms: number;
  spongeRooms: number;
  rooms3d: MonumentSpongeRoom[];
}

export interface LootChestInfo {
  type: number;
  x: number;
  z: number;
  exists: boolean;
  pieces: number;
  /** 该结构是否有目标战利品（沙漠神殿/丛林神殿只用这个字段）。 */
  hasLoot: boolean;
  /** 前哨站是否放置了悦灵笼子（1.19+）。 */
  hasAllay: boolean;
  /** Number of allay cage feature pieces, when detection was evaluated. */
  allayCages: number;
  /** 0 无 / 1 纹饰 / 2 下界合金 / 3 嗅探蛋 / 4 附魔金苹果 / 5 旗帜图案 / 6 唱片 / 7 陶片 */
  lootKind: number;
  /** 仅提示型的命中明细（可与 lootKind 同时为真）。 */
  hasTrim: boolean;
  hasNetherite: boolean;
  hasSnifferEgg: boolean;
  hasGoldenApple: boolean;
  /** Piglin banner pattern found in any evaluated chest of this structure. */
  hasPiglinBanner: boolean;
  /** 本结构所有目标箱的 trimKinds 并集（结构图标右下角的模板角标）。 */
  trimKinds: number;
  /** 本结构所有目标箱的唱片/碎片并集。 */
  discKinds: number;
  /** 本结构所有目标箱的杂项并集。 */
  miscKinds: number;
  /** 本结构所有目标箱/方块的陶片并集（loots::LootSherdBits）。 */
  sherdKinds: number;
  /** 本结构所有目标箱的 disc_fragment_5 总数。 */
  discFragments: number;
  /** 1 杂项 / 2 模板 / 4 唱片 / 8 陶片（loots::LootCategoryBits）。 */
  categoryMask: number;
  /** 该结构的箱子坐标/判定是近似值（废弃矿井）。 */
  approximate: boolean;
  /** false = 该结构的结果仍是近似值（海底遗迹嗅探蛋、废弃矿井）。 */
  reliable: boolean;
  chests: LootChest[];
}
