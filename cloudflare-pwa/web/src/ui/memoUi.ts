/**
 * v2.8.0: Memo 快速筆記（docs/SDD_memos.md）
 *
 * - 列表：工具 → Memo（簡潔版從「更多」進入）
 * - 檢視／編輯：全螢幕面板 #memoBackdrop，可以從列表、首頁置頂卡片、明細標記、編輯流水帳視窗開啟
 * - 簡潔版首頁的置頂卡片（§6.5）、明細的 📝 標記與編輯流水帳視窗的「相關 Memo」（§6.7）
 */
import {
  MEMO_BODY_MAX,
  parseMemoNumber,
  liveMemos,
  memoCopyText,
  memoDisplayTitle,
} from '../../../shared/memo';
import {
  addTableColumn,
  addTableRow,
  continueListOnEnter,
  indentLines,
  insertHorizontalRule,
  insertTableTemplate,
  moveMemoItem,
  renderMemoMarkdown,
  adjacentTableCell,
  getListItemText,
  getTableCellText,
  insertListItemAfter,
  insertMemoLink,
  linkOnPaste,
  removeMemoLine,
  setListItemText,
  setTableCellText,
  toggleTaskAt,
} from '../../../shared/memoMarkdown';
import { openCalculatorWith } from './calculatorUi';
import { MemoEditHistory, type MemoHistoryState } from '../../../shared/memoHistory';
import { DEFAULT_LEDGER_ID } from '../../../shared/constants';
import type { CashFlowLog, Ledger, Memo, MemoColor } from '../../../shared/types';
import { copyTextToClipboard, downloadTextFile, el, escapeHtml, fmtMoney, showToast } from './helpers';
import { openCashFlowEditModal } from './cashflowEditUi';
import type { UiContext } from './state';
import { bindCardClicks, canWriteMemo, copyMemoButtonHtml, HOME_PREF_KEY, isHomeMemosEnabled, ledgersOf, ledgerName, isSharedLedger, relativeTime, memoMetaText, previewHtml, renderHomeMemos, safeGet, safeSet } from './memoWidgets';

const SAVE_DELAY_MS = 800;
const TASK_SAVE_DELAY_MS = 600;
const FOLD_PREFIX = 'finance_memo_fold';
const COLOR_LABELS: Record<Exclude<MemoColor, ''>, string> = {
  yellow: '黃',
  green: '綠',
  blue: '藍',
  pink: '粉紅',
  gray: '灰',
};

// ---------------------------------------------------------------- 小工具

function userKey(ctx: UiContext): string {
  return ctx.state.currentUser?.id || 'local';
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

/** 可以放 memo 的帳本：個人主帳本、自己的其他帳本、自己有編輯權的共同帳本 */
function writableLedgers(ctx: UiContext): Ledger[] {
  return ledgersOf(ctx).filter((l) => !ctx.engine.isLedgerReadOnly(l.id));
}

function cashflowLabel(ctx: UiContext, cf: CashFlowLog): string {
  return `${cf.date.replace(/-/g, '/')} · ${cf.type} · NT$ ${fmtMoney(cf.twdAmount, ctx.state.masked, '')}`;
}

// ---------------------------------------------------------------- 列表（工具 → Memo）

let listBound = false;
/** 列表的帳本篩選：'all' 或帳本 id */
let ledgerFilter = 'all';

function renderLedgerFilter(ctx: UiContext, all: Memo[]): void {
  const bar = el('memoLedgerFilter');
  const ids = [...new Set(all.map((m) => m.ledgerId || DEFAULT_LEDGER_ID))];
  if (ids.length <= 1 && ledgerFilter === 'all') {
    bar.innerHTML = '';
    bar.style.display = 'none';
    return;
  }
  if (ledgerFilter !== 'all' && !ids.includes(ledgerFilter)) ledgerFilter = 'all';
  bar.style.display = '';
  const order = new Map(ledgersOf(ctx).map((l, i) => [l.id, i]));
  ids.sort((a, b) => (order.get(a) ?? 999) - (order.get(b) ?? 999));
  bar.innerHTML = [['all', '全部'] as const, ...ids.map((id) => [id, ledgerName(ctx, id)] as const)]
    .map(
      ([id, name]) =>
        `<button type="button" class="chip-btn sm${ledgerFilter === id ? ' active' : ''}" data-ledger-filter="${escapeHtml(id)}">${escapeHtml(name)}${isSharedLedger(ctx, id) ? ' 👥' : ''}</button>`
    )
    .join('');
}

export function renderMemoTab(ctx: UiContext): void {
  const listEl = document.getElementById('memoList');
  if (!listEl) return;
  bindListOnce(ctx);
  const q = el<HTMLInputElement>('memoSearchInput').value.trim().toLowerCase();
  const all = liveMemos(ctx.engine.getSnapshot().memos);
  renderLedgerFilter(ctx, all);
  const memos = all
    .filter((m) => ledgerFilter === 'all' || (m.ledgerId || DEFAULT_LEDGER_ID) === ledgerFilter)
    .filter((m) => !q || `${m.title}\n${m.body}\n${m.tags.join(' ')}`.toLowerCase().includes(q));
  el<HTMLInputElement>('memoHomeToggle').checked = isHomeMemosEnabled();
  el('memoCountHint').textContent = all.length ? `${all.length} 篇` : '';
  if (!memos.length) {
    listEl.innerHTML = `<div class="list-empty">${q ? '找不到符合的 Memo' : '還沒有 Memo，點「＋ 新增」記下第一則'}</div>`;
    return;
  }
  listEl.innerHTML = memos
    .map((m) => {
      const links = m.linkedCashflowIds.length ? ` · 🔗 ${m.linkedCashflowIds.length} 筆帳` : '';
      const writable = canWriteMemo(ctx, m);
      return `
      <div class="memo-row${ctx.state.masked ? ' memo-masked' : ''}" data-memo-open="${escapeHtml(m.id)}" role="button" tabindex="0">
        <span class="memo-row-bar memo-c-${m.color || 'none'}"></span>
        <div class="memo-row-main">
          <div class="memo-row-title">${m.pinned ? '📌 ' : ''}${escapeHtml(memoDisplayTitle(m))}</div>
          <div class="memo-row-preview">${previewHtml(m, 2, writable)}</div>
          <div class="memo-meta">${escapeHtml(memoMetaText(ctx, m))}${links}${writable ? '' : ' · 僅檢視'}</div>
        </div>
        ${copyMemoButtonHtml(ctx, m)}
      </div>`;
    })
    .join('');
}

function bindListOnce(ctx: UiContext): void {
  if (listBound) return;
  listBound = true;
  bindCardClicks(el('memoList'), ctx);
  el('memoAddBtn').addEventListener('click', () =>
    openMemoSheet(ctx, null, {
      ledgerId: ledgerFilter !== 'all' && !ctx.engine.isLedgerReadOnly(ledgerFilter) ? ledgerFilter : undefined,
    })
  );
  el('memoSearchInput').addEventListener('input', () => renderMemoTab(ctx));
  el('memoLedgerFilter').addEventListener('click', (e) => {
    const chip = (e.target as HTMLElement).closest<HTMLElement>('[data-ledger-filter]');
    if (!chip) return;
    ledgerFilter = chip.dataset.ledgerFilter || 'all';
    renderMemoTab(ctx);
  });
  el<HTMLInputElement>('memoHomeToggle').addEventListener('change', (e) => {
    safeSet(HOME_PREF_KEY, (e.target as HTMLInputElement).checked ? null : '0');
    renderHomeMemos(ctx);
  });
}

// ---------------------------------------------------------------- 檢視／編輯面板

export interface SheetOptions {
  /** 新 memo 放在哪個帳本（預設個人主帳本） */
  ledgerId?: string;
  /** 新 memo 自動連結這筆流水帳 */
  linkCashflowId?: string;
  /** 新 memo 的預設標題 */
  title?: string;
  body?: string;
  /** 關閉面板後呼叫（例如重畫編輯流水帳視窗的相關 Memo） */
  onClose?: () => void;
}

interface SheetState {
  ctx: UiContext;
  id: string;
  isNew: boolean;
  /** 已經寫入過（新 memo 第一次存檔後為 true） */
  persisted: boolean;
  draft: Pick<Memo, 'ledgerId' | 'title' | 'body' | 'pinned' | 'color' | 'linkedCashflowIds'>;
  /** 共同帳本「僅檢視」 */
  readOnly: boolean;
  /** 伺服器上的版本資訊（顯示最後編輯者） */
  source?: Memo;
  editing: boolean;
  folds: Set<number>;
  onClose?: () => void;
  saveTimer: ReturnType<typeof setTimeout> | null;
  pickerOpen: boolean;
  copyOpen: boolean;
  /** 上次存檔後只切換了這些待辦行；有其他修改時為 null（衝突時用來自動合併） */
  taskLines: Set<number> | null;
  /** v2.67.0: 內文的復原／重做（只在這次開啟期間有效） */
  history: MemoEditHistory;
}

let sheet: SheetState | null = null;
let sheetBound = false;

export function openMemoSheet(ctx: UiContext, memoId: string | null, opts: SheetOptions = {}): void {
  if (sheet) closeMemoSheet();
  const existing = memoId ? (ctx.engine.getSnapshot().memos || []).find((m) => m.id === memoId && !m.deletedAt) : undefined;
  if (memoId && !existing) {
    showToast('找不到這則 Memo，可能已被刪除', 'error');
    return;
  }
  bindSheetOnce();
  const id = existing?.id || crypto.randomUUID();
  const newLedgerId =
    opts.ledgerId && !ctx.engine.isLedgerReadOnly(opts.ledgerId) ? opts.ledgerId : DEFAULT_LEDGER_ID;
  const readOnly = existing ? !canWriteMemo(ctx, existing) : false;
  sheet = {
    ctx,
    id,
    isNew: !existing,
    persisted: Boolean(existing),
    readOnly,
    source: existing,
    draft: existing
      ? {
          ledgerId: existing.ledgerId || DEFAULT_LEDGER_ID,
          title: existing.title,
          body: existing.body,
          pinned: existing.pinned,
          color: existing.color,
          linkedCashflowIds: [...existing.linkedCashflowIds],
        }
      : {
          ledgerId: newLedgerId,
          title: opts.title || '',
          body: opts.body || '',
          pinned: false,
          color: '',
          linkedCashflowIds: opts.linkCashflowId ? [opts.linkCashflowId] : [],
        },
    editing: !existing,
    folds: readFolds(ctx, id),
    onClose: opts.onClose,
    saveTimer: null,
    pickerOpen: false,
    copyOpen: false,
    taskLines: new Set(),
    history: new MemoEditHistory(),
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
  if (s.readOnly) return true;
  if (!s.persisted && !hasContent(s)) return true;
  if (s.draft.body.length > MEMO_BODY_MAX) {
    showToast(`Memo 內文最多 ${MEMO_BODY_MAX.toLocaleString('en-US')} 字`, 'error');
    return false;
  }
  const taskOnlyLines = s.taskLines && s.taskLines.size > 0 ? [...s.taskLines] : undefined;
  s.taskLines = new Set();
  try {
    await s.ctx.engine.saveMemo({ id: s.id, ...s.draft }, { taskOnlyLines });
    const firstSave = !s.persisted;
    s.persisted = true;
    // 第一次存檔後帳本就不能再換：重畫讓選單變成唯讀
    if (firstSave && sheet === s) renderSheet();
    s.ctx.scheduleSync();
    setSaveStatus('已儲存');
    return true;
  } catch (err) {
    showToast(err instanceof Error ? err.message : 'Memo 儲存失敗', 'error');
    return false;
  }
}

function scheduleSave(delay = SAVE_DELAY_MS, taskOnly = false): void {
  const s = sheet;
  if (!s) return;
  if (!taskOnly) s.taskLines = null;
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
  flushInline();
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
  el('memoPinBtn').style.display = s.readOnly ? 'none' : '';
  el('memoEditBtn').style.display = s.readOnly ? 'none' : '';
  el('memoMenu').querySelector<HTMLElement>('[data-act="delete"]')!.style.display = s.readOnly ? 'none' : '';
  el('memoMenu').querySelector<HTMLElement>('[data-act="copyto"]')!.style.display =
    s.persisted && writableLedgers(ctx).some((l) => l.id !== draft.ledgerId) ? '' : 'none';
  el('memoEditBtn').textContent = s.editing ? '完成' : '編輯';
  el('memoSheet').classList.toggle('editing', s.editing);
  setSaveStatus(s.readOnly ? '僅檢視' : s.persisted ? '' : '新 Memo');
  renderCopyPanel();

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
  el('memoLinks').querySelectorAll<HTMLElement>('[data-act="unlink-cf"]').forEach((b) => (b.hidden = s.readOnly));
  renderPicker();

  if (s.editing) {
    const title = el<HTMLInputElement>('memoTitleInput');
    const body = el<HTMLTextAreaElement>('memoBodyInput');
    const ledgerSel = el<HTMLSelectElement>('memoLedgerSelect');
    const options = s.persisted ? ledgersOf(ctx).filter((l) => l.id === draft.ledgerId) : writableLedgers(ctx);
    if (!options.some((l) => l.id === draft.ledgerId)) options.unshift({ id: draft.ledgerId, name: ledgerName(ctx, draft.ledgerId) } as Ledger);
    ledgerSel.innerHTML = options
      .map((l) => `<option value="${escapeHtml(l.id)}"${l.id === draft.ledgerId ? ' selected' : ''}>${escapeHtml(l.id === DEFAULT_LEDGER_ID ? '個人（只有自己看得到）' : l.name + (l.isShared ? '（共用）' : ''))}</option>`)
      .join('');
    ledgerSel.disabled = s.persisted;
    // 只有個人主帳本可選時不顯示
    el('memoLedgerRow').style.display = options.length <= 1 && draft.ledgerId === DEFAULT_LEDGER_ID ? 'none' : '';
    el('memoLedgerHint').textContent = s.persisted
      ? '已存檔的 Memo 不能換帳本，可用「⋯ → 複製到其他帳本」'
      : isSharedLedger(ctx, draft.ledgerId)
        ? '這個帳本的成員都看得到這則 Memo'
        : '';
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
    const subtitle: string[] = [];
    if (draft.ledgerId !== DEFAULT_LEDGER_ID) subtitle.push(`${ledgerName(ctx, draft.ledgerId)}${isSharedLedger(ctx, draft.ledgerId) ? '（共用）' : ''}`);
    if (s.source?.updatedByName && isSharedLedger(ctx, draft.ledgerId)) subtitle.push(`最後由 ${s.source.updatedByName} 編輯`);
    if (s.source) subtitle.push(relativeTime(s.source.updatedAt));
    if (s.readOnly) subtitle.push('僅檢視');
    el('memoViewSub').textContent = subtitle.join(' · ');
    const html = renderMemoMarkdown(draft.body, { toggledFolds: s.folds, interactiveTasks: !s.readOnly, editableItems: !s.readOnly });
    el('memoView').innerHTML = draft.body.trim() ? html : '<div class="muted">（沒有內容，點「編輯」開始寫）</div>';
  }
  updateHistoryButtons();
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
    // v2.9.0: 主帳本以外的 memo 只能連結同帳本的帳
    .filter((c) => s.draft.ledgerId === DEFAULT_LEDGER_ID || (c.ledgerId || DEFAULT_LEDGER_ID) === s.draft.ledgerId)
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
  el('memoPickerHint').textContent =
    s.draft.ledgerId === DEFAULT_LEDGER_ID ? '' : `只列出「${ledgerName(s.ctx, s.draft.ledgerId)}」的帳`;
}

function renderCopyPanel(): void {
  const s = sheet;
  const panel = el('memoCopyPanel');
  if (!s || !s.copyOpen) {
    panel.style.display = 'none';
    return;
  }
  panel.style.display = '';
  el('memoCopySelect').innerHTML = writableLedgers(s.ctx)
    .filter((l) => l.id !== s.draft.ledgerId)
    .map((l) => `<option value="${escapeHtml(l.id)}">${escapeHtml(l.id === DEFAULT_LEDGER_ID ? '個人（只有自己看得到）' : l.name + (l.isShared ? '（共用）' : ''))}</option>`)
    .join('');
}

/** 複製到其他帳本：在目標帳本建立新 memo，原 memo 保留（不允許直接搬移，見 SDD §4） */
async function copyMemoTo(s: SheetState, targetLedgerId: string): Promise<void> {
  if (!(await flush(s))) return;
  // 主帳本可連結任何自己的帳；其他帳本只保留同帳本的連結
  const byId = new Map(s.ctx.engine.getSnapshot().cashflowLogs.map((c) => [c.id, c]));
  const links = s.draft.linkedCashflowIds.filter(
    (id) => targetLedgerId === DEFAULT_LEDGER_ID || (byId.get(id)?.ledgerId || DEFAULT_LEDGER_ID) === targetLedgerId
  );
  try {
    const copy = await s.ctx.engine.saveMemo({
      ledgerId: targetLedgerId,
      title: s.draft.title,
      body: s.draft.body,
      color: s.draft.color,
      pinned: false,
      linkedCashflowIds: links,
    });
    s.ctx.scheduleSync();
    showToast(`已複製到「${ledgerName(s.ctx, targetLedgerId)}」`, 'success');
    openMemoSheet(s.ctx, copy.id, { onClose: s.onClose });
  } catch (err) {
    showToast(err instanceof Error ? err.message : '複製失敗', 'error');
  }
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

function textareaState(ta: HTMLTextAreaElement): MemoHistoryState {
  return { value: ta.value, selStart: ta.selectionStart, selEnd: ta.selectionEnd };
}

/** 預覽模式的動作（表格「+」、勾選待辦）沒有游標，復原後游標放在最後 */
function viewState(body: string): MemoHistoryState {
  return { value: body, selStart: body.length, selEnd: body.length };
}

/** 快捷列的 ↶／↷ 與檢視模式標題列的 ↶ */
function updateHistoryButtons(): void {
  const s = sheet;
  const canUndo = Boolean(s && !s.readOnly && s.history.canUndo);
  const canRedo = Boolean(s && !s.readOnly && s.history.canRedo);
  el<HTMLButtonElement>('memoUndoTool').disabled = !canUndo;
  el<HTMLButtonElement>('memoRedoTool').disabled = !canRedo;
  el('memoUndoBtn').hidden = !canUndo || Boolean(s?.editing);
}

/** 退回上一個動作（dir = 'undo'）或重做（'redo'） */
function stepHistory(dir: 'undo' | 'redo'): void {
  const s = sheet;
  if (!s || s.readOnly) return;
  const ta = el<HTMLTextAreaElement>('memoBodyInput');
  const current = s.editing ? textareaState(ta) : viewState(s.draft.body);
  const target = dir === 'undo' ? s.history.undo(current) : s.history.redo(current);
  if (!target) return;
  s.draft.body = target.value;
  s.taskLines = null;
  if (s.editing) {
    ta.value = target.value;
    ta.setSelectionRange(target.selStart, target.selEnd);
    autosize(ta);
    updateCounter();
    updateHistoryButtons();
  } else {
    renderSheet();
  }
  scheduleSave();
}

/** v2.67.0: 快捷列 🧮：開啟計算機，結果帶入游標位置（有選取時取代選取的文字） */
function openMemoCalculator(ta: HTMLTextAreaElement): void {
  const s = sheet;
  if (!s || s.readOnly) return;
  const before = textareaState(ta);
  // 計算機開著時桌機鍵盤輸入給計算機，不要同時打進內文
  ta.blur();
  openCalculatorWith({
    label: 'Memo',
    currentValue: parseMemoNumber(before.value.slice(before.selStart, before.selEnd)),
    insert: (_raw, display) => {
      if (sheet !== s || !s.editing) return;
      // 計算期間內容沒變就用開啟時的選取範圍，否則插在目前游標
      const same = ta.value === before.value;
      const a = same ? before.selStart : ta.selectionStart;
      const b = same ? before.selEnd : ta.selectionEnd;
      ta.focus();
      ta.setSelectionRange(a, b);
      applyEdit(ta, ta.value.slice(0, a) + display + ta.value.slice(b), a + display.length);
    },
    onCancel: () => {
      if (sheet !== s || !s.editing) return;
      ta.focus();
      ta.setSelectionRange(before.selStart, before.selEnd);
    },
  });
}

function applyEdit(ta: HTMLTextAreaElement, value: string, selStart: number, selEnd = selStart): void {
  sheet?.history.record(textareaState(ta), 'action');
  ta.value = value;
  ta.setSelectionRange(selStart, selEnd);
  if (sheet) sheet.draft.body = value;
  autosize(ta);
  updateCounter();
  updateHistoryButtons();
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
    case 'undo':
    case 'redo':
      return stepHistory(action);
    case 'calc':
      return openMemoCalculator(ta);
    case 'link': {
      const r = insertMemoLink(value, a, b);
      return applyEdit(ta, r.value, r.caret, r.selEnd);
    }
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
    case 'hr': {
      const r = insertHorizontalRule(value, a);
      return applyEdit(ta, r.value, r.caret);
    }
    case 'table': {
      const r = insertTableTemplate(value, a);
      return applyEdit(ta, r.value, r.caret, r.selEnd);
    }
    case 'bold': {
      const sel = value.slice(a, b) || '粗體';
      return applyEdit(ta, `${value.slice(0, a)}**${sel}**${value.slice(b)}`, a + 2, a + 2 + sel.length);
    }
    case 'up':
    case 'down': {
      const r = moveMemoItem(value, a, action);
      if (r) applyEdit(ta, r.value, r.caret);
      return;
    }
    case 'indent':
    case 'outdent': {
      const r = indentLines(value, a, b, action === 'outdent');
      return applyEdit(ta, r.value, r.caret, r.selEnd);
    }
  }
}


// ---------------------------------------------------------------- v2.68.0 檢視畫面直接編輯（§6.3.1）

interface InlineEdit {
  kind: 'item' | 'cell';
  line: number;
  col: number;
  input: HTMLInputElement;
  /** 這個項目是在檢視畫面按 Enter 新增的（空白時離開就刪掉） */
  created: boolean;
  closed: boolean;
}

let inline: InlineEdit | null = null;

function inlineHost(kind: InlineEdit['kind'], line: number, col: number): HTMLElement | null {
  const view = el('memoView');
  if (kind === 'cell') return view.querySelector<HTMLElement>(`[data-cell="${line}:${col}"]`);
  return view.querySelector<HTMLElement>(`li[data-line="${line}"] > .md-li-text, li[data-line="${line}"] > .md-task-row > .md-li-text`);
}

/** 把檢視畫面的清單項目或表格儲存格換成輸入框 */
function startInline(kind: InlineEdit['kind'], line: number, col = 0, created = false, caretAtStart = false): void {
  const s = sheet;
  if (!s || s.readOnly || s.editing) return;
  const text = kind === 'cell' ? getTableCellText(s.draft.body, line, col) : getListItemText(s.draft.body, line);
  const host = inlineHost(kind, line, col);
  if (text === null || !host) return;
  const input = document.createElement('input');
  input.type = 'text';
  input.className = 'md-inline-input';
  input.value = text;
  input.enterKeyHint = kind === 'cell' ? 'next' : 'enter';
  input.setAttribute('aria-label', kind === 'cell' ? '編輯儲存格' : '編輯項目');
  host.replaceChildren(input);
  host.classList.add('editing');
  const state: InlineEdit = { kind, line, col, input, created, closed: false };
  inline = state;
  input.addEventListener('keydown', (e) => onInlineKeydown(e, state));
  input.addEventListener('paste', (e) => {
    const r = linkOnPaste(input.value, input.selectionStart ?? 0, input.selectionEnd ?? 0, e.clipboardData?.getData('text/plain') ?? '');
    if (!r) return;
    e.preventDefault();
    input.value = r.value;
    input.setSelectionRange(r.caret, r.caret);
  });
  input.addEventListener('blur', () => {
    if (inline === state && !state.closed) endInline(state, true);
  });
  input.focus();
  const caret = caretAtStart ? 0 : input.value.length;
  input.setSelectionRange(caret, caret);
}

/** 寫入輸入框的內容（有變才寫，算一步復原） */
function commitInline(state: InlineEdit): void {
  const s = sheet;
  if (!s) return;
  const value = state.input.value;
  const body = s.draft.body;
  let next: string;
  if (state.kind === 'item' && state.created && !value.trim()) next = removeMemoLine(body, state.line);
  else if (state.kind === 'item') next = setListItemText(body, state.line, value);
  else next = setTableCellText(body, state.line, state.col, value);
  if (next === body) return;
  s.history.record(viewState(body), 'action');
  s.draft.body = next;
  s.taskLines = null;
  updateCounter();
  scheduleSave();
}

function endInline(state: InlineEdit, commit: boolean): void {
  state.closed = true;
  if (inline === state) inline = null;
  if (commit) commitInline(state);
  else if (state.created && !state.input.value.trim() && sheet) {
    // 取消剛新增的空白項目：直接拿掉
    commitInline(state);
  }
  renderSheet();
}

/** 離開 Memo、切換編輯模式前，把正在編輯的內容存起來 */
function flushInline(): void {
  if (inline && !inline.closed) endInline(inline, true);
}

function onInlineKeydown(e: KeyboardEvent, state: InlineEdit): void {
  if (e.isComposing || e.keyCode === 229) return;
  const s = sheet;
  if (!s) return;
  const value = state.input.value;
  if (e.key === 'Escape') {
    e.preventDefault();
    endInline(state, false);
    return;
  }
  if (state.kind === 'item') {
    if (e.key === 'Enter') {
      e.preventDefault();
      if (!value.trim()) {
        // 空白項目按 Enter：拿掉這一項、結束（同編輯器的清單延續）
        state.closed = true;
        inline = null;
        s.history.record(viewState(s.draft.body), 'action');
        s.draft.body = removeMemoLine(s.draft.body, state.line);
        s.taskLines = null;
        updateCounter();
        scheduleSave();
        renderSheet();
        return;
      }
      state.closed = true;
      inline = null;
      commitInline(state);
      const r = insertListItemAfter(s.draft.body, state.line);
      if (!r) return renderSheet();
      s.history.record(viewState(s.draft.body), 'action');
      s.draft.body = r.value;
      scheduleSave();
      renderSheet();
      startInline('item', r.line, 0, true);
      return;
    }
    if (e.key === 'Backspace' && !value && state.input.selectionStart === 0) {
      // 空白項目按倒退鍵：拿掉這一項，接著編輯上一項
      e.preventDefault();
      state.closed = true;
      inline = null;
      s.history.record(viewState(s.draft.body), 'action');
      s.draft.body = removeMemoLine(s.draft.body, state.line);
      s.taskLines = null;
      updateCounter();
      scheduleSave();
      renderSheet();
      if (state.line > 0 && getListItemText(s.draft.body, state.line - 1) !== null) startInline('item', state.line - 1);
      return;
    }
    return;
  }
  // 表格：Enter 到下一列同一欄，Tab／Shift+Tab 到下一格／上一格
  const dir = e.key === 'Enter' ? 'down' : e.key === 'Tab' ? (e.shiftKey ? 'prev' : 'next') : null;
  if (!dir) return;
  e.preventDefault();
  state.closed = true;
  inline = null;
  commitInline(state);
  const next = adjacentTableCell(s.draft.body, state.line, state.col, dir);
  renderSheet();
  if (next) startInline('cell', next.line, next.col);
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
    flushInline();
    s.editing = !s.editing;
    s.pickerOpen = false;
    s.history.breakCoalescing();
    if (!s.editing) void flush(s);
    renderSheet();
    if (s.editing) el<HTMLTextAreaElement>('memoBodyInput').focus();
  });

  el('memoUndoBtn').addEventListener('click', () => stepHistory('undo'));

  el('memoPinBtn').addEventListener('click', () => {
    const s = sheet;
    if (!s) return;
    s.draft.pinned = !s.draft.pinned;
    s.taskLines = null;
    renderSheet();
    showToast(s.draft.pinned ? '已置頂' : '已取消置頂');
    void flush(s);
  });

  // v2.61.0: 📋 一鍵複製目前這則 Memo（含尚未存檔的編輯內容），不用再進「⋯」選單
  el('memoQuickCopyBtn').addEventListener('click', () => {
    if (sheet) void copyMemoDraft(sheet.draft);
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
    const text = memoCopyText(s.draft);
    if (btn.dataset.act === 'copyto') {
      s.copyOpen = true;
      renderCopyPanel();
      return;
    }
    if (btn.dataset.act === 'copy') {
      await copyMemoDraft(s.draft);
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

  el('memoCopyCancel').addEventListener('click', () => {
    if (!sheet) return;
    sheet.copyOpen = false;
    renderCopyPanel();
  });
  el('memoCopyConfirm').addEventListener('click', () => {
    const s = sheet;
    const target = el<HTMLSelectElement>('memoCopySelect').value;
    if (!s || !target) return;
    s.copyOpen = false;
    void copyMemoTo(s, target);
  });
  el<HTMLSelectElement>('memoLedgerSelect').addEventListener('change', (e) => {
    const s = sheet;
    if (!s || s.persisted) return;
    const next = (e.target as HTMLSelectElement).value || DEFAULT_LEDGER_ID;
    s.draft.ledgerId = next;
    if (next !== DEFAULT_LEDGER_ID) {
      const byId = new Map(s.ctx.engine.getSnapshot().cashflowLogs.map((c) => [c.id, c]));
      const kept = s.draft.linkedCashflowIds.filter((id) => (byId.get(id)?.ledgerId || DEFAULT_LEDGER_ID) === next);
      if (kept.length !== s.draft.linkedCashflowIds.length) showToast('已移除不屬於這個帳本的連結');
      s.draft.linkedCashflowIds = kept;
    }
    renderSheet();
  });

  // 編輯
  el<HTMLInputElement>('memoTitleInput').addEventListener('input', (e) => {
    if (!sheet) return;
    sheet.draft.title = (e.target as HTMLInputElement).value;
    scheduleSave();
  });
  const body = el<HTMLTextAreaElement>('memoBodyInput');
  // v2.67.0: 打字前記下修改前的內容；瀏覽器內建的復原（例如右鍵選單、搖一搖）也改用我們的紀錄
  body.addEventListener('beforeinput', (e) => {
    if (!sheet) return;
    if (e.inputType === 'historyUndo' || e.inputType === 'historyRedo') {
      e.preventDefault();
      stepHistory(e.inputType === 'historyUndo' ? 'undo' : 'redo');
      return;
    }
    sheet.history.record(textareaState(body), 'typing');
  });
  body.addEventListener('input', () => {
    if (!sheet) return;
    sheet.draft.body = body.value;
    autosize(body);
    updateCounter();
    updateHistoryButtons();
    scheduleSave();
  });
  // v2.69.0: 選取文字後貼上網址，自動變成 [文字](網址)
  body.addEventListener('paste', (e) => {
    if (!sheet || sheet.readOnly) return;
    const text = e.clipboardData?.getData('text/plain') ?? '';
    const r = linkOnPaste(body.value, body.selectionStart, body.selectionEnd, text);
    if (!r) return;
    e.preventDefault();
    applyEdit(body, r.value, r.caret);
  });
  // 點擊或方向鍵移動游標後，下一次打字算新的一步
  body.addEventListener('pointerdown', () => sheet?.history.breakCoalescing());
  body.addEventListener('keydown', (e) => {
    const mod = (e.ctrlKey || e.metaKey) && !e.altKey;
    if (mod && (e.key === 'z' || e.key === 'Z')) {
      e.preventDefault();
      stepHistory(e.shiftKey ? 'redo' : 'undo');
      return;
    }
    if (mod && !e.shiftKey && (e.key === 'y' || e.key === 'Y')) {
      e.preventDefault();
      stepHistory('redo');
      return;
    }
    if (e.key.startsWith('Arrow') && !e.altKey) sheet?.history.breakCoalescing();
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && body.selectionStart === body.selectionEnd) {
      const r = continueListOnEnter(body.value, body.selectionStart);
      if (r) {
        e.preventDefault();
        applyEdit(body, r.value, r.caret);
      }
    } else if (e.altKey && !e.shiftKey && !e.ctrlKey && !e.metaKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
      // v2.66.0: Alt + ↑／↓ 和上一個／下一個項目互換
      e.preventDefault();
      toolbarAction(e.key === 'ArrowUp' ? 'up' : 'down');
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
    if (!box || !sheet || sheet.readOnly) return;
    const line = Number(box.dataset.taskLine);
    sheet.history.record(viewState(sheet.draft.body), 'action');
    sheet.draft.body = toggleTaskAt(sheet.draft.body, line);
    updateHistoryButtons();
    sheet.taskLines?.add(line);
    box.closest('li')?.classList.toggle('done', box.checked);
    // 從正在編輯的項目直接點勾選框時，畫面已經重新渲染過，這個勾選框不在畫面上了
    if (!box.isConnected) renderSheet();
    scheduleSave(TASK_SAVE_DELAY_MS, true);
  });
  view.addEventListener('click', (e) => {
    let target = e.target as HTMLElement;
    // 從正在編輯的項目點到別處時，blur 已經重新渲染畫面；用點擊位置找回新畫面上的元素
    if (!target.isConnected) {
      const hit = document.elementFromPoint(e.clientX, e.clientY);
      if (!(hit instanceof HTMLElement) || !view.contains(hit)) return;
      target = hit;
    }
    if (target.closest('.md-inline-input')) return;
    // v2.66.0: 表格右側「+」加一欄、下方「+」加一列；點儲存格直接進入編輯並把游標放在那一格
    const add = target.closest<HTMLButtonElement>('button[data-table-add]');
    if (add) {
      if (!sheet || sheet.readOnly) return;
      const start = Number(add.dataset.tableLine);
      const kind = add.dataset.tableAdd;
      sheet.history.record(viewState(sheet.draft.body), 'action');
      sheet.draft.body = kind === 'col' ? addTableColumn(sheet.draft.body, start) : addTableRow(sheet.draft.body, start);
      sheet.taskLines = null;
      renderSheet();
      updateCounter();
      scheduleSave();
      // 重新渲染後把焦點放回同一顆按鈕，連按幾下也不用重新找位置
      view.querySelector<HTMLButtonElement>(`button[data-table-add="${kind}"][data-table-line="${start}"]`)?.focus();
      return;
    }
    // v2.68.0: 點儲存格或清單項目的文字，就地出現輸入框直接改
    const cell = target.closest<HTMLElement>('[data-cell]');
    if (cell && !target.closest('a') && sheet && !sheet.readOnly) {
      const [line, col] = cell.dataset.cell!.split(':').map(Number);
      flushInline();
      startInline('cell', line, col);
      return;
    }
    const itemText = target.closest<HTMLElement>('.md-li-text');
    const li = itemText?.closest<HTMLElement>('li[data-line]');
    if (itemText && li && !target.closest('a') && sheet && !sheet.readOnly) {
      flushInline();
      startInline('item', Number(li.dataset.line));
      return;
    }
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
      openCashFlowEditModal(ctx, cf);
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

async function copyMemoDraft(draft: Pick<Memo, 'title' | 'body'>): Promise<void> {
  if (await copyTextToClipboard(memoCopyText(draft))) showToast('已複製 Memo 內容', 'success');
  else showToast('無法複製，請手動選取文字', 'error');
}
