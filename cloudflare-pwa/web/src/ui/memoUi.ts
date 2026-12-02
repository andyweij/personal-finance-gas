/**
 * v2.8.0: Memo 快速筆記（docs/SDD_memos.md）
 *
 * - 列表：工具 → Memo（簡潔版從「更多」進入）
 * - 檢視／編輯：全螢幕面板 #memoBackdrop，可以從列表、首頁置頂卡片、明細標記、編輯流水帳視窗開啟
 * - 簡潔版首頁的置頂卡片（§6.5）、明細的 📝 標記與編輯流水帳視窗的「相關 Memo」（§6.7）
 */
import {
  MEMO_BODY_MAX,
  buildCashflowMemoIndex,
  liveMemos,
  memoDisplayTitle,
  memoPreviewLines,
  memosForCashflow,
} from '../../../shared/memo';
import { continueListOnEnter, indentLines, renderMemoMarkdown, toggleTaskAt } from '../../../shared/memoMarkdown';
import type { CashFlowLog, Memo, MemoColor } from '../../../shared/types';
import { downloadTextFile, el, escapeHtml, fmtMoney, showToast } from './helpers';
import type { UiContext } from './state';

const SAVE_DELAY_MS = 800;
const TASK_SAVE_DELAY_MS = 600;
const HOME_PREF_KEY = 'finance_home_memos';
const FOLD_PREFIX = 'finance_memo_fold';
const HOME_MAX = 2;
const COLOR_LABELS: Record<Exclude<MemoColor, ''>, string> = {
  yellow: '黃',
  green: '綠',
  blue: '藍',
  pink: '粉紅',
  gray: '灰',
};

// ---------------------------------------------------------------- 小工具

function safeGet(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function safeSet(key: string, value: string | null): void {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    /* ignore */
  }
}

function userKey(ctx: UiContext): string {
  return ctx.state.currentUser?.id || 'local';
}

export function isHomeMemosEnabled(): boolean {
  return safeGet(HOME_PREF_KEY) !== '0';
}

function readFolds(ctx: UiContext, memoId: string): Set<number> {
  try {
    const raw = safeGet(`${FOLD_PREFIX}:${userKey(ctx)}:${memoId}`);
    const arr = raw ? (JSON.parse(raw) as unknown) : [];
    return new Set(Array.isArray(arr) ? arr.filter((n): n is number => Number.isInteger(n)) : []);
  } catch {
    return new Set();
  }
}

function writeFolds(ctx: UiContext, memoId: string, folds: Set<number>): void {
  safeSet(`${FOLD_PREFIX}:${userKey(ctx)}:${memoId}`, folds.size ? JSON.stringify([...folds]) : null);
}

function relativeTime(iso: string): string {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return '';
  const diff = Math.max(0, Date.now() - t);
  const min = Math.floor(diff / 60_000);
  if (min < 1) return '剛剛';
  if (min < 60) return `${min} 分鐘前`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr} 小時前`;
  const day = Math.floor(hr / 24);
  if (day === 1) return '昨天';
  if (day < 7) return `${day} 天前`;
  const d = new Date(t);
  return `${d.getMonth() + 1}/${d.getDate()}`;
}

function cashflowLabel(ctx: UiContext, cf: CashFlowLog): string {
  return `${cf.date.replace(/-/g, '/')} · ${cf.type} · NT$ ${fmtMoney(cf.twdAmount, ctx.state.masked, '')}`;
}

/** 明細列表用：memo 陣列換新才重建索引 */
let indexCache: { memos: readonly Memo[] | undefined; index: Map<string, Memo[]> } | null = null;
export function getCashflowMemoIndex(ctx: UiContext): Map<string, Memo[]> {
  const memos = ctx.engine.getSnapshot().memos;
  if (!indexCache || indexCache.memos !== memos) indexCache = { memos, index: buildCashflowMemoIndex(memos) };
  return indexCache.index;
}

function previewHtml(memo: Memo, max: number, interactive: boolean): string {
  return memoPreviewLines(memo, max)
    .map((line) => {
      if (line.kind === 'task') {
        return `<div class="memo-line${line.done ? ' done' : ''}"><input type="checkbox" class="memo-line-check" data-memo-id="${escapeHtml(memo.id)}" data-task-line="${line.lineIndex}"${line.done ? ' checked' : ''}${interactive ? '' : ' disabled'} aria-label="${escapeHtml(line.text)}" /><span>${escapeHtml(line.text)}</span></div>`;
      }
      return `<div class="memo-line">${line.kind === 'bullet' ? '<span class="memo-dot">•</span>' : ''}<span>${escapeHtml(line.text)}</span></div>`;
    })
    .join('');
}

/** 從卡片直接勾選待辦（首頁、列表） */
async function toggleTaskFromCard(ctx: UiContext, memoId: string, lineIndex: number): Promise<void> {
  const memo = (ctx.engine.getSnapshot().memos || []).find((m) => m.id === memoId);
  if (!memo) return;
  try {
    await ctx.engine.saveMemo({ id: memo.id, body: toggleTaskAt(memo.body, lineIndex) });
    ctx.scheduleSync();
  } catch (err) {
    showToast(err instanceof Error ? err.message : '儲存失敗', 'error');
  }
}

// ---------------------------------------------------------------- 列表（工具 → Memo）

let listBound = false;

export function renderMemoTab(ctx: UiContext): void {
  const listEl = document.getElementById('memoList');
  if (!listEl) return;
  bindListOnce(ctx);
  const q = el<HTMLInputElement>('memoSearchInput').value.trim().toLowerCase();
  const all = liveMemos(ctx.engine.getSnapshot().memos);
  const memos = q
    ? all.filter((m) => `${m.title}\n${m.body}\n${m.tags.join(' ')}`.toLowerCase().includes(q))
    : all;
  el<HTMLInputElement>('memoHomeToggle').checked = isHomeMemosEnabled();
  el('memoCountHint').textContent = all.length ? `${all.length} 篇` : '';
  if (!memos.length) {
    listEl.innerHTML = `<div class="list-empty">${q ? '找不到符合的 Memo' : '還沒有 Memo，點「＋ 新增」記下第一則'}</div>`;
    return;
  }
  listEl.innerHTML = memos
    .map((m) => {
      const links = m.linkedCashflowIds.length ? ` · 🔗 ${m.linkedCashflowIds.length} 筆帳` : '';
      return `
      <div class="memo-row${ctx.state.masked ? ' memo-masked' : ''}" data-memo-open="${escapeHtml(m.id)}" role="button" tabindex="0">
        <span class="memo-row-bar memo-c-${m.color || 'none'}"></span>
        <div class="memo-row-main">
          <div class="memo-row-title">${m.pinned ? '📌 ' : ''}${escapeHtml(memoDisplayTitle(m))}</div>
          <div class="memo-row-preview">${previewHtml(m, 2, true)}</div>
          <div class="memo-meta">${escapeHtml(relativeTime(m.updatedAt))}${links}</div>
        </div>
      </div>`;
    })
    .join('');
}

function bindCardClicks(container: HTMLElement, ctx: UiContext): void {
  container.addEventListener('change', (e) => {
    const box = (e.target as HTMLElement).closest<HTMLInputElement>('input.memo-line-check');
    if (!box) return;
    void toggleTaskFromCard(ctx, box.dataset.memoId!, Number(box.dataset.taskLine));
  });
  container.addEventListener('click', (e) => {
    const target = e.target as HTMLElement;
    if (target.closest('input, label, button:not([data-memo-open])')) return;
    const card = target.closest<HTMLElement>('[data-memo-open]');
    if (card) openMemoSheet(ctx, card.dataset.memoOpen!);
  });
  container.addEventListener('keydown', (e) => {
    const card = (e.target as HTMLElement).closest<HTMLElement>('[data-memo-open]');
    if (card && e.target === card && (e.key === 'Enter' || e.key === ' ')) {
      e.preventDefault();
      openMemoSheet(ctx, card.dataset.memoOpen!);
    }
  });
}

function bindListOnce(ctx: UiContext): void {
  if (listBound) return;
  listBound = true;
  bindCardClicks(el('memoList'), ctx);
  el('memoAddBtn').addEventListener('click', () => openMemoSheet(ctx, null));
  el('memoSearchInput').addEventListener('input', () => renderMemoTab(ctx));
  el<HTMLInputElement>('memoHomeToggle').addEventListener('change', (e) => {
    safeSet(HOME_PREF_KEY, (e.target as HTMLInputElement).checked ? null : '0');
    renderHomeMemos(ctx);
  });
}

// ---------------------------------------------------------------- 簡潔版首頁置頂卡片

let homeBound = false;

export function renderHomeMemos(ctx: UiContext): void {
  const block = document.getElementById('homeMemoBlock');
  if (!block) return;
  if (!homeBound) {
    homeBound = true;
    bindCardClicks(block, ctx);
    block.addEventListener('click', (e) => {
      const t = e.target as HTMLElement;
      if (t.closest('#homeMemoAddBtn')) openMemoSheet(ctx, null);
      else if (t.closest('#homeMemoAllBtn')) openMemoList(ctx);
    });
  }
  if (!isHomeMemosEnabled()) {
    block.style.display = 'none';
    return;
  }
  block.style.display = '';
  const pinned = liveMemos(ctx.engine.getSnapshot().memos).filter((m) => m.pinned).slice(0, HOME_MAX);
  const cards = pinned
    .map(
      (m) => `
      <div class="memo-card memo-c-${m.color || 'none'}${ctx.state.masked ? ' memo-masked' : ''}" data-memo-open="${escapeHtml(m.id)}" role="button" tabindex="0">
        <div class="memo-title">${escapeHtml(memoDisplayTitle(m))}</div>
        <div class="memo-card-lines">${previewHtml(m, 3, true)}</div>
        <div class="memo-meta">${escapeHtml(relativeTime(m.updatedAt))}</div>
      </div>`
    )
    .join('');
  block.innerHTML = `
    ${pinned.length ? `<div class="section-heading"><span>📌 置頂 Memo</span><button type="button" class="link-btn" id="homeMemoAllBtn">全部 Memo</button></div><div class="memo-grid${pinned.length === 1 ? ' single' : ''}">${cards}</div>` : ''}
    <button type="button" class="memo-add" id="homeMemoAddBtn">＋ Memo</button>`;
}

let openMemoListImpl: ((ctx: UiContext) => void) | null = null;
/** main.ts 提供：切到「工具 → Memo」 */
export function setOpenMemoList(fn: (ctx: UiContext) => void): void {
  openMemoListImpl = fn;
}
function openMemoList(ctx: UiContext): void {
  openMemoListImpl?.(ctx);
}

// ---------------------------------------------------------------- 明細標記與編輯流水帳視窗

/** 明細列名稱後面的「📝 memo 標題」標記；點標記直接開啟 memo */
export function createCashflowMemoBadge(ctx: UiContext, cashflowId: string): HTMLButtonElement | null {
  const memos = getCashflowMemoIndex(ctx).get(cashflowId);
  if (!memos?.length) return null;
  const badge = document.createElement('button');
  badge.type = 'button';
  badge.className = 'memo-badge';
  const first = memoDisplayTitle(memos[0]);
  badge.textContent = `📝 ${first.length > 10 ? first.slice(0, 10) + '…' : first}${memos.length > 1 ? ` +${memos.length - 1}` : ''}`;
  badge.title = `開啟 Memo：${first}`;
  badge.addEventListener('click', (e) => {
    e.stopPropagation();
    openMemoSheet(ctx, memos[0].id);
  });
  return badge;
}

/** 編輯流水帳視窗的「📝 相關 Memo」區塊 */
export function createRelatedMemosSection(ctx: UiContext, item: CashFlowLog): HTMLElement {
  const section = document.createElement('div');
  section.className = 'memo-related';
  const render = () => {
    const memos = memosForCashflow(ctx.engine.getSnapshot().memos, item.id);
    const linkable = liveMemos(ctx.engine.getSnapshot().memos).filter((m) => !m.linkedCashflowIds.includes(item.id));
    section.innerHTML = `
      <div class="section-label">📝 相關 Memo</div>
      ${memos
        .map(
          (m) => `
        <div class="memo-prev" data-memo-id="${escapeHtml(m.id)}">
          <div class="memo-prev-title">${escapeHtml(memoDisplayTitle(m))}</div>
          ${previewHtml(m, 3, false)}
          <div class="memo-prev-actions">
            <button type="button" class="btn btn-tinted btn-sm" data-act="open">開啟 Memo</button>
            <button type="button" class="btn btn-outline btn-sm" data-act="unlink">解除連結</button>
          </div>
        </div>`
        )
        .join('')}
      <div class="memo-related-add">
        <button type="button" class="memo-add" data-act="new">＋ 新增 Memo 並連結</button>
        ${
          linkable.length
            ? `<div class="memo-related-pick"><select aria-label="連結既有 Memo" data-act="pick"><option value="">連結既有 Memo…</option>${linkable
                .slice(0, 100)
                .map((m) => `<option value="${escapeHtml(m.id)}">${escapeHtml(memoDisplayTitle(m))}</option>`)
                .join('')}</select></div>`
            : ''
        }
      </div>`;
  };
  render();
  section.addEventListener('click', async (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-act]');
    if (!btn) return;
    const memoId = btn.closest<HTMLElement>('[data-memo-id]')?.dataset.memoId;
    if (btn.dataset.act === 'open' && memoId) {
      openMemoSheet(ctx, memoId, { onClose: render });
    } else if (btn.dataset.act === 'unlink' && memoId) {
      const memo = (ctx.engine.getSnapshot().memos || []).find((m) => m.id === memoId);
      if (!memo) return;
      try {
        await ctx.engine.saveMemo({ id: memo.id, linkedCashflowIds: memo.linkedCashflowIds.filter((id) => id !== item.id) });
        ctx.scheduleSync();
        render();
      } catch (err) {
        showToast(err instanceof Error ? err.message : '儲存失敗', 'error');
      }
    } else if (btn.dataset.act === 'new') {
      openMemoSheet(ctx, null, { linkCashflowId: item.id, title: item.itemName || item.category, onClose: render });
    }
  });
  section.addEventListener('change', async (e) => {
    const sel = e.target;
    if (!(sel instanceof HTMLSelectElement) || sel.dataset.act !== 'pick' || !sel.value) return;
    const memo = (ctx.engine.getSnapshot().memos || []).find((m) => m.id === sel.value);
    if (!memo) return;
    try {
      await ctx.engine.saveMemo({ id: memo.id, linkedCashflowIds: [...memo.linkedCashflowIds, item.id] });
      ctx.scheduleSync();
      showToast(`已連結「${memoDisplayTitle(memo)}」`, 'success');
      render();
    } catch (err) {
      showToast(err instanceof Error ? err.message : '儲存失敗', 'error');
    }
  });
  return section;
}

// ---------------------------------------------------------------- 檢視／編輯面板

interface SheetOptions {
  /** 新 memo 自動連結這筆流水帳 */
  linkCashflowId?: string;
  /** 新 memo 的預設標題 */
  title?: string;
  /** 關閉面板後呼叫（例如重畫編輯流水帳視窗的相關 Memo） */
  onClose?: () => void;
}

interface SheetState {
  ctx: UiContext;
  id: string;
  isNew: boolean;
  /** 已經寫入過（新 memo 第一次存檔後為 true） */
  persisted: boolean;
  draft: Pick<Memo, 'title' | 'body' | 'pinned' | 'color' | 'linkedCashflowIds'>;
  editing: boolean;
  folds: Set<number>;
  onClose?: () => void;
  saveTimer: ReturnType<typeof setTimeout> | null;
  pickerOpen: boolean;
}

let sheet: SheetState | null = null;
let sheetBound = false;

let openCashflowImpl: ((ctx: UiContext, item: CashFlowLog) => void) | null = null;
/** main.ts 提供：開啟編輯流水帳視窗（避免與 cashflowEditUi 互相 import） */
export function setOpenCashflowEditor(fn: (ctx: UiContext, item: CashFlowLog) => void): void {
  openCashflowImpl = fn;
}

export function isMemoSheetOpen(): boolean {
  return Boolean(sheet);
}

export function openMemoSheet(ctx: UiContext, memoId: string | null, opts: SheetOptions = {}): void {
  if (sheet) closeMemoSheet();
  const existing = memoId ? (ctx.engine.getSnapshot().memos || []).find((m) => m.id === memoId && !m.deletedAt) : undefined;
  if (memoId && !existing) {
    showToast('找不到這則 Memo，可能已被刪除', 'error');
    return;
  }
  bindSheetOnce();
  const id = existing?.id || crypto.randomUUID();
  sheet = {
    ctx,
    id,
    isNew: !existing,
    persisted: Boolean(existing),
    draft: existing
      ? {
          title: existing.title,
          body: existing.body,
          pinned: existing.pinned,
          color: existing.color,
          linkedCashflowIds: [...existing.linkedCashflowIds],
        }
      : { title: opts.title || '', body: '', pinned: false, color: '', linkedCashflowIds: opts.linkCashflowId ? [opts.linkCashflowId] : [] },
    editing: !existing,
    folds: readFolds(ctx, id),
    onClose: opts.onClose,
    saveTimer: null,
    pickerOpen: false,
  };
  el('memoBackdrop').classList.add('open');
  document.body.classList.add('memo-sheet-open');
  renderSheet();
  fitToViewport();
  if (sheet.editing) window.setTimeout(() => el<HTMLTextAreaElement>(opts.title ? 'memoBodyInput' : 'memoTitleInput').focus(), 50);
}

function hasContent(s: SheetState): boolean {
  return Boolean(s.draft.title.trim() || s.draft.body.trim());
}

async function flush(s: SheetState): Promise<boolean> {
  if (s.saveTimer) {
    clearTimeout(s.saveTimer);
    s.saveTimer = null;
  }
  if (!s.persisted && !hasContent(s)) return true;
  if (s.draft.body.length > MEMO_BODY_MAX) {
    showToast(`Memo 內文最多 ${MEMO_BODY_MAX.toLocaleString('en-US')} 字`, 'error');
    return false;
  }
  try {
    await s.ctx.engine.saveMemo({ id: s.id, ...s.draft });
    s.persisted = true;
    s.ctx.scheduleSync();
    setSaveStatus('已儲存');
    return true;
  } catch (err) {
    showToast(err instanceof Error ? err.message : 'Memo 儲存失敗', 'error');
    return false;
  }
}

function scheduleSave(delay = SAVE_DELAY_MS): void {
  const s = sheet;
  if (!s) return;
  if (s.saveTimer) clearTimeout(s.saveTimer);
  setSaveStatus('編輯中…');
  s.saveTimer = setTimeout(() => {
    s.saveTimer = null;
    void flush(s);
  }, delay);
}

function setSaveStatus(text: string): void {
  const status = document.getElementById('memoSaveStatus');
  if (status) status.textContent = text;
}

export function closeMemoSheet(): void {
  const s = sheet;
  if (!s) return;
  sheet = null;
  el('memoBackdrop').classList.remove('open');
  document.body.classList.remove('memo-sheet-open');
  void flush(s).then(() => s.onClose?.());
}

function linkedEntries(s: SheetState): CashFlowLog[] {
  const byId = new Map(s.ctx.engine.getSnapshot().cashflowLogs.map((c) => [c.id, c]));
  return s.draft.linkedCashflowIds.map((id) => byId.get(id)).filter((c): c is CashFlowLog => Boolean(c));
}

function renderSheet(): void {
  const s = sheet;
  if (!s) return;
  const { ctx, draft } = s;
  el('memoPinBtn').classList.toggle('active', draft.pinned);
  el('memoPinBtn').setAttribute('aria-pressed', String(draft.pinned));
  el('memoEditBtn').textContent = s.editing ? '完成' : '編輯';
  el('memoSheet').classList.toggle('editing', s.editing);
  setSaveStatus(s.persisted ? '' : '新 Memo');

  const links = linkedEntries(s);
  el('memoLinks').innerHTML =
    links
      .map(
        (cf) => `
      <div class="link-chip" data-cf-id="${escapeHtml(cf.id)}">
        <span class="link-chip-icon" aria-hidden="true">🔗</span>
        <button type="button" class="link-chip-main" data-act="open-cf">
          <span class="link-chip-title">${escapeHtml(cf.itemName || cf.category)}</span>
          <span class="link-chip-sub tnum">${escapeHtml(cashflowLabel(ctx, cf))}</span>
        </button>
        ${s.editing ? '<button type="button" class="icon-btn sm" data-act="unlink-cf" aria-label="解除連結">✕</button>' : '<span class="link-chip-arrow" aria-hidden="true">›</span>'}
      </div>`
      )
      .join('') +
    (s.editing ? '<button type="button" class="memo-add memo-add-sm" data-act="pick-cf">＋ 連結一筆帳</button>' : '');
  renderPicker();

  if (s.editing) {
    const title = el<HTMLInputElement>('memoTitleInput');
    const body = el<HTMLTextAreaElement>('memoBodyInput');
    if (document.activeElement !== title) title.value = draft.title;
    if (document.activeElement !== body) body.value = draft.body;
    autosize(body);
    el('memoColorRow').innerHTML = (['', 'yellow', 'green', 'blue', 'pink', 'gray'] as MemoColor[])
      .map(
        (c) =>
          `<button type="button" class="memo-color-dot memo-c-${c || 'none'}${draft.color === c ? ' active' : ''}" data-color="${c}" aria-label="${c ? COLOR_LABELS[c as Exclude<MemoColor, ''>] + '色' : '無顏色'}" aria-pressed="${draft.color === c}"></button>`
      )
      .join('');
    updateCounter();
  } else {
    el('memoViewTitle').textContent = memoDisplayTitle(draft);
    el('memoViewTitle').className = `memo-view-title memo-c-${draft.color || 'none'}`;
    const html = renderMemoMarkdown(draft.body, { toggledFolds: s.folds, interactiveTasks: true });
    el('memoView').innerHTML = draft.body.trim() ? html : '<div class="muted">（沒有內容，點「編輯」開始寫）</div>';
  }
}

function renderPicker(): void {
  const s = sheet;
  const panel = el('memoPicker');
  if (!s || !s.pickerOpen) {
    panel.style.display = 'none';
    return;
  }
  panel.style.display = '';
  const q = el<HTMLInputElement>('memoPickerSearch').value.trim().toLowerCase();
  const cutoff = new Date();
  cutoff.setMonth(cutoff.getMonth() - 3);
  const cutoffYmd = cutoff.toISOString().slice(0, 10);
  const linked = new Set(s.draft.linkedCashflowIds);
  const rows = s.ctx.engine
    .getSnapshot()
    .cashflowLogs.filter((c) => !c.deletedAt && !linked.has(c.id) && (q ? true : c.date >= cutoffYmd))
    .filter((c) => !q || `${c.itemName} ${c.category} ${c.note || ''} ${c.date}`.toLowerCase().includes(q))
    .sort((a, b) => b.date.localeCompare(a.date))
    .slice(0, 50);
  el('memoPickerList').innerHTML = rows.length
    ? rows
        .map(
          (c) => `<button type="button" class="memo-pick-row" data-cf-id="${escapeHtml(c.id)}">
            <span class="memo-pick-name">${escapeHtml(c.itemName || c.category)}</span>
            <span class="muted tnum">${escapeHtml(cashflowLabel(s.ctx, c))}</span></button>`
        )
        .join('')
    : `<div class="list-empty">${q ? '找不到符合的帳' : '最近 3 個月沒有可連結的帳，可以輸入關鍵字搜尋更早的'}</div>`;
}

function updateCounter(): void {
  const s = sheet;
  if (!s) return;
  const n = s.draft.body.length;
  const counter = el('memoCounter');
  counter.textContent = n > MEMO_BODY_MAX * 0.8 ? `${n.toLocaleString('en-US')} / ${MEMO_BODY_MAX.toLocaleString('en-US')}` : '';
  counter.classList.toggle('over', n > MEMO_BODY_MAX);
}

function autosize(ta: HTMLTextAreaElement): void {
  ta.style.height = 'auto';
  ta.style.height = `${Math.max(220, ta.scrollHeight)}px`;
}

/** iOS 鍵盤彈出時，讓面板跟著可見區域縮小，快捷列才會在鍵盤上方 */
function fitToViewport(): void {
  const vv = window.visualViewport;
  const sheetEl = document.getElementById('memoSheet');
  if (!sheetEl) return;
  if (!vv) {
    sheetEl.style.height = '';
    return;
  }
  sheetEl.style.height = `${vv.height}px`;
  sheetEl.style.transform = `translateY(${vv.offsetTop}px)`;
}

function applyEdit(ta: HTMLTextAreaElement, value: string, selStart: number, selEnd = selStart): void {
  ta.value = value;
  ta.setSelectionRange(selStart, selEnd);
  if (sheet) sheet.draft.body = value;
  autosize(ta);
  updateCounter();
  scheduleSave();
}

/** 快捷列：在游標所在行加上前綴，或把選取文字包起來 */
function toolbarAction(action: string): void {
  const ta = el<HTMLTextAreaElement>('memoBodyInput');
  const { selectionStart: a, selectionEnd: b, value } = ta;
  const lineStart = value.lastIndexOf('\n', a - 1) + 1;
  const linePrefix = (prefix: string) => {
    const line = value.slice(lineStart);
    const stripped = line.replace(/^(\s*)(?:#{1,3}\s+|[-*]\s+\[[ xX]\]\s+|[-*]\s+|\d+[.、]\s*)/, '$1');
    const indent = stripped.match(/^\s*/)![0];
    const next = value.slice(0, lineStart) + indent + prefix + stripped.slice(indent.length);
    const delta = next.length - value.length;
    applyEdit(ta, next, Math.max(lineStart, a + delta));
  };
  switch (action) {
    case 'h2':
      return linePrefix('## ');
    case 'fold':
      return applyEdit(ta, value.slice(0, a) + (a > 0 && value[a - 1] !== '\n' ? '\n' : '') + '## 標題 >\n' + value.slice(a), a + (a > 0 && value[a - 1] !== '\n' ? 4 : 3), a + (a > 0 && value[a - 1] !== '\n' ? 6 : 5));
    case 'ul':
      return linePrefix('- ');
    case 'ol':
      return linePrefix('1. ');
    case 'task':
      return linePrefix('- [ ] ');
    case 'bold': {
      const sel = value.slice(a, b) || '粗體';
      return applyEdit(ta, `${value.slice(0, a)}**${sel}**${value.slice(b)}`, a + 2, a + 2 + sel.length);
    }
    case 'indent':
    case 'outdent': {
      const r = indentLines(value, a, b, action === 'outdent');
      return applyEdit(ta, r.value, r.caret, r.selEnd);
    }
  }
}

function bindSheetOnce(): void {
  if (sheetBound) return;
  sheetBound = true;
  const backdrop = el('memoBackdrop');

  el('memoBackBtn').addEventListener('click', () => closeMemoSheet());
  backdrop.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && sheet && !el('modalBackdrop').classList.contains('open')) {
      e.stopPropagation();
      closeMemoSheet();
    }
  });
  window.visualViewport?.addEventListener('resize', () => sheet && fitToViewport());
  window.visualViewport?.addEventListener('scroll', () => sheet && fitToViewport());
  const flushPending = () => {
    if (sheet?.saveTimer) void flush(sheet);
  };
  document.addEventListener('visibilitychange', () => document.visibilityState === 'hidden' && flushPending());
  window.addEventListener('pagehide', flushPending);

  el('memoEditBtn').addEventListener('click', () => {
    const s = sheet;
    if (!s) return;
    s.editing = !s.editing;
    s.pickerOpen = false;
    if (!s.editing) void flush(s);
    renderSheet();
    if (s.editing) el<HTMLTextAreaElement>('memoBodyInput').focus();
  });

  el('memoPinBtn').addEventListener('click', () => {
    const s = sheet;
    if (!s) return;
    s.draft.pinned = !s.draft.pinned;
    renderSheet();
    showToast(s.draft.pinned ? '已置頂' : '已取消置頂');
    void flush(s);
  });

  el('memoMoreBtn').addEventListener('click', () => {
    const menu = el('memoMenu');
    menu.style.display = menu.style.display === 'none' ? '' : 'none';
  });
  el('memoMenu').addEventListener('click', async (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-act]');
    const s = sheet;
    el('memoMenu').style.display = 'none';
    if (!btn || !s) return;
    const text = s.draft.title.trim() ? `# ${s.draft.title.trim()}\n\n${s.draft.body}` : s.draft.body;
    if (btn.dataset.act === 'copy') {
      try {
        await navigator.clipboard.writeText(text);
        showToast('已複製 Memo 內容', 'success');
      } catch {
        showToast('無法複製，請手動選取文字', 'error');
      }
    } else if (btn.dataset.act === 'download') {
      const name = memoDisplayTitle(s.draft).replace(/[\\/:*?"<>|]+/g, '_').slice(0, 40) || 'memo';
      downloadTextFile(`${name}.md`, text, 'text/markdown;charset=utf-8');
    } else if (btn.dataset.act === 'delete') {
      if (!s.persisted) {
        sheet = null;
        el('memoBackdrop').classList.remove('open');
        document.body.classList.remove('memo-sheet-open');
        s.onClose?.();
        return;
      }
      if (!window.confirm(`刪除「${memoDisplayTitle(s.draft)}」？所有裝置同步後都會刪除，無法復原。`)) return;
      if (s.saveTimer) clearTimeout(s.saveTimer);
      try {
        await s.ctx.engine.deleteMemo(s.id);
        s.ctx.scheduleSync();
        writeFolds(s.ctx, s.id, new Set());
        sheet = null;
        el('memoBackdrop').classList.remove('open');
        document.body.classList.remove('memo-sheet-open');
        showToast('已刪除 Memo', 'success');
        s.onClose?.();
      } catch (err) {
        showToast(err instanceof Error ? err.message : '刪除失敗', 'error');
      }
    }
  });

  // 編輯
  el<HTMLInputElement>('memoTitleInput').addEventListener('input', (e) => {
    if (!sheet) return;
    sheet.draft.title = (e.target as HTMLInputElement).value;
    scheduleSave();
  });
  const body = el<HTMLTextAreaElement>('memoBodyInput');
  body.addEventListener('input', () => {
    if (!sheet) return;
    sheet.draft.body = body.value;
    autosize(body);
    updateCounter();
    scheduleSave();
  });
  body.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && body.selectionStart === body.selectionEnd) {
      const r = continueListOnEnter(body.value, body.selectionStart);
      if (r) {
        e.preventDefault();
        applyEdit(body, r.value, r.caret);
      }
    } else if (e.key === 'Tab') {
      e.preventDefault();
      toolbarAction(e.shiftKey ? 'outdent' : 'indent');
    }
  });
  el('memoToolbar').addEventListener('pointerdown', (e) => {
    // 不讓按鈕搶走焦點，鍵盤才不會收起來
    if ((e.target as HTMLElement).closest('button')) e.preventDefault();
  });
  el('memoToolbar').addEventListener('click', (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-md]');
    if (btn) toolbarAction(btn.dataset.md!);
  });
  el('memoColorRow').addEventListener('click', (e) => {
    const dot = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-color]');
    if (!dot || !sheet) return;
    sheet.draft.color = dot.dataset.color as MemoColor;
    renderSheet();
    scheduleSave(0);
  });

  // 檢視：勾選待辦、折疊
  const view = el('memoView');
  view.addEventListener('change', (e) => {
    const box = (e.target as HTMLElement).closest<HTMLInputElement>('input[data-task-line]');
    if (!box || !sheet) return;
    sheet.draft.body = toggleTaskAt(sheet.draft.body, Number(box.dataset.taskLine));
    box.closest('li')?.classList.toggle('done', box.checked);
    scheduleSave(TASK_SAVE_DELAY_MS);
  });
  view.addEventListener('click', (e) => {
    const summary = (e.target as HTMLElement).closest('summary');
    const details = summary?.parentElement;
    if (!summary || !details || !sheet || (e.target as HTMLElement).closest('a')) return;
    const idx = Number(details.getAttribute('data-fold'));
    if (sheet.folds.has(idx)) sheet.folds.delete(idx);
    else sheet.folds.add(idx);
    writeFolds(sheet.ctx, sheet.id, sheet.folds);
  });

  // 連結的帳
  el('memoLinks').addEventListener('click', (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-act]');
    const s = sheet;
    if (!btn || !s) return;
    const cfId = btn.closest<HTMLElement>('[data-cf-id]')?.dataset.cfId;
    if (btn.dataset.act === 'open-cf' && cfId) {
      const cf = s.ctx.engine.getSnapshot().cashflowLogs.find((c) => c.id === cfId);
      if (!cf) return;
      const ctx = s.ctx;
      closeMemoSheet();
      openCashflowImpl?.(ctx, cf);
    } else if (btn.dataset.act === 'unlink-cf' && cfId) {
      s.draft.linkedCashflowIds = s.draft.linkedCashflowIds.filter((id) => id !== cfId);
      renderSheet();
      scheduleSave(0);
    } else if (btn.dataset.act === 'pick-cf') {
      s.pickerOpen = !s.pickerOpen;
      el<HTMLInputElement>('memoPickerSearch').value = '';
      renderPicker();
      if (s.pickerOpen) el<HTMLInputElement>('memoPickerSearch').focus();
    }
  });
  el('memoPickerSearch').addEventListener('input', () => renderPicker());
  el('memoPickerClose').addEventListener('click', () => {
    if (!sheet) return;
    sheet.pickerOpen = false;
    renderPicker();
  });
  el('memoPickerList').addEventListener('click', (e) => {
    const row = (e.target as HTMLElement).closest<HTMLElement>('[data-cf-id]');
    const s = sheet;
    if (!row || !s) return;
    if (s.draft.linkedCashflowIds.length >= 20) {
      showToast('一則 Memo 最多連結 20 筆帳', 'error');
      return;
    }
    s.draft.linkedCashflowIds = [...s.draft.linkedCashflowIds, row.dataset.cfId!];
    s.pickerOpen = false;
    renderSheet();
    scheduleSave(0);
  });
}
