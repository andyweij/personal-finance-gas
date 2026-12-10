import { addDaysYmd } from './dates';
import { listPremiumDueDates, premiumPeriodKey } from './insurance';
import type { UpcomingObligation } from './cashflowForecast';
import { TIME_DEPOSIT_DUE_SOON_DAYS, timeDepositStatus } from './timeDeposit';
import type { AssetItem, InsurancePolicy, RecurringItem } from './types';

/**
 * v2.13.0: 推播通知的規則（前後端共用、不碰 DOM 或資料庫）。
 *
 * - 每日記帳提醒：每台裝置可選提醒時間（整點）；當天還沒有手動記帳時才送。
 * - 預算提醒：本月預算（個人主帳本）用到 80%、超過 100% 時各送一次，每個月重新計算。
 * 通知會出現在鎖定畫面上，所以文字不放任何金額或百分比。
 */

export interface PushPrefs {
  dailyReminder: boolean;
  /** 0–23，在 APP_TIMEZONE 的這個整點提醒 */
  reminderHour: number;
  budgetAlert: boolean;
  billAlert: boolean;
}

export const DEFAULT_PUSH_PREFS: PushPrefs = { dailyReminder: true, reminderHour: 21, budgetAlert: true, billAlert: true };

/** 預算提醒只在這段時間（APP_TIMEZONE）送，避免半夜吵人 */
export const BUDGET_ALERT_HOURS = { from: 8, to: 22 } as const;
export const BILL_ALERT_HOURS = { from: 9, to: 12 } as const;

/** 每小時一次的推播排程（wrangler.toml 的 crons 也要加上這一行） */
export const PUSH_CRON = '0 * * * *';

export function normalizePushPrefs(raw: unknown): PushPrefs {
  const r = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const hour = Number(r.reminderHour);
  return {
    dailyReminder: typeof r.dailyReminder === 'boolean' ? r.dailyReminder : DEFAULT_PUSH_PREFS.dailyReminder,
    reminderHour: Number.isInteger(hour) && hour >= 0 && hour <= 23 ? hour : DEFAULT_PUSH_PREFS.reminderHour,
    budgetAlert: typeof r.budgetAlert === 'boolean' ? r.budgetAlert : DEFAULT_PUSH_PREFS.budgetAlert,
    billAlert: typeof r.billAlert === 'boolean' ? r.billAlert : DEFAULT_PUSH_PREFS.billAlert,
  };
}

export type BudgetAlertLevel = 0 | 80 | 100;

export function budgetAlertLevel(usagePct: number | null | undefined): BudgetAlertLevel {
  if (usagePct === null || usagePct === undefined || !Number.isFinite(usagePct)) return 0;
  if (usagePct > 100) return 100;
  if (usagePct >= 80) return 80;
  return 0;
}

/** 這個月還沒送過這個等級（或更高）的提醒才送；換月重新計算 */
export function shouldSendBudgetAlert(
  level: BudgetAlertLevel,
  yearMonth: string,
  sent: { month: string | null; level: number }
): boolean {
  if (level === 0) return false;
  const already = sent.month === yearMonth ? sent.level : 0;
  return level > already;
}

export function isBudgetAlertHour(hour: number): boolean {
  return hour >= BUDGET_ALERT_HOURS.from && hour < BUDGET_ALERT_HOURS.to;
}

export interface PushPayload {
  title: string;
  body: string;
  /** 同一個 tag 的新通知會取代舊的 */
  tag: string;
  /** 點通知後打開的頁面（同源路徑） */
  url: string;
}

const DAILY_LINES = [
  '汪！今天還沒記帳喔，花一分鐘記一下吧',
  '今天花了什麼呢？小平安在等你記帳',
  '睡前記一下今天的帳，明天就不會忘記囉',
  '今天還沒有紀錄，要不要現在補上？',
];

/** 依日期輪流換句子（同一天固定同一句） */
export function dailyReminderPayload(ymd: string): PushPayload {
  const day = Number(ymd.slice(8, 10)) || 0;
  return { title: '記帳提醒', body: DAILY_LINES[day % DAILY_LINES.length], tag: 'daily-reminder', url: '/' };
}

export function budgetAlertPayload(level: Exclude<BudgetAlertLevel, 0>, month: number): PushPayload {
  return level === 100
    ? { title: '預算提醒', body: `${month} 月的預算已經超支了，接下來省一點吧`, tag: 'budget-alert', url: '/' }
    : { title: '預算提醒', body: `${month} 月的預算已經用了八成，要留意接下來的花費喔`, tag: 'budget-alert', url: '/' };
}

export function isBillAlertHour(hour: number): boolean {
  return hour >= BILL_ALERT_HOURS.from && hour < BILL_ALERT_HOURS.to;
}

export interface BillAlert {
  key: string;
  payload: PushPayload;
}

function lockScreenName(title: string, fallback: string): string {
  const name = title.trim();
  // Names are user-entered and may themselves contain amounts, percentages or card numbers.
  if (!name || /[\p{N}\p{Sc}%％]|[〇零一二兩三四五六七八九十百千萬万億亿壹貳參肆伍陸柒捌玖拾佰仟]{2,}|[〇零一二兩三四五六七八九十百千萬万億亿壹貳參肆伍陸柒捌玖拾佰仟]+\s*(?:元|圓|塊|成|趴)|百分之/u.test(name)) {
    return fallback;
  }
  return `「${name.slice(0, 40)}」`;
}

/** Obligations come from the forecast in bill-alert mode. Amounts never enter the payload. */
export function collectBillAlerts(obligations: UpcomingObligation[], today: string): BillAlert[] {
  const alerts = new Map<string, BillAlert>();
  const inThreeDays = addDaysYmd(today, 3);
  const inSevenDays = addDaysYmd(today, 7);
  for (const item of obligations) {
    let key: string;
    let title: string;
    let body: string;
    if (item.direction !== 'out' || item.isEstimate) continue;
    if (item.sourceKind === 'credit_card_due' && item.date >= today && item.date <= inThreeDays) {
      // Statements that close 3 days or less before their due date only appear once they close, so the advance
      // reminder goes out on the first run within 3 days of the due date (keyed per statement, sent once).
      const name = lockScreenName(item.title, '信用卡');
      const isToday = item.date === today;
      const daysLeft = isToday ? 0 : Math.round((Date.parse(item.date) - Date.parse(today)) / 86_400_000);
      key = `cc:${item.sourceId}:${item.date}:${isToday ? '0' : '-3'}`;
      title = '信用卡繳款提醒';
      body = `${name}本期帳單${isToday ? '今天截止繳款' : `將在 ${daysLeft} 天後截止繳款`}，記得確認扣款帳戶喔`;
    } else if (item.sourceKind === 'sinking_due' && item.date === today) {
      key = `sink:${item.sourceId}:${today.slice(0, 7)}`;
      title = '攤提到期提醒';
      body = `${lockScreenName(item.title, '先存後付項目')}本月到期，記得確認繳費狀況`;
    } else if (item.sourceKind === 'recurring' && item.date === inSevenDays) {
      key = `rec:${item.sourceId}:${item.date}:-7`;
      title = '年繳續訂提醒';
      body = `年繳項目${lockScreenName(item.title, '')}將在 7 天後扣款，可先確認是否繼續使用`;
    } else {
      continue;
    }
    alerts.set(key, { key, payload: { title, body, tag: key, url: '/' } });
  }
  return [...alerts.values()];
}

/**
 * v2.34.0: 定存到期提醒：到期日前 7 天與當天各一次。帳號、金額都不進通知文字。
 * 不經現金流預測（到期不會自動入帳），直接看資產的 tdStartDate / tdTermMonths。
 */
export function collectTimeDepositAlerts(
  assets: Array<Pick<AssetItem, 'id' | 'itemName' | 'deletedAt' | 'isWatchlist' | 'tdStartDate' | 'tdTermMonths'>>,
  today: string
): BillAlert[] {
  const alerts: BillAlert[] = [];
  for (const asset of assets) {
    if (asset.deletedAt || asset.isWatchlist) continue;
    const st = timeDepositStatus(asset, today);
    if (!st) continue;
    const name = lockScreenName(String(asset.itemName || ''), '你的定存');
    let key: string;
    let body: string;
    if (st.daysLeft === TIME_DEPOSIT_DUE_SOON_DAYS) {
      key = `td:${asset.id}:${st.maturityDate}:-7`;
      body = `定存${name}將在 7 天後到期，記得安排續存或轉出`;
    } else if (st.daysLeft === 0) {
      key = `td:${asset.id}:${st.maturityDate}:0`;
      body = `定存${name}今天到期，記得安排續存或轉出`;
    } else {
      continue;
    }
    alerts.push({ key, payload: { title: '定存到期提醒', body, tag: key, url: '/' } });
  }
  return alerts;
}

/**
 * v2.41.0: 免費試用到期提醒：到期前 3 天與前 1 天各一次。金額不進通知文字。
 */
export function collectSubscriptionTrialAlerts(
  recurringItems: Array<Pick<RecurringItem, 'id' | 'itemName' | 'status' | 'deletedAt' | 'trialEndDate'>>,
  today: string
): BillAlert[] {
  const alerts: BillAlert[] = [];
  for (const item of recurringItems) {
    if (item.deletedAt || item.status !== '啟用' || !item.trialEndDate) continue;
    const endDate = String(item.trialEndDate).trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(endDate)) continue;
    const daysLeft = Math.round((Date.parse(`${endDate}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000);
    if (daysLeft !== 3 && daysLeft !== 1) continue;
    const name = lockScreenName(String(item.itemName || ''), '訂閱項目');
    const key = `trial:${item.id}:${endDate}:-${daysLeft}`;
    const title = daysLeft === 1 ? '免費試用明天到期' : '免費試用即將到期';
    const body =
      daysLeft === 1
        ? `${name}免費試用明天結束，今天是取消不扣款的最後一天`
        : `${name}免費試用將在 3 天後結束，若不續訂記得提前取消喔`;
    alerts.push({ key, payload: { title, body, tag: key, url: '/' } });
  }
  return alerts;
}

export interface ExDividendHolding {
  code: string;
  name: string;
  /** 目前持股（同代號的多筆資產已合併） */
  shares: number;
  exDate: string;
  /** 稅前每股現金股利；null = 尚未公告（不放進通知文字，只供日後擴充） */
  cashPerShare: number | null;
}

/**
 * Pkg J2 §4.5: 除息提醒：除息日前一天推播一次（去重鍵 exd:<代號>:<除息日>）。
 * 通知會出現在鎖定畫面，所以只放名稱與代號，不放持股數或金額；仍只通知目前持股大於 0 的股票。
 */
export function collectExDividendAlerts(holdings: ExDividendHolding[], today: string): BillAlert[] {
  const tomorrow = addDaysYmd(today, 1);
  const alerts: BillAlert[] = [];
  for (const h of holdings) {
    if (h.exDate !== tomorrow || !(h.shares > 0)) continue;
    const key = `exd:${h.code}:${h.exDate}`;
    const body = `${lockScreenName(h.name, '你持有的股票')}（${h.code}）明天除息`;
    alerts.push({ key, payload: { title: '除息提醒', body, tag: key, url: '/' } });
  }
  return alerts;
}

/**
 * v2.59.0 (Pkg F §5.3): 保費繳費提醒：繳費日前 remindDaysBefore 天與前 1 天各一次（0 = 不提醒）。
 * 去重鍵 ins:<保單 id>:<原定繳費日>:-<天數>。只放保單名稱，不放金額、百分比或保單號碼（IT-1、IT-2）。
 * recordedPeriods 是已入帳的期別（premiumPeriodKey），已記錄的這期不再提醒。
 */
export function collectInsurancePremiumAlerts(
  policies: InsurancePolicy[],
  today: string,
  recordedPeriods: ReadonlySet<string> = new Set()
): BillAlert[] {
  const alerts: BillAlert[] = [];
  for (const policy of policies) {
    const remind = Number(policy.remindDaysBefore ?? 14);
    if (policy.status !== 'active' || !Number.isInteger(remind) || remind <= 0) continue;
    const offsets = new Set([remind, 1]);
    for (const due of listPremiumDueDates(policy, addDaysYmd(today, 1), addDaysYmd(today, Math.max(...offsets)))) {
      const daysLeft = Math.round((Date.parse(`${due}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000);
      if (!offsets.has(daysLeft) || recordedPeriods.has(premiumPeriodKey(policy.id, due))) continue;
      const name = lockScreenName(String(policy.name || ''), '你的保單');
      const key = `ins:${policy.id}:${due}:-${daysLeft}`;
      const body = daysLeft === 1 ? `${name}明天繳費，記得確認扣款帳戶喔` : `${name}將於 ${daysLeft} 天後繳費`;
      alerts.push({ key, payload: { title: '保費提醒', body, tag: key, url: '/' } });
    }
  }
  return alerts;
}

/** Discard stale or malformed entries before reading or persisting a device's delivery history. */
export function readBillAlertHistory(raw: string | undefined, today: string): Map<string, string> {
  const earliest = addDaysYmd(today, -45);
  try {
    const value: unknown = JSON.parse(raw || '{}');
    if (!value || typeof value !== 'object' || Array.isArray(value)) return new Map();
    return new Map(Object.entries(value).filter(([key, date]) =>
      /^(cc|sink|rec|td|trial|exd|ins):/.test(key) && typeof date === 'string'
      && /^\d{4}-\d{2}-\d{2}$/.test(date) && date >= earliest && date <= today
    ));
  } catch {
    return new Map();
  }
}

/** Keep keys that can still prevent duplicate alerts. Discard expired reminders first when space is tight. */
export function recordBillAlert(history: Map<string, string>, key: string, today: string): Map<string, string> | null {
  const next = new Map(history).set(key, today);
  const fits = () => new TextEncoder().encode(JSON.stringify(Object.fromEntries(next))).byteLength < 2048;
  if (fits()) return next;
  const oldest = [...next].sort((a, b) => a[1].localeCompare(b[1]));
  for (const [previous, sent] of oldest) {
    if (sent === today || (previous.startsWith('sink:') && previous.endsWith(today.slice(0, 7)))) continue;
    next.delete(previous);
    if (fits()) return next;
  }
  return null;
}

export function testPushPayload(): PushPayload {
  return { title: '金流嶼', body: '汪！通知設定成功，之後我會在這裡提醒你', tag: 'test', url: '/' };
}

/** 本地時區的「時」(0–23) */
export function hourInTimeZone(date: Date, timeZone: string): number {
  try {
    const h = new Intl.DateTimeFormat('en-US', { timeZone, hour: 'numeric', hourCycle: 'h23' }).format(date);
    return Number(h) % 24;
  } catch {
    return date.getUTCHours();
  }
}

/** 本地時區今天 00:00 對應的 UTC 時間（假設這一天沒有夏令時間切換） */
export function startOfLocalDayUtc(date: Date, timeZone: string): Date {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hour: 'numeric',
    minute: 'numeric',
    second: 'numeric',
    hourCycle: 'h23',
  }).formatToParts(date);
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value || 0);
  const sinceMidnight = (get('hour') % 24) * 3600 + get('minute') * 60 + get('second');
  return new Date(Math.floor(date.getTime() / 1000) * 1000 - sinceMidnight * 1000);
}
