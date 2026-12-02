/**
 * v2.6.0: 現金分配計算機 —— 收到現金，平分給幾個人，再由指定的人分擔各項費用。
 * v2.10.0: 可以存多份「分配單」；每份的主金額由多筆收到的現金加總。人員名單所有分配單共用。
 *
 * 每人實得 = 主金額 ÷ 參與人數 − Σ（該人分擔的每個費用項目 ÷ 該項目的分擔人數）
 *
 * 金額以「元」為單位四捨五入，並用最大餘數法分配尾差，
 * 讓「每人實得合計 + 已分擔費用」剛好等於主金額（四捨五入到元）。
 * 純函式、不碰 DOM，方便測試。
 */

/** 人員（所有分配單共用） */
export interface CashSplitPerson {
  id: string;
  name: string;
}

/** 一筆收到的現金 */
export interface CashSplitIncome {
  id: string;
  label: string;
  amount: number;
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

/** 一份分配單 */
export interface CashSplitSheet {
  id: string;
  name: string;
  /** YYYY-MM-DD */
  date: string;
  incomes: CashSplitIncome[];
  /** 這份分配單不參與的人員 id（預設所有人都參與，新增的人員也會自動參與） */
  excludedPersonIds: string[];
  items: CashSplitItem[];
  createdAt: string;
  updatedAt: string;
}

export interface CashSplitState {
  version: 2;
  persons: CashSplitPerson[];
  sheets: CashSplitSheet[];
  /** 上次打開的分配單 */
  activeSheetId: string | null;
}

/** computeCashSplit 的輸入：一份分配單攤平後的樣子 */
export interface CashSplitComputeInput {
  total: number;
  persons: Array<CashSplitPerson & { included: boolean }>;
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

export const CASH_SPLIT_MAX_PERSONS = 30;
export const CASH_SPLIT_MAX_ITEMS = 30;
export const CASH_SPLIT_MAX_INCOMES = 20;
export const CASH_SPLIT_MAX_SHEETS = 30;

export function createEmptyCashSplitState(): CashSplitState {
  return { version: 2, persons: [], sheets: [], activeSheetId: null };
}

function toAmount(v: unknown): number {
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) ? n : 0;
}

function cleanText(v: unknown, max: number): string {
  return typeof v === 'string' ? v.trim().slice(0, max) : '';
}

function cleanDate(v: unknown, fallback: string): string {
  return typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : fallback;
}

function newId(): string {
  return typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
}

function todayYmd(): string {
  return new Date().toISOString().slice(0, 10);
}

function normalizeItems(raw: unknown, personIds: Set<string>): CashSplitItem[] {
  const out: CashSplitItem[] = [];
  const seen = new Set<string>();
  if (!Array.isArray(raw)) return out;
  for (const it of raw) {
    if (!it || typeof it !== 'object') continue;
    const o = it as Record<string, unknown>;
    const id = cleanText(o.id, 64);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const bearerIds = Array.isArray(o.bearerIds)
      ? [...new Set(o.bearerIds.filter((b): b is string => typeof b === 'string' && personIds.has(b)))]
      : [];
    out.push({ id, name: cleanText(o.name, 40), amount: toAmount(o.amount), bearerIds, enabled: o.enabled !== false });
    if (out.length >= CASH_SPLIT_MAX_ITEMS) break;
  }
  return out;
}

function normalizeIncomes(raw: unknown): CashSplitIncome[] {
  const out: CashSplitIncome[] = [];
  const seen = new Set<string>();
  if (!Array.isArray(raw)) return out;
  for (const inc of raw) {
    if (!inc || typeof inc !== 'object') continue;
    const o = inc as Record<string, unknown>;
    const id = cleanText(o.id, 64);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push({ id, label: cleanText(o.label, 40), amount: toAmount(o.amount) });
    if (out.length >= CASH_SPLIT_MAX_INCOMES) break;
  }
  return out;
}

function normalizePersons(raw: unknown): CashSplitPerson[] {
  const out: CashSplitPerson[] = [];
  const seen = new Set<string>();
  if (!Array.isArray(raw)) return out;
  for (const p of raw) {
    if (!p || typeof p !== 'object') continue;
    const o = p as Record<string, unknown>;
    const id = cleanText(o.id, 64);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push({ id, name: cleanText(o.name, 40) || '未命名' });
    if (out.length >= CASH_SPLIT_MAX_PERSONS) break;
  }
  return out;
}

/**
 * 把儲存的任意值整理成合法狀態（壞掉的資料不會讓畫面出錯）。
 * v2.6.0～v2.9.x 的單一分配（version 1）會轉成一份分配單，不遺失資料。
 */
export function normalizeCashSplitState(raw: unknown): CashSplitState {
  if (typeof raw === 'string') {
    try {
      raw = JSON.parse(raw);
    } catch {
      return createEmptyCashSplitState();
    }
  }
  const state = createEmptyCashSplitState();
  if (!raw || typeof raw !== 'object') return state;
  const r = raw as Record<string, unknown>;
  const now = new Date().toISOString();

  if (r.version !== 2) {
    // version 1：{ total, persons: [{id,name,included}], items }
    state.persons = normalizePersons(r.persons);
    const personIds = new Set(state.persons.map((p) => p.id));
    const excluded = Array.isArray(r.persons)
      ? (r.persons as Array<Record<string, unknown>>)
          .filter((p) => p && p.included === false && personIds.has(String(p.id)))
          .map((p) => String(p.id))
      : [];
    const items = normalizeItems(r.items, personIds);
    const total = toAmount(r.total);
    if (state.persons.length || items.length || total) {
      const sheet: CashSplitSheet = {
        id: 'sheet-legacy',
        name: '分配單',
        date: todayYmd(),
        incomes: total ? [{ id: 'inc-legacy', label: '', amount: total }] : [],
        excludedPersonIds: [...new Set(excluded)],
        items,
        createdAt: now,
        updatedAt: now,
      };
      state.sheets = [sheet];
      state.activeSheetId = sheet.id;
    }
    return state;
  }

  state.persons = normalizePersons(r.persons);
  const personIds = new Set(state.persons.map((p) => p.id));
  const sheetIds = new Set<string>();
  if (Array.isArray(r.sheets)) {
    for (const s of r.sheets) {
      if (!s || typeof s !== 'object') continue;
      const o = s as Record<string, unknown>;
      const id = cleanText(o.id, 64);
      if (!id || sheetIds.has(id)) continue;
      sheetIds.add(id);
      state.sheets.push({
        id,
        name: cleanText(o.name, 40) || '分配單',
        date: cleanDate(o.date, todayYmd()),
        incomes: normalizeIncomes(o.incomes),
        excludedPersonIds: Array.isArray(o.excludedPersonIds)
          ? [...new Set(o.excludedPersonIds.filter((x): x is string => typeof x === 'string' && personIds.has(x)))]
          : [],
        items: normalizeItems(o.items, personIds),
        createdAt: typeof o.createdAt === 'string' ? o.createdAt : now,
        updatedAt: typeof o.updatedAt === 'string' ? o.updatedAt : now,
      });
      if (state.sheets.length >= CASH_SPLIT_MAX_SHEETS) break;
    }
  }
  const active = typeof r.activeSheetId === 'string' ? r.activeSheetId : null;
  state.activeSheetId = active && sheetIds.has(active) ? active : state.sheets[0]?.id ?? null;
  return state;
}

export function isEmptyCashSplitState(state: CashSplitState | null | undefined): boolean {
  if (!state) return true;
  return (
    state.persons.length === 0 &&
    state.sheets.every((s) => s.items.length === 0 && s.incomes.every((i) => !i.amount && !i.label))
  );
}

export function cashSplitSheetTotal(sheet: Pick<CashSplitSheet, 'incomes'>): number {
  return Math.round(sheet.incomes.reduce((sum, i) => sum + toAmount(i.amount), 0) * 100) / 100;
}

/** 分配單 → computeCashSplit 的輸入 */
export function cashSplitComputeInput(state: CashSplitState, sheet: CashSplitSheet): CashSplitComputeInput {
  const excluded = new Set(sheet.excludedPersonIds);
  return {
    total: cashSplitSheetTotal(sheet),
    persons: state.persons.map((p) => ({ ...p, included: !excluded.has(p.id) })),
    items: sheet.items,
  };
}

/**
 * 建立新分配單。
 * - `mode: 'copy'`：整份照抄（含金額）
 * - `mode: 'template'`：沿用項目名稱與分擔人、不參與的人，金額清空（每月重複的分配）
 * - `mode: 'blank'`：空白
 */
export function createCashSplitSheet(
  from: CashSplitSheet | null,
  mode: 'copy' | 'template' | 'blank',
  name: string,
  date = todayYmd()
): CashSplitSheet {
  const now = new Date().toISOString();
  const base = mode !== 'blank' ? from : null;
  return {
    id: newId(),
    name: name.trim().slice(0, 40) || '分配單',
    date,
    incomes:
      mode === 'copy' && base
        ? base.incomes.map((i) => ({ ...i, id: newId() }))
        : [{ id: newId(), label: '', amount: 0 }],
    excludedPersonIds: base ? [...base.excludedPersonIds] : [],
    items: base
      ? base.items.map((it) => ({ ...it, id: newId(), amount: mode === 'copy' ? it.amount : 0, bearerIds: [...it.bearerIds] }))
      : [],
    createdAt: now,
    updatedAt: now,
  };
}

/** 刪除人員時一併從所有分配單的分擔名單與不參與名單移除 */
export function removeCashSplitPerson(state: CashSplitState, personId: string): CashSplitState {
  return {
    ...state,
    persons: state.persons.filter((p) => p.id !== personId),
    sheets: state.sheets.map((s) => ({
      ...s,
      excludedPersonIds: s.excludedPersonIds.filter((x) => x !== personId),
      items: s.items.map((it) => ({ ...it, bearerIds: it.bearerIds.filter((b) => b !== personId) })),
    })),
  };
}

/** 分配單列表的排序：日期新到舊 */
export function sortedCashSplitSheets(state: CashSplitState): CashSplitSheet[] {
  return [...state.sheets].sort((a, b) => b.date.localeCompare(a.date) || b.createdAt.localeCompare(a.createdAt));
}

export function computeCashSplit(input: CashSplitComputeInput): CashSplitResult {
  const total = toAmount(input.total);
  const participants = input.persons.filter((p) => p.included);
  const participantIds = new Set(participants.map((p) => p.id));
  const n = participants.length;

  const deductionsById = new Map<string, CashSplitDeduction[]>(participants.map((p) => [p.id, []]));
  const unassignedItems: CashSplitResult['unassignedItems'] = [];
  let appliedItemsTotal = 0;

  for (const item of input.items) {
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

/** 可直接貼到 LINE 的結算文字；有傳分配單時加上名稱、日期與每筆收到的現金 */
export function formatCashSplitText(result: CashSplitResult, sheet?: Pick<CashSplitSheet, 'name' | 'date' | 'incomes'>): string {
  const lines: string[] = [];
  lines.push(sheet ? `💰 ${sheet.name}（${sheet.date.replace(/-/g, '/')}）` : '💰 現金分配結算');
  const incomes = sheet?.incomes.filter((i) => i.amount) || [];
  if (incomes.length > 1 || incomes.some((i) => i.label)) {
    for (const i of incomes) lines.push(`  ＋ ${i.label || '現金'} ${fmt(i.amount)}`);
  }
  lines.push(
    `主金額：${fmt(result.total)} 元（${result.participantCount} 人平分，每人 ${fmt(result.participantCount ? result.total / result.participantCount : 0)} 元）`
  );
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
