import { showNotice } from './dialog';
import { gpuRendererName } from './gpu';
import { applyI18n, t } from './i18n';
import { call, type GeodeStatus, type McVersion } from './native';
import { escapeAttr, formatDuration, messageOf, applyRunLock, RunTimer, applyForm, captureForm, paintProgressCard, initProgressCard } from './panel-utils';
import type { ResultsColumn } from './results';
import { isOtherSearcherRunning } from './run-lock';
import { pickSeedListFile } from './search-seeds';
import { geodeEngineFromMap, geodeJumpMc } from './version-tiers';

type SeedMode = 'single' | 'list';

/** Snapshot of the parameters a finished/cleared result set was produced with. */
export interface GeodeView {
  version: string;
  /** 该引擎档位跳图时使用的地图版本（可能是 1.19 这类基版本）。 */
  mapVersion: string;
  listMode: boolean;
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  prefilter: number;
  verifyTop: number;
  /** 开始搜索时的模距，用于跳图活动范围框选。 */
  simulationDistance: number;
  /** 1.21.5+ 使用模拟距离方形；更早版本使用 tick 半径圆形。 */
  modernActivity: boolean;
}

const DEFAULT_SIDE = 32768;
const DEFAULT_MIN = -16384;
const DEFAULT_MAX = 16383;
const DEFAULT_TICK_RADIUS = 128;
const DEFAULT_SIMULATION_DISTANCE = 10;
const MAX_THREADS = 64;
const MAX_SIDE = 60000001;
const WORLD_MIN = -30000000;
const WORLD_MAX = 30000000;
const MIN_GEODES = 1;
const MIN_SIMULATION_DISTANCE = 2;
const MAX_SIMULATION_DISTANCE = 16;
/** 精确复核条数范围。 */
const MIN_EXACT_TOP = 1;
const MAX_EXACT_TOP = 500;
/** 填写框默认值。 */
const DEFAULT_EXACT_TOP = 20;
const LARGE_RANGE_HALF = 32768;

/** 每个引擎档位只显示一行；标签里的地图版本用于结果跳图。 */
const VERSION_GROUPS = [
  { engine: '26.4', map: '26.4', label: '26.4+' },
  { engine: '26.3', map: '26.3', label: '26.3' },
  { engine: '26.2', map: '26.2', label: '1.21.9~26.2' },
  { engine: '1.21.6', map: '1.21.6', label: '1.21.5~1.21.8' },
  { engine: '1.21.4', map: '1.21.4', label: '1.21.2~1.21.4' },
  { engine: '1.21.1', map: '1.21.1', label: '1.21~1.21.1' },
  { engine: '1.20.6', map: '1.20', label: '1.19.4~1.20.6' },
  { engine: '1.19.2', map: '1.19.2', label: '1.19~1.19.3' },
  { engine: '1.18.2', map: '1.18', label: '1.18.2' },
  { engine: '1.18.1', map: '1.18', label: '1.18~1.18.1' },
] as const;

function numericVersion(name: string): [number, number, number] {
  const parts = name.split('.').map((part) => Number(part));
  return [parts[0] ?? 0, parts[1] ?? 0, parts[2] ?? 0];
}

function versionGroup(engine: string): (typeof VERSION_GROUPS)[number] | undefined {
  return VERSION_GROUPS.find((group) => group.engine === engine);
}

/** Jump target for a geode result; undefined keeps the current map version. */
export function geodeMapVersion(engine: string, mapTarget: string, current: string): string | undefined {
  return geodeJumpMc(engine, current, mapTarget);
}

/** 1.21.5 起活动规则改为“玩家区块 + 模拟距离方形”。 */
function isModernVersion(name: string): boolean {
  const [major, minor, patch] = numericVersion(name);
  if (major >= 26) return true;
  return major === 1 && (minor > 21 || (minor === 21 && patch >= 5));
}

function autoBudgetFor(width: number, height: number): number {
  // 按圆直径 / 正方形等效区域边长分档；矩形取 sqrt(width*height)。
  const side = Math.sqrt(Math.max(1, width) * Math.max(1, height));
  if (side <= 32768) return 0;
  if (side <= 131072) return 20000;
  if (side <= 1000001) return 100000;
  if (side <= 2000001) return 200000;
  if (side <= 10000001) return 500000;
  if (side <= 20000001) return 750000;
  return 1000000;
}

function clampInt(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, Math.trunc(value)));
}

function isWorldBounds(minX: number, maxX: number, minZ: number, maxZ: number): boolean {
  return minX <= WORLD_MIN && maxX >= WORLD_MAX && minZ <= WORLD_MIN && maxZ >= WORLD_MAX;
}

export class GeodePanel {
  readonly root: HTMLElement;
  private footer!: HTMLElement;
  private seedModeSelect!: HTMLSelectElement;
  private version!: HTMLSelectElement;
  private threads!: HTMLInputElement;
  private activity!: HTMLElement;
  private simulationDistance!: HTMLInputElement;
  /** “区块数：N×N”提示，N = 2×模拟距离+1，随模距输入更新。 */
  private chunkCount!: HTMLElement;
  private minXInput!: HTMLInputElement;
  private maxXInput!: HTMLInputElement;
  private minZInput!: HTMLInputElement;
  private maxZInput!: HTMLInputElement;
  private square!: HTMLInputElement;
  private side!: HTMLInputElement;
  private minGeodes!: HTMLInputElement;
  private minBudding!: HTMLInputElement;
  /** Opt-in GPU coarse scan; unchecked by default, so the engine stays on CPU. */
  private allowGpu!: HTMLInputElement;
  /** 勾选后对前 N 名执行精确复核；默认不勾选。 */
  private exactVerify!: HTMLInputElement;
  private exactTop!: HTMLInputElement;
  /** Whether the current range is the whole world (drives the 40/1600 defaults). */
  private fullMapMode = false;
  private rangeHint!: HTMLElement;
  private seedMode: SeedMode = 'single';
  private versions: McVersion[] = [];
  private results: ResultsColumn | null = null;
  private seed = '';
  private seedText = '';
  private seedListPath = '';
  private running = false;
  private paused = false;
  private pausing = false;
  private stopping = false;
  private pollTimer = 0;
  private readonly timer = new RunTimer();
  private lastStatus: GeodeStatus | null = null;
  private shownError = '';
  private searchView: GeodeView = {
    version: '26.4',
    mapVersion: '26.4',
    listMode: false,
    minX: DEFAULT_MIN,
    maxX: DEFAULT_MAX,
    minZ: DEFAULT_MIN,
    maxZ: DEFAULT_MAX,
    prefilter: 0,
    verifyTop: 0,
    simulationDistance: DEFAULT_SIMULATION_DISTANCE,
    modernActivity: true,
  };

  constructor() {
    this.root = document.createElement('div');
    this.root.className = 'stack search-panel';
    this.root.innerHTML = `
      <div class="search-panel-body" id="g-form">
        <div class="grid">
          <label data-i18n="common.search.seedMode"></label>
          <select id="g-seed-mode">
            <option value="single" data-i18n="common.search.seedModeSingle"></option>
            <option value="list" data-i18n="common.search.seedModeList"></option>
          </select>
        </div>
        <div id="g-seed-block"></div>
        <div class="grid">
          <label data-i18n="common.search.version"></label>
          <select id="g-version"></select>
          <label data-i18n="common.search.threads"></label>
          <input id="g-threads" type="number" min="1" max="${MAX_THREADS}" value="8" />
          <label data-i18n="common.search.minX"></label><input id="g-min-x" type="number" value="${DEFAULT_MIN}" />
          <label data-i18n="common.search.maxX"></label><input id="g-max-x" type="number" value="${DEFAULT_MAX}" />
          <label data-i18n="common.search.minZ"></label><input id="g-min-z" type="number" value="${DEFAULT_MIN}" />
          <label data-i18n="common.search.maxZ"></label><input id="g-max-z" type="number" value="${DEFAULT_MAX}" />
        </div>
        <div class="square-row">
          <label class="check-row"><input id="g-square" type="checkbox" checked /><span data-i18n="common.search.square"></span></label>
          <input id="g-side" type="number" min="1" max="${MAX_SIDE}" value="${DEFAULT_SIDE}" />
        </div>
        <div class="row">
          <button id="g-reset" type="button" class="btn ghost sm" data-i18n="common.search.reset"></button>
          <button id="g-full" type="button" class="btn ghost sm" data-i18n="common.search.border"></button>
        </div>
        <div class="hint" id="g-range-hint"></div>
        <div class="grid">
          <div class="span-full hint" id="g-activity"></div>
          <label data-i18n="geode.simulationDistance"></label>
          <div class="sim-row">
            <input id="g-sim" type="number" min="${MIN_SIMULATION_DISTANCE}" max="${MAX_SIMULATION_DISTANCE}" value="${DEFAULT_SIMULATION_DISTANCE}" />
            <span class="hint" id="g-chunks"></span>
          </div>
        </div>
        <div class="grid">
          <label data-i18n="geode.minGeodes"></label>
          <input id="g-min-geodes" type="number" min="${MIN_GEODES}" value="20" />
          <label data-i18n="geode.minBudding"></label>
          <input id="g-min-budding" type="number" min="0" value="800" />
          <div class="span-full hint" data-i18n="geode.buddingHint"></div>
          <div class="span-full">
            <label class="check-row"><input id="g-allow-gpu" type="checkbox" /><span data-i18n="geode.allowGpu"></span></label>
          </div>
          <div class="span-full">
            <label class="check-row">
              <input id="g-exact" type="checkbox" />
              <span data-i18n="geode.exactTitle"></span>
              <input id="g-exact-top" type="number" min="${MIN_EXACT_TOP}" max="${MAX_EXACT_TOP}" value="20" class="exact-top" />
              <span data-i18n="geode.exactSuffix"></span>
            </label>
          </div>
          <div class="span-full hint" data-i18n="geode.exactHint"></div>
          <div class="span-full hint" data-i18n="geode.boundsHint"></div>
          <div class="span-full hint" data-i18n="geode.help"></div>
        </div>
      </div>
      <div class="search-panel-footer" id="g-footer"></div>
    `;
    this.footer = this.root.querySelector('#g-footer')!;
    this.seedModeSelect = this.root.querySelector('#g-seed-mode')!;
    this.version = this.root.querySelector('#g-version')!;
    this.threads = this.root.querySelector('#g-threads')!;
    this.activity = this.root.querySelector('#g-activity')!;
    this.simulationDistance = this.root.querySelector('#g-sim')!;
    this.chunkCount = this.root.querySelector('#g-chunks')!;
    this.minXInput = this.root.querySelector('#g-min-x')!;
    this.maxXInput = this.root.querySelector('#g-max-x')!;
    this.minZInput = this.root.querySelector('#g-min-z')!;
    this.maxZInput = this.root.querySelector('#g-max-z')!;
    this.square = this.root.querySelector('#g-square')!;
    this.side = this.root.querySelector('#g-side')!;
    this.minGeodes = this.root.querySelector('#g-min-geodes')!;
    this.minBudding = this.root.querySelector('#g-min-budding')!;
    this.allowGpu = this.root.querySelector('#g-allow-gpu')!;
    this.exactVerify = this.root.querySelector('#g-exact')!;
    this.exactTop = this.root.querySelector('#g-exact-top')!;
    this.rangeHint = this.root.querySelector('#g-range-hint')!;
    this.threads.value = String(Math.min(MAX_THREADS, navigator.hardwareConcurrency || 8));
    this.populateVersions();
    // 默认不勾选精确复核，填写框预置 20 但禁用。
    this.exactTop.value = String(DEFAULT_EXACT_TOP);
    this.syncExactState();
    this.exactVerify.addEventListener('change', () => this.syncExactState());
    this.exactTop.addEventListener('change', () => {
      this.exactTop.value = String(
        clampInt(Number(this.exactTop.value), MIN_EXACT_TOP, MAX_EXACT_TOP) || DEFAULT_EXACT_TOP,
      );
    });

    this.square.addEventListener('change', () => this.applyRange());
    this.side.addEventListener('input', () => this.applyRange());
    this.version.addEventListener('change', () => this.applyActivity());
    this.simulationDistance.addEventListener('input', () => this.syncChunkCount());
    /* 失焦时把越界的模距收回合法区间，区块数与实际搜索口径保持一致。 */
    this.simulationDistance.addEventListener('change', () => {
      const sim = clampInt(Number(this.simulationDistance.value), MIN_SIMULATION_DISTANCE, MAX_SIMULATION_DISTANCE);
      this.simulationDistance.value = String(sim);
      this.syncChunkCount();
    });
    for (const input of [this.minXInput, this.maxXInput, this.minZInput, this.maxZInput]) {
      input.addEventListener('input', () => this.updateDerived());
    }
    this.root.querySelector('#g-reset')!.addEventListener('click', () => this.resetRange());
    this.root.querySelector('#g-full')!.addEventListener('click', () => this.fullMap());
    this.seedModeSelect.addEventListener('change', () => {
      this.seedMode = this.seedModeSelect.value as SeedMode;
      this.render();
    });
    this.applyRange();
    this.applyActivity();
    this.render();
  }

  bindResults(results: ResultsColumn): void {
    this.results = results;
  }

  exportState(): Record<string, unknown> {
    return {
      form: captureForm(this.root),
      seedMode: this.seedMode,
      seed: this.seed,
      seedText: this.seedText,
      seedListPath: this.seedListPath,
    };
  }

  importState(state: unknown): void {
    if (!state || typeof state !== 'object') return;
    const s = state as Record<string, unknown>;
    if (s.seedMode === 'single' || s.seedMode === 'list') this.seedMode = s.seedMode;
    if (typeof s.seed === 'string') this.seed = s.seed;
    if (typeof s.seedText === 'string') this.seedText = s.seedText;
    if (typeof s.seedListPath === 'string') this.seedListPath = s.seedListPath;
    applyForm(this.root, s);
    this.render();
    applyForm(this.root, s);
    // applyForm 直接写 .checked / .value，不会触发 change 事件，因此依赖勾选
    // 状态的控件必须手动同步一次。否则「勾选精确复核 → 关闭 → 重启」之后，
    // 复选框是从会话里恢复成勾上的，而「精确计算结果数」输入框仍停留在
    // 初始的 disabled 状态，看起来能勾但数值改不了。
    this.syncExactState();
    this.syncRangeEnabled();
  }

  setSeedFromMap(seed: string): void {
    // 只有“单种子”来源的 tab 才跟随地图/其他单种子页面的种子。
    if (this.seedMode !== 'single') return;
    if (!seed.trim()) return;
    this.seed = seed.trim();
    const input = this.root.querySelector<HTMLInputElement>('#g-seed');
    if (input) input.value = this.seed;
  }

  load(versions: McVersion[]): void {
    this.versions = versions;
    this.populateVersions();
    this.render();
  }

  syncVersionFromMap(mapName: string): void {
    const engine = geodeEngineFromMap(mapName);
    if (VERSION_GROUPS.some((group) => group.engine === engine)) {
      this.version.value = engine;
      this.applyActivity();
    }
  }

  refresh(): void {
    this.populateVersions();
    this.render();
  }

  private populateVersions(): void {
    const previous = this.version.value;
    this.version.innerHTML = VERSION_GROUPS.map(
      (group) => `<option value="${group.engine}">${group.label}</option>`,
    ).join('');
    if (VERSION_GROUPS.some((group) => group.engine === previous)) this.version.value = previous;
    else this.version.value = '26.4';
  }

  private selectedVersion(): string {
    return this.version.value || '26.4';
  }

  private selectedMapVersion(): string {
    const group = versionGroup(this.selectedVersion());
    if (!group) return this.selectedVersion();
    // 地图没有 1.21.4 时退回 1.21.3。
    if (group.map === '1.21.4' && this.versions.length && !this.versions.some((item) => item.name === '1.21.4')) {
      if (this.versions.some((item) => item.name === '1.21.3')) return '1.21.3';
    }
    return group.map;
  }

  private applyActivity(): void {
    const modern = isModernVersion(this.selectedVersion());
    this.simulationDistance.disabled = !modern;
    this.activity.textContent = modern ? t('geode.activityModern') : t('geode.activityLegacy');
    this.updateDerived();
  }

  /** 方形活动范围覆盖的区块数 = 2 × 模拟距离 + 1（1.21.5+）。 */
  private syncChunkCount(): void {
    const sim = clampInt(Number(this.simulationDistance.value), MIN_SIMULATION_DISTANCE, MAX_SIMULATION_DISTANCE);
    const chunks = 2 * sim + 1;
    this.chunkCount.textContent = t('geode.chunkCount', { n: chunks });
  }

  /**
   * 只同步「正方形勾选 → 四至是否可编辑」，不改数值。
   * 恢复会话时数值已由 applyForm 写好，不能在这里重新推导覆盖。
   */
  private syncRangeEnabled(): void {
    const square = this.square.checked;
    this.side.disabled = !square;
    for (const input of [this.minXInput, this.maxXInput, this.minZInput, this.maxZInput]) {
      input.disabled = square;
    }
  }

  /** 正方形勾选时由边长填充四至；取消后四至保留最后值并可手改。 */
  private applyRange(): void {
    const square = this.square.checked;
    this.syncRangeEnabled();
    if (!square) {
      this.updateDerived();
      return;
    }
    const side = clampInt(Number(this.side.value), 1, MAX_SIDE);
    this.side.value = String(side);
    const min = Math.max(WORLD_MIN, -Math.floor(side / 2));
    const max = Math.min(WORLD_MAX, min + side - 1);
    this.minXInput.value = String(min);
    this.maxXInput.value = String(max);
    this.minZInput.value = String(min);
    this.maxZInput.value = String(max);
    this.updateDerived();
  }

  private currentRange(): { minX: number; maxX: number; minZ: number; maxZ: number } {
    return {
      minX: Number(this.minXInput.value),
      maxX: Number(this.maxXInput.value),
      minZ: Number(this.minZInput.value),
      maxZ: Number(this.maxZInput.value),
    };
  }

  private prefilterFor(range: { minX: number; maxX: number; minZ: number; maxZ: number }): number {
    return autoBudgetFor(Math.max(1, range.maxX - range.minX + 1), Math.max(1, range.maxZ - range.minZ + 1));
  }

  private updateDerived(): void {
    this.syncChunkCount();
    const range = this.currentRange();
    const fullMap = isWorldBounds(range.minX, range.maxX, range.minZ, range.maxZ);
    this.syncThresholdDefaults(fullMap);
    const half = Math.max(range.maxX - range.minX + 1, range.maxZ - range.minZ + 1) / 2;
    let hint = '';
    if (!fullMap && half > LARGE_RANGE_HALF) hint = t('geode.rangeLargeHint');
    this.rangeHint.textContent = hint;
    this.rangeHint.hidden = !hint;
  }

  /** Whole-world searches need higher default thresholds; restore 20/800 when leaving. */
  private syncThresholdDefaults(fullMap: boolean): void {
    if (fullMap === this.fullMapMode) return;
    this.fullMapMode = fullMap;
    this.minGeodes.value = String(fullMap ? 40 : 20);
    this.minBudding.value = String(fullMap ? 1600 : 800);
  }

  /**
   * 精确复核的顺序模型。
   *
   * 界面不暴露顺序选择：固定用 parallel。
   * parallel 与 max 在"不裁剪跨区块写入"上一致，
   * 但会计入岩浆湖/地牢的覆盖修正，
   * 因此 upper 与 estimate 的差异正好来自覆盖模型。
   * 若使用 isolated 会把跨区块母岩全丢，与原估值差距过大，
   * 对界面上的"上下限"语义不利。
   */
  private writeOrderForSearch(): string {
    return this.exactVerify.checked ? 'parallel' : 'max';
  }

  /** 勾选精确复核时才允许编辑条数。 */
  private syncExactState(): void {
    this.exactTop.disabled = !this.exactVerify.checked;
    if (this.exactVerify.checked) {
      this.exactTop.value = String(
        clampInt(Number(this.exactTop.value), MIN_EXACT_TOP, MAX_EXACT_TOP) || DEFAULT_EXACT_TOP,
      );
    }
  }

  private resetRange(): void {
    this.square.checked = true;
    this.side.value = String(DEFAULT_SIDE);
    this.applyRange();
    this.render();
  }

  private fullMap(): void {
    // 世界边界显示为 [-30000000, 30000000]，同时勾选正方形快捷并填入 60000001；
    // 宿主/引擎内部仍按 29999999 的真实可生成边界裁切。
    this.square.checked = true;
    this.side.value = String(MAX_SIDE);
    this.applyRange();
    this.render();
  }

  private renderSeedBlock(): void {
    const current = this.root.querySelector<HTMLInputElement>('#g-seed');
    if (current) this.seed = current.value.trim();
    const host = this.root.querySelector('#g-seed-block')!;
    if (this.seedMode === 'single') {
      host.innerHTML = `<div class="grid">
        <label data-i18n="common.search.seed"></label><input id="g-seed" value="${escapeAttr(this.seed)}" />
      </div>`;
    } else {
      host.innerHTML = `<div class="grid">
        <label data-i18n="common.search.seeds"></label><button id="g-file" type="button" class="btn ghost sm" data-i18n="common.search.pickFile"></button>
      </div><div class="hint" id="g-file-name"></div>`;
      const fileName = host.querySelector('#g-file-name');
      if (fileName && this.seedText) {
        fileName.textContent = String(this.seedText.split(/\r?\n/).filter((line) => line.trim()).length);
      }
      host.querySelector('#g-file')?.addEventListener('click', () => void this.pickFile());
    }
    applyI18n(host);
  }

  private render(): void {
    this.seedModeSelect.value = this.seedMode;
    this.renderSeedBlock();
    this.applyActivity();

    const pauseLabel = this.pausing
      ? 'geode.pausingButton'
      : this.paused
        ? 'common.search.resume'
        : 'common.search.pause';
    const startDisabled = this.running || this.pausing || this.stopping || isOtherSearcherRunning('BuddingAmethyst');
    const pauseDisabled = this.stopping || this.pausing || (!this.running && !this.paused);
    const stopDisabled = (!this.running && !this.paused) || this.stopping;
    this.footer.innerHTML = `
      <div class="row">
        <button id="g-start" type="button" class="btn primary" data-i18n="common.search.start" ${startDisabled ? 'disabled' : ''}></button>
        <button id="g-pause" type="button" class="btn amber" data-i18n="${pauseLabel}" ${pauseDisabled ? 'disabled' : ''}></button>
        <button id="g-stop" type="button" class="btn danger" data-i18n="${this.stopping ? 'geode.stoppingButton' : 'common.search.stop'}" ${stopDisabled ? 'disabled' : ''}></button>
      </div>
      <div class="progress-card">
        <div class="progress-top">
          <span class="progress-state"><span class="state-dot"></span><span id="g-state"></span></span>
          <span class="progress-percent" id="g-percent">0%</span>
        </div>
        <div class="progress-track"><div class="progress-fill" id="g-bar"></div></div>
        <div class="progress-meta"><strong id="g-progress"></strong></div>
        <div id="g-gpu" class="hint" hidden></div>
        <div id="g-elapsed" class="hint"></div>
        <div id="g-eta" class="progress-estimate"></div>
      </div>
      <div id="g-error" class="hint"></div>
    `;
    this.footer.querySelector('#g-start')?.addEventListener('click', () => void this.start());
    this.footer.querySelector('#g-pause')?.addEventListener('click', () => void this.togglePause());
    this.footer.querySelector('#g-stop')?.addEventListener('click', () => void this.stop());
    applyI18n(this.root);
    applyRunLock(this.root, this.running, this.paused);
    if (this.lastStatus) this.updateProgress(this.lastStatus);
    else initProgressCard(this.footer, 'g');
  }

  private async pickFile(): Promise<void> {
    const picked = await pickSeedListFile();
    if (!picked) return;
    this.seedText = picked.text;
    this.seedListPath = picked.path;
    const count = picked.text.split(/\r?\n/).filter((line: string) => line.trim()).length;
    const node = this.root.querySelector('#g-file-name');
    if (node) node.textContent = String(count);
  }

  private readSeedField(): void {
    const seed = this.root.querySelector<HTMLInputElement>('#g-seed');
    if (seed) this.seed = seed.value.trim();
  }

  private collectRequest(): {
    version: string;
    threads: number;
    model: string;
    minX: number;
    maxX: number;
    minZ: number;
    maxZ: number;
    fullWorld: boolean;
    tickRadius: number;
    simulationDistance: number;
    minGeodes: number;
    minBudding: number;
    autoBudget: boolean;
    budget: number;
    verifyTop: number;
    writeOrder: string;
    allowGpu: boolean;
    resume: boolean;
    seeds: string;
  } {
    const range = this.currentRange();
    const listMode = this.seedMode === 'list';
    return {
      version: this.selectedVersion(),
      threads: clampInt(Number(this.threads.value), 1, MAX_THREADS),
      // 地形模型固定为局部地形；UI 不再提供 stone 对照。
      model: 'terrain',
      ...range,
      fullWorld: isWorldBounds(range.minX, range.maxX, range.minZ, range.maxZ),
      /* 1.21.4- 的随机刻半径固定为 128，页面不再提供输入框。 */
      tickRadius: DEFAULT_TICK_RADIUS,
      simulationDistance: clampInt(
        Number(this.simulationDistance.value),
        MIN_SIMULATION_DISTANCE,
        MAX_SIMULATION_DISTANCE,
      ),
      minGeodes: clampInt(Number(this.minGeodes.value), MIN_GEODES, 1000),
      minBudding: Math.max(0, clampInt(Number(this.minBudding.value), 0, 1000)),
      // 候选预算由引擎按等效边长自动分档；复核/断点续跑不再暴露给用户。
      autoBudget: true,
      budget: 0,
      /* 勾选精确复核时传入前 N 名；未勾选时为 0。 */
      verifyTop: this.exactVerify.checked
        ? clampInt(Number(this.exactTop.value), MIN_EXACT_TOP, MAX_EXACT_TOP)
        : 0,
      writeOrder: this.writeOrderForSearch(),
      allowGpu: this.allowGpu.checked,
      resume: false,
      seeds: listMode ? this.seedText : this.seed,
    };
  }

  private validatedRequest(): ReturnType<GeodePanel['collectRequest']> | null {
    this.readSeedField();
    const request = this.collectRequest();
    if (!request.seeds.trim()) {
      showNotice(t('common.error.bad-seed'));
      return null;
    }
    if (this.seedMode === 'single') {
      const seed = request.seeds.trim();
      if (!/^[+-]?\d+$/.test(seed)) {
        showNotice(t('common.error.bad-seed'));
        return null;
      }
      try {
        BigInt(seed);
      } catch {
        showNotice(t('common.error.bad-seed'));
        return null;
      }
    } else {
      const lines = request.seeds.split(/\r?\n/).filter((line) => line.trim() && !line.trim().startsWith('#'));
      if (!lines.length) {
        showNotice(t('common.error.no-seeds'));
        return null;
      }
    }
    if (
      ![request.minX, request.maxX, request.minZ, request.maxZ].every(Number.isFinite) ||
      request.minX > request.maxX ||
      request.minZ > request.maxZ ||
      request.minX < WORLD_MIN ||
      request.maxX > WORLD_MAX ||
      request.minZ < WORLD_MIN ||
      request.maxZ > WORLD_MAX
    ) {
      showNotice(t('common.error.bad-bounds'));
      return null;
    }
    if (this.square.checked) {
      const side = clampInt(Number(this.side.value), 1, MAX_SIDE);
      if (side < 1 || side > MAX_SIDE) {
        showNotice(t('common.error.bad-bounds'));
        return null;
      }
    }
    if (request.simulationDistance < MIN_SIMULATION_DISTANCE || request.simulationDistance > MAX_SIMULATION_DISTANCE) {
      showNotice(t('common.error.bad-bounds'));
      return null;
    }
    if (request.minGeodes < MIN_GEODES || request.minBudding < 0) {
      showNotice(t('common.error.bad-level'));
      return null;
    }
    if (request.fullWorld && this.seedMode === 'list') {
      showNotice(t('geode.fullMapSingleSeed'));
      return null;
    }
    return request;
  }

  private async start(): Promise<void> {
    this.readSeedField();
    const request = this.validatedRequest();
    if (!request) return;
    const range = this.currentRange();
    this.searchView = {
      version: request.version,
      mapVersion: this.selectedMapVersion(),
      listMode: this.seedMode === 'list',
      minX: range.minX,
      maxX: range.maxX,
      minZ: range.minZ,
      maxZ: range.maxZ,
      prefilter: this.prefilterFor(range),
      verifyTop: request.verifyTop,
      simulationDistance: request.simulationDistance,
      modernActivity: isModernVersion(request.version),
    };
    try {
      await call('geodeStart', request);
    } catch (error) {
      showNotice(messageOf(error));
      return;
    }
    this.results?.clearGeode(this.searchView);
    this.running = true;
    this.paused = false;
    this.pausing = false;
    this.stopping = false;
    this.shownError = '';
    this.lastStatus = null;
    this.timer.start();
    this.render();
    this.poll();
  }

  private async togglePause(): Promise<void> {
    if (this.pausing || this.stopping) return;
    try {
      if (this.paused) {
        await call('geodeResume');
        this.paused = false;
        this.pausing = false;
        this.timer.resume();
      } else if (this.running) {
        await call('geodePause');
        this.pausing = true;
        this.timer.pause();
      }
    } catch (error) {
      showNotice(messageOf(error));
      return;
    }
    this.render();
  }

  private async stop(): Promise<void> {
    this.stopping = true;
    this.render();
    try {
      await call('geodeStop');
    } catch {
      /* the host clears its state even if the thread is already gone */
    }
    this.timer.stop();
    this.running = false;
    this.paused = false;
    this.pausing = false;
    this.stopping = false;
    this.results?.clearGeode(this.searchView);
    this.render();
  }

  private poll(): void {
    window.clearInterval(this.pollTimer);
    this.pollTimer = window.setInterval(async () => {
      try {
        const status = await call<GeodeStatus>('geodePoll');
        this.lastStatus = status;
        const changed =
          status.running !== this.running ||
          status.paused !== this.paused ||
          status.pausing !== this.pausing ||
          status.stopping !== this.stopping;
        this.running = status.running;
        this.paused = status.paused;
        this.pausing = status.pausing;
        this.stopping = status.stopping;
        if (changed) this.render();
        this.updateProgress(status);
        if (status.done) {
          window.clearInterval(this.pollTimer);
          this.timer.stop();
          this.running = false;
          this.paused = false;
          this.pausing = false;
          this.stopping = false;
          if (status.error && status.error !== this.shownError) {
            this.shownError = status.error;
            showNotice(messageOf(status.error));
          }
          this.results?.setGeodeHits(status.hits, this.searchView);
          this.render();
          this.updateProgress(status);
        }
      } catch {
        window.clearInterval(this.pollTimer);
        this.timer.stop();
        this.running = false;
        this.pausing = false;
        this.stopping = false;
        this.render();
      }
    }, 100);
  }

  private phaseLabel(status: GeodeStatus): string {
    const key = `geode.phase.${status.phase}`;
    const text = t(key);
    return text === key ? status.phase : text;
  }

  /** 主进度条比例：单种子看当前阶段；多种子按已完成种子 + 当前阶段内进度。 */
  private progressRatio(status: GeodeStatus): number {
    if (status.done) return 1;
    const phaseRatio = status.total > 0 ? Math.min(1, status.current / status.total) : 0;
    if (status.seedCount > 1) {
      const seeds = Math.max(1, status.seedCount);
      const index = Math.max(0, Math.min(status.seedIndex, seeds - 1));
      return Math.min(1, (index + phaseRatio) / seeds);
    }
    return phaseRatio;
  }

  private progressText(status: GeodeStatus): string {
    if (status.stopped) return t('geode.stoppedProgress');
    const seeds =
      status.seedCount > 1
        ? `${t('common.search.seedOf', { index: status.seedIndex + 1, count: status.seedCount })} · `
        : '';
    if (status.done) return `${seeds}${t('geode.phase.done')}`;
    const state = status.stopping
      ? `${t('geode.stopping')} `
      : status.pausing
        ? `${t('geode.pausing')} `
        : status.paused
          ? `${t('geode.paused')} `
          : '';
    const count = status.phaseCount || 4;
    const phase = Math.max(1, Math.min(count, status.phaseIndex || 1));
    const phaseLine = t('geode.phaseLine', { index: phase, count, phase: this.phaseLabel(status) });
    const pct = status.total > 0 ? Math.min(100, Math.round((status.current / status.total) * 100)) : 0;
    const units =
      status.total > 0 ? ` · ${status.current.toLocaleString()} / ${status.total.toLocaleString()} (${pct}%)` : '';
    return `${seeds}${state}${phaseLine}${units}`;
  }

  private etaText(status: GeodeStatus): string {
    if (status.done) return t('common.search.eta.completed');
    if (status.stopping) return t('geode.stoppingEta');
    if (status.paused) return t('common.search.eta.paused');
    if (status.pausing) return t('geode.pausingEta');
    if (!(status.etaSeconds > 0) || !Number.isFinite(status.etaSeconds)) return t('common.search.eta.calculating');
    return t('common.search.eta.remaining', { time: formatDuration(status.etaSeconds * 1000) });
  }

  private updateProgress(status: GeodeStatus): void {
    const progress = this.footer.querySelector('#g-progress');
    const gpu = this.footer.querySelector<HTMLElement>('#g-gpu');
    const elapsed = this.footer.querySelector('#g-elapsed');
    const eta = this.footer.querySelector('#g-eta');
    const error = this.footer.querySelector('#g-error');
    const bar = this.footer.querySelector<HTMLElement>('#g-bar');
    const pct = this.progressRatio(status) * 100;
    if (progress) progress.textContent = this.progressText(status);
    if (bar) bar.style.width = `${pct}%`;
    if (gpu) {
      // Only the phase-1 coarse scan can run on OpenCL; scanBackend flips to "gpu"
      // as soon as the kernel is built and the batches start. When the user asked
      // for the GPU but the scan fell back to CPU, say why instead of hiding.
      const active = status.scanBackend === 'gpu';
      const waitingCpu = this.allowGpu.checked && status.running && status.phase === 'scan';
      const device = status.gpuDevice || gpuRendererName() || t('geode.gpuUnknown');
      const reason =
        status.gpuReason === 'no-opencl'
          ? t('geode.gpuNoOpencl')
          : status.gpuReason === 'no-device'
            ? t('geode.gpuNoDevice')
            : t('geode.gpuFallback');
      gpu.hidden = !(active || waitingCpu);
      gpu.textContent = active ? t('geode.gpuLine', { device }) : waitingCpu ? reason : '';
    }
    if (elapsed) {
      const ms = status.elapsedMs > 0 ? status.elapsedMs : this.timer.elapsed();
      elapsed.textContent = t('common.searchExtra.elapsed', { time: formatDuration(ms) });
    }
    if (eta) eta.textContent = this.etaText(status);
    if (error) {
      // “已停止”只由进度行显示，避免同一状态出现两次。
      error.textContent = '';
    }

    paintProgressCard(this.footer, 'g', {
      state: status.error ? 'error' : status.done ? 'done' : this.running ? (this.paused ? 'paused' : 'running') : 'idle',
      stateText: this.progressStateText(status),
    });
  }

  /** 进度卡左上角状态词，与 paintProgressCard 配套。 */
  private progressStateText(status: GeodeStatus): string {
    if (status.error) return messageOf(status.error);
    if (status.done) return t('common.search.completed');
    if (this.running && this.paused) return t('common.search.paused');
    if (this.running) return t('common.search.working');
    return t('common.search.start');
  }}
