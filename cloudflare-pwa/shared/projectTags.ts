/**
 * v2.40.0: 跨分類 #專案標籤 與旅遊／事件預算追蹤。
 *
 * 直接從流水帳備註自動擷取 `#標籤`，支援跨月、跨分類、多幣別彙總與退費沖減；
 * 並可於 AppSettings.projectBudgets 選填專案總預算、封存狀態與備忘。
 */
import { isCashFlowConsumption } from './calculations';
import { CASHFLOW_TYPES } from './constants';
import { getCurrencyDecimals } from './currency';
import { roundTo } from './format';
import type { CashFlowLog, ProjectBudgetConfig } from './types';

export const MAX_PROJECT_BUDGETS = 50;
export const MAX_PROJECT_TAG_LEN = 30;
export const MAX_PROJECT_NOTE_LEN = 100;
export const MAX_PROJECT_BUDGET_AMOUNT = 100_000_000;
export const MAX_PROJECT_BUDGET_JSON_BYTES = 16_384;

const PROJECT_TAG_REGEX = /(?:^|[\s,，、;；(（\[【])#([^\s#.,，、;；!！?？)）\]】]{1,30})/gu;
const PURE_DIGITS_RE = /^\d+$/;
const HEX_COLOR_RE = /^[0-9a-f]{3}$|^[0-9a-f]{6}$/i;
const SINGLE_CHAR_REPEAT_RE = /^(.)\1*$/i;

/**
 * 只排除「看起來像色碼」的標籤：符合 3／6 碼十六進位，且含數字（#a1b2c3、#000）或為同一字母重複（#fff、#cccccc）。
 * 純英文單字恰好由 a–f 組成者（#bad、#facade、#decade）仍視為合法標籤。
 */
function isHexColorLike(tag: string): boolean {
  if (!HEX_COLOR_RE.test(tag)) return false;
  return /\d/.test(tag) || SINGLE_CHAR_REPEAT_RE.test(tag);
}

/** 以 Unicode code point 計算長度（與擷取正規式 `u` 旗標的 {1,30} 一致，避免 emoji 等代理對被算成 2 字） */
function codePointLength(text: string): number {
  return [...text].length;
}

function sliceCodePoints(text: string, max: number): string {
  const chars = [...text];
  return chars.length > max ? chars.slice(0, max).join('') : text;
}

function utf8ByteLength(text: string): number {
  return new TextEncoder().encode(text).byteLength;
}

export function normalizeProjectTagKey(tag: string): string {
  return String(tag || '').trim().replace(/^#+/, '').normalize('NFC').toLowerCase();
}

export function isValidProjectTag(tag: string): boolean {
  const clean = String(tag || '').trim().replace(/^#+/, '');
  if (!clean || codePointLength(clean) > MAX_PROJECT_TAG_LEN) return false;
  if (/[\s#.,，、;；!！?？()（）[\]【】]/.test(clean)) return false;
  if (PURE_DIGITS_RE.test(clean)) return false;
  if (isHexColorLike(clean)) return false;
  return true;
}

/**
 * 從備註擷取所有合法 `#專案標籤`（不含 `#` 前綴）。
 * - 排除純數字（如 `訂單 #1024`）
 * - 排除網址 anchor／CSS 色碼（`https://a.com#top`、`color:#fff`）
 * - 排除獨立出現的 3 碼／6 碼色碼（如 `顏色 #fff`、`#a1b2c3`）
 * - 同筆備註依 NFC + 小寫去重，保留首次出現的大小寫顯示名稱
 */
export function extractProjectTags(note: string | null | undefined): string[] {
  const text = String(note || '');
  if (!text.includes('#')) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  PROJECT_TAG_REGEX.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = PROJECT_TAG_REGEX.exec(text)) !== null) {
    const raw = match[1];
    if (!raw || PURE_DIGITS_RE.test(raw) || isHexColorLike(raw)) continue;
    const key = raw.normalize('NFC').toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(raw);
  }
  return out;
}

function parseRawArray(raw: unknown): unknown[] | null {
  if (Array.isArray(raw)) return raw;
  if (typeof raw === 'string' && raw.trim()) {
    try {
      const parsed: unknown = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : null;
    } catch {
      return null;
    }
  }
  return null;
}

/** 寬容反序列化（讀取雲端／本機資料用） */
export function normalizeProjectBudgets(raw: unknown): ProjectBudgetConfig[] {
  const list = parseRawArray(raw);
  if (!list) return [];
  const seen = new Set<string>();
  const out: ProjectBudgetConfig[] = [];
  for (const item of list) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const o = item as Record<string, unknown>;
    const tag = sliceCodePoints(String(o.tag || '').trim().replace(/^#+/, ''), MAX_PROJECT_TAG_LEN);
    if (!isValidProjectTag(tag)) continue;
    const key = normalizeProjectTagKey(tag);
    if (seen.has(key)) continue;
    seen.add(key);
    let budgetTwd: number | null = null;
    if (o.budgetTwd !== undefined && o.budgetTwd !== null && o.budgetTwd !== '') {
      const n = Math.round(Number(o.budgetTwd));
      if (Number.isFinite(n) && n >= 1 && n <= MAX_PROJECT_BUDGET_AMOUNT) {
        budgetTwd = n;
      }
    }
    const archived = o.archived === true;
    const note = String(o.note || '').trim().slice(0, MAX_PROJECT_NOTE_LEN);
    out.push({ tag, budgetTwd, archived, note });
    if (out.length >= MAX_PROJECT_BUDGETS) break;
  }
  return out;
}

/** 伺服器與儲存前嚴格驗證 */
export function validateProjectBudgetsInput(raw: unknown): ProjectBudgetConfig[] {
  if (raw === undefined || raw === null || raw === '') return [];
  const list = parseRawArray(raw);
  if (!list) throw new Error('專案標籤預算格式不正確。');
  if (list.length > MAX_PROJECT_BUDGETS) {
    throw new Error(`專案標籤設定最多 ${MAX_PROJECT_BUDGETS} 筆。`);
  }
  const seen = new Set<string>();
  const out: ProjectBudgetConfig[] = [];
  for (const item of list) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new Error('專案標籤項目格式不正確。');
    }
    const o = item as Record<string, unknown>;
    const tag = String(o.tag || '').trim().replace(/^#+/, '');
    if (!isValidProjectTag(tag)) {
      throw new Error(`專案標籤「${tag || '(空)'}」格式無效（不可為純數字、色碼或含空白標點，且限 ${MAX_PROJECT_TAG_LEN} 字內）。`);
    }
    const key = normalizeProjectTagKey(tag);
    if (seen.has(key)) throw new Error(`專案標籤「#${tag}」重複。`);
    seen.add(key);

    let budgetTwd: number | null = null;
    if (o.budgetTwd !== undefined && o.budgetTwd !== null && o.budgetTwd !== '') {
      const n = Number(o.budgetTwd);
      if (!Number.isFinite(n) || !Number.isInteger(n) || n < 1 || n > MAX_PROJECT_BUDGET_AMOUNT) {
        throw new Error(`專案「#${tag}」的預算需為正整數。`);
      }
      budgetTwd = n;
    }
    const note = String(o.note || '').trim();
    if (note.length > MAX_PROJECT_NOTE_LEN) {
      throw new Error(`專案「#${tag}」的備忘不可超過 ${MAX_PROJECT_NOTE_LEN} 字。`);
    }
    out.push({ tag, budgetTwd, archived: o.archived === true, note });
  }
  if (utf8ByteLength(JSON.stringify(out)) > MAX_PROJECT_BUDGET_JSON_BYTES) {
    throw new Error('專案標籤設定資料大小超過 16 KB 上限。');
  }
  return out;
}

export interface ProjectCategoryBreakdown {
  category: string;
  twdAmount: number;
  pct: number;
}

export interface ProjectCurrencyBreakdown {
  currency: string;
  nativeAmount: number;
  twdAmount: number;
}

export interface ProjectSummary {
  key: string;
  tag: string;
  totalExpenseTwd: number;
  refundIncomeTwd: number;
  netSpentTwd: number;
  txCount: number;
  dateRange: { firstDate: string; lastDate: string } | null;
  byCategory: ProjectCategoryBreakdown[];
  byCurrency: ProjectCurrencyBreakdown[];
  budgetTwd: number | null;
  remainingTwd: number | null;
  usagePct: number | null;
  archived: boolean;
  note: string;
  hasConfig: boolean;
  logs: CashFlowLog[];
}

/**
 * 依所有月份流水帳與專案設定彙總跨月、跨分類、多幣別專案統計。
 * - 支出計入：`isCashFlowConsumption(log.type)`（涵蓋日常、固定、訂閱、稅金與大額）
 * - 退費沖減：`log.type === CASHFLOW_TYPES.OTHER_INCOME`（標記同 `#標籤` 的旅伴退費、退稅等）
 * - `netSpentTwd = Math.max(0, totalExpenseTwd - refundIncomeTwd)`
 */
export function buildProjectSummaries(
  logs: CashFlowLog[],
  projectBudgets?: ProjectBudgetConfig[] | null
): ProjectSummary[] {
  const configs = normalizeProjectBudgets(projectBudgets);
  const configByKey = new Map<string, ProjectBudgetConfig>();
  for (const cfg of configs) {
    configByKey.set(normalizeProjectTagKey(cfg.tag), cfg);
  }

  interface Acc {
    key: string;
    tag: string;
    totalExpenseTwd: number;
    refundIncomeTwd: number;
    txCount: number;
    firstDate: string | null;
    lastDate: string | null;
    catMap: Map<string, number>;
    currMap: Map<string, { native: number; twd: number }>;
    logs: CashFlowLog[];
  }

  const accMap = new Map<string, Acc>();
  const getOrCreate = (tag: string): Acc => {
    const key = normalizeProjectTagKey(tag);
    let acc = accMap.get(key);
    if (!acc) {
      const cfg = configByKey.get(key);
      acc = {
        key,
        tag: cfg?.tag || tag,
        totalExpenseTwd: 0,
        refundIncomeTwd: 0,
        txCount: 0,
        firstDate: null,
        lastDate: null,
        catMap: new Map(),
        currMap: new Map(),
        logs: [],
      };
      accMap.set(key, acc);
    }
    return acc;
  };

  for (const cfg of configs) {
    getOrCreate(cfg.tag);
  }

  for (const log of logs) {
    if (log.deletedAt) continue;
    const isExp = isCashFlowConsumption(log.type);
    const isRefund = log.type === CASHFLOW_TYPES.OTHER_INCOME;
    if (!isExp && !isRefund) continue;
    const tags = extractProjectTags(log.note);
    if (!tags.length) continue;

    for (const tag of tags) {
      const acc = getOrCreate(tag);
      acc.txCount += 1;
      acc.logs.push(log);
      if (!acc.firstDate || log.date < acc.firstDate) acc.firstDate = log.date;
      if (!acc.lastDate || log.date > acc.lastDate) acc.lastDate = log.date;
      const twd = Number(log.twdAmount || 0);
      if (isExp) {
        acc.totalExpenseTwd += twd;
        const cat = String(log.category || '其他').trim() || '其他';
        acc.catMap.set(cat, (acc.catMap.get(cat) || 0) + twd);
        const curr = String(log.currency || 'TWD').toUpperCase();
        const prev = acc.currMap.get(curr) || { native: 0, twd: 0 };
        prev.native += Number(log.amount || 0);
        prev.twd += twd;
        acc.currMap.set(curr, prev);
      } else if (isRefund) {
        acc.refundIncomeTwd += twd;
      }
    }
  }

  const summaries: ProjectSummary[] = [];
  for (const acc of accMap.values()) {
    const cfg = configByKey.get(acc.key);
    const totalExpenseTwd = Math.round(acc.totalExpenseTwd);
    const refundIncomeTwd = Math.round(acc.refundIncomeTwd);
    const netSpentTwd = Math.max(0, totalExpenseTwd - refundIncomeTwd);
    const byCategory: ProjectCategoryBreakdown[] = [...acc.catMap.entries()]
      .map(([category, amount]) => ({
        category,
        twdAmount: Math.round(amount),
        pct: totalExpenseTwd > 0 ? Math.round((amount / totalExpenseTwd) * 1000) / 10 : 0,
      }))
      .sort((a, b) => b.twdAmount - a.twdAmount || a.category.localeCompare(b.category, 'zh-Hant'));

    const byCurrency: ProjectCurrencyBreakdown[] = [...acc.currMap.entries()]
      .map(([currency, v]) => ({
        currency,
        nativeAmount: roundTo(v.native, getCurrencyDecimals(currency)),
        twdAmount: Math.round(v.twd),
      }))
      .sort((a, b) => b.twdAmount - a.twdAmount || a.currency.localeCompare(b.currency));

    const budgetTwd = cfg?.budgetTwd ?? null;
    const remainingTwd = budgetTwd !== null ? budgetTwd - netSpentTwd : null;
    const usagePct = budgetTwd !== null && budgetTwd > 0 ? Math.round((netSpentTwd / budgetTwd) * 1000) / 10 : null;

    acc.logs.sort((a, b) => b.date.localeCompare(a.date) || String(b.createdAt).localeCompare(String(a.createdAt)));

    summaries.push({
      key: acc.key,
      tag: acc.tag,
      totalExpenseTwd,
      refundIncomeTwd,
      netSpentTwd,
      txCount: acc.txCount,
      dateRange: acc.firstDate && acc.lastDate ? { firstDate: acc.firstDate, lastDate: acc.lastDate } : null,
      byCategory,
      byCurrency,
      budgetTwd,
      remainingTwd,
      usagePct,
      archived: Boolean(cfg?.archived),
      note: cfg?.note || '',
      hasConfig: Boolean(cfg),
      logs: acc.logs,
    });
  }

  summaries.sort((a, b) => {
    if (a.archived !== b.archived) return a.archived ? 1 : -1;
    const aDate = a.dateRange?.lastDate || '';
    const bDate = b.dateRange?.lastDate || '';
    return bDate.localeCompare(aDate) || b.netSpentTwd - a.netSpentTwd || a.tag.localeCompare(b.tag, 'zh-Hant');
  });

  return summaries;
}

/** 供記帳備註快捷列使用：未封存專案優先（近期用過在前） */
export function listSuggestedProjectTags(
  logs: CashFlowLog[],
  projectBudgets?: ProjectBudgetConfig[] | null,
  limit = 8
): string[] {
  const summaries = buildProjectSummaries(logs, projectBudgets);
  return summaries
    .filter((s) => !s.archived)
    .slice(0, limit)
    .map((s) => s.tag);
}
