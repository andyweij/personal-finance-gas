import { clampedYmd } from './creditCard';

/** v2.34.0: 7 天內到期視為即將到期。 */
export const TIME_DEPOSIT_DUE_SOON_DAYS = 7;

export const TIME_DEPOSIT_COMMON_TERMS = [1, 3, 6, 9, 12, 24, 36] as const;

export type TimeDepositState = 'active' | 'due_soon' | 'matured';

export interface TimeDepositStatus {
  maturityDate: string;
  daysLeft: number;
  state: TimeDepositState;
}

function ymdToUtcMs(ymd: string): number {
  const [y, m, d] = ymd.split('-').map(Number);
  return Date.UTC(y, m - 1, d);
}

/** 起存日加上期數個月；日期超過該月天數時夾到月底（2026-08-31 + 6 → 2027-02-28）。 */
export function timeDepositMaturity(startYmd: string, termMonths: number): string {
  const [y, m, d] = startYmd.split('-').map(Number);
  const total = y * 12 + (m - 1) + Math.round(termMonths);
  const year = Math.floor(total / 12);
  const month = (total % 12) + 1;
  return clampedYmd(year, month, d);
}

/** 兩個 YYYY-MM-DD 相差天數（to - from）。 */
export function daysBetweenYmd(fromYmd: string, toYmd: string): number {
  return Math.round((ymdToUtcMs(toYmd) - ymdToUtcMs(fromYmd)) / 86_400_000);
}

/** 帳戶沒有完整的定存設定時回傳 null。 */
export function timeDepositStatus(
  item: { tdStartDate?: string | null; tdTermMonths?: number | null },
  todayYmd: string
): TimeDepositStatus | null {
  if (!item.tdStartDate || !item.tdTermMonths) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(item.tdStartDate)) return null;
  const maturityDate = timeDepositMaturity(item.tdStartDate, item.tdTermMonths);
  const daysLeft = daysBetweenYmd(todayYmd, maturityDate);
  const state: TimeDepositState =
    daysLeft <= 0 ? 'matured' : daysLeft <= TIME_DEPOSIT_DUE_SOON_DAYS ? 'due_soon' : 'active';
  return { maturityDate, daysLeft, state };
}

/** 卡片文字，例如「6 個月期 · 2027/02/28 到期（剩 85 天）」。 */
export function formatTimeDepositLabel(
  item: { tdStartDate?: string | null; tdTermMonths?: number | null },
  todayYmd: string
): string {
  const st = timeDepositStatus(item, todayYmd);
  if (!st) return '';
  const date = st.maturityDate.replace(/-/g, '/');
  const tail = st.daysLeft < 0 ? '已到期' : st.daysLeft === 0 ? '今天到期' : `剩 ${st.daysLeft} 天`;
  return `${item.tdTermMonths} 個月期 · ${date} 到期（${tail}）`;
}
