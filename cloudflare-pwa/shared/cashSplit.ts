/**
 * v2.6.0: 現金分配計算機 —— 收到一筆現金，平分給幾個人，再由指定的人分擔各項費用。
 *
 * 每人實得 = 主金額 ÷ 參與人數 − Σ（該人分擔的每個費用項目 ÷ 該項目的分擔人數）
 *
 * 金額以「元」為單位四捨五入，並用最大餘數法分配尾差，
 * 讓「每人實得合計 + 已分擔費用」剛好等於主金額（四捨五入到元）。
 * 純函式、不碰 DOM，方便測試。
 */

export interface CashSplitPerson {
  id: string;
  name: string;
  /** 這次是否參與分配（取消勾選的人不分錢，也不分擔費用） */
  included: boolean;
}

export interface CashSplitItem {
  id: string;
  name: string;
  amount: number;
  /** 分擔這個項目的人員 id */
  bearerIds: string[];
  /** 這次是否扣除此項目（不用刪除，只是這次不算） */
  enabled: boolean;
}

export interface CashSplitState {
  version: 1;
  total: number;
  persons: CashSplitPerson[];
  items: CashSplitItem[];
}

export interface CashSplitDeduction {
  itemId: string;
  itemName: string;
  /** 精確（未四捨五入）的分擔金額 */
  amount: number;
}

export interface CashSplitPersonResult {
  personId: string;
  name: string;
  /** 主金額 ÷ 參與人數（精確值） */
  baseShare: number;
  deductions: CashSplitDeduction[];
  /** 扣除合計（精確值） */
  totalDeduction: number;
  /** 精確實得 */
  exact: number;
  /** 四捨五入到元並分配尾差後的實得 */
  payout: number;
  /** 尾差調整（payout − round(exact)），通常是 0 或 ±1 */
  adjustment: number;
}

export interface CashSplitResult {
  total: number;
  participantCount: number;
  persons: CashSplitPersonResult[];
  /** 已分擔（有參與者分擔）的費用合計 */
  appliedItemsTotal: number;
  /** 有勾選但沒有任何參與者分擔的項目（不會被扣除） */
  unassignedItems: Array<{ itemId: string; itemName: string; amount: number }>;
  /** 每人實得合計（= round(total − appliedItemsTotal)） */
  payoutSum: number;
}

export function createEmptyCashSplitState(): CashSplitState {
  return { version: 1, total: 0, persons: [], items: [] };
}

function toAmount(v: unknown): number {
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) ? n : 0;
}

function cleanText(v: unknown, max: number): string {
  return typeof v === 'string' ? v.trim().slice(0, max) : '';
}

export const CASH_SPLIT_MAX_PERSONS = 30;
export const CASH_SPLIT_MAX_ITEMS = 50;

/** 把 localStorage 讀到的任意值整理成合法狀態（壞掉的資料不會讓畫面出錯） */
export function normalizeCashSplitState(raw: unknown): CashSplitState {
  const state = createEmptyCashSplitState();
  if (typeof raw === 'string') {
    try {
      raw = JSON.parse(raw);
    } catch {
      return state;
    }
  }
  if (!raw || typeof raw !== 'object') return state;
  const r = raw as Record<string, unknown>;
  state.total = toAmount(r.total);

  const seen = new Set<string>();
  if (Array.isArray(r.persons)) {
    for (const p of r.persons) {
      if (!p || typeof p !== 'object') continue;
      const o = p as Record<string, unknown>;
      const id = cleanText(o.id, 64);
      if (!id || seen.has(id)) continue;
      seen.add(id);
      state.persons.push({ id, name: cleanText(o.name, 40) || '未命名', included: o.included !== false });
      if (state.persons.length >= CASH_SPLIT_MAX_PERSONS) break;
    }
  }

  const itemIds = new Set<string>();
  if (Array.isArray(r.items)) {
    for (const it of r.items) {
      if (!it || typeof it !== 'object') continue;
      const o = it as Record<string, unknown>;
      const id = cleanText(o.id, 64);
      if (!id || itemIds.has(id)) continue;
      itemIds.add(id);
      const bearerIds = Array.isArray(o.bearerIds)
        ? [...new Set(o.bearerIds.filter((b): b is string => typeof b === 'string' && seen.has(b)))]
        : [];
      state.items.push({
        id,
        name: cleanText(o.name, 40),
        amount: toAmount(o.amount),
        bearerIds,
        enabled: o.enabled !== false,
      });
      if (state.items.length >= CASH_SPLIT_MAX_ITEMS) break;
    }
  }
  return state;
}

export function isEmptyCashSplitState(state: CashSplitState | null | undefined): boolean {
  return !state || (!state.total && state.persons.length === 0 && state.items.length === 0);
}

/** 刪除人員時一併從所有項目的分擔名單移除 */
export function removeCashSplitPerson(state: CashSplitState, personId: string): CashSplitState {
  return {
    ...state,
    persons: state.persons.filter((p) => p.id !== personId),
    items: state.items.map((it) => ({ ...it, bearerIds: it.bearerIds.filter((b) => b !== personId) })),
  };
}

export function computeCashSplit(state: CashSplitState): CashSplitResult {
  const total = toAmount(state.total);
  const participants = state.persons.filter((p) => p.included);
  const participantIds = new Set(participants.map((p) => p.id));
  const n = participants.length;

  const deductionsById = new Map<string, CashSplitDeduction[]>(participants.map((p) => [p.id, []]));
  const unassignedItems: CashSplitResult['unassignedItems'] = [];
  let appliedItemsTotal = 0;

  for (const item of state.items) {
    const amount = toAmount(item.amount);
    if (!item.enabled || amount === 0) continue;
    const bearers = item.bearerIds.filter((id) => participantIds.has(id));
    if (bearers.length === 0) {
      unassignedItems.push({ itemId: item.id, itemName: item.name || '未命名項目', amount });
      continue;
    }
    appliedItemsTotal += amount;
    const each = amount / bearers.length;
    for (const id of bearers) {
      deductionsById.get(id)!.push({ itemId: item.id, itemName: item.name || '未命名項目', amount: each });
    }
  }

  const baseShare = n > 0 ? total / n : 0;
  const rows = participants.map((p) => {
    const deductions = deductionsById.get(p.id)!;
    const totalDeduction = deductions.reduce((s, d) => s + d.amount, 0);
    const exact = baseShare - totalDeduction;
    return { p, deductions, totalDeduction, exact };
  });

  // 最大餘數法：先全部取 floor，再把差額一元一元發給小數部分最大的人
  const target = n > 0 ? Math.round(total - appliedItemsTotal) : 0;
  const EPS = 1e-9;
  const floors = rows.map((r) => Math.floor(r.exact + EPS));
  let remaining = target - floors.reduce((s, v) => s + v, 0);
  const order = rows
    .map((r, i) => ({ i, frac: r.exact - floors[i] }))
    .sort((a, b) => b.frac - a.frac || a.i - b.i);
  const payouts = [...floors];
  for (let k = 0; remaining > 0 && order.length > 0; k++, remaining--) payouts[order[k % order.length].i] += 1;
  for (let k = 0; remaining < 0 && order.length > 0; k++, remaining++) payouts[order[order.length - 1 - (k % order.length)].i] -= 1;

  const persons: CashSplitPersonResult[] = rows.map((r, i) => ({
    personId: r.p.id,
    name: r.p.name,
    baseShare,
    deductions: r.deductions,
    totalDeduction: r.totalDeduction,
    exact: r.exact,
    payout: payouts[i],
    adjustment: payouts[i] - Math.round(r.exact),
  }));

  return {
    total,
    participantCount: n,
    persons,
    appliedItemsTotal,
    unassignedItems,
    payoutSum: payouts.reduce((s, v) => s + v, 0),
  };
}

function fmt(n: number): string {
  const rounded = Math.round(n * 100) / 100;
  return rounded.toLocaleString('en-US', { maximumFractionDigits: 2 });
}

/** 可直接貼到 LINE 的結算文字 */
export function formatCashSplitText(result: CashSplitResult): string {
  const lines: string[] = [];
  lines.push('💰 現金分配結算');
  lines.push(`主金額：${fmt(result.total)} 元（${result.participantCount} 人平分，每人 ${fmt(result.participantCount ? result.total / result.participantCount : 0)} 元）`);
  if (result.appliedItemsTotal) lines.push(`分擔費用合計：${fmt(result.appliedItemsTotal)} 元`);
  lines.push('');
  for (const p of result.persons) {
    lines.push(`▸ ${p.name}：${fmt(p.payout)} 元`);
    for (const d of p.deductions) lines.push(`   − ${d.itemName} ${fmt(d.amount)}`);
  }
  lines.push('');
  lines.push(`合計發出：${fmt(result.payoutSum)} 元`);
  if (result.unassignedItems.length) {
    lines.push(`⚠️ 未指定分擔人員（未扣除）：${result.unassignedItems.map((u) => `${u.itemName} ${fmt(u.amount)}`).join('、')}`);
  }
  return lines.join('\n');
}
