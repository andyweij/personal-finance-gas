/**
 * v2.6.0: 現金分配計算機（工具 → 現金分配）
 *
 * 人員、費用項目與上次的金額存在這台裝置的 localStorage（依登入帳號分開），不會同步到雲端。
 * 計算邏輯在 shared/cashSplit.ts。
 */
import {
  CASH_SPLIT_MAX_ITEMS,
  CASH_SPLIT_MAX_PERSONS,
  computeCashSplit,
  createEmptyCashSplitState,
  formatCashSplitText,
  normalizeCashSplitState,
  removeCashSplitPerson,
  type CashSplitState,
} from '../../../shared/cashSplit';
import { el, escapeHtml, showToast } from './helpers';
import type { UiContext } from './state';

const STORAGE_PREFIX = 'finance_cash_split_v1';

let state: CashSplitState = createEmptyCashSplitState();
let loadedForKey: string | null = null;
let bound = false;

function storageKey(ctx: UiContext): string {
  return `${STORAGE_PREFIX}:${ctx.state.currentUser?.id || 'local'}`;
}

function load(ctx: UiContext): void {
  const key = storageKey(ctx);
  if (loadedForKey === key) return;
  loadedForKey = key;
  try {
    const raw = localStorage.getItem(key);
    state = normalizeCashSplitState(raw ? JSON.parse(raw) : null);
  } catch {
    state = createEmptyCashSplitState();
  }
}

function save(ctx: UiContext): void {
  try {
    localStorage.setItem(storageKey(ctx), JSON.stringify(state));
  } catch {
    /* storage full or blocked: the calculator still works for this session */
  }
}

function newId(): string {
  return typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
}

function fmt(n: number, decimals = 0): string {
  return n.toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: decimals });
}

function parseAmount(v: string): number {
  const n = Number(v.replace(/,/g, ''));
  return Number.isFinite(n) ? n : 0;
}

function renderPersons(): void {
  const list = el('csPersonList');
  if (!state.persons.length) {
    list.innerHTML = '<div class="muted" style="padding:4px 0">還沒有人員，先在上方輸入名字新增</div>';
    return;
  }
  list.innerHTML = state.persons
    .map(
      (p) => `
      <div class="cs-person-row" data-person-id="${escapeHtml(p.id)}">
        <label class="cs-check">
          <input type="checkbox" data-cs-action="toggle-person" ${p.included ? 'checked' : ''} />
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
  if (!state.items.length) {
    list.innerHTML = '<div class="muted" style="padding:4px 0">沒有分擔項目，主金額會直接平分</div>';
    return;
  }
  list.innerHTML = state.items
    .map((it) => {
      const chips = state.persons
        .map((p) => {
          const on = it.bearerIds.includes(p.id);
          const title = p.included ? '' : '（這次未參與分配）';
          return `<button type="button" class="chip-btn sm${on ? ' active' : ''}${p.included ? '' : ' cs-chip-off'}" data-cs-action="toggle-bearer" data-person-id="${escapeHtml(p.id)}" aria-pressed="${on}" title="${title}">${escapeHtml(p.name)}</button>`;
        })
        .join('');
      return `
      <div class="cs-item${it.enabled ? '' : ' cs-item-disabled'}" data-item-id="${escapeHtml(it.id)}">
        <div class="cs-item-head">
          <input type="checkbox" data-cs-action="toggle-item" ${it.enabled ? 'checked' : ''} aria-label="這次扣除此項目" title="這次扣除此項目" />
          <input type="text" class="cs-input" data-cs-field="name" value="${escapeHtml(it.name)}" placeholder="項目名稱" maxlength="40" />
          <input type="text" class="cs-input cs-amount tnum" data-cs-field="amount" inputmode="decimal" value="${it.amount ? escapeHtml(it.amount) : ''}" placeholder="金額" aria-label="金額" />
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

function renderResult(): void {
  const box = el('csResult');
  const result = computeCashSplit(state);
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
  const totalInput = el<HTMLInputElement>('csTotalInput');
  if (document.activeElement !== totalInput) totalInput.value = state.total ? String(state.total) : '';
  renderPersons();
  renderItems();
  renderResult();
}

export function renderCashSplitTab(ctx: UiContext): void {
  if (!document.getElementById('subtab-cashsplit')) return;
  load(ctx);
  bindOnce(ctx);
  renderAll();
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
  state.persons.push({ id: newId(), name, included: true });
  input.value = '';
  save(ctx);
  renderAll();
  input.focus();
}

function bindOnce(ctx: UiContext): void {
  if (bound) return;
  bound = true;

  el<HTMLInputElement>('csTotalInput').addEventListener('input', (e) => {
    state.total = parseAmount((e.target as HTMLInputElement).value);
    save(ctx);
    renderResult();
  });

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
    const p = state.persons.find((x) => x.id === row.dataset.personId);
    if (!p) return;
    p.included = (target as HTMLInputElement).checked;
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
      if (!window.confirm(`刪除「${p.name}」？各項目的分擔名單也會移除他。`)) return;
      state = removeCashSplitPerson(state, p.id);
    } else {
      return;
    }
    save(ctx);
    renderAll();
  });

  el('csAddItemBtn').addEventListener('click', () => {
    if (state.items.length >= CASH_SPLIT_MAX_ITEMS) {
      showToast(`最多 ${CASH_SPLIT_MAX_ITEMS} 個項目`, 'error');
      return;
    }
    const id = newId();
    state.items.push({ id, name: '', amount: 0, bearerIds: [], enabled: true });
    save(ctx);
    renderItems();
    renderResult();
    document.querySelector<HTMLInputElement>(`#csItemList [data-item-id="${CSS.escape(id)}"] [data-cs-field="name"]`)?.focus();
  });

  const itemList = el('csItemList');
  itemList.addEventListener('input', (e) => {
    const target = e.target as HTMLInputElement;
    const row = target.closest<HTMLElement>('[data-item-id]');
    const it = row && state.items.find((x) => x.id === row.dataset.itemId);
    if (!it) return;
    if (target.dataset.csField === 'name') it.name = target.value.slice(0, 40);
    else if (target.dataset.csField === 'amount') it.amount = parseAmount(target.value);
    else return;
    save(ctx);
    renderResult();
  });
  itemList.addEventListener('change', (e) => {
    const target = e.target as HTMLInputElement;
    if (target.dataset.csAction !== 'toggle-item') return;
    const row = target.closest<HTMLElement>('[data-item-id]');
    const it = row && state.items.find((x) => x.id === row.dataset.itemId);
    if (!it || !row) return;
    it.enabled = target.checked;
    row.classList.toggle('cs-item-disabled', !it.enabled);
    save(ctx);
    renderResult();
  });
  itemList.addEventListener('click', (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLElement>('button[data-cs-action]');
    const row = btn?.closest<HTMLElement>('[data-item-id]');
    const it = row && state.items.find((x) => x.id === row.dataset.itemId);
    if (!btn || !it) return;
    const action = btn.dataset.csAction;
    if (action === 'toggle-bearer') {
      const pid = btn.dataset.personId!;
      it.bearerIds = it.bearerIds.includes(pid) ? it.bearerIds.filter((b) => b !== pid) : [...it.bearerIds, pid];
    } else if (action === 'all-bearers') {
      const included = state.persons.filter((p) => p.included).map((p) => p.id);
      const allOn = included.every((id) => it.bearerIds.includes(id));
      it.bearerIds = allOn ? it.bearerIds.filter((b) => !included.includes(b)) : [...new Set([...it.bearerIds, ...included])];
    } else if (action === 'delete-item') {
      const hasContent = it.name || it.amount;
      if (hasContent && !window.confirm(`刪除「${it.name || '未命名項目'}」？`)) return;
      state.items = state.items.filter((x) => x.id !== it.id);
    } else {
      return;
    }
    save(ctx);
    renderItems();
    renderResult();
  });

  el('csCopyBtn').addEventListener('click', () => {
    const result = computeCashSplit(state);
    if (!result.participantCount) {
      showToast('還沒有參與分配的人員', 'error');
      return;
    }
    const txt = formatCashSplitText(result);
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
    if (!window.confirm('清空主金額與各項目的金額？人員、項目名稱與分擔設定會保留。')) return;
    state.total = 0;
    state.items = state.items.map((it) => ({ ...it, amount: 0 }));
    save(ctx);
    el<HTMLInputElement>('csTotalInput').value = '';
    renderAll();
  });
}

