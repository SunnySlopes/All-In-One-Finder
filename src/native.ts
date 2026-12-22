import { runLockOwner, setRunLockOwner } from './run-lock';
import type { SearcherId } from './searchers';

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

/** Click-time swamp hut footprint average Y from `swampHutHeight`. */
export interface SwampHutHeightInfo {
  x: number;
  z: number;
  /** Footprint average height (sum/63). */
  y: number;
  /** Real swamp biome gate (Structure.isValidBiome). */
  canGenerate: boolean;
}

export interface SearchHit {
  seed: string;
  x: number;
  z: number;
  total: number;
  cave: number;
  river: number;
  ratio: number;
}

export interface SearchStatus {
  running: boolean;
  done: boolean;
  paused: boolean;
  phase: number;
  current: number;
  total: number;
  seedIndex: number;
  seedCount: number;
  /** AFK / shell-centre Y resolved for this run (also the /tp height). */
  afkY: number;
  /** Display denominator: full shell cell count of the sampled window. */
  fullArea: number;
  /** "gpu" while the OpenCL coarse backend evaluated the phase-1 noise. */
  scanBackend: string;
  /** Why the GPU path was skipped ("no-opencl", "no-device", ...); empty otherwise. */
  gpuReason: string;
  /** OpenCL device name when the GPU scan ran. */
  gpuDevice: string;
  error: string;
  hits: SearchHit[];
}

export interface SlimeHit {
  seed: string;
  x: number;
  z: number;
  area: number;
  areaEquiv: number;
  chunks: number;
}

export interface SlimeStatus {
  running: boolean;
  done: boolean;
  paused: boolean;
  stage: number;
  current: number;
  total: number;
  tilesDone: number;
  tilesTotal: number;
  seedIndex: number;
  seedCount: number;
  error: string;
  hits: SlimeHit[];
}

export interface NoSlimeHit {
  seed: string;
  x: number;
  z: number;
  area: number;
  slime: number;
  chunks: number;
  avoidX: number;
  avoidY: number;
}

export interface NoSlimeStatus {
  running: boolean;
  done: boolean;
  paused: boolean;
  stage: number;
  current: number;
  total: number;
  elapsedMs: number;
  seedIndex: number;
  seedCount: number;
  error: string;
  hits: NoSlimeHit[];
}

export interface NoSlimeBiomeInfo {
  id: number;
  name: string;
}

export interface DungeonSpawnerHit {
  x: number;
  y: number;
  z: number;
  xr: number;
  zr: number;
  mob: number;
  layer: number;
  source: number;
}

export interface DungeonHit {
  seed: string;
  x: number;
  y: number;
  z: number;
  xr: number;
  zr: number;
  mob: number;
  layer: number;
  source: number;
  cluster: boolean;
  links: number;
  originDistance: number;
  spawners: DungeonSpawnerHit[];
}

export interface DungeonStatus {
  running: boolean;
  done: boolean;
  paused: boolean;
  pausePending: boolean;
  tiled: boolean;
  tileIndex: number;
  tileTotal: number;
  seedIndex: number;
  seedCount: number;
  error: string;
  hits: DungeonHit[];
}

export interface WitchHit {
  seed: string;
  x: number;
  z: number;
  /** avg_y：footprint 平均高度，也是结果里的 Y。 */
  y: number;
  dir: number;
  sizeX: number;
  sizeZ: number;
  wet: number;
  flooded: number;
  reject: number;
}

export interface WitchStatus {
  running: boolean;
  done: boolean;
  paused: boolean;
  current: number;
  total: number;
  seedIndex: number;
  seedCount: number;
  error: string;
  hits: WitchHit[];
}

export interface FlowerHit {
  seed: string;
  x: number;
  z: number;
  sideX: number;
  sideZ: number;
  flowerArea: number;
  paleArea: number;
  swampArea: number;
  flowerX: number;
  flowerY: number;
  flowerZ: number;
  paleX: number;
  paleZ: number;
  swampX: number;
  swampZ: number;
  /** 'X', 'Z' or '' for a square window. */
  orient: string;
  nether: string;
  bonus: string;
}

export interface FlowerStatus {
  running: boolean;
  done: boolean;
  paused: boolean;
  /** 0 = prepare, 1 = climate screen, 2 = merge tail, 3 = verify. */
  phase: number;
  current: number;
  total: number;
  phaseCurrent: number;
  phaseTotal: number;
  overallCurrent: number;
  overallTotal: number;
  /** Large range searched in tiles: the bar counts completed tiles. */
  tiled: boolean;
  /** Completed tiles of a tiled search (0 when not tiled). */
  tileIndex: number;
  /** Total tiles of a tiled search (0 when not tiled). */
  tileTotal: number;
  /** Pause requested while the running tile is still finishing. */
  pausePending: boolean;
  seedIndex: number;
  seedCount: number;
  error: string;
  hits: FlowerHit[];
}

export interface TrialHit {
  seed: string;
  x: number;
  z: number;
  /** Number of trial chambers that contributed spawners. */
  structures: number;
  /** Total spawners inside the statistics area (fast + slow). */
  spawners: number;
  fastSpawners: number;
  slowSpawners: number;
  /** fast + slow * conversionRatio, rounded to one decimal by the host. */
  converted: number;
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

export interface TrialStatus {  running: boolean;
  done: boolean;
  paused: boolean;
  /** Pause requested; waiting for the in-flight shard to finish. */
  pausing: boolean;
  /** 0 = prepare, 1 = shard scan/cluster, 2 = finished. */
  phase: number;
  current: number;
  total: number;
  candidates: number;
  layouts: number;
  pruned: number;
  found: number;
  chunks: number;
  elapsedMs: number;
  seedIndex: number;
  seedCount: number;
  truncated: boolean;
  /** Pause/stop asked the engine to save a checkpoint and that write failed. */
  checkpointFailed: boolean;
  error: string;
  hits: TrialHit[];
}

export interface GeodeChunkInfo {
  /** False when the geode engine is missing or generation failed. */
  ok?: boolean;
  exists: boolean;
  /** 该晶洞的全部母岩（最大口径）。 */
  budding: number;
  /** 常见下限：同批加载下会落地的数量。 */
  buddingRealistic: number;
  /** 下限：任何加载顺序下都必然落地。 */
  buddingLower: number;
}

export interface GeodeHit {
  seed: string;
  x: number;
  z: number;
  /** 预计活跃母岩数（主排序键；复核后为复核值）。 */
  budding: number;
  /** 活跃晶洞数（仅展示）。 */
  geodes: number;
  /** 该点已用 evaluate()/refine_center() 逐块重算。 */
  verified: boolean;
  /** 复核前的榜单值；与复核值一致时为 -1。 */
  listedBudding: number;
  listedGeodes: number;
  /**
   * 精确复核的三值口径（数值大小：estimate >= upper >= lower）。
   * 仅在 verified 为真时有意义；budding 保持为引擎原预测值。
   *   estimate —— 不带 &&bounded 的最大取值（未复核时会输出的原值）
   *   upper    —— 带 &&bounded 的顺序模型确定值
   *   lower    —— own_budding，仅本区块内必然落地的母岩
   */
  buddingEstimate: number;
  buddingUpper: number;
  buddingLower: number;
  /**
   * 常见加载口径的下限：把「写入无晶洞目标区块」也算成功。
   * 同批加载时成立；分批加载/回访时目标区块可能先封存，真实值会跌回
   * buddingLower。因此它是典型值，不是下界。
   */
  buddingLowerRealistic: number;
}

export interface GeodeStatus {
  running: boolean;
  done: boolean;
  paused: boolean;
  /** 暂停请求已发出，等待当前工作单元到检查点。 */
  pausing: boolean;
  stopping: boolean;
  /** 本次运行被用户停止；结果已清空，全图断点仍保留。 */
  stopped: boolean;
  truncated: boolean;
  /** 'scan' | 'stone' | 'simulate' | 'rank' | 'verify' | 'done' */
  phase: string;
  phaseIndex: number;
  /** 4 = scan/stone/simulate/rank；5 = 单种子再加 verify。 */
  phaseCount: number;
  current: number;
  total: number;
  verifyDone: number;
  verifyTotal: number;
  verified: number;
  verifyMismatch: number;
  seedIndex: number;
  seedCount: number;
  autoBudget: boolean;
  /** 实际传给引擎的候选预算；0 = 完整候选。 */
  prefilter: number;
  /** 本次是否从区域断点恢复（全图）。 */
  resumed: boolean;
  /** 当前阶段预计剩余秒数；-1 = 计算中。 */
  etaSeconds: number;
  scanBackend: string;
  /** Why the GPU scan was skipped ("no-opencl" | "no-device"); empty when it ran. */
  gpuReason: string;
  /** OpenCL device name when the GPU scan ran. */
  gpuDevice: string;
  approximate: boolean;
  backend: string;
  elapsedMs: number;
  error: string;
  hits: GeodeHit[];
}

export interface RiverHit {
  seed: string;
  x: number;
  z: number;
  /** 地图跳转高度：采样窗口（yMin..yMax）的中线。 */
  sampleY: number;
  /** 等效河流面积 = 河流面积 + 溶洞面积 / 折算系数（层均口径）。 */
  river: number;
  /** 等效溶洞面积 = 溶洞面积 + 折算系数 × 河流面积（层均口径）。 */
  cave: number;
  /** 河流面积：区域内河流群系格数 ÷ 统计层数（不折算）。 */
  rawRiver: number;
  /** 溶洞面积：区域内溶洞群系格数 ÷ 统计层数（不折算）。 */
  rawCave: number;
  /** 实际统计层数（挂机Y±24 裁剪后）。 */
  layers: number;
  score: number;
  /** 是否展示纯溶洞面积：最低 Y ≤ 57 且挂机 Y ≤ 80。
   * false 时结果卡隐藏纯溶洞面积，仍保留等效溶洞面积。 */
  hasCave: boolean;
  /** 本次搜索的折算系数（默认 4880/7011），供结果卡统一口径使用。 */
  caveConversion?: number;
}

/** 引擎 validate() 的提示码，前端按 code 取文案。 */
export const RIVER_WARN_SPAN_GT_24 = 1;
export const RIVER_WARN_YMIN_GT_NEG58 = 2;

export interface RiverWarning {
  code: number;
  text: string;
}

export interface RiverStatus {
  running: boolean;
  done: boolean;
  paused: boolean;
  stage: number;
  current: number;
  total: number;
  seedIndex: number;
  seedCount: number;
  error: string;
  hits: RiverHit[];
  /** 动态分母：本配置（已按挂机Y±24 裁剪）下的球壳层均格数。 */
  fullArea: number;
  warnings: RiverWarning[];
  /** 本次搜索是否为纯河流模式（决定结果卡第一行显示哪个等效面积）。 */
  pureRiver?: boolean;
  /** 本次搜索使用的折算系数（默认 4880/7011）。 */
  caveConversion?: number;
}

export interface RiverVersion {
  label: string;
  mc: number;
}

export interface MonumentHit {
  seed: string;
  x: number;
  z: number;
  dx: number;
  dz: number;
  count: number;
  area: number;
  lowEfficiency: number;
  oceanType: number;
  /** 4 个检查点出现的海洋温度位掩码：1 冰冻 / 2 冷水 / 4 普通 / 8 温水 / 16 暖水。 */
  oceanTypes: number;
  x2: number;
  z2: number;
  singleX: number;
  singleZ: number;
  singleArea: number;
  areaMax: number;
  areaMaxX: number;
  areaMaxZ: number;
  dual: number;
  mode: number;
}

export interface MonumentStatus {
  running: boolean;
  done: boolean;
  paused: boolean;
  current: number;
  total: number;
  seedIndex: number;
  seedCount: number;
  error: string;
  hits: MonumentHit[];
}

export interface FortressHit {
  seed: string;
  x: number;
  y: number;
  z: number;
  crossings: number;
  spanX: number;
  spanY: number;
  spanZ: number;
  area: number;
}

export interface FortressStatus {
  running: boolean;
  done: boolean;
  paused: boolean;
  current: number;
  total: number;
  seedIndex: number;
  seedCount: number;
  error: string;
  hits: FortressHit[];
}

function seedText(value: bigint | number | string): string {
  return typeof value === 'bigint' ? value.toString() : String(value);
}

const HIT_POLL_OPS = new Set([
  'searchPoll',
  'slimeFarmPoll',
  'noslimePoll',
  'witchSearchPoll',
  'riverSearchPoll',
  'flowerFarmPoll',
  'trialPoll',
  'geodePoll',
  'fortressSearchPoll',
  'multiMonumentSearchPoll',
  'doubleMonumentSearchPoll',
  'dungeonPoll',
]);

/** start RPC → 该搜索器在全局占用里的 id。 */
const START_OWNER: Record<string, (args: Record<string, unknown> | undefined) => SearcherId> = {
  searchStart: (args) => (args?.page === 'lowy-fast' ? 'LowYPitDripstoneCave' : 'LowYDripstoneCave'),
  slimeFarmStart: () => 'SlimeChunk',
  noslimeStart: () => 'NoSlimeChunk',
  witchSearchStart: () => 'LowYSwampHut',
  riverSearchStart: () => 'River',
  flowerFarmStart: () => 'FlowerFarm',
  trialStart: () => 'TrialSpawner',
  geodeStart: () => 'BuddingAmethyst',
  fortressSearchStart: (args) => (Number(args?.mode) === 1 ? 'NetherFortressOverall' : 'NetherFortressCross'),
  doubleMonumentSearchStart: () => 'DoubleMonument',
  multiMonumentSearchStart: () => 'MultiMonument',
  dungeonStart: () => 'Dungeon',
};

/** poll RPC → 归属该 poll 的搜索器（两个低Y tab / 两个堡垒 tab 共用一个 poll）。 */
const POLL_OWNERS: Record<string, SearcherId[]> = {
  searchPoll: ['LowYDripstoneCave', 'LowYPitDripstoneCave'],
  slimeFarmPoll: ['SlimeChunk'],
  noslimePoll: ['NoSlimeChunk'],
  witchSearchPoll: ['LowYSwampHut'],
  riverSearchPoll: ['River'],
  flowerFarmPoll: ['FlowerFarm'],
  trialPoll: ['TrialSpawner'],
  geodePoll: ['BuddingAmethyst'],
  fortressSearchPoll: ['NetherFortressCross', 'NetherFortressOverall'],
  multiMonumentSearchPoll: ['MultiMonument'],
  doubleMonumentSearchPoll: ['DoubleMonument'],
  dungeonPoll: ['Dungeon'],
};

function releaseRunLockForPoll(op: string): void {
  const owners = POLL_OWNERS[op];
  if (!owners) return;
  const current = runLockOwner();
  if (current && owners.includes(current)) setRunLockOwner(null);
}

function normalize(op: string, value: unknown): unknown {
  if (!HIT_POLL_OPS.has(op) || !value || typeof value !== 'object') return value;
  const status = value as { hits: Array<{ seed: bigint | number | string }> };
  status.hits = status.hits.map((hit) => ({ ...hit, seed: seedText(hit.seed) }));
  return status;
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
  const startOwner = START_OWNER[op];
  const isPoll = POLL_OWNERS[op] !== undefined;
  return rpc(op, args).then(
    (value) => {
      const normalized = normalize(op, value);
      if (startOwner) {
        // start 成功才占用；native 的 busy 拒绝不会走到这里。
        setRunLockOwner(startOwner(args as Record<string, unknown> | undefined));
      } else if (isPoll) {
        const status = normalized as { done?: boolean; running?: boolean; paused?: boolean } | null;
        // 暂停中的搜索同样占用：只有真正结束（done）或引擎已退出（非暂停的 running=false）
        // 才释放，否则 trial 这类“暂停即结束工作线程”的搜索会让第二个搜索乘虚而入。
        if (!status || status.done === true || (status.running === false && status.paused !== true)) {
          releaseRunLockForPoll(op);
        }
      }
      return normalized as T;
    },
    (error: unknown) => {
      // poll 失败通常意味着引擎已经不在了：释放占用，避免所有 Start 永久锁死。
      if (isPoll) releaseRunLockForPoll(op);
      throw error;
    },
  );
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
