import { escapeText, showNotice } from './dialog';
import { biomeLabel, onLocale, structureLabel, t } from './i18n';
import {
  call,
  type Bounds3,
  type FeatureInfo,
  type GeodeChunkInfo,
  type LootChest,
  type LootChestInfo,
  type McVersion,
  type MonumentSpongeInfo,
  type Placed,
  type StrongholdPortalInfo,
  type StructureBoundsData,
  type SwampHutHeightInfo,
  type TrialChamberInfo,
  type TrialCreatorPot,
  type TrialFrame,
  type TrialSpawner,
} from './native';
import {
  collectSharedSearchSeed,
  liftSharedSeedFromSearchers,
  packSharedSeedForSession,
  packSharedSeedSync,
  stripAllSearcherSeedFields,
  type PanelSeedSnapshot,
} from './search-seeds';
import { APP_VERSION } from './i18n';
import { serializeSession, type MapSessionData } from './session';
import { versionTuple } from './version-tiers';

export interface MapAreaOverlay {
  kind: 'rect' | 'circle';
  x: number;
  z: number;
  width?: number;
  height?: number;
  radius?: number;
  color?: string;
}

interface JumpOptions {
  x: number;
  z: number;
  seed?: string;
  y?: number;
  dimension?: number;
  mcVersion?: string;
  largeBiomes?: boolean;
  slimeChunks?: boolean;
  /** 打开这些结构图标（例如女巫小屋结果跳转时的 swamp_hut）。 */
  features?: string[];
  spawnCircles?: boolean;
  /** 刷怪环外圈形状；缺省 circle。square 时用 spawnOuter 半边长画方框。 */
  spawnShape?: 'circle' | 'square';
  /** 刷怪环半径；缺省 [24,128]。方形外圈时可作为内圆半径（例如排除 24）。 */
  spawnRadii?: number[];
  /** 方形外圈半边长（Chebyshev）；仅 spawnShape==='square' 时使用。 */
  spawnOuter?: number;
  /** 在刷怪环旁显示的标注（例如“半径 64”）。 */
  spawnLabel?: string;
  /** 多中心挂机圈（双假人）；优先于 spawnCircles。 */
  spawnCenters?: { x: number; z: number; radii?: number[]; shape?: 'circle' | 'square'; outer?: number }[];
  /** 只点出前两个挂机圈的中心连线中点，不画连线。 */
  spawnMidpoint?: boolean;
  /** 结果区域覆盖层；缺省会清掉上一块。 */
  areaOverlay?: MapAreaOverlay | null;
}

type SpawnOverlay = {
  x: number;
  z: number;
  shape?: 'circle' | 'square';
  /** circle 外圈/内圈半径；square 时仅画圆形内半径（如 24）。 */
  radii?: number[];
  /** square 外圈半边长。 */
  outer?: number;
  label?: string;
};

const COLORS: Record<string, string> = {
  desert_pyramid: '#d8b15a',
  jungle_temple: '#67a15a',
  swamp_hut: '#6d8a4e',
  igloo: '#d5e4ef',
  village: '#c8a05a',
  ocean_ruin: '#4f8f9a',
  shipwreck: '#8d6a45',
  monument: '#3f8f78',
  mansion: '#7a5a3a',
  outpost: '#b7b7b7',
  ruined_portal: '#8d4de0',
  ancient_city: '#6d7c90',
  treasure: '#e0c15a',
  mineshaft: '#8a8a8a',
  desert_well: '#c2a36b',
  geode: '#b07adf',
  trail_ruins: '#a07a52',
  trial_chambers: '#d0a24a',
  abandoned_camp: '#c47a4a',
  fossil: '#d8d0b8',
  stronghold: '#6d8f6d',
  slime_chunk: '#7ec850',
  dungeon_spawner: '#9aa0a6',
  spawn: '#f2f2f2',
  fortress: '#a33b3b',
  bastion: '#8a6238',
  ruined_portal_n: '#c45ad0',
  end_city: '#d7d2a4',
  end_gateway: '#7fd0c8',
};

/** Mob labels for dungeon-search overlay clicks (mirrors results.ts). */
const DUNGEON_MOB = ['skeleton', 'zombie', 'spider', 'caveSpider'] as const;

const TILE_CELLS = 128;
/**
 * Prefer clipped source-rect blits once a tile's screen size exceeds this.
 * Full-tile drawImage destinations above ~4k–8k can fail on some GPUs.
 */
const MAX_TILE_DRAW_PX = 4096;
/** Keep at most this many cached tile canvases; off-screen ones are evicted first. */
const MAX_TILE_CACHE = 768;
/** Hard cap when a huge zoomed-out view would otherwise demand thousands of canvases. */
const MAX_TILE_CACHE_CAP = 2048;
/** Terrain tiles carry an extra cave canvas plus height/mask buffers; keep fewer of them. */
const MAX_TILE_CACHE_TERRAIN = 384;
/** Only 1:1 renders terrain; every coarser zoom level stays on the biome map. */
const TERRAIN_SCALE = 1;
/** One cave cell covers 4x4 blocks, so a 128 px tile holds 32x32 cells (1:1 only). */
const CAVE_CELL_SIZE = 4;
const CAVE_CELLS = TILE_CELLS / CAVE_CELL_SIZE;
/** Cave opening classes shared with the native mask byte. */
const CAVE_WATER = 2;
const CAVE_LAVA = 3;
// Class 0 (no opening), 1 (dry opening) and 2 (water-filled opening) are part
// of the wire format but are never painted: the light-blue water fill read as
// noise on the relief, so only lava openings keep a fill. Water still feeds the
// hover readout.
const CAVE_FILL_LAVA = 'rgba(255, 140, 40, 0.65)';
/** Vanilla floods everything below this level with lava; the map paints it flat. */
const LAVA_TOP_BLOCK = -55;
const NETHER_LAVA_Y = 31;
/** Native sentinel: no liquidY for this column. */
const NO_LIQUID_Y = -32512;
/** Terrain batches request more tiles per round trip than biome batches. */
const TERRAIN_BATCH = 24;
/** Match half-core map workers (≤16): one round trip can saturate the pool. */
const BIOME_BATCH = 16;
/** Drop pending jobs that fall outside the view expanded by this many tiles. */
const PENDING_MARGIN_TILES = 1;
/** Floor / ceiling for the dynamic pending queue (active + underlay + pad). */
const MIN_PENDING = 128;
const MAX_PENDING = 512;
const ICON_SIZE = 20;
/** Temporary dungeon-search overlay markers (fixed screen px, smaller than structures). */
const DUNGEON_ICON_SIZE = 12;
/** Ocean monuments are 58x58 blocks and centered on the structure position. */
const MONUMENT_SIZE = 58;
/** Swamp huts use the same 7x9 / 9x7 footprint frame color for every visible hut. */
const SWAMP_HUT_FRAME_COLOR = '#9acd5a';
/**
 * Trial chambers: only the whole-trial outline (outermost union of all pieces,
 * padded by one block) is drawn (from 1:4); cage columns appear at 1:1.
 */
const TRIAL_FRAME_MIN_PPB = 0.25;
const TRIAL_CAGE_MIN_PPB = 1;
/** Creator pots are exact 1x1 containers; draw them at 1:1 like cages. */
const TRIAL_POT_MIN_PPB = 1;
const TRIAL_POT_ICON_SIZE = 12;
/**
 * Cubiomes Viewer `MapConfig` defaults (`structscale`):
 *   most structures → scale 32  ⇒ show when blocks2pix >= 1/32
 *   geode           → scale 16  ⇒ show when blocks2pix >= 1/16
 * Spawn + stronghold stay visible at every zoom (user requirement).
 * Loot markers UI follows terrain: hidden at 1:16 and coarser (ppb ≤ 1/16).
 */
const STRUCT_ICON_MIN_PPB = 1 / 32;
const GEODE_ICON_MIN_PPB = 1 / 16;
/** Loot checkbox / overlay only when zoomed in closer than 1:16. */
const LOOT_UI_MIN_PPB = 1 / 16;
/** Minimum pixels-per-block before a structure layer is requested / drawn. */
function structureMinPpb(key: string): number {
  if (key === 'geode') return GEODE_ICON_MIN_PPB;
  // Always-on markers (match spawn behaviour).
  if (key === 'spawn' || key === 'stronghold') return 0;
  if (key === 'slime_chunk' || key === 'loot_markers') return 0;
  return STRUCT_ICON_MIN_PPB;
}

/** 「展示战利品」总开关（native 的 kFeatures 里 id 110，dim -1 = 所有维度）。 */
const LOOT_MARKERS_ID = 110;
/**
 * 战利品图层覆盖的结构（cubiomes StructureType）：
 *   1 沙漠神殿 / 2 丛林神殿 / 4 雪屋 / 6 海底遗迹 / 7 沉船 / 9 林地府邸 / 10 前哨站 /
 *   13 远古城市 / 15 废弃矿井 / 18 下界要塞 / 19 堡垒遗迹 / 21 末地城 /
 *   24 古迹废墟 / 27 要塞
 */
const LOOT_STRUCTURE_TYPES: number[] = [
  1, // desert pyramid
  2, // jungle temple
  4, // igloo (Flurry, 26.4+)
  6, // ocean ruin
  7, // shipwreck
  9, // woodland mansion
  10, // pillager outpost
  13, // ancient city
  15, // abandoned mineshaft (Bounce)
  16, // desert well
  18, // nether fortress
  19, // bastion
  21, // end city
  24, // trail ruins
  27, // stronghold (library eye trim)
];
/**
 * 仅结构角标：地图上不画箱子/方块圆环。沙漠神殿/水井的可疑沙坐标只出现在
 * 信息卡里；丛林神殿/沉船/前哨站/雪屋仍是提示型。
 */
const LOOT_STRUCTURE_ONLY_TYPES = [1, 2, 4, 7, 10, 16];
/**
 * 箱子/方块标记的配色。只画**真正带目标战利品**的位置：既没有纹饰 / 下界合金，
 * 也没有附魔金苹果 / 嗅探兽蛋的位置一律不画，否则整张图都是无意义的点。
 */
const LOOT_CHEST_COLOR = {
  trim: '#c8a2ff',
  netherite: '#f2d16b',
  snifferEgg: '#8fd18f',
  goldenApples: '#f5c542',
  piglinBanner: '#d98cb3',
  swiftSneak: '#7fe0b0',
  /** All music discs share one color (plan §5.4). */
  disc: '#79d6e6',
  /** All 23 tracked pottery sherds share one color. */
  sherd: '#c98b5e',
};
/** loots::LootDiscBits 位序号 → 语言键 / 图标。 */
const LOOT_DISC: Record<number, { name: string; icon?: string }> = {
  0: { name: 'pigstep' },
  1: { name: 'otherside' },
  2: { name: 'relic' },
  3: { name: 'creator', icon: 'disc_creator' },
  4: { name: 'bounce', icon: 'disc_bounce' },
  5: { name: 'fragment5' },
  6: { name: 'flurry', icon: 'disc_flurry' },
};
/** UI 类别位（与 native 的 categoryMask 一致）。 */
const LOOT_CATEGORY = { misc: 1, template: 2, disc: 4, sherd: 8 } as const;
type LootCategoryKey = keyof typeof LOOT_CATEGORY;
/**
 * loots::LootSherdBits 位序号 → 语言键。bits 0-6 古迹、7-9 试炼陶罐、
 * 10-12 暖海底、13-16 寒带海底、17-20 沙漠神殿、21-22 沙漠水井。
 */
const LOOT_SHERD: Record<number, { name: string }> = {
  0: { name: 'burn' },
  1: { name: 'danger' },
  2: { name: 'friend' },
  3: { name: 'heart' },
  4: { name: 'heartbreak' },
  5: { name: 'howl' },
  6: { name: 'sheaf' },
  7: { name: 'flow' },
  8: { name: 'guster' },
  9: { name: 'scrape' },
  10: { name: 'angler' },
  11: { name: 'shelter' },
  12: { name: 'snort' },
  13: { name: 'blade' },
  14: { name: 'explorer' },
  15: { name: 'mourner' },
  16: { name: 'plenty' },
  17: { name: 'archer' },
  18: { name: 'miner' },
  19: { name: 'prize' },
  20: { name: 'skull' },
  21: { name: 'arms_up' },
  22: { name: 'brewer' },
};
/**
 * loots::TrimKind 的位序号 → 语言键 / 颜色。位掩码 = 1 << kind。
 * 0 = none，1 = ward，2 = silence，……，16 = eye。
 */
const TRIM_KIND: Record<number, { name: string; color: string }> = {
  1: { name: 'ward', color: '#c8a2ff' },
  2: { name: 'silence', color: '#ffffff' },
  3: { name: 'vex', color: '#d9c2a0' },
  4: { name: 'dune', color: '#e0c15a' },
  5: { name: 'wild', color: '#7fc07f' },
  6: { name: 'rib', color: '#e06a4a' },
  7: { name: 'spire', color: '#d7d2a4' },
  8: { name: 'snout', color: '#f2a65a' },
  9: { name: 'coast', color: '#6fb5c9' },
  10: { name: 'sentry', color: '#b7b7b7' },
  11: { name: 'wayfinder', color: '#9ad0c2' },
  12: { name: 'raiser', color: '#8fd18f' },
  13: { name: 'shaper', color: '#b7d88f' },
  14: { name: 'host', color: '#d0b7e8' },
  16: { name: 'eye', color: '#7fd0c8' },
  15: { name: 'other', color: '#c8a2ff' },
};
/** 精确坐标型战利品标记：与试炼密室笼子同风格的小圆环。 */
const LOOT_MARKER_RADIUS = 3.2;
const LOOT_MARKER_HIT_PX = 7;
const LOOT_MARKER_EDGE = 'rgba(20, 20, 20, 0.85)';
/**
 * Mineshafts are extremely common and each evaluation walks ~200 pieces; only
 * request their chests at 1:4 or closer.
 */
const MINESHAFT_LOOT_MIN_PPB = 1 / 4;
const MINESHAFT_LOOT_TARGETS = 24;
const TRIAL_DETAIL_BATCH = 8;
const TRIAL_DETAIL_MARGIN = 128;
const TRIAL_DETAIL_DEBOUNCE = 150;
/** Keep the parsed detail cache bounded while panning at 1:4. */
const TRIAL_DETAIL_CACHE = 600;
const TRIAL_FRAME_MIN_PX = 6;
const TRIAL_CAGE_HIT_PX = 7;
const TRIAL_CAGE_HOVER_PX = 6;
const TRIAL_CAGE_RADIUS = 2.5;
const TRIAL_FRAME_STROKE = 'rgba(208, 162, 74, 0.9)';
const TRIAL_FRAME_FILL = 'rgba(208, 162, 74, 0.06)';
const TRIAL_CAGE_FAST = '#ffd166';
const TRIAL_CAGE_SLOW = '#5aa9ff';
/**
 * Poll interval for the biome under the pointer. The coordinates and terrain Y
 * update synchronously on every pointer move; biomeAt is a native round trip,
 * so it is throttled (not debounced) to keep following a moving mouse.
 */
const BIOME_POLL_MS = 30;
const TRIAL_CAGE_EDGE = 'rgba(20, 20, 20, 0.8)';
/**
 * Stronghold End portals. The 3x3 end_portal area is always highlighted (no
 * zoom threshold) and is overlaid with the End portal icon at every zoom level,
 * including the closest one where the 3x3 footprint is several hundred pixels
 * wide. Only the leader line has a threshold, and that one is a world distance
 * so it doubles as the "portal overlaps the icon" test.
 */
const STRONGHOLD_PORTAL_MIN_PX = 3;
const STRONGHOLD_PORTAL_FILL = 'rgba(122, 229, 180, 0.55)';
/**
 * 末地传送门标记图标。缩放过小（3×3 不到最小像素）时单独绘制，尺寸取要塞
 * 标记（ICON_SIZE）的一半；正常/放大时作为 3×3 半透明底色的中心图标绘制，
 * 尺寸随传送门占地增大（不小于半图标，最大 64px），放大到最大时仍清晰可辨。
 */
const END_PORTAL_ICON = 'end_portal_frame_top';
/** 图标最大显示边长：16px 贴图 ×4，放大到 1:1 及以上时仍然醒目。 */
const END_PORTAL_ICON_MAX_PX = 64;
/**
 * Leader line is suppressed only when the portal genuinely sits on top of the
 * stronghold icon. That is a *world* distance test, not a pixel test: at 1:16 a
 * 55-block gap is only 3.4 px, and suppressing the line there would make zoom
 * silently change the meaning of the layer.
 */
const STRONGHOLD_LEADER_MIN_BLOCKS = 4;
const STRONGHOLD_LEADER_STROKE = 'rgba(122, 229, 180, 0.45)';
const STRONGHOLD_DETAIL_BATCH = 8;
/**
 * Portal rooms can sit well over a hundred blocks away from the start-stair
 * icon. The margin is measured around the viewport, so at deep zoom the start
 * icon must still fall inside it for the nearby portal to get its detail row.
 */
const STRONGHOLD_DETAIL_MARGIN = 384;
/**
 * At deep zoom the viewport is only a few blocks wide while the start icon is
 * dozens of blocks away. Ask for nearby stronghold starts explicitly, otherwise
 * the portal would vanish as soon as its start icon leaves the screen.
 */
const STRONGHOLD_NEARBY_MARGIN = 512;
const STRONGHOLD_DETAIL_DEBOUNCE = 150;
const STRONGHOLD_DETAIL_CACHE = 200;
const STRONGHOLD_PORTAL_HIT_PX = 7;
const SESSION_NAME = 'map';
const DEFAULT_FEATURES = [
  'swamp_hut',
  'village',
  'outpost',
  'monument',
  'stronghold',
  'spawn',
  'fortress',
  'bastion',
  'end_city',
];

/**
 * 地图版本下拉只保留 1.18 及以上（本程序只支持 Java 1.18+），并按新到旧排列。
 * 原生 `versions()` 仍返回完整列表供其他面板解析版本档位，这里只裁剪地图选择器。
 */
function mapVersions(versions: McVersion[]): McVersion[] {
  return versions
    .filter((item) => {
      const match = /^(\d+)\.(\d+)/.exec(item.name);
      if (!match) return false;
      const major = Number(match[1]);
      const minor = Number(match[2]);
      return major > 1 || (major === 1 && minor >= 18);
    })
    .reverse();
}

/**
 * Searchers and older sessions use the cubiomes data-family name for a jump
 * target; the map version list now shows the concrete profile version.
 */
const VERSION_ALIASES: Record<string, string> = {
  '1.18': '1.18.2',
  '1.19': '1.19.4',
  '1.20': '1.20.1',
  '1.20.6': '1.20.1',
};

interface MapSession {
  seed: string;
  version: string;
  dim: number;
  y: number;
  /** 地图中心坐标；旧存档没有时回落到 0,0。 */
  x: number;
  z: number;
  /** 地图缩放（pixels-per-block）；旧存档缺省保持默认 1/16。 */
  zoom?: number;
  largeBiomes: boolean;
  grid: boolean;
  terrain: boolean;
  /** Paint liquid surfaces on overworld/nether terrain (default off). */
  showLiquidSurface?: boolean;
  /** Sample overworld 1:1 biomes at the displayed solid height (default off). */
  surfaceBiomes?: boolean;
  features: string[];
  lootFilters?: { misc: boolean; template: boolean; disc: boolean; sherd: boolean };
  searchers?: Record<string, unknown>;
  /** 搜索种子公共字段（存档顶层一份；旧档可能缺省）。 */
  seedMode?: 'single' | 'list';
  seedText?: string;
  seedListPath?: string;
  /** 页面级状态（main.ts 注入），随存档一起恢复。 */
  theme?: 'dark' | 'light';
  locale?: 'zh' | 'en';
  biomeGroupScheme?: 'continentalness' | 'temperature' | 'none';
}

/** Effective native tile layer for a zoom level (see native/terrain_map.h). */
type MapLayer = 0 | 1 | 2;

/** A cached map tile: the biome/terrain bitmap plus its extra payloads. */
interface CachedTile {
  canvas: HTMLCanvasElement;
  /** Cave opening overlay canvas (layer 2, 1:1 only). */
  cave?: HTMLCanvasElement;
  /** Solid top Y per pixel (layer > 0, 1:1 only). */
  height?: Int16Array;
  /** Visible liquid surface Y per pixel (layer > 0, 1:1); sentinel -32512 = none. */
  liquidY?: Int16Array;
  /** Fluid kind per pixel matching liquidY: 0 none, 1 water, 2 lava. */
  liquidKind?: Uint8Array;
  /** Cave opening class per 4x4 cell (layer 2, 1:1 only). */
  mask?: Uint8Array;
  /** Highest fluid surface per cell for openings (layer 2, 1:1 only). */
  floodY?: Int16Array;
}

interface TileJob {
  scale: number;
  x: number;
  z: number;
  layer: MapLayer;
}

type DetailState = 'none' | 'pending' | 'ready' | 'failed';

interface SelectedStructure {
  type: number;
  key: string;
  x: number;
  z: number;
  variant: number;
  /** World Y when known (overworld fossils). */
  y?: number;
  /** Cubiomes candidate rejected by terrain height gate. */
  heightRejected?: boolean;
  large?: Bounds3;
  details: DetailState;
  /** Ocean monument: sponge-room count from the room-graph port. */
  spongeRooms?: number | null;
  /** Set when the user clicked a trial cage column instead of the chamber icon. */
  cage?: TrialCageColumn;
  /** Geode icon: generate that chunk and show its budding-amethyst counts. */
  geode?: {
    state: 'pending' | 'ready' | 'failed';
    /** 最大母岩数（该晶洞的全部母岩）。 */
    budding?: number;
    /** 常见下限母岩数（同批加载下会落地的）。 */
    buddingRealistic?: number;
    /** 下限母岩数（任何加载顺序都必然落地的）。 */
    buddingLower?: number;
  };
  /** Click-time swamp hut avg Y + biome gate (only after a successful eval). */
  swampHut?: { y: number; canGenerate: boolean };
  /** Dungeon-search overlay marker (mob/source; no deep/shallow layer). */
  dungeon?: { mob: number; source: number };
}

/** Compact portal data kept in the map cache. Y is exact (see stronghold_detail.h). */
interface StrongholdPortalDetail {
  ok: boolean;
  truncated: boolean;
  portalX: number;
  portalZ: number;
  /** World Y of the 3x3 end portal frame; exact. */
  portalY: number;
  /** World Y bounds of the whole portal room; exact. */
  roomMinY: number;
  roomMaxY: number;
  /** null when the version has no eye data. */
  eyes: number | null;
  frame: { minX: number; minZ: number; maxX: number; maxZ: number } | null;
  footprint: { minX: number; minZ: number; maxX: number; maxZ: number; area: number } | null;
}

/** All cages sharing one XZ column; drawn as a single point, listed Y by Y. */
interface TrialCageColumn {
  x: number;
  z: number;
  entries: TrialSpawner[];
  slow: boolean;
  mixed: boolean;
}

interface TrialChamberDetail {
  exists: boolean;
  pieces: number;
  frames: TrialFrame[];
  spawners: TrialSpawner[];
  /** Decorated pots containing a Creator music box. */
  pots: TrialCreatorPot[];
  /** Cages aggregated by XZ for drawing and hit-testing. */
  cages: TrialCageColumn[];
  /** Frames union, computed once for whole-chamber culling. */
  extent?: { minX: number; minZ: number; maxX: number; maxZ: number };
}

function randomMcSeed(): string {
  const words = new Uint32Array(2);
  crypto.getRandomValues(words);
  let value = (BigInt(words[0]) << 32n) | BigInt(words[1]);
  if (value >= 0x8000000000000000n) value -= 0x10000000000000000n;
  return value.toString();
}

/**
 * Match cubiomes-viewer MapView::zoom: blocks2pix in [1/2048, 128].
 * (Previously clamped to [1/256, 16], which cut off the far/near ends.)
 */
function clampZoom(value: number): number {
  return Math.min(128, Math.max(1 / 2048, value));
}

function defaultYForDim(dim: number): number {
  if (dim === -1) return 64; // nether slice default
  if (dim === 1) return 128; // end: default above full-surface threshold (Y>=75)
  return 256; // overworld surface-ish
}

/** Sample-Y clamp for the map Y box (wheel / typed values). */
function clampSampleY(dim: number, y: number): number {
  // Nether and End terrain sampling is 0..128; Overworld uses full noise range.
  if (dim === -1 || dim === 1) return Math.min(128, Math.max(0, y));
  return Math.min(320, Math.max(-64, y));
}

/** 地图页采样 Y 下拉预设（仅主世界）：常用地表与洞穴高度，输入框仍可手填任意值。 */
const Y_PRESETS = [256, 128, 64, 48, 32, 16, 0, -16, -32, -40, -48, -52, -56, -60, -64];

function parseSession(raw: string | null): MapSession | null {
  if (!raw) return null;
  try {
    const data = JSON.parse(raw) as Partial<MapSession> & { mcVersion?: unknown };
    if (typeof data.seed !== 'string' || !data.seed.trim()) return null;
    // 自动保存文件使用 version（字符串），手动导出的 session 使用 mcVersion。
    const named =
      typeof data.version === 'string' ? data.version : typeof data.mcVersion === 'string' ? data.mcVersion : '';
    const x = Number(data.x);
    const z = Number(data.z);
    const zoom = Number(data.zoom);
    const filters = data.lootFilters;
    const seed = data.seed.trim();
    const searchers = data.searchers && typeof data.searchers === 'object' ? data.searchers : undefined;
    const lifted = liftSharedSeedFromSearchers(
      searchers,
      {
        seedMode: data.seedMode === 'single' || data.seedMode === 'list' ? data.seedMode : undefined,
        seedText: typeof data.seedText === 'string' ? data.seedText : undefined,
        seedListPath: typeof data.seedListPath === 'string' ? data.seedListPath : undefined,
      },
      seed,
    );
    return {
      seed,
      version: named,
      dim: Number.isFinite(Number(data.dim)) ? Number(data.dim) : 0,
      y: Number.isFinite(Number(data.y)) ? Number(data.y) : 256,
      // 旧存档没有中心坐标：缺省 0,0（与旧版本行为一致）。
      x: Number.isFinite(x) ? Math.round(x) : 0,
      z: Number.isFinite(z) ? Math.round(z) : 0,
      zoom: Number.isFinite(zoom) && zoom > 0 ? zoom : undefined,
      largeBiomes: !!data.largeBiomes,
      grid: data.grid !== false,
      // Older sessions have no state and must stay on the biome map; the
      // retired `caves` flag from 0.9.0 is simply ignored.
      terrain: data.terrain === true,
      showLiquidSurface: data.showLiquidSurface === true,
      surfaceBiomes: data.surfaceBiomes === true,
      features: Array.isArray(data.features)
        ? data.features.filter((item): item is string => typeof item === 'string')
        : [...DEFAULT_FEATURES],
      // 旧存档没有战利品分项状态：默认四类全开。
      lootFilters: {
        misc: filters?.misc !== false,
        template: filters?.template !== false,
        disc: filters?.disc !== false,
        sherd: filters?.sherd !== false,
      },
      searchers: stripAllSearcherSeedFields(searchers),
      seedMode: lifted.seedMode,
      seedText: lifted.seedText,
      seedListPath: lifted.seedListPath,
      theme: data.theme === 'dark' || data.theme === 'light' ? data.theme : undefined,
      locale: data.locale === 'zh' || data.locale === 'en' ? data.locale : undefined,
      biomeGroupScheme:
        data.biomeGroupScheme === 'continentalness' ||
        data.biomeGroupScheme === 'temperature' ||
        data.biomeGroupScheme === 'none'
          ? data.biomeGroupScheme
          : undefined,
    };
  } catch {
    return null;
  }
}

const ICONS: Record<string, string> = {
  desert_pyramid: 'desert',
  jungle_temple: 'jungle',
  swamp_hut: 'hut',
  igloo: 'igloo',
  village: 'village',
  ocean_ruin: 'ruins',
  shipwreck: 'shipwreck',
  monument: 'monument',
  mansion: 'mansion',
  outpost: 'outpost',
  ruined_portal: 'portal',
  ancient_city: 'ancient_city',
  treasure: 'treasure',
  mineshaft: 'mineshaft',
  desert_well: 'well',
  geode: 'geode',
  trail_ruins: 'trails',
  trial_chambers: 'chambers',
  abandoned_camp: 'camp',
  fossil: 'fossil',
  stronghold: 'stronghold',
  slime_chunk: 'slime',
  dungeon_spawner: 'spawner',
  spawn: 'spawn',
  fortress: 'fortress',
  bastion: 'bastion',
  ruined_portal_n: 'portal',
  end_city: 'endcity',
  end_gateway: 'gateway',
};

/**
 * 仅提示型结构只保留 allay / dune / coast / sentry / wild 五个源图标。
 * 地图在原结构图标上运行时叠加角标，底图尺寸和位置不变。
 */

export class MapView {
  readonly root: HTMLElement;
  private canvas: HTMLCanvasElement;
  private readout: HTMLElement;
  private info: HTMLElement;
  private infoIcon: HTMLImageElement;
  private infoName: HTMLElement;
  private infoCoords: HTMLElement;
  private infoDetails: HTMLElement;
  private featureBox: HTMLElement;
  private lootRowBox: HTMLElement;
  private version: HTMLSelectElement;
  private seed: HTMLInputElement;
  private dimension: HTMLSelectElement;
  private y: HTMLInputElement;
  /** 采样 Y 下拉的展开按钮与候选列表：主世界可用，其它维度隐藏。 */
  private yToggle: HTMLButtonElement;
  private yMenu: HTMLUListElement;
  private large: HTMLInputElement;
  private versions: McVersion[] = [];
  private features: FeatureInfo[] = [];
  private enabled = new Set<number>();
  private cx = 0;
  private cz = 0;
  /** Match cubiomes-viewer MapView default (blocks2pix = 1/16). */
  private pixelsPerBlock = 1 / 16;
  private lastActiveScale = 1024;
  private dragging = false;
  private lastX = 0;
  private lastZ = 0;
  /** setSeedDraft() 已把种子写入输入框但还没重绘；下次提交时必须强制换图。 */
  private draftDirty = false;
  private tiles = new Map<string, CachedTile>();
  private inflight = new Set<string>();
  private pending = new Map<string, TileJob>();
  private attempts = new Map<string, number>();
  private flushQueued = false;
  private flushRunning = false;
  private generation = 0;
  private placed: Placed[] = [];
  /** lootChests RPC 的结果缓存（按结构实例）。 */
  private lootChests: LootChestInfo[] = [];
  private lootGen = 0;
  /** 战利品类别筛选；只影响绘制/信息卡，不改变 native 求值内容。 */
  private lootFilters = { misc: true, template: true, disc: true, sherd: true };
  /** 最近点击的精确战利品圆环（用于古迹废墟显示该方块的具体模板）。 */
  private selectedLootChest: {
    type: number;
    x: number;
    z: number;
    chestX: number;
    chestZ: number;
  } | null = null;
  /** monumentSponge RPC：神殿起点 → 海绵房数量（仅提示，不画房间坐标）。 */
  private monumentSponge = new Map<string, MonumentSpongeInfo>();
  private spongeGen = 0;
  private featureTimer = 0;
  private featureGen = 0;
  private biomeTimer = 0;
  private biomePolledAt = 0;
  private biomeInFlight = false;
  private biomeQueued = false;
  private pointer = { x: 0, z: 0 };
  private selected: SelectedStructure | null = null;
  private selectGen = 0;
  private press: { x: number; y: number; moved: boolean } | null = null;
  private grid!: HTMLInputElement;
  private terrain!: HTMLInputElement;
  private terrainRow!: HTMLElement;
  private surfaceBiome!: HTMLInputElement;
  private surfaceBiomeRow!: HTMLElement;
  private liquidSurface!: HTMLInputElement;
  private liquidSurfaceRow!: HTMLElement;
  private layerHint!: HTMLElement;
  private currentLayer: MapLayer = 0;
  /** Last biome-highlight fingerprint; `\0` = never set (native default = none). */
  private biomeHighlightKey = '\0';
  private terrainFailed = false;
  private icons = new Map<string, HTMLImageElement>();
  /** Temporary dungeon-search overlay (one result click); not the full hit list. */
  private dungeonMarkers: Array<{ x: number; y: number; z: number; mob: number; source: number }> = [];
  private slimeCanvas: HTMLCanvasElement | null = null;
  private slimeSeed = '';
  private slimeOrigin = { cx: 0, cz: 0 };
  private slimeSpan = { w: 0, h: 0 };
  private slimeFlight = false;
  private spawnOverlays: SpawnOverlay[] = [];
  private spawnMidpoint = false;
  private areaOverlay: MapAreaOverlay | null = null;
  private trialTypeId = -1;
  private trialDetail = new Map<string, TrialChamberDetail>();
  private trialInflight = new Set<string>();
  private trialEpoch = 0;
  private trialView = 0;
  private trialTimer = 0;
  private trialFailed = false;
  /** Coords that failed trial detail quietly; skip re-fetch and show icon only. */
  private trialDetailSkip = new Set<string>();
  private trialHover: TrialCageColumn | null = null;
  private strongholdTypeId = -1;
  private strongholdDetail = new Map<string, StrongholdPortalDetail>();
  private strongholdInflight = new Set<string>();
  private strongholdEpoch = 0;
  private strongholdView = 0;
  private strongholdTimer = 0;
  private strongholdFailed = false;
  /** Click-time swamp hut height cache: seed|mc|large|x|z → avg Y + biome gate. */
  private swampHutDetail = new Map<string, { y: number; canGenerate: boolean }>();
  /** Coords that failed or returned null; skip re-request until world/version changes. */
  private swampHutFailed = new Set<string>();
  private biomeName = '';
  private saveTimer = 0;
  private collectSearchers: (() => Record<string, unknown>) | null = null;
  private collectSessionExtra: (() => Record<string, unknown>) | null = null;
  private loaded = false;
  private saveNoticeShown = false;
  private drawing = false;
  private drawQueued = false;
  onSeedChange: (seed: string) => void = () => {};
  /** Fired when the map MC version select changes (user, jump, or session). */
  onVersionChange: (versionName: string) => void = () => {};
  /** Fired after the map dimension select changes (including jump/session restore). */
  onDimensionChange: (dim: number) => void = () => {};

  constructor() {
    this.root = document.createElement('div');
    this.root.className = 'stack';
    this.root.innerHTML = `
      <div class="grid">
        <label data-i18n="common.search.version"></label><select id="map-version"></select>
        <label data-i18n="common.search.seed"></label><input id="map-seed" value="${randomMcSeed()}" />
        <label data-i18n="common.map.dimension"></label><select id="map-dim"></select>
        <label data-i18n="common.map.y"></label>
        <div class="y-combo">
          <input id="map-y" type="number" value="256" />
          <button id="map-y-toggle" type="button" class="y-combo-toggle" aria-haspopup="listbox" aria-expanded="false" data-i18n-aria-label="common.map.y">▾</button>
          <ul id="map-y-menu" class="y-combo-menu" role="listbox" hidden></ul>
        </div>
        <label class="feature span-full"><input id="map-large" type="checkbox" /><span data-i18n="common.map.largeBiomes"></span></label>
      </div>
      <div class="row">
        <label class="check-row"><input id="map-grid" type="checkbox" checked /><span data-i18n="common.map.grid"></span></label>
      </div>
      <div class="row" id="map-terrain-row">
        <label class="check-row"><input id="map-terrain" type="checkbox" /><span data-i18n="common.map.terrain"></span></label>
        <label class="check-row" id="map-surface-biome-row" hidden><input id="map-surface-biome" type="checkbox" /><span data-i18n="common.map.surfaceBiome"></span></label>
        <label class="check-row" id="map-liquid-surface-row" hidden><input id="map-liquid-surface" type="checkbox" /><span data-i18n="common.map.fluidSurface"></span></label>
      </div>
      <div class="row" id="map-loot-row"></div>
      <div id="map-layer-hint" class="hint" hidden></div>
      <div id="map-features" class="feature-groups"></div>
      <div class="stack map-file-tools">
        <div class="row biome-color-files">
          <button type="button" id="map-session-import" class="btn ghost sm" data-i18n="common.map.importSession"></button>
          <button type="button" id="map-session-export" class="btn ghost sm" data-i18n="common.map.exportSession"></button>
        </div>
        <div class="row biome-color-files">
          <button type="button" id="map-cmap-import" class="btn ghost sm" data-i18n="common.map.importColormap"></button>
          <button type="button" id="map-cmap-export" class="btn ghost sm" data-i18n="common.map.exportColormap"></button>
        </div>
      </div>
    `;
    this.version = this.root.querySelector('#map-version')!;
    this.seed = this.root.querySelector('#map-seed')!;
    this.dimension = this.root.querySelector('#map-dim')!;
    this.y = this.root.querySelector('#map-y')!;
    this.yToggle = this.root.querySelector('#map-y-toggle')!;
    this.yMenu = this.root.querySelector('#map-y-menu')!;
    this.large = this.root.querySelector('#map-large')!;
    this.featureBox = this.root.querySelector('#map-features')!;
    this.lootRowBox = this.root.querySelector('#map-loot-row')!;
    this.grid = this.root.querySelector('#map-grid')!;
    this.terrain = this.root.querySelector('#map-terrain')!;
    this.terrainRow = this.root.querySelector('#map-terrain-row')!;
    this.surfaceBiome = this.root.querySelector('#map-surface-biome')!;
    this.surfaceBiomeRow = this.root.querySelector('#map-surface-biome-row')!;
    this.liquidSurface = this.root.querySelector('#map-liquid-surface')!;
    this.liquidSurfaceRow = this.root.querySelector('#map-liquid-surface-row')!;
    this.layerHint = this.root.querySelector('#map-layer-hint')!;
    this.grid.checked = localStorage.getItem('aio.grid') !== '0';
    this.canvas = document.createElement('canvas');
    this.canvas.id = 'map';
    this.readout = document.createElement('div');
    this.readout.id = 'readout';
    this.info = document.createElement('div');
    this.info.id = 'structure-info';
    this.info.hidden = true;
    this.info.innerHTML = `
      <div class="si-head"><img class="si-icon" alt="" /><strong class="si-name"></strong></div>
      <div class="si-coords"></div>
      <div class="si-details"></div>
    `;
    this.infoIcon = this.info.querySelector('.si-icon')!;
    this.infoName = this.info.querySelector('.si-name')!;
    this.infoCoords = this.info.querySelector('.si-coords')!;
    this.infoDetails = this.info.querySelector('.si-details')!;
    this.bind();
  }

  mountCanvas(stage: HTMLElement): void {
    stage.append(this.canvas, this.readout, this.info);
    const tools = document.createElement('div');
    tools.id = 'tools';
    tools.innerHTML = `<button type="button" class="btn ghost sm" id="zoom-in">+</button><button type="button" class="btn ghost sm" id="zoom-out">−</button>`;
    stage.append(tools);
    tools.querySelector('#zoom-in')!.addEventListener('click', () => this.zoom(1.25));
    tools.querySelector('#zoom-out')!.addEventListener('click', () => this.zoom(0.8));
    new ResizeObserver(() => {
      const prevW = this.canvas.width;
      const prevH = this.canvas.height;
      this.resize();
      this.queueDraw();
      // First layout (or any real size change) must refresh structures: the
      // initial loadFeatures may have run against a 0×0 / 1×1 canvas.
      if (this.loaded && (this.canvas.width !== prevW || this.canvas.height !== prevH)) {
        this.queueFeatures();
      }
    }).observe(this.canvas);
    this.resize();
  }

  async load(versions: McVersion[], features: FeatureInfo[]): Promise<MapSession | null> {
    this.versions = mapVersions(versions);
    this.features = features;
    this.trialTypeId = features.find((feature) => feature.key === 'trial_chambers')?.id ?? -1;
    this.strongholdTypeId = features.find((feature) => feature.key === 'stronghold')?.id ?? -1;
    this.version.innerHTML = this.versions.map((item) => `<option value="${item.id}">${item.name}</option>`).join('');
    const hadSession = !!window.aio?.hasSession;
    const session = await this.loadSession();
    // 无存档版本时默认展示最新档 26.4（下拉已按新到旧排列）。
    const preferred =
      (session?.version && this.findVersion(session.version)) ||
      this.versions.find((item) => item.name === '26.4') ||
      this.versions[0];
    if (preferred) this.version.value = String(preferred.id);
    if (session) {
      this.seed.value = session.seed;
      this.dimension.value = String(session.dim);
      const dim = Number(this.dimension.value);
      // Avoid restoring an overworld cave Y into nether/end (blank tiles).
      const y = Number(session.y);
      if (dim !== 0 && (!Number.isFinite(y) || y < 0 || y > 128)) this.y.value = String(defaultYForDim(dim));
      else if (Number.isFinite(y)) this.y.value = String(y);
      else this.y.value = String(defaultYForDim(dim));
      this.large.checked = session.largeBiomes;
      this.grid.checked = session.grid;
      this.terrain.checked = session.terrain;
      this.surfaceBiome.checked = session.surfaceBiomes === true;
      if (this.surfaceBiome.checked) this.terrain.checked = true;
      this.liquidSurface.checked = session.showLiquidSurface === true;
      localStorage.setItem('aio.grid', session.grid ? '1' : '0');
      // 跨 session 打开：把地图中心与缩放恢复到上次的状态（旧存档缺省 0,0 / 1:16）。
      this.restoreCenter(session.x, session.z);
      this.restoreZoom(session.zoom);
      // 战利品分项（杂项/模板/唱片/陶片）的展示状态随存档恢复。
      if (session.lootFilters) this.lootFilters = { ...session.lootFilters };
    }
    const enabledKeys = new Set(session?.features ?? DEFAULT_FEATURES);
    this.enabled.clear();
    for (const feature of features) {
      if (enabledKeys.has(feature.key)) this.enabled.add(feature.id);
    }
    this.renderFeatures();
    this.syncLayerControls();
    this.schedule(true);
    this.queueFeatures();
    this.scheduleBiomePoll();
    this.loaded = true;
    // 没有旧 session 时立即生成一份；旧文件存在时等搜索器条件恢复后再写，避免
    // 用默认条件覆盖存档里的 searchers。
    if (!hadSession) this.persistSession();
    this.onSeedChange(this.getSeed());
    return session;
  }

  getSeed(): string {
    return this.seed.value.trim();
  }

  getDim(): number {
    const dim = Number(this.dimension.value);
    return dim === -1 || dim === 1 ? dim : 0;
  }

  /** 版本/地物列表就绪后才允许自动保存，避免启动瞬间用默认值覆盖旧 session。 */
  hasLoaded(): boolean {
    return this.loaded;
  }

  /** 自动保存/导出 session 时附带各搜索器的条件。 */
  setSearcherStateProvider(provider: () => Record<string, unknown>): void {
    this.collectSearchers = provider;
  }

  /** 自动保存/导出 session 时附带页面级状态（主题/语言等）。 */
  setSessionExtraProvider(provider: () => Record<string, unknown>): void {
    this.collectSessionExtra = provider;
  }

  /** 立即提交一次存档（语言/主题等页面级状态变化后调用）。 */
  saveNow(): void {
    this.flushSession();
  }

  /** 女巫小屋搜索开始时的世界预设快照：大型生物群系跟随地图勾选。 */
  getLargeBiomes(): boolean {
    return this.large.checked && Number(this.dimension.value) === 0;
  }

  /** 当前地图版本名（例如 1.21.3 / 26.3），用于结果跳转时选择地图版本。 */
  getVersionName(): string {
    const version = this.versions.find((item) => String(item.id) === this.version.value);
    return version?.name ?? '';
  }

  private notifyVersionChange(): void {
    this.onVersionChange(this.getVersionName());
  }

  /** 当前地图 Y；带 dimension 但没传 y 时 jumpTo 会重置，结果跳转需显式保留。 */
  getY(): number {
    const value = Number(this.y.value);
    return Number.isFinite(value) ? value : 64;
  }

  clearAreaOverlay(): void {
    this.areaOverlay = null;
    this.queueDraw();
  }

  center(x: number, z: number): void {
    this.cx = x;
    this.cz = z;
    this.persistSession();
    this.schedule();
    this.queueFeatures();
  }

  setSeed(seed: string, announce = true): void {
    const value = seed.trim();
    if (!value) return;
    /* 搜索页输入时 setSeedDraft() 已经把输入框同步成新种子；此时即使值相同，
     * 也必须清空瓦片并重绘，否则地图仍停在上一个种子。 */
    if (this.seed.value.trim() === value && !this.draftDirty) {
      if (announce) this.onSeedChange(value);
      return;
    }
    this.draftDirty = false;
    this.seed.value = value;
    this.persistSession();
    this.clearSpawnCircles();
    this.clearAreaOverlay();
    this.schedule(true);
    this.queueFeatures();
    if (announce) this.onSeedChange(value);
  }

  /** 搜索页输入种子时先同步“待保存”的值，不触发地图重绘；失焦/回车仍走 setSeed。 */
  setSeedDraft(seed: string): void {
    const value = seed.trim();
    if (!value) return;
    this.draftDirty = true;
    this.seed.value = value;
    this.persistSession();
  }

  /** 切回地图页时，把搜索页留下但还没提交的草稿种子真正画出来。 */
  commitDraft(): void {
    if (this.draftDirty) this.setSeed(this.getSeed(), false);
  }

  setY(y: number): void {
    this.y.value = String(y);
    this.persistSession();
    this.schedule(true);
    this.queueFeatures();
  }

  clearSpawnCircles(): void {
    if (!this.spawnOverlays.length && !this.spawnMidpoint) return;
    this.spawnOverlays = [];
    this.spawnMidpoint = false;
    this.queueDraw();
  }

  /** Temporary overlay for one dungeon result (not cubiomes structure scan). */
  setDungeonMarkers(markers: Array<{ x: number; y: number; z: number; mob: number; source: number }>): void {
    this.dungeonMarkers = markers;
    if (
      this.selected?.dungeon &&
      !markers.some(
        (m) =>
          m.x === this.selected!.x &&
          m.z === this.selected!.z &&
          m.y === this.selected!.y &&
          m.mob === this.selected!.dungeon!.mob &&
          m.source === this.selected!.dungeon!.source,
      )
    ) {
      this.clearSelection();
    }
    this.queueDraw();
  }

  /** Resolve a searcher/session version label to a listed map version. */
  private findVersion(label: string): McVersion | undefined {
    if (!label) return undefined;
    const target = VERSION_ALIASES[label] ?? label;
    return this.versions.find((item) => item.name === target);
  }

  jumpTo(options: JumpOptions): void {
    this.clearSelection();
    // Drop temporary dungeon overlays unless the caller re-sets them after jump.
    if (this.dungeonMarkers.length) this.setDungeonMarkers([]);
    const previous = {
      seed: this.seed.value.trim(),
      version: this.version.value,
      dim: this.dimension.value,
      y: this.y.value,
      // `large` is a checkbox: read `.checked`, not `.value` (which is always "on").
      large: this.large.checked,
    };
    const nextSeed = options.seed != null ? options.seed.trim() : this.seed.value.trim();
    let nextY = options.y != null ? String(options.y) : this.y.value;
    if (options.seed != null && nextSeed) {
      this.seed.value = nextSeed;
      this.draftDirty = false;
      this.onSeedChange(nextSeed);
    }
    if (options.mcVersion) {
      const match = this.findVersion(options.mcVersion);
      if (match) this.version.value = String(match.id);
    }
    const versionChanged = this.version.value !== previous.version;
    if (options.largeBiomes != null) {
      this.large.checked = options.largeBiomes;
    }
    if (options.dimension != null) {
      this.dimension.value = String(options.dimension);
      if (options.y == null) nextY = String(defaultYForDim(options.dimension));
      this.y.value = nextY;
      this.renderFeatures();
    } else if (options.y != null) {
      this.y.value = nextY;
    }
    this.syncYPreset();
    if (options.slimeChunks) {
      const feature = this.features.find((item) => item.id === -2);
      if (feature) {
        this.enabled.add(feature.id);
        this.slimeCanvas = null;
        this.renderFeatures();
      }
    }
    if (options.features?.length) {
      let changed = false;
      for (const key of options.features) {
        const feature = this.features.find((item) => item.key === key);
        if (feature && !this.enabled.has(feature.id)) {
          this.enabled.add(feature.id);
          changed = true;
        }
      }
      if (changed) this.renderFeatures();
    }
    const worldChanged =
      nextSeed !== previous.seed ||
      nextY !== previous.y ||
      this.version.value !== previous.version ||
      this.dimension.value !== previous.dim ||
      this.large.checked !== previous.large;
    this.cx = options.x;
    this.cz = options.z;
    this.persistSession();
    // Panning keeps the current tiles on screen. Only a seed/Y/version/dimension change drops the cache.
    this.schedule(worldChanged);
    if (this.dimension.value !== previous.dim) this.onDimensionChange(this.getDim());
    this.spawnOverlays =
      options.spawnCenters?.map((center) => ({
        x: center.x,
        z: center.z,
        shape: center.shape ?? 'circle',
        radii: center.radii,
        outer: center.outer,
      })) ??
      (options.spawnCircles
        ? [
            {
              x: options.x,
              z: options.z,
              shape: options.spawnShape ?? 'circle',
              radii: options.spawnRadii,
              outer: options.spawnOuter,
              label: options.spawnLabel,
            },
          ]
        : []);
    this.spawnMidpoint = !!options.spawnMidpoint && this.spawnOverlays.length >= 2;
    this.areaOverlay = options.areaOverlay ?? null;
    this.queueFeatures();
    if (versionChanged) this.notifyVersionChange();
    requestAnimationFrame(() => {
      this.resize();
      this.queueDraw();
      this.queueFeatures();
    });
  }

  /**
   * 把地图中心恢复到存档里的坐标。
   * 旧存档没有坐标（undefined/NaN）时不动当前中心；越界值夹到世界边界内。
   */
  private restoreCenter(x?: number, z?: number): void {
    const limit = 30000000;
    if (Number.isFinite(x)) this.cx = Math.max(-limit, Math.min(limit, Math.round(Number(x))));
    if (Number.isFinite(z)) this.cz = Math.max(-limit, Math.min(limit, Math.round(Number(z))));
  }

  /**
   * 把地图缩放恢复到存档里的 pixels-per-block。
   * 旧存档没有 zoom、或值非法时保持当前默认（1/16）。
   */
  private restoreZoom(zoom?: number): void {
    if (!Number.isFinite(zoom) || Number(zoom) <= 0) return;
    this.pixelsPerBlock = clampZoom(Number(zoom));
    this.lastActiveScale = this.activeScale();
  }

  exportSnapshot(): MapSessionData {
    const version = this.versions.find((item) => String(item.id) === this.version.value);
    const dim = Number(this.dimension.value);
    const y = Number(this.y.value);
    const seed = this.seed.value.trim() || '0';
    const rawSearchers = this.collectSearchers ? this.collectSearchers() : undefined;
    const panels: PanelSeedSnapshot[] = rawSearchers
      ? Object.values(rawSearchers).map((state) => {
          if (!state || typeof state !== 'object') return {};
          const s = state as Record<string, unknown>;
          return {
            seedMode: s.seedMode === 'single' || s.seedMode === 'list' ? s.seedMode : undefined,
            seed: typeof s.seed === 'string' ? s.seed : undefined,
            seedText: typeof s.seedText === 'string' ? s.seedText : undefined,
            seedListPath: typeof s.seedListPath === 'string' ? s.seedListPath : undefined,
          };
        })
      : [];
    const packed = packSharedSeedSync(collectSharedSearchSeed(panels, seed));
    const data: MapSessionData = {
      kind: 'aio-session',
      version: APP_VERSION,
      seed,
      mcVersion: version?.name || '',
      dim: dim === -1 || dim === 1 ? dim : 0,
      y: Number.isFinite(y) ? y : 256,
      // 同时记录地图中心与缩放，跨 session 打开时回到同一视口。
      x: Math.round(this.cx),
      z: Math.round(this.cz),
      zoom: this.pixelsPerBlock,
      largeBiomes: this.large.checked,
      grid: this.grid.checked,
      terrain: this.terrain.checked,
      showLiquidSurface: this.liquidSurface.checked,
      surfaceBiomes: this.surfaceBiome.checked,
      features: this.features.filter((feature) => this.enabled.has(feature.id)).map((feature) => feature.key),
      lootFilters: { ...this.lootFilters },
      searchers: stripAllSearcherSeedFields(rawSearchers),
      seedMode: packed.seedMode,
      seedText: packed.seedText || undefined,
      seedListPath: packed.seedListPath || undefined,
    };
    // 页面级状态（主题/语言）由 main.ts 注入，保证 map 自己触发的存档
    // 与宿主定时保存写出的字段一致。
    if (this.collectSessionExtra) Object.assign(data, this.collectSessionExtra());
    return data;
  }

  applySnapshot(data: MapSessionData): void {
    this.seed.value = data.seed;
    this.draftDirty = false;
    const match = this.findVersion(data.mcVersion ?? '');
    if (match) this.version.value = String(match.id);
    this.dimension.value = String(data.dim);
    this.y.value = String(data.dim === 0 ? data.y : defaultYForDim(data.dim));
    // 恢复到存档里的地图中心与缩放（旧存档缺字段时保持当前默认）。
    this.restoreCenter(data.x, data.z);
    this.restoreZoom(data.zoom);
    this.large.checked = data.largeBiomes && data.dim === 0;
    this.grid.checked = data.grid;
    this.terrain.checked = data.terrain === true;
    this.surfaceBiome.checked = data.surfaceBiomes === true;
    if (this.surfaceBiome.checked) this.terrain.checked = true;
    this.liquidSurface.checked = data.showLiquidSurface === true;
    localStorage.setItem('aio.grid', data.grid ? '1' : '0');
    if (data.features.length) {
      this.enabled.clear();
      for (const feature of this.features) {
        if (data.features.includes(feature.key)) this.enabled.add(feature.id);
      }
    }
    this.lootFilters = {
      misc: data.lootFilters?.misc !== false,
      template: data.lootFilters?.template !== false,
      disc: data.lootFilters?.disc !== false,
      sherd: data.lootFilters?.sherd !== false,
    };
    this.renderFeatures();
    this.persistSession();
    this.syncLayerControls();
    this.schedule(true);
    this.queueFeatures();
    this.scheduleBiomePoll();
    this.onSeedChange(data.seed);
    this.notifyVersionChange();
    this.onDimensionChange(this.getDim());
  }

  refreshText(): void {
    this.renderFeatures();
    this.dimension.querySelectorAll('option').forEach((option) => {
      option.textContent = t(`common.map.${option.dataset.key}`);
    });
    this.syncLayerControls();
    this.renderSelectedInfo();
  }

  /**
   * Native layer for a zoom level. Only 1:1 renders terrain; coarser levels
   * silently fall back to the biome map while the checkbox state is kept.
   * Overworld uses loots caves (layer 2); Nether/End use cubiomes density (1).
   */
  private terrainLayerFor(scale: number): MapLayer {
    if (!this.terrain.checked || this.terrainFailed) return 0;
    if (scale !== TERRAIN_SCALE) return 0;
    const dim = Number(this.dimension.value);
    if (dim === 0) return 2;
    if (dim === -1 || dim === 1) return 1;
    return 0;
  }

  /** Overworld 1:1 terrain with the surface-biome checkbox on. Sample Y stays editable. */
  private surfaceBiomeActive(): boolean {
    return (
      Number(this.dimension.value) === 0 &&
      this.activeScale() === TERRAIN_SCALE &&
      this.terrain.checked &&
      !this.terrainFailed &&
      this.surfaceBiome.checked
    );
  }

  /**
   * 采样 Y 组合框同步。
   *
   * 结构是"可编辑输入框 + 自定义下拉"，**不是**原生 datalist：
   *  - 输入框始终可手填任意整数（没有任何过滤/限制）；
   *  - 主世界才显示右侧下拉按钮，点开列出 Y_PRESETS 全部预设；
   *  - 下界/末地 Y 范围不同，隐藏按钮并关闭列表，只保留手填。
   *
   * 用自定义下拉而不是 `<input list>`：Chromium 的 datalist 会按输入框当前值
   * 做前缀过滤（值=256 时只列出 256），既看不到全部预设，也容易让人以为不可编辑。
   */
  private syncYPreset(): void {
    const overworld = Number(this.dimension.value) === 0;
    this.yToggle.hidden = !overworld;
    if (!overworld) {
      this.closeYMenu();
      return;
    }
    if (!this.yMenu.hidden) this.renderYMenu();
  }

  /** 重建下拉项；与当前值相同的一项高亮。 */
  private renderYMenu(): void {
    const current = Number(this.y.value);
    this.yMenu.innerHTML = Y_PRESETS.map(
      (value) => `<li role="option" data-y="${value}" class="${value === current ? 'is-active' : ''}">${value}</li>`,
    ).join('');
  }

  private toggleYMenu(open?: boolean): void {
    const next = open ?? this.yMenu.hidden;
    if (!next) {
      this.closeYMenu();
      return;
    }
    this.renderYMenu();
    this.yMenu.hidden = false;
    this.yToggle.setAttribute('aria-expanded', 'true');
  }

  private closeYMenu(): void {
    if (this.yMenu.hidden) return;
    this.yMenu.hidden = true;
    this.yToggle.setAttribute('aria-expanded', 'false');
  }

  /**
   * Keep the terrain toggle, its availability and the cache invalidation in
   * sync. Called from every place that can change the effective layer.
   */
  private syncLayerControls(): void {
    const dim = Number(this.dimension.value);
    const scale = this.activeScale();
    // Terrain is a 1:1-only overlay for overworld / nether / end.
    const terrainDim = dim === 0 || dim === -1 || dim === 1;
    this.terrainRow.hidden = !terrainDim || scale !== TERRAIN_SCALE;
    // Liquid surface only for overworld/nether while terrain is on at 1:1.
    const liquidOk =
      this.terrain.checked && !this.terrainFailed && scale === TERRAIN_SCALE && (dim === 0 || dim === -1);
    this.liquidSurfaceRow.hidden = !liquidOk;
    const surfaceBiomeOk = dim === 0 && scale === TERRAIN_SCALE && this.terrain.checked && !this.terrainFailed;
    this.surfaceBiomeRow.hidden = !surfaceBiomeOk;
    // Hide the loot row at 1:16 and coarser so zoomed-out maps stay readable.
    const lootOk = this.lootUiAllowed();
    const wasLootHidden = this.lootRowBox.hidden;
    this.lootRowBox.hidden = !lootOk;
    if (!lootOk && this.lootChests.length) {
      this.lootChests = [];
      this.monumentSponge.clear();
    }
    this.syncYPreset();
    const hintKey =
      dim === -1 ? 'common.map.terrainHintNether' : dim === 1 ? 'common.map.terrainHintEnd' : 'common.map.terrainHint';
    this.terrain.title = t(hintKey);
    this.surfaceBiome.title = t('common.map.surfaceBiomeHint');
    this.liquidSurface.title = t('common.map.fluidSurfaceHint');

    const layer = this.terrainLayerFor(scale);
    const legendKey =
      dim === -1
        ? 'common.map.terrainLegendNether'
        : dim === 1
          ? 'common.map.terrainLegendEnd'
          : 'common.map.terrainLegend';
    const hint = layer > 0 ? t(legendKey) : '';
    this.layerHint.hidden = !hint;
    this.layerHint.textContent = hint;

    if (layer !== this.currentLayer) {
      this.currentLayer = layer;
      this.persistSession();
      // layer is part of the tile key, so the whole cache is stale now.
      this.schedule(true);
      this.queueFeatures();
    } else if (lootOk && wasLootHidden && this.enabled.has(LOOT_MARKERS_ID)) {
      // Crossing back into the loot zoom band: structures may already be loaded,
      // so refresh chests without waiting for another structure scan.
      void this.refreshLootChests();
      void this.refreshMonumentSponge();
    }
  }

  /** Loot markers only when zoomed in closer than 1:16 (ppb > 1/16). */
  private lootUiAllowed(): boolean {
    return this.pixelsPerBlock > LOOT_UI_MIN_PPB;
  }

  private bind(): void {
    this.dimension.innerHTML = ['overworld', 'nether', 'end']
      .map((key, index) => {
        const dim = index === 0 ? 0 : index === 1 ? -1 : 1;
        return `<option value="${dim}" data-key="${key}"></option>`;
      })
      .join('');
    /** 种子/版本/维度/大型生物群系变了：世界语义变了，清掉刷怪圈等临时叠加。 */
    const worldChanged = () => {
      this.clearSpawnCircles();
      this.persistSession();
      this.schedule(true);
      this.queueFeatures();
    };
    /** 仅改采样/展示高度：重画地形，但保留刷怪圈、范围框等已有叠加内容。 */
    const yChanged = () => {
      this.persistSession();
      this.schedule(true);
      this.queueFeatures();
      this.scheduleBiomePoll();
    };
    this.version.addEventListener('change', () => {
      worldChanged();
      this.notifyVersionChange();
    });
    this.dimension.addEventListener('change', () => {
      this.y.value = String(defaultYForDim(Number(this.dimension.value)));
      this.renderFeatures();
      worldChanged();
      this.syncLayerControls();
      this.onDimensionChange(this.getDim());
    });
    this.y.addEventListener('change', yChanged);
    // Mouse wheel over the Y box: ±1 (Shift: ±10). Works for OW / Nether / End.
    this.y.addEventListener(
      'wheel',
      (event) => {
        event.preventDefault();
        const dim = Number(this.dimension.value);
        const cur = Number(this.y.value);
        const base = Number.isFinite(cur) ? cur : defaultYForDim(dim);
        const step = event.shiftKey ? 10 : 1;
        const next = clampSampleY(dim, base + (event.deltaY < 0 ? step : -step));
        if (next === base && String(next) === this.y.value) return;
        this.y.value = String(next);
        if (!this.yMenu.hidden) this.renderYMenu();
        this.y.dispatchEvent(new Event('change', { bubbles: true }));
      },
      { passive: false },
    );
    /* 采样 Y 组合框：输入框始终可手填；下拉按钮只在主世界显示。
     * 选中预设后写回输入框并派发 change，与手填走同一条刷新路径。 */
    this.yToggle.addEventListener('click', (event) => {
      event.stopPropagation();
      this.toggleYMenu();
    });
    this.yMenu.addEventListener('click', (event) => {
      const item = (event.target as HTMLElement).closest<HTMLElement>('[data-y]');
      if (!item) return;
      const value = Number(item.dataset.y);
      if (!Number.isFinite(value)) return;
      this.y.value = String(value);
      this.closeYMenu();
      this.y.dispatchEvent(new Event('change', { bubbles: true }));
    });
    // 点空白处 / 按 Esc 收起；菜单打开时随手填同步高亮。
    document.addEventListener('click', (event) => {
      if (this.yMenu.hidden) return;
      const target = event.target as Node;
      if (this.yMenu.contains(target) || this.yToggle.contains(target)) return;
      this.closeYMenu();
    });
    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') this.closeYMenu();
    });
    this.y.addEventListener('input', () => {
      if (!this.yMenu.hidden) this.renderYMenu();
    });
    this.syncYPreset();
    this.large.addEventListener('change', worldChanged);
    this.terrain.addEventListener('change', () => {
      // The layer is part of the tile key, so toggling drops the whole cache.
      if (!this.terrain.checked) this.surfaceBiome.checked = false;
      this.persistSession();
      this.syncLayerControls();
      this.queueDraw();
      this.scheduleBiomePoll();
    });
    this.surfaceBiome.addEventListener('change', () => {
      if (this.surfaceBiome.checked) this.terrain.checked = true;
      this.persistSession();
      this.syncLayerControls();
      this.schedule(true);
      this.queueDraw();
      this.scheduleBiomePoll();
    });
    this.liquidSurface.addEventListener('change', () => {
      this.persistSession();
      this.schedule(true);
      this.queueDraw();
    });
    this.seed.addEventListener('change', () => {
      this.draftDirty = false;
      this.clearSpawnCircles();
      this.persistSession();
      this.schedule(true);
      this.queueFeatures();
      this.onSeedChange(this.getSeed());
    });
    // 输入过程中也先落盘：用户直接关窗口时不会因为没触发 change 而丢掉新种子。
    this.seed.addEventListener('input', () => this.persistSession());
    // 关闭/切后台时立即提交，缩短“最后一次修改还没写回”的窗口。
    window.addEventListener('pagehide', () => this.flushSession());
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') this.flushSession();
    });
    // 输入过程中不做跳图/同步；失焦或回车后再提交。
    this.seed.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter') return;
      event.preventDefault();
      this.seed.dispatchEvent(new Event('change', { bubbles: true }));
    });
    this.grid.addEventListener('change', () => {
      localStorage.setItem('aio.grid', this.grid.checked ? '1' : '0');
      this.queueDraw();
    });
    this.canvas.addEventListener('pointerdown', (event) => {
      if (event.button !== 0) return;
      this.dragging = true;
      this.press = { x: event.clientX, y: event.clientY, moved: false };
      this.canvas.classList.add('dragging');
      this.lastX = event.clientX;
      this.lastZ = event.clientY;
      this.canvas.setPointerCapture(event.pointerId);
    });
    this.canvas.addEventListener('pointerup', (event) => {
      const press = this.press;
      this.press = null;
      this.dragging = false;
      this.canvas.classList.remove('dragging');
      this.pruneTilePipeline();
      if (press?.moved) this.persistSession(); // 拖动改了地图中心，落盘供下次打开恢复
      if (press && !press.moved) this.selectAt(event.offsetX, event.offsetY);
      this.queueDraw();
      this.kickFlush();
      this.queueFeatures();
    });
    this.canvas.addEventListener('pointercancel', () => {
      this.press = null;
      this.dragging = false;
      this.canvas.classList.remove('dragging');
      this.pruneTilePipeline();
      this.persistSession();
      this.queueDraw();
      this.kickFlush();
      this.queueFeatures();
    });
    this.canvas.addEventListener('pointermove', (event) => {
      const world = this.screenToWorld(event.offsetX, event.offsetY);
      this.pointer = world;
      this.updateTrialHover(event.offsetX, event.offsetY);
      if (this.press && !this.press.moved) {
        const dx = event.clientX - this.press.x;
        const dy = event.clientY - this.press.y;
        if (dx * dx + dy * dy > 16) this.press.moved = true;
      }
      if (this.dragging) {
        this.cx -= (event.clientX - this.lastX) / this.pixelsPerBlock;
        this.cz -= (event.clientY - this.lastZ) / this.pixelsPerBlock;
        this.lastX = event.clientX;
        this.lastZ = event.clientY;
        this.queueDraw();
      }
      // Coordinates and surface Y follow the pointer immediately; the biome
      // lookup is throttled so it keeps updating while the mouse is moving
      // instead of waiting for the pointer to stop.
      this.syncReadout();
      this.scheduleBiomePoll();
    });
    this.canvas.addEventListener(
      'wheel',
      (event) => {
        event.preventDefault();
        const before = this.screenToWorld(event.offsetX, event.offsetY);
        this.pixelsPerBlock *= event.deltaY < 0 ? 1.15 : 1 / 1.15;
        this.pixelsPerBlock = clampZoom(this.pixelsPerBlock);
        const after = this.screenToWorld(event.offsetX, event.offsetY);
        this.cx += before.x - after.x;
        this.cz += before.z - after.z;
        this.persistSession(); // 缩放（含中心漂移）落盘，下次打开恢复同一视口
        this.onZoomChanged();
      },
      { passive: false },
    );
    onLocale(() => this.refreshText());
  }

  private zoom(factor: number): void {
    this.pixelsPerBlock = clampZoom(this.pixelsPerBlock * factor);
    this.persistSession();
    this.onZoomChanged();
  }

  private onZoomChanged(): void {
    const next = this.activeScale();
    const previous = this.lastActiveScale;
    if (next < previous) {
      // Zooming in: the old active level is exactly the new level's underlay
      // (scale * 4). Keep it so the view stays covered while the finer tiles
      // arrive instead of dropping it and going blank. Only levels coarser
      // than that underlay are stale.
      const keepUnderlay = next * 4;
      for (const key of [...this.tiles.keys()]) {
        const parts = key.split('|');
        const scale = Number(parts[parts.length - 3]);
        if (Number.isFinite(scale) && scale > next && scale !== previous && scale !== keepUnderlay) {
          this.tiles.delete(key);
        }
      }
      for (const [key, job] of [...this.pending]) {
        if (job.scale !== previous && job.scale !== keepUnderlay && job.scale !== next) {
          this.pending.delete(key);
        }
      }
    } else if (next > previous) {
      // Zooming out: queued jobs for the old, finer level are no longer drawn.
      // Their slots are better spent on the new active level and its underlay.
      for (const [key, job] of [...this.pending]) {
        if (job.scale < next) this.pending.delete(key);
      }
    }
    this.lastActiveScale = next;
    this.trialHover = null;
    this.syncLayerControls();
    this.schedule();
    this.queueFeatures();
    this.scheduleBiomePoll();
  }

  private state() {
    const dim = Number(this.dimension.value);
    const rawY = Number(this.y.value);
    // Overworld uses the sample Y as entered. Nether/End biome maps stay on Y=64
    // for stability, but terrain mode needs the real slice / full-surface Y.
    const terrainOn = this.terrain.checked && !this.terrainFailed;
    let y = 64;
    if (dim === 0) {
      y = Number.isFinite(rawY) ? rawY : 64;
    } else if (terrainOn && Number.isFinite(rawY)) {
      y = rawY;
    }
    const showLiquidSurface = terrainOn && this.liquidSurface.checked && (dim === 0 || dim === -1);
    return {
      mc: Number(this.version.value),
      seed: this.seed.value.trim() || '0',
      dim,
      largeBiomes: !!(this.large.checked && dim === 0),
      y,
      showLiquidSurface,
      surfaceBiomes: this.surfaceBiomeActive(),
    };
  }

  /** 图层勾选列表（版本能力禁用已随矿石/叠加层计划移除）。 */
  private renderFeatures(): void {
    const renderRow = (feature: FeatureInfo, showMark: boolean): string => {
      const icon = showMark ? ICONS[feature.key] : '';
      const mark = icon
        ? `<img class="icon" src="/icons/${icon}.png" alt="" />`
        : showMark
          ? `<span class="swatch" style="background:${COLORS[feature.key] || '#ddd'}"></span>`
          : '';
      return `
      <label class="check-row">
        <input type="checkbox" data-id="${feature.id}"
          ${this.enabled.has(feature.id) ? 'checked' : ''} />
        ${mark}
        <span>${structureLabel(feature.key)}</span>
      </label>`;
    };

    // 三个维度始终在同一页展示；切换维度只影响地图，不改变这里的勾选项。
    const loot = this.features.find((feature) => feature.key === 'loot_markers');
    const lootRow = loot ? renderRow(loot, false) : '';
    const groups = [
      { dim: 0, label: 'common.map.overworldMarkers' },
      { dim: -1, label: 'common.map.netherMarkers' },
      { dim: 1, label: 'common.map.endMarkers' },
    ]
      .map(({ dim, label }) => {
        const items = this.features.filter((feature) => feature.dim === dim && feature.key !== 'loot_markers');
        if (!items.length) return '';
        return `
        <div class="feature-group-title">${escapeText(t(label))}</div>
        <div class="features">${items.map((feature) => renderRow(feature, true)).join('')}</div>`;
      })
      .filter(Boolean);
    this.lootRowBox.innerHTML = lootRow;
    if (loot && this.enabled.has(LOOT_MARKERS_ID)) {
      this.lootRowBox.innerHTML += `
        <div class="loot-filters">
          <label class="check-row"><input id="map-loot-misc" type="checkbox" ${this.lootFilters.misc ? 'checked' : ''} /><span>${t('common.map.lootFilterMisc')}</span></label>
          <label class="check-row"><input id="map-loot-template" type="checkbox" ${this.lootFilters.template ? 'checked' : ''} /><span>${t('common.map.lootFilterTemplate')}</span></label>
          <label class="check-row"><input id="map-loot-disc" type="checkbox" ${this.lootFilters.disc ? 'checked' : ''} /><span>${t('common.map.lootFilterDisc')}</span></label>
          <label class="check-row"><input id="map-loot-sherd" type="checkbox" ${this.lootFilters.sherd ? 'checked' : ''} /><span>${t('common.map.lootFilterSherd')}</span></label>
        </div>
        <div id="map-loot-disc-hints" ${this.lootFilters.disc ? '' : 'hidden'}>
          <div class="muted loot-hint">${t('common.map.lootOthersideDungeonUnsupported')}</div>
        </div>`;
      const bindFilter = (id: string, key: LootCategoryKey) => {
        const input = this.lootRowBox.querySelector<HTMLInputElement>(`#${id}`);
        if (!input) return;
        input.addEventListener('change', () => {
          this.lootFilters[key] = input.checked;
          const hint = this.lootRowBox.querySelector<HTMLElement>('#map-loot-disc-hints');
          if (hint) hint.hidden = !this.lootFilters.disc;
          this.persistSession();
          this.queueDraw();
          this.renderSelectedInfo();
        });
      };
      bindFilter('map-loot-misc', 'misc');
      bindFilter('map-loot-template', 'template');
      bindFilter('map-loot-disc', 'disc');
      bindFilter('map-loot-sherd', 'sherd');
    }
    this.featureBox.innerHTML = `<div class="feature-divider"></div>${groups.join('<div class="feature-divider"></div>')}`;
    for (const root of [this.lootRowBox, this.featureBox])
      root.querySelectorAll<HTMLInputElement>('input').forEach((input) => {
        input.addEventListener('change', () => {
          if (!input.dataset.id) return;
          const id = Number(input.dataset.id);
          if (input.checked) this.enabled.add(id);
          else {
            this.enabled.delete(id);
            this.placed = this.placed.filter((item) => item.type !== id);
            if (id === this.trialTypeId) this.clearTrialDetail();
            if (id === this.strongholdTypeId) this.clearStrongholdDetail();
            const feature = this.features.find((entry) => entry.id === id);
            if (feature?.key === 'swamp_hut') this.clearSwampHutDetail();
            if (this.selected?.type === id) this.clearSelection();
          }
          if (id === -2) this.slimeCanvas = null;
          if (id === LOOT_MARKERS_ID) {
            this.lootChests = [];
            this.monumentSponge.clear();
            this.renderFeatures();
          } else if (this.enabled.has(LOOT_MARKERS_ID)) {
            this.lootChests = this.lootChests.filter((info) => info.type !== id);
            const monumentType = this.features.find((feature) => feature.key === 'monument')?.id;
            if (id === monumentType) this.monumentSponge.clear();
          }
          this.persistSession();
          this.queueDraw();
          this.queueFeatures();
        });
      });
  }

  private structureIconName(key: string, variant = 0): string {
    if (key === 'village' && variant === 1) return 'zombie';
    if (key === 'end_city' && variant === 1) return 'end_ship';
    if (key === 'abandoned_camp' && variant === 1) return 'camp_copper';
    // 带地下室的雪屋用独立图标（Ladder + 地下室），与普通雪屋区分。
    if (key === 'igloo' && variant === 1) return 'igloo_basement';
    return ICONS[key] || '';
  }

  /**
   * 带变体的结构名：用于信息栏标题与 tooltip。
   * variant 的含义由 native 侧给出（见 map_service.cpp 的 addGeneric / addEndGateways）：
   *   abandoned_camp 1 = 含铜箱子；end_city 1 = 带末地船；
   *   igloo 1 = 带地下室；end_gateway 1 = 首个折跃门，2 = 外岛落点。
   */
  private structureVariantLabel(key: string, variant = 0): string {
    if (key === 'village' && variant === 1) return t('common.map.villageZombie');
    if (key === 'abandoned_camp' && variant === 1) return t('common.map.campCopperChest');
    if (key === 'end_city' && variant === 1) return t('common.map.endCityShip');
    if (key === 'igloo' && variant === 1) return t('common.map.iglooBasement');
    // 主世界化石：variant 0 = 煤，1 = 钻石（native pushFossil）。
    if (key === 'fossil') return t(variant === 1 ? 'common.map.fossilDiamond' : 'common.map.fossilCoal');
    // 全图唯一一个名称不同的折跃门：首个末地折跃门（其余都叫「折跃门」）。
    if (key === 'end_gateway' && variant === 1) return t('common.map.endGatewayFirst');
    // 堡垒遗迹 4 种起始池（variant 由 native 的 getVariant 给出）：
    // 0 units -> 住所型，1 hoglin_stable -> 兽栏型，2 treasure -> 宝藏型，3 bridge -> 桥型。
    if (key === 'bastion') {
      const names = [
        'common.map.bastionHousing',
        'common.map.bastionStables',
        'common.map.bastionTreasure',
        'common.map.bastionBridge',
      ];
      if (variant >= 0 && variant < names.length) return t(names[variant]);
    }
    return structureLabel(key);
  }

  private boxSizeText(box: Bounds3): string {
    return `${box.maxX - box.minX + 1}×${box.maxY - box.minY}×${box.maxZ - box.minZ + 1}`;
  }

  private clearSelection(): void {
    this.selectGen += 1;
    this.selected = null;
    this.selectedLootChest = null;
    this.info.hidden = true;
    this.queueDraw();
  }

  private selectDungeonMarker(marker: { x: number; y: number; z: number; mob: number; source: number }): void {
    this.selectedLootChest = null;
    this.selectGen += 1;
    this.selected = {
      type: -1,
      key: 'dungeon_spawner',
      x: marker.x,
      z: marker.z,
      y: marker.y,
      variant: 0,
      details: 'ready',
      dungeon: { mob: marker.mob, source: marker.source },
    };
    this.renderSelectedInfo();
    this.queueDraw();
  }

  private selectStructure(item: Placed, cage?: TrialCageColumn): void {
    const feature = this.features.find((entry) => entry.id === item.type);
    if (!feature) return;
    this.selectedLootChest = null;

    const selected: SelectedStructure = {
      type: item.type,
      key: feature.key,
      x: item.x,
      z: item.z,
      variant: item.variant ?? 0,
      y: typeof item.y === 'number' ? item.y : undefined,
      heightRejected: !!item.heightRejected,
      details: 'none',
      cage,
      spongeRooms: null,
    };
    this.selected = selected;
    const token = ++this.selectGen;

    if (feature.key === 'monument') {
      selected.details = 'ready';
    } else if (feature.key === 'fossil') {
      selected.details = 'ready';
    } else if (feature.key === 'trial_chambers') {
      if (!this.trialDetailAllowed()) {
        // Large biomes / hidden layer: stay silent, no request and no extra text.
        selected.details = 'none';
      } else if (this.trialDetailSkip.has(this.trialKey(item.x, item.z))) {
        // Prior prefetch/click failure: icon only, no frames or error text.
        selected.details = 'none';
      } else if (this.trialDetailAt(item.x, item.z)) {
        selected.details = 'ready';
      } else {
        selected.details = 'pending';
        void call<TrialChamberInfo[]>('trialChambers', {
          ...this.state(),
          chambers: [{ x: item.x, z: item.z }],
        })
          .then((list) => {
            if (token !== this.selectGen || this.selected !== selected) return;
            for (const info of list) this.trialDetail.set(this.trialKey(info.x, info.z), this.compactTrial(info));
            if (this.trialDetailAt(item.x, item.z)) {
              selected.details = 'ready';
            } else {
              // Empty / unmatched: keep the icon, no hard error.
              this.trialDetailSkip.add(this.trialKey(item.x, item.z));
              selected.details = 'none';
            }
            this.renderSelectedInfo();
            this.queueDraw();
          })
          .catch(() => {
            if (token !== this.selectGen || this.selected !== selected) return;
            this.trialDetailSkip.add(this.trialKey(item.x, item.z));
            selected.details = 'none';
            this.renderSelectedInfo();
            this.queueDraw();
          });
      }
    } else if (feature.key === 'geode') {
      selected.details = 'pending';
      selected.geode = { state: 'pending' };
      void call<GeodeChunkInfo | null>('geodeChunk', {
        version: this.getVersionName(),
        seed: this.getSeed(),
        x: item.x,
        z: item.z,
      })
        .then((info) => {
          if (token !== this.selectGen || this.selected !== selected) return;
          if (!info || !this.geodeCountsAvailable(info)) {
            // Submodule missing, engine error, or incomplete payload: hide counts.
            selected.geode = undefined;
            selected.details = 'none';
            this.renderSelectedInfo();
            return;
          }
          selected.geode = {
            state: 'ready',
            budding: info.budding,
            buddingRealistic: info.buddingRealistic,
            buddingLower: info.buddingLower,
          };
          selected.details = 'ready';
          this.renderSelectedInfo();
        })
        .catch(() => {
          if (token !== this.selectGen || this.selected !== selected) return;
          selected.geode = undefined;
          selected.details = 'none';
          this.renderSelectedInfo();
        });
    } else if (feature.key === 'fortress') {
      if (item.large) {
        selected.large = item.large;
        selected.details = 'ready';
      } else {
        selected.details = 'pending';
        void call<StructureBoundsData | null>('structureBounds', {
          ...this.state(),
          type: item.type,
          x: item.x,
          z: item.z,
        })
          .then((bounds) => {
            if (token !== this.selectGen || this.selected !== selected) return;
            if (bounds) {
              selected.large = bounds.large;
              selected.details = 'ready';
            } else {
              selected.details = 'failed';
            }
            this.renderSelectedInfo();
            this.queueDraw();
          })
          .catch(() => {
            if (token !== this.selectGen || this.selected !== selected) return;
            selected.details = 'failed';
            this.renderSelectedInfo();
            this.queueDraw();
          });
      }
    } else if (feature.key === 'stronghold') {
      const cached = this.strongholdDetailAt(item.x, item.z);
      if (cached) {
        selected.details = 'ready';
      } else {
        selected.details = 'pending';
        void call<StrongholdPortalInfo[]>('strongholdPortals', {
          ...this.state(),
          portals: [{ x: item.x, z: item.z }],
        })
          .then((list) => {
            if (token !== this.selectGen || this.selected !== selected) return;
            for (const info of list) {
              this.strongholdDetail.set(this.trialKey(info.x, info.z), this.compactStronghold(info));
            }
            selected.details = this.strongholdDetailAt(item.x, item.z) ? 'ready' : 'failed';
            this.renderSelectedInfo();
            this.queueDraw();
          })
          .catch(() => {
            if (token !== this.selectGen || this.selected !== selected) return;
            selected.details = 'failed';
            this.renderSelectedInfo();
            this.queueDraw();
          });
      }
    } else if (feature.key === 'swamp_hut') {
      this.beginSwampHutEval(item, selected, token);
    }

    this.renderSelectedInfo();
    this.queueDraw();
  }

  /** 1.18+ only; older maps keep the original no-Y inspector. */
  private swampHutEvalAllowed(): boolean {
    const v = versionTuple(this.getVersionName());
    return !!v && (v[0] > 1 || (v[0] === 1 && v[1] >= 18));
  }

  private swampHutCacheKey(x: number, z: number): string {
    const state = this.state();
    return `${state.seed}|${state.mc}|${state.largeBiomes ? 1 : 0}|${x}|${z}`;
  }

  /**
   * Click-only lysh height/biome probe. Failures stay silent (no Y, no translucency).
   * Successful !canGenerate marks the icon translucent like heightRejected.
   */
  private beginSwampHutEval(item: Placed, selected: SelectedStructure, token: number): void {
    if (!this.swampHutEvalAllowed()) {
      selected.details = 'none';
      return;
    }
    const key = this.swampHutCacheKey(item.x, item.z);
    if (this.swampHutFailed.has(key)) {
      selected.details = 'none';
      return;
    }
    const cached = this.swampHutDetail.get(key);
    if (cached) {
      this.applySwampHutResult(item, selected, cached);
      return;
    }
    selected.details = 'pending';
    void call<SwampHutHeightInfo | null>('swampHutHeight', {
      ...this.state(),
      x: item.x,
      z: item.z,
    })
      .then((info) => {
        if (token !== this.selectGen || this.selected !== selected) return;
        if (!info || typeof info.y !== 'number') {
          this.swampHutFailed.add(key);
          selected.details = 'none';
          selected.swampHut = undefined;
          this.renderSelectedInfo();
          return;
        }
        const result = { y: info.y, canGenerate: !!info.canGenerate };
        this.swampHutDetail.set(key, result);
        this.applySwampHutResult(item, selected, result);
        this.renderSelectedInfo();
        this.queueDraw();
      })
      .catch(() => {
        if (token !== this.selectGen || this.selected !== selected) return;
        this.swampHutFailed.add(key);
        selected.details = 'none';
        selected.swampHut = undefined;
        this.renderSelectedInfo();
      });
  }

  private applySwampHutResult(
    item: Placed,
    selected: SelectedStructure,
    result: { y: number; canGenerate: boolean },
  ): void {
    selected.swampHut = result;
    selected.details = 'ready';
    if (!result.canGenerate) {
      selected.heightRejected = true;
      item.heightRejected = true;
    }
  }

  /** Re-apply cached !canGenerate marks after a fresh structures() load. */
  private applyCachedSwampHutRejected(): void {
    for (const item of this.placed) {
      const feature = this.features.find((entry) => entry.id === item.type);
      if (feature?.key !== 'swamp_hut') continue;
      const cached = this.swampHutDetail.get(this.swampHutCacheKey(item.x, item.z));
      if (cached && !cached.canGenerate) item.heightRejected = true;
    }
  }

  private renderSelectedInfo(): void {
    const selected = this.selected;
    if (!selected) {
      this.info.hidden = true;
      return;
    }
    this.info.hidden = false;
    const icon = this.structureIconName(selected.key, selected.variant);
    this.infoIcon.src = icon ? `/icons/${icon}.png` : '';
    this.infoIcon.style.display = icon ? '' : 'none';
    if (selected.dungeon) {
      const mob = t(`dungeon.mob.${DUNGEON_MOB[selected.dungeon.mob] ?? 'zombie'}`);
      this.infoName.textContent = mob;
      this.infoCoords.textContent =
        typeof selected.y === 'number'
          ? `(${selected.x}, ${selected.y}, ${selected.z})`
          : `(${selected.x}, ${selected.z})`;
      this.infoDetails.innerHTML = '';
      return;
    }
    const name = this.structureVariantLabel(selected.key, selected.variant);
    this.infoName.textContent = name;
    this.infoCoords.textContent = `(${selected.x}, ${selected.z})`;

    const rows: string[] = [];
    if (selected.key === 'fossil' && typeof selected.y === 'number') {
      rows.push(`<div>${escapeText(t('common.map.heightY', { y: selected.y }))}</div>`);
    } else if (selected.large) {
      rows.push(`<div>${this.boxSizeText(selected.large)}</div>`);
    } else if (selected.key === 'swamp_hut') {
      if (selected.swampHut) {
        rows.push(`<div>${escapeText(t('common.map.heightY', { y: selected.swampHut.y }))}</div>`);
        if (!selected.swampHut.canGenerate) {
          rows.push(`<div class="muted">${escapeText(t('common.map.swampHutNotGenerated'))}</div>`);
        }
      } else if (selected.details === 'pending') {
        rows.push(`<div>${escapeText(t('common.map.calculating'))}</div>`);
      }
      // Silent fallback (failed / pre-1.18 / null): no Y row — original inspector.
    } else if (selected.key === 'trial_chambers') {
      if (!this.trialDetailAllowed()) {
        // Large biomes: silent by design (no request, no drawing, no hint).
      } else {
        const detail = this.trialDetailAt(selected.x, selected.z);
        if (detail) {
          if (!detail.exists) {
            rows.push(`<div>${escapeText(t('common.map.trialNotGenerated'))}</div>`);
          } else {
            const total = detail.spawners.length;
            const fast = detail.spawners.filter((spawner) => !spawner.slow).length;
            const slow = total - fast;
            rows.push(`<div>${escapeText(t('common.map.trialCages', { total, fast, slow }))}</div>`);
            if (selected.cage) {
              for (const line of this.trialCageLines(selected.cage)) {
                rows.push(`<div>${escapeText(line)}</div>`);
              }
            }
            if (
              this.lootUiAllowed() &&
              this.enabled.has(LOOT_MARKERS_ID) &&
              this.lootFilters.disc &&
              detail.pots.some((pot) => pot.creator)
            ) {
              const creatorPots = detail.pots.filter((pot) => pot.creator);
              rows.push(`<div>${escapeText(t('common.map.trialCreatorPots', { n: creatorPots.length }))}</div>`);
              for (const pot of creatorPots) {
                rows.push(
                  `<div class="muted">${escapeText(
                    t('common.map.trialCreatorPotAt', { x: pot.x, y: pot.y, z: pot.z }),
                  )}</div>`,
                );
              }
            }
            if (this.lootUiAllowed() && this.enabled.has(LOOT_MARKERS_ID) && this.lootFilters.sherd) {
              const sherdPots = detail.pots.filter((pot) => pot.sherd !== 0);
              if (sherdPots.length) {
                rows.push(`<div>${escapeText(t('common.map.trialSherdPots', { n: sherdPots.length }))}</div>`);
                for (const pot of sherdPots) {
                  const names = Object.entries(LOOT_SHERD)
                    .map(([bit, meta]) => (pot.sherd & (1 << Number(bit)) ? t(`common.map.sherd_${meta.name}`) : ''))
                    .filter(Boolean)
                    .join('、');
                  rows.push(
                    `<div class="muted">${escapeText(
                      t('common.map.trialSherdPotAt', { name: names, x: pot.x, y: pot.y, z: pot.z }),
                    )}</div>`,
                  );
                }
              }
            }
          }
        }
      }
    } else if (selected.key === 'geode' && selected.geode?.state === 'ready') {
      const max = selected.geode.budding;
      const realistic = selected.geode.buddingRealistic;
      const lower = selected.geode.buddingLower;
      if (
        typeof max === 'number' &&
        typeof realistic === 'number' &&
        typeof lower === 'number' &&
        Number.isFinite(max) &&
        Number.isFinite(realistic) &&
        Number.isFinite(lower)
      ) {
        // 三个口径：最大（全部母岩）/ 常见下限（同批加载会落地的）/ 下限（必然落地的）。
        rows.push(
          `<div>${escapeText(
            t('common.map.geodeBuddingBounds', {
              max,
              realistic,
              lower,
            }),
          )}</div>`,
        );
      }
    } else if (selected.key === 'stronghold') {
      // Y is exact: the backend reproduces vanilla's moveBelowSeaLevel, which
      // depends only on constant sea level / min Y plus the layout RNG state.
      const detail = this.strongholdDetailAt(selected.x, selected.z);
      if (detail?.ok) {
        rows.push(
          `<div>${escapeText(
            t('common.map.strongholdPortal', {
              x: detail.portalX,
              y: detail.portalY,
              z: detail.portalZ,
            }),
          )}</div>`,
        );
        if (detail.eyes !== null) {
          rows.push(`<div>${escapeText(t('common.map.strongholdEyes', { eyes: detail.eyes }))}</div>`);
        }
      } else if (detail?.truncated) {
        rows.push(`<div>${escapeText(t('common.map.strongholdPortalTruncated'))}</div>`);
      } else if (selected.details === 'pending') {
        rows.push(`<div>${escapeText(t('common.map.calculating'))}</div>`);
      } else if (selected.details === 'failed') {
        rows.push(`<div>${escapeText(t('common.map.boundsFailed'))}</div>`);
      }
    } else if (selected.details === 'pending') {
      rows.push(`<div>${escapeText(t('common.map.calculating'))}</div>`);
    } else if (selected.details === 'failed') {
      rows.push(`<div>${escapeText(t('common.map.boundsFailed'))}</div>`);
    }

    // Swamp hut biome-gate uses its own muted line; skip the generic surface-height note.
    if (selected.heightRejected && !(selected.key === 'swamp_hut' && selected.swampHut)) {
      rows.push(`<div class="muted">${escapeText(t('common.map.heightRejected'))}</div>`);
    }

    // 战利品信息：只对当前勾选的「展示战利品」生效；结构图层仍需打开。
    if (this.lootUiAllowed() && this.enabled.has(LOOT_MARKERS_ID) && !selected.heightRejected) {
      rows.push(...this.lootInfoLines(selected));
    }
    if (selected.key === 'monument' && this.lootFilters.misc) {
      const sponge = this.monumentSponge.get(this.trialKey(selected.x, selected.z));
      if (sponge) {
        rows.push(`<div>${escapeText(t('common.map.spongeRooms', { count: sponge.spongeRooms }))}</div>`);
      }
    }
    this.infoDetails.innerHTML = rows.join('');
  }

  private selectAt(screenX: number, screenY: number): void {
    const cage = this.findTrialCage(screenX, screenY, TRIAL_CAGE_HIT_PX);
    if (cage) {
      this.selectStructure(cage.item, cage.cage);
      return;
    }
    const pot = this.findTrialPot(screenX, screenY);
    if (pot) {
      this.selectStructure(pot.item);
      return;
    }
    // A visible portal wins over the icon underneath it: it is drawn on top, so
    // the click should hit what the user actually sees.
    const portal = this.findStrongholdPortal(screenX, screenY);
    if (portal) {
      this.selectStructure(portal.item);
      return;
    }
    // Exact loot rings are clickable even when they are far from the structure
    // icon (e.g. a bastion treasury chest).
    const loot = this.findLootMarker(screenX, screenY);
    if (loot) {
      this.selectStructure(loot.item);
      this.selectedLootChest = {
        type: loot.item.type,
        x: loot.item.x,
        z: loot.item.z,
        chestX: loot.chest.x,
        chestZ: loot.chest.z,
      };
      this.renderSelectedInfo();
      return;
    }
    const dungeon = this.findDungeonMarker(screenX, screenY);
    if (dungeon) {
      this.selectDungeonMarker(dungeon);
      return;
    }
    const radius = ICON_SIZE / 2 + 6;
    let best: Placed | null = null;
    let bestDistance = radius * radius;
    for (const item of this.placed) {
      if (item.type === -2) continue;
      const point = this.worldToScreen(item.x, item.z);
      const dx = point.x - screenX;
      const dy = point.y - screenY;
      const distance = dx * dx + dy * dy;
      if (distance <= bestDistance) {
        bestDistance = distance;
        best = item;
      }
    }
    if (best) this.selectStructure(best);
    else this.clearSelection();
  }

  private async loadSession(): Promise<MapSession | null> {
    try {
      if (window.aio?.readSession) {
        const raw = await window.aio.readSession(SESSION_NAME);
        const parsed = parseSession(raw);
        if (parsed) return parsed;
      }
    } catch {
      /* fall through */
    }
    try {
      return parseSession(localStorage.getItem('aio.session'));
    } catch {
      return null;
    }
  }

  private persistSession(): void {
    window.clearTimeout(this.saveTimer);
    this.saveTimer = window.setTimeout(() => void this.writeSession(), 120);
  }

  /** 关闭/隐藏窗口时跳过防抖立即提交一次。 */
  private flushSession(): void {
    window.clearTimeout(this.saveTimer);
    void this.writeSession();
  }

  private async writeSession(): Promise<void> {
    if (!this.loaded) return;
    const snapshot = this.exportSnapshot();
    const packed = await packSharedSeedForSession({
      seedMode: snapshot.seedMode === 'list' ? 'list' : 'single',
      seedText: snapshot.seedText || '',
      seedListPath: snapshot.seedListPath || '',
    });
    snapshot.seedMode = packed.seedMode;
    snapshot.seedText = packed.seedText || undefined;
    snapshot.seedListPath = packed.seedListPath || undefined;
    const text = serializeSession(snapshot);
    try {
      localStorage.setItem('aio.session', text);
    } catch {
      /* ignore */
    }
    try {
      const saved = await window.aio?.writeSession?.(SESSION_NAME, text);
      if (saved === false && !this.saveNoticeShown) {
        this.saveNoticeShown = true;
        showNotice(t('common.error.session-save-failed'));
      }
    } catch {
      /* ignore */
    }
  }

  private resize(): void {
    const rect = this.canvas.getBoundingClientRect();
    const w = Math.max(1, Math.floor(rect.width));
    const h = Math.max(1, Math.floor(rect.height));
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
  }

  private screenToWorld(sx: number, sy: number): { x: number; z: number } {
    return {
      x: this.cx + (sx - this.canvas.width / 2) / this.pixelsPerBlock,
      z: this.cz + (sy - this.canvas.height / 2) / this.pixelsPerBlock,
    };
  }

  private worldToScreen(x: number, z: number): { x: number; y: number } {
    return {
      x: this.canvas.width / 2 + (x - this.cx) * this.pixelsPerBlock,
      y: this.canvas.height / 2 + (z - this.cz) * this.pixelsPerBlock,
    };
  }

  /**
   * Match cubiomes-viewer QWorld::draw for 1.18+ (qual = 2.0):
   * pick the finest power-of-4 scale whose cells stay ≤ ~2 screen pixels.
   * Levels: 1, 4, 16, 64, 256, 1024 (viewer lcnt = 6).
   */
  private activeScale(): number {
    const levels = [1, 4, 16, 64, 256, 1024] as const;
    const ppb = this.pixelsPerBlock;
    let imgres = 2; // qual
    let level = 0;
    for (; level < levels.length; level++, imgres /= 4) {
      if (ppb > imgres) break;
    }
    level -= 1;
    if (level < 0) return 1;
    return levels[level];
  }

  /**
   * Coarser level painted underneath the active one as a quick-loading
   * fallback. It is preloaded while a finer level is active, so crossing a
   * zoom boundary (e.g. 1:32 -> 1:64, scale 16 -> 64) shows tiles that are
   * already cached instead of an empty canvas. 0 means there is no underlay.
   */
  private underlayScaleFor(scale: number): number {
    if (scale === 1) {
      return TILE_CELLS * 4 * this.pixelsPerBlock <= MAX_TILE_DRAW_PX ? 4 : 0;
    }
    return scale < 1024 ? scale * 4 : 0;
  }

  private schedule(clear = false): void {
    if (clear) {
      this.tiles.clear();
      this.pending.clear();
      this.inflight.clear();
      this.attempts.clear();
      this.flushQueued = false;
      this.generation += 1;
      this.featureGen += 1;
      this.slimeCanvas = null;
      this.slimeFlight = false;
      this.placed = [];
      this.clearTrialDetail();
      this.clearStrongholdDetail();
      this.clearSwampHutDetail();
      this.clearSelection();
    }
    this.queueDraw();
    // Clearing bumps featureGen and empties `placed`. Re-request structures once
    // the map is live — otherwise a later invalidate (e.g. colormap load right
    // after startup) drops the in-flight result and nothing draws until zoom.
    if (clear && this.loaded) this.queueFeatures();
  }

  /** Drop cached biome/terrain tiles after the colormap changes. */
  invalidateBiomeColors(): void {
    this.schedule(true);
  }

  /**
   * Dim non-listed biomes on subsequent tiles. Empty array clears highlight mode.
   * Skips cache invalidation when the highlight set is unchanged, and when the
   * first call is an empty set (matches the native default) so startup does not
   * wipe tiles that were already painted with default colours.
   */
  async setBiomeHighlight(ids: number[]): Promise<void> {
    const key = ids
      .slice()
      .sort((a, b) => a - b)
      .join(',');
    await call('setBiomeHighlight', { ids });
    if (key === this.biomeHighlightKey) return;
    const wasUnset = this.biomeHighlightKey === '\0';
    this.biomeHighlightKey = key;
    if (wasUnset && key === '') return;
    this.invalidateBiomeColors();
  }

  /** Drop cached chamber layouts when the world/version changes or the layer is turned off. */
  private clearTrialDetail(): void {
    this.trialEpoch += 1;
    this.trialDetail.clear();
    this.trialInflight.clear();
    this.trialDetailSkip.clear();
    this.trialHover = null;
    this.trialFailed = false;
    window.clearTimeout(this.trialTimer);
  }

  /** Drop click-time swamp hut Y / biome-gate results when the world changes. */
  private clearSwampHutDetail(): void {
    this.swampHutDetail.clear();
    this.swampHutFailed.clear();
  }

  /** Same, for the stronghold portal layer. */
  private clearStrongholdDetail(): void {
    this.strongholdEpoch += 1;
    this.strongholdDetail.clear();
    this.strongholdInflight.clear();
    this.strongholdFailed = false;
    window.clearTimeout(this.strongholdTimer);
  }

  private queueDraw(): void {
    if (this.drawing) {
      this.drawQueued = true;
      return;
    }
    this.draw();
  }

  private queueFeatures(): void {
    window.clearTimeout(this.featureTimer);
    this.featureTimer = window.setTimeout(() => void this.loadFeatures(), 180);
    this.queueTrialDetails();
    this.queueStrongholdDetails();
  }

  private trialKey(x: number, z: number): string {
    return `${x}|${z}`;
  }

  /** Show budding counts only when the geode engine returned a complete success payload. */
  private geodeCountsAvailable(info: GeodeChunkInfo): boolean {
    if (info.ok === false || !info.exists) return false;
    return (
      Number.isFinite(info.budding) && Number.isFinite(info.buddingRealistic) && Number.isFinite(info.buddingLower)
    );
  }

  /**
   * Trial map details are only valid for the overworld, without large biomes
   * (the trial biome bridge has no LARGE_BIOMES flag), and while the layer is on.
   * Large biomes are skipped silently: no request, no drawing, no hint.
   */
  private trialDetailAllowed(): boolean {
    if (Number(this.dimension.value) !== 0) return false;
    if (this.large.checked) return false;
    if (this.trialTypeId < 0 || !this.enabled.has(this.trialTypeId)) return false;
    return !this.trialFailed;
  }

  private trialFramesVisible(): boolean {
    return this.trialDetailAllowed() && this.pixelsPerBlock >= TRIAL_FRAME_MIN_PPB;
  }

  private trialSpawnersVisible(): boolean {
    return this.trialDetailAllowed() && this.pixelsPerBlock >= TRIAL_CAGE_MIN_PPB;
  }

  private trialPotsVisible(): boolean {
    return (
      this.trialDetailAllowed() &&
      this.enabled.has(LOOT_MARKERS_ID) &&
      (this.lootFilters.disc || this.lootFilters.sherd) &&
      this.pixelsPerBlock >= TRIAL_POT_MIN_PPB
    );
  }

  /** 陶罐在当前筛选下是否绘制/可点击：Creator 走唱片筛选，纹样走陶片筛选。 */
  private trialPotShown(pot: TrialCreatorPot): boolean {
    if (pot.creator && this.lootFilters.disc) return true;
    return pot.sherd !== 0 && this.lootFilters.sherd;
  }

  private queueTrialDetails(): void {
    window.clearTimeout(this.trialTimer);
    if (!this.trialFramesVisible()) return;
    this.trialTimer = window.setTimeout(() => void this.loadTrialDetails(), TRIAL_DETAIL_DEBOUNCE);
  }

  private trialViewport(): { x0: number; z0: number; x1: number; z1: number } {
    const view = this.viewBounds();
    const pad = TRIAL_DETAIL_MARGIN;
    return { x0: view.x0 - pad, z0: view.z0 - pad, x1: view.x1 + pad, z1: view.z1 + pad };
  }

  private async loadTrialDetails(): Promise<void> {
    if (!this.trialFramesVisible()) return;
    const view = this.trialViewport();
    const todo: Placed[] = [];
    for (const item of this.placed) {
      if (item.type !== this.trialTypeId) continue;
      if (item.x < view.x0 || item.x > view.x1 || item.z < view.z0 || item.z > view.z1) continue;
      const key = this.trialKey(item.x, item.z);
      if (this.trialDetail.has(key) || this.trialInflight.has(key) || this.trialDetailSkip.has(key)) continue;
      todo.push(item);
    }
    if (!todo.length) return;
    const center = this.viewBounds();
    const midX = (center.x0 + center.x1) / 2;
    const midZ = (center.z0 + center.z1) / 2;
    todo.sort((a, b) => {
      const da = (a.x - midX) ** 2 + (a.z - midZ) ** 2;
      const db = (b.x - midX) ** 2 + (b.z - midZ) ** 2;
      return da - db;
    });
    const batch = todo.slice(0, TRIAL_DETAIL_BATCH);
    for (const item of batch) this.trialInflight.add(this.trialKey(item.x, item.z));
    const epoch = this.trialEpoch;
    const viewToken = ++this.trialView;
    try {
      const list = await call<TrialChamberInfo[]>('trialChambers', {
        ...this.state(),
        chambers: batch.map((item) => ({ x: item.x, z: item.z })),
      });
      if (epoch !== this.trialEpoch) return;
      const got = new Set<string>();
      for (const info of list) {
        const key = this.trialKey(info.x, info.z);
        got.add(key);
        this.trialDetail.set(key, this.compactTrial(info));
      }
      // Missing entries: skip quietly (icon only) instead of hard-failing the layer.
      for (const item of batch) {
        const key = this.trialKey(item.x, item.z);
        if (!got.has(key) && !this.trialDetail.has(key)) this.trialDetailSkip.add(key);
      }
      this.trimTrialCache();
      this.queueDraw();
      // Continue one batch at a time; the view token drops stale continuations.
      if (viewToken === this.trialView && this.trialFramesVisible()) {
        this.trialTimer = window.setTimeout(() => void this.loadTrialDetails(), 16);
      }
    } catch {
      // Silent: remember coords so we do not retry every pan; keep icons, no frames.
      if (epoch === this.trialEpoch) {
        for (const item of batch) this.trialDetailSkip.add(this.trialKey(item.x, item.z));
      }
    } finally {
      for (const item of batch) this.trialInflight.delete(this.trialKey(item.x, item.z));
    }
  }

  /** Aggregate cages by XZ and pre-compute the frame extent used for culling. */
  private compactTrial(info: TrialChamberInfo): TrialChamberDetail {
    const columns = new Map<string, TrialCageColumn>();
    for (const spawner of info.spawners) {
      const key = this.trialKey(spawner.x, spawner.z);
      let column = columns.get(key);
      if (!column) {
        column = { x: spawner.x, z: spawner.z, entries: [], slow: spawner.slow, mixed: false };
        columns.set(key, column);
      }
      column.entries.push(spawner);
      if (spawner.slow !== column.slow) column.mixed = true;
    }
    const cages = [...columns.values()];
    for (const column of cages) column.entries.sort((a, b) => a.y - b.y);

    let extent: TrialChamberDetail['extent'];
    const whole = info.bounds;
    if (whole && whole.maxX > whole.minX && whole.maxZ > whole.minZ) {
      // Engine-provided outer bounds already include the one-block horizontal pad.
      extent = { minX: whole.minX, minZ: whole.minZ, maxX: whole.maxX, maxZ: whole.maxZ };
    } else if (info.frames.length) {
      let minX = Number.POSITIVE_INFINITY;
      let minZ = Number.POSITIVE_INFINITY;
      let maxX = Number.NEGATIVE_INFINITY;
      let maxZ = Number.NEGATIVE_INFINITY;
      for (const frame of info.frames) {
        if (frame.minX < minX) minX = frame.minX;
        if (frame.minZ < minZ) minZ = frame.minZ;
        if (frame.maxX > maxX) maxX = frame.maxX;
        if (frame.maxZ > maxZ) maxZ = frame.maxZ;
      }
      if (Number.isFinite(minX)) extent = { minX, minZ, maxX, maxZ };
    }
    return {
      exists: info.exists,
      pieces: info.pieces,
      frames: info.frames,
      spawners: info.spawners,
      pots: info.pots ?? [],
      cages,
      extent,
    };
  }

  private trialDetailAt(x: number, z: number): TrialChamberDetail | undefined {
    return this.trialDetail.get(this.trialKey(x, z));
  }

  /** Drop off-screen chambers when panning accumulates too many parsed layouts. */
  private trimTrialCache(): void {
    if (this.trialDetail.size <= TRIAL_DETAIL_CACHE) return;
    const view = this.trialViewport();
    for (const [key, detail] of [...this.trialDetail]) {
      if (this.trialInflight.has(key)) continue;
      if (detail.extent) {
        const e = detail.extent;
        if (e.maxX < view.x0 || e.minX > view.x1 || e.maxZ < view.z0 || e.minZ > view.z1) {
          this.trialDetail.delete(key);
        }
      }
    }
    if (this.trialDetail.size > TRIAL_DETAIL_CACHE) this.trialDetail.clear();
    this.trialHover = null;
  }

  /* ---------------------------------------------------------------------- */
  /* Stronghold End portals                                                 */
  /* ---------------------------------------------------------------------- */

  /**
   * Portal details are available for the overworld whenever the stronghold
   * layer is on. Unlike trial chambers, large biomes are fine: the stronghold
   * salt config does not depend on the biome.
   */
  private strongholdDetailAllowed(): boolean {
    if (Number(this.dimension.value) !== 0) return false;
    if (this.strongholdTypeId < 0 || !this.enabled.has(this.strongholdTypeId)) return false;
    return !this.strongholdFailed;
  }

  private queueStrongholdDetails(): void {
    window.clearTimeout(this.strongholdTimer);
    if (!this.strongholdDetailAllowed()) return;
    this.strongholdTimer = window.setTimeout(() => void this.loadStrongholdDetails(), STRONGHOLD_DETAIL_DEBOUNCE);
  }

  private strongholdViewport(): { x0: number; z0: number; x1: number; z1: number } {
    const view = this.viewBounds();
    const pad = STRONGHOLD_DETAIL_MARGIN;
    return { x0: view.x0 - pad, z0: view.z0 - pad, x1: view.x1 + pad, z1: view.z1 + pad };
  }

  /** Portal data already cached for one stronghold icon point. */
  private strongholdDetailAt(x: number, z: number): StrongholdPortalDetail | undefined {
    return this.strongholdDetail.get(this.trialKey(x, z));
  }

  private compactStronghold(info: StrongholdPortalInfo): StrongholdPortalDetail {
    return {
      ok: info.ok,
      truncated: info.truncated,
      portalX: info.portalX ?? 0,
      portalZ: info.portalZ ?? 0,
      portalY: info.portalY ?? 0,
      roomMinY: info.roomMinY ?? 0,
      roomMaxY: info.roomMaxY ?? 0,
      eyes: info.eyes === undefined ? null : info.eyes,
      frame: info.frame ?? null,
      footprint: info.footprint ?? null,
    };
  }

  private async loadStrongholdDetails(): Promise<void> {
    if (!this.strongholdDetailAllowed()) return;
    const view = this.strongholdViewport();
    const todo: Placed[] = [];
    for (const item of this.placed) {
      if (item.type !== this.strongholdTypeId) continue;
      if (item.x < view.x0 || item.x > view.x1 || item.z < view.z0 || item.z > view.z1) continue;
      const key = this.trialKey(item.x, item.z);
      if (this.strongholdDetail.has(key) || this.strongholdInflight.has(key)) continue;
      todo.push(item);
    }
    if (!todo.length) return;

    const center = this.viewBounds();
    const midX = (center.x0 + center.x1) / 2;
    const midZ = (center.z0 + center.z1) / 2;
    todo.sort((a, b) => {
      const da = (a.x - midX) ** 2 + (a.z - midZ) ** 2;
      const db = (b.x - midX) ** 2 + (b.z - midZ) ** 2;
      return da - db;
    });

    const batch = todo.slice(0, STRONGHOLD_DETAIL_BATCH);
    for (const item of batch) this.strongholdInflight.add(this.trialKey(item.x, item.z));
    const epoch = this.strongholdEpoch;
    const viewToken = ++this.strongholdView;
    try {
      const list = await call<StrongholdPortalInfo[]>('strongholdPortals', {
        ...this.state(),
        portals: batch.map((item) => ({ x: item.x, z: item.z })),
      });
      if (epoch !== this.strongholdEpoch) return;
      for (const info of list) {
        this.strongholdDetail.set(this.trialKey(info.x, info.z), this.compactStronghold(info));
      }
      this.trimStrongholdCache();
      this.queueDraw();
      if (list.length < batch.length) {
        // Engine rejected the version/batch; stop instead of retrying every pan.
        this.strongholdFailed = true;
        return;
      }
      if (viewToken === this.strongholdView && this.strongholdDetailAllowed()) {
        this.strongholdTimer = window.setTimeout(() => void this.loadStrongholdDetails(), 16);
      }
    } catch {
      if (epoch === this.strongholdEpoch) this.strongholdFailed = true;
    } finally {
      for (const item of batch) this.strongholdInflight.delete(this.trialKey(item.x, item.z));
    }
  }

  /** Drop off-screen portal details once the cache outgrows its budget. */
  private trimStrongholdCache(): void {
    if (this.strongholdDetail.size <= STRONGHOLD_DETAIL_CACHE) return;
    const view = this.strongholdViewport();
    const icons = new Map(this.placed.map((item) => [this.trialKey(item.x, item.z), item]));
    for (const key of [...this.strongholdDetail.keys()]) {
      if (this.strongholdInflight.has(key)) continue;
      const icon = icons.get(key);
      if (!icon) {
        this.strongholdDetail.delete(key);
        continue;
      }
      if (icon.x < view.x0 || icon.x > view.x1 || icon.z < view.z0 || icon.z > view.z1) {
        this.strongholdDetail.delete(key);
      }
    }
    if (this.strongholdDetail.size > STRONGHOLD_DETAIL_CACHE) this.strongholdDetail.clear();
  }

  /** Strongholds in view whose portal was successfully located. */
  private visibleStrongholdPortals(): Placed[] {
    if (!this.strongholdDetailAllowed()) return [];
    const view = this.viewBounds();
    const out: Placed[] = [];
    for (const item of this.placed) {
      if (item.type !== this.strongholdTypeId) continue;
      const detail = this.strongholdDetailAt(item.x, item.z);
      const frame = detail?.frame;
      if (!detail || !detail.ok || !frame) continue;
      // Cull by the portal, not by the start icon: at the closest zoom levels
      // the icon is dozens of blocks away and already outside the viewport,
      // while the portal (and its icon marker) is still on screen.
      if (frame.maxX + 1 <= view.x0 || frame.minX >= view.x1 || frame.maxZ + 1 <= view.z0 || frame.minZ >= view.z1) {
        continue;
      }
      out.push(item);
    }
    return out;
  }

  /** Nearest portal under the cursor/click; preferred over the icon hit test. */
  private findStrongholdPortal(
    screenX: number,
    screenY: number,
  ): { item: Placed; detail: StrongholdPortalDetail } | null {
    if (!this.strongholdDetailAllowed()) return null;
    let best: { item: Placed; detail: StrongholdPortalDetail } | null = null;
    let bestDistance = STRONGHOLD_PORTAL_HIT_PX * STRONGHOLD_PORTAL_HIT_PX;
    for (const item of this.visibleStrongholdPortals()) {
      const detail = this.strongholdDetailAt(item.x, item.z);
      if (!detail) continue;
      const point = this.worldToScreen(detail.portalX + 0.5, detail.portalZ + 0.5);
      const dx = point.x - screenX;
      const dy = point.y - screenY;
      const distance = dx * dx + dy * dy;
      if (distance <= bestDistance) {
        bestDistance = distance;
        best = { item, detail };
      }
    }
    return best;
  }

  /** Loaded chambers whose whole-trial extent intersects the viewport. */
  private visibleTrialChambers(): Placed[] {
    if (!this.trialDetailAllowed()) return [];
    const view = this.viewBounds();
    const out: Placed[] = [];
    for (const item of this.placed) {
      if (item.type !== this.trialTypeId) continue;
      const detail = this.trialDetailAt(item.x, item.z);
      if (!detail || !detail.exists || !detail.extent) continue;
      const e = detail.extent;
      if (e.maxX < view.x0 || e.minX > view.x1 || e.maxZ < view.z0 || e.minZ > view.z1) continue;
      out.push(item);
    }
    return out;
  }

  /** Nearest cage column under the cursor/click, limited to loaded chambers. */
  private findTrialCage(
    screenX: number,
    screenY: number,
    radiusPx: number,
  ): { item: Placed; cage: TrialCageColumn } | null {
    if (!this.trialSpawnersVisible()) return null;
    let best: { item: Placed; cage: TrialCageColumn } | null = null;
    let bestDistance = radiusPx * radiusPx;
    for (const item of this.visibleTrialChambers()) {
      const detail = this.trialDetailAt(item.x, item.z);
      if (!detail) continue;
      for (const cage of detail.cages) {
        const point = this.worldToScreen(cage.x + 0.5, cage.z + 0.5);
        const dx = point.x - screenX;
        const dy = point.y - screenY;
        const distance = dx * dx + dy * dy;
        if (distance <= bestDistance) {
          bestDistance = distance;
          best = { item, cage };
        }
      }
    }
    return best;
  }

  private updateTrialHover(screenX: number, screenY: number): void {
    const hit = this.findTrialCage(screenX, screenY, TRIAL_CAGE_HOVER_PX);
    const next = hit?.cage ?? null;
    const same =
      next === null
        ? this.trialHover === null
        : this.trialHover !== null &&
          this.trialHover.x === next.x &&
          this.trialHover.z === next.z &&
          this.trialHover.slow === next.slow &&
          this.trialHover.entries.length === next.entries.length;
    if (same) return;
    this.trialHover = next;
    this.syncReadout();
    this.queueDraw();
  }

  /** Cage detail lines for the readout and the info card (one line per Y when mixed). */
  private trialCageLines(column: TrialCageColumn): string[] {
    if (!column.entries.length) return [];
    const kindOf = (slow: boolean) => t(slow ? 'common.map.trialCageSlow' : 'common.map.trialCageFast');
    if (column.mixed) {
      return column.entries.map((entry) =>
        t('common.map.trialCageAt', {
          kind: kindOf(entry.slow),
          x: entry.x,
          y: entry.y,
          z: entry.z,
        }),
      );
    }
    const kind = kindOf(column.slow);
    if (column.entries.length === 1) {
      const entry = column.entries[0];
      return [t('common.map.trialCageAt', { kind, x: entry.x, y: entry.y, z: entry.z })];
    }
    const ys = column.entries.map((entry) => entry.y).join('、');
    return [t('common.map.trialCageColumn', { kind, x: column.x, z: column.z, ys })];
  }

  private tileKey(state: ReturnType<MapView['state']>, layer: number, scale: number, x: number, z: number): string {
    // `layer` sits before `scale` so existing key parsers (which pop z/x/scale)
    // keep working unchanged. Liquid flag invalidates paint without changing layer.
    const liquid = state.showLiquidSurface ? 1 : 0;
    const surface = state.surfaceBiomes ? 1 : 0;
    return `${state.mc}|${state.seed}|${state.dim}|${state.largeBiomes ? 1 : 0}|${state.y}|${surface}|${liquid}|${layer}|${scale}|${x}|${z}`;
  }

  private draw(): void {
    this.drawing = true;
    this.drawQueued = false;
    try {
      this.resize();
      const ctx = this.canvas.getContext('2d');
      if (!ctx || !this.version.value) return;
      ctx.imageSmoothingEnabled = false;
      ctx.fillStyle = '#0e1116';
      ctx.fillRect(0, 0, this.canvas.width, this.canvas.height);
      const scale = this.activeScale();
      this.lastActiveScale = scale;
      const levels: number[] = [];
      // At finest zoom only request/draw scale 1; keep scale 4 underlay only while it still fits GPU limits.
      // Coarser zooms keep underlays up to 1:1024 (cubiomes-viewer 1.18+ lcnt).
      const underlayOk = TILE_CELLS * 4 * this.pixelsPerBlock <= MAX_TILE_DRAW_PX;
      const maxLevel = scale === 1 ? (underlayOk ? 4 : 1) : 1024;
      for (let level = scale; level <= maxLevel; level *= 4) levels.push(level);
      const state = this.state();
      this.pruneTilePipeline();
      for (const level of [...levels].reverse()) {
        const request =
          level === scale || (scale === 1 && level === 4 && underlayOk) || (scale > 1 && level === scale * 4);
        this.paintLevel(ctx, state, level, request);
      }
      this.evictTiles();
      this.drawGrid(ctx, scale);
      this.drawAreaOverlay(ctx);
      this.drawSlime(ctx, state);
      this.drawDungeonMarkers(ctx);
      this.drawSpawnCircles(ctx);
      this.drawStructureFrames(ctx);
      this.drawTrialFrames(ctx);
      this.drawTrialSpawners(ctx);
      this.drawTrialPots(ctx);
      // Portals are drawn after the icons so a portal that overlaps its icon
      // is still visible (and clickable) — see the plan's hit-test priority.
      this.drawPlaced(ctx);
      this.drawStrongholdPortals(ctx);
      this.drawSelection(ctx);
      this.syncReadout();
    } finally {
      this.drawing = false;
      if (this.drawQueued) this.queueDraw();
    }
  }

  /** Compose the pointer readout from the current biome, hovered cage and coordinates. */
  private syncReadout(): void {
    const parts = [`${Math.round(this.pointer.x)}, ${Math.round(this.pointer.z)}`];
    if (this.biomeName) parts.push(biomeLabel(this.biomeName));
    parts.push(...this.terrainReadout());
    if (this.trialHover) parts.push(...this.trialCageLines(this.trialHover));
    const text = parts.join('  ');
    if (this.readout.textContent !== text) this.readout.textContent = text;
  }

  /**
   * Display solid height under the pointer on the current 1:1 terrain tile,
   * or null when that tile is not cached yet.
   */
  private hoveredTerrainHeight(): number | null {
    if (this.activeScale() !== 1 || this.terrainFailed) return null;
    const layer = this.terrainLayerFor(1);
    if (layer === 0) return null;
    const x0 = Math.floor(this.pointer.x / TILE_CELLS) * TILE_CELLS;
    const z0 = Math.floor(this.pointer.z / TILE_CELLS) * TILE_CELLS;
    const tile = this.tiles.get(this.tileKey(this.state(), layer, 1, x0, z0));
    if (!tile?.height) return null;
    const ix = Math.min(TILE_CELLS - 1, Math.max(0, Math.floor(this.pointer.x) - x0));
    const iz = Math.min(TILE_CELLS - 1, Math.max(0, Math.floor(this.pointer.z) - z0));
    return tile.height[iz * TILE_CELLS + ix];
  }

  /**
   * Surface Y and cave-opening fluid level for the hovered 1:1 terrain tile.
   * Returns nothing when the pointer is over an unloaded tile or a zoom level
   * without the real terrain layer.
   */
  private terrainReadout(): string[] {
    if (this.activeScale() !== 1 || this.terrainFailed) return [];
    const layer = this.terrainLayerFor(1);
    if (layer === 0) return [];
    const tile = this.tiles.get(
      this.tileKey(
        this.state(),
        layer,
        1,
        Math.floor(this.pointer.x / TILE_CELLS) * TILE_CELLS,
        Math.floor(this.pointer.z / TILE_CELLS) * TILE_CELLS,
      ),
    );
    if (!tile) return [];
    const x0 = Math.floor(this.pointer.x / TILE_CELLS) * TILE_CELLS;
    const z0 = Math.floor(this.pointer.z / TILE_CELLS) * TILE_CELLS;
    const ix = Math.min(TILE_CELLS - 1, Math.max(0, Math.floor(this.pointer.x) - x0));
    const iz = Math.min(TILE_CELLS - 1, Math.max(0, Math.floor(this.pointer.z) - z0));
    const parts: string[] = [];
    const theoretical = t('common.map.theoreticalSuffix');
    const idx = iz * TILE_CELLS + ix;
    if (tile.height) {
      const y = tile.height[idx];
      const text = t('common.map.heightY', { y });
      parts.push(y <= -64 ? `${text}${theoretical}` : text);
    }
    // Always report liquid surface when present (independent of the paint toggle).
    const dim = Number(this.dimension.value);
    const cell = (iz >> 2) * CAVE_CELLS + (ix >> 2);
    const opening = tile.mask ? tile.mask[cell] : 0;
    let liquid = tile.liquidY ? tile.liquidY[idx] : NO_LIQUID_Y;
    let kind = tile.liquidKind ? tile.liquidKind[idx] : 0;
    if (liquid === NO_LIQUID_Y && tile.height) {
      // Fallback for older tiles / surface ocean inference from biome + solid.
      // When the sample cut is already at/below the lava band, height is often
      // clamped to that Y and must not be treated as the lava sea.
      const solid = tile.height[idx];
      const sampleY = Number(this.y.value);
      if (dim === -1 && solid < NETHER_LAVA_Y) {
        liquid = NETHER_LAVA_Y;
        kind = 2;
      } else if (dim === 0 && solid <= LAVA_TOP_BLOCK && Number.isFinite(sampleY) && sampleY > LAVA_TOP_BLOCK) {
        liquid = LAVA_TOP_BLOCK;
        kind = 2;
      }
    }
    if (liquid !== NO_LIQUID_Y) {
      // Prefer native kind; fall back to lava-sea / nether / cave-opening hints.
      const lava = kind === 2 || (kind !== 1 && (dim === -1 || liquid <= LAVA_TOP_BLOCK || opening === CAVE_LAVA));
      parts.push(t(lava ? 'common.map.lavaY' : 'common.map.waterY', { y: liquid }));
    }
    if (tile.mask && tile.floodY) {
      if (opening === CAVE_WATER || opening === CAVE_LAVA) {
        const y = tile.floodY[cell];
        // Skip when liquidY already reported this same surface height.
        if (liquid === NO_LIQUID_Y || y !== liquid) {
          const key = opening === CAVE_LAVA ? 'common.map.lavaY' : 'common.map.waterY';
          const text = t(key, { y });
          parts.push(y < -54 ? `${text}${theoretical}` : text);
        }
      }
    }
    return parts;
  }

  /**
   * Draw the lava-filled cheese cave openings into a tile-sized canvas.
   * Water and dry openings are left alone: the old light-blue fill looked like
   * stray dots on the relief, so only lava keeps a marker.
   */
  private buildCaveCanvas(mask: Uint8Array): HTMLCanvasElement | undefined {
    const canvas = document.createElement('canvas');
    canvas.width = TILE_CELLS;
    canvas.height = TILE_CELLS;
    const ctx = canvas.getContext('2d');
    if (!ctx) return undefined;
    let painted = false;
    for (let cz = 0; cz < CAVE_CELLS; cz++) {
      for (let cx = 0; cx < CAVE_CELLS; cx++) {
        const value = mask[cz * CAVE_CELLS + cx];
        if (value !== CAVE_LAVA) continue;
        ctx.fillStyle = CAVE_FILL_LAVA;
        ctx.fillRect(cx * CAVE_CELL_SIZE, cz * CAVE_CELL_SIZE, CAVE_CELL_SIZE, CAVE_CELL_SIZE);
        painted = true;
      }
    }
    return painted ? canvas : undefined;
  }

  /** Give up on the terrain layer for this session and go back to biome tiles. */
  private failTerrain(): void {
    if (this.terrainFailed) return;
    this.terrainFailed = true;
    this.terrain.checked = false;
    this.surfaceBiome.checked = false;
    showNotice(t('common.error.terrain-failed'));
    this.syncLayerControls();
    this.queueDraw();
  }

  private drawSpawnCircles(ctx: CanvasRenderingContext2D): void {
    if (!this.spawnOverlays.length) return;
    ctx.save();
    ctx.strokeStyle = 'rgba(110, 220, 120, 0.95)';
    ctx.lineWidth = 2;
    ctx.fillStyle = 'rgba(110, 220, 120, 0.85)';
    for (const overlay of this.spawnOverlays) {
      const center = this.worldToScreen(overlay.x, overlay.z);
      const shape = overlay.shape ?? 'circle';
      if (shape === 'square') {
        const half = Math.max(1, Math.floor(overlay.outer ?? overlay.radii?.[0] ?? 128));
        this.drawWorldRect(
          ctx,
          overlay.x - half,
          overlay.z - half,
          overlay.x + half,
          overlay.z + half,
          'rgba(110, 220, 120, 0.95)',
        );
        ctx.strokeStyle = 'rgba(110, 220, 120, 0.95)';
        ctx.lineWidth = 2;
        for (const radius of overlay.radii ?? []) {
          const px = radius * this.pixelsPerBlock;
          ctx.beginPath();
          ctx.arc(center.x, center.y, px, 0, Math.PI * 2);
          ctx.stroke();
        }
      } else {
        for (const radius of overlay.radii ?? [24, 128]) {
          const px = radius * this.pixelsPerBlock;
          ctx.beginPath();
          ctx.arc(center.x, center.y, px, 0, Math.PI * 2);
          ctx.stroke();
        }
      }
      ctx.beginPath();
      ctx.arc(center.x, center.y, 3, 0, Math.PI * 2);
      ctx.fill();
      if (overlay.label) {
        const radius = shape === 'square' ? Math.max(1, Math.floor(overlay.outer ?? 128)) : (overlay.radii?.[0] ?? 128);
        const px = radius * this.pixelsPerBlock;
        ctx.font = '12px "Segoe UI", "Microsoft YaHei", sans-serif';
        const width = ctx.measureText(overlay.label).width;
        const fitsRight = center.x + px + 8 + width + 8 <= ctx.canvas.width;
        const x = fitsRight ? center.x + px + 8 : center.x - px - 8 - width - 8;
        const y = center.y - 8;
        ctx.fillStyle = 'rgba(10, 12, 16, 0.86)';
        ctx.fillRect(x - 4, y - 9, width + 8, 18);
        ctx.strokeStyle = 'rgba(110, 220, 120, 0.75)';
        ctx.lineWidth = 1;
        ctx.strokeRect(x - 4, y - 9, width + 8, 18);
        ctx.fillStyle = '#d7f5dd';
        ctx.textBaseline = 'middle';
        ctx.fillText(overlay.label, x, y);
      }
    }
    if (this.spawnMidpoint && this.spawnOverlays.length >= 2) {
      const a = this.spawnOverlays[0];
      const b = this.spawnOverlays[1];
      const mid = this.worldToScreen(Math.trunc((a.x + b.x) / 2), Math.trunc((a.z + b.z) / 2));
      ctx.fillStyle = 'rgba(255, 255, 255, 0.95)';
      ctx.strokeStyle = 'rgba(20, 24, 30, 0.9)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(mid.x, mid.y, 4, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }
    ctx.restore();
  }

  private drawAreaOverlay(ctx: CanvasRenderingContext2D): void {
    const overlay = this.areaOverlay;
    if (!overlay) return;
    const color = overlay.color ?? '#e6bf5a';
    if (overlay.kind === 'circle') {
      const center = this.worldToScreen(overlay.x, overlay.z);
      const radius = Math.max(1, overlay.radius ?? 128);
      ctx.save();
      ctx.strokeStyle = color;
      ctx.lineWidth = 2;
      ctx.setLineDash([5, 4]);
      ctx.beginPath();
      ctx.arc(center.x, center.y, radius * this.pixelsPerBlock, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
      return;
    }
    const width = Math.max(1, overlay.width ?? 1);
    const height = Math.max(1, overlay.height ?? 1);
    const minX = overlay.x - Math.floor(width / 2);
    const minZ = overlay.z - Math.floor(height / 2);
    this.drawWorldRect(ctx, minX, minZ, minX + width - 1, minZ + height - 1, color);
  }

  /**
   * Blit a 128×128 tile canvas into the map. When the on-screen size would
   * exceed MAX_TILE_DRAW_PX (common at 1:1 max zoom), clip to the viewport and
   * use a source rect so the GPU never sees a multi-k destination.
   */
  private blitTile(
    ctx: CanvasRenderingContext2D,
    source: HTMLCanvasElement,
    ox: number,
    oy: number,
    dw: number,
    dh: number,
  ): void {
    if (dw <= 0 || dh <= 0) return;
    if (dw <= MAX_TILE_DRAW_PX && dh <= MAX_TILE_DRAW_PX) {
      ctx.drawImage(source, ox, oy, dw, dh);
      return;
    }
    const dx0 = Math.max(ox, 0);
    const dy0 = Math.max(oy, 0);
    const dx1 = Math.min(ox + dw, ctx.canvas.width);
    const dy1 = Math.min(oy + dh, ctx.canvas.height);
    if (dx1 <= dx0 || dy1 <= dy0) return;
    const sx = ((dx0 - ox) / dw) * TILE_CELLS;
    const sy = ((dy0 - oy) / dh) * TILE_CELLS;
    const sw = ((dx1 - dx0) / dw) * TILE_CELLS;
    const sh = ((dy1 - dy0) / dh) * TILE_CELLS;
    if (!(sw > 0) || !(sh > 0)) return;
    ctx.drawImage(source, sx, sy, sw, sh, dx0, dy0, dx1 - dx0, dy1 - dy0);
  }

  private paintLevel(
    ctx: CanvasRenderingContext2D,
    state: ReturnType<MapView['state']>,
    scale: number,
    request: boolean,
  ): void {
    const tileBlocks = TILE_CELLS * scale;
    const layer = this.terrainLayerFor(scale);
    const view = this.viewBounds();
    // Pad by one tile so the viewport rim never shows a half-evicted edge.
    const x0 = Math.floor(view.x0 / tileBlocks) * tileBlocks - tileBlocks;
    const z0 = Math.floor(view.z0 / tileBlocks) * tileBlocks - tileBlocks;
    const x1 = view.x1 + tileBlocks;
    const z1 = view.z1 + tileBlocks;
    for (let z = z0; z < z1; z += tileBlocks) {
      for (let x = x0; x < x1; x += tileBlocks) {
        const key = this.tileKey(state, layer, scale, x, z);
        const tile = this.tiles.get(key);
        // Integer-pixel destinations: float origins leave 1px gaps / overlaps at
        // large zooms when adjacent tiles round differently.
        const origin = this.worldToScreen(x, z);
        const corner = this.worldToScreen(x + tileBlocks, z + tileBlocks);
        const ox = Math.round(origin.x);
        const oy = Math.round(origin.y);
        const dw = Math.max(1, Math.round(corner.x) - ox);
        const dh = Math.max(1, Math.round(corner.y) - oy);
        if (tile) {
          try {
            this.blitTile(ctx, tile.canvas, ox, oy, dw, dh);
            // Cave openings sit above the relief but below the grid/structures.
            if (tile.cave) this.blitTile(ctx, tile.cave, ox, oy, dw, dh);
          } catch {
            /* oversized/invalid draw must not blank the whole frame */
          }
        } else if (request) {
          this.enqueueTile(key, layer, scale, x / scale, z / scale);
        }
      }
    }
  }

  /** Pending budget for the current viewport (active level + underlay + pad). */
  private pendingLimit(): number {
    const view = this.viewBounds();
    const scale = this.activeScale();
    const span = TILE_CELLS * scale;
    const cols = Math.ceil((view.x1 - view.x0) / span) + 4;
    const rows = Math.ceil((view.z1 - view.z0) / span) + 4;
    return Math.min(MAX_PENDING, Math.max(MIN_PENDING, cols * rows * 2 + 32));
  }

  private enqueueTile(key: string, layer: MapLayer, scale: number, x: number, z: number): void {
    if (this.tiles.has(key) || this.inflight.has(key) || this.pending.has(key)) return;
    const limit = this.pendingLimit();
    if (this.pending.size >= limit) this.prunePendingOnly();
    if (this.pending.size >= limit) {
      // Only displace a pending job if this tile is closer to the view center.
      // Blindly dropping the farthest for every new key made paintLevel's scan
      // thrash corner tiles against each other — only the last corner survived.
      const view = this.viewBounds();
      const midX = (view.x0 + view.x1) / 2;
      const midZ = (view.z0 + view.z1) / 2;
      const newDist =
        Math.abs(x * scale + (TILE_CELLS * scale) / 2 - midX) + Math.abs(z * scale + (TILE_CELLS * scale) / 2 - midZ);
      let farthest: string | null = null;
      let farthestDist = -1;
      for (const [pendingKey, job] of this.pending) {
        const bx = job.x * job.scale + (TILE_CELLS * job.scale) / 2;
        const bz = job.z * job.scale + (TILE_CELLS * job.scale) / 2;
        const dist = Math.abs(bx - midX) + Math.abs(bz - midZ);
        if (dist > farthestDist) {
          farthestDist = dist;
          farthest = pendingKey;
        }
      }
      if (!farthest || newDist >= farthestDist) return;
      this.pending.delete(farthest);
    }
    this.pending.set(key, { layer, scale, x, z });
    this.kickFlush();
  }

  /** Always safe to call: starts flush if idle, or marks a follow-up if busy. */
  private kickFlush(): void {
    if (!this.pending.size || !this.version.value) return;
    if (this.flushRunning) {
      this.flushQueued = true;
      return;
    }
    this.flushQueued = true;
    queueMicrotask(() => void this.flush());
  }

  /** Drop off-screen pending jobs only (does not touch the tile cache). */
  private prunePendingOnly(): void {
    const active = this.activeScale();
    for (const [key, job] of this.pending) {
      const span = TILE_CELLS * job.scale;
      const x = job.x * job.scale;
      const z = job.z * job.scale;
      // The pad has to be measured in the job's own tile size. An underlay
      // tile is up to 4x coarser than the active level, so the active-level
      // pad would discard its outer row/column even though paintLevel asked
      // for it as the cushion that makes the next zoom-out seamless.
      const view = this.expandedViewBounds(PENDING_MARGIN_TILES, Math.max(active, job.scale));
      if (x + span <= view.x0 || x >= view.x1 || z + span <= view.z0 || z >= view.z1) {
        this.pending.delete(key);
      }
    }
  }

  /** Drop off-screen pending work and trim the tile canvas cache. */
  private pruneTilePipeline(): void {
    this.prunePendingOnly();
    this.evictTiles();
  }

  private expandedViewBounds(marginTiles: number, scale = this.activeScale()) {
    const view = this.viewBounds();
    const span = TILE_CELLS * scale;
    const pad = span * Math.max(0, marginTiles);
    return { x0: view.x0 - pad, z0: view.z0 - pad, x1: view.x1 + pad, z1: view.z1 + pad };
  }

  private async flush(): Promise<void> {
    if (this.flushRunning) {
      this.flushQueued = true;
      return;
    }
    this.flushRunning = true;
    this.flushQueued = false;
    try {
      while (this.pending.size && this.version.value) {
        this.prunePendingOnly();
        if (!this.pending.size) break;
        // Load coarse underlay first: a handful of large tiles covers the whole
        // viewport quickly, so zooming out never exposes the bare background
        // while the active level loads. Then the active level, then leftovers.
        const preferScale = this.activeScale();
        const preferLayer = this.terrainLayerFor(preferScale);
        const underlayScale = this.underlayScaleFor(preferScale);
        const view = this.viewBounds();
        const midX = (view.x0 + view.x1) / 2;
        const midZ = (view.z0 + view.z1) / 2;
        const ranked = [...this.pending.entries()].map(([key, job]) => {
          const bx = job.x * job.scale + (TILE_CELLS * job.scale) / 2;
          const bz = job.z * job.scale + (TILE_CELLS * job.scale) / 2;
          const dist = Math.abs(bx - midX) + Math.abs(bz - midZ);
          const scaleRank =
            underlayScale > 0 && job.scale === underlayScale
              ? 0
              : job.scale === preferScale
                ? 1
                : job.scale < preferScale
                  ? 2
                  : 3;
          const layerRank = job.layer === preferLayer ? 0 : 1;
          return { key, job, dist, scaleRank, layerRank };
        });
        ranked.sort((a, b) => a.scaleRank - b.scaleRank || a.layerRank - b.layerRank || a.dist - b.dist);
        const pickScale = ranked[0]?.job.scale;
        const pickLayer = ranked[0]?.job.layer;
        const batchLimit = pickLayer > 0 ? TERRAIN_BATCH : BIOME_BATCH;
        const batch: { key: string; scale: number; x: number; z: number; layer: MapLayer }[] = [];
        for (const item of ranked) {
          if (item.job.scale !== pickScale || item.job.layer !== pickLayer) continue;
          if (batch.length >= batchLimit) break;
          batch.push({ key: item.key, ...item.job });
          this.pending.delete(item.key);
          this.inflight.add(item.key);
        }
        if (!batch.length) break;
        const generation = this.generation;
        const state = this.state();
        // Native layout for this batch (mirrors addon.cpp).
        const layer = batch[0].layer;
        const scale = batch[0].scale;
        const rgbaStride = TILE_CELLS * TILE_CELLS * 4;
        const heightStride = layer > 0 && scale === 1 ? TILE_CELLS * TILE_CELLS * 2 : 0;
        const liquidStride = heightStride;
        const liquidKindStride = heightStride ? TILE_CELLS * TILE_CELLS : 0;
        const maskStride = layer === 2 && scale === 1 ? CAVE_CELLS * CAVE_CELLS : 0;
        const floodStride = maskStride ? CAVE_CELLS * CAVE_CELLS * 2 : 0;
        const perTile = rgbaStride + heightStride + liquidStride + liquidKindStride + maskStride + floodStride;
        try {
          const buffer = await call<ArrayBuffer | Uint8Array>('renderTiles', {
            ...state,
            layer,
            showLiquidSurface: !!state.showLiquidSurface,
            surfaceBiomes: !!state.surfaceBiomes,
            sx: TILE_CELLS,
            sz: TILE_CELLS,
            tiles: batch.map((job) => ({ scale: job.scale, x: job.x, z: job.z })),
          });
          if (generation !== this.generation) {
            for (const job of batch) this.inflight.delete(job.key);
            break;
          }
          const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
          if (bytes.byteLength < batch.length * perTile) {
            throw new Error('terrain-buffer-short');
          }
          batch.forEach((job, index) => {
            const start = index * perTile;
            // A fully transparent first pixel means the native side could not
            // build this tile; keep it out of the cache so it is retried later.
            if (bytes.length < start + rgbaStride || bytes[start + 3] === 0) return;
            const copy = new Uint8ClampedArray(rgbaStride);
            copy.set(bytes.subarray(start, start + rgbaStride));
            const image = new ImageData(copy, TILE_CELLS, TILE_CELLS);
            const canvas = document.createElement('canvas');
            canvas.width = TILE_CELLS;
            canvas.height = TILE_CELLS;
            canvas.getContext('2d')!.putImageData(image, 0, 0);
            const tile: CachedTile = { canvas };
            // Copy the payloads out of the batch buffer so caching a tile does
            // not retain the whole multi-tile response.
            if (heightStride) {
              tile.height = new Int16Array(TILE_CELLS * TILE_CELLS);
              new Uint8Array(tile.height.buffer).set(
                bytes.subarray(start + rgbaStride, start + rgbaStride + heightStride),
              );
              tile.liquidY = new Int16Array(TILE_CELLS * TILE_CELLS);
              new Uint8Array(tile.liquidY.buffer).set(
                bytes.subarray(start + rgbaStride + heightStride, start + rgbaStride + heightStride + liquidStride),
              );
              tile.liquidKind = new Uint8Array(liquidKindStride);
              tile.liquidKind.set(
                bytes.subarray(
                  start + rgbaStride + heightStride + liquidStride,
                  start + rgbaStride + heightStride + liquidStride + liquidKindStride,
                ),
              );
            }
            if (maskStride) {
              const maskStart = start + rgbaStride + heightStride + liquidStride + liquidKindStride;
              tile.mask = new Uint8Array(maskStride);
              tile.mask.set(bytes.subarray(maskStart, maskStart + maskStride));
              tile.floodY = new Int16Array(CAVE_CELLS * CAVE_CELLS);
              new Uint8Array(tile.floodY.buffer).set(
                bytes.subarray(maskStart + maskStride, maskStart + maskStride + floodStride),
              );
              tile.cave = this.buildCaveCanvas(tile.mask);
            }
            this.tiles.set(job.key, tile);
            this.evictTiles(job.key);
            this.attempts.delete(job.key);
          });
          this.queueDraw();
          if (this.surfaceBiomeActive()) this.scheduleBiomePoll();
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          this.readout.textContent = message;
          if (generation === this.generation) {
            // Engine death rejects in-flight ops as engine-unavailable. Retry those
            // tiles instead of disabling terrain for the rest of the session.
            const engineLost = message.includes('engine-unavailable');
            if (!engineLost && batch.some((job) => job.layer > 0)) {
              // Terrain/layer requests failed: fall back to the biome map once,
              // tell the user, and never retry the expensive path this session.
              this.failTerrain();
              break;
            }
            let giveUpFlush = false;
            for (const job of batch) {
              const tries = (this.attempts.get(job.key) ?? 0) + 1;
              this.attempts.set(job.key, tries);
              if (engineLost || tries < 3) {
                this.pending.set(job.key, { scale: job.scale, x: job.x, z: job.z, layer: job.layer });
              }
              if (engineLost && tries >= 8) giveUpFlush = true;
            }
            if (giveUpFlush) break;
            await new Promise((resolve) => window.setTimeout(resolve, engineLost ? 200 : 300));
          } else {
            break;
          }
        } finally {
          for (const job of batch) this.inflight.delete(job.key);
        }
      }
    } finally {
      this.flushRunning = false;
      // Critical: always clear the latch. If we only cleared when pending was
      // non-empty, a prune-to-empty mid-flush left flushQueued=true forever and
      // enqueueTile stopped scheduling new work after the next drag.
      const again = this.flushQueued || this.pending.size > 0;
      this.flushQueued = false;
      if (again && this.pending.size && this.version.value) {
        queueMicrotask(() => void this.flush());
      }
    }
  }

  private viewBounds() {
    const halfW = this.canvas.width / 2 / this.pixelsPerBlock;
    const halfH = this.canvas.height / 2 / this.pixelsPerBlock;
    return { x0: this.cx - halfW, z0: this.cz - halfH, x1: this.cx + halfW, z1: this.cz + halfH };
  }

  /** Cache budget grows with the visible tile grid so zoomed-out rims stay warm. */
  private tileCacheLimit(): number {
    if (this.terrain.checked && this.activeScale() === TERRAIN_SCALE) return MAX_TILE_CACHE_TERRAIN;
    const view = this.viewBounds();
    const span = TILE_CELLS * this.activeScale();
    // +6 covers paintLevel's ±1 tile pad plus a pan cushion.
    const cols = Math.ceil((view.x1 - view.x0) / span) + 6;
    const rows = Math.ceil((view.z1 - view.z0) / span) + 6;
    // Active level + underlay (+ optional coarser leftovers briefly kept).
    const need = cols * rows * 3;
    return Math.min(MAX_TILE_CACHE_CAP, Math.max(MAX_TILE_CACHE, need));
  }

  private evictTiles(keep?: string): void {
    const limit = this.tileCacheLimit();
    const active = this.activeScale();
    const underlay = this.underlayScaleFor(active);
    // The visible cushion is measured against the coarsest level painted, so
    // the preloaded underlay rows just outside the viewport are not dropped.
    const keepView = this.expandedViewBounds(PENDING_MARGIN_TILES + 1, Math.max(active, underlay));
    // Always drop canvases that are no longer near the viewport.
    for (const cached of [...this.tiles.keys()]) {
      if (cached === keep) continue;
      if (this.tileVisible(cached, keepView)) continue;
      this.tiles.delete(cached);
    }
    if (this.tiles.size <= limit) return;
    // If still over budget, drop tiles that are not part of the active level or
    // its underlay first (finer leftovers are never drawn after a zoom-out),
    // then the farthest visible ones. Without this, stale fine tiles from the
    // previous zoom could evict the coarse tiles needed right now, and every
    // reload would evict another one — visible as blinking tiles.
    const view = this.viewBounds();
    const midX = (view.x0 + view.x1) / 2;
    const midZ = (view.z0 + view.z1) / 2;
    const ranked = [...this.tiles.keys()]
      .filter((key) => key !== keep)
      .map((key) => {
        const parts = key.split('|');
        const z = Number(parts.pop());
        const x = Number(parts.pop());
        const scale = Number(parts.pop());
        const span = TILE_CELLS * scale;
        const dist = Math.abs(x + span / 2 - midX) + Math.abs(z + span / 2 - midZ);
        const tier = scale === active || scale === underlay ? 2 : scale < active ? 0 : 1;
        return { key, dist, tier };
      })
      .sort((a, b) => a.tier - b.tier || b.dist - a.dist);
    for (const item of ranked) {
      if (this.tiles.size <= limit) break;
      this.tiles.delete(item.key);
    }
  }

  private tileVisible(key: string, view: { x0: number; z0: number; x1: number; z1: number }): boolean {
    const parts = key.split('|');
    const z = Number(parts.pop());
    const x = Number(parts.pop());
    const scale = Number(parts.pop());
    if (!Number.isFinite(x) || !Number.isFinite(z) || !Number.isFinite(scale) || scale <= 0) {
      return false;
    }
    const span = TILE_CELLS * scale;
    return x + span > view.x0 && x < view.x1 && z + span > view.z0 && z < view.z1;
  }

  private featuresForCurrentDimension(): FeatureInfo[] {
    const dim = Number(this.dimension.value);
    return this.features.filter((feature) => feature.dim === dim || feature.dim === -1);
  }

  private async loadFeatures(): Promise<void> {
    if (!this.version.value) return;
    const view = this.viewBounds();
    const state = this.state();
    const ppb = this.pixelsPerBlock;
    const types = this.featuresForCurrentDimension()
      .filter(
        (feature) =>
          this.enabled.has(feature.id) &&
          feature.id !== -2 &&
          feature.id !== LOOT_MARKERS_ID &&
          ppb >= structureMinPpb(feature.key),
      )
      .map((feature) => feature.id);
    if (!types.length) {
      this.placed = [];
      this.queueDraw();
      return;
    }
    const token = ++this.featureGen;
    try {
      // The native query is clipped to its bounds. When the viewport is tiny
      // (deep zoom), a stronghold's start icon can be outside it even though
      // the portal room is on screen, so ask for nearby starts separately.
      const wantNearbyStrongholds =
        this.strongholdTypeId >= 0 &&
        types.includes(this.strongholdTypeId) &&
        view.x1 - view.x0 < STRONGHOLD_NEARBY_MARGIN * 2;
      const nearbyRequest: Promise<Placed[]> = wantNearbyStrongholds
        ? call<Placed[]>('structures', {
            ...state,
            x0: Math.round(view.x0 - STRONGHOLD_NEARBY_MARGIN),
            z0: Math.round(view.z0 - STRONGHOLD_NEARBY_MARGIN),
            x1: Math.round(view.x1 + STRONGHOLD_NEARBY_MARGIN),
            z1: Math.round(view.z1 + STRONGHOLD_NEARBY_MARGIN),
            types: [this.strongholdTypeId],
          }).catch(() => [] as Placed[])
        : Promise.resolve([] as Placed[]);
      const [placed, nearbyStrongholds] = await Promise.all([
        call<Placed[]>('structures', {
          ...state,
          x0: Math.round(view.x0),
          z0: Math.round(view.z0),
          x1: Math.round(view.x1),
          z1: Math.round(view.z1),
          types,
        }),
        nearbyRequest,
      ]);
      if (token !== this.featureGen) return;
      const merged = placed.slice();
      const seen = new Set(
        merged.filter((item) => item.type === this.strongholdTypeId).map((item) => `${item.x}|${item.z}`),
      );
      for (const item of nearbyStrongholds) {
        if (item.type !== this.strongholdTypeId) continue;
        const key = `${item.x}|${item.z}`;
        if (seen.has(key)) continue;
        seen.add(key);
        merged.push(item);
      }
      this.placed = merged;
      this.applyCachedSwampHutRejected();
      this.queueTrialDetails();
      this.queueStrongholdDetails();
      void this.refreshLootChests();
      void this.refreshMonumentSponge();
      this.queueDraw();
    } catch {
      if (token !== this.featureGen) return;
      this.placed = [];
      this.queueDraw();
    }
  }

  /**
   * 「展示战利品」勾选时，为可见的要塞 / 末地城实例求箱子战利品。
   * 未勾选时清空缓存，不额外发请求。
   */
  private async refreshLootChests(): Promise<void> {
    const on = this.lootUiAllowed() && this.enabled.has(LOOT_MARKERS_ID);
    if (!on) {
      this.lootChests = [];
      this.queueDraw();
      return;
    }
    const mineshaftId = this.features.find((feature) => feature.key === 'mineshaft')?.id;
    const mineshaftAllowed = mineshaftId === undefined || this.pixelsPerBlock >= MINESHAFT_LOOT_MIN_PPB;
    let mineshafts = 0;
    const targets = this.placed
      .filter((item) => this.enabled.has(item.type) && LOOT_STRUCTURE_TYPES.includes(item.type))
      .filter((item) => mineshaftAllowed || item.type !== mineshaftId)
      .sort((a, b) => {
        const da = (a.x - this.cx) ** 2 + (a.z - this.cz) ** 2;
        const db = (b.x - this.cx) ** 2 + (b.z - this.cz) ** 2;
        return da - db;
      })
      .filter((item) => {
        if (item.type !== mineshaftId) return true;
        if (mineshafts >= MINESHAFT_LOOT_TARGETS) return false;
        mineshafts++;
        return true;
      });
    if (!targets.length) {
      this.lootChests = [];
      this.queueDraw();
      return;
    }
    const token = ++this.lootGen;
    try {
      const result = await call<LootChestInfo[]>('lootChests', {
        ...this.state(),
        // 每个实例带上自己的类型，native 按类型分组求值，避免交叉误判。
        structures: targets.map((item) => ({ x: item.x, z: item.z, type: item.type })),
      });
      if (token !== this.lootGen) return;
      this.lootChests = result;
      this.queueDraw();
      this.renderSelectedInfo();
    } catch {
      if (token !== this.lootGen) return;
      this.lootChests = [];
      this.queueDraw();
    }
  }

  /** 神殿海绵房：仅提示数量/有无，不显示房间坐标。 */
  private async refreshMonumentSponge(): Promise<void> {
    const on = this.lootUiAllowed() && this.enabled.has(LOOT_MARKERS_ID);
    const typeId = this.features.find((feature) => feature.key === 'monument')?.id;
    if (!on || typeId === undefined || !this.enabled.has(typeId)) {
      this.monumentSponge.clear();
      return;
    }
    const targets = this.placed.filter((item) => item.type === typeId);
    if (!targets.length) {
      this.monumentSponge.clear();
      return;
    }
    const token = ++this.spongeGen;
    try {
      const result = await call<MonumentSpongeInfo[]>('monumentSponge', {
        ...this.state(),
        monuments: targets.map((item) => ({ x: item.x, z: item.z })),
      });
      if (token !== this.spongeGen) return;
      this.monumentSponge.clear();
      for (const info of result) {
        if (info.spongeRooms > 0) this.monumentSponge.set(this.trialKey(info.x, info.z), info);
      }
      this.queueDraw();
      this.renderSelectedInfo();
    } catch {
      if (token !== this.spongeGen) return;
      this.monumentSponge.clear();
    }
  }

  private lootInfoAt(item: { x: number; z: number; type: number }): LootChestInfo | undefined {
    return this.lootChests.find((info) => info.type === item.type && info.x === item.x && info.z === item.z);
  }

  /** 战利品类别筛选：未选中的类别不参与绘制/信息卡。 */
  private lootCategoryEnabled(mask: number): boolean {
    let enabled = 0;
    if (this.lootFilters.misc) enabled |= LOOT_CATEGORY.misc;
    if (this.lootFilters.template) enabled |= LOOT_CATEGORY.template;
    if (this.lootFilters.disc) enabled |= LOOT_CATEGORY.disc;
    if (this.lootFilters.sherd) enabled |= LOOT_CATEGORY.sherd;
    return (mask & enabled) !== 0;
  }

  private lootChestMask(chest: LootChest): number {
    let mask = 0;
    if (chest.trim || chest.ward || chest.silence || chest.netheriteUpgrade || chest.trimKinds)
      mask |= LOOT_CATEGORY.template;
    if (
      chest.miscKinds ||
      chest.piglinBanner ||
      chest.snifferEgg ||
      chest.goldenApples > 0 ||
      chest.swiftSneakLevels.length > 0
    )
      mask |= LOOT_CATEGORY.misc;
    if (chest.discKinds || chest.discFragments > 0) mask |= LOOT_CATEGORY.disc;
    if (chest.sherdKinds) mask |= LOOT_CATEGORY.sherd;
    return mask;
  }

  private lootInfoMask(info: LootChestInfo): number {
    if (info.categoryMask) return info.categoryMask;
    let mask = 0;
    if (info.hasTrim || info.hasNetherite) mask |= LOOT_CATEGORY.template;
    if (info.hasSnifferEgg || info.hasGoldenApple || info.hasPiglinBanner) mask |= LOOT_CATEGORY.misc;
    if (info.discKinds || info.discFragments > 0) mask |= LOOT_CATEGORY.disc;
    if (info.sherdKinds) mask |= LOOT_CATEGORY.sherd;
    return mask;
  }

  /** 一个箱子里命中、且当前类别已勾选的唱片名称。 */
  private lootDiscNames(chest: LootChest): string[] {
    const hits: string[] = [];
    for (const [bit, meta] of Object.entries(LOOT_DISC)) {
      const index = Number(bit);
      if (index === 5) continue; // count is rendered below
      if (!(chest.discKinds & (1 << index))) continue;
      const key = `common.map.lootDisc_${meta.name}`;
      hits.push(t(key));
    }
    if (chest.discFragments > 0) {
      hits.push(t('common.map.lootDiscFragment5', { n: chest.discFragments }));
    }
    return hits;
  }

  private lootDiscIcon(chest: LootChest): string {
    // Bounce/Creator use their own icon and override the ring (plan §5.4).
    if (chest.discKinds & (1 << 3)) return LOOT_DISC[3].icon || '';
    if (chest.discKinds & (1 << 4)) return LOOT_DISC[4].icon || '';
    return '';
  }

  /** 一个箱子里命中、且陶片类别已勾选的陶片名称。 */
  private lootSherdNames(chest: LootChest): string[] {
    const hits: string[] = [];
    for (const [bit, meta] of Object.entries(LOOT_SHERD)) {
      const index = Number(bit);
      if (!(chest.sherdKinds & (1 << index))) continue;
      hits.push(t(`common.map.sherd_${meta.name}`));
    }
    return hits;
  }

  /** 一个箱子是否包含当前选中的类别。 */
  private lootChestVisible(chest: LootChest): boolean {
    return this.lootCategoryEnabled(this.lootChestMask(chest));
  }

  /** 把一个 lootChests 条目翻译成信息卡里的几行（命中内容 + 精确坐标）。 */
  private lootInfoLines(item: { x: number; z: number; type: number }): string[] {
    const info = this.lootInfoAt(item);
    if (!info || !info.exists) return [];
    const rows: string[] = [];

    const kindNames = (kind: number): string => {
      const meta = TRIM_KIND[kind];
      return meta ? t(`common.map.trim_${meta.name}`) : t('common.map.trim_other');
    };
    const chestLines: string[] = [];
    for (const chest of info.chests) {
      if (!this.lootChestVisible(chest)) continue;
      const hits: string[] = [];
      if (this.lootFilters.template) {
        if (chest.silence) hits.push(kindNames(2));
        if (chest.ward) hits.push(kindNames(1));
        if (!chest.silence && !chest.ward && chest.trim) {
          for (const kind of Object.keys(TRIM_KIND).map(Number)) {
            if (kind !== 1 && kind !== 2 && chest.trimKinds & (1 << kind)) hits.push(kindNames(kind));
          }
          if (!hits.length) hits.push(t('common.map.trim_other'));
        }
        if (chest.netheriteUpgrade) hits.push(t('common.map.lootNetherite'));
      }
      if (this.lootFilters.misc) {
        if (chest.snifferEgg) hits.push(t('common.map.lootSnifferEgg'));
        if (chest.piglinBanner) hits.push(t('common.map.lootPiglinBanner'));
        for (const level of chest.swiftSneakLevels) hits.push(t('common.map.lootSwiftSneak', { level }));
        if (chest.goldenApples > 0) hits.push(t('common.map.lootGoldenApple', { n: chest.goldenApples }));
      }
      if (this.lootFilters.disc) hits.push(...this.lootDiscNames(chest));
      if (this.lootFilters.sherd) hits.push(...this.lootSherdNames(chest));
      if (!hits.length) continue;
      // Only the pre-1.21.11 mineshaft fallback is approximate; mark those hits
      // in the detail card. The exact 1.21.11+ replay lists plain names.
      const shownHits = chest.approximate
        ? hits.map((hit) => t('common.map.lootApproximateName', { name: hit }))
        : hits;
      const desertPyramidArchaeology = item.type === 1;
      const desertWell = item.type === 16;
      if (desertPyramidArchaeology) {
        // 沙漠神殿：只列含陶片的可疑沙。Y 受高度图偏差影响，信息卡只报 xz。
        if (!chest.sherdKinds || !this.lootFilters.sherd) continue;
        chestLines.push(
          t('common.map.lootBlockAt', {
            x: chest.x,
            z: chest.z,
            hits: shownHits.join('、'),
          }),
        );
      } else if (desertWell) {
        // 沙漠水井：可疑沙方块（非箱子）；Y 已精确，报 xyz。
        if (!chest.sherdKinds || !this.lootFilters.sherd) continue;
        chestLines.push(
          t('common.map.lootBlockAtY', {
            x: chest.x,
            y: chest.y,
            z: chest.z,
            hits: shownHits.join('、'),
          }),
        );
      } else {
        // container 3 = suspicious block；海底遗迹 / 古迹废墟亦为方块。
        const atKey =
          chest.container === 3 || item.type === 6 || item.type === 24
            ? 'common.map.lootBlockAt'
            : 'common.map.lootChestAt';
        chestLines.push(t(atKey, { x: chest.x, z: chest.z, hits: shownHits.join('、') }));
      }
    }
    // 沙漠神殿：箱子坐标依赖地表，信息卡只提示是否含沙丘纹饰模板（无坐标）。
    if (item.type === 1 && this.lootFilters.template && info.hasTrim) {
      rows.push(`<div>${escapeText(t('common.map.lootContains', { hits: t('common.map.trim_dune') }))}</div>`);
    }
    if (chestLines.length) {
      rows.push(`<div>${escapeText(t('common.map.lootChestsFound', { n: chestLines.length }))}</div>`);
      // Ancient cities (13), trail ruins (24), desert pyramid/well list every hit;
      // the other layers keep the 12-line card cap.
      const uncapped = item.type === 13 || item.type === 24 || item.type === 1 || item.type === 16;
      const shown = uncapped ? chestLines.length : Math.min(12, chestLines.length);
      for (const line of chestLines.slice(0, shown)) {
        rows.push(`<div class="muted">${escapeText(line)}</div>`);
      }
      if (chestLines.length > shown) {
        rows.push(
          `<div class="muted">${escapeText(t('common.map.lootChestsMore', { n: chestLines.length - shown }))}</div>`,
        );
      }
    } else if (info.hasLoot || info.hasAllay) {
      const hits: string[] = [];
      const mask = this.lootInfoMask(info);
      if (item.type === 10) {
        // Outpost: shared exact jigsaw assembly gives the cage count.
        if (this.lootCategoryEnabled(mask & LOOT_CATEGORY.misc) && info.hasAllay) {
          hits.push(t('common.map.lootAllayCages', { count: info.allayCages || 1 }));
        }
        if (this.lootCategoryEnabled(mask & LOOT_CATEGORY.template) && info.hasTrim)
          hits.push(t('common.map.lootSentryTrim'));
      } else {
        // Desert pyramid dune trim is emitted above (no chest coordinates).
        if (item.type !== 1 && this.lootCategoryEnabled(mask & LOOT_CATEGORY.template)) {
          if (info.hasTrim) hits.push(t('common.map.lootAnyTrim'));
          if (info.hasNetherite) hits.push(t('common.map.lootNetherite'));
        } else if (item.type === 1 && this.lootCategoryEnabled(mask & LOOT_CATEGORY.template)) {
          if (info.hasNetherite) hits.push(t('common.map.lootNetherite'));
        }
        if (this.lootCategoryEnabled(mask & LOOT_CATEGORY.misc)) {
          if (info.hasSnifferEgg) hits.push(t('common.map.lootSnifferEgg'));
          if (info.hasGoldenApple) hits.push(t('common.map.lootGoldenApple', { n: 1 }));
          if (info.hasPiglinBanner) hits.push(t('common.map.lootPiglinBanner'));
        }
        if (this.lootCategoryEnabled(mask & LOOT_CATEGORY.disc)) {
          if (info.discFragments > 0) hits.push(t('common.map.lootDiscFragment5', { n: info.discFragments }));
          else if (info.discKinds) {
            const names: string[] = [];
            for (const [bit, meta] of Object.entries(LOOT_DISC)) {
              const index = Number(bit);
              if (index === 5) continue;
              if (info.discKinds & (1 << index)) names.push(t(`common.map.lootDisc_${meta.name}`));
            }
            hits.push(names.length ? names.join('、') : t('common.map.lootAnyDisc'));
          }
        }
        if (this.lootCategoryEnabled(mask & LOOT_CATEGORY.sherd) && info.sherdKinds) {
          hits.push(t('common.map.lootAnySherd'));
        }
      }
      if (hits.length) {
        rows.push(`<div>${escapeText(t('common.map.lootContains', { hits: hits.join('、') }))}</div>`);
      }
    }

    // The "dungeons are not supported" note is intentionally only shown
    // under the music-disc filter, not in the info card.
    return rows;
  }

  /**
   * 精确坐标型战利品标记：小圆环，颜色由 trimKinds 决定（没有纹饰时用
   * 下界合金/嗅探蛋/附魔金的颜色）。无目标内容的箱子不画。
   */
  private lootChestColor(chest: LootChest): string {
    if (!this.lootChestVisible(chest)) return '';
    if (chest.silence) return '#ffffff';
    // 杂项高项（旗帜/嗅探蛋/迅捷潜行）优先于模板/唱片；附魔金最后。
    if (this.lootFilters.misc) {
      if (chest.piglinBanner) return LOOT_CHEST_COLOR.piglinBanner;
      if (chest.snifferEgg) return LOOT_CHEST_COLOR.snifferEgg;
      if (chest.swiftSneakLevels.length) return LOOT_CHEST_COLOR.swiftSneak;
    }
    if (this.lootFilters.template) {
      for (const kind of Object.keys(TRIM_KIND).map(Number)) {
        if (kind === 1 || kind === 2) continue;
        if (chest.trimKinds & (1 << kind)) {
          // 古迹废墟的 4 种模板统一使用通用模板色。
          if (kind >= 11 && kind <= 14) return LOOT_CHEST_COLOR.trim;
          return TRIM_KIND[kind].color;
        }
      }
      if (chest.ward) return TRIM_KIND[1].color;
      if (chest.trim) return LOOT_CHEST_COLOR.trim;
      if (chest.netheriteUpgrade) return LOOT_CHEST_COLOR.netherite;
    }
    if (this.lootFilters.disc && (chest.discKinds || chest.discFragments > 0)) return LOOT_CHEST_COLOR.disc;
    if (this.lootFilters.sherd && chest.sherdKinds) return LOOT_CHEST_COLOR.sherd;
    if (this.lootFilters.misc && chest.goldenApples > 0) return LOOT_CHEST_COLOR.goldenApples;
    return '';
  }

  /**
   * 在原始结构图标上叠角落图标；底图仍按 ICON_SIZE 原位置、原尺寸绘制，
   * 因此加标记不会让原图标变小或偏移。
   */
  private drawLootBadges(
    ctx: CanvasRenderingContext2D,
    item: Placed,
    point: { x: number; y: number },
    size: number,
  ): void {
    const feature = this.features.find((entry) => entry.id === item.type);
    if (!feature) return;
    const badge = 9;
    const left = point.x - size / 2;
    const top = point.y - size / 2;
    const right = point.x + size / 2;
    const bottom = point.y + size / 2;
    const draw = (name: string, corner: 'tl' | 'tr' | 'bl' | 'br') => {
      const image = this.loadIcon(name);
      if (!image.complete || image.naturalWidth === 0) return;
      const x = corner === 'tl' || corner === 'bl' ? left : right - badge;
      const y = corner === 'tl' || corner === 'tr' ? top : bottom - badge;
      ctx.drawImage(image, x, y, badge, badge);
    };

    if (feature.key === 'monument') {
      if (this.lootFilters.misc && this.monumentSponge.has(this.trialKey(item.x, item.z))) draw('sponge', 'tr');
      return;
    }
    if (!LOOT_STRUCTURE_ONLY_TYPES.includes(item.type)) return;
    const info = this.lootInfoAt(item);
    if (!info || !info.exists) return;
    const showSherd = this.lootFilters.sherd && this.enabled.has(LOOT_MARKERS_ID) && !!info.sherdKinds;
    switch (feature.key) {
      case 'outpost':
        if (this.lootFilters.misc && info.hasAllay) draw('allay_loot', 'tr');
        if (this.lootFilters.template && info.hasTrim) draw('trim_sentry', 'br');
        break;
      case 'desert_pyramid':
        if (showSherd) draw('sherd', 'tl');
        if (this.lootFilters.template && info.hasTrim) draw('trim_dune', 'br');
        break;
      case 'desert_well':
        if (showSherd) draw('sherd', 'tl');
        break;
      case 'jungle_temple':
        if (this.lootFilters.template && info.hasTrim) draw('trim_wild', 'br');
        break;
      case 'shipwreck':
        if (this.lootFilters.template && info.hasTrim) draw('trim_coast', 'br');
        break;
      case 'igloo':
        if (this.lootFilters.disc && this.enabled.has(LOOT_MARKERS_ID) && info.discKinds & (1 << 6))
          draw('disc_flurry', 'bl');
        break;
      default:
        break;
    }
  }

  private drawLootChests(ctx: CanvasRenderingContext2D): void {
    if (!this.lootUiAllowed() || !this.enabled.has(LOOT_MARKERS_ID)) return;
    for (const info of this.lootChests) {
      if (!info.exists || LOOT_STRUCTURE_ONLY_TYPES.includes(info.type)) continue;
      for (const chest of info.chests) {
        if (!this.lootChestVisible(chest)) continue;
        const color = this.lootChestColor(chest);
        if (!color) continue;
        const p = this.worldToScreen(chest.x + 0.5, chest.z + 0.5);
        if (p.x < -8 || p.y < -8 || p.x > this.canvas.width + 8 || p.y > this.canvas.height + 8) continue;
        if (chest.silence) {
          // Silence has its own icon: draw it directly at the chest instead of
          // a ring. Fall back to the white ring until the image loads.
          const image = this.loadIcon('trim_silence');
          if (image.complete && image.naturalWidth > 0) {
            const s = 13;
            ctx.drawImage(image, p.x - s / 2, p.y - s / 2, s, s);
          } else {
            ctx.beginPath();
            ctx.arc(p.x, p.y, LOOT_MARKER_RADIUS + 1.5, 0, Math.PI * 2);
            ctx.strokeStyle = '#ffffff';
            ctx.lineWidth = 2;
            ctx.stroke();
          }
          continue;
        }
        const discIcon = this.lootFilters.disc ? this.lootDiscIcon(chest) : '';
        if (discIcon) {
          const image = this.loadIcon(discIcon);
          if (image.complete && image.naturalWidth > 0) {
            const s = 13;
            ctx.drawImage(image, p.x - s / 2, p.y - s / 2, s, s);
          } else {
            ctx.beginPath();
            ctx.arc(p.x, p.y, LOOT_MARKER_RADIUS, 0, Math.PI * 2);
            ctx.strokeStyle = color;
            ctx.lineWidth = 2;
            ctx.stroke();
          }
          if (chest.approximate) {
            // 近似位置：在图标外画虚线圈，提醒不是精确方块。
            ctx.save();
            ctx.setLineDash([2, 2]);
            ctx.beginPath();
            ctx.arc(p.x, p.y, LOOT_MARKER_RADIUS + 4, 0, Math.PI * 2);
            ctx.strokeStyle = 'rgba(255, 220, 120, 0.95)';
            ctx.lineWidth = 1;
            ctx.stroke();
            ctx.restore();
          }
          continue;
        }
        ctx.beginPath();
        ctx.arc(p.x, p.y, LOOT_MARKER_RADIUS, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(0, 0, 0, 0.55)';
        ctx.fill();
        ctx.strokeStyle = color;
        ctx.lineWidth = 2;
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(p.x, p.y, LOOT_MARKER_RADIUS + 1, 0, Math.PI * 2);
        ctx.strokeStyle = LOOT_MARKER_EDGE;
        ctx.lineWidth = 1;
        ctx.stroke();
        if (chest.approximate) {
          ctx.save();
          ctx.setLineDash([2, 2]);
          ctx.beginPath();
          ctx.arc(p.x, p.y, LOOT_MARKER_RADIUS + 3, 0, Math.PI * 2);
          ctx.strokeStyle = 'rgba(255, 220, 120, 0.95)';
          ctx.lineWidth = 1;
          ctx.stroke();
          ctx.restore();
        }
      }
    }
  }

  /** 精确坐标型标记的点击命中（打开所属结构的信息卡）。 */
  private findLootMarker(screenX: number, screenY: number): { item: Placed; chest: LootChest } | null {
    if (!this.enabled.has(LOOT_MARKERS_ID)) return null;
    let best: { item: Placed; chest: LootChest } | null = null;
    let bestDistance = LOOT_MARKER_HIT_PX * LOOT_MARKER_HIT_PX;
    for (const info of this.lootChests) {
      if (!info.exists || LOOT_STRUCTURE_ONLY_TYPES.includes(info.type)) continue;
      const item = this.placed.find(
        (placed) => placed.type === info.type && placed.x === info.x && placed.z === info.z,
      );
      if (!item) continue;
      for (const chest of info.chests) {
        if (!this.lootChestColor(chest)) continue;
        const point = this.worldToScreen(chest.x + 0.5, chest.z + 0.5);
        const dx = point.x - screenX;
        const dy = point.y - screenY;
        const distance = dx * dx + dy * dy;
        if (distance <= bestDistance) {
          bestDistance = distance;
          best = { item, chest };
        }
      }
    }
    return best;
  }

  private drawGrid(ctx: CanvasRenderingContext2D, scale: number): void {
    if (!this.grid.checked) return;
    const span = TILE_CELLS * scale;
    const view = this.viewBounds();
    const x0 = Math.floor(view.x0 / span) * span;
    const z0 = Math.floor(view.z0 / span) * span;
    ctx.save();
    ctx.strokeStyle = 'rgba(0, 0, 0, 0.38)';
    ctx.lineWidth = 1;
    ctx.font = '12px "Segoe UI", sans-serif';
    for (let z = z0; z < view.z1; z += span) {
      for (let x = x0; x < view.x1; x += span) {
        const origin = this.worldToScreen(x, z);
        const size = span * this.pixelsPerBlock;
        ctx.strokeRect(origin.x + 0.5, origin.y + 0.5, size, size);
        if (size < 50) continue;
        const label = `${x}, ${z}`;
        const width = ctx.measureText(label).width;
        ctx.fillStyle = 'rgba(0, 0, 0, 0.5)';
        ctx.fillRect(origin.x + 1, origin.y + 1, width + 6, 16);
        ctx.fillStyle = '#fff';
        ctx.fillText(label, origin.x + 4, origin.y + 13);
      }
    }
    ctx.restore();
  }

  private slimeEnabled(): boolean {
    return (
      Number(this.dimension.value) === 0 &&
      this.features.some((feature) => feature.id === -2 && this.enabled.has(feature.id))
    );
  }

  private findDungeonMarker(
    screenX: number,
    screenY: number,
  ): { x: number; y: number; z: number; mob: number; source: number } | null {
    if (!this.dungeonMarkers.length) return null;
    if (Number(this.dimension.value) !== 0) return null;
    const hitR = DUNGEON_ICON_SIZE / 2 + 6;
    let best: { x: number; y: number; z: number; mob: number; source: number } | null = null;
    let bestDistance = hitR * hitR;
    for (const marker of this.dungeonMarkers) {
      const point = this.worldToScreen(marker.x + 0.5, marker.z + 0.5);
      const dx = point.x - screenX;
      const dy = point.y - screenY;
      const distance = dx * dx + dy * dy;
      if (distance <= bestDistance) {
        bestDistance = distance;
        best = marker;
      }
    }
    return best;
  }

  private drawDungeonMarkers(ctx: CanvasRenderingContext2D): void {
    if (!this.dungeonMarkers.length) return;
    if (Number(this.dimension.value) !== 0) return;
    const icon = this.loadIcon(ICONS.dungeon_spawner);
    const size = DUNGEON_ICON_SIZE;
    for (const marker of this.dungeonMarkers) {
      const screen = this.worldToScreen(marker.x + 0.5, marker.z + 0.5);
      if (icon.complete && icon.naturalWidth > 0) {
        ctx.drawImage(icon, screen.x - size / 2, screen.y - size / 2, size, size);
      } else {
        ctx.fillStyle = COLORS.dungeon_spawner;
        ctx.beginPath();
        ctx.arc(screen.x, screen.y, size / 3, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }

  private drawSlime(ctx: CanvasRenderingContext2D, state: ReturnType<MapView['state']>): void {
    if (!this.slimeEnabled() || 16 * this.pixelsPerBlock <= 0.5) return;
    const view = this.viewBounds();
    if (this.slimeCanvas && this.slimeSeed === state.seed && this.slimeCovers(view)) {
      const origin = this.worldToScreen(this.slimeOrigin.cx * 16, this.slimeOrigin.cz * 16);
      const w = this.slimeSpan.w * 16 * this.pixelsPerBlock;
      const h = this.slimeSpan.h * 16 * this.pixelsPerBlock;
      if (w <= MAX_TILE_DRAW_PX * 4 && h <= MAX_TILE_DRAW_PX * 4) {
        try {
          ctx.drawImage(this.slimeCanvas, origin.x, origin.y, w, h);
        } catch {
          /* ignore oversized slime overlay */
        }
      }
    }
    this.ensureSlime(state, view);
  }

  private slimeCovers(view: { x0: number; z0: number; x1: number; z1: number }): boolean {
    const x0 = this.slimeOrigin.cx * 16;
    const z0 = this.slimeOrigin.cz * 16;
    const x1 = x0 + this.slimeSpan.w * 16;
    const z1 = z0 + this.slimeSpan.h * 16;
    return x0 <= view.x0 && z0 <= view.z0 && x1 >= view.x1 && z1 >= view.z1;
  }

  private ensureSlime(
    state: ReturnType<MapView['state']>,
    view: { x0: number; z0: number; x1: number; z1: number },
  ): void {
    if (this.slimeFlight) return;
    if (this.slimeCanvas && this.slimeSeed === state.seed && this.slimeCovers(view)) return;
    const pad = Math.max(8, Math.ceil(20 / this.pixelsPerBlock / 16));
    const cx = Math.floor(view.x0 / 16) - pad;
    const cz = Math.floor(view.z0 / 16) - pad;
    const w = Math.ceil((view.x1 - view.x0) / 16) + pad * 2 + 2;
    const h = Math.ceil((view.z1 - view.z0) / 16) + pad * 2 + 2;
    if (w > 2048 || h > 2048) return;
    this.slimeFlight = true;
    const generation = this.generation;
    void call<ArrayBuffer | Uint8Array>('slimeMask', { seed: state.seed, cx, cz, w, h })
      .then((buffer) => {
        if (generation !== this.generation) return;
        const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
        if (bytes.length !== w * h) return;
        const pixels = new Uint8ClampedArray(w * h * 4);
        for (let i = 0; i < bytes.length; i++) {
          const slime = bytes[i] === 1;
          pixels[i * 4] = 0;
          pixels[i * 4 + 1] = slime ? 255 : 0;
          pixels[i * 4 + 2] = 0;
          pixels[i * 4 + 3] = 64;
        }
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        canvas.getContext('2d')!.putImageData(new ImageData(pixels, w, h), 0, 0);
        this.slimeCanvas = canvas;
        this.slimeSeed = state.seed;
        this.slimeOrigin = { cx, cz };
        this.slimeSpan = { w, h };
        this.queueDraw();
      })
      .catch((error) => {
        this.readout.textContent = error instanceof Error ? error.message : String(error);
      })
      .finally(() => {
        this.slimeFlight = false;
      });
  }

  private loadIcon(name: string): HTMLImageElement {
    let image = this.icons.get(name);
    if (!image) {
      image = new Image();
      image.src = `/icons/${name}.png`;
      image.addEventListener('load', () => this.queueDraw());
      this.icons.set(name, image);
    }
    return image;
  }

  private structureIcon(key: string, variant = 0): HTMLImageElement | null {
    const name = this.structureIconName(key, variant);
    if (!name) return null;
    const image = this.loadIcon(name);
    return image.complete && image.naturalWidth > 0 ? image : null;
  }

  private drawSelection(ctx: CanvasRenderingContext2D): void {
    const selected = this.selected;
    if (!selected) return;
    // The cage ring only makes sense while cage points are actually drawn.
    const cage = selected.cage && this.trialSpawnersVisible() ? selected.cage : null;
    // Stronghold portal rooms are details of the stronghold; the selection ring
    // always belongs on the stronghold icon, not on the portal.
    let point: { x: number; y: number };
    if (cage) point = this.worldToScreen(cage.x + 0.5, cage.z + 0.5);
    else if (selected.dungeon) point = this.worldToScreen(selected.x + 0.5, selected.z + 0.5);
    else point = this.worldToScreen(selected.x, selected.z);
    ctx.save();
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.95)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    const radius = cage ? 5 : selected.dungeon ? DUNGEON_ICON_SIZE / 2 + 5 : ICON_SIZE / 2 + 5;
    ctx.arc(point.x, point.y, radius, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }

  /** Draw the whole-trial outline (outermost piece union, padded by one block). */
  private drawTrialFrames(ctx: CanvasRenderingContext2D): void {
    if (!this.trialFramesVisible()) return;
    ctx.save();
    ctx.lineWidth = 1;
    ctx.strokeStyle = TRIAL_FRAME_STROKE;
    ctx.fillStyle = TRIAL_FRAME_FILL;
    for (const item of this.visibleTrialChambers()) {
      const detail = this.trialDetailAt(item.x, item.z);
      const extent = detail?.extent;
      if (!extent) continue;
      const topLeft = this.worldToScreen(extent.minX, extent.minZ);
      const bottomRight = this.worldToScreen(extent.maxX + 1, extent.maxZ + 1);
      const width = bottomRight.x - topLeft.x;
      const height = bottomRight.y - topLeft.y;
      if (!(width > 0) || !(height > 0)) continue;
      if (Math.min(width, height) < TRIAL_FRAME_MIN_PX) continue;
      if (
        topLeft.x > this.canvas.width ||
        topLeft.y > this.canvas.height ||
        topLeft.x + width < 0 ||
        topLeft.y + height < 0
      )
        continue;
      ctx.beginPath();
      ctx.rect(topLeft.x, topLeft.y, width, height);
      ctx.fill();
      ctx.stroke();
    }
    ctx.restore();
  }

  /** Cage columns at 1:1: every cage is a dot; slow is blue, fast is yellow. */
  private drawTrialSpawners(ctx: CanvasRenderingContext2D): void {
    if (!this.trialSpawnersVisible()) return;
    const chambers = this.visibleTrialChambers();
    ctx.save();
    ctx.strokeStyle = TRIAL_CAGE_EDGE;
    ctx.lineWidth = 1;
    for (const item of chambers) {
      const detail = this.trialDetailAt(item.x, item.z);
      if (!detail) continue;
      for (const cage of detail.cages) {
        const point = this.worldToScreen(cage.x + 0.5, cage.z + 0.5);
        if (!this.cageOnScreen(point)) continue;
        ctx.beginPath();
        ctx.arc(point.x, point.y, TRIAL_CAGE_RADIUS, 0, Math.PI * 2);
        ctx.fillStyle = cage.slow || cage.mixed ? TRIAL_CAGE_SLOW : TRIAL_CAGE_FAST;
        ctx.fill();
        ctx.stroke();
      }
    }
    // ×N badge: one point is drawn per XZ even when several cages share the column.
    ctx.font = '9px "Segoe UI", sans-serif';
    ctx.textBaseline = 'alphabetic';
    for (const item of chambers) {
      const detail = this.trialDetailAt(item.x, item.z);
      if (!detail) continue;
      for (const cage of detail.cages) {
        if (cage.entries.length <= 1) continue;
        const point = this.worldToScreen(cage.x + 0.5, cage.z + 0.5);
        if (!this.cageOnScreen(point)) continue;
        const label = `×${cage.entries.length}`;
        ctx.lineWidth = 2;
        ctx.strokeStyle = 'rgba(0, 0, 0, 0.75)';
        ctx.strokeText(label, point.x + 3, point.y - 3);
        ctx.fillStyle = '#fff';
        ctx.fillText(label, point.x + 3, point.y - 3);
      }
    }
    if (this.trialHover) {
      const point = this.worldToScreen(this.trialHover.x + 0.5, this.trialHover.z + 0.5);
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.9)';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(point.x, point.y, 4, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.restore();
  }

  private cageOnScreen(point: { x: number; y: number }): boolean {
    return point.x >= -12 && point.y >= -12 && point.x <= this.canvas.width + 12 && point.y <= this.canvas.height + 12;
  }

  /**
   * Creator pots use the Creator disc icon; sherd pots use the same ring style
   * as every other structure's loot markers (no extra outer circle, so they are
   * not mistaken for the filled trial-cage dots).
   */
  private drawTrialPots(ctx: CanvasRenderingContext2D): void {
    if (!this.trialPotsVisible()) return;
    const image = this.loadIcon('disc_creator');
    const chambers = this.visibleTrialChambers();
    ctx.save();
    for (const item of chambers) {
      const detail = this.trialDetailAt(item.x, item.z);
      if (!detail) continue;
      for (const pot of detail.pots) {
        if (!this.trialPotShown(pot)) continue;
        const point = this.worldToScreen(pot.x + 0.5, pot.z + 0.5);
        if (!this.cageOnScreen(point)) continue;
        if (pot.creator && this.lootFilters.disc && image.complete && image.naturalWidth > 0) {
          const s = TRIAL_POT_ICON_SIZE;
          ctx.drawImage(image, point.x - s / 2, point.y - s / 2, s, s);
          continue;
        }
        // Same marker as lootChests: dark centre + coloured ring + thin edge.
        ctx.beginPath();
        ctx.arc(point.x, point.y, LOOT_MARKER_RADIUS, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(0, 0, 0, 0.55)';
        ctx.fill();
        ctx.strokeStyle = LOOT_CHEST_COLOR.sherd;
        ctx.lineWidth = 2;
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(point.x, point.y, LOOT_MARKER_RADIUS + 1, 0, Math.PI * 2);
        ctx.strokeStyle = LOOT_MARKER_EDGE;
        ctx.lineWidth = 1;
        ctx.stroke();
      }
    }
    ctx.restore();
  }

  /** Click/hover hit test for Creator / sherd pot markers. */
  private findTrialPot(screenX: number, screenY: number): { item: Placed; pot: TrialCreatorPot } | null {
    if (!this.trialPotsVisible()) return null;
    let best: { item: Placed; pot: TrialCreatorPot } | null = null;
    let bestDistance = TRIAL_CAGE_HIT_PX * TRIAL_CAGE_HIT_PX;
    for (const item of this.visibleTrialChambers()) {
      const detail = this.trialDetailAt(item.x, item.z);
      if (!detail) continue;
      for (const pot of detail.pots) {
        if (!this.trialPotShown(pot)) continue;
        const point = this.worldToScreen(pot.x + 0.5, pot.z + 0.5);
        const dx = point.x - screenX;
        const dy = point.y - screenY;
        const distance = dx * dx + dy * dy;
        if (distance <= bestDistance) {
          bestDistance = distance;
          best = { item, pot };
        }
      }
    }
    return best;
  }

  /**
   * Monument frames are fixed 58x58 boxes. Fortress frames are drawn for every
   * visible fortress: the full bounds always, and every generated piece once
   * the zoom is high enough to make the piece outlines readable.
   */
  private drawStructureFrames(ctx: CanvasRenderingContext2D): void {
    const byId = new Map(this.features.map((feature) => [feature.id, feature]));
    for (const item of this.placed) {
      if (item.type === -2) continue;
      const feature = byId.get(item.type);
      if (!feature) continue;
      if (feature.key === 'monument') {
        const half = Math.floor(MONUMENT_SIZE / 2);
        this.drawWorldRect(
          ctx,
          item.x - half,
          item.z - half,
          item.x + MONUMENT_SIZE - half - 1,
          item.z + MONUMENT_SIZE - half - 1,
          '#4fd1c5',
        );
      } else if (feature.key === 'swamp_hut' && item.large) {
        // Native supplies the orientation-dependent 7x9 / 9x7 footprint.
        this.drawWorldRect(
          ctx,
          item.large.minX,
          item.large.minZ,
          item.large.maxX,
          item.large.maxZ,
          SWAMP_HUT_FRAME_COLOR,
        );
      } else if (feature.key === 'fortress' && item.large) {
        this.drawWorldRect(ctx, item.large.minX, item.large.minZ, item.large.maxX, item.large.maxZ, '#e06a4a');
        const pieces = item.pieces ?? [];
        if (!pieces.length) continue;
        const frameTopLeft = this.worldToScreen(item.large.minX, item.large.minZ);
        const frameBottomRight = this.worldToScreen(item.large.maxX + 1, item.large.maxZ + 1);
        // At far zoom the individual pieces collapse into sub-pixel noise.
        if (frameBottomRight.x - frameTopLeft.x < 16 || frameBottomRight.y - frameTopLeft.y < 16) continue;
        ctx.save();
        ctx.lineWidth = 1;
        ctx.strokeStyle = '#ffd166';
        ctx.setLineDash([4, 3]);
        ctx.beginPath();
        for (const piece of pieces) {
          const topLeft = this.worldToScreen(piece.minX, piece.minZ);
          const bottomRight = this.worldToScreen(piece.maxX + 1, piece.maxZ + 1);
          const width = bottomRight.x - topLeft.x;
          const height = bottomRight.y - topLeft.y;
          if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) continue;
          if (
            topLeft.x > this.canvas.width ||
            topLeft.y > this.canvas.height ||
            topLeft.x + width < 0 ||
            topLeft.y + height < 0
          )
            continue;
          ctx.rect(topLeft.x, topLeft.y, width, height);
        }
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.restore();
      }
    }
  }

  private drawWorldRect(
    ctx: CanvasRenderingContext2D,
    minX: number,
    minZ: number,
    maxX: number,
    maxZ: number,
    color: string,
  ): void {
    // Cubiomes bb1 values are inclusive, so the drawn edge is one block past max.
    const topLeft = this.worldToScreen(minX, minZ);
    const bottomRight = this.worldToScreen(maxX + 1, maxZ + 1);
    const width = bottomRight.x - topLeft.x;
    const height = bottomRight.y - topLeft.y;
    if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return;

    const visible =
      topLeft.x < this.canvas.width &&
      topLeft.y < this.canvas.height &&
      topLeft.x + width > 0 &&
      topLeft.y + height > 0;
    if (!visible) return;

    ctx.save();
    ctx.lineWidth = 2;
    ctx.strokeStyle = color;
    ctx.strokeRect(topLeft.x, topLeft.y, width, height);
    ctx.restore();
  }

  /**
   * Stronghold End portals: the 3x3 end_portal area plus a leader line back to
   * the stronghold start icon.
   *
   * Always drawn, at every zoom level, so a portal is visible wherever its
   * stronghold is. The only threshold is the leader line, and it is a pixel
   * distance rather than a zoom level: when the portal sits on top of the icon
   * the line is skipped, which is exactly the "overlapping" case.
   */
  private drawStrongholdPortals(ctx: CanvasRenderingContext2D): void {
    if (!this.strongholdDetailAllowed()) return;
    const portals = this.visibleStrongholdPortals();
    if (!portals.length) return;
    ctx.save();

    // (1) Leader line: stronghold start icon -> portal centre.
    ctx.strokeStyle = STRONGHOLD_LEADER_STROKE;
    ctx.lineWidth = 1;
    ctx.setLineDash([4, 3]);
    ctx.beginPath();
    for (const item of portals) {
      const detail = this.strongholdDetailAt(item.x, item.z);
      if (!detail?.frame) continue;
      // Overlapping / too close in *world* space: no line. A pixel test here
      // would make deeply zoomed-out views lose their lines.
      const bx = detail.portalX - item.x;
      const bz = detail.portalZ - item.z;
      if (bx * bx + bz * bz < STRONGHOLD_LEADER_MIN_BLOCKS * STRONGHOLD_LEADER_MIN_BLOCKS) continue;
      const from = this.worldToScreen(item.x + 0.5, item.z + 0.5);
      const to = this.worldToScreen(detail.portalX + 0.5, detail.portalZ + 0.5);
      // At deep zoom the start icon itself leaves the viewport while the
      // portal is still on screen; there is nothing to connect from then.
      if (from.x < 0 || from.y < 0 || from.x > this.canvas.width || from.y > this.canvas.height) continue;
      // Both endpoints off the same screen edge: skip.
      if (
        (from.x < 0 && to.x < 0) ||
        (from.x > this.canvas.width && to.x > this.canvas.width) ||
        (from.y < 0 && to.y < 0) ||
        (from.y > this.canvas.height && to.y > this.canvas.height)
      )
        continue;
      ctx.moveTo(from.x, from.y);
      ctx.lineTo(to.x, to.y);
    }
    ctx.stroke();
    ctx.setLineDash([]);

    // (2) The 3x3 portal footprint plus its End portal icon, on top of the
    // structure icons. The icon is drawn at EVERY zoom level: at far zoom it
    // replaces the sub-pixel footprint, and at close/maximum zoom it sits in
    // the middle of the enlarged footprint so the portal is recognisable
    // there too instead of being only a tinted square.
    for (const item of portals) {
      const detail = this.strongholdDetailAt(item.x, item.z);
      const frame = detail?.frame;
      if (!detail || !frame) continue;
      const topLeft = this.worldToScreen(frame.minX, frame.minZ);
      const bottomRight = this.worldToScreen(frame.maxX + 1, frame.maxZ + 1);
      const width = bottomRight.x - topLeft.x;
      const height = bottomRight.y - topLeft.y;
      if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) continue;
      const x = topLeft.x;
      const y = topLeft.y;
      const center = this.worldToScreen(detail.portalX + 0.5, detail.portalZ + 0.5);
      // 缩小到 3×3 不足最小像素时绿框无法辨认，只画末地传送门图标，
      // 尺寸为要塞标记（ICON_SIZE）的一半，保证任何缩放级别都能看到。
      if (width < STRONGHOLD_PORTAL_MIN_PX || height < STRONGHOLD_PORTAL_MIN_PX) {
        const size = ICON_SIZE / 2;
        if (
          center.x + size < 0 ||
          center.y + size < 0 ||
          center.x - size > this.canvas.width ||
          center.y - size > this.canvas.height
        )
          continue;
        this.drawEndPortalMarker(ctx, center.x, center.y, size);
        continue;
      }
      // The icon grows with the footprint from the normal marker floor up to
      // a crisp 4x16px cap, so at maximum zoom it stays a clearly readable
      // marker instead of a speck inside a huge tinted square. It is still
      // never smaller than half a marker, which keeps the 1:1 -> 1:2 step
      // continuous with the icon-only far-zoom branch below.
      const iconSize = Math.min(END_PORTAL_ICON_MAX_PX, Math.max(ICON_SIZE / 2, Math.min(width, height)));
      // The footprint and the icon can be visible even when the centre is
      // outside, so cull against the icon's bounds as well.
      if (
        x + width + iconSize / 2 < 0 ||
        x - iconSize / 2 > this.canvas.width ||
        y + height + iconSize / 2 < 0 ||
        y - iconSize / 2 > this.canvas.height
      )
        continue;
      // Exact 3x3 footprint as a translucent highlight ...
      ctx.fillStyle = STRONGHOLD_PORTAL_FILL;
      ctx.fillRect(x, y, width, height);
      // ... and the End portal icon on top. The icon is drawn at every zoom;
      // only its size adapts to the footprint.
      this.drawEndPortalMarker(ctx, center.x, center.y, iconSize);
    }
    ctx.restore();
  }

  /** Draw the End portal icon centred on a portal; tiny coloured fallback until it loads. */
  private drawEndPortalMarker(ctx: CanvasRenderingContext2D, cx: number, cy: number, size: number): void {
    const icon = this.loadIcon(END_PORTAL_ICON);
    if (icon.complete && icon.naturalWidth > 0) {
      ctx.drawImage(icon, cx - size / 2, cy - size / 2, size, size);
      return;
    }
    // 图标尚未加载完成：退回原来的小方块，避免出现空档（load 完成会重绘）。
    ctx.fillStyle = STRONGHOLD_PORTAL_FILL;
    ctx.fillRect(cx - size / 2, cy - size / 2, size, size);
  }

  private drawPlaced(ctx: CanvasRenderingContext2D): void {
    const byId = new Map(this.features.map((feature) => [feature.id, feature]));
    // 首个末地折跃门 -> 原点(0,0) 的连线。先画，避免压住图标。
    // 参考 cubiomes-viewer：源门与落点之间画一条半透明红线（i == 0 那条更粗）。
    const firstGateway = this.placed.find((item) => {
      const feature = byId.get(item.type);
      return feature?.key === 'end_gateway' && (item.variant ?? 0) === 1;
    });
    if (firstGateway) {
      const from = this.worldToScreen(firstGateway.x, firstGateway.z);
      const to = this.worldToScreen(0, 0);
      ctx.save();
      ctx.strokeStyle = 'rgba(192, 0, 0, 0.55)';
      ctx.lineWidth = 1.5;
      ctx.setLineDash([6, 4]);
      ctx.beginPath();
      ctx.moveTo(from.x, from.y);
      ctx.lineTo(to.x, to.y);
      ctx.stroke();
      ctx.restore();
    }
    for (const item of this.placed) {
      if (item.type === -2) continue;
      const feature = byId.get(item.type);
      // Cubiomes Viewer-style scale gate: omit icons when zoomed out too far.
      if (feature && this.pixelsPerBlock < structureMinPpb(feature.key)) continue;
      const point = this.worldToScreen(item.x, item.z);
      const icon = feature ? this.structureIcon(feature.key, item.variant ?? 0) : null;
      const size = ICON_SIZE;
      const rejected = !!item.heightRejected;
      ctx.save();
      if (rejected) ctx.globalAlpha = 0.38;
      if (icon) {
        ctx.drawImage(icon, point.x - size / 2, point.y - size / 2, size, size);
      } else {
        ctx.fillStyle = COLORS[feature?.key || ''] || '#fff';
        ctx.beginPath();
        ctx.arc(point.x, point.y, 4, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
      if (feature && this.lootUiAllowed() && this.enabled.has(LOOT_MARKERS_ID) && !rejected) {
        this.drawLootBadges(ctx, item, point, size);
      }
    }
    this.drawLootChests(ctx);
  }

  /** Throttle the biome lookup: at most one request per BIOME_POLL_MS. */
  private scheduleBiomePoll(): void {
    if (this.biomeTimer) return;
    const wait = Math.max(0, BIOME_POLL_MS - (performance.now() - this.biomePolledAt));
    this.biomeTimer = window.setTimeout(() => {
      this.biomeTimer = 0;
      void this.updateBiome();
    }, wait);
  }

  private async updateBiome(): Promise<void> {
    if (this.biomeInFlight) {
      // The pointer moved again while a lookup was pending: run once more after it.
      this.biomeQueued = true;
      return;
    }
    if (!this.version.value) return;
    this.biomeInFlight = true;
    this.biomePolledAt = performance.now();
    let name = '';
    try {
      const state = this.state();
      let x = Math.round(this.pointer.x);
      let z = Math.round(this.pointer.z);
      const payload: Record<string, unknown> = { ...state, x, z };
      if (this.surfaceBiomeActive()) {
        const height = this.hoveredTerrainHeight();
        if (height !== null) {
          // Match the hovered pixel / Y= readout, which indexes with floor.
          x = Math.floor(this.pointer.x);
          z = Math.floor(this.pointer.z);
          payload.x = x;
          payload.z = z;
          payload.y = height <= -64 ? -64 : height;
          payload.surfaceBiomes = false;
        } else {
          payload.surfaceBiomes = true;
        }
      }
      const biome = await call<{ name: string }>('biomeAt', payload);
      name = biome.name;
    } catch (error) {
      name = '';
      const message = error instanceof Error ? error.message : String(error);
      if (message.includes('engine-unavailable')) this.biomeQueued = true;
    }
    this.biomeName = name;
    this.biomeInFlight = false;
    this.syncReadout();
    if (this.biomeQueued) {
      this.biomeQueued = false;
      this.scheduleBiomePoll();
    }
  }
}
