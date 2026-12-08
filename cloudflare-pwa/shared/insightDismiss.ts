/**
 * v2.52.0 (Pkg D): 本機異常忽略清單的 90 天自動過期裁切工具。
 * 拆分為輕量模組供 SyncEngine 直接引用，讓完整的異常偵測引擎（shared/insights.ts）能獨立分包按需載入。
 */
import { addDaysYmd } from './dates';

export const INSIGHT_DISMISS_TTL_DAYS = 90;

/**
 * 清除超過 ttlDays（預設 90 天）的本機忽略項目。
 * dismissedAt 可為 YYYY-MM-DD 或 ISO 8601 時間字串。
 */
export function pruneDismissedInsights(
  map: Record<string, string> | null | undefined,
  todayYmd: string,
  ttlDays: number = INSIGHT_DISMISS_TTL_DAYS
): Record<string, string> {
  if (!map || typeof map !== 'object') return {};
  const cutoffYmd = addDaysYmd(todayYmd, -ttlDays);
  const out: Record<string, string> = {};
  for (const [id, dismissedAt] of Object.entries(map)) {
    if (!id || typeof dismissedAt !== 'string') continue;
    const ymd = dismissedAt.slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(ymd)) continue;
    if (ymd >= cutoffYmd) {
      out[id] = dismissedAt;
    }
  }
  return out;
}
