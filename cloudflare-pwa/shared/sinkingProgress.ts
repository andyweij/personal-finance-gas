/**
 * v2.5.0: 攤提的進度 —— 「先存後付」已預留多少、何時到期；「已付分攤」還有多少沒攤完。
 *
 * 只看有開始月份的攤提（沒有期間的舊項目沒有進度可言）。每年重複的項目看「本輪」。
 * 實際繳費 = 對應到這筆攤提的「稅金與大額」紀錄（明確連結，或舊紀錄依名稱比對），落在本輪開始月之後的部分。
 */
import { CASHFLOW_TYPES } from './constants';
import { getSinkingSchedule, SINKING_LINK_NONE } from './calculations';
import type { CashFlowLog, SinkingFundItem } from './types';

export interface SinkingProgress {
  kind: 'save_first' | 'amortize';
  /** 本輪已經過的期數（含本月） */
  periodsElapsed: number;
  periodsPerCycle: number;
  monthlyReserve: number;
  /** 本輪應提撥的總額（最後一期吸收除不盡的尾差） */
  cycleTotal: number;
  /** 先存後付：本輪已預留；已付分攤：已攤掉的成本 */
  accumulated: number;
  /** 先存後付：距離總額還差多少；已付分攤：尚未攤完的成本 */
  remaining: number;
  /** 本輪對應到這筆攤提的實際繳費 */
  paidInCycle: number;
  cycleStartYm: string;
  /** 本輪最後一個月（先存後付視為到期月） */
  cycleEndYm: string;
  /** 先存後付：已到期（本輪最後一個月或之後）但還沒記下繳費 */
  paymentDue: boolean;
}

function logBelongsTo(log: CashFlowLog, item: SinkingFundItem): boolean {
  if (log.deletedAt || log.type !== CASHFLOW_TYPES.TAX_LARGE) return false;
  if (log.sinkingItemId === SINKING_LINK_NONE) return false;
  if (log.sinkingItemId) return log.sinkingItemId === item.id;
  return Boolean(item.itemName) && String(log.itemName || '').includes(item.itemName);
}

export function getSinkingProgress(item: SinkingFundItem, ym: string, logs: CashFlowLog[]): SinkingProgress | null {
  if (item.deletedAt || !item.startYm) return null;
  const sch = getSinkingSchedule(item, ym);
  if (sch.state === 'unscheduled' || sch.state === 'disabled' || !sch.cycleStartYm || !sch.cycleEndYm) return null;

  const months = Math.max(1, Math.round(item.months || 12));
  const periodsPerCycle = item.repeatYearly ? Math.min(months, 12) : months;
  const monthlyReserve = Math.round(item.totalAmount / months);
  const cycleTotal = Math.round(item.totalAmount * (periodsPerCycle / months));
  const periodsElapsed =
    sch.state === 'upcoming' ? 0 : sch.state === 'active' ? sch.periodIndex || 0 : periodsPerCycle;
  // the last period takes whatever rounding left over, so a finished cycle always reaches the total
  const accumulated = periodsElapsed >= periodsPerCycle ? cycleTotal : Math.min(cycleTotal, monthlyReserve * periodsElapsed);
  const remaining = Math.max(0, cycleTotal - accumulated);

  const paidInCycle = (logs || [])
    .filter((l) => logBelongsTo(l, item) && l.yearMonth >= sch.cycleStartYm! && l.yearMonth <= ym)
    .reduce((s, l) => s + l.twdAmount, 0);

  const kind = item.fundKind === 'amortize' ? 'amortize' : 'save_first';
  const paymentDue = kind === 'save_first' && sch.state !== 'upcoming' && ym >= sch.cycleEndYm && paidInCycle <= 0;

  return {
    kind,
    periodsElapsed,
    periodsPerCycle,
    monthlyReserve,
    cycleTotal,
    accumulated,
    remaining,
    paidInCycle: Math.round(paidInCycle),
    cycleStartYm: sch.cycleStartYm,
    cycleEndYm: sch.cycleEndYm,
    paymentDue,
  };
}
