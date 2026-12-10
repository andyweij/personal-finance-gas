/**
 * v2.60.0 (Pkg G §6)：月結對帳精靈專用的純函式（只由按需載入的精靈與測試使用，不進首屏分包）。
 * - 待確認項目、手動資產「超過 25 天未更新」篩選（有連結保單的保價金排最前）、補記差額（§6.3）
 * - 上一次月結、進度是否仍有效、快照前置條件（§6.2）
 */
import { CASHFLOW_TYPES } from './constants';
import { ymdInTimeZone } from './dates';
import { roundTo } from './format';
import {
  MONTH_CLOSE_DIFF_ITEM_NAME,
  MONTH_CLOSE_PROGRESS_TTL_MS,
  MONTH_CLOSE_STALE_DAYS,
  mutationRecordKey,
  normalizeMonthCloseState,
  type MonthCloseProgress,
  type MonthCloseRecord,
  type MonthCloseState,
} from './monthClose';
import type { AssetItem, CashFlowLog, InsurancePolicy } from './types';

export { mutationRecordKey };

const YMD_RE = /^\d{4}-\d{2}-\d{2}$/;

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

/** 上一次月結（早於指定月份的最近一筆） */
export function previousMonthClose(state: MonthCloseState | null | undefined, ym: string): { ym: string; record: MonthCloseRecord } | null {
  const closes = normalizeMonthCloseState(state || {}).closes;
  const key = Object.keys(closes).filter((k) => k < ym).sort().pop();
  return key ? { ym: key, record: closes[key] } : null;
}

export function isMonthCloseProgressFresh(progress: Pick<MonthCloseProgress, 'savedAt'> | null | undefined, nowMs: number): boolean {
  if (!progress) return false;
  const t = Date.parse(String(progress.savedAt || ''));
  return Number.isFinite(t) && nowMs - t >= 0 && nowMs - t < MONTH_CLOSE_PROGRESS_TTL_MS;
}


/* ------------------------------------------------------------------ 第 6 步：快照前置條件 */

export type SnapshotReadiness =
  | { ready: true }
  | { ready: false; reason: 'sync_failed' | 'pending' | 'conflict' | 'rejected'; count: number; message: string };

/** 待同步、衝突或被拒清單中的一筆變更 */
export interface TrackedMutationRef {
  mutationId: string;
  /** `entity:recordId` */
  recordKey?: string;
}

/**
 * 本次精靈的同步變更是否都已獲伺服器確認。
 * 檢查順序：同步失敗 → 衝突 → 拒絕 → 尚待處理（仍在 outbox 或凍結的 outbox）。
 *
 * 一筆清單項目只要 mutationId 是本次精靈產生的，**或**它的紀錄（`entity:recordId`）被本次精靈改過，就算命中：
 * 本機 outbox 會把同一筆紀錄尚未送出的變更合併成一筆並改用新的 mutationId（`LocalFinanceDB`），
 * 只比對 mutationId 會把被合併掉的對帳變更誤判為已確認（PR 113 審查）。
 * 都沒有命中的變更才視為已確認（伺服器 ack 後才會從 outbox 移除）。
 */
export function evaluateSnapshotReadiness(params: {
  mutationIds: readonly string[];
  recordKeys?: readonly string[];
  syncOk: boolean;
  syncError?: string;
  outbox: readonly TrackedMutationRef[];
  conflicts: readonly TrackedMutationRef[];
  rejections: readonly TrackedMutationRef[];
}): SnapshotReadiness {
  if (!params.syncOk) {
    return { ready: false, reason: 'sync_failed', count: 0, message: params.syncError || '同步失敗，可能是離線或伺服器暫時無法連線。' };
  }
  const trackedIds = new Set(params.mutationIds);
  const trackedKeys = new Set(params.recordKeys || []);
  const hit = (list: readonly TrackedMutationRef[]) =>
    list.filter((m) => trackedIds.has(m.mutationId) || (m.recordKey !== undefined && trackedKeys.has(m.recordKey))).length;
  const conflicts = hit(params.conflicts);
  if (conflicts > 0) return { ready: false, reason: 'conflict', count: conflicts, message: `有 ${conflicts} 筆對帳變更發生同步衝突，請先到「同步衝突」處理。` };
  const rejected = hit(params.rejections);
  if (rejected > 0) return { ready: false, reason: 'rejected', count: rejected, message: `有 ${rejected} 筆對帳變更被伺服器拒絕，請先查看同步被拒的原因。` };
  const pending = hit(params.outbox);
  if (pending > 0) return { ready: false, reason: 'pending', count: pending, message: `還有 ${pending} 筆對帳變更尚未同步到伺服器。` };
  return { ready: true };
}
