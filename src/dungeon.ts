import { showNotice } from './dialog';
import { applyI18n, t } from './i18n';
import { call, type DungeonHit, type DungeonStatus } from './native';
import { applyForm, applyRunLock, captureForm, RunTimer, paintProgressCard, initProgressCard } from './panel-utils';
import type { ResultsColumn } from './results';
import { isOtherSearcherRunning } from './run-lock';
import { pickSeedListFile } from './search-seeds';
import { dungeonEngineFromMap, dungeonJumpMc } from './version-tiers';

type SeedMode = 'single' | 'list';
type DungeonMode = 'single' | 'multi';

const DEFAULT_SIDE = 1024;
/** Host tile edge; half of the previous 1024 default to cut peak memory per tile. */
const TILE_BLOCKS = 512;
/** Single-spawner mode: each axis of the search box must be ≤ this. */
const SINGLE_MAX_SIDE = 1024;
const WORLD_SIDE = 60000001;
const WORLD_COORD = 30000000;
/** Newest engine profile (UI label 26.3+; covers map 26.3 / 26.4). */
const DEFAULT_VERSION = '26.3';

/**
 * One dropdown row per generation bucket (newest first), matching geode.
 * Top tier is 26.3+ (engine 26.3) and stays compatible with map 26.4.
 */
const VERSION_GROUPS = [
  { engine: '26.3', map: '26.4', label: '26.3+' },
  { engine: '26.2', map: '26.2', label: '1.21.9~26.2' },
  { engine: '1.21.6', map: '1.21.6', label: '1.21.5~1.21.8' },
  { engine: '1.21.4', map: '1.21.4', label: '1.21.2~1.21.4' },
  { engine: '1.21.1', map: '1.21.1', label: '1.21~1.21.1' },
  { engine: '1.20.6', map: '1.20', label: '1.19.4~1.20.6' },
  { engine: '1.19.2', map: '1.19.2', label: '1.19~1.19.3' },
  { engine: '1.18.2', map: '1.18', label: '1.18.2' },
  { engine: '1.18.1', map: '1.18', label: '1.18~1.18.1' },
] as const;

function versionGroup(engine: string): (typeof VERSION_GROUPS)[number] | undefined {
  return VERSION_GROUPS.find((group) => group.engine === engine);
}

/** Resolve legacy session / free-text version labels onto an engine key. */
function coerceEngine(raw: string): string {
  if (VERSION_GROUPS.some((group) => group.engine === raw)) return raw;
  if (raw === '26.4' || raw === '26.3+' || raw === '26.3') return '26.3';
  return dungeonEngineFromMap(raw);
}

/** Jump target for a dungeon result; undefined keeps the current map version. */
export function dungeonMapVersion(engine: string, current: string): string | undefined {
  const group = versionGroup(coerceEngine(engine));
  const mapTarget = group?.map ?? engine;
  return dungeonJumpMc(coerceEngine(engine), current, mapTarget);
}

export class DungeonPanel {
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
  private modeSelect!: HTMLSelectElement;
  private minLinks!: HTMLInputElement;
  private seedModeSelect!: HTMLSelectElement;
  private seedMode: SeedMode = 'single';
  private mode: DungeonMode = 'single';
  private results: ResultsColumn | null = null;
  private onHits: ((hits: DungeonHit[]) => void) | null = null;
  private seed = '';
  private seedText = '';
  private seedListPath = '';
  private running = false;
  private paused = false;
  private pollTimer = 0;
  private readonly timer = new RunTimer();
  private lastStatus: DungeonStatus | null = null;
  private shownError = '';
  /** Engine key locked at search start (poll must not follow live dropdown / map sync). */
  private runVersion = DEFAULT_VERSION;

  constructor() {
    this.root = document.createElement('div');
    this.root.className = 'stack search-panel';
    this.root.innerHTML = `
      <div class="search-panel-body" id="dg-form">
        <div class="grid">
          <label data-i18n="common.search.seedMode"></label>
          <select id="dg-seed-mode">
            <option value="single" data-i18n="common.search.seedModeSingle"></option>
            <option value="list" data-i18n="common.search.seedModeList"></option>
          </select>
        </div>
        <div id="dg-seed-block"></div>
        <div class="grid">
          <label data-i18n="common.search.version"></label>
          <select id="dg-version"></select>
          <label data-i18n="common.search.threads"></label><input id="dg-threads" type="number" min="0" max="256" value="0" />
          <label data-i18n="common.search.minX"></label><input id="dg-minx" type="number" value="-512" />
          <label data-i18n="common.search.maxX"></label><input id="dg-maxx" type="number" value="511" />
          <label data-i18n="common.search.minZ"></label><input id="dg-minz" type="number" value="-512" />
          <label data-i18n="common.search.maxZ"></label><input id="dg-maxz" type="number" value="511" />
        </div>
        <div class="square-row">
          <label class="check-row"><input id="dg-square" type="checkbox" checked /><span data-i18n="common.search.square"></span></label>
          <input id="dg-side" type="number" value="${DEFAULT_SIDE}" />
        </div>
        <div class="row">
          <button id="dg-reset" type="button" class="btn ghost sm" data-i18n="common.search.reset"></button>
          <button id="dg-border" type="button" class="btn ghost sm" data-i18n="common.search.border"></button>
        </div>
        <div class="feature-group-title" data-i18n="dungeon.mobs"></div>
        <div class="features">
          <label class="check-row"><input id="dg-mob-skel" type="checkbox" checked /><span data-i18n="dungeon.mob.skeleton"></span></label>
          <label class="check-row"><input id="dg-mob-zom" type="checkbox" checked /><span data-i18n="dungeon.mob.zombie"></span></label>
          <label class="check-row"><input id="dg-mob-spi" type="checkbox" checked /><span data-i18n="dungeon.mob.spider"></span></label>
          <label class="check-row"><input id="dg-mob-cave" type="checkbox" checked /><span data-i18n="dungeon.mob.caveSpider"></span></label>
        </div>
        <div class="grid">
          <label data-i18n="dungeon.mode"></label>
          <select id="dg-mode">
            <option value="single" data-i18n="dungeon.modeSingle"></option>
            <option value="multi" data-i18n="dungeon.modeMulti"></option>
          </select>
          <label data-i18n="dungeon.minLinks"></label><input id="dg-min-links" type="number" min="2" max="64" value="2" />
        </div>
        <div class="hint" data-i18n="dungeon.help"></div>
      </div>
      <div class="search-panel-footer" id="dg-footer"></div>
    `;
    this.footer = this.root.querySelector('#dg-footer')!;
    this.version = this.root.querySelector('#dg-version')!;
    this.threads = this.root.querySelector('#dg-threads')!;
    this.minX = this.root.querySelector('#dg-minx')!;
    this.maxX = this.root.querySelector('#dg-maxx')!;
    this.minZ = this.root.querySelector('#dg-minz')!;
    this.maxZ = this.root.querySelector('#dg-maxz')!;
    this.square = this.root.querySelector('#dg-square')!;
    this.side = this.root.querySelector('#dg-side')!;
    this.modeSelect = this.root.querySelector('#dg-mode')!;
    this.minLinks = this.root.querySelector('#dg-min-links')!;
    this.seedModeSelect = this.root.querySelector('#dg-seed-mode')!;
    this.threads.value = String(navigator.hardwareConcurrency || 0);
    this.populateVersions();
    this.square.addEventListener('change', () => this.applySquare());
    this.side.addEventListener('input', () => this.applySquare());
    this.root.querySelector('#dg-reset')!.addEventListener('click', () => this.resetDefaultArea());
    this.root.querySelector('#dg-border')!.addEventListener('click', () => this.resetFullMap());
    this.modeSelect.addEventListener('change', () => {
      this.mode = this.modeSelect.value as DungeonMode;
      this.syncModeFields();
    });
    this.seedModeSelect.addEventListener('change', () => {
      this.seedMode = this.seedModeSelect.value as SeedMode;
      this.render();
    });
    this.applySquare();
    this.syncModeFields();
    this.render();
  }

  bindResults(results: ResultsColumn): void {
    this.results = results;
  }

  onDungeonHits(handler: (hits: DungeonHit[]) => void): void {
    this.onHits = handler;
  }

  exportState(): Record<string, unknown> {
    return {
      form: captureForm(this.root),
      seedMode: this.seedMode,
      mode: this.mode,
      seed: this.seed,
      seedText: this.seedText,
      seedListPath: this.seedListPath,
      version: this.selectedVersion(),
    };
  }

  importState(state: unknown): void {
    if (!state || typeof state !== 'object') return;
    const s = state as Record<string, unknown>;
    if (s.seedMode === 'single' || s.seedMode === 'list') this.seedMode = s.seedMode;
    if (s.mode === 'single' || s.mode === 'multi') this.mode = s.mode;
    if (typeof s.seed === 'string') this.seed = s.seed;
    if (typeof s.seedText === 'string') this.seedText = s.seedText;
    if (typeof s.seedListPath === 'string') this.seedListPath = s.seedListPath;
    applyForm(this.root, s);
    if (typeof s.version === 'string') {
      this.version.value = coerceEngine(s.version);
    }
    this.modeSelect.value = this.mode;
    this.syncModeFields();
    this.render();
    applyForm(this.root, s);
    if (typeof s.version === 'string') this.version.value = coerceEngine(s.version);
  }

  setSeedFromMap(seed: string): void {
    if (this.seedMode !== 'single') return;
    if (!seed.trim()) return;
    this.seed = seed.trim();
    const input = this.root.querySelector<HTMLInputElement>('#dg-seed');
    if (input) input.value = this.seed;
  }

  load(_versions?: unknown): Promise<void> {
    this.populateVersions();
    this.render();
    return Promise.resolve();
  }

  syncVersionFromMap(mapName: string): void {
    const engine = dungeonEngineFromMap(mapName);
    if (VERSION_GROUPS.some((group) => group.engine === engine)) {
      this.version.value = engine;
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
    const coerced = previous ? coerceEngine(previous) : DEFAULT_VERSION;
    this.version.value = VERSION_GROUPS.some((group) => group.engine === coerced)
      ? coerced
      : DEFAULT_VERSION;
  }

  private selectedVersion(): string {
    return coerceEngine(this.version.value || DEFAULT_VERSION);
  }

  private syncModeFields(): void {
    this.minLinks.disabled = this.mode !== 'multi';
  }

  private resetDefaultArea(): void {
    this.square.checked = true;
    this.side.value = String(DEFAULT_SIDE);
    this.applySquare();
    this.render();
  }

  private resetFullMap(): void {
    this.square.checked = true;
    this.side.value = String(WORLD_SIDE);
    this.applySquare();
    this.render();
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

  private renderSeedBlock(): void {
    const host = this.root.querySelector('#dg-seed-block')!;
    if (this.seedMode === 'single') {
      host.innerHTML = `<div class="grid">
        <label data-i18n="common.search.seed"></label><input id="dg-seed" value="${escapeAttr(this.seed)}" />
      </div>`;
    } else {
      host.innerHTML = `<div class="grid">
        <label data-i18n="common.search.seeds"></label><button id="dg-file" type="button" class="btn ghost sm" data-i18n="common.search.pickFile"></button>
      </div><div class="hint" id="dg-file-name"></div>`;
      const fileName = host.querySelector('#dg-file-name');
      if (fileName && this.seedText) {
        const count = this.seedText.split(/\r?\n/).filter((line) => line.trim()).length;
        fileName.textContent = String(count);
      }
      host.querySelector('#dg-file')?.addEventListener('click', () => void this.pickFile());
    }
    applyI18n(host);
  }

  private async pickFile(): Promise<void> {
    try {
      const picked = await pickSeedListFile();
      if (!picked) return;
      this.seedText = picked.text;
      this.seedListPath = picked.path;
      this.render();
    } catch (error) {
      showNotice(messageOf(error));
    }
  }

  private readFields(): void {
    if (this.seedMode === 'single') {
      const input = this.root.querySelector<HTMLInputElement>('#dg-seed');
      if (input) this.seed = input.value.trim();
    }
  }

  private render(): void {
    this.seedModeSelect.value = this.seedMode;
    this.modeSelect.value = this.mode;
    this.syncModeFields();
    this.renderSeedBlock();
    this.footer.innerHTML = `
      <div class="row">
        <button id="dg-start" type="button" class="btn primary" data-i18n="common.search.start" ${this.running || isOtherSearcherRunning('Dungeon') ? 'disabled' : ''}></button>
        <button id="dg-pause" type="button" class="btn amber" data-i18n="${this.paused ? 'common.search.resume' : 'common.search.pause'}" ${this.running ? '' : 'disabled'}></button>
        <button id="dg-stop" type="button" class="btn danger" data-i18n="common.search.stop" ${this.running ? '' : 'disabled'}></button>
      </div>
      <div class="progress-card">
        <div class="progress-top">
          <span class="progress-state"><span class="state-dot"></span><span id="dg-state"></span></span>
          <span class="progress-percent" id="dg-percent">0%</span>
        </div>
        <div class="progress-track"><div class="progress-fill" id="dg-bar"></div></div>
        <div class="progress-meta"><strong id="dg-progress"></strong></div>
        <div id="dg-elapsed" class="hint"></div>
        <div id="dg-eta" class="progress-estimate"></div>
      </div>
    `;
    this.footer.querySelector('#dg-start')?.addEventListener('click', () => void this.start());
    this.footer.querySelector('#dg-pause')?.addEventListener('click', () => void this.togglePause());
    this.footer.querySelector('#dg-stop')?.addEventListener('click', () => void call('dungeonStop'));
    applyI18n(this.root);
    applyRunLock(this.root, this.running, this.paused);
    if (this.lastStatus) this.paintStatus(this.lastStatus);
    else initProgressCard(this.footer, 'dg');
  }

  private checked(id: string): boolean {
    return !!this.root.querySelector<HTMLInputElement>(`#${id}`)?.checked;
  }

  private async start(): Promise<void> {
    this.readFields();
    this.mode = this.modeSelect.value as DungeonMode;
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
    if (this.mode === 'single' && (width > SINGLE_MAX_SIDE || height > SINGLE_MAX_SIDE)) {
      showNotice(t('dungeon.singleAreaMax', { max: SINGLE_MAX_SIDE }));
      return;
    }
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

    try {
      this.runVersion = this.selectedVersion();
      await call('dungeonStart', {
        seeds: this.seedMode === 'list' ? this.seedText : this.seed,
        version: this.runVersion,
        minX,
        maxX,
        minZ,
        maxZ,
        threads: Math.max(0, Math.min(256, Number(this.threads.value) || 0)),
        tileBlocks: TILE_BLOCKS,
        mode: this.mode === 'multi' ? 1 : 0,
        minLinks: Math.max(2, Number(this.minLinks.value) || 2),
        allowSkeleton: this.checked('dg-mob-skel'),
        allowZombie: this.checked('dg-mob-zom'),
        allowSpider: this.checked('dg-mob-spi'),
        allowCaveSpider: this.checked('dg-mob-cave'),
        allowNormal: true,
        allowDeep: true,
        sourceDungeon: true,
        sourceMineshaft: true,
      });
      this.results?.clearDungeon(this.mode === 'multi', this.runVersion);
      this.onHits?.([]);
      this.running = true;
      this.paused = false;
      this.shownError = '';
      this.lastStatus = null;
      this.timer.start();
      this.render();
      this.poll();
    } catch (error) {
      showNotice(messageOf(error));
    }
  }

  private async togglePause(): Promise<void> {
    if (this.paused) {
      await call('dungeonResume');
      this.paused = false;
      this.timer.resume();
    } else {
      await call('dungeonPause');
      this.paused = true;
      this.timer.pause();
    }
    this.render();
  }

  private poll(): void {
    window.clearInterval(this.pollTimer);
    this.pollTimer = window.setInterval(async () => {
      try {
        const status = await call<DungeonStatus>('dungeonPoll');
        this.lastStatus = status;
        this.running = status.running;
        this.paused = status.paused;
        this.paintStatus(status);
        // Hits are only filled after every tile finishes (not per-tile).
        if (status.done) {
          this.results?.setDungeonHits(status.hits, this.mode === 'multi', this.runVersion);
          this.onHits?.(status.hits);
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

  private paintStatus(status: DungeonStatus): void {
    const progress = this.footer.querySelector('#dg-progress');
    const eta = this.footer.querySelector('#dg-eta');
    const elapsed = this.footer.querySelector('#dg-elapsed');
    const bar = this.footer.querySelector<HTMLElement>('#dg-bar');
    if (progress) {
      const seeds =
        status.seedCount > 1
          ? `${t('common.search.seedOf', { index: status.seedIndex + 1, count: status.seedCount })} `
          : '';
      const tiles =
        status.tiled && status.tileTotal > 0
          ? t('dungeon.tileProgress', { done: status.tileIndex, total: status.tileTotal })
          : '';
      progress.textContent = status.done && !status.error
        ? `${seeds}${t('common.search.completed')}`
        : `${seeds}${tiles}${status.error ? ` ${messageOf(status.error)}` : ''}`;
    }
    if (eta) eta.textContent = this.etaText(status);
    if (elapsed) {
      elapsed.textContent = t('common.searchExtra.elapsed', { time: formatDuration(this.timer.elapsed()) });
    }
    if (bar) {
      const pct = status.done
        ? 100
        : status.tileTotal > 0
          ? Math.min(100, (status.tileIndex / status.tileTotal) * 100)
          : 0;
      bar.style.width = `${pct}%`;
    }
    paintProgressCard(this.footer, 'dg', {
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

  private etaText(status: DungeonStatus): string {
    if (status.done) return t('common.search.eta.completed');
    if (status.pausePending) return t('common.search.stoppingEta');
    if (status.paused) return t('common.search.eta.paused');
    if (status.tileIndex > 0 && status.tileTotal > status.tileIndex) {
      const elapsed = this.timer.elapsed();
      const remaining = elapsed * ((status.tileTotal - status.tileIndex) / status.tileIndex);
      if (remaining > 0 && Number.isFinite(remaining)) {
        return t('common.search.eta.remaining', { time: formatDuration(remaining) });
      }
    }
    return t('common.search.eta.calculating');
  }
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
