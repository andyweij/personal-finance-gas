/**
 * v2.60.0 (Pkg G)：月結對帳精靈的純函式。
 *
 * 規格參見 docs/SDD_insights_tax_insurance_month_close.md §6：
 * - 目標月份：25 日～月底 → 本月；1～5 日 → 上個月；其他日期不顯示入口（§6.1）
 * - 待確認項目、手動資產「超過 25 天未更新」篩選（有連結保單的保價金排最前）
 * - 補記差額的類型與金額（§6.3）
 * - 月結紀錄 MonthCloseState（app_settings.month_close_json，只保留最近 24 個月，§6.4）
 * - 快照前置條件：本次精靈產生的同步變更都已獲伺服器確認（§6.2）
 *
 * 全部是不依賴 DOM 與網路的確定性計算，worker 與 web 共用。
 */
import { CASHFLOW_TYPES } from './constants';
import { previousYearMonth, ymdInTimeZone } from './dates';
import { roundTo } from './format';
import type { AssetItem, CashFlowLog, InsurancePolicy } from './types';

/** 月結紀錄只保留最近 24 個月 */
export const MONTH_CLOSE_KEEP = 24;
/** 手動資產超過幾天沒更新就列進第 4 步 */
export const MONTH_CLOSE_STALE_DAYS = 25;
/** 中途關閉保留的進度有效時間（本機 kv） */
export const MONTH_CLOSE_PROGRESS_TTL_MS = 24 * 60 * 60 * 1000;
/** 補記差額的品名 */
export const MONTH_CLOSE_DIFF_ITEM_NAME = '月結對帳差額';
/** 精靈的 6 個步驟 */
export const MONTH_CLOSE_STEPS = [1, 2, 3, 4, 5, 6] as const;
export type MonthCloseStep = (typeof MONTH_CLOSE_STEPS)[number];

export interface MonthCloseRecord {
  /** ISO 時間 */
  closedAt: string;
  reconciledAccounts: number;
  /** 差額絕對值合計（台幣） */
  diffTwd: number;
  updatedAssets: number;
  skippedSteps: number[];
}

export interface MonthCloseState {
  /** key: YYYY-MM */
  closes: Record<string, MonthCloseRecord>;
}

const YM_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
const YMD_RE = /^\d{4}-\d{2}-\d{2}$/;

export function isYearMonth(value: unknown): value is string {
  return typeof value === 'string' && YM_RE.test(value);
}

/* ------------------------------------------------------------------ 目標月份 */

/**
 * 月結的目標月份：25 日～月底 → 本月；1～5 日 → 上個月；其他日期回傳 null（不顯示入口）。
 * `todayYmd` 是台灣時間的 YYYY-MM-DD（todayInTimeZone()）。
 */
export function monthCloseTargetMonth(todayYmd: string): string | null {
  const ymd = String(todayYmd || '').slice(0, 10);
  if (!YMD_RE.test(ymd)) return null;
  const day = Number(ymd.slice(8, 10));
  const ym = ymd.slice(0, 7);
  if (day >= 25) return ym;
  if (day <= 5) return previousYearMonth(ym);
  return null;
}

/** 目標月份是本月（可以更新本月快照）還是上個月（快照已在月底凍結） */
export function monthCloseMode(targetYm: string, todayYmd: string): 'current' | 'previous' {
  return String(todayYmd || '').slice(0, 7) === targetYm ? 'current' : 'previous';
}

/** 「12 月」這類顯示用月份 */
export function monthCloseMonthLabel(ym: string): string {
  return `${Number(String(ym).slice(5, 7))} 月`;
}

/* ------------------------------------------------------------------ 第 1 步：待確認項目 */

export interface MonthClosePendingCounts {
  /** 目標月份內分類為「其他」的流水帳（不含月結補記的差額） */
  otherCategory: number;
  conflicts: number;
  rejections: number;
  total: number;
}

export function isMonthCloseDiffLog(log: Pick<CashFlowLog, 'itemName' | 'category'>): boolean {
  return log.itemName === MONTH_CLOSE_DIFF_ITEM_NAME && log.category === '其他';
}

/** 目標月份內分類為「其他」、可能需要重新分類的流水帳 */
export function listOtherCategoryLogs(logs: readonly CashFlowLog[], ym: string): CashFlowLog[] {
  return logs.filter(
    (l) => !l.deletedAt && l.yearMonth === ym && l.category === '其他' && !isMonthCloseDiffLog(l)
  );
}

export function countMonthClosePending(params: {
  logs: readonly CashFlowLog[];
  ym: string;
  conflictCount: number;
  rejectionCount: number;
}): MonthClosePendingCounts {
  const otherCategory = listOtherCategoryLogs(params.logs, params.ym).length;
  const conflicts = Math.max(0, Math.floor(Number(params.conflictCount) || 0));
  const rejections = Math.max(0, Math.floor(Number(params.rejectionCount) || 0));
  return { otherCategory, conflicts, rejections, total: otherCategory + conflicts + rejections };
}

/* ------------------------------------------------------------------ 第 4 步：手動資產 */

export interface StaleManualAsset {
  asset: AssetItem;
  /** 最後更新日（台灣時間 YYYY-MM-DD） */
  lastUpdatedYmd: string;
  daysSinceUpdate: number;
  /** 有連結保單的保價金 */
  linkedPolicyNames: string[];
  /** 自動攤還的貸款：顯示「快照校準」 */
  isAmortizingLoan: boolean;
}

function daysBetween(fromYmd: string, toYmd: string): number {
  const a = Date.UTC(+fromYmd.slice(0, 4), +fromYmd.slice(5, 7) - 1, +fromYmd.slice(8, 10));
  const b = Date.UTC(+toYmd.slice(0, 4), +toYmd.slice(5, 7) - 1, +toYmd.slice(8, 10));
  return Math.round((b - a) / 86_400_000);
}

/** 資產最後一次更新的日期：取 updatedAt（台灣時間）與餘額基準日的較晚者 */
export function assetLastUpdatedYmd(asset: Pick<AssetItem, 'updatedAt' | 'balanceAnchorDate'>): string {
  let latest = '';
  if (asset.updatedAt) {
    const ymd = ymdInTimeZone(String(asset.updatedAt));
    if (YMD_RE.test(ymd)) latest = ymd;
  }
  const anchor = String(asset.balanceAnchorDate || '').slice(0, 10);
  if (YMD_RE.test(anchor) && anchor > latest) latest = anchor;
  return latest;
}

/**
 * 第 4 步的清單：`updateMode === '手動快照'`（或自動攤還的貸款）且超過 25 天沒更新的資產。
 * 活存、信用卡、觀察清單不列入（它們在第 2、3 步或不屬於資產）。
 * 排序：有連結保單的保價金最前，其次依未更新天數由多到少。沒有保單資料時照常運作。
 */
export function listStaleManualAssets(params: {
  assets: readonly AssetItem[];
  todayYmd: string;
  insurancePolicies?: readonly InsurancePolicy[] | null;
  /** 只列出計入淨資產的項目等額外條件 */
  include?: (asset: AssetItem) => boolean;
  staleDays?: number;
}): StaleManualAsset[] {
  const staleDays = params.staleDays ?? MONTH_CLOSE_STALE_DAYS;
  const policyNamesByAsset = new Map<string, string[]>();
  for (const p of params.insurancePolicies || []) {
    if (!p || !p.linkedAssetId) continue;
    const names = policyNamesByAsset.get(p.linkedAssetId) || [];
    names.push(String(p.name || ''));
    policyNamesByAsset.set(p.linkedAssetId, names);
  }
  const rows: StaleManualAsset[] = [];
  for (const asset of params.assets) {
    if (asset.deletedAt || asset.isWatchlist || asset.isLinkedSavings || asset.isCreditCard) continue;
    const amortizing = Boolean(asset.isAmortizingLoan);
    if (asset.updateMode !== '手動快照' && !amortizing) continue;
    if (params.include && !params.include(asset)) continue;
    const last = assetLastUpdatedYmd(asset);
    const days = last ? daysBetween(last, params.todayYmd) : Number.POSITIVE_INFINITY;
    if (!(days > staleDays)) continue;
    rows.push({
      asset,
      lastUpdatedYmd: last,
      daysSinceUpdate: Number.isFinite(days) ? days : -1,
      linkedPolicyNames: policyNamesByAsset.get(asset.id) || [],
      isAmortizingLoan: amortizing,
    });
  }
  const staleness = (r: StaleManualAsset) => (r.daysSinceUpdate < 0 ? Number.MAX_SAFE_INTEGER : r.daysSinceUpdate);
  return rows.sort((a, b) => {
    const pa = a.linkedPolicyNames.length > 0 ? 0 : 1;
    const pb = b.linkedPolicyNames.length > 0 ? 0 : 1;
    if (pa !== pb) return pa - pb;
    return staleness(b) - staleness(a) || a.asset.itemName.localeCompare(b.asset.itemName);
  });
}

/* ------------------------------------------------------------------ 第 2、3 步：對帳差額 */

export interface MonthCloseDiffEntry {
  type: string;
  category: string;
  itemName: string;
  /** 正數金額（帳戶原幣） */
  amount: number;
  /** 實際 − 推算（帳戶原幣，有正負） */
  diff: number;
}

/**
 * 補記差額要建立的流水帳（§6.3）。差額為 0 時回傳 null（顯示 ✅，不需要操作）。
 * - 活存：實際餘額 < 推算 → 漏記支出：「日常花費／其他」；實際 > 推算 → 「其他收入／其他」
 * - 信用卡（未繳金額）：實際未繳 > 推算 → 漏記刷卡支出；實際未繳 < 推算 → 「其他收入／其他」（例如退款）
 */
export function monthCloseDiffEntry(params: {
  kind: 'savings' | 'credit_card';
  computed: number;
  actual: number;
  decimals?: number;
}): MonthCloseDiffEntry | null {
  const dec = params.decimals ?? 0;
  const computed = Number(params.computed);
  const actual = Number(params.actual);
  if (!Number.isFinite(computed) || !Number.isFinite(actual)) return null;
  const diff = roundTo(actual - computed, dec);
  if (diff === 0) return null;
  // 對活存來說，差額為負代表錢比帳上少（漏記支出）；對信用卡未繳來說方向相反。
  const balanceEffect = params.kind === 'savings' ? diff : -diff;
  const isExpense = balanceEffect < 0;
  return {
    type: isExpense ? CASHFLOW_TYPES.DAILY_EXPENSE : CASHFLOW_TYPES.OTHER_INCOME,
    category: '其他',
    itemName: MONTH_CLOSE_DIFF_ITEM_NAME,
    amount: Math.abs(diff),
    diff,
  };
}

/* ------------------------------------------------------------------ 月結紀錄 */

function normalizeRecord(raw: unknown): MonthCloseRecord | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const closedAt = String(r.closedAt || '');
  if (!closedAt || Number.isNaN(Date.parse(closedAt))) return null;
  const count = (v: unknown) => {
    const n = Math.floor(Number(v));
    return Number.isFinite(n) && n > 0 ? Math.min(n, 100_000) : 0;
  };
  const diff = Number(r.diffTwd);
  const skipped = Array.isArray(r.skippedSteps) ? r.skippedSteps : [];
  return {
    closedAt: new Date(closedAt).toISOString(),
    reconciledAccounts: count(r.reconciledAccounts),
    diffTwd: Number.isFinite(diff) ? Math.min(Math.abs(Math.round(diff)), 1e13) : 0,
    updatedAssets: count(r.updatedAssets),
    skippedSteps: [...new Set(skipped.map((s) => Math.floor(Number(s))))]
      .filter((s) => s >= 1 && s <= MONTH_CLOSE_STEPS.length)
      .sort((a, b) => a - b),
  };
}

/** 只保留最近 MONTH_CLOSE_KEEP 個月 */
function pruneCloses(closes: Record<string, MonthCloseRecord>): Record<string, MonthCloseRecord> {
  const keys = Object.keys(closes).filter(isYearMonth).sort().reverse().slice(0, MONTH_CLOSE_KEEP);
  const out: Record<string, MonthCloseRecord> = {};
  for (const k of keys.sort()) out[k] = closes[k];
  return out;
}

/** 讀取容錯：壞資料丟棄、不拋錯（接受 JSON 字串或物件） */
export function normalizeMonthCloseState(value: unknown): MonthCloseState {
  let raw: unknown = value;
  if (typeof raw === 'string') {
    try {
      raw = raw.trim() ? JSON.parse(raw) : {};
    } catch {
      raw = {};
    }
  }
  const closes: Record<string, MonthCloseRecord> = {};
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>).closes : null;
  if (src && typeof src === 'object' && !Array.isArray(src)) {
    for (const [k, v] of Object.entries(src as Record<string, unknown>)) {
      if (!isYearMonth(k)) continue;
      const rec = normalizeRecord(v);
      if (rec) closes[k] = rec;
    }
  }
  return { closes: pruneCloses(closes) };
}

export function isEmptyMonthCloseState(state: MonthCloseState | null | undefined): boolean {
  return !state || Object.keys(state.closes || {}).length === 0;
}

/** 寫入驗證：結構不對時拒絕，內容一律正規化（並裁到 24 個月） */
export function validateMonthCloseStateInput(value: unknown): MonthCloseState {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('月結紀錄格式無效。');
  }
  const closes = (value as Record<string, unknown>).closes;
  if (closes !== undefined && (closes === null || typeof closes !== 'object' || Array.isArray(closes))) {
    throw new Error('月結紀錄格式無效。');
  }
  return normalizeMonthCloseState(value);
}

/** 寫入（或覆蓋同月）一筆月結紀錄，並裁到最近 24 個月 */
export function upsertMonthClose(state: MonthCloseState | null | undefined, ym: string, record: MonthCloseRecord): MonthCloseState {
  if (!isYearMonth(ym)) throw new Error('月結月份格式無效。');
  const rec = normalizeRecord(record);
  if (!rec) throw new Error('月結紀錄格式無效。');
  const base = normalizeMonthCloseState(state || {});
  return { closes: pruneCloses({ ...base.closes, [ym]: rec }) };
}

/** 上一次月結（早於指定月份的最近一筆） */
export function previousMonthClose(state: MonthCloseState | null | undefined, ym: string): { ym: string; record: MonthCloseRecord } | null {
  const closes = normalizeMonthCloseState(state || {}).closes;
  const key = Object.keys(closes).filter((k) => k < ym).sort().pop();
  return key ? { ym: key, record: closes[key] } : null;
}

/* ------------------------------------------------------------------ 中途保留的進度（本機 kv） */

export interface MonthCloseProgress {
  ym: string;
  /** 'previous'：跨月底後轉為上月模式 */
  mode: 'current' | 'previous';
  step: number;
  skippedSteps: number[];
  reconciledAccountIds: string[];
  diffTwd: number;
  updatedAssetIds: string[];
  /** 本次精靈產生的同步變更（mutationId） */
  mutationIds: string[];
  savedAt: string;
}

export function isMonthCloseProgressFresh(progress: Pick<MonthCloseProgress, 'savedAt'> | null | undefined, nowMs: number): boolean {
  if (!progress) return false;
  const t = Date.parse(String(progress.savedAt || ''));
  return Number.isFinite(t) && nowMs - t >= 0 && nowMs - t < MONTH_CLOSE_PROGRESS_TTL_MS;
}

export function normalizeMonthCloseProgress(value: unknown): MonthCloseProgress | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const v = value as Record<string, unknown>;
  if (!isYearMonth(v.ym)) return null;
  const strs = (x: unknown) => (Array.isArray(x) ? [...new Set(x.filter((s): s is string => typeof s === 'string' && s.length > 0 && s.length <= 100))].slice(0, 500) : []);
  const step = Math.floor(Number(v.step));
  const diff = Number(v.diffTwd);
  const savedAt = String(v.savedAt || '');
  if (Number.isNaN(Date.parse(savedAt))) return null;
  return {
    ym: v.ym,
    mode: v.mode === 'previous' ? 'previous' : 'current',
    step: step >= 1 && step <= MONTH_CLOSE_STEPS.length ? step : 1,
    skippedSteps: normalizeRecord({ closedAt: savedAt, skippedSteps: v.skippedSteps })?.skippedSteps || [],
    reconciledAccountIds: strs(v.reconciledAccountIds),
    diffTwd: Number.isFinite(diff) ? Math.abs(Math.round(diff)) : 0,
    updatedAssetIds: strs(v.updatedAssetIds),
    mutationIds: strs(v.mutationIds),
    savedAt,
  };
}

/* ------------------------------------------------------------------ 第 6 步：快照前置條件 */

export type SnapshotReadiness =
  | { ready: true }
  | { ready: false; reason: 'sync_failed' | 'pending' | 'conflict' | 'rejected'; count: number; message: string };

/**
 * 本次精靈的同步變更是否都已獲伺服器確認。
 * 檢查順序：同步失敗 → 衝突 → 拒絕 → 尚待處理（仍在 outbox 或凍結的 outbox）。
 * 不在 outbox、衝突、拒絕清單中的 mutation 視為已確認（伺服器 ack 後才會從 outbox 移除）。
 */
export function evaluateSnapshotReadiness(params: {
  mutationIds: readonly string[];
  syncOk: boolean;
  syncError?: string;
  outboxIds: readonly string[];
  conflictIds: readonly string[];
  rejectionIds: readonly string[];
}): SnapshotReadiness {
  if (!params.syncOk) {
    return { ready: false, reason: 'sync_failed', count: 0, message: params.syncError || '同步失敗，可能是離線或伺服器暫時無法連線。' };
  }
  const tracked = new Set(params.mutationIds);
  const hit = (ids: readonly string[]) => ids.filter((id) => tracked.has(id)).length;
  const conflicts = hit(params.conflictIds);
  if (conflicts > 0) return { ready: false, reason: 'conflict', count: conflicts, message: `有 ${conflicts} 筆對帳變更發生同步衝突，請先到「同步衝突」處理。` };
  const rejected = hit(params.rejectionIds);
  if (rejected > 0) return { ready: false, reason: 'rejected', count: rejected, message: `有 ${rejected} 筆對帳變更被伺服器拒絕，請先查看同步被拒的原因。` };
  const pending = hit(params.outboxIds);
  if (pending > 0) return { ready: false, reason: 'pending', count: pending, message: `還有 ${pending} 筆對帳變更尚未同步到伺服器。` };
  return { ready: true };
}
