/**
 * v2.60.0 (Pkg G)：月結對帳精靈的純函式。
 *
 * 這個檔案只放首屏（SyncEngine、localDb、入口）需要的部分；精靈專用的計算在 monthCloseWizard.ts，
 * 隨按需載入的精靈一起分包，不增加首屏大小。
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
import { previousYearMonth } from './dates';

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
  /** 本次精靈改過的紀錄（`entity:recordId`），outbox 合併變更後仍可比對 */
  recordKeys: string[];
  savedAt: string;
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
    recordKeys: strs(v.recordKeys),
    savedAt,
  };
}

/** 同步變更的紀錄鍵 `entity:recordId`（outbox 以此合併同一筆紀錄尚未送出的變更） */
export function mutationRecordKey(m: { entity: string; recordId: string }): string {
  return `${m.entity}:${m.recordId}`;
}
