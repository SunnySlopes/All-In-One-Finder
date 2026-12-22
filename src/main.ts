import './style.css';
import { escapeText } from './dialog';
import { applyI18n, locale, onLocale, setLocale, t, type LocaleId } from './i18n';
import { MapView } from './map';
import { call, type FeatureInfo, type McVersion } from './native';
import {
  applyThemeToDom,
  storeTheme,
  storedTheme,
  systemTheme,
  type ThemeId,
} from './theme';
import { BiomeColorPanel } from './biome-colors';
import { serializeSession, type MapSessionData } from './session';

const app = document.querySelector<HTMLElement>('#app')!;
app.innerHTML = `
  <header id="menubar">
    <button type="button" class="brand-mark active" id="map-home" data-i18n-title="common.searcher.map" data-i18n-aria-label="common.searcher.map"><img src="/icon.png" alt="" draggable="false" /></button>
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
const sidebar = document.querySelector<HTMLElement>('#sidebar')!;
const map = new MapView();
const biomeColors = new BiomeColorPanel(map, (data) => {
  applyImportedSession(data);
});
resultsHost.append(biomeColors.root);
map.root.querySelector('#map-session-import')!.addEventListener('click', () => void biomeColors.importSession());
map.root.querySelector('#map-session-export')!.addEventListener('click', () => void biomeColors.exportSession());
map.root.querySelector('#map-cmap-import')!.addEventListener('click', () => void biomeColors.importColormap());
map.root.querySelector('#map-cmap-export')!.addEventListener('click', () => void biomeColors.exportColormap());
map.mountCanvas(document.querySelector('#stage')!);
panel.replaceChildren(map.root);
biomeColors.root.hidden = false;

function applyImportedSession(data: MapSessionData): void {
  map.applySnapshot(data);
  adoptSessionTheme(data.theme);
  adoptSessionLocale(data.locale);
  biomeColors.applyScheme(data.biomeGroupScheme);
}

// 主题/语言属于页面级状态：注入到 map 的存档快照里，避免 map 自己的
// writeSession 与宿主定时保存写出不一致的 session 文件。
map.setSessionExtraProvider(() => ({
  theme: currentTheme,
  locale: locale(),
  biomeGroupScheme: biomeColors.getScheme(),
}));

// 原生宿主在关闭窗口前调用它，把当前地图状态同步落盘，避免异步 session 写入被关闭流程截断。
window.__AIO_SESSION_B64__ = () => {
  if (!map.hasLoaded()) return '';
  const bytes = new TextEncoder().encode(serializeSession(map.exportSnapshot()));
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
};

function setWindowTitle(): void {
  // Secondary mark is fixed (not i18n): language toggles only refresh the app title.
  let title = t('common.app.title');
  if (window.aio?.secondaryInstance) title += ' [Dummy]';
  document.title = title;
  window.aio?.setTitle(title);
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
  biomeColors.refresh();
  syncLangLabel();
  syncAboutLabel();
  setWindowTitle();
});

window.aio?.onShowAbout?.(() => showAbout());

setupColumnResize();
syncLangLabel();
syncAboutLabel();
applyI18n();
window.addEventListener('load', () => setWindowTitle());
setWindowTitle();

void Promise.all([call<McVersion[]>('versions'), call<FeatureInfo[]>('features')])
  .then(([versions, features]) => {
    // Push session colormap before the first tile schedule so the first paint
    // already uses the right colours (avoids clear-then-reload flash).
    void biomeColors.prepareNative().then(() =>
      map.load(versions, features).then(async (session) => {
        adoptSessionTheme(session?.theme);
        adoptSessionLocale(session?.locale);
        await biomeColors.load();
        biomeColors.applyScheme(session?.biomeGroupScheme);
        if (session) map.saveNow();
      }),
    );
    applyI18n();
    map.refreshText();
    biomeColors.refresh();
  })
  .catch((error) => {
    panel.insertAdjacentHTML('afterbegin', `<div class="hint">${t('common.error.native')} ${String(error)}</div>`);
  });
