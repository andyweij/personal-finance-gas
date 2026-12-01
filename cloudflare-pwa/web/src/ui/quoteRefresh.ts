/**
 * v2.3.0: 打開持股頁時，報價太舊就自動更新一次。
 *
 * 規則：
 *   - 台股盤中（週一至週五 09:00–13:40，台北時間）：報價超過 15 分鐘就更新。
 *   - 其他時間：報價超過 6 小時才更新（美股報價與匯率在台灣深夜變動，早上打開時會更新到）。
 *   - 每台裝置每 10 分鐘最多自動嘗試一次（不論成功與否），離線或沒有持股時不更新。
 * 伺服器端的更新本身有子請求與 D1 查詢預算，這裡的間隔讓自動更新不會頻繁打到報價來源。
 */
export const AUTO_REFRESH_TRADING_STALE_MS = 15 * 60 * 1000;
export const AUTO_REFRESH_OFF_HOURS_STALE_MS = 6 * 60 * 60 * 1000;
export const AUTO_REFRESH_MIN_INTERVAL_MS = 10 * 60 * 1000;
export const AUTO_REFRESH_STORAGE_KEY = 'finance_quote_auto_refresh_at';

const TAIPEI_OFFSET_MS = 8 * 60 * 60 * 1000; // Taiwan has no daylight saving time

/** 台股一般交易時段（含收盤後幾分鐘讓收盤價進來） */
export function isTaiwanTradingTime(nowMs: number): boolean {
  const t = new Date(nowMs + TAIPEI_OFFSET_MS);
  const day = t.getUTCDay();
  if (day === 0 || day === 6) return false;
  const minutes = t.getUTCHours() * 60 + t.getUTCMinutes();
  return minutes >= 9 * 60 && minutes <= 13 * 60 + 40;
}

export interface AutoRefreshInput {
  nowMs: number;
  /** 最新一筆持股報價的更新時間（ISO）；沒有時為 null */
  latestQuoteIso: string | null;
  /** 這台裝置上次自動嘗試更新的時間（ms）；沒有時為 null */
  lastAttemptMs: number | null;
  hasPositions: boolean;
  online: boolean;
}

export function shouldAutoRefreshQuotes(input: AutoRefreshInput): boolean {
  if (!input.online || !input.hasPositions) return false;
  if (input.lastAttemptMs !== null && input.nowMs - input.lastAttemptMs < AUTO_REFRESH_MIN_INTERVAL_MS) return false;
  if (!input.latestQuoteIso) return true;
  const quoteMs = Date.parse(input.latestQuoteIso);
  if (Number.isNaN(quoteMs)) return true;
  const age = input.nowMs - quoteMs;
  const limit = isTaiwanTradingTime(input.nowMs) ? AUTO_REFRESH_TRADING_STALE_MS : AUTO_REFRESH_OFF_HOURS_STALE_MS;
  return age > limit;
}

export function readLastAutoRefresh(storage: Pick<Storage, 'getItem'> | null | undefined): number | null {
  try {
    const n = Number(storage?.getItem(AUTO_REFRESH_STORAGE_KEY));
    return Number.isFinite(n) && n > 0 ? n : null;
  } catch {
    return null;
  }
}

export function writeLastAutoRefresh(storage: Pick<Storage, 'setItem'> | null | undefined, ms: number): void {
  try {
    storage?.setItem(AUTO_REFRESH_STORAGE_KEY, String(ms));
  } catch {
    // blocked storage: the interval then only holds for this page view
  }
}
