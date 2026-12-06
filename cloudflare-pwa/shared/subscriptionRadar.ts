/**
 * v2.41.0: 訂閱雷達與免費試用到期保護純函式模組。
 *
 * 免費試用防提前扣帳規則（SDD 4.3-A）：
 * - 唯一跳過條件：`entryDateYmd < trialEndDate`（不可因 `today < trialEndDate` 跳過本月 1 號排程，避免月中到期、月底扣款的首筆正式扣款被永久漏記）。
 */
import { computeRecurringMonthlyTwd, getEffectiveLedgerId } from './calculations';
import { CASHFLOW_TYPES } from './constants';
import { resolveFxRate, type FxRateSource } from './currency';
import { addDaysYmd } from './dates';
import { resolveRecurringEntryDate, shouldPostRecurringItem } from './recurring';
import type { RecurringItem } from './types';

export interface SubscriptionTrialEntry {
  item: RecurringItem;
  trialEndDate: string;
  daysLeft: number;
  status: 'expired' | 'urgent' | 'active';
  monthlyTwd: number;
}

export interface UpcomingSubscriptionCharge {
  item: RecurringItem;
  date: string;
  daysUntil: number;
  amountNative: number;
  currency: string;
  twdAmount: number;
  isTrialConversion: boolean;
}

export interface SubscriptionFxBucket {
  currency: string;
  monthlyNative: number;
  monthlyTwd: number;
  count: number;
}

export interface SubscriptionRadarSummary {
  activeCount: number;
  monthlyTotalTwd: number;
  annualTotalTwd: number;
  fxMonthlyTwd: number;
  fxSharePct: number;
  fxSensitivity5PctTwd: number;
  fxBuckets: SubscriptionFxBucket[];
  trials: SubscriptionTrialEntry[];
  upcoming14Days: UpcomingSubscriptionCharge[];
}

function diffDaysYmd(fromYmd: string, toYmd: string): number {
  return Math.round((Date.parse(`${toYmd}T00:00:00Z`) - Date.parse(`${fromYmd}T00:00:00Z`)) / 86_400_000);
}

/**
 * 免費試用到期保護（唯一判斷條件）：
 * 若設定了 `trialEndDate`，且該期預計入帳日早於 `trialEndDate`，則跳過不入帳。
 */
export function shouldSkipRecurringForTrial(
  trialEndDate: string | null | undefined,
  entryDateYmd: string
): boolean {
  const end = String(trialEndDate || '').trim();
  if (!end) return false;
  return entryDateYmd < end;
}

/**
 * 試用期滿後的「首次」正式扣款日（只有這一筆才算試用轉正首扣）。
 * 從 trialEndDate 所在月份起往後最多掃描 24 個月；未設定試用或找不到時回傳 null。
 */
export function findFirstChargeAfterTrial(
  item: Pick<RecurringItem, 'cycle' | 'billingSpec' | 'postDay' | 'trialEndDate'>
): string | null {
  const end = String(item.trialEndDate || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(end)) return null;
  const [startY, startM] = end.split('-').map(Number);
  for (let offset = 0; offset < 24; offset++) {
    const idx = startY * 12 + (startM - 1) + offset;
    const y = Math.floor(idx / 12);
    const m = (idx % 12) + 1;
    if (!shouldPostRecurringItem(item.cycle, item.billingSpec, y, m)) continue;
    const entryDate = resolveRecurringEntryDate(`${y}-${String(m).padStart(2, '0')}`, item.postDay);
    if (entryDate >= end) return entryDate;
  }
  return null;
}

/** 判斷某期扣款是否為試用期滿後的首次正式扣款 */
export function isTrialConversionCharge(
  item: Pick<RecurringItem, 'cycle' | 'billingSpec' | 'postDay' | 'trialEndDate'>,
  entryDateYmd: string
): boolean {
  if (!item.trialEndDate) return false;
  return findFirstChargeAfterTrial(item) === entryDateYmd;
}

/** 找出某固定收支在 [todayYmd, horizonEndYmd] 內最近一次預計扣款日（尊重試用期） */
export function findNextRecurringChargeInWindow(
  item: RecurringItem,
  todayYmd: string,
  horizonDays: number
): { date: string; isTrialConversion: boolean } | null {
  if (item.deletedAt || item.status !== '啟用') return null;
  const endYmd = addDaysYmd(todayYmd, horizonDays);
  const [startY, startM] = todayYmd.split('-').map(Number);
  const [endY, endM] = endYmd.split('-').map(Number);
  const totalMonths = (endY - startY) * 12 + (endM - startM) + 1;

  for (let offset = 0; offset < totalMonths; offset++) {
    const idx = startY * 12 + (startM - 1) + offset;
    const y = Math.floor(idx / 12);
    const m = (idx % 12) + 1;
    if (!shouldPostRecurringItem(item.cycle, item.billingSpec, y, m)) continue;
    const ym = `${y}-${String(m).padStart(2, '0')}`;
    const entryDate = resolveRecurringEntryDate(ym, item.postDay);
    if (shouldSkipRecurringForTrial(item.trialEndDate, entryDate)) continue;
    if (entryDate >= todayYmd && entryDate <= endYmd) {
      return {
        date: entryDate,
        isTrialConversion: isTrialConversionCharge(item, entryDate),
      };
    }
  }
  return null;
}

export function buildSubscriptionRadar(
  recurringItems: RecurringItem[],
  fxSource: FxRateSource,
  todayYmd: string,
  ledgerScope = 'all'
): SubscriptionRadarSummary {
  const scoped = (recurringItems || []).filter((item) => {
    if (item.deletedAt || item.status !== '啟用') return false;
    if (ledgerScope !== 'all' && ledgerScope !== 'net_worth') {
      if (getEffectiveLedgerId(item) !== ledgerScope) return false;
    }
    return true;
  });

  const subs = scoped.filter((item) => item.type === CASHFLOW_TYPES.SUBSCRIPTION);
  let monthlyTotalTwd = 0;
  let fxMonthlyTwd = 0;
  const fxMap = new Map<string, SubscriptionFxBucket>();

  for (const item of subs) {
    const mTwd = computeRecurringMonthlyTwd(item, fxSource);
    monthlyTotalTwd += mTwd;
    const curr = String(item.currency || 'TWD').toUpperCase();
    if (curr !== 'TWD') {
      fxMonthlyTwd += mTwd;
      const fxRate = resolveFxRate(curr, fxSource);
      const mNative = fxRate > 0 ? mTwd / fxRate : 0;
      const bucket = fxMap.get(curr) || { currency: curr, monthlyNative: 0, monthlyTwd: 0, count: 0 };
      bucket.monthlyNative += mNative;
      bucket.monthlyTwd += mTwd;
      bucket.count += 1;
      fxMap.set(curr, bucket);
    }
  }

  monthlyTotalTwd = Math.round(monthlyTotalTwd);
  fxMonthlyTwd = Math.round(fxMonthlyTwd);
  const annualTotalTwd = Math.round(monthlyTotalTwd * 12);
  const fxSharePct = monthlyTotalTwd > 0 ? Math.round((fxMonthlyTwd / monthlyTotalTwd) * 1000) / 10 : 0;
  const fxSensitivity5PctTwd = Math.round(fxMonthlyTwd * 12 * 0.05);

  const fxBuckets = [...fxMap.values()]
    .map((b) => ({
      ...b,
      monthlyNative: Math.round(b.monthlyNative * 100) / 100,
      monthlyTwd: Math.round(b.monthlyTwd),
    }))
    .sort((a, b) => b.monthlyTwd - a.monthlyTwd);

  // 試用雷達涵蓋任何設定了 trialEndDate 的啟用固定項目（通常是訂閱，也容許其他固定支出試用）
  const trials: SubscriptionTrialEntry[] = scoped
    .filter((item) => Boolean(item.trialEndDate))
    .map((item) => {
      const trialEndDate = String(item.trialEndDate);
      const daysLeft = diffDaysYmd(todayYmd, trialEndDate);
      const status: SubscriptionTrialEntry['status'] =
        daysLeft <= 0 ? 'expired' : daysLeft <= 3 ? 'urgent' : 'active';
      return {
        item,
        trialEndDate,
        daysLeft,
        status,
        monthlyTwd: Math.round(computeRecurringMonthlyTwd(item, fxSource)),
      };
    })
    .sort((a, b) => a.daysLeft - b.daysLeft || a.item.itemName.localeCompare(b.item.itemName, 'zh-Hant'));

  const upcoming14Days: UpcomingSubscriptionCharge[] = [];
  for (const item of subs) {
    const next = findNextRecurringChargeInWindow(item, todayYmd, 14);
    if (!next) continue;
    const curr = String(item.currency || 'TWD').toUpperCase();
    const fx = resolveFxRate(curr, fxSource);
    upcoming14Days.push({
      item,
      date: next.date,
      daysUntil: diffDaysYmd(todayYmd, next.date),
      amountNative: Number(item.amount || 0),
      currency: curr,
      twdAmount: Math.round(Number(item.amount || 0) * fx),
      isTrialConversion: next.isTrialConversion,
    });
  }
  upcoming14Days.sort((a, b) => a.date.localeCompare(b.date) || b.twdAmount - a.twdAmount);

  return {
    activeCount: subs.length,
    monthlyTotalTwd,
    annualTotalTwd,
    fxMonthlyTwd,
    fxSharePct,
    fxSensitivity5PctTwd,
    fxBuckets,
    trials,
    upcoming14Days,
  };
}
