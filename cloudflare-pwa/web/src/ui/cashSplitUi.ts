/**
 * v2.6.0: 現金分配計算機（工具 → 現金分配）
 * v2.7.0: 人員、分擔項目與金額存在 settings.cashSplit，隨設定同步到雲端（migration 0029）。
 *         v2.6.0 存在這台裝置 localStorage 的資料，第一次打開時若雲端是空的會自動搬上去。
 * v2.10.0: 多份分配單（名稱、日期），主金額由多筆收到的現金加總；人員名單共用。
 *
 * 計算邏輯在 shared/cashSplit.ts。
 */
import {
  CASH_SPLIT_MAX_INCOMES,
  CASH_SPLIT_MAX_ITEMS,
  CASH_SPLIT_MAX_PERSONS,
  CASH_SPLIT_MAX_SHEETS,
  cashSplitComputeInput,
  cashSplitSheetTotal,
  computeCashSplit,
  createCashSplitSheet,
  createEmptyCashSplitState,
  formatCashSplitText,
  isEmptyCashSplitState,
  normalizeCashSplitState,
  removeCashSplitPerson,
  sortedCashSplitSheets,
  type CashSplitSheet,
  type CashSplitState,
} from '../../../shared/cashSplit';
import { evaluateCalcExpression } from '../../../shared/calculator';
import { todayInTimeZone } from '../../../shared/dates';
import { openCalculatorFor } from './calculatorUi';
import { el, escapeHtml, showToast } from './helpers';
import type { UiContext } from './state';

const CALC_SVG =
  '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4" y="2" width="16" height="20" rx="2"/><path d="M8 6h8M8 11h.01M12 11h.01M16 11h.01M8 15h.01M12 15h.01M16 15h.01M8 19h.01M12 19h.01M16 19h.01"/></svg>';

/** v2.6.0 的本機儲存位置（只用來搬到雲端） */
const LEGACY_STORAGE_PREFIX = 'finance_cash_split_v1';
/** 停止輸入多久後寫入（避免每打一個字就產生一次同步） */
const SAVE_DELAY_MS = 800;

let state: CashSplitState = createEmptyCashSplitState();
let bound = false;
let rendered = false;
let loadedUserKey: string | null = null;
/** 上次看到（或自己寫入）的雲端內容；不同才代表別的裝置改過 */
let lastSeenRemoteJson = '';
let saveTimer: ReturnType<typeof setTimeout> | null = null;
let currentCtx: UiContext | null = null;

function userKey(ctx: UiContext): string {
  return ctx.state.currentUser?.id || 'local';
}

function readLegacy(key: string): CashSplitState | null {
  try {
    const raw = localStorage.getItem(`${LEGACY_STORAGE_PREFIX}:${key}`);
    if (!raw) return null;
    const parsed = normalizeCashSplitState(JSON.parse(raw));
    return isEmptyCashSplitState(parsed) ? null : parsed;
  } catch {
    return null;
  }
}

function removeLegacy(key: string): void {
  try {
    localStorage.removeItem(`${LEGACY_STORAGE_PREFIX}:${key}`);
  } catch {
    /* ignore */
  }
}

/** 從同步資料讀入；回傳畫面是否需要重畫 */
function load(ctx: UiContext): boolean {
  const key = userKey(ctx);
  const remote = normalizeCashSplitState(ctx.engine.getSnapshot().settings.cashSplit ?? null);
  const remoteJson = JSON.stringify(remote);
  if (loadedUserKey !== key) {
    if (saveTimer !== null) {
      clearTimeout(saveTimer);
      saveTimer = null;
    }
    loadedUserKey = key;
    lastSeenRemoteJson = remoteJson;
    state = remote;
    const legacy = isEmptyCashSplitState(remote) ? readLegacy(key) : null;
    if (legacy) {
      state = legacy;
      void flush(ctx).then((ok) => ok && removeLegacy(key));
    } else if (!isEmptyCashSplitState(remote)) {
      removeLegacy(key);
    }
    return true;
  }
  // 自己還有沒寫出去的修改，或雲端沒有變化：保留畫面（也避免打字時輸入框被重畫）
  if (saveTimer !== null || remoteJson === lastSeenRemoteJson) return false;
  lastSeenRemoteJson = remoteJson;
  if (remoteJson === JSON.stringify(normalizeCashSplitState(state))) return false;
  state = remote;
  return true;
}

async function flush(ctx: UiContext): Promise<boolean> {
  if (saveTimer !== null) {
    clearTimeout(saveTimer);
    saveTimer = null;
  }
  const next = normalizeCashSplitState(state);
  lastSeenRemoteJson = JSON.stringify(next);
  try {
    await ctx.engine.saveCashSplit(next);
    return true;
  } catch (err) {
    showToast(err instanceof Error ? err.message : '現金分配儲存失敗', 'error');
    return false;
  }
}

function save(ctx: UiContext): void {
  if (saveTimer !== null) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    saveTimer = null;
    void flush(ctx);
  }, SAVE_DELAY_MS);
}

function newId(): string {
  return typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
}

function fmt(n: number, decimals = 0): string {
  return n.toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: decimals });
}

/** 數字或算式（例如 1200+350、3×500）；算式不完整時當 0 */
function parseAmount(v: string): number {
  const n = Number(v.replace(/,/g, ''));
  if (Number.isFinite(n)) return n;
  const r = evaluateCalcExpression(v);
  return r.ok && r.value !== null && Number.isFinite(r.value) ? Math.round(r.value * 100) / 100 : 0;
}

/** 離開欄位時把算式換成結果 */
function normalizeExpressionField(input: HTMLInputElement): void {
  const raw = input.value.trim();
  if (!raw || Number.isFinite(Number(raw.replace(/,/g, '')))) return;
  const r = evaluateCalcExpression(raw);
  if (r.ok && r.value !== null && Number.isFinite(r.value)) {
    input.value = String(Math.round(r.value * 100) / 100);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  } else {
    showToast(r.error || '算式格式錯誤', 'error');
  }
}


function touch(sheet: CashSplitSheet): void {
  sheet.updatedAt = new Date().toISOString();
}

function today(): string {
  try {
    return todayInTimeZone();
  } catch {
    return new Date().toISOString().slice(0, 10);
  }
}

/** 目前的分配單；沒有任何分配單時先在記憶體建立一份（有修改才會存檔） */
function currentSheet(): CashSplitSheet {
  let sheet = state.sheets.find((s) => s.id === state.activeSheetId) || sortedCashSplitSheets(state)[0];
  if (!sheet) {
    sheet = createCashSplitSheet(null, 'blank', defaultSheetName(), today());
    state.sheets.push(sheet);
  }
  state.activeSheetId = sheet.id;
  return sheet;
}

function defaultSheetName(): string {
  const m = Number(today().slice(5, 7));
  return `${m} 月分配`;
}

function sheetLabel(sheet: CashSplitSheet): string {
  return `${sheet.name} · ${sheet.date.replace(/-/g, '/')} · ${fmt(cashSplitSheetTotal(sheet), 2)}`;
}

function renderSheetBar(): void {
  const sheet = currentSheet();
  const select = el<HTMLSelectElement>('csSheetSelect');
  select.innerHTML = sortedCashSplitSheets(state)
    .map((s) => `<option value="${escapeHtml(s.id)}"${s.id === sheet.id ? ' selected' : ''}>${escapeHtml(sheetLabel(s))}</option>`)
    .join('');
  const name = el<HTMLInputElement>('csSheetName');
  const date = el<HTMLInputElement>('csSheetDate');
  if (document.activeElement !== name) name.value = sheet.name;
  if (document.activeElement !== date) date.value = sheet.date;
}

function renderIncomes(): void {
  const sheet = currentSheet();
  if (!sheet.incomes.length) sheet.incomes.push({ id: newId(), label: '', amount: 0 });
  el('csIncomeList').innerHTML = sheet.incomes
    .map(
      (inc) => `
      <div class="cs-income-row" data-income-id="${escapeHtml(inc.id)}">
        <input type="text" class="cs-input cs-income-label" data-inc-field="label" value="${escapeHtml(inc.label)}" placeholder="說明（可留空），例如 房客 A" maxlength="40" />
        <input type="text" class="cs-input cs-amount tnum" data-inc-field="amount" inputmode="decimal" value="${inc.amount ? escapeHtml(inc.amount) : ''}" placeholder="金額" aria-label="金額" />
        <button type="button" class="cs-calc-btn sm" data-inc-action="calc" aria-label="用計算機輸入金額" title="計算機">${CALC_SVG}</button>
        <button type="button" class="icon-btn sm" data-inc-action="delete" aria-label="刪除這筆" title="刪除這筆">✕</button>
      </div>`
    )
    .join('');
  renderIncomeTotal();
}

function renderIncomeTotal(): void {
  el('csIncomeTotal').textContent = fmt(cashSplitSheetTotal(currentSheet()), 2);
}

function renderPersons(): void {
  const list = el('csPersonList');
  const sheet = currentSheet();
  if (!state.persons.length) {
    list.innerHTML = '<div class="muted" style="padding:4px 0">還沒有人員，先在上方輸入名字新增</div>';
    return;
  }
  const excluded = new Set(sheet.excludedPersonIds);
  list.innerHTML = state.persons
    .map(
      (p) => `
      <div class="cs-person-row" data-person-id="${escapeHtml(p.id)}">
        <label class="cs-check">
          <input type="checkbox" data-cs-action="toggle-person" ${excluded.has(p.id) ? '' : 'checked'} />
          <span>${escapeHtml(p.name)}</span>
        </label>
        <button type="button" class="icon-btn sm" data-cs-action="rename-person" aria-label="重新命名 ${escapeHtml(p.name)}" title="重新命名">✎</button>
        <button type="button" class="icon-btn sm" data-cs-action="delete-person" aria-label="刪除 ${escapeHtml(p.name)}" title="刪除">✕</button>
      </div>`
    )
    .join('');
}

function renderItems(): void {
  const list = el('csItemList');
  const sheet = currentSheet();
  if (!sheet.items.length) {
    list.innerHTML = '<div class="muted" style="padding:4px 0">沒有分擔項目，主金額會直接平分</div>';
    return;
  }
  const excluded = new Set(sheet.excludedPersonIds);
  list.innerHTML = sheet.items
    .map((it) => {
      const chips = state.persons
        .map((p) => {
          const on = it.bearerIds.includes(p.id);
          const included = !excluded.has(p.id);
          return `<button type="button" class="chip-btn sm${on ? ' active' : ''}${included ? '' : ' cs-chip-off'}" data-cs-action="toggle-bearer" data-person-id="${escapeHtml(p.id)}" aria-pressed="${on}" title="${included ? '' : '（這次未參與分配）'}">${escapeHtml(p.name)}</button>`;
        })
        .join('');
      return `
      <div class="cs-item${it.enabled ? '' : ' cs-item-disabled'}" data-item-id="${escapeHtml(it.id)}">
        <div class="cs-item-head">
          <input type="checkbox" data-cs-action="toggle-item" ${it.enabled ? 'checked' : ''} aria-label="這次扣除此項目" title="這次扣除此項目" />
          <input type="text" class="cs-input" data-cs-field="name" value="${escapeHtml(it.name)}" placeholder="項目名稱" maxlength="40" />
          <input type="text" class="cs-input cs-amount tnum" data-cs-field="amount" inputmode="decimal" value="${it.amount ? escapeHtml(it.amount) : ''}" placeholder="金額" aria-label="金額" />
          <button type="button" class="cs-calc-btn sm" data-cs-action="calc" aria-label="用計算機輸入金額" title="計算機">${CALC_SVG}</button>
          <button type="button" class="icon-btn sm" data-cs-action="delete-item" aria-label="刪除項目" title="刪除項目">✕</button>
        </div>
        <div class="cs-item-bearers">
          <span class="muted">分擔：</span>
          ${chips || '<span class="muted">先新增人員</span>'}
          ${state.persons.length > 1 ? '<button type="button" class="chip-btn sm cs-chip-all" data-cs-action="all-bearers">全部</button>' : ''}
        </div>
      </div>`;
    })
    .join('');
}

function currentResult() {
  return computeCashSplit(cashSplitComputeInput(state, currentSheet()));
}

function renderResult(): void {
  const box = el('csResult');
  const result = currentResult();
  if (result.participantCount === 0) {
    box.innerHTML = '<div class="muted">勾選至少一位參與分配的人員</div>';
    return;
  }
  const rows = result.persons
    .map((p) => {
      const ded = p.deductions.length
        ? p.deductions.map((d) => `<div class="cs-ded">− ${escapeHtml(d.itemName)} <span class="tnum">${fmt(d.amount, 2)}</span></div>`).join('')
        : '';
      const adj = p.adjustment ? `<span class="badge" title="四捨五入尾差">${p.adjustment > 0 ? '+' : ''}${p.adjustment} 尾差</span>` : '';
      return `
      <div class="cs-result-row">
        <div class="cs-result-main">
          <div class="cs-result-name">${escapeHtml(p.name)} ${adj}</div>
          <div class="muted tnum">平分 ${fmt(p.baseShare, 2)}${p.totalDeduction ? `，扣除 ${fmt(p.totalDeduction, 2)}` : ''}</div>
          ${ded}
        </div>
        <div class="cs-result-amount tnum" style="color:${p.payout < 0 ? 'var(--neg)' : 'var(--text)'}">${fmt(p.payout)}</div>
      </div>`;
    })
    .join('');
  const warn = result.unassignedItems.length
    ? `<div class="cs-warn">⚠️ 以下項目沒有勾選參與的分擔人員，未扣除：${result.unassignedItems
        .map((u) => `${escapeHtml(u.itemName)} ${fmt(u.amount, 2)}`)
        .join('、')}</div>`
    : '';
  const negative = result.persons.some((p) => p.payout < 0)
    ? '<div class="cs-warn">有人的分擔費用超過可分得金額（紅字），代表他需要補錢</div>'
    : '';
  box.innerHTML = `
    <div class="cs-summary tnum">
      <div><span class="muted">主金額</span><strong>${fmt(result.total, 2)}</strong></div>
      <div><span class="muted">分擔費用</span><strong>${fmt(result.appliedItemsTotal, 2)}</strong></div>
      <div><span class="muted">合計發出</span><strong>${fmt(result.payoutSum)}</strong></div>
    </div>
    ${warn}${negative}
    <div class="cs-result-list">${rows}</div>
    <div class="muted" style="margin-top:6px">金額四捨五入到元，尾差依小數大小分給個人，合計會等於主金額扣掉分擔費用。</div>`;
}

function renderAll(): void {
  renderSheetBar();
  renderIncomes();
  renderPersons();
  renderItems();
  renderResult();
}

/** 金額或名稱變了：只更新數字相關的地方，不重畫輸入框 */
function refreshTotals(): void {
  renderIncomeTotal();
  renderSheetBar();
  renderResult();
}

export function renderCashSplitTab(ctx: UiContext): void {
  if (!document.getElementById('subtab-cashsplit')) return;
  currentCtx = ctx;
  const changed = load(ctx);
  bindOnce(ctx);
  if (changed || !rendered) {
    rendered = true;
    renderAll();
  }
}

function addPerson(ctx: UiContext): void {
  const input = el<HTMLInputElement>('csPersonNameInput');
  const name = input.value.trim().slice(0, 40);
  if (!name) {
    input.focus();
    return;
  }
  if (state.persons.length >= CASH_SPLIT_MAX_PERSONS) {
    showToast(`最多 ${CASH_SPLIT_MAX_PERSONS} 位人員`, 'error');
    return;
  }
  if (state.persons.some((p) => p.name === name)) {
    showToast('已經有同名的人員', 'error');
    return;
  }
  state.persons.push({ id: newId(), name });
  input.value = '';
  save(ctx);
  renderAll();
  input.focus();
}

function addSheet(ctx: UiContext, mode: 'template' | 'copy'): void {
  if (state.sheets.length >= CASH_SPLIT_MAX_SHEETS) {
    showToast(`最多 ${CASH_SPLIT_MAX_SHEETS} 份分配單，請先刪除不需要的`, 'error');
    return;
  }
  const from = currentSheet();
  const sheet = createCashSplitSheet(from, mode, mode === 'copy' ? `${from.name}（複製）` : defaultSheetName(), today());
  state.sheets.push(sheet);
  state.activeSheetId = sheet.id;
  save(ctx);
  renderAll();
  showToast(mode === 'copy' ? '已複製一份分配單' : '已新增分配單，沿用項目與分擔人，金額已清空');
  const name = el<HTMLInputElement>('csSheetName');
  name.focus();
  name.select();
}

function bindOnce(ctx: UiContext): void {
  if (bound) return;
  bound = true;

  // 離開 App 前把還沒寫出去的修改存起來
  const flushPending = () => {
    if (saveTimer !== null && currentCtx) void flush(currentCtx);
  };
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') flushPending();
  });
  window.addEventListener('pagehide', flushPending);

  // 分配單
  el<HTMLSelectElement>('csSheetSelect').addEventListener('change', (e) => {
    state.activeSheetId = (e.target as HTMLSelectElement).value;
    renderAll();
  });
  el('csSheetNewBtn').addEventListener('click', () => addSheet(ctx, 'template'));
  el('csSheetCopyBtn').addEventListener('click', () => addSheet(ctx, 'copy'));
  el('csSheetDeleteBtn').addEventListener('click', () => {
    const sheet = currentSheet();
    if (!window.confirm(`刪除分配單「${sheet.name}」？人員名單會保留。`)) return;
    state.sheets = state.sheets.filter((s) => s.id !== sheet.id);
    state.activeSheetId = sortedCashSplitSheets(state)[0]?.id ?? null;
    save(ctx);
    renderAll();
  });
  el<HTMLInputElement>('csSheetName').addEventListener('input', (e) => {
    const sheet = currentSheet();
    sheet.name = (e.target as HTMLInputElement).value.slice(0, 40);
    touch(sheet);
    save(ctx);
    renderSheetBar();
  });
  el<HTMLInputElement>('csSheetName').addEventListener('change', (e) => {
    const sheet = currentSheet();
    if (!sheet.name.trim()) {
      sheet.name = defaultSheetName();
      (e.target as HTMLInputElement).value = sheet.name;
      save(ctx);
      renderSheetBar();
    }
  });
  el<HTMLInputElement>('csSheetDate').addEventListener('change', (e) => {
    const v = (e.target as HTMLInputElement).value;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) return;
    const sheet = currentSheet();
    sheet.date = v;
    touch(sheet);
    save(ctx);
    renderSheetBar();
  });

  // 收到的現金
  el('csAddIncomeBtn').addEventListener('click', () => {
    const sheet = currentSheet();
    if (sheet.incomes.length >= CASH_SPLIT_MAX_INCOMES) {
      showToast(`一份分配單最多 ${CASH_SPLIT_MAX_INCOMES} 筆`, 'error');
      return;
    }
    const id = newId();
    sheet.incomes.push({ id, label: '', amount: 0 });
    touch(sheet);
    save(ctx);
    renderIncomes();
    document.querySelector<HTMLInputElement>(`#csIncomeList [data-income-id="${CSS.escape(id)}"] [data-inc-field="label"]`)?.focus();
  });
  const incomeList = el('csIncomeList');
  incomeList.addEventListener('input', (e) => {
    const target = e.target as HTMLInputElement;
    const row = target.closest<HTMLElement>('[data-income-id]');
    const sheet = currentSheet();
    const inc = row && sheet.incomes.find((x) => x.id === row.dataset.incomeId);
    if (!inc) return;
    if (target.dataset.incField === 'label') inc.label = target.value.slice(0, 40);
    else if (target.dataset.incField === 'amount') inc.amount = parseAmount(target.value);
    else return;
    touch(sheet);
    save(ctx);
    refreshTotals();
  });
  incomeList.addEventListener('change', (e) => {
    const target = e.target as HTMLInputElement;
    if (target.dataset.incField === 'amount') normalizeExpressionField(target);
  });
  incomeList.addEventListener('click', (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLElement>('[data-inc-action]');
    const row = btn?.closest<HTMLElement>('[data-income-id]');
    if (!btn || !row) return;
    const sheet = currentSheet();
    if (btn.dataset.incAction === 'calc') {
      const input = row.querySelector<HTMLInputElement>('[data-inc-field="amount"]');
      if (input) openCalculatorFor(input);
      return;
    }
    if (btn.dataset.incAction === 'delete') {
      sheet.incomes = sheet.incomes.filter((x) => x.id !== row.dataset.incomeId);
      touch(sheet);
      save(ctx);
      renderIncomes();
      refreshTotals();
    }
  });

  // 人員
  el('csAddPersonBtn').addEventListener('click', () => addPerson(ctx));
  el<HTMLInputElement>('csPersonNameInput').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      addPerson(ctx);
    }
  });
  el('csPersonList').addEventListener('change', (e) => {
    const target = e.target as HTMLElement;
    const row = target.closest<HTMLElement>('[data-person-id]');
    if (!row || target.dataset.csAction !== 'toggle-person') return;
    const sheet = currentSheet();
    const pid = row.dataset.personId!;
    const included = (target as HTMLInputElement).checked;
    sheet.excludedPersonIds = included
      ? sheet.excludedPersonIds.filter((x) => x !== pid)
      : [...new Set([...sheet.excludedPersonIds, pid])];
    touch(sheet);
    save(ctx);
    renderItems();
    renderResult();
  });
  el('csPersonList').addEventListener('click', (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLElement>('[data-cs-action]');
    const row = btn?.closest<HTMLElement>('[data-person-id]');
    if (!btn || !row) return;
    const p = state.persons.find((x) => x.id === row.dataset.personId);
    if (!p) return;
    if (btn.dataset.csAction === 'rename-person') {
      const next = window.prompt('人員名稱', p.name)?.trim().slice(0, 40);
      if (!next || next === p.name) return;
      if (state.persons.some((x) => x.id !== p.id && x.name === next)) {
        showToast('已經有同名的人員', 'error');
        return;
      }
      p.name = next;
    } else if (btn.dataset.csAction === 'delete-person') {
      const others = state.sheets.length > 1 ? '，所有分配單都會移除他' : '';
      if (!window.confirm(`刪除「${p.name}」${others}？各項目的分擔名單也會移除他。`)) return;
      state = removeCashSplitPerson(state, p.id);
    } else {
      return;
    }
    save(ctx);
    renderAll();
  });

  // 分擔項目
  el('csAddItemBtn').addEventListener('click', () => {
    const sheet = currentSheet();
    if (sheet.items.length >= CASH_SPLIT_MAX_ITEMS) {
      showToast(`最多 ${CASH_SPLIT_MAX_ITEMS} 個項目`, 'error');
      return;
    }
    const id = newId();
    sheet.items.push({ id, name: '', amount: 0, bearerIds: [], enabled: true });
    touch(sheet);
    save(ctx);
    renderItems();
    renderResult();
    document.querySelector<HTMLInputElement>(`#csItemList [data-item-id="${CSS.escape(id)}"] [data-cs-field="name"]`)?.focus();
  });

  const itemList = el('csItemList');
  itemList.addEventListener('input', (e) => {
    const target = e.target as HTMLInputElement;
    const row = target.closest<HTMLElement>('[data-item-id]');
    const sheet = currentSheet();
    const it = row && sheet.items.find((x) => x.id === row.dataset.itemId);
    if (!it) return;
    if (target.dataset.csField === 'name') it.name = target.value.slice(0, 40);
    else if (target.dataset.csField === 'amount') it.amount = parseAmount(target.value);
    else return;
    touch(sheet);
    save(ctx);
    renderResult();
  });
  itemList.addEventListener('change', (e) => {
    const target = e.target as HTMLInputElement;
    if (target.dataset.csField === 'amount') {
      normalizeExpressionField(target);
      return;
    }
    if (target.dataset.csAction !== 'toggle-item') return;
    const row = target.closest<HTMLElement>('[data-item-id]');
    const sheet = currentSheet();
    const it = row && sheet.items.find((x) => x.id === row.dataset.itemId);
    if (!it || !row) return;
    it.enabled = target.checked;
    row.classList.toggle('cs-item-disabled', !it.enabled);
    touch(sheet);
    save(ctx);
    renderResult();
  });
  itemList.addEventListener('click', (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLElement>('button[data-cs-action]');
    const row = btn?.closest<HTMLElement>('[data-item-id]');
    const sheet = currentSheet();
    const it = row && sheet.items.find((x) => x.id === row.dataset.itemId);
    if (!btn || !it || !row) return;
    const action = btn.dataset.csAction;
    if (action === 'calc') {
      const input = row.querySelector<HTMLInputElement>('[data-cs-field="amount"]');
      if (input) openCalculatorFor(input);
      return;
    }
    if (action === 'toggle-bearer') {
      const pid = btn.dataset.personId!;
      it.bearerIds = it.bearerIds.includes(pid) ? it.bearerIds.filter((b) => b !== pid) : [...it.bearerIds, pid];
    } else if (action === 'all-bearers') {
      const excluded = new Set(sheet.excludedPersonIds);
      const included = state.persons.filter((p) => !excluded.has(p.id)).map((p) => p.id);
      const allOn = included.every((id) => it.bearerIds.includes(id));
      it.bearerIds = allOn ? it.bearerIds.filter((b) => !included.includes(b)) : [...new Set([...it.bearerIds, ...included])];
    } else if (action === 'delete-item') {
      const hasContent = it.name || it.amount;
      if (hasContent && !window.confirm(`刪除「${it.name || '未命名項目'}」？`)) return;
      sheet.items = sheet.items.filter((x) => x.id !== it.id);
    } else {
      return;
    }
    touch(sheet);
    save(ctx);
    renderItems();
    renderResult();
  });

  // 結算
  el('csCopyBtn').addEventListener('click', () => {
    const result = currentResult();
    if (!result.participantCount) {
      showToast('還沒有參與分配的人員', 'error');
      return;
    }
    const txt = formatCashSplitText(result, currentSheet());
    const fallback = () => {
      const ta = document.createElement('textarea');
      ta.value = txt;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
      showToast('已複製結算文字', 'success');
    };
    if (navigator.clipboard?.writeText) {
      navigator.clipboard
        .writeText(txt)
        .then(() => showToast('已複製結算文字', 'success'))
        .catch(fallback);
    } else {
      fallback();
    }
  });

  el('csResetAmountsBtn').addEventListener('click', () => {
    if (!window.confirm('清空這份分配單的收到現金與各項目金額？人員、項目名稱與分擔設定會保留。')) return;
    const sheet = currentSheet();
    sheet.incomes = [{ id: newId(), label: '', amount: 0 }];
    sheet.items = sheet.items.map((it) => ({ ...it, amount: 0 }));
    touch(sheet);
    save(ctx);
    renderAll();
  });

  el('csClearAllBtn').addEventListener('click', () => {
    if (isEmptyCashSplitState(state)) {
      showToast('目前沒有資料');
      return;
    }
    if (!window.confirm('刪除現金分配的全部資料？所有分配單與人員都會清除，所有裝置同步後也會清除，無法復原。')) return;
    state = createEmptyCashSplitState();
    void flush(ctx).then((ok) => ok && showToast('已刪除現金分配的全部資料', 'success'));
    renderAll();
  });
}
