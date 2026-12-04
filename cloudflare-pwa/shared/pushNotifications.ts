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
}

export const DEFAULT_PUSH_PREFS: PushPrefs = { dailyReminder: true, reminderHour: 21, budgetAlert: true };

/** 預算提醒只在這段時間（APP_TIMEZONE）送，避免半夜吵人 */
export const BUDGET_ALERT_HOURS = { from: 8, to: 22 } as const;

/** 每小時一次的推播排程（wrangler.toml 的 crons 也要加上這一行） */
export const PUSH_CRON = '0 * * * *';

export function normalizePushPrefs(raw: unknown): PushPrefs {
  const r = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const hour = Number(r.reminderHour);
  return {
    dailyReminder: typeof r.dailyReminder === 'boolean' ? r.dailyReminder : DEFAULT_PUSH_PREFS.dailyReminder,
    reminderHour: Number.isInteger(hour) && hour >= 0 && hour <= 23 ? hour : DEFAULT_PUSH_PREFS.reminderHour,
    budgetAlert: typeof r.budgetAlert === 'boolean' ? r.budgetAlert : DEFAULT_PUSH_PREFS.budgetAlert,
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

export function testPushPayload(): PushPayload {
  return { title: '財務管家', body: '汪！通知設定成功，之後我會在這裡提醒你', tag: 'test', url: '/' };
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
