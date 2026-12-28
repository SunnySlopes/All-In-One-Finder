import type { BiomeColorRow } from './biome-colors';
import {
  DEFAULT_SCHEME,
  groupsForScheme,
  parseBiomeGroupScheme,
  sortBiomesInGroup,
  type BiomeGroupDef,
  type BiomeGroupSchemeId,
} from './biome-groups';
import { escapeText, showNotice, showStackedNotice } from './dialog';
import { applyI18n, biomeLabel, t } from './i18n';
import { call, type McVersion, type NoSlimeBiomeInfo, type NoSlimeStatus } from './native';
import { applyForm, applyRunLock, captureForm, RunTimer, paintProgressCard, initProgressCard } from './panel-utils';
import type { ResultsColumn } from './results';
import { isOtherSearcherRunning } from './run-lock';
import { pickSeedListFile } from './search-seeds';
import { noslimeJumpMc, noslimeTierFromMap, type NoSlimeLikeTier } from './version-tiers';

type AvoidBiomeRow = NoSlimeBiomeInfo & { r: number; g: number; b: number };

export type NoSlimeVersionGroup = NoSlimeLikeTier;
type SeedMode = 'single' | 'list';

const DEFAULT_SIDE = 32768;
const WORLD_SIDE = 60000001;
const WORLD_COORD = 30000000;
const DEFAULT_RANGE_OUTER = 128;
const RANGE_OUTER_MIN = 1;
const RANGE_OUTER_MAX = 512;
const RANGE_INNER = 24;
const MAX_RESULTS = 100;

/** Frozen no-slime region used for search + result map overlays. */
export type NoSlimeRangeConfig = {
  square: boolean;
  outer: number;
  exclude24: boolean;
};

const VERSION_OPTIONS: { value: NoSlimeVersionGroup; label: string }[] = [
  { value: '1.18', label: '1.18' },
  { value: '1.19', label: '1.19' },
  { value: '1.20~1.21.3', label: '1.20~1.21.3' },
  { value: '1.21.4~26.1', label: '1.21.4~26.1' },
  { value: '26.2', label: '26.2' },
  { value: '26.3', label: '26.3' },
  { value: '26.4+', label: '26.4+' },
];

const NOSLIME_VERSION_NAMES: Record<NoSlimeVersionGroup, string[]> = {
  '1.18': ['1.18.2', '1.18'],
  '1.19': ['1.19.4', '1.19.2', '1.19'],
  '1.20~1.21.3': ['1.21.3', '1.21.1', '1.20.1'],
  '1.21.4~26.1': ['26.1', '1.21.11', '1.21.9', '1.21.6', '1.21.5', '1.21.4'],
  '26.2': ['26.2'],
  '26.3': ['26.3'],
  '26.4+': ['26.4'],
};

function isNoSlimeVersionGroup(value: unknown): value is NoSlimeVersionGroup {
  return VERSION_OPTIONS.some((item) => item.value === value);
}

function versionResolve(group: NoSlimeVersionGroup, versions: McVersion[]): number | null {
  for (const name of NOSLIME_VERSION_NAMES[group]) {
    const hit = versions.find((item) => item.name === name);
    if (hit) return hit.id;
  }
  if (group === '1.18') {
    const hit = versions.find((item) => item.name.startsWith('1.18'));
    if (hit) return hit.id;
  }
  if (group === '1.19') {
    const hit = versions.find((item) => item.name.startsWith('1.19'));
    if (hit) return hit.id;
  }
  return versions.length ? versions[versions.length - 1].id : null;
}

export function noslimeMapVersion(group: NoSlimeVersionGroup, current: string): string | undefined {
  return noslimeJumpMc(group, current);
}

export class NoSlimePanel {
  readonly root: HTMLElement;
  private footer!: HTMLElement;
  private version!: HTMLSelectElement;
  private threads!: HTMLInputElement;
  private minX!: HTMLInputElement;
  private maxX!: HTMLInputElement;
  private minZ!: HTMLInputElement;
  private maxZ!: HTMLInputElement;
  private square!: HTMLInputElement;
  private side!: HTMLInputElement;
  private rangeSquare!: HTMLInputElement;
  private rangeOuter!: HTMLInputElement;
  private rangeExclude24!: HTMLInputElement;
  private biomeY!: HTMLInputElement;
  private avoidSummary!: HTMLElement;
  private seedModeSelect!: HTMLSelectElement;
  private seedMode: SeedMode = 'single';
  private versionGroup: NoSlimeVersionGroup = '26.4+';
  private versions: McVersion[] = [];
  private results: ResultsColumn | null = null;
  private seed = '';
  private seedText = '';
  private seedListPath = '';
  private avoidIds = new Set<number>();
  private running = false;
  private paused = false;
  private pollTimer = 0;
  private searchVersion: NoSlimeVersionGroup = '26.4+';
  private readonly timer = new RunTimer();
  private lastStage = Number.NaN;
  private lastStatus: NoSlimeStatus | null = null;
  private shownError = '';
  /** Search-time freeze of the no-slime region (used when clicking results). */
  private frozenRange: NoSlimeRangeConfig = {
    square: false,
    outer: DEFAULT_RANGE_OUTER,
    exclude24: true,
  };
  /** Shared with map biome-color panel so grouping matches the map tab. */
  private getBiomeGroupScheme: () => BiomeGroupSchemeId = () => DEFAULT_SCHEME;
  private setBiomeGroupScheme: (scheme: BiomeGroupSchemeId) => void = () => {};

  constructor() {
    this.root = document.createElement('div');
    this.root.className = 'stack search-panel';
    this.root.innerHTML = `
      <div class="search-panel-body" id="ns-form">
        <div class="grid">
          <label data-i18n="common.search.seedMode"></label>
          <select id="ns-seed-mode">
            <option value="single" data-i18n="common.search.seedModeSingle"></option>
            <option value="list" data-i18n="common.search.seedModeList"></option>
          </select>
        </div>
        <div id="ns-seed-block"></div>
        <div class="grid">
          <label data-i18n="common.search.version"></label>
          <select id="ns-version">
            ${VERSION_OPTIONS.map((item) => `<option value="${item.value}">${item.label}</option>`).join('')}
          </select>
          <label data-i18n="common.search.threads"></label><input id="ns-threads" type="number" min="1" max="256" value="8" />
          <label data-i18n="common.search.minX"></label><input id="ns-minx" type="number" value="-2048" />
          <label data-i18n="common.search.maxX"></label><input id="ns-maxx" type="number" value="2047" />
          <label data-i18n="common.search.minZ"></label><input id="ns-minz" type="number" value="-2048" />
          <label data-i18n="common.search.maxZ"></label><input id="ns-maxz" type="number" value="2047" />
        </div>
        <div class="square-row">
          <label class="check-row"><input id="ns-square" type="checkbox" checked /><span data-i18n="common.search.square"></span></label>
          <input id="ns-side" type="number" value="${DEFAULT_SIDE}" />
        </div>
        <div class="row">
          <button id="ns-reset" type="button" class="btn ghost sm" data-i18n="common.search.reset"></button>
          <button id="ns-border" type="button" class="btn ghost sm" data-i18n="common.search.border"></button>
        </div>
        <div class="row">
          <label class="check-row"><input id="ns-range-square" type="checkbox" /><span data-i18n="noslime.rangeSquare"></span></label>
        </div>
        <div class="grid">
          <label data-i18n="noslime.rangeOuter"></label>
          <input id="ns-range-outer" type="number" min="${RANGE_OUTER_MIN}" max="${RANGE_OUTER_MAX}" value="${DEFAULT_RANGE_OUTER}" />
        </div>
        <div class="row">
          <label class="check-row"><input id="ns-range-exclude24" type="checkbox" checked /><span data-i18n="noslime.rangeExclude24"></span></label>
        </div>
        <div class="grid">
          <label data-i18n="noslime.biomeY"></label>
          <input id="ns-biome-y" type="number" min="-64" max="319" value="-63" />
        </div>
        <div class="row">
          <button id="ns-avoid" type="button" class="btn ghost sm" data-i18n="noslime.avoidBiomes"></button>
          <span id="ns-avoid-summary" class="hint"></span>
        </div>
        <div class="hint" data-i18n="noslime.help"></div>
      </div>
      <div class="search-panel-footer" id="ns-footer"></div>
    `;
    this.footer = this.root.querySelector('#ns-footer')!;
    this.version = this.root.querySelector('#ns-version')!;
    this.threads = this.root.querySelector('#ns-threads')!;
    this.minX = this.root.querySelector('#ns-minx')!;
    this.maxX = this.root.querySelector('#ns-maxx')!;
    this.minZ = this.root.querySelector('#ns-minz')!;
    this.maxZ = this.root.querySelector('#ns-maxz')!;
    this.square = this.root.querySelector('#ns-square')!;
    this.side = this.root.querySelector('#ns-side')!;
    this.rangeSquare = this.root.querySelector('#ns-range-square')!;
    this.rangeOuter = this.root.querySelector('#ns-range-outer')!;
    this.rangeExclude24 = this.root.querySelector('#ns-range-exclude24')!;
    this.biomeY = this.root.querySelector('#ns-biome-y')!;
    this.avoidSummary = this.root.querySelector('#ns-avoid-summary')!;
    this.seedModeSelect = this.root.querySelector('#ns-seed-mode')!;
    this.threads.value = String(Math.min(32, navigator.hardwareConcurrency || 8));
    this.square.addEventListener('change', () => this.applySquare());
    this.side.addEventListener('input', () => this.applySquare());
    this.root.querySelector('#ns-reset')!.addEventListener('click', () => this.resetDefaultArea());
    this.root.querySelector('#ns-border')!.addEventListener('click', () => this.resetFullMap());
    this.root.querySelector('#ns-avoid')!.addEventListener('click', () => void this.openAvoidDialog());
    this.version.addEventListener('change', () => {
      this.versionGroup = this.version.value as NoSlimeVersionGroup;
    });
    this.seedModeSelect.addEventListener('change', () => {
      this.seedMode = this.seedModeSelect.value as SeedMode;
      this.render();
    });
    this.applySquare();
    this.render();
  }

  bindResults(results: ResultsColumn): void {
    this.results = results;
    results.setNoSlimeBiomeYProvider(() => this.getBiomeY());
    results.setNoSlimeRangeProvider(() => this.frozenRange);
  }

  /** Sample Y currently filled on the panel (used for map jumps). */
  getBiomeY(): number {
    return Math.max(-64, Math.min(319, Number(this.biomeY.value) || -63));
  }

  /** Current UI values for the no-slime region (not necessarily frozen). */
  readRangeConfig(): NoSlimeRangeConfig {
    const outer = Math.max(
      RANGE_OUTER_MIN,
      Math.min(RANGE_OUTER_MAX, Math.floor(Number(this.rangeOuter.value) || DEFAULT_RANGE_OUTER)),
    );
    return {
      square: this.rangeSquare.checked,
      outer,
      exclude24: this.rangeExclude24.checked,
    };
  }

  /** Use the same continentalness / temperature / none scheme as the map biome list. */
  bindBiomeGroupScheme(
    getScheme: () => BiomeGroupSchemeId,
    setScheme: (scheme: BiomeGroupSchemeId) => void,
  ): void {
    this.getBiomeGroupScheme = getScheme;
    this.setBiomeGroupScheme = setScheme;
  }

  exportState(): Record<string, unknown> {
    return {
      form: captureForm(this.root),
      seedMode: this.seedMode,
      versionGroup: this.versionGroup,
      seed: this.seed,
      seedText: this.seedText,
      seedListPath: this.seedListPath,
      avoidIds: [...this.avoidIds],
    };
  }

  importState(state: unknown): void {
    if (!state || typeof state !== 'object') return;
    const s = state as Record<string, unknown>;
    if (s.seedMode === 'single' || s.seedMode === 'list') this.seedMode = s.seedMode;
    if (isNoSlimeVersionGroup(s.versionGroup)) {
      this.versionGroup = s.versionGroup;
    } else if (s.versionGroup != null) {
      this.versionGroup = '26.4+';
    }
    if (typeof s.seed === 'string') this.seed = s.seed;
    if (typeof s.seedText === 'string') this.seedText = s.seedText;
    if (typeof s.seedListPath === 'string') this.seedListPath = s.seedListPath;
    if (Array.isArray(s.avoidIds)) {
      this.avoidIds = new Set(s.avoidIds.map((id) => Number(id)).filter((id) => Number.isFinite(id)));
    }
    applyForm(this.root, s);
    this.render();
    applyForm(this.root, s);
    this.version.value = this.versionGroup;
    this.updateAvoidSummary();
  }

  setSeedFromMap(seed: string): void {
    if (this.seedMode !== 'single') return;
    if (!seed.trim()) return;
    this.seed = seed.trim();
    const input = this.root.querySelector<HTMLInputElement>('#ns-seed');
    if (input) input.value = this.seed;
  }

  load(versions: McVersion[]): void {
    this.versions = versions;
    this.applySquare();
    this.render();
  }

  syncVersionFromMap(mapName: string): void {
    this.versionGroup = noslimeTierFromMap(mapName);
    this.version.value = this.versionGroup;
  }

  refresh(): void {
    this.render();
  }

  /** Write no-slime region controls without touching AFK search rectangle. */
  private applyRangeConfig(range: NoSlimeRangeConfig): void {
    this.rangeSquare.checked = range.square;
    this.rangeOuter.value = String(range.outer);
    this.rangeExclude24.checked = range.exclude24;
  }

  /** Reset only the AFK search rectangle — keep slime-region outer/square/hole. */
  private resetDefaultArea(): void {
    const range = this.readRangeConfig();
    this.square.checked = true;
    this.side.value = String(DEFAULT_SIDE);
    this.applySquare();
    this.render();
    this.applyRangeConfig(range);
  }

  /** Expand only the AFK search rectangle to world border — keep slime region. */
  private resetFullMap(): void {
    const range = this.readRangeConfig();
    this.square.checked = true;
    this.side.value = String(WORLD_SIDE);
    this.applySquare();
    this.render();
    this.applyRangeConfig(range);
  }

  private applySquare(): void {
    const locked = this.square.checked;
    this.side.disabled = !locked;
    for (const input of [this.minX, this.maxX, this.minZ, this.maxZ]) input.disabled = locked;
    if (!locked) return;
    const side = Math.max(1, Math.floor(Number(this.side.value) || 1));
    const min = -Math.floor(side / 2);
    const max = min + side - 1;
    this.minX.value = String(min);
    this.maxX.value = String(max);
    this.minZ.value = String(min);
    this.maxZ.value = String(max);
  }

  private updateAvoidSummary(): void {
    const n = this.avoidIds.size;
    this.avoidSummary.textContent = n ? t('noslime.avoidSelected', { n }) : t('noslime.avoidNone');
  }

  private async openAvoidDialog(): Promise<void> {
    const mc = versionResolve(this.versionGroup, this.versions);
    if (mc == null) {
      showNotice(t('common.error.unsupported-version'));
      return;
    }
    let biomes: AvoidBiomeRow[] = [];
    try {
      const [listed, colors] = await Promise.all([
        call<NoSlimeBiomeInfo[]>('noslimeListBiomes', { mc }),
        call<BiomeColorRow[]>('listBiomeColors', { dim: 0 }),
      ]);
      const colorByName = new Map(colors.map((row) => [row.name, row]));
      biomes = listed.map((biome) => {
        const color = colorByName.get(biome.name);
        return {
          ...biome,
          r: color?.r ?? 128,
          g: color?.g ?? 128,
          b: color?.b ?? 128,
        };
      });
    } catch (error) {
      showNotice(messageOf(error));
      return;
    }

    const modal = document.querySelector<HTMLElement>('#modal')!;
    const dialog = document.querySelector<HTMLElement>('#dialog')!;
    const draft = new Set(this.avoidIds);
    let scheme = parseBiomeGroupScheme(this.getBiomeGroupScheme());
    const collapsed = new Set<string>();

    dialog.classList.add('ns-avoid-dialog');
    dialog.innerHTML = `
      <div class="stack">
        <div><strong data-i18n="noslime.avoidTitle"></strong></div>
        <div class="hint" data-i18n="noslime.avoidHelp"></div>
        <div class="row">
          <button type="button" class="btn ghost sm" id="ns-avoid-all" data-i18n="noslime.avoidSelectAll"></button>
          <button type="button" class="btn ghost sm" id="ns-avoid-none" data-i18n="noslime.avoidClear"></button>
        </div>
        <div class="row biome-scheme-bar" id="ns-avoid-scheme">
          <span class="biome-scheme-label" data-i18n="common.map.schemePreset"></span>
          <button type="button" class="btn ghost sm scheme-btn" data-scheme="continentalness" data-i18n="common.map.schemeContinentalness"></button>
          <button type="button" class="btn ghost sm scheme-btn" data-scheme="temperature" data-i18n="common.map.schemeTemperature"></button>
          <button type="button" class="btn ghost sm scheme-btn" data-scheme="none" data-i18n="common.map.schemeNone"></button>
        </div>
        <div class="biome-color-list" id="ns-avoid-list"></div>
        <div class="row">
          <button type="button" class="btn primary sm" data-choice="ok" data-i18n="noslime.avoidConfirm"></button>
          <button type="button" class="btn ghost sm" data-choice="cancel" data-i18n="common.dialog.cancel"></button>
        </div>
      </div>
    `;
    const list = dialog.querySelector('#ns-avoid-list')!;
    const schemeBar = dialog.querySelector('#ns-avoid-scheme')!;
    const totalBiomes = biomes.length;

    const syncDraft = () => {
      const boxes = list.querySelectorAll<HTMLInputElement>('input[type="checkbox"][data-id]');
      // Empty list (first paint / mid-rebuild) must not wipe the restored draft.
      if (!boxes.length) return;
      draft.clear();
      boxes.forEach((input) => {
        if (!input.checked) return;
        const id = Number(input.dataset.id);
        if (Number.isFinite(id)) draft.add(id);
      });
    };

    const bindDraftWatchers = () => {
      list.querySelectorAll<HTMLInputElement>('input[type="checkbox"][data-id]').forEach((input) => {
        input.addEventListener('change', () => {
          const id = Number(input.dataset.id);
          if (!Number.isFinite(id)) return;
          if (input.checked) draft.add(id);
          else draft.delete(id);
        });
      });
      list.querySelectorAll<HTMLButtonElement>('.biome-group-heading').forEach((button) => {
        button.addEventListener('click', () => {
          const section = button.closest<HTMLElement>('.biome-group-section');
          if (!section) return;
          const id = section.dataset.group || '';
          const next = !section.classList.contains('collapsed');
          section.classList.toggle('collapsed', next);
          button.setAttribute('aria-expanded', next ? 'false' : 'true');
          if (next) collapsed.add(id);
          else collapsed.delete(id);
        });
      });
    };

    const paintList = () => {
      syncDraft();
      schemeBar.querySelectorAll<HTMLButtonElement>('.scheme-btn').forEach((button) => {
        button.classList.toggle('active', button.dataset.scheme === scheme);
      });
      list.innerHTML = renderAvoidBiomeList(biomes, scheme, draft, collapsed);
      bindDraftWatchers();
    };

    paintList();
    applyI18n(dialog);
    modal.classList.add('show');

    schemeBar.querySelectorAll<HTMLButtonElement>('.scheme-btn').forEach((button) => {
      button.addEventListener('click', () => {
        const next = parseBiomeGroupScheme(button.dataset.scheme);
        if (next === scheme) return;
        scheme = next;
        this.setBiomeGroupScheme(next);
        paintList();
        applyI18n(schemeBar);
      });
    });
    dialog.querySelector('#ns-avoid-all')!.addEventListener('click', () => {
      list.querySelectorAll<HTMLInputElement>('input[type="checkbox"][data-id]').forEach((input) => {
        input.checked = true;
        const id = Number(input.dataset.id);
        if (Number.isFinite(id)) draft.add(id);
      });
    });
    dialog.querySelector('#ns-avoid-none')!.addEventListener('click', () => {
      list.querySelectorAll<HTMLInputElement>('input[type="checkbox"][data-id]').forEach((input) => {
        input.checked = false;
      });
      draft.clear();
    });

    await new Promise<void>((resolve) => {
      let closing = false;
      const finish = (ok: boolean) => {
        if (closing) return;
        syncDraft();
        if (ok && totalBiomes > 0 && draft.size >= totalBiomes) {
          // Keep the picker open; notice must stack above it (showNotice would
          // replace #dialog and wipe the biome list).
          void showStackedNotice(t('noslime.avoidAllBlocked'));
          return;
        }
        closing = true;
        modal.querySelector('.modal-stack-notice')?.remove();
        if (ok) {
          this.avoidIds = new Set(draft);
          this.updateAvoidSummary();
        }
        dialog.classList.remove('ns-avoid-dialog');
        modal.classList.remove('show');
        modal.onclick = null;
        resolve();
      };
      dialog.querySelectorAll<HTMLButtonElement>('button[data-choice]').forEach((button) => {
        button.addEventListener('click', (event) => {
          event.stopPropagation();
          finish(button.dataset.choice === 'ok');
        });
      });
      modal.onclick = (event) => {
        if (event.target === modal) finish(false);
      };
    });
  }

  private renderSeedBlock(): void {
    const host = this.root.querySelector('#ns-seed-block')!;
    if (this.seedMode === 'single') {
      host.innerHTML = `<div class="grid">
        <label data-i18n="common.search.seed"></label><input id="ns-seed" value="${escapeAttr(this.seed)}" />
      </div>`;
    } else {
      host.innerHTML = `<div class="grid">
        <label data-i18n="common.search.seeds"></label><button id="ns-file" type="button" class="btn ghost sm" data-i18n="common.search.pickFile"></button>
      </div><div class="hint" id="ns-file-name"></div>`;
      const fileName = host.querySelector('#ns-file-name');
      if (fileName && this.seedText) {
        const count = this.seedText.split(/\r?\n/).filter((line) => line.trim()).length;
        fileName.textContent = String(count);
      }
      host.querySelector('#ns-file')?.addEventListener('click', () => void this.pickFile());
    }
    applyI18n(host);
  }

  private render(): void {
    this.seedModeSelect.value = this.seedMode;
    this.version.value = this.versionGroup;
    this.renderSeedBlock();
    this.updateAvoidSummary();
    this.footer.innerHTML = `
      <div class="row">
        <button id="ns-start" type="button" class="btn primary" data-i18n="common.search.start" ${this.running || isOtherSearcherRunning('NoSlimeChunk') ? 'disabled' : ''}></button>
        <button id="ns-pause" type="button" class="btn amber" data-i18n="${this.paused ? 'common.search.resume' : 'common.search.pause'}" ${this.running ? '' : 'disabled'}></button>
        <button id="ns-stop" type="button" class="btn danger" data-i18n="common.search.stop" ${this.running ? '' : 'disabled'}></button>
      </div>
      <div class="progress-card">
        <div class="progress-top">
          <span class="progress-state"><span class="state-dot"></span><span id="ns-state"></span></span>
          <span class="progress-percent" id="ns-percent">0%</span>
        </div>
        <div class="progress-track"><div class="progress-fill" id="ns-bar"></div></div>
        <div class="progress-meta"><strong id="ns-progress"></strong></div>
        <div id="ns-elapsed" class="hint"></div>
        <div id="ns-eta" class="progress-estimate"></div>
      </div>
    `;
    this.footer.querySelector('#ns-start')?.addEventListener('click', () => void this.start());
    this.footer.querySelector('#ns-pause')?.addEventListener('click', () => void this.togglePause());
    this.footer.querySelector('#ns-stop')?.addEventListener('click', () => void call('noslimeStop'));
    applyI18n(this.root);
    applyRunLock(this.root, this.running, this.paused);
    if (this.lastStatus) this.paintStatus(this.lastStatus);
    initProgressCard(this.footer, 'ns');
  }

  private readFields(): void {
    const seed = this.root.querySelector<HTMLInputElement>('#ns-seed');
    if (seed) this.seed = seed.value.trim();
  }

  private async pickFile(): Promise<void> {
    const picked = await pickSeedListFile();
    if (!picked) return;
    this.seedText = picked.text;
    this.seedListPath = picked.path;
    const count = picked.text.split(/\r?\n/).filter((line: string) => line.trim()).length;
    const node = this.root.querySelector('#ns-file-name');
    if (node) node.textContent = String(count);
  }

  private async start(): Promise<void> {
    this.readFields();
    this.searchVersion = this.versionGroup;
    if (this.square.checked) this.applySquare();

    const minX = Number(this.minX.value);
    const maxX = Number(this.maxX.value);
    const minZ = Number(this.minZ.value);
    const maxZ = Number(this.maxZ.value);
    if (![minX, maxX, minZ, maxZ].every(Number.isFinite) || maxX < minX || maxZ < minZ) {
      showNotice(t('common.error.bad-bounds'));
      return;
    }
    const width = maxX - minX + 1;
    const height = maxZ - minZ + 1;
    if (
      width > WORLD_SIDE ||
      height > WORLD_SIDE ||
      minX < -WORLD_COORD ||
      maxX > WORLD_COORD ||
      minZ < -WORLD_COORD ||
      maxZ > WORLD_COORD
    ) {
      showNotice(t('common.error.area-too-large'));
      return;
    }

    const mc = versionResolve(this.searchVersion, this.versions);
    if (mc == null) {
      showNotice(t('common.error.unsupported-version'));
      return;
    }

    const range = this.readRangeConfig();
    this.rangeOuter.value = String(range.outer);
    if (range.exclude24 && range.outer <= RANGE_INNER) {
      showNotice(t('noslime.rangeOuterTooSmall'));
      return;
    }
    this.frozenRange = { ...range };
    this.results?.setNoSlimeRangeConfig(this.frozenRange);

    // Clear previous hits immediately so the list doesn't keep stale cards
    // while the host starts (and before the first poll can re-publish them).
    this.results?.clearNoSlime(this.searchVersion, this.seedMode === 'list');
    try {
      await call('noslimeStart', {
        mc,
        threads: Math.max(1, Math.min(256, Number(this.threads.value) || 1)),
        minArea: 0,
        biomeY: Math.max(-64, Math.min(319, Number(this.biomeY.value) || -63)),
        maxResults: MAX_RESULTS,
        minX,
        maxX,
        minZ,
        maxZ,
        outer: range.outer,
        outerSquare: range.square,
        excludeInner: range.exclude24,
        avoidIds: [...this.avoidIds],
        seeds: this.seedMode === 'list' ? this.seedText : this.seed,
      });
      this.running = true;
      this.paused = false;
      this.shownError = '';
      this.lastStatus = null;
      this.timer.start();
      this.lastStage = Number.NaN;
      this.render();
      this.poll();
    } catch (error) {
      showNotice(messageOf(error));
    }
  }

  private async togglePause(): Promise<void> {
    if (this.paused) {
      await call('noslimeResume');
      this.paused = false;
      this.timer.resume();
    } else {
      await call('noslimePause');
      this.paused = true;
      this.timer.pause();
    }
    this.render();
  }

  private poll(): void {
    window.clearInterval(this.pollTimer);
    this.pollTimer = window.setInterval(async () => {
      try {
        const status = await call<NoSlimeStatus>('noslimePoll');
        this.lastStatus = status;
        this.running = status.running;
        this.paused = status.paused;
        if (status.stage !== this.lastStage) {
          this.lastStage = status.stage;
          this.timer.markPhase();
        }
        this.paintStatus(status);
        this.results?.setNoSlimeHits(status.hits, this.searchVersion);
        // Stop only when the host job finished — not on a stale progress.done
        // while running is still true (that skipped the final hits on first run).
        if (!status.running && !status.paused) {
          window.clearInterval(this.pollTimer);
          this.timer.stop();
          this.running = false;
          this.paused = false;
          if (status.error && status.error !== this.shownError) {
            this.shownError = status.error;
            showNotice(messageOf(status.error));
          }
          this.render();
        }
      } catch {
        window.clearInterval(this.pollTimer);
        this.timer.stop();
        this.running = false;
      }
    }, 100);
  }

  private paintStatus(status: NoSlimeStatus): void {
    const progress = this.footer.querySelector('#ns-progress');
    const eta = this.footer.querySelector('#ns-eta');
    const elapsed = this.footer.querySelector('#ns-elapsed');
    const bar = this.footer.querySelector<HTMLElement>('#ns-bar');
    if (progress) progress.textContent = this.progressText(status);
    if (eta) eta.textContent = this.etaText(status);
    if (elapsed) {
      elapsed.textContent = t('common.searchExtra.elapsed', { time: formatDuration(this.timer.elapsed()) });
    }
    if (bar) {
      const pct = status.done
        ? 100
        : status.total > 0
          ? Math.min(100, (status.current / status.total) * 100)
          : 0;
      bar.style.width = `${pct}%`;
    }
    paintProgressCard(this.footer, 'ns', {
      state: status.error ? 'error' : status.done ? 'done' : this.running ? (this.paused ? 'paused' : 'running') : 'idle',
      stateText: status.error
        ? messageOf(status.error)
        : status.done
          ? t('common.search.completed')
          : this.running && this.paused
            ? t('common.search.paused')
            : this.running
              ? t('common.search.working')
              : t('common.search.start'),
    });
  }

  private progressText(status: NoSlimeStatus): string {
    const stage = t(`noslime.stage.${status.stage}`);
    const seeds =
      status.seedCount > 1
        ? `${t('common.search.seedOf', { index: status.seedIndex + 1, count: status.seedCount })} `
        : '';
    if (status.done && !status.error) return `${seeds}${t('common.search.completed')}`;
    const pct = status.total > 0 ? Math.min(100, Math.round((status.current / status.total) * 100)) : 0;
    const error = status.error ? ` ${messageOf(status.error)}` : '';
    return `${seeds}${stage} ${status.current}/${status.total} (${pct}%)${error}`;
  }

  private etaText(status: NoSlimeStatus): string {
    if (status.done || (!status.running && !status.paused)) return t('common.search.eta.completed');
    if (status.paused) return t('common.search.eta.paused');
    if (!(status.current > 0 && status.total > status.current)) return t('common.search.eta.calculating');
    const elapsed = this.timer.phaseElapsed();
    const remaining = elapsed * ((status.total - status.current) / status.current);
    if (!(remaining > 0) || !Number.isFinite(remaining)) return t('common.search.eta.calculating');
    return t('common.search.eta.remaining', { time: formatDuration(remaining) });
  }
}

function biomeGroupLabel(group: BiomeGroupDef): string {
  const key = `common.map.biomeGroup.${group.labelKey}`;
  const text = t(key);
  return text === key ? group.id : text;
}

function toBiomeHex(r: number, g: number, b: number): string {
  const byte = (v: number) => Math.max(0, Math.min(255, v | 0)).toString(16).padStart(2, '0');
  return `#${byte(r)}${byte(g)}${byte(b)}`;
}

function avoidBiomeRowHtml(row: AvoidBiomeRow, draft: Set<number>): string {
  const label = biomeLabel(row.name) || row.name;
  const checked = draft.has(row.id) ? 'checked' : '';
  return `<label class="check-row biome-avoid-row">
    <span class="biome-color-swatch-readonly" style="background:${toBiomeHex(row.r, row.g, row.b)}" aria-hidden="true"></span>
    <input type="checkbox" data-id="${row.id}" ${checked} />
    <span class="biome-color-name" title="${escapeText(row.name)}">${escapeText(label)}</span>
  </label>`;
}

function renderAvoidBiomeList(
  biomes: AvoidBiomeRow[],
  scheme: BiomeGroupSchemeId,
  draft: Set<number>,
  collapsed: Set<string>,
): string {
  const byName = new Map(biomes.map((row) => [row.name, row]));
  if (scheme === 'none') {
    return biomes
      .map((row) => ({ row, label: biomeLabel(row.name) || row.name }))
      .sort((a, b) => a.label.localeCompare(b.label, undefined, { sensitivity: 'base' }))
      .map(({ row }) => avoidBiomeRowHtml(row, draft))
      .join('');
  }

  const assigned = new Set<string>();
  const sections: Array<{ group: BiomeGroupDef; rows: AvoidBiomeRow[] }> = [];
  for (const group of groupsForScheme(scheme)) {
    const rows: AvoidBiomeRow[] = [];
    for (const name of sortBiomesInGroup(group.biomes, scheme)) {
      const row = byName.get(name);
      if (!row) continue;
      assigned.add(name);
      rows.push(row);
    }
    sections.push({ group, rows });
  }

  const leftovers = biomes.filter((row) => !assigned.has(row.name));
  if (leftovers.length) {
    const ordered = sortBiomesInGroup(
      leftovers.map((row) => row.name),
      scheme,
    )
      .map((name) => byName.get(name)!)
      .filter(Boolean);
    sections.push({
      group: { id: '__other__', labelKey: 'other', biomes: ordered.map((row) => row.name) },
      rows: ordered,
    });
  }

  return sections
    .filter(({ rows }) => rows.length)
    .map(({ group, rows }) => {
      const isCollapsed = collapsed.has(group.id);
      const label = biomeGroupLabel(group);
      return `<div class="biome-group-section${isCollapsed ? ' collapsed' : ''}" data-group="${escapeText(group.id)}">
        <button type="button" class="biome-group-heading" aria-expanded="${isCollapsed ? 'false' : 'true'}" title="${escapeText(label)}">
          <span class="biome-group-chevron" aria-hidden="true"></span>
          <span class="biome-group-title">${escapeText(label)}</span>
          <span class="biome-group-count">${rows.length}</span>
        </button>
        <div class="biome-group-body">
          ${rows.map((row) => avoidBiomeRowHtml(row, draft)).join('')}
        </div>
      </div>`;
    })
    .join('');
}

function formatDuration(ms: number): string {
  const total = Math.max(0, Math.round(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  return `${m}:${String(s).padStart(2, '0')}`;
}

function escapeAttr(value: string): string {
  return value.replaceAll('&', '&amp;').replaceAll('"', '&quot;');
}

function messageOf(error: unknown): string {
  const code = error instanceof Error ? error.message : String(error);
  const key = `common.error.${code}`;
  const text = t(key);
  return text === key ? code : text;
}
