/**
 * v2.71.0 (Pkg R1)：「找功能」彈窗 —— 分類篩選 + 本機搜尋，點一列就打開該功能（兩個介面版本共用）。
 * 規格：docs/SDD_feature_finder.md §3.4
 * 由 featureFinderEntry.ts 按需載入。
 */
import { FEATURE_AREA_TITLES, type FeatureArea } from './featureEntries';
import { buildFinderCatalog, groupFinderItems, searchFeatures, type FinderItem } from './featureFinder';
import { needsAiSetup, openFeatureEntry } from './featureNav';
import { closeModal, openModal } from './helpers';
import { openHelpGuideModal } from './helpGuideEntry';
import type { UiContext } from './state';

/** 最後選的分類（只存分類 id 或 'all'） */
const AREA_KEY = 'finance_feature_finder_area_v1';
const SEARCH_DEBOUNCE_MS = 150;

type AreaFilter = FeatureArea | 'all';

function readArea(): AreaFilter {
  try {
    const v = localStorage.getItem(AREA_KEY);
    return v && (v === 'all' || v in FEATURE_AREA_TITLES) ? (v as AreaFilter) : 'all';
  } catch {
    return 'all';
  }
}

function writeArea(area: AreaFilter): void {
  try {
    localStorage.setItem(AREA_KEY, area);
  } catch {
    /* ignore */
  }
}

const CHEVRON =
  '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 18 6-6-6-6"/></svg>';

export function openFeatureFinder(ctx: UiContext): void {
  const body = openModal('找功能');
  body.classList.add('ff-wrap');
  const catalog = buildFinderCatalog();
  let area = readArea();
  let query = '';
  let timer: number | undefined;
  /** 目前列出的條目（給鍵盤 ↑／↓） */
  let rows: HTMLButtonElement[] = [];
  let focused = -1;

  const search = document.createElement('input');
  search.type = 'search';
  search.id = 'featureFinderInput';
  search.className = 'ff-search';
  search.placeholder = '搜尋功能，例如「訂閱」「匯率」';
  search.setAttribute('aria-label', '搜尋功能');
  search.autocomplete = 'off';
  search.enterKeyHint = 'search';

  const chips = document.createElement('div');
  chips.className = 'chip-group ff-areas';
  chips.id = 'featureFinderAreas';
  chips.setAttribute('role', 'radiogroup');
  chips.setAttribute('aria-label', '功能分類');

  const list = document.createElement('div');
  list.className = 'ff-list';
  list.id = 'featureFinderList';

  body.appendChild(search);
  body.appendChild(chips);
  body.appendChild(list);

  const open = (item: FinderItem) => {
    closeModal();
    // 讓彈窗先關掉，再切分頁或打開另一個視窗
    window.setTimeout(() => openFeatureEntry(ctx, item.id), 0);
  };

  const buildRow = (item: FinderItem): HTMLElement => {
    const wrap = document.createElement('div');
    wrap.className = 'ff-row-wrap';
    const row = document.createElement('button');
    row.type = 'button';
    row.className = 'ff-row';
    row.dataset.featureId = item.id;
    const text = document.createElement('span');
    text.className = 'ff-row-text';
    const label = document.createElement('span');
    label.className = 'ff-row-label';
    label.textContent = item.label;
    const summary = document.createElement('span');
    summary.className = 'ff-row-summary';
    summary.textContent = needsAiSetup(item.id) ? `${item.summary}（需要先設定 AI）` : item.summary;
    text.appendChild(label);
    text.appendChild(summary);
    row.appendChild(text);
    row.insertAdjacentHTML('beforeend', CHEVRON);
    row.addEventListener('click', () => open(item));
    wrap.appendChild(row);
    rows.push(row);
    if (item.help) {
      const help = item.help;
      const helpBtn = document.createElement('button');
      helpBtn.type = 'button';
      helpBtn.className = 'ff-help';
      helpBtn.textContent = '說明';
      helpBtn.setAttribute('aria-label', `${item.label}的使用說明`);
      helpBtn.addEventListener('click', () => {
        closeModal();
        window.setTimeout(() => openHelpGuideModal(help), 0);
      });
      wrap.appendChild(helpBtn);
    }
    return wrap;
  };

  const section = (title: string, items: readonly FinderItem[]): HTMLElement => {
    const box = document.createElement('div');
    box.className = 'ff-section';
    const head = document.createElement('div');
    head.className = 'more-group-title';
    head.textContent = title;
    const group = document.createElement('div');
    group.className = 'list-group';
    for (const item of items) group.appendChild(buildRow(item));
    box.appendChild(head);
    box.appendChild(group);
    return box;
  };

  const renderChips = () => {
    chips.innerHTML = '';
    const options: Array<[AreaFilter, string]> = [['all', '全部'], ...groupFinderItems(catalog).map((g) => [g.area, FEATURE_AREA_TITLES[g.area]] as [AreaFilter, string])];
    for (const [id, title] of options) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'chip-btn sm' + (id === area && !query ? ' active' : '');
      b.dataset.ffArea = id;
      b.setAttribute('role', 'radio');
      b.setAttribute('aria-checked', id === area && !query ? 'true' : 'false');
      b.textContent = title;
      b.addEventListener('click', () => {
        area = id;
        writeArea(area);
        query = '';
        search.value = '';
        render();
      });
      chips.appendChild(b);
    }
  };

  const render = () => {
    list.innerHTML = '';
    rows = [];
    focused = -1;
    renderChips();
    if (query) {
      const hits = searchFeatures(catalog, query).map((h) => h.item);
      if (hits.length === 0) {
        const empty = document.createElement('p');
        empty.className = 'muted ff-empty';
        empty.id = 'featureFinderEmpty';
        empty.textContent = '找不到，換個說法，或從上面的分類找找看？';
        list.appendChild(empty);
        return;
      }
      list.appendChild(section(`搜尋結果（${hits.length}）`, hits));
      return;
    }
    const groups = groupFinderItems(catalog).filter((g) => area === 'all' || g.area === area);
    for (const g of groups) list.appendChild(section(FEATURE_AREA_TITLES[g.area], g.items));
  };

  search.addEventListener('input', () => {
    window.clearTimeout(timer);
    timer = window.setTimeout(() => {
      query = search.value.trim();
      render();
    }, SEARCH_DEBOUNCE_MS);
  });
  const move = (delta: number) => {
    if (!rows.length) return;
    focused = (focused + delta + rows.length) % rows.length;
    rows[focused].focus();
  };
  body.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      move(1);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      move(-1);
    } else if (e.key === 'Enter' && e.target === search) {
      e.preventDefault();
      // 立刻搜尋（不等防抖），有結果就打開第一筆
      window.clearTimeout(timer);
      query = search.value.trim();
      render();
      if (query) rows[0]?.click();
    }
  });

  render();
  window.setTimeout(() => search.focus(), 0);
}
