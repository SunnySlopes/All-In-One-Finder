import { parseCoords } from './coords';
import { escapeText, showNotice } from './dialog';
import { flowerMapVersion, type FlowerVersionTier } from './flower';
import { geodeMapVersion, type GeodeView } from './geode';
import { applyI18n, biomeLabel, t } from './i18n';
import type { MapView } from './map';
import type {
  DungeonHit,
  FlowerHit,
  FortressHit,
  GeodeHit,
  MonumentHit,
  NoSlimeHit,
  RiverHit,
  SearchHit,
  SlimeHit,
  TrialHit,
  WitchHit,
} from './native';
import { dungeonMapVersion } from './dungeon';
import { noslimeMapVersion, type NoSlimeRangeConfig, type NoSlimeVersionGroup } from './noslime';
import { riverMapVersion } from './river';
import { isDripstoneTab, type SearcherId } from './searchers';
import { slimeMapVersion, type SlimeVersionGroup } from './slime';
import { trialMapVersion, type TrialVersionTier } from './trial';
import { lowyJumpMc, lowyTierFromMap, structureJumpMc, type LowyUiVersion } from './version-tiers';
import { witchMapVersion, type WitchVersionGroup } from './witch';

/** 24 < r <= 128 刷怪环的格点总面积；溶洞与史莱姆共用同一口径，河流展示也沿用该分母。 */
const FULL_RING_AREA = 49659;
const RIVER_FULL_RING = 49659;

/** The trial statistics window, used for map overlays. */
export interface TrialWindowView {
  circle: boolean;
  radius: number;
  longSide: number;
  shortSide: number;
}

type Display = 'lowy' | 'slime' | 'noslime' | 'witch' | 'river' | 'monument' | 'fortress' | 'flower' | 'trial' | 'geode' | 'dungeon';
export type WitchSortMode = 'height' | 'distance';

/**
 * 同类搜索器（低Y溶洞/大坑、二联/多联、十字路口/大范围）共用一个结果栏。
 * 每个 tab 单独保存自己的结果和参数快照，切换 tab 时只恢复该 tab 的结果，
 * 避免后一次搜索清空或覆盖前一个 tab 的列表。
 */
interface LowyState {
  hits: SearchHit[];
  listMode: boolean;
  mapVersion: string;
}

/**
 * Shell geometry of one low-Y search.
 *
 * `afkY` is the shell centre used for /tp and `fullArea` the display
 * denominator.  `yMin`/`yMax` are the sampled layer window: the map jump should
 * land inside the layers that were actually scored, and the AFK Y is chosen for
 * score stability on the shell plateau rather than for viewing, so it can sit
 * outside the window.
 */
interface LowyGeometry {
  afkY: number;
  fullArea: number;
  yMin?: number;
  yMax?: number;
}

interface MonumentState {
  hits: MonumentHit[];
  listMode: boolean;
  biomeCheck: boolean;
}

interface FortressState {
  hits: FortressHit[];
  listMode: boolean;
  /** 十字路口搜索时是否禁用群系检查；禁用则结果跳转不画半径 64 的圆。 */
  skipBiome: boolean;
}

function displayFor(tab: SearcherId): Display | null {
  if (tab === 'LowYSwampHut') return 'witch';
  if (tab === 'River') return 'river';
  if (tab === 'SlimeChunk') return 'slime';
  if (tab === 'NoSlimeChunk') return 'noslime';
  if (tab === 'FlowerFarm') return 'flower';
  if (tab === 'TrialSpawner') return 'trial';
  if (tab === 'BuddingAmethyst') return 'geode';
  if (tab === 'DoubleMonument' || tab === 'MultiMonument') return 'monument';
  if (tab === 'NetherFortressCross' || tab === 'NetherFortressOverall') return 'fortress';
  if (tab === 'Dungeon') return 'dungeon';
  if (isDripstoneTab(tab)) return 'lowy';
  return null;
}

const DUNGEON_MOB = ['skeleton', 'zombie', 'spider', 'caveSpider'] as const;

function monumentFocus(hit: MonumentHit): { x: number; z: number } {
  if (hit.mode === 1) {
    return { x: Math.trunc((hit.x + hit.x2) / 2), z: Math.trunc((hit.z + hit.z2) / 2) };
  }
  if (hit.mode === 2) return { x: hit.areaMaxX, z: hit.areaMaxZ };
  return { x: hit.x, z: hit.z };
}

export class ResultsColumn {
  readonly root: HTMLElement;
  /** Fired when the goto X/Z fields change (parse, result click, or typing). */
  onJumpCoordsChange: (x: number, z: number) => void = () => {};
  private jumpX!: HTMLInputElement;
  private jumpZ!: HTMLInputElement;
  private parseText!: HTMLTextAreaElement;
  private parseError!: HTMLElement;
  private spawnWrap!: HTMLElement;
  private spawnCheck!: HTMLInputElement;
  private list!: HTMLElement;
  private exportSeedsBtn!: HTMLButtonElement;
  private exportAllBtn!: HTMLButtonElement;
  private hits: SearchHit[] = [];
  private slimeHits: SlimeHit[] = [];
  private noslimeHits: NoSlimeHit[] = [];
  private noslimeVersion: NoSlimeVersionGroup = 'modern';
  private noslimeBiomeYProvider: (() => number) | null = null;
  private noslimeRangeProvider: (() => NoSlimeRangeConfig) | null = null;
  private noslimeRangeConfig: NoSlimeRangeConfig | null = null;
  private dungeonHits: DungeonHit[] = [];
  private dungeonCluster = false;
  private dungeonVersion = '26.3';
  private witchHits: WitchHit[] = [];
  private flowerHits: FlowerHit[] = [];
  private flowerVersion: FlowerVersionTier = 'latest';
  private trialHits: TrialHit[] = [];
  private trialVersion: TrialVersionTier = 'latest';
  private trialWindow: TrialWindowView = { circle: false, radius: 160, longSide: 320, shortSide: 320 };
  private trialRatio = 1 / 6;
  private geodeHits: GeodeHit[] = [];
  private geodeView: GeodeView = {
    version: '26.4',
    mapVersion: '26.4',
    listMode: false,
    minX: -16384,
    maxX: 16383,
    minZ: -16384,
    maxZ: 16383,
    prefilter: 0,
    verifyTop: 0,
    simulationDistance: 10,
    modernActivity: true,
  };
  private riverHits: RiverHit[] = [];
  private riverVersion: LowyUiVersion = 'sulfur';
  /** 当前结果的显示分母（由引擎按挂机Y±24 裁剪后给出，替代硬编码 RIVER_FULL_RING）。 */
  private riverFullArea = RIVER_FULL_RING;
  /** 最近一次河流搜索是否为纯河流模式：决定结果卡第一行显示哪个等效面积。 */
  private riverPureRiver = true;
  /** 最近一次河流搜索的折算系数，供结果卡统一口径。 */
  private riverConversion = 4880 / 7011;
  private monumentHits: MonumentHit[] = [];
  private fortressHits: FortressHit[] = [];
  private monumentTab: SearcherId | null = null;
  private fortressTab: SearcherId | null = null;
  private monumentBiomeCheck = true;
  private fortressSkipBiome = false;
  private lowyStates: Partial<Record<SearcherId, LowyState>> = {};
  /** B1 model tag per low-Y tab, prepended to exported result files. */
  private lowyModels: Partial<Record<SearcherId, string>> = {};
  /**
   * Shell geometry of the last search per tab: AFK Y for /tp, the display
   * denominator, and the sampled layer window.  The window matters because the
   * map jump must land inside the layers that were actually scored — the AFK Y
   * sits on the shell plateau and can be well above or below them.
   */
  private lowyGeom: Partial<Record<SearcherId, LowyGeometry>> = {};
  private monumentStates: Partial<Record<SearcherId, MonumentState>> = {};
  private fortressStates: Partial<Record<SearcherId, FortressState>> = {};
  private listModeByTab: Partial<Record<SearcherId, boolean>> = {};
  private slimeConvert = true;
  private slimeVersion: SlimeVersionGroup = 'modern';
  private witchVersion: WitchVersionGroup = 2;
  private witchSort: WitchSortMode | null = null;
  private sourceTab: SearcherId | null = null;
  private viewTab: SearcherId = 'map';
  private display: Display = 'lowy';
  private listMode = false;
  private map: MapView;

  constructor(map: MapView) {
    this.map = map;
    this.root = document.createElement('aside');
    this.root.id = 'results';
    this.root.innerHTML = `
      <div class="results-jump stack">
        <div class="row jump-coords">
          <label data-i18n="common.map.coordX"></label>
          <input id="r-x" type="number" value="0" />
          <label data-i18n="common.map.coordZ"></label>
          <input id="r-z" type="number" value="0" />
          <button type="button" id="r-go" class="btn ghost sm" data-i18n="common.map.goto"></button>
        </div>
        <label data-i18n="common.map.parseText"></label>
        <div class="row">
          <textarea id="r-parse" rows="2" data-i18n-placeholder="common.map.parseHint"></textarea>
          <button type="button" id="r-parse-btn" class="btn ghost sm" data-i18n="common.map.parse"></button>
        </div>
        <div class="hint" id="r-parse-error"></div>
        <label class="check-row" id="r-spawn-wrap">
          <input id="r-spawn" type="checkbox" />
          <span data-i18n="common.results.drawSpawn"></span>
        </label>
      </div>
      <div id="r-list" class="results-list"></div>
      <div class="results-export row">
        <button type="button" id="r-export-seeds" class="btn ghost sm" data-i18n="common.results.exportSeeds" disabled></button>
        <button type="button" id="r-export-all" class="btn ghost sm" data-i18n="common.results.exportAll" disabled></button>
      </div>
    `;
    this.jumpX = this.root.querySelector('#r-x')!;
    this.jumpZ = this.root.querySelector('#r-z')!;
    this.parseText = this.root.querySelector('#r-parse')!;
    this.parseError = this.root.querySelector('#r-parse-error')!;
    this.spawnWrap = this.root.querySelector('#r-spawn-wrap')!;
    this.spawnCheck = this.root.querySelector('#r-spawn')!;
    this.list = this.root.querySelector('#r-list')!;
    this.exportSeedsBtn = this.root.querySelector('#r-export-seeds')!;
    this.exportAllBtn = this.root.querySelector('#r-export-all')!;
    this.root.querySelector('#r-go')!.addEventListener('click', () => this.jumpFromInputs());
    const jumpOnEnter = (event: KeyboardEvent) => {
      if (event.key !== 'Enter') return;
      event.preventDefault();
      this.jumpFromInputs();
    };
    this.jumpX.addEventListener('keydown', jumpOnEnter);
    this.jumpZ.addEventListener('keydown', jumpOnEnter);
    const syncTyped = () => {
      const x = Number(this.jumpX.value);
      const z = Number(this.jumpZ.value);
      if (Number.isFinite(x) && Number.isFinite(z)) this.onJumpCoordsChange(x, z);
    };
    this.jumpX.addEventListener('input', syncTyped);
    this.jumpZ.addEventListener('input', syncTyped);
    this.root.querySelector('#r-parse-btn')!.addEventListener('click', () => this.parse());
    this.spawnCheck.addEventListener('change', () => {
      if (!this.spawnCheck.checked) this.map.clearSpawnCircles();
    });
    this.exportSeedsBtn.addEventListener('click', () => this.exportSeeds());
    this.exportAllBtn.addEventListener('click', () => this.exportAll());
    this.paint();
  }

  focusJump(): void {
    this.jumpX.focus();
    this.jumpX.select();
  }

  /** Keep the goto fields in sync with the map-tab jump bar (`announce=false` avoids loops). */
  setJumpCoords(x: number, z: number, announce = true): void {
    this.jumpX.value = String(x);
    this.jumpZ.value = String(z);
    if (announce) this.onJumpCoordsChange(x, z);
  }

  setViewTab(tab: SearcherId): void {
    this.viewTab = tab;
    const next = displayFor(tab);
    if (next) this.display = next;
    if (tab === 'LowYDripstoneCave' || tab === 'LowYPitDripstoneCave') {
      this.loadLowy(tab);
    } else if (tab === 'DoubleMonument' || tab === 'MultiMonument') {
      this.loadMonument(tab);
    } else if (tab === 'NetherFortressCross' || tab === 'NetherFortressOverall') {
      this.loadFortress(tab);
    } else if (tab !== 'map') {
      this.listMode = this.listModeByTab[tab] ?? false;
    }
    this.updateSpawnUi();
    this.paint();
  }

  clear(sourceTab: SearcherId | null = null, listMode = false): void {
    this.hits = [];
    this.sourceTab = sourceTab;
    this.listMode = listMode;
    if (sourceTab) {
      const state = this.lowyStates[sourceTab];
      this.lowyStates[sourceTab] = {
        hits: [],
        listMode,
        mapVersion: state?.mapVersion ?? '',
      };
      this.listModeByTab[sourceTab] = listMode;
    }
    this.display = (sourceTab ? displayFor(sourceTab) : displayFor(this.viewTab)) ?? 'lowy';
    this.map.clearSpawnCircles();
    this.updateSpawnUi();
    this.paint();
  }

  /** 低Y搜索器跳图使用的版本；按 tab 保存，避免切换 tab 后跳错版本。 */
  setLowyMapVersion(tab: SearcherId, version: string): void {
    const state = this.lowyStates[tab] ?? { hits: [], listMode: false, mapVersion: '' };
    state.mapVersion = version;
    this.lowyStates[tab] = state;
  }

  /** B1：低Y搜索的计分模型（层数变化后结果不可比），导出时写入文件头。 */
  setLowyModel(tab: SearcherId, model: string): void {
    this.lowyModels[tab] = model;
  }

  /** 低Y搜索的球心 Y 与满球壳面积；/tp 的 Y 和百分比分母都跟着窗口走。 */
  setLowyGeometry(tab: SearcherId, afkY: number, fullArea: number): void {
    const previous = this.lowyGeom[tab];
    this.lowyGeom[tab] = { afkY, fullArea, yMin: previous?.yMin, yMax: previous?.yMax };
  }

  /** 记录本次搜索实际采样的层窗口；地图跳转落在窗口中点，而不是球心 Y。 */
  setLowyYWindow(tab: SearcherId, yMin: number, yMax: number): void {
    const previous = this.lowyGeometry(tab);
    this.lowyGeom[tab] = { ...previous, yMin, yMax };
  }

  private lowyGeometry(tab: SearcherId | null): LowyGeometry {
    const saved = tab ? this.lowyGeom[tab] : undefined;
    return saved ?? { afkY: -39, fullArea: FULL_RING_AREA };
  }

  /**
   * Y the map should open at for a low-Y cave result: the midpoint of the
   * sampled layer window.  The AFK Y is only the shell centre and can lie
   * outside the window (it is chosen for score stability, not for viewing), so
   * jumping to it showed a column that was never scored.  Falls back to the
   * AFK Y when no window was recorded.
   */
  private lowyJumpY(tab: SearcherId | null): number {
    const geometry = this.lowyGeometry(tab);
    if (geometry.yMin == null || geometry.yMax == null) return geometry.afkY;
    return Math.floor((geometry.yMin + geometry.yMax) / 2);
  }

  setHits(hits: SearchHit[], sourceTab: SearcherId, listMode: boolean): void {
    const state = this.lowyStates[sourceTab] ?? {
      hits: [],
      listMode: false,
      mapVersion: '',
    };
    state.hits = hits;
    state.listMode = listMode;
    this.lowyStates[sourceTab] = state;
    this.listModeByTab[sourceTab] = listMode;
    if (this.viewTab !== sourceTab && this.viewTab !== 'map') return;
    this.hits = hits;
    this.sourceTab = sourceTab;
    this.listMode = listMode;
    this.display = 'lowy';
    this.updateSpawnUi();
    this.paint();
  }

  private loadLowy(tab: SearcherId): void {
    const state = this.lowyStates[tab] ?? { hits: [], listMode: false, mapVersion: '' };
    this.lowyStates[tab] = state;
    this.hits = state.hits;
    this.sourceTab = tab;
    this.listMode = state.listMode;
    this.display = 'lowy';
  }

  clearSlime(convert: boolean, version: SlimeVersionGroup, listMode = false): void {
    this.slimeHits = [];
    this.slimeConvert = convert;
    this.slimeVersion = version;
    this.listMode = listMode;
    if (this.viewTab !== 'map') this.listModeByTab[this.viewTab] = listMode;
    if (this.viewTab === 'SlimeChunk' || this.viewTab === 'map') this.display = 'slime';
    this.map.clearSpawnCircles();
    this.updateSpawnUi();
    this.paint();
  }

  setSlimeHits(hits: SlimeHit[], convert: boolean, version: SlimeVersionGroup): void {
    this.slimeHits = hits;
    this.slimeConvert = convert;
    this.slimeVersion = version;
    if (this.viewTab === 'SlimeChunk' || this.viewTab === 'map') this.display = 'slime';
    this.updateSpawnUi();
    this.paint();
  }

  clearNoSlime(version: NoSlimeVersionGroup, listMode = false): void {
    this.noslimeHits = [];
    this.noslimeVersion = version;
    this.listMode = listMode;
    if (this.viewTab !== 'map') this.listModeByTab[this.viewTab] = listMode;
    if (this.viewTab === 'NoSlimeChunk' || this.viewTab === 'map') this.display = 'noslime';
    this.map.clearSpawnCircles();
    this.updateSpawnUi();
    this.paint();
  }

  setNoSlimeHits(hits: NoSlimeHit[], version: NoSlimeVersionGroup): void {
    this.noslimeHits = hits;
    this.noslimeVersion = version;
    if (this.viewTab === 'NoSlimeChunk' || this.viewTab === 'map') this.display = 'noslime';
    this.updateSpawnUi();
    this.paint();
  }

  /** Jump Y follows the NoSlime panel's current biome-sample Y field. */
  setNoSlimeBiomeYProvider(provider: () => number): void {
    this.noslimeBiomeYProvider = provider;
  }

  /** Live provider for the frozen no-slime region (search-time geometry). */
  setNoSlimeRangeProvider(provider: () => NoSlimeRangeConfig): void {
    this.noslimeRangeProvider = provider;
  }

  /** Snapshot used when painting spawn rings for the current result set. */
  setNoSlimeRangeConfig(config: NoSlimeRangeConfig): void {
    this.noslimeRangeConfig = { ...config };
  }

  clearDungeon(cluster: boolean, version: string, listMode = false): void {
    this.dungeonHits = [];
    this.dungeonCluster = cluster;
    this.dungeonVersion = version;
    this.listMode = listMode;
    if (this.viewTab !== 'map') this.listModeByTab[this.viewTab] = listMode;
    if (this.viewTab === 'Dungeon' || this.viewTab === 'map') this.display = 'dungeon';
    this.map.setDungeonMarkers([]);
    this.map.clearSpawnCircles();
    this.updateSpawnUi();
    this.paint();
  }

  setDungeonHits(hits: DungeonHit[], cluster: boolean, version: string): void {
    this.dungeonHits = sortDungeonHits(hits, cluster);
    this.dungeonCluster = cluster;
    this.dungeonVersion = version;
    if (this.viewTab === 'Dungeon' || this.viewTab === 'map') this.display = 'dungeon';
    this.updateSpawnUi();
    this.paint();
  }

  clearWitch(version: WitchVersionGroup, listMode = false): void {
    this.witchHits = [];
    this.witchVersion = version;
    this.witchSort = null;
    this.listMode = listMode;
    if (this.viewTab !== 'map') this.listModeByTab[this.viewTab] = listMode;
    if (displayFor(this.viewTab) === 'witch' || this.viewTab === 'map') this.display = 'witch';
    this.map.clearSpawnCircles();
    this.updateSpawnUi();
    this.paint();
  }

  /**
   * 女巫小屋结果按内核产生顺序追加，默认不排序、不截断。
   * 只有用户点过排序按钮（witchSort 非空）后才按当前模式重排。
   */
  setWitchHits(hits: WitchHit[], version: WitchVersionGroup): void {
    const changedVersion = version !== this.witchVersion;
    this.witchVersion = version;
    if (displayFor(this.viewTab) === 'witch' || this.viewTab === 'map') this.display = 'witch';
    if (this.display !== 'witch') {
      this.witchHits = hits;
      return;
    }

    const previous = this.witchHits.length;
    if (this.witchSort) {
      this.witchHits = sortWitchHits(hits, this.witchSort);
      this.renderWitch(true);
      return;
    }
    this.witchHits = hits;
    const rendered = this.list.querySelectorAll('.result-card').length;
    if (changedVersion || hits.length < previous || rendered !== previous) {
      this.renderWitch(true);
    } else if (hits.length > previous) {
      this.renderWitch(false, previous);
    } else {
      this.updateExportButtons();
    }
  }

  clearFlower(version: FlowerVersionTier, listMode = false): void {
    this.flowerHits = [];
    this.flowerVersion = version;
    this.listMode = listMode;
    if (this.viewTab !== 'map') this.listModeByTab[this.viewTab] = listMode;
    if (displayFor(this.viewTab) === 'flower' || this.viewTab === 'map') this.display = 'flower';
    this.map.clearSpawnCircles();
    this.map.clearAreaOverlay();
    this.updateSpawnUi();
    this.paint();
  }

  setFlowerHits(hits: FlowerHit[], version: FlowerVersionTier): void {
    const previous = this.flowerHits.length;
    const changedVersion = version !== this.flowerVersion;
    this.flowerVersion = version;
    if (displayFor(this.viewTab) === 'flower' || this.viewTab === 'map') this.display = 'flower';
    this.flowerHits = hits;
    if (this.display !== 'flower') return;
    if (changedVersion || hits.length !== previous) this.renderFlower();
    else this.updateExportButtons();
  }

  clearTrial(version: TrialVersionTier, window: TrialWindowView, conversionRatio: number, listMode = false): void {
    this.trialHits = [];
    this.trialVersion = version;
    this.trialWindow = window;
    this.trialRatio = conversionRatio;
    this.listMode = listMode;
    if (this.viewTab !== 'map') this.listModeByTab[this.viewTab] = listMode;
    if (displayFor(this.viewTab) === 'trial' || this.viewTab === 'map') this.display = 'trial';
    this.map.clearSpawnCircles();
    this.map.clearAreaOverlay();
    this.updateSpawnUi();
    this.paint();
  }

  setTrialHits(hits: TrialHit[], version: TrialVersionTier, window: TrialWindowView, conversionRatio: number): void {
    const previous = this.trialHits.length;
    const changedSetup =
      version !== this.trialVersion ||
      window.circle !== this.trialWindow.circle ||
      window.radius !== this.trialWindow.radius ||
      window.longSide !== this.trialWindow.longSide ||
      window.shortSide !== this.trialWindow.shortSide ||
      conversionRatio !== this.trialRatio;
    this.trialVersion = version;
    this.trialWindow = window;
    this.trialRatio = conversionRatio;
    if (displayFor(this.viewTab) === 'trial' || this.viewTab === 'map') this.display = 'trial';
    this.trialHits = hits;
    if (this.display !== 'trial') return;
    if (changedSetup || hits.length !== previous) this.renderTrial();
    else this.updateExportButtons();
  }

  clearGeode(view: GeodeView): void {
    this.geodeHits = [];
    this.geodeView = view;
    this.listMode = view.listMode;
    if (this.viewTab !== 'map') this.listModeByTab[this.viewTab] = view.listMode;
    if (displayFor(this.viewTab) === 'geode' || this.viewTab === 'map') this.display = 'geode';
    this.map.clearSpawnCircles();
    this.map.clearAreaOverlay();
    this.updateSpawnUi();
    this.paint();
  }

  setGeodeHits(hits: GeodeHit[], view: GeodeView): void {
    const changedSetup =
      view.version !== this.geodeView.version ||
      view.listMode !== this.geodeView.listMode ||
      view.minX !== this.geodeView.minX ||
      view.maxX !== this.geodeView.maxX ||
      view.minZ !== this.geodeView.minZ ||
      view.maxZ !== this.geodeView.maxZ ||
      view.prefilter !== this.geodeView.prefilter ||
      view.verifyTop !== this.geodeView.verifyTop;
    const previous = this.geodeHits.length;
    this.geodeView = view;
    this.listMode = view.listMode;
    if (displayFor(this.viewTab) === 'geode' || this.viewTab === 'map') this.display = 'geode';
    this.geodeHits = hits;
    if (this.display !== 'geode') return;
    if (changedSetup || hits.length !== previous) this.renderGeode();
    else this.updateExportButtons();
  }

  clearRiver(listMode = false, version: LowyUiVersion = 'sulfur'): void {
    this.riverHits = [];
    this.riverVersion = version;
    this.listMode = listMode;
    if (this.viewTab !== 'map') this.listModeByTab[this.viewTab] = listMode;
    if (displayFor(this.viewTab) === 'river' || this.viewTab === 'map') this.display = 'river';
    this.map.clearSpawnCircles();
    this.updateSpawnUi();
    this.paint();
  }

  setRiverHits(hits: RiverHit[], fullArea?: number, pureRiver?: boolean, caveConversion?: number): void {
    if (typeof fullArea === 'number' && fullArea > 0) this.riverFullArea = fullArea;
    if (typeof pureRiver === 'boolean') this.riverPureRiver = pureRiver;
    if (typeof caveConversion === 'number' && caveConversion > 0) {
      this.riverConversion = caveConversion;
    }
    if (displayFor(this.viewTab) === 'river' || this.viewTab === 'map') this.display = 'river';
    if (this.display !== 'river') {
      this.riverHits = hits;
      return;
    }
    const previous = this.riverHits.length;
    this.riverHits = hits;
    const rendered = this.list.querySelectorAll('.result-card').length;
    if (hits.length < previous || rendered !== previous) {
      this.renderRiver(true);
    } else if (hits.length > previous) {
      this.renderRiver(false, previous);
    } else {
      this.updateExportButtons();
    }
  }

  clearMonument(tab: SearcherId, listMode = false, biomeCheck = true): void {
    this.monumentHits = [];
    this.monumentTab = tab;
    this.monumentBiomeCheck = biomeCheck;
    this.listMode = listMode;
    this.monumentStates[tab] = { hits: [], listMode, biomeCheck };
    this.listModeByTab[tab] = listMode;
    if (displayFor(this.viewTab) === 'monument' || this.viewTab === 'map') this.display = 'monument';
    this.map.clearSpawnCircles();
    this.paint();
  }

  setMonumentHits(hits: MonumentHit[], tab: SearcherId, biomeCheck = true): void {
    const state = this.monumentStates[tab] ?? { hits: [], listMode: false, biomeCheck: true };
    state.hits = hits;
    state.biomeCheck = biomeCheck;
    this.monumentStates[tab] = state;
    if (this.viewTab !== tab && this.viewTab !== 'map') return;
    this.monumentHits = hits;
    this.monumentTab = tab;
    this.monumentBiomeCheck = biomeCheck;
    this.listMode = state.listMode;
    this.display = 'monument';
    this.renderMonument();
  }

  private loadMonument(tab: SearcherId): void {
    const state = this.monumentStates[tab] ?? { hits: [], listMode: false, biomeCheck: true };
    this.monumentStates[tab] = state;
    this.monumentHits = state.hits;
    this.monumentTab = tab;
    this.monumentBiomeCheck = state.biomeCheck;
    this.listMode = state.listMode;
    this.display = 'monument';
  }

  clearFortress(tab: SearcherId, listMode = false, skipBiome = false): void {
    this.fortressHits = [];
    this.fortressTab = tab;
    this.fortressSkipBiome = skipBiome;
    this.listMode = listMode;
    this.fortressStates[tab] = { hits: [], listMode, skipBiome };
    this.listModeByTab[tab] = listMode;
    if (displayFor(this.viewTab) === 'fortress' || this.viewTab === 'map') this.display = 'fortress';
    this.map.clearSpawnCircles();
    this.paint();
  }

  setFortressHits(hits: FortressHit[], tab: SearcherId, skipBiome = false): void {
    const state = this.fortressStates[tab] ?? { hits: [], listMode: false, skipBiome: false };
    state.hits = hits;
    state.skipBiome = skipBiome;
    this.fortressStates[tab] = state;
    if (this.viewTab !== tab && this.viewTab !== 'map') return;
    this.fortressHits = hits;
    this.fortressTab = tab;
    this.fortressSkipBiome = skipBiome;
    this.listMode = state.listMode;
    this.display = 'fortress';
    this.renderFortress();
  }

  private loadFortress(tab: SearcherId): void {
    const state = this.fortressStates[tab] ?? { hits: [], listMode: false, skipBiome: false };
    this.fortressStates[tab] = state;
    this.fortressHits = state.hits;
    this.fortressTab = tab;
    this.fortressSkipBiome = state.skipBiome;
    this.listMode = state.listMode;
    this.display = 'fortress';
  }

  /** 女巫小屋列表模式的排序按钮入口：只重排当前结果，不触发重新搜索。 */
  sortWitch(mode: WitchSortMode): void {
    this.witchSort = mode;
    this.witchHits = sortWitchHits(this.witchHits, mode);
    if (this.display === 'witch') this.renderWitch(true);
  }

  refresh(): void {
    this.updateSpawnUi();
    this.paint();
    const hint = this.parseText.getAttribute('data-i18n-placeholder');
    if (hint) this.parseText.placeholder = t(hint);
    applyI18n(this.root);
  }

  private updateSpawnUi(): void {
    // The go button always lives on this column, so the spawn-ring checkbox stays visible.
    this.spawnWrap.hidden = false;
  }

  private parse(): void {
    const parsed = parseCoords(this.parseText.value);
    if (!parsed) {
      this.parseError.textContent = t('common.map.badParse');
      return;
    }
    this.parseError.textContent = '';
    this.setJumpCoords(parsed.x, parsed.z);
  }

  private jumpFromInputs(): void {
    const x = Number(this.jumpX.value);
    const z = Number(this.jumpZ.value);
    if (!Number.isFinite(x) || !Number.isFinite(z)) {
      this.parseError.textContent = t('common.map.badCoords');
      return;
    }
    this.parseError.textContent = '';
    this.onJumpCoordsChange(x, z);
    this.performJump(x, z, undefined, false);
  }

  private performJump(x: number, z: number, seed?: string, fromResult = false): void {
    const dripstoneResult = isDripstoneTab(this.sourceTab);
    const lowyStored =
      dripstoneResult && this.sourceTab ? this.lowyStates[this.sourceTab]?.mapVersion : undefined;
    const lowyVersion = lowyStored
      ? lowyJumpMc(lowyTierFromMap(lowyStored), this.map.getVersionName())
      : undefined;
    // 溶洞结果跳图固定打开刷怪环（24/128），与河流/史莱姆等搜索器一致；
    // 手动坐标跳转仍尊重用户的勾选状态。
    if (dripstoneResult && fromResult) this.spawnCheck.checked = true;
    const draw = this.spawnCheck.checked;
    // 结果跳图落到本次采样窗口的中点：球心 Y 只是球壳平台上的一个解，
    // 未必在窗口内，原先写死的 -56 更是与用户设置的层范围无关。
    const jumpY = dripstoneResult && fromResult ? this.lowyJumpY(this.sourceTab) : undefined;
    const jump = () => {
      this.map.clearSpawnCircles();
      this.map.jumpTo({
        x,
        z,
        seed,
        y: jumpY,
        dimension: dripstoneResult ? 0 : undefined,
        mcVersion: lowyVersion,
        spawnCircles: draw,
      });
    };
    requestAnimationFrame(jump);
  }

  private performSlimeJump(hit: SlimeHit): void {
    this.spawnCheck.checked = true;
    const jump = () => {
      this.map.clearSpawnCircles();
      this.map.jumpTo({
        x: hit.x,
        z: hit.z,
        seed: hit.seed,
        y: -64,
        dimension: 0,
        mcVersion: slimeMapVersion(this.slimeVersion, this.map.getVersionName()),
        slimeChunks: true,
        spawnCircles: true,
      });
    };
    requestAnimationFrame(jump);
  }

  private updateExportButtons(): void {
    if (this.display === 'witch' || this.display === 'river') {
      const source = this.display === 'witch' ? this.witchHits : this.riverHits;
      this.exportSeedsBtn.disabled = !(this.listMode && source.length > 0);
      this.exportAllBtn.disabled = source.length === 0;
      return;
    }
    if (this.display === 'flower') {
      this.exportSeedsBtn.disabled = !(this.listMode && this.flowerHits.length > 0);
      this.exportAllBtn.disabled = this.flowerHits.length === 0;
      return;
    }
    if (this.display === 'trial') {
      this.exportSeedsBtn.disabled = !(this.listMode && this.trialHits.length > 0);
      this.exportAllBtn.disabled = this.trialHits.length === 0;
      return;
    }
    if (this.display === 'geode') {
      this.exportSeedsBtn.disabled = !(this.listMode && this.geodeHits.length > 0);
      this.exportAllBtn.disabled = this.geodeHits.length === 0;
      return;
    }
    if (this.display === 'monument') {
      this.exportSeedsBtn.disabled = !(this.listMode && this.monumentHits.length > 0);
      this.exportAllBtn.disabled = this.monumentHits.length === 0;
      return;
    }
    if (this.display === 'fortress') {
      this.exportSeedsBtn.disabled = !(this.listMode && this.fortressHits.length > 0);
      this.exportAllBtn.disabled = this.fortressHits.length === 0;
      return;
    }
    if (this.display === 'slime') {
      this.exportSeedsBtn.disabled = this.slimeHits.length === 0;
      this.exportAllBtn.disabled = this.slimeHits.length === 0;
      return;
    }
    if (this.display === 'noslime') {
      this.exportSeedsBtn.disabled = this.noslimeHits.length === 0;
      this.exportAllBtn.disabled = this.noslimeHits.length === 0;
      return;
    }
    if (this.display === 'dungeon') {
      this.exportSeedsBtn.disabled = this.dungeonHits.length === 0;
      this.exportAllBtn.disabled = this.dungeonHits.length === 0;
      return;
    }
    this.exportSeedsBtn.disabled = !(this.listMode && this.hits.length > 0);
    this.exportAllBtn.disabled = this.hits.length === 0;
  }

  private performWitchJump(hit: WitchHit): void {
    // 保留当前地图 Y；打开女巫小屋图标；不切大型生物群系、不画刷怪环。
    this.spawnCheck.checked = false;
    const y = this.map.getY();
    const jump = () => {
      this.map.clearSpawnCircles();
      this.map.jumpTo({
        x: hit.x,
        z: hit.z,
        seed: hit.seed,
        y,
        dimension: 0,
        mcVersion: witchMapVersion(this.witchVersion, this.map.getVersionName()),
        features: ['swamp_hut'],
        spawnCircles: false,
      });
    };
    requestAnimationFrame(jump);
  }

  private performFlowerJump(hit: FlowerHit): void {
    // 保留当前地图 Y；关闭大型生物群系，并按结果方向画窗口矩形。
    this.spawnCheck.checked = false;
    const y = this.map.getY();
    const jump = () => {
      this.map.clearSpawnCircles();
      this.map.jumpTo({
        x: hit.x,
        z: hit.z,
        seed: hit.seed,
        y,
        dimension: 0,
        mcVersion: flowerMapVersion(this.flowerVersion, this.map.getVersionName()),
        largeBiomes: false,
        areaOverlay: {
          kind: 'rect',
          x: hit.x,
          z: hit.z,
          width: hit.sideX,
          height: hit.sideZ,
          color: '#e6bf5a',
        },
        spawnCircles: false,
      });
    };
    requestAnimationFrame(jump);
  }

  private performFlowerNetherJump(hit: FlowerHit): void {
    // 主世界窗口按 1:8 映射到地狱：中心与边长都除以 8；Y 仍保留当前地图采样高度。
    const nether = flowerNetherCoords(hit);
    this.spawnCheck.checked = false;
    const y = this.map.getY();
    const jump = () => {
      this.map.clearSpawnCircles();
      this.map.jumpTo({
        x: nether.x,
        z: nether.z,
        seed: hit.seed,
        y,
        dimension: -1,
        mcVersion: flowerMapVersion(this.flowerVersion, this.map.getVersionName()),
        largeBiomes: false,
        areaOverlay: {
          kind: 'rect',
          x: nether.x,
          z: nether.z,
          width: Math.max(1, Math.trunc(hit.sideX / 8)),
          height: Math.max(1, Math.trunc(hit.sideZ / 8)),
          color: '#d06a4a',
        },
        spawnCircles: false,
      });
    };
    requestAnimationFrame(jump);
  }

  private performTrialJump(hit: TrialHit): void {
    // 保留当前地图 Y；围绕中心画统计窗口（圆半径，或长/短边矩形）。
    this.spawnCheck.checked = false;
    const window = this.trialWindow;
    const y = this.map.getY();
    const jump = () => {
      this.map.clearSpawnCircles();
      this.map.jumpTo({
        x: hit.x,
        z: hit.z,
        seed: hit.seed,
        y,
        dimension: 0,
        mcVersion: trialMapVersion(this.trialVersion, this.map.getVersionName()),
        largeBiomes: false,
        features: ['trial_chambers'],
        areaOverlay: window.circle
          ? { kind: 'circle', x: hit.x, z: hit.z, radius: Math.max(1, window.radius), color: '#d0a24a' }
          : {
              kind: 'rect',
              x: hit.x,
              z: hit.z,
              width: Math.max(1, window.longSide),
              height: Math.max(1, window.shortSide),
              color: '#d0a24a',
            },
        spawnCircles: false,
      });
    };
    requestAnimationFrame(jump);
  }

  private performGeodeJump(hit: GeodeHit): void {
    // 紫水晶结果跳点：保留地图当前 Y，并打开紫晶洞图层。
    // 1.21.5+ 画活动范围正方形（32×模距+16）；更早版本只画 128 格刷怪外圈，不画内圈。
    const view = this.geodeView;
    this.spawnCheck.checked = !view.modernActivity;
    const y = this.map.getY();
    const side = Math.max(1, 32 * view.simulationDistance + 16);
    const jump = () => {
      this.map.clearSpawnCircles();
      this.map.clearAreaOverlay();
      this.map.jumpTo({
        x: hit.x,
        z: hit.z,
        seed: hit.seed,
        y,
        dimension: 0,
        mcVersion: geodeMapVersion(view.version, view.mapVersion, this.map.getVersionName()),
        largeBiomes: false,
        features: ['geode'],
        spawnCircles: !view.modernActivity,
        spawnRadii: [128],
        areaOverlay: view.modernActivity
          ? { kind: 'rect', x: hit.x, z: hit.z, width: side, height: side, color: '#b07adf' }
          : null,
      });
    };
    requestAnimationFrame(jump);
  }

  private performRiverJump(hit: RiverHit): void {
    this.spawnCheck.checked = true;
    const jump = () => {
      this.map.clearSpawnCircles();
      this.map.jumpTo({
        x: hit.x,
        z: hit.z,
        seed: hit.seed,
        y: hit.sampleY,
        dimension: 0,
        mcVersion: riverMapVersion(this.riverVersion, this.map.getVersionName()),
        spawnCircles: true,
      });
    };
    requestAnimationFrame(jump);
  }

  private performMonumentJump(hit: MonumentHit): void {
    const focus = monumentFocus(hit);
    this.spawnCheck.checked = hit.mode !== 2;
    const y = this.map.getY();
    const jump = () => {
      this.map.clearSpawnCircles();
      const mcVersion = structureJumpMc(this.map.getVersionName());
      if (hit.mode === 1) {
        this.map.jumpTo({
          x: focus.x,
          z: focus.z,
          seed: hit.seed,
          y,
          dimension: 0,
          mcVersion,
          features: ['monument'],
          spawnCircles: false,
          spawnCenters: [
            { x: hit.x, z: hit.z, radii: [128] },
            { x: hit.x2, z: hit.z2, radii: [128] },
          ],
          spawnMidpoint: true,
          areaOverlay: null,
        });
        return;
      }
      if (hit.mode === 2) {
        this.map.jumpTo({
          x: focus.x,
          z: focus.z,
          seed: hit.seed,
          y,
          dimension: 0,
          mcVersion,
          features: ['monument'],
          spawnCircles: false,
          areaOverlay: {
            kind: 'rect',
            x: focus.x,
            z: focus.z,
            width: 257,
            height: 257,
            color: '#e6bf5a',
          },
        });
        return;
      }
      this.map.jumpTo({
        x: focus.x,
        z: focus.z,
        seed: hit.seed,
        y,
        dimension: 0,
        mcVersion,
        features: ['monument'],
        spawnCircles: true,
      });
    };
    requestAnimationFrame(jump);
  }

  private performFortressJump(hit: FortressHit): void {
    const cross = this.fortressTab !== 'NetherFortressOverall';
    // 十字路口的半径 64 圆表示群系检查范围；禁用群系检查时不画。
    const showBiomeCircle = cross && !this.fortressSkipBiome;
    const showCircles = cross ? showBiomeCircle : true;
    this.spawnCheck.checked = showCircles;
    const radii = cross ? [64] : [128];
    const y = this.map.getY();
    const jump = () => {
      this.map.clearSpawnCircles();
      this.map.jumpTo({
        x: hit.x,
        z: hit.z,
        seed: hit.seed,
        y,
        dimension: -1,
        mcVersion: structureJumpMc(this.map.getVersionName()),
        features: ['fortress'],
        spawnCircles: showCircles,
        spawnRadii: showCircles ? radii : undefined,
        spawnLabel: showBiomeCircle ? t('fortress.crossRadius', { radius: 64 }) : undefined,
      });
    };
    requestAnimationFrame(jump);
  }

  private renderFlower(): void {
    this.updateExportButtons();
    if (!this.flowerHits.length) {
      this.list.innerHTML = `<div class="hint results-empty" data-i18n="common.results.empty"></div>`;
      applyI18n(this.list);
      return;
    }
    const legacy = this.flowerVersion === 'legacy';
    this.list.innerHTML = this.flowerHits
      .map((hit, index) => {
        const stats = [
          `<span>${escapeText(t('flower.flowerArea', { area: hit.flowerArea }))}</span>`,
          legacy ? '' : `<span>${escapeText(t('flower.paleArea', { area: hit.paleArea }))}</span>`,
          `<span>${escapeText(t('flower.swampArea', { area: hit.swampArea }))}</span>`,
          `<span>${escapeText(t('flower.nether', { biome: biomeLabel(hit.nether) }))}</span>`,
          flowerBonusText(hit.bonus),
        ]
          .filter(Boolean)
          .join('');
        const nether = flowerNetherCoords(hit);
        return `<article class="result-card result-flower" data-index="${index}">
        <div class="result-seed">${escapeText(hit.seed)}</div>
        <div class="result-coords">
          <span>(${hit.x}, ${hit.z})</span>
          <button type="button" class="icon-btn result-copy" data-i18n-title="common.results.copy" data-index="${index}" data-i18n-aria-label="common.results.copy">⧉</button>
        </div>
        <div class="row">
          <button type="button" class="result-nether-btn" data-index="${index}">${escapeText(t('flower.gotoNether'))}</button>
        </div>
        <div class="result-stats">${stats}</div>
        <div class="result-nether">${escapeText(t('flower.netherCoords', { x: nether.x, z: nether.z }))}</div>
      </article>`;
      })
      .join('');
    this.list.querySelectorAll<HTMLElement>('.result-card').forEach((card) => {
      card.addEventListener('click', (event) => {
        const target = event.target as HTMLElement;
        if (target.closest('.result-copy, .result-nether-btn')) return;
        const hit = this.flowerHits[Number(card.dataset.index)];
        if (!hit) return;
        this.setJumpCoords(hit.x, hit.z);
        this.performFlowerJump(hit);
      });
    });
    this.list.querySelectorAll<HTMLButtonElement>('.result-copy').forEach((button) => {
      button.addEventListener('click', (event) => {
        event.stopPropagation();
        const hit = this.flowerHits[Number(button.dataset.index)];
        if (!hit) return;
        void navigator.clipboard.writeText(`/tp ${hit.x} 64 ${hit.z}`);
      });
    });
    this.list.querySelectorAll<HTMLButtonElement>('.result-nether-btn').forEach((button) => {
      button.addEventListener('click', (event) => {
        event.stopPropagation();
        const hit = this.flowerHits[Number(button.dataset.index)];
        if (!hit) return;
        const nether = flowerNetherCoords(hit);
        this.setJumpCoords(nether.x, nether.z);
        this.performFlowerNetherJump(hit);
      });
    });
    applyI18n(this.list);
  }

  private renderTrial(): void {
    this.updateExportButtons();
    if (!this.trialHits.length) {
      this.list.innerHTML = `<div class="hint results-empty" data-i18n="common.results.empty"></div>`;
      applyI18n(this.list);
      return;
    }
    this.list.innerHTML = this.trialHits
      .map((hit, index) => {
        const stats = [
          `<span>${escapeText(t('trial.converted', { count: trialConverted(hit, this.trialRatio) }))}</span>`,
          `<span>${escapeText(t('trial.totalSpawners', { count: hit.spawners }))}</span>`,
          `<span>${escapeText(t('trial.fastSpawners', { count: hit.fastSpawners }))}</span>`,
          `<span>${escapeText(t('trial.slowSpawners', { count: hit.slowSpawners }))}</span>`,
          `<span>${escapeText(t('trial.structures', { count: hit.structures }))}</span>`,
        ].join('');
        return `<article class="result-card result-trial" data-index="${index}">
        <div class="result-seed">${escapeText(hit.seed)}</div>
        <div class="result-coords">
          <span>(${hit.x}, ${hit.z})</span>
          <button type="button" class="icon-btn result-copy" data-i18n-title="common.results.copy" data-index="${index}" data-i18n-aria-label="common.results.copy">⧉</button>
        </div>
        <div class="result-stats">${stats}</div>
      </article>`;
      })
      .join('');
    this.list.querySelectorAll<HTMLElement>('.result-card').forEach((card) => {
      card.addEventListener('click', (event) => {
        const target = event.target as HTMLElement;
        if (target.closest('.result-copy')) return;
        const hit = this.trialHits[Number(card.dataset.index)];
        if (!hit) return;
        this.setJumpCoords(hit.x, hit.z);
        this.performTrialJump(hit);
      });
    });
    this.list.querySelectorAll<HTMLButtonElement>('.result-copy').forEach((button) => {
      button.addEventListener('click', (event) => {
        event.stopPropagation();
        const hit = this.trialHits[Number(button.dataset.index)];
        if (!hit) return;
        void navigator.clipboard.writeText(`/tp ${hit.x} -30 ${hit.z}`);
      });
    });
    applyI18n(this.list);
  }

  private renderGeode(): void {
    this.updateExportButtons();
    if (!this.geodeHits.length) {
      this.list.innerHTML = `<div class="hint results-empty" data-i18n="common.results.empty"></div>`;
      applyI18n(this.list);
      return;
    }
    const approximate = this.geodeView.prefilter > 0;
    this.list.innerHTML = this.geodeHits
      .map((hit, index) => {
        // 卡片布局：
        //   第一行 —— 母岩上限数（含复核前旧值）+ 晶洞数
        //   第二行 —— 常见下限 / 下限 + 已复核标签（仅复核后才有）
        // 数值大小：母岩上限数 >= 常见下限 >= 下限。
        //
        // 搜索阶段已经在模拟里扣掉了要塞与矿井，所以第一行的取值本身就是
        // 母岩数的上界；复核阶段的 buddingUpper 只是再叠加了地牢/岩浆湖覆写，
        // 差值为 0~7，不再单独展示，避免出现两个"上限"。
        //
        // 常见下限把「写入无晶洞目标区块」也算成功：同批加载时成立，
        // 分批加载/回访时目标区块可能先封存，真实值会跌回下限。
        const realistic =
          hit.buddingLowerRealistic >= 0 ? hit.buddingLowerRealistic : hit.buddingLower;
        const hasExact = hit.verified && hit.buddingLower >= 0 && realistic >= 0;
        const verifiedBadge = hasExact
          ? ` <span class="badge">${escapeText(t('geode.card.verified'))}</span>`
          : '';
        const range = hasExact
          ? `<span class="result-stats-row">${escapeText(
              t('geode.card.exactRange', {
                realistic,
                lower: hit.buddingLower,
              }),
            )}${verifiedBadge}</span>`
          : '';
        const listed =
          hit.listedBudding >= 0 ? ` (${escapeText(t('geode.card.listed', { count: hit.listedBudding }))})` : '';
        const approx = approximate ? `<span>${escapeText(t('geode.card.approximate'))}</span>` : '';
        return `<article class="result-card result-geode" data-index="${index}">
        <div class="result-seed">${escapeText(hit.seed)}</div>
        <div class="result-coords">
          <span>(${hit.x}, ${hit.z})</span>
          <button type="button" class="icon-btn result-copy" data-i18n-title="common.results.copy" data-index="${index}" data-i18n-aria-label="common.results.copy">⧉</button>
        </div>
        <div class="result-stats">
          <span>${escapeText(t('geode.card.budding', { count: hit.budding }))}${escapeText(listed)}</span>
          <span>${escapeText(t('geode.card.geodes', { count: hit.geodes }))}</span>
          ${range}
          ${approx}
        </div>
      </article>`;
      })
      .join('');
    this.list.querySelectorAll<HTMLElement>('.result-card').forEach((card) => {
      card.addEventListener('click', (event) => {
        const target = event.target as HTMLElement;
        if (target.closest('.result-copy')) return;
        const hit = this.geodeHits[Number(card.dataset.index)];
        if (!hit) return;
        this.setJumpCoords(hit.x, hit.z);
        this.performGeodeJump(hit);
      });
    });
    this.list.querySelectorAll<HTMLButtonElement>('.result-copy').forEach((button) => {
      button.addEventListener('click', (event) => {
        event.stopPropagation();
        const hit = this.geodeHits[Number(button.dataset.index)];
        if (!hit) return;
        void navigator.clipboard.writeText(`/tp ${hit.x} 64 ${hit.z}`);
      });
    });
    applyI18n(this.list);
  }

  private renderMonument(): void {
    this.updateExportButtons();
    if (!this.monumentHits.length) {
      this.list.innerHTML = `<div class="hint results-empty" data-i18n="common.results.empty"></div>`;
      applyI18n(this.list);
      return;
    }
    const multi = this.monumentTab === 'MultiMonument';
    this.list.innerHTML = this.monumentHits
      .map((hit, index) => {
        const focus = monumentFocus(hit);
        const low = hit.lowEfficiency ? `<span>${escapeText(t('monument.lowEfficiency'))}</span>` : '';
        let detail: string;
        let dummies = '';
        let extra = '';
        if (!multi) {
          detail = `<span>dx=${hit.dx} dz=${hit.dz}</span>`;
        } else if (hit.mode === 1) {
          detail =
            `<span>${escapeText(crossingLabel(hit.count))}</span>` +
            `<span>${escapeText(t('monument.totalArea'))}=${hit.area}</span>`;
          dummies =
            `<div class="result-dummies">` +
            `<div>${escapeText(t('monument.dummy1'))} (${hit.x}, ${hit.z})</div>` +
            `<div>${escapeText(t('monument.dummy2'))} (${hit.x2}, ${hit.z2})</div>` +
            `</div>`;
        } else if (hit.mode === 2) {
          detail =
            `<span>${escapeText(crossingLabel(hit.count))}</span>` +
            `<span>${escapeText(t('monument.totalArea'))}=${hit.areaMax}</span>`;
          // 单门：主世界上限点 / 8（向下取整）就是下界门坐标；只展示，不参与跳转/复制。
          const gateX = Math.floor(hit.areaMaxX / 8);
          const gateZ = Math.floor(hit.areaMaxZ / 8);
          extra = `<div class="result-gate">${escapeText(t('monument.gate'))} (${gateX}, ${gateZ})</div>`;
        } else {
          detail = `<span>${escapeText(crossingLabel(hit.count))}</span><span>S=${hit.area}</span>`;
        }
        return `<article class="result-card result-monument" data-index="${index}">
        <div class="result-seed">${escapeText(hit.seed)}</div>
        <div class="result-coords">
          <span>(${focus.x}, ${focus.z})</span>
          <button type="button" class="icon-btn result-copy" data-i18n-title="common.results.copy" data-index="${index}" data-i18n-aria-label="common.results.copy">⧉</button>
        </div>
        ${dummies}
        <div class="result-stats">
          ${detail}
          ${this.monumentBiomeCheck ? `<span>${escapeText(oceanTypesLabel(hit.oceanTypes))}</span>` : ''}
          ${low}
        </div>
        ${extra}
      </article>`;
      })
      .join('');
    this.list.querySelectorAll<HTMLElement>('.result-card').forEach((card) => {
      card.addEventListener('click', (event) => {
        const target = event.target as HTMLElement;
        if (target.closest('.result-copy')) return;
        const hit = this.monumentHits[Number(card.dataset.index)];
        if (!hit) return;
        const focus = monumentFocus(hit);
        this.setJumpCoords(focus.x, focus.z);
        this.performMonumentJump(hit);
      });
    });
    this.list.querySelectorAll<HTMLButtonElement>('.result-copy').forEach((button) => {
      button.addEventListener('click', (event) => {
        event.stopPropagation();
        const hit = this.monumentHits[Number(button.dataset.index)];
        if (!hit) return;
        const focus = monumentFocus(hit);
        void navigator.clipboard.writeText(`/tp ${focus.x} 64 ${focus.z}`);
      });
    });
    applyI18n(this.list);
  }

  private renderFortress(): void {
    this.updateExportButtons();
    if (!this.fortressHits.length) {
      this.list.innerHTML = `<div class="hint results-empty" data-i18n="common.results.empty"></div>`;
      applyI18n(this.list);
      return;
    }
    const span = this.fortressTab === 'NetherFortressOverall';
    this.list.innerHTML = this.fortressHits
      .map((hit, index) => {
        const detail = span
          ? `<span>${escapeText(t('fortress.spanLabel'))} ${hit.spanX}*${hit.spanY}*${hit.spanZ}</span>` +
            `<span>${escapeText(t('fortress.areaLabel'))} ${hit.area}</span>`
          : `<span>${escapeText(crossingLabel(hit.crossings))}</span>`;
        return `<article class="result-card result-fortress" data-index="${index}">
        <div class="result-seed">${escapeText(hit.seed)}</div>
        <div class="result-coords">
          <span>(${hit.x}, ${hit.y}, ${hit.z})</span>
          <button type="button" class="icon-btn result-copy" data-i18n-title="common.results.copy" data-index="${index}" data-i18n-aria-label="common.results.copy">⧉</button>
        </div>
        <div class="result-stats">${detail}</div>
      </article>`;
      })
      .join('');
    this.list.querySelectorAll<HTMLElement>('.result-card').forEach((card) => {
      card.addEventListener('click', (event) => {
        const target = event.target as HTMLElement;
        if (target.closest('.result-copy')) return;
        const hit = this.fortressHits[Number(card.dataset.index)];
        if (!hit) return;
        this.setJumpCoords(hit.x, hit.z);
        this.performFortressJump(hit);
      });
    });
    this.list.querySelectorAll<HTMLButtonElement>('.result-copy').forEach((button) => {
      button.addEventListener('click', (event) => {
        event.stopPropagation();
        const hit = this.fortressHits[Number(button.dataset.index)];
        if (!hit) return;
        // 1.18+ NetherFortressStructure ends with moveInsideHeights(random, 48, 70);
        // span/cross hit.y is the post-shift base (normally 48), not the raw cubiomes ~64.
        void navigator.clipboard.writeText(`/tp ${hit.x} ${hit.y} ${hit.z}`);
      });
    });
    applyI18n(this.list);
  }

  private paint(): void {
    if (this.display === 'slime') {
      this.paintSlime();
      return;
    }
    if (this.display === 'noslime') {
      this.paintNoSlime();
      return;
    }
    if (this.display === 'dungeon') {
      this.paintDungeon();
      return;
    }
    if (this.display === 'witch') {
      this.renderWitch(true);
      return;
    }
    if (this.display === 'river') {
      this.renderRiver(true);
      return;
    }
    if (this.display === 'flower') {
      this.renderFlower();
      return;
    }
    if (this.display === 'trial') {
      this.renderTrial();
      return;
    }
    if (this.display === 'geode') {
      this.renderGeode();
      return;
    }
    if (this.display === 'monument') {
      this.renderMonument();
      return;
    }
    if (this.display === 'fortress') {
      this.renderFortress();
      return;
    }
    this.updateExportButtons();
    if (!this.hits.length) {
      this.list.innerHTML = `<div class="hint results-empty" data-i18n="common.results.empty"></div>`;
      applyI18n(this.list);
      return;
    }
    const showDetail = this.sourceTab !== 'LowYPitDripstoneCave';
    const full = this.lowyGeometry(this.sourceTab).fullArea;
    this.list.innerHTML = this.hits
      .map((hit, index) => {
        const stats = showDetail
          ? `<div class="result-stats">
            <span>${hit.total}/${full} (${hit.ratio.toFixed(2)}%)</span>
            <span>${escapeText(t('dripstonecave.caveLabel'))} ${hit.cave}</span>
            <span>${escapeText(t('dripstonecave.riverLabel'))} ${hit.river}</span>
          </div>`
          : `<div class="result-stats"><span>${hit.total}/${full} (${hit.ratio.toFixed(2)}%)</span></div>`;
        return `<article class="result-card" data-index="${index}">
        <div class="result-seed">${escapeText(hit.seed)}</div>
        <div class="result-coords">
          <span>(${hit.x}, ${hit.z})</span>
          <button type="button" class="icon-btn result-copy" data-i18n-title="common.results.copy" data-index="${index}" data-i18n-aria-label="common.results.copy">⧉</button>
        </div>
        ${stats}
      </article>`;
      })
      .join('');
    this.list.querySelectorAll<HTMLElement>('.result-card').forEach((card) => {
      card.addEventListener('click', (event) => {
        const target = event.target as HTMLElement;
        if (target.closest('.result-copy')) return;
        const hit = this.hits[Number(card.dataset.index)];
        if (!hit) return;
        this.setJumpCoords(hit.x, hit.z);
        this.performJump(hit.x, hit.z, hit.seed, true);
      });
    });
    this.list.querySelectorAll<HTMLButtonElement>('.result-copy').forEach((button) => {
      button.addEventListener('click', (event) => {
        event.stopPropagation();
        const hit = this.hits[Number(button.dataset.index)];
        if (!hit) return;
        const tpY = this.lowyGeometry(this.sourceTab).afkY;
        void navigator.clipboard.writeText(`/tp ${hit.x} ${tpY} ${hit.z}`);
      });
    });
    applyI18n(this.list);
  }

  private paintSlime(): void {
    this.exportSeedsBtn.disabled = this.slimeHits.length === 0;
    this.exportAllBtn.disabled = this.slimeHits.length === 0;
    if (!this.slimeHits.length) {
      this.list.innerHTML = `<div class="hint results-empty" data-i18n="common.results.empty"></div>`;
      applyI18n(this.list);
      return;
    }
    this.list.innerHTML = this.slimeHits
      .map((hit, index) => {
        const equivalent = this.slimeConvert
          ? `<span>${escapeText(t('slime.equivalentArea'))} ${formatArea(hit.areaEquiv)}</span>`
          : '';
        return `<article class="result-card result-slime" data-index="${index}">
        <div class="result-seed">${escapeText(hit.seed)}</div>
        <div class="result-coords">
          <span>(${hit.x}, ${hit.z})</span>
          <button type="button" class="icon-btn result-copy" data-i18n-title="common.results.copy" data-index="${index}" data-i18n-aria-label="common.results.copy">⧉</button>
        </div>
        <div class="result-stats">
          ${equivalent}
          <span>${escapeText(t('slime.generatedArea'))} ${hit.area}</span>
          <span>${escapeText(t('slime.chunks'))} ${hit.chunks}</span>
        </div>
      </article>`;
      })
      .join('');
    this.list.querySelectorAll<HTMLElement>('.result-card').forEach((card) => {
      card.addEventListener('click', (event) => {
        const target = event.target as HTMLElement;
        if (target.closest('.result-copy')) return;
        const hit = this.slimeHits[Number(card.dataset.index)];
        if (!hit) return;
        this.setJumpCoords(hit.x, hit.z);
        this.performSlimeJump(hit);
      });
    });
    this.list.querySelectorAll<HTMLButtonElement>('.result-copy').forEach((button) => {
      button.addEventListener('click', (event) => {
        event.stopPropagation();
        const hit = this.slimeHits[Number(button.dataset.index)];
        if (!hit) return;
        void navigator.clipboard.writeText(`/tp ${hit.x} -64 ${hit.z}`);
      });
    });
    applyI18n(this.list);
  }

  private paintNoSlime(): void {
    this.exportSeedsBtn.disabled = this.noslimeHits.length === 0;
    this.exportAllBtn.disabled = this.noslimeHits.length === 0;
    if (!this.noslimeHits.length) {
      this.list.innerHTML = `<div class="hint results-empty" data-i18n="common.results.empty"></div>`;
      applyI18n(this.list);
      return;
    }
    this.list.innerHTML = this.noslimeHits
      .map(
        (hit, index) => `<article class="result-card" data-index="${index}">
        <div class="result-seed">${escapeText(hit.seed)}</div>
        <div class="result-coords">
          <span>(${hit.x}, ${hit.z})</span>
          <button type="button" class="icon-btn result-copy" data-i18n-title="common.results.copy" data-index="${index}" data-i18n-aria-label="common.results.copy">⧉</button>
        </div>
        <div class="result-stats">
          <span>${escapeText(t('noslime.area'))} ${hit.area}</span>
          <span>${escapeText(t('noslime.slime'))} ${hit.slime}</span>
          <span>${escapeText(t('noslime.chunks'))} ${hit.chunks}</span>
          ${
            hit.avoidX || hit.avoidY
              ? `<span>${escapeText(t('noslime.unsuitableBiomeArea'))} ${hit.avoidX + hit.avoidY}</span>`
              : ''
          }
        </div>
      </article>`,
      )
      .join('');
    this.list.querySelectorAll<HTMLElement>('.result-card').forEach((card) => {
      card.addEventListener('click', (event) => {
        if ((event.target as HTMLElement).closest('.result-copy')) return;
        const hit = this.noslimeHits[Number(card.dataset.index)];
        if (!hit) return;
        this.setJumpCoords(hit.x, hit.z);
        this.performNoSlimeJump(hit);
      });
    });
    this.list.querySelectorAll<HTMLButtonElement>('.result-copy').forEach((button) => {
      button.addEventListener('click', (event) => {
        event.stopPropagation();
        const hit = this.noslimeHits[Number(button.dataset.index)];
        if (!hit) return;
        void navigator.clipboard.writeText(`/tp ${hit.x} -64 ${hit.z}`);
      });
    });
    applyI18n(this.list);
  }

  private paintDungeon(): void {
    this.exportSeedsBtn.disabled = this.dungeonHits.length === 0;
    this.exportAllBtn.disabled = this.dungeonHits.length === 0;
    if (!this.dungeonHits.length) {
      this.list.innerHTML = `<div class="hint results-empty" data-i18n="common.results.empty"></div>`;
      applyI18n(this.list);
      return;
    }
    this.list.innerHTML = this.dungeonHits
      .map((hit, index) => {
        const mob = t(`dungeon.mob.${DUNGEON_MOB[hit.mob] ?? 'zombie'}`);
        const extra = hit.cluster
          ? `<span>${escapeText(t('dungeon.links'))} ${hit.links}</span>`
          : `<span>${escapeText(mob)}</span>`;
        return `<article class="result-card" data-index="${index}">
        <div class="result-seed">${escapeText(hit.seed)}</div>
        <div class="result-coords">
          <span>(${hit.x}, ${hit.y}, ${hit.z})</span>
          <button type="button" class="icon-btn result-copy" data-i18n-title="common.results.copy" data-index="${index}" data-i18n-aria-label="common.results.copy">⧉</button>
        </div>
        <div class="result-stats">${extra}</div>
      </article>`;
      })
      .join('');
    this.list.querySelectorAll<HTMLElement>('.result-card').forEach((card) => {
      card.addEventListener('click', (event) => {
        if ((event.target as HTMLElement).closest('.result-copy')) return;
        const hit = this.dungeonHits[Number(card.dataset.index)];
        if (!hit) return;
        this.setJumpCoords(hit.x, hit.z);
        this.performDungeonJump(hit);
      });
    });
    this.list.querySelectorAll<HTMLButtonElement>('.result-copy').forEach((button) => {
      button.addEventListener('click', (event) => {
        event.stopPropagation();
        const hit = this.dungeonHits[Number(button.dataset.index)];
        if (!hit) return;
        void navigator.clipboard.writeText(`/tp ${hit.x} ${hit.y} ${hit.z}`);
      });
    });
    applyI18n(this.list);
  }

  private performNoSlimeJump(hit: NoSlimeHit): void {
    this.spawnCheck.checked = true;
    const jumpY = this.noslimeBiomeYProvider?.() ?? -63;
    const range =
      this.noslimeRangeConfig ??
      this.noslimeRangeProvider?.() ?? {
        square: false,
        outer: 128,
        exclude24: true,
      };
    const outer = Math.max(1, Math.floor(range.outer) || 128);
    const jump = () => {
      this.map.clearSpawnCircles();
      if (range.square) {
        this.map.jumpTo({
          x: hit.x,
          z: hit.z,
          seed: hit.seed,
          y: jumpY,
          dimension: 0,
          mcVersion: noslimeMapVersion(this.noslimeVersion, this.map.getVersionName()),
          slimeChunks: true,
          spawnCircles: true,
          spawnShape: 'square',
          spawnOuter: outer,
          spawnRadii: range.exclude24 ? [24] : undefined,
        });
        return;
      }
      this.map.jumpTo({
        x: hit.x,
        z: hit.z,
        seed: hit.seed,
        y: jumpY,
        dimension: 0,
        mcVersion: noslimeMapVersion(this.noslimeVersion, this.map.getVersionName()),
        slimeChunks: true,
        spawnCircles: true,
        spawnShape: 'circle',
        spawnRadii: range.exclude24 ? [24, outer] : [outer],
      });
    };
    requestAnimationFrame(jump);
  }

  private performDungeonJump(hit: DungeonHit): void {
    this.spawnCheck.checked = false;
    const markers = hit.cluster
      ? hit.spawners.map((spawner) => ({
          x: spawner.x,
          y: spawner.y,
          z: spawner.z,
          mob: spawner.mob,
          source: spawner.source,
        }))
      : [{ x: hit.x, y: hit.y, z: hit.z, mob: hit.mob, source: hit.source }];
    const jump = () => {
      this.map.clearSpawnCircles();
      this.map.jumpTo({
        x: hit.x,
        z: hit.z,
        seed: hit.seed,
        // Keep the map sample Y; only force overworld when not already there.
        ...(this.map.getDim() !== 0 ? { dimension: 0 } : {}),
        mcVersion: dungeonMapVersion(this.dungeonVersion, this.map.getVersionName()),
        spawnCircles: false,
      });
      // Temporary overlay for this result only (never all search hits).
      this.map.setDungeonMarkers(markers);
    };
    requestAnimationFrame(jump);
  }

  /**
   * 女巫小屋结果：默认按内核实际扫描顺序增量 append（不整表重绘），
   * 只有排序模式或清空/切 Tab 时才整表重画。
   */
  private renderWitch(full: boolean, from = 0): void {
    this.updateExportButtons();
    if (!this.witchHits.length) {
      this.list.innerHTML = `<div class="hint results-empty" data-i18n="common.results.empty"></div>`;
      applyI18n(this.list);
      return;
    }
    if (full || from === 0 || !this.list.querySelector('.result-card')) {
      this.list.innerHTML = this.witchHits.map((hit, index) => witchCard(hit, index)).join('');
      this.bindWitchCards(0);
    } else {
      this.list.insertAdjacentHTML(
        'beforeend',
        this.witchHits
          .slice(from)
          .map((hit, offset) => witchCard(hit, from + offset))
          .join(''),
      );
      this.bindWitchCards(from);
    }
    applyI18n(this.list);
  }

  private bindWitchCards(from: number): void {
    this.list.querySelectorAll<HTMLElement>('.result-card').forEach((card) => {
      const index = Number(card.dataset.index);
      if (!(index >= from) || card.dataset.bound === '1') return;
      card.dataset.bound = '1';
      card.addEventListener('click', (event) => {
        const target = event.target as HTMLElement;
        if (target.closest('.result-copy')) return;
        const hit = this.witchHits[index];
        if (!hit) return;
        this.setJumpCoords(hit.x, hit.z);
        this.performWitchJump(hit);
      });
      card.querySelector<HTMLButtonElement>('.result-copy')?.addEventListener('click', (event) => {
        event.stopPropagation();
        const hit = this.witchHits[index];
        if (!hit) return;
        void navigator.clipboard.writeText(`/tp ${hit.x} ${hit.y} ${hit.z}`);
      });
    });
  }

  private renderRiver(full: boolean, from = 0): void {
    this.updateExportButtons();
    if (!this.riverHits.length) {
      this.list.innerHTML = `<div class="hint results-empty" data-i18n="common.results.empty"></div>`;
      applyI18n(this.list);
      return;
    }
    if (full || from === 0 || !this.list.querySelector('.result-card')) {
      this.list.innerHTML = this.riverHits
        .map((hit, index) => riverCard(hit, index, this.riverFullArea, this.riverPureRiver, this.riverConversion))
        .join('');
      this.bindRiverCards(0);
    } else {
      this.list.insertAdjacentHTML(
        'beforeend',
        this.riverHits
          .slice(from)
          .map((hit, offset) =>
            riverCard(hit, from + offset, this.riverFullArea, this.riverPureRiver, this.riverConversion),
          )
          .join(''),
      );
      this.bindRiverCards(from);
    }
    applyI18n(this.list);
  }

  private bindRiverCards(from: number): void {
    this.list.querySelectorAll<HTMLElement>('.result-card').forEach((card) => {
      const index = Number(card.dataset.index);
      if (!(index >= from) || card.dataset.bound === '1') return;
      card.dataset.bound = '1';
      card.addEventListener('click', (event) => {
        const target = event.target as HTMLElement;
        if (target.closest('.result-copy')) return;
        const hit = this.riverHits[index];
        if (!hit) return;
        this.setJumpCoords(hit.x, hit.z);
        this.performRiverJump(hit);
      });
      card.querySelector<HTMLButtonElement>('.result-copy')?.addEventListener('click', (event) => {
        event.stopPropagation();
        const hit = this.riverHits[index];
        if (!hit) return;
        void navigator.clipboard.writeText(`/tp ${hit.x} 64 ${hit.z}`);
      });
    });
  }

  private exportAll(): void {
    if (this.display === 'witch') {
      this.saveGrouped(
        this.witchHits,
        'witch-results.txt',
        (hit) => `/tp ${hit.x} ${hit.y} ${hit.z} dist=${distance(hit.x, hit.z)}`,
      );
      return;
    }
    if (this.display === 'river') {
      this.saveGrouped(
        this.riverHits,
        'river-results.txt',
        // 传送 Y 用实际挂机Y（sampleY），不再是固定 64。
        (hit) =>
          `/tp ${hit.x} ${hit.sampleY} ${hit.z} score=${hit.score} river=${hit.river} cave=${hit.cave} dist=${distance(hit.x, hit.z)}`,
      );
      return;
    }
    if (this.display === 'slime') {
      this.saveGrouped(
        this.slimeHits,
        'slime-results.txt',
        (hit) =>
          `/tp ${hit.x} -64 ${hit.z} equiv=${formatArea(hit.areaEquiv)} area=${hit.area} chunks=${hit.chunks} dist=${distance(hit.x, hit.z)}`,
      );
      return;
    }
    if (this.display === 'noslime') {
      this.saveGrouped(
        this.noslimeHits,
        'noslime-results.txt',
        (hit) =>
          `/tp ${hit.x} -64 ${hit.z} area=${hit.area} slime=${hit.slime} chunks=${hit.chunks} dist=${distance(hit.x, hit.z)}`,
      );
      return;
    }
    if (this.display === 'dungeon') {
      this.saveGrouped(
        this.dungeonHits,
        'dungeon-results.txt',
        (hit) =>
          hit.cluster
            ? `/tp ${hit.x} ${hit.y} ${hit.z} links=${hit.links} dist=${distance(hit.x, hit.z)}`
            : `/tp ${hit.x} ${hit.y} ${hit.z} mob=${DUNGEON_MOB[hit.mob] ?? hit.mob}`,
      );
      return;
    }
    if (this.display === 'monument') {
      const multi = this.monumentTab === 'MultiMonument';
      this.saveGrouped(this.monumentHits, 'monument-results.txt', (hit) => {
        const focus = monumentFocus(hit);
        if (!multi) {
          const low = hit.lowEfficiency ? ' low' : '';
          const ocean = this.monumentBiomeCheck ? ` ${oceanTypesLabel(hit.oceanTypes)}` : '';
          return (
            `/tp ${focus.x} 50 ${focus.z} dx=${hit.dx} dz=${hit.dz} dist=${distance(focus.x, focus.z)}` +
            `${ocean}${low}`
          );
        }
        const area = hit.mode === 2 ? hit.areaMax : hit.area;
        const parts = [
          `/tp ${focus.x} 50 ${focus.z}`,
          crossingLabel(hit.count),
          `S=${area}`,
          `singleArea=${hit.singleArea}`,
          `single=${hit.singleX} ${hit.singleZ}`,
          `d1=${hit.x} ${hit.z}`,
        ];
        if (hit.mode === 1) parts.push(`d2=${hit.x2} ${hit.z2}`, `dual=${hit.area}`);
        parts.push(`upper=${hit.areaMax}`);
        if (hit.mode === 2) {
          // 单门导出附带下界侧地狱门坐标（主世界 / 8 向下取整），与结果卡一致。
          parts.push(`gate=${Math.floor(hit.areaMaxX / 8)} ${Math.floor(hit.areaMaxZ / 8)}`);
        }
        parts.push(`dist=${distance(focus.x, focus.z)}`);
        if (this.monumentBiomeCheck) parts.push(oceanTypesLabel(hit.oceanTypes));
        if (hit.lowEfficiency) parts.push('low');
        return parts.join(' ');
      });
      return;
    }
    if (this.display === 'fortress') {
      const span = this.fortressTab === 'NetherFortressOverall';
      this.saveGrouped(this.fortressHits, 'fortress-results.txt', (hit) => {
        if (span) {
          return `/tp ${hit.x} ${hit.y} ${hit.z} span=${hit.spanX}*${hit.spanY}*${hit.spanZ} area=${hit.area} dist=${distance(hit.x, hit.z)}`;
        }
        return `/tp ${hit.x} ${hit.y} ${hit.z} ${crossingLabel(hit.crossings)} dist=${distance(hit.x, hit.z)}`;
      });
      return;
    }
    if (this.display === 'flower') {
      this.saveGrouped(this.flowerHits, 'flower-results.txt', (hit) => flowerLine(hit, this.flowerVersion));
      return;
    }
    if (this.display === 'trial') {
      this.saveGrouped(this.trialHits, 'trial-results.txt', (hit) => trialLine(hit, this.trialRatio));
      return;
    }
    if (this.display === 'geode') {
      this.saveGrouped(this.geodeHits, this.geodeFileName(this.geodeHits), (hit) => geodeLine(hit, this.geodeView));
      return;
    }
    const showDetail = this.sourceTab !== 'LowYPitDripstoneCave';
    const model = (this.sourceTab && this.lowyModels[this.sourceTab]) || 'drowned-weighted-shell-b/13/afk-39';
    const tpY = this.lowyGeometry(this.sourceTab).afkY;
    this.saveGrouped(
      this.hits,
      'results.txt',
      (hit) => {
        const detail = showDetail ? ` area=${hit.total} cave=${hit.cave} river=${hit.river}` : ` area=${hit.total}`;
        return `/tp ${hit.x} ${tpY} ${hit.z}${detail} dist=${distance(hit.x, hit.z)}`;
      },
      `# model=${model}`,
    );
  }

  private saveText(fileName: string, text: string): void {
    void window.aio.saveFile(fileName, text).then((ok) => {
      if (!ok) showNotice(t('common.error.save-failed'));
    });
  }

  private saveGrouped<T extends { seed: string }>(
    hits: T[],
    fileName: string,
    line: (hit: T) => string,
    header?: string,
  ): void {
    const prefix = header ? `${header}\n` : '';
    if (this.listMode) {
      const groups = groupBySeed(hits);
      const text = groups.map((group) => `${group.seed}\n${group.hits.map(line).join('\n')}`).join('\n\n');
      this.saveText(fileName, prefix + text);
      return;
    }
    this.saveText(fileName, prefix + hits.map(line).join('\n'));
  }

  private geodeFileName(hits: GeodeHit[]): string {
    const view = this.geodeView;
    const range = `x${view.minX}..${view.maxX}_z${view.minZ}..${view.maxZ}`;
    const approx = view.prefilter > 0 ? '1' : '0';
    const seed = view.listMode ? `seeds-${new Set(hits.map((hit) => hit.seed)).size}` : `seed-${hits[0]?.seed ?? '0'}`;
    return `geode_${seed}_ver-${view.version}_${range}_approx-${approx}_${exportStamp()}.txt`;
  }

  private exportSeeds(): void {
    const seedSource =
      this.display === 'slime'
        ? this.slimeHits
        : this.display === 'noslime'
          ? this.noslimeHits
          : this.display === 'dungeon'
            ? this.dungeonHits
            : this.display === 'witch'
              ? this.witchHits
              : this.display === 'river'
                ? this.riverHits
                : this.display === 'flower'
                  ? this.flowerHits
                  : this.display === 'trial'
                    ? this.trialHits
                    : this.display === 'geode'
                      ? this.geodeHits
                      : this.display === 'monument'
                        ? this.monumentHits
                        : this.display === 'fortress'
                          ? this.fortressHits
                          : this.hits;
    const seeds = [...new Set(seedSource.map((hit) => hit.seed))];
    this.saveText('seeds.txt', seeds.join('\n'));
  }
}

function distance(x: number, z: number): number {
  return Math.round(Math.hypot(x, z));
}

function oceanTypesLabel(mask: number): string {
  const order = [
    { bit: 0x02, key: 'cold' },
    { bit: 0x01, key: 'frozen' },
    { bit: 0x04, key: 'normal' },
    { bit: 0x08, key: 'lukewarm' },
    { bit: 0x10, key: 'warm' },
  ];
  const names = order.filter((item) => (mask & item.bit) !== 0).map((item) => t(`monument.ocean.${item.key}`));
  const types = names.length ? names.join(t('monument.oceanSeparator')) : t('monument.ocean.others');
  return t('monument.oceanTypes', { types });
}

/** 2/3/4 → 二联/三联/四联（英文 Double/Triple/Quadruple）。 */
function crossingLabel(count: number): string {
  const key = `common.crossing.${count}`;
  const text = t(key);
  return text === key ? String(count) : text;
}

function groupBySeed<T extends { seed: string }>(hits: T[]): Array<{ seed: string; hits: T[] }> {
  const groups = new Map<string, T[]>();
  for (const hit of hits) {
    const list = groups.get(hit.seed);
    if (list) list.push(hit);
    else groups.set(hit.seed, [hit]);
  }
  return [...groups.entries()].map(([seed, items]) => ({ seed, hits: items }));
}

function formatArea(value: number): string {
  const rounded = Math.round(value * 10) / 10;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
}

function flowerSide(hit: FlowerHit): string {
  return hit.sideX === hit.sideZ ? String(hit.sideX) : `${hit.sideX}x${hit.sideZ}`;
}

/** 主世界坐标 → 地狱坐标（方块坐标按 1:8 向下取整）。 */
function flowerNetherCoords(hit: FlowerHit): { x: number; z: number } {
  return { x: Math.floor(hit.x / 8), z: Math.floor(hit.z / 8) };
}

function flowerBonusText(bonus: string): string {
  const labels: string[] = [];
  if (bonus.includes('wildflowers')) labels.push(t('flower.bonusWildflowers'));
  if (bonus.includes('pink_petals')) labels.push(t('flower.bonusCherry'));
  if (!labels.length) return '';
  return `<span>${escapeText(t('flower.bonus'))} ${labels.map((label) => escapeText(label)).join('/')}</span>`;
}

function flowerLine(hit: FlowerHit, tier: FlowerVersionTier): string {
  let line = `/tp ${hit.x} 64 ${hit.z} side=${flowerSide(hit)} flowerArea=${hit.flowerArea}`;
  if (tier !== 'legacy') line += ` paleArea=${hit.paleArea}`;
  line += ` swampArea=${hit.swampArea} nether=${hit.nether}`;
  if (hit.bonus) line += ` bonus=${hit.bonus}`;
  return line;
}

/** Card and export share the same 2-decimal conversion value. */
function trialConverted(hit: TrialHit, ratio: number): string {
  return (hit.fastSpawners + hit.slowSpawners * ratio).toFixed(2);
}

/** Export keeps the engine's display height (-30); the card itself never shows Y. */
function trialLine(hit: TrialHit, ratio: number): string {
  return (
    `/tp ${hit.x} -30 ${hit.z} converted=${trialConverted(hit, ratio)}` +
    ` total=${hit.spawners} fast=${hit.fastSpawners} slow=${hit.slowSpawners} count=${hit.structures}`
  );
}

/** 紫水晶导出：距离以矩形中点为准；不写版本/模型/复核元数据，也不加 verify 标记。 */
function geodeLine(hit: GeodeHit, view: GeodeView): string {
  const centerX = Math.trunc((view.minX + view.maxX) / 2);
  const centerZ = Math.trunc((view.minZ + view.maxZ) / 2);
  const distance = Math.round(Math.hypot(hit.x - centerX, hit.z - centerZ));
  return `/tp ${hit.x} 64 ${hit.z} budding=${hit.budding} geodes=${hit.geodes} dist=${distance}`;
}

function exportStamp(): string {
  const date = new Date();
  const pad = (value: number) => String(value).padStart(2, '0');
  return (
    `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}` +
    `-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`
  );
}

function witchCard(hit: WitchHit, index: number): string {
  return `<article class="result-card result-witch" data-index="${index}">
    <div class="result-seed">${escapeText(hit.seed)}</div>
    <div class="result-coords">
      <span>(${hit.x}, ${hit.z})</span>
      <button type="button" class="icon-btn result-copy" data-i18n-title="common.results.copy" data-index="${index}" data-i18n-aria-label="common.results.copy">⧉</button>
    </div>
    <div class="result-stats">
      <span>${escapeText(t('lowyswamphut.yLabel'))} ${hit.y}</span>
    </div>
  </article>`;
}

/**
 * 河流结果卡。
 *
 * fullArea 是引擎下发的当前分母（按挂机Y±24 裁剪后的球壳层均格数），
 * 不再使用硬编码的 RIVER_FULL_RING —— 不同 Y 窗口的分母并不相同。
 * 等效总分可能超过分母（>100%），属预期。
 *
 * 展示项（顺序即卡片上的顺序）：
 *   第一行等效面积（见下）/ 另一个等效面积 / 河流面积 / 溶洞面积
 *
 * 口径（宿主已按"区域内格数 ÷ 统计层数"换算成层均面积）：
 *   河流面积     = 河流群系格数 ÷ 层数（不折算）
 *   溶洞面积     = 溶洞群系格数 ÷ 层数（不折算）
 *   等效河流面积 = 河流面积 + 溶洞面积 / 折算系数
 *   等效溶洞面积 = 溶洞面积 + 折算系数 × 河流面积
 *
 * 第一行按搜索模式切换（两种模式的"总面积"口径不同）：
 *   纯河流模式 → 等效河流面积（= 河流 + 溶洞/系数）
 *   溶洞模式   → 等效溶洞面积（= 溶洞 + 系数×河流），与溶洞搜索的计分同量纲
 *
 * 分数行与第一行保持同口径：纯河流模式用引擎 score（等效河流口径），
 * 溶洞模式用等效溶洞面积（引擎 score 恒为等效河流口径，直接用会偏大）。
 *
 * 等效面积与河流面积始终输出。纯溶洞面积仅在 hasCave 时输出：
 * 宿主约定最低 Y ≤ 57 且挂机 Y ≤ 80；否则隐藏纯溶洞，仍保留等效溶洞面积。
 */
function riverCard(hit: RiverHit, index: number, fullArea: number, pureRiver: boolean, conversion: number): string {
  const denom = fullArea > 0 ? fullArea : RIVER_FULL_RING;
  // 四项都用层均口径重算，避免依赖宿主四舍五入后的中间值。
  const conv = conversion > 0 ? conversion : 4880 / 7011;
  const rawRiver = hit.rawRiver ?? hit.river;
  const rawCave = Math.round(hit.rawCave ?? 0);
  const eqRiver = Math.round(rawRiver + rawCave / conv);
  const eqCave = Math.round(rawCave + conv * rawRiver);
  // 第一行：溶洞模式看等效溶洞，河流模式看等效河流。
  const firstLabel = pureRiver ? t('river.equivRiverArea') : t('river.equivCaveArea');
  const firstValue = pureRiver ? eqRiver : eqCave;
  const secondLabel = pureRiver ? t('river.equivCaveArea') : t('river.equivRiverArea');
  const secondValue = pureRiver ? eqCave : eqRiver;
  /* 分数行必须与第一行同口径：
   * 引擎的 hit.score 恒为"等效河流面积"口径（= 河流 + 溶洞/系数），
   * 溶洞模式直接显示它会让分数偏高（溶洞被 1/0.696 放大）而与下面的等效溶洞面积对不上。
   * 因此溶洞模式的分数行改用等效溶洞面积作为分子。
   * 分母不用换算：fullArea 是"层均球壳格数"，本身不含折算，
   * 两种口径下"满值"都是这一个数（等效值可能超过它，>100% 属预期）。 */
  const scoreValue = pureRiver ? hit.score : eqCave;
  const scoreDenom = denom;
  const pct = ((scoreValue / (scoreDenom > 0 ? scoreDenom : RIVER_FULL_RING)) * 100).toFixed(2);
  const showRawCave = hit.hasCave !== false;
  const rawCaveLine = showRawCave
    ? `<span>${escapeText(t('river.caveRawArea'))} ${rawCave}</span>`
    : '';
  return `<article class="result-card result-river" data-index="${index}">
    <div class="result-seed">${escapeText(hit.seed)}</div>
    <div class="result-coords">
      <span>(${hit.x}, ${hit.z})</span>
      <button type="button" class="icon-btn result-copy" data-i18n-title="common.results.copy" data-index="${index}" data-i18n-aria-label="common.results.copy">⧉</button>
    </div>
    <div class="result-stats">
      <span class="result-score">${scoreValue}/${scoreDenom} (${pct}%)</span>
      <span>${escapeText(firstLabel)} ${firstValue}</span>
      <span>${escapeText(secondLabel)} ${secondValue}</span>
      <span>${escapeText(t('river.riverRawArea'))} ${rawRiver}</span>
      ${rawCaveLine}
    </div>
  </article>`;
}

/** 到原点的水平距离平方，和“按距离排序”同一口径。 */
function witchDist2(hit: WitchHit): number {
  return hit.x * hit.x + hit.z * hit.z;
}

/**
 * 点击排序按钮时只重排当前结果。
 * 按高度：y 升序，同高度再按距离升序。
 * 按距离：距离升序，同距离再按 y 升序。
 */
function sortWitchHits(hits: WitchHit[], mode: WitchSortMode): WitchHit[] {
  const sorted = [...hits];
  sorted.sort((a, b) => {
    const dy = a.y - b.y;
    const da = witchDist2(a);
    const db = witchDist2(b);
    if (mode === 'distance') {
      if (da !== db) return da < db ? -1 : 1;
      return dy;
    }
    if (dy !== 0) return dy;
    if (da !== db) return da < db ? -1 : 1;
    return 0;
  });
  return sorted;
}

/** Squared 3D distance to world origin (matches multi `origin_distance`). */
function dungeonOriginDist2(hit: DungeonHit): number {
  return hit.x * hit.x + hit.y * hit.y + hit.z * hit.z;
}

/**
 * Single: distance-to-origin ascending.
 * Multi: links descending, then distance-to-origin ascending.
 */
function sortDungeonHits(hits: DungeonHit[], cluster: boolean): DungeonHit[] {
  const sorted = [...hits];
  if (cluster) {
    sorted.sort((a, b) => {
      if (a.links !== b.links) return b.links - a.links;
      const da = dungeonOriginDist2(a);
      const db = dungeonOriginDist2(b);
      if (da !== db) return da - db;
      if (a.x !== b.x) return a.x - b.x;
      if (a.z !== b.z) return a.z - b.z;
      return a.y - b.y;
    });
  } else {
    sorted.sort((a, b) => {
      const da = dungeonOriginDist2(a);
      const db = dungeonOriginDist2(b);
      if (da !== db) return da - db;
      if (a.x !== b.x) return a.x - b.x;
      if (a.z !== b.z) return a.z - b.z;
      return a.y - b.y;
    });
  }
  return sorted;
}
