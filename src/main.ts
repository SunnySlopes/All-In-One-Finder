import './style.css';
import { escapeText } from './dialog';
import { applyI18n, locale, onLocale, setLocale, t, type LocaleId } from './i18n';
import { MapView } from './map';
import { FlowerPanel } from './flower';
import { FortressPanel } from './fortress';
import { GeodePanel } from './geode';
import { MonumentPanel } from './monument';
import { call, type FeatureInfo, type McVersion } from './native';
import {
  applyThemeToDom,
  storeTheme,
  storedTheme,
  systemTheme,
  type ThemeId,
} from './theme';
import { BiomeColorPanel } from './biome-colors';
import { ResultsColumn } from './results';
import { RiverPanel } from './river';
import { SearchPanel } from './search';
import { DungeonPanel } from './dungeon';
import { NoSlimePanel } from './noslime';
import { SlimePanel } from './slime';
import { TrialPanel } from './trial';
import { WitchPanel } from './witch';
import { onRunLockChange, runLockOwner } from './run-lock';
import { SEARCHER_ITEMS, type SearcherId } from './searchers';
import {
  injectSharedSeed,
  resolveSharedSeed,
  type SharedSearchSeed,
} from './search-seeds';
import { serializeSession, type MapSessionData } from './session';

const app = document.querySelector<HTMLElement>('#app')!;
app.innerHTML = `
  <header id="menubar">
    <button type="button" class="brand-mark" id="map-home" data-i18n-title="common.searcher.map" data-i18n-aria-label="common.searcher.map"><img src="/icon.png" alt="" draggable="false" /></button>
    <nav id="searcher-bar" class="app-tabs" role="tablist" data-i18n-aria-label="common.map.searchersLabel"></nav>
    <div class="topbar-actions">
      <button type="button" class="mini-btn" id="theme-toggle" aria-label="theme"></button>
      <button type="button" class="mini-btn" id="lang-toggle" aria-label="language"></button>
      <button type="button" class="mini-btn" id="about-toggle" data-i18n-title="common.about.title"></button>
    </div>
  </header>
  <div id="workspace">
    <aside id="sidebar"><div id="panel"></div></aside>
    <div class="col-resizer" data-resize="sidebar" data-i18n-title="common.map.resize"></div>
    <div id="results-host"></div>
    <div class="col-resizer" data-resize="results" data-i18n-title="common.map.resize"></div>
    <div id="stage"></div>
  </div>
  <div id="modal"><div id="dialog"></div></div>
  <div id="toast-host" class="toast-host"></div>
`;

const panel = document.querySelector('#panel')!;
const resultsHost = document.querySelector<HTMLElement>('#results-host')!;
const searcherBar = document.querySelector('#searcher-bar')!;
/** 顶栏左侧的品牌图标：点击回到地图（地图不再占用独立 Tab）。 */
const mapHome = document.querySelector<HTMLButtonElement>('#map-home')!;
const sidebar = document.querySelector<HTMLElement>('#sidebar')!;
const map = new MapView();
const search = new SearchPanel();
const slime = new SlimePanel();
const noslime = new NoSlimePanel();
const dungeon = new DungeonPanel();
const witch = new WitchPanel();
const flower = new FlowerPanel();
const trial = new TrialPanel();
const geode = new GeodePanel();
const river = new RiverPanel();
const fortressCross = new FortressPanel('cross');
const fortressSpan = new FortressPanel('span');
const monumentDouble = new MonumentPanel('double');
const monumentMulti = new MonumentPanel('multi');
const results = new ResultsColumn(map);
const biomeColors = new BiomeColorPanel(map, (data) => {
  void applyImportedSession(data);
});
resultsHost.append(results.root, biomeColors.root);
// 地图页与其它页的「前往坐标」X/Z 双向同步（同一侧栏两套输入框）。
results.onJumpCoordsChange = (x, z) => biomeColors.setJumpCoords(x, z, false);
biomeColors.onJumpCoordsChange = (x, z) => results.setJumpCoords(x, z, false);
map.root.querySelector('#map-session-import')!.addEventListener('click', () => void biomeColors.importSession());
map.root.querySelector('#map-session-export')!.addEventListener('click', () => void biomeColors.exportSession());
map.root.querySelector('#map-cmap-import')!.addEventListener('click', () => void biomeColors.importColormap());
map.root.querySelector('#map-cmap-export')!.addEventListener('click', () => void biomeColors.exportColormap());
search.bindResults(results);
slime.bindResults(results);
noslime.bindResults(results);
noslime.bindBiomeGroupScheme(
  () => biomeColors.getScheme(),
  (scheme) => void biomeColors.setScheme(scheme),
);
dungeon.bindResults(results);
witch.bindResults(results);
flower.bindResults(results);
trial.bindResults(results);
geode.bindResults(results);
river.bindResults(results);
fortressCross.bindResults(results);
fortressSpan.bindResults(results);
monumentDouble.bindResults(results);
monumentMulti.bindResults(results);
map.mountCanvas(document.querySelector('#stage')!);
search.onNavigate = (id) => show(id);
river.onNavigate = (id) => show(id);
witch.getLargeBiomes = () => map.getLargeBiomes();

let current: SearcherId = 'map';

// 全局“仅一个搜索”占用释放时，重新渲染当前页以恢复 Start 按钮。
// 占用开始时不需要刷新：开始搜索的页就是当前页，其它页里的 Start 在 show() 时
// 已经按占用状态渲染成 disabled。
let hadRunLock = false;
onRunLockChange(() => {
  const owned = runLockOwner() !== null;
  if (hadRunLock && !owned) refreshPanel(current);
  hadRunLock = owned;
});

/** 存档中一并保存每个搜索器当前填写的条件。 */
function collectSearcherStates(): Record<string, unknown> {
  return {
    ...search.exportStates(),
    SlimeChunk: slime.exportState(),
    NoSlimeChunk: noslime.exportState(),
    Dungeon: dungeon.exportState(),
    LowYSwampHut: witch.exportState(),
    FlowerFarm: flower.exportState(),
    TrialSpawner: trial.exportState(),
    BuddingAmethyst: geode.exportState(),
    River: river.exportState(),
    NetherFortressCross: fortressCross.exportState(),
    NetherFortressOverall: fortressSpan.exportState(),
    DoubleMonument: monumentDouble.exportState(),
    MultiMonument: monumentMulti.exportState(),
  };
}

function sessionSnapshot(): MapSessionData {
  // 页面级状态（主题/语言）由 setSessionExtraProvider 注入 exportSnapshot，
  // 因此 map 自身触发的存档与宿主定时保存写出的字段一致。
  return map.exportSnapshot();
}

function applySearcherStates(states: unknown, shared?: SharedSearchSeed, mapSeed = ''): void {
  if (!states || typeof states !== 'object') return;
  const saved = states as Record<string, unknown>;
  const seed = mapSeed.trim() || '0';
  const withShared = (state: unknown) => (shared ? injectSharedSeed(state, shared, seed) : state);
  const forSearch = shared
    ? {
        ...saved,
        LowYDripstoneCave: withShared(saved.LowYDripstoneCave),
        LowYPitDripstoneCave: withShared(saved.LowYPitDripstoneCave),
      }
    : saved;
  search.importStates(forSearch);
  slime.importState(withShared(saved.SlimeChunk));
  noslime.importState(withShared(saved.NoSlimeChunk));
  dungeon.importState(withShared(saved.Dungeon));
  witch.importState(withShared(saved.LowYSwampHut));
  flower.importState(withShared(saved.FlowerFarm));
  trial.importState(withShared(saved.TrialSpawner));
  geode.importState(withShared(saved.BuddingAmethyst));
  river.importState(withShared(saved.River));
  fortressCross.importState(withShared(saved.NetherFortressCross));
  fortressSpan.importState(withShared(saved.NetherFortressOverall));
  monumentDouble.importState(withShared(saved.DoubleMonument));
  monumentMulti.importState(withShared(saved.MultiMonument));
}

async function applyImportedSession(data: MapSessionData): Promise<void> {
  const shared = await resolveSharedSeed({
    seedMode: data.seedMode === 'list' ? 'list' : 'single',
    seedText: data.seedText || '',
    seedListPath: data.seedListPath || '',
  });
  data.seedMode = shared.seedMode;
  data.seedText = shared.seedText;
  data.seedListPath = shared.seedListPath;
  map.applySnapshot(data);
  applySearcherStates(data.searchers, shared, data.seed);
  adoptSessionTheme(data.theme);
  adoptSessionLocale(data.locale);
  biomeColors.applyScheme(data.biomeGroupScheme);
  pushSeedToSingleTabs(map.getSeed());
}

map.setSearcherStateProvider(collectSearcherStates);
// 主题/语言属于页面级状态：注入到 map 的存档快照里，避免 map 自己的
// writeSession 与宿主定时保存写出不一致的 session 文件。
map.setSessionExtraProvider(() => ({
  theme: currentTheme,
  locale: locale(),
  biomeGroupScheme: biomeColors.getScheme(),
}));

/**
 * 每个搜索 tab 共用同一套种子同步接口；集中列出一次，
 * 避免在“地图改种子 / 载入存档 / 启动恢复”三处各抄一份 11 行调用。
 */
const SEED_SYNC_PANELS = [
  search,
  slime,
  noslime,
  dungeon,
  witch,
  flower,
  trial,
  geode,
  river,
  fortressCross,
  fortressSpan,
  monumentDouble,
  monumentMulti,
] as const;

/** 地图种子变化时，只同步到当前为“单种子”来源的搜索 tab。 */
function pushSeedToSingleTabs(seed: string): void {
  const value = seed.trim();
  if (!value) return;
  for (const panel of SEED_SYNC_PANELS) panel.setSeedFromMap(value);
}

map.onSeedChange = (seed) => pushSeedToSingleTabs(seed);

/** Sync searcher version dropdowns with the map version display. */
function syncSearcherVersionsFromMap(versionName?: string): void {
  const name = versionName || map.getVersionName();
  if (!name) return;
  search.syncVersionFromMap(name);
  slime.syncVersionFromMap(name);
  noslime.syncVersionFromMap(name);
  dungeon.syncVersionFromMap(name);
  witch.syncVersionFromMap(name);
  flower.syncVersionFromMap(name);
  trial.syncVersionFromMap(name);
  geode.syncVersionFromMap(name);
  river.syncVersionFromMap(name);
}

map.onVersionChange = (versionName) => syncSearcherVersionsFromMap(versionName);

// 原生宿主在关闭窗口前调用它，把当前地图状态同步落盘，避免异步 session 写入被关闭流程截断。
window.__AIO_SESSION_B64__ = () => {
  if (!map.hasLoaded()) return '';
  const bytes = new TextEncoder().encode(serializeSession(sessionSnapshot()));
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
};

// 单种子页面改种子：失焦或回车后，同步地图画布和其他所有单种子 tab。
panel.addEventListener('change', (event) => {
  if (current === 'map') return; // 地图自己的 onSeedChange 已处理
  const input = event.target;
  if (!(input instanceof HTMLInputElement) || !input.id.endsWith('-seed')) return;
  const mode = panel.querySelector<HTMLSelectElement>('select[id$="-seed-mode"]');
  if (mode && mode.value !== 'single') return;
  const seed = input.value.trim();
  if (!seed) return;
  map.setSeed(seed, false);
  pushSeedToSingleTabs(seed);
});

panel.addEventListener('keydown', (event) => {
  if (current === 'map') return;
  const input = event.target;
  if (!(input instanceof HTMLInputElement) || !input.id.endsWith('-seed')) return;
  if ((event as KeyboardEvent).key !== 'Enter') return;
  event.preventDefault();
  input.dispatchEvent(new Event('change', { bubbles: true }));
});

// 输入过程中先同步到 session；用户不按回车直接关窗口也不会丢掉新种子。
panel.addEventListener('input', (event) => {
  if (current === 'map') return;
  const input = event.target;
  if (!(input instanceof HTMLInputElement) || !input.id.endsWith('-seed')) return;
  const mode = panel.querySelector<HTMLSelectElement>('select[id$="-seed-mode"]');
  if (mode && mode.value !== 'single') return;
  const seed = input.value.trim();
  if (seed) map.setSeedDraft(seed);
});

function setWindowTitle(): void {
  // Secondary mark is fixed (not i18n): language toggles only refresh the app title.
  let title = t('common.app.title');
  if (window.aio?.secondaryInstance) title += ' [Dummy]';
  document.title = title;
  window.aio?.setTitle(title);
}

function searcherIcon(icon: string | undefined): string {
  if (!icon) return '<span class="searcher-icon searcher-icon-empty" aria-hidden="true"></span>';
  return `<img class="searcher-icon" src="/icons/${icon}.png" alt="" draggable="false" />`;
}

function paintSearcherBar(): void {
  searcherBar.innerHTML = SEARCHER_ITEMS.map(
    (item) =>
      `<button type="button" data-searcher="${item.id}" role="tab" aria-selected="${item.id === current}" ${item.enabled ? '' : 'disabled'} class="tab ${item.id === current ? 'active' : ''}">${searcherIcon(item.icon)}<span data-i18n="common.searcher.${item.id}"></span></button>`,
  ).join('');
  searcherBar.querySelectorAll<HTMLButtonElement>('[data-searcher]').forEach((button) => {
    button.addEventListener('click', () => {
      const id = button.dataset.searcher as SearcherId;
      const meta = SEARCHER_ITEMS.find((item) => item.id === id);
      if (!meta?.enabled) return;
      show(id);
    });
  });
  applyI18n(searcherBar);
}

/* ---- 语言切换：单按钮循环（参考项目的 syncLangLabel 风格） ---- */
const langToggle = document.querySelector<HTMLButtonElement>('#lang-toggle')!;
function syncLangLabel(): void {
  // 按钮显示"将要切换到的语言"，与参考项目一致
  langToggle.textContent = locale() === 'zh' ? 'EN' : '中文';
  langToggle.dataset.i18nTitle = 'common.menu.language';
  langToggle.title = t('common.menu.language');
}
langToggle.addEventListener('click', () => {
  setLocale(locale() === 'zh' ? 'en' : 'zh');
  syncLangLabel();
  syncAboutLabel();
  setWindowTitle();
  paintSearcherBar();
  map.saveNow();
});

/* ---- About 按钮：放在语言切换右侧（原生菜单栏移除后由它承担）---- */
const aboutToggle = document.querySelector<HTMLButtonElement>('#about-toggle')!;
function syncAboutLabel(): void {
  aboutToggle.textContent = '?';
  aboutToggle.title = t('common.about.title');
  aboutToggle.setAttribute('aria-label', t('common.about.title'));
}
aboutToggle.addEventListener('click', () => showAbout());

/* ---- 明暗主题切换（决策 6、12） ---- */
const themeToggle = document.querySelector<HTMLButtonElement>('#theme-toggle')!;

/** 当前主题。既写 DOM，也写 localStorage，供本次运行与下次启动使用。 */
let currentTheme: ThemeId = storedTheme() ?? systemTheme();

function paintThemeButton(theme: ThemeId): void {
  // 按钮显示"将要切换到的主题"
  themeToggle.textContent = theme === 'dark' ? '☀' : '☾';
  themeToggle.title = theme === 'dark' ? 'Light' : 'Dark';
  themeToggle.setAttribute('aria-label', themeToggle.title);
}

function applyTheme(theme: ThemeId): void {
  currentTheme = theme;
  applyThemeToDom(theme);
  paintThemeButton(theme);
}

function setTheme(theme: ThemeId): void {
  applyTheme(theme);
  storeTheme(theme);
}

/** 供存档读写：当前主题。 */
export function getTheme(): ThemeId {
  return currentTheme;
}

/** 由存档恢复主题（跨 session 沿用用户上次的选择）。 */
export function adoptSessionTheme(theme: ThemeId | undefined): void {
  if (theme === 'dark' || theme === 'light') setTheme(theme);
}

/** 由存档恢复语言（优先于本地记录；旧存档没有该字段时保持当前选择）。 */
export function adoptSessionLocale(localeId: LocaleId | undefined): void {
  if (localeId !== 'zh' && localeId !== 'en') return;
  setLocale(localeId);
  syncLangLabel();
  syncAboutLabel();
  setWindowTitle();
  paintSearcherBar();
}

applyTheme(currentTheme);
themeToggle.addEventListener('click', () => {
  const next: ThemeId =
    document.documentElement.getAttribute('data-theme') === 'light' ? 'dark' : 'light';
  setTheme(next);
  map.saveNow();
});

function showAbout(): void {
  const modal = document.querySelector<HTMLElement>('#modal')!;
  const dialog = document.querySelector<HTMLElement>('#dialog')!;
  dialog.innerHTML = `
    <strong>${escapeText(t('common.about.title'))}</strong>
    <div class="about-body">${escapeText(t('common.about.body')).replaceAll('\n', '<br>')}</div>
    <div class="row"><button type="button" id="about-close" data-i18n="common.dialog.close"></button></div>
  `;
  applyI18n(dialog);
  modal.classList.add('show');
  const close = () => {
    modal.classList.remove('show');
    modal.onclick = null;
  };
  dialog.querySelector('#about-close')!.addEventListener('click', (event) => {
    event.stopPropagation();
    close();
  });
  modal.onclick = (event) => {
    if (event.target === modal) close();
  };
}

function showMiddleColumn(which: SearcherId): void {
  const onMap = which === 'map';
  results.root.hidden = onMap;
  biomeColors.root.hidden = !onMap;
}

function show(which: SearcherId): void {
  current = which;
  // Tab 主题色入口（决策 1）：CSS 用 #app[data-searcher] 覆盖 --accent*。
  app.dataset.searcher = which;
  // 地图不再占 Tab，改由品牌图标承载；这里同步它的激活态。
  mapHome.classList.toggle('active', which === 'map');
  showMiddleColumn(which);
  if (which === 'map') {
    map.commitDraft();
    panel.replaceChildren(map.root);
  } else if (which === 'LowYDripstoneCave' || which === 'LowYPitDripstoneCave') {
    // 先恢复该页自己的表单，再套用联动种子。顺序反了的话，
    // 大坑/溶洞各自存档里的旧种子会把刚同步的值盖掉。
    search.setSearcher(which);
    search.setSeedFromMap(map.getSeed());
    panel.replaceChildren(search.root);
  } else if (which === 'SlimeChunk') {
    slime.setSeedFromMap(map.getSeed());
    panel.replaceChildren(slime.root);
  } else if (which === 'NoSlimeChunk') {
    noslime.setSeedFromMap(map.getSeed());
    panel.replaceChildren(noslime.root);
  } else if (which === 'Dungeon') {
    dungeon.setSeedFromMap(map.getSeed());
    panel.replaceChildren(dungeon.root);
  } else if (which === 'LowYSwampHut') {
    witch.setSeedFromMap(map.getSeed());
    panel.replaceChildren(witch.root);
  } else if (which === 'FlowerFarm') {
    flower.setSeedFromMap(map.getSeed());
    panel.replaceChildren(flower.root);
  } else if (which === 'TrialSpawner') {
    trial.setSeedFromMap(map.getSeed());
    panel.replaceChildren(trial.root);
  } else if (which === 'BuddingAmethyst') {
    geode.setSeedFromMap(map.getSeed());
    panel.replaceChildren(geode.root);
  } else if (which === 'River') {
    river.setSeedFromMap(map.getSeed());
    panel.replaceChildren(river.root);
  } else if (which === 'NetherFortressCross') {
    fortressCross.setSeedFromMap(map.getSeed());
    panel.replaceChildren(fortressCross.root);
  } else if (which === 'NetherFortressOverall') {
    fortressSpan.setSeedFromMap(map.getSeed());
    panel.replaceChildren(fortressSpan.root);
  } else if (which === 'DoubleMonument') {
    monumentDouble.setSeedFromMap(map.getSeed());
    panel.replaceChildren(monumentDouble.root);
  } else if (which === 'MultiMonument') {
    monumentMulti.setSeedFromMap(map.getSeed());
    panel.replaceChildren(monumentMulti.root);
  } else {
    return;
  }
  results.setViewTab(which);
  paintSearcherBar();
  applyI18n();
  results.refresh();
  refreshPanel(which);
}

/** 重新渲染某个搜索器的页脚/表单；用于切 Tab 和全局占用状态变化。 */
function refreshPanel(which: SearcherId): void {
  if (which === 'map') map.refreshText();
  else if (which === 'LowYDripstoneCave' || which === 'LowYPitDripstoneCave') search.refresh();
  else if (which === 'SlimeChunk') slime.refresh();
  else if (which === 'NoSlimeChunk') noslime.refresh();
  else if (which === 'Dungeon') dungeon.refresh();
  else if (which === 'LowYSwampHut') witch.refresh();
  else if (which === 'FlowerFarm') flower.refresh();
  else if (which === 'TrialSpawner') trial.refresh();
  else if (which === 'BuddingAmethyst') geode.refresh();
  else if (which === 'River') river.refresh();
  else if (which === 'NetherFortressCross') fortressCross.refresh();
  else if (which === 'NetherFortressOverall') fortressSpan.refresh();
  else if (which === 'DoubleMonument') monumentDouble.refresh();
  else if (which === 'MultiMonument') monumentMulti.refresh();
}

function setupColumnResize(): void {
  const widths = loadColumnWidths();
  sidebar.style.width = `${widths.sidebar}px`;
  resultsHost.style.width = `${widths.results}px`;

  document.querySelectorAll<HTMLElement>('.col-resizer').forEach((handle) => {
    handle.addEventListener('pointerdown', (event) => {
      event.preventDefault();
      const target = handle.dataset.resize === 'sidebar' ? sidebar : resultsHost;
      const startX = event.clientX;
      const startW = target.getBoundingClientRect().width;
      handle.classList.add('active');
      const onMove = (move: PointerEvent) => {
        const next = Math.round(startW + (move.clientX - startX));
        const clamped = Math.min(560, Math.max(180, next));
        target.style.width = `${clamped}px`;
      };
      const onUp = () => {
        handle.classList.remove('active');
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        saveColumnWidths();
      };
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
    });
  });
}

function loadColumnWidths(): { sidebar: number; results: number } {
  try {
    const raw = localStorage.getItem('aio.columns');
    if (raw) {
      const data = JSON.parse(raw) as { sidebar?: number; results?: number };
      return {
        sidebar: clampWidth(data.sidebar, 300),
        results: clampWidth(data.results, 300),
      };
    }
  } catch {
    /* ignore */
  }
  return { sidebar: 300, results: 300 };
}

function saveColumnWidths(): void {
  const data = {
    sidebar: Math.round(sidebar.getBoundingClientRect().width),
    results: Math.round(resultsHost.getBoundingClientRect().width),
  };
  localStorage.setItem('aio.columns', JSON.stringify(data));
}

function clampWidth(value: number | undefined, fallback: number): number {
  if (!Number.isFinite(value)) return fallback;
  return Math.min(560, Math.max(180, Number(value)));
}

onLocale(() => {
  applyI18n();
  map.refreshText();
  search.refresh();
  slime.refresh();
  noslime.refresh();
  dungeon.refresh();
  witch.refresh();
  flower.refresh();
  trial.refresh();
  geode.refresh();
  river.refresh();
  fortressCross.refresh();
  fortressSpan.refresh();
  monumentDouble.refresh();
  monumentMulti.refresh();
  results.refresh();
  biomeColors.refresh();
  paintSearcherBar();
  syncLangLabel();
  syncAboutLabel();
  setWindowTitle();
});

window.aio?.onShowAbout?.(() => showAbout());

mapHome.addEventListener('click', () => show('map'));

setupColumnResize();
paintSearcherBar();
syncLangLabel();
syncAboutLabel();
show('map');
applyI18n();
window.addEventListener('load', () => setWindowTitle());
setWindowTitle();

void Promise.all([call<McVersion[]>('versions'), call<FeatureInfo[]>('features')])
  .then(([versions, features]) => {
    search.load(versions);
    slime.load(versions);
    noslime.load(versions);
    witch.load();
    flower.load(versions);
    trial.load();
    geode.load(versions);
    river.load(versions);
    fortressCross.load(versions);
    fortressSpan.load(versions);
    monumentDouble.load(versions);
    monumentMulti.load(versions);
    // Push session colormap before the first tile schedule so the first paint
    // already uses the right colours (avoids clear-then-reload flash).
    void biomeColors.prepareNative().then(() =>
      Promise.all([dungeon.load(versions), map.load(versions, features)]).then(async ([, session]) => {
        pushSeedToSingleTabs(map.getSeed());
        // Default searcher tiers from the map; session searchers overwrite when present.
        // Await dungeon.load above so version options exist before sync/session apply.
        syncSearcherVersionsFromMap();
        const shared = session
          ? await resolveSharedSeed({
              seedMode: session.seedMode === 'list' ? 'list' : 'single',
              seedText: session.seedText || '',
              seedListPath: session.seedListPath || '',
            })
          : undefined;
        applySearcherStates(session?.searchers, shared, session?.seed || map.getSeed());
        // 存档里带了主题/语言就沿用（跨 session 记住用户上次的选择）；
        // 旧存档没有这些字段时保留本次启动已确定的值（本地记录或系统）。
        adoptSessionTheme(session?.theme);
        adoptSessionLocale(session?.locale);
        await biomeColors.load();
        biomeColors.applyScheme(session?.biomeGroupScheme);
        // 搜索器条件已恢复：补写一次，完成旧 session → 去重格式的迁移。
        if (session) map.saveNow();
      }),
    );
    applyI18n();
    map.refreshText();
    results.refresh();
    biomeColors.refresh();
  })
  .catch((error) => {
    panel.insertAdjacentHTML('afterbegin', `<div class="hint">${t('common.error.native')} ${String(error)}</div>`);
  });
