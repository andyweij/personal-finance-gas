/**
 * v2.13.0: 推播訂閱的儲存與每小時的通知排程（每日記帳提醒、預算提醒）。
 * 規則（偏好設定、門檻、文字）在 shared/pushNotifications.ts；加密與傳送在 worker/webPush.ts。
 */
import { computeBudgetUsage } from '../shared/budget';
import { aggregatePeriodMetrics, computeSinkingReserveForMonth } from '../shared/calculations';
import { APP_TIMEZONE, DEFAULT_LEDGER_ID } from '../shared/constants';
import { getDatePartsInTimeZone } from '../shared/dates';
import {
  budgetAlertLevel,
  budgetAlertPayload,
  dailyReminderPayload,
  hourInTimeZone,
  isBudgetAlertHour,
  normalizePushPrefs,
  shouldSendBudgetAlert,
  startOfLocalDayUtc,
  type PushPayload,
  type PushPrefs,
} from '../shared/pushNotifications';
import { countD1Queries } from './d1Budget';
import { ensureAppSettings, mapCashFlowRow, mapSinkingRow } from './sync';
import {
  isAllowedPushEndpoint,
  isValidSubscriptionKeys,
  sendWebPush,
  type PushSubscriptionKeys,
  type VapidKeys,
} from './webPush';

/** 每個帳號最多保留幾台裝置的訂閱（超過時刪掉最久沒更新的） */
export const MAX_SUBSCRIPTIONS_PER_USER = 10;
/** 連續失敗這麼多次（推播服務沒有明確說訂閱已失效）也刪掉 */
const MAX_CONSECUTIVE_FAILURES = 20;

export interface PushSubscriptionRow {
  endpoint: string;
  user_id: string;
  p256dh: string;
  auth: string;
  daily_reminder: number;
  reminder_hour: number;
  budget_alert: number;
  last_daily_on: string | null;
  budget_month: string | null;
  budget_level: number;
  failure_count: number;
}

export function rowToPrefs(row: Pick<PushSubscriptionRow, 'daily_reminder' | 'reminder_hour' | 'budget_alert'>): PushPrefs {
  return normalizePushPrefs({
    dailyReminder: Number(row.daily_reminder) === 1,
    reminderHour: Number(row.reminder_hour),
    budgetAlert: Number(row.budget_alert) === 1,
  });
}

/** 檢查瀏覽器送來的 PushSubscription.toJSON()；不合格時丟出給使用者看的錯誤 */
export function parseSubscriptionInput(raw: unknown): PushSubscriptionKeys {
  const r = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const keys = r.keys && typeof r.keys === 'object' ? (r.keys as Record<string, unknown>) : {};
  const endpoint = typeof r.endpoint === 'string' ? r.endpoint : '';
  const p256dh = typeof keys.p256dh === 'string' ? keys.p256dh : '';
  const auth = typeof keys.auth === 'string' ? keys.auth : '';
  if (!isAllowedPushEndpoint(endpoint)) throw new Error('推播訂閱的網址格式不正確。');
  if (!isValidSubscriptionKeys(p256dh, auth)) throw new Error('推播訂閱的金鑰格式不正確。');
  return { endpoint, p256dh, auth };
}

export async function upsertPushSubscription(
  db: D1Database,
  userId: string,
  sub: PushSubscriptionKeys,
  prefs: PushPrefs,
  userAgent: string,
  now = new Date()
): Promise<void> {
  const nowIso = now.toISOString();
  // the same browser may have been subscribed under another account before: the endpoint moves to this one
  await db
    .prepare(
      `INSERT INTO push_subscriptions
         (endpoint, user_id, p256dh, auth, user_agent, daily_reminder, reminder_hour, budget_alert, failure_count, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)
       ON CONFLICT(endpoint) DO UPDATE SET
         user_id = excluded.user_id,
         p256dh = excluded.p256dh,
         auth = excluded.auth,
         user_agent = excluded.user_agent,
         daily_reminder = excluded.daily_reminder,
         reminder_hour = excluded.reminder_hour,
         budget_alert = excluded.budget_alert,
         failure_count = 0,
         updated_at = excluded.updated_at`
    )
    .bind(
      sub.endpoint,
      userId,
      sub.p256dh,
      sub.auth,
      userAgent.slice(0, 200),
      prefs.dailyReminder ? 1 : 0,
      prefs.reminderHour,
      prefs.budgetAlert ? 1 : 0,
      nowIso,
      nowIso
    )
    .run();
  await db
    .prepare(
      `DELETE FROM push_subscriptions WHERE user_id = ? AND endpoint NOT IN (
         SELECT endpoint FROM push_subscriptions WHERE user_id = ? ORDER BY updated_at DESC LIMIT ?)`
    )
    .bind(userId, userId, MAX_SUBSCRIPTIONS_PER_USER)
    .run();
}

export async function getPushSubscription(db: D1Database, userId: string, endpoint: string): Promise<PushSubscriptionRow | null> {
  return db
    .prepare('SELECT * FROM push_subscriptions WHERE user_id = ? AND endpoint = ?')
    .bind(userId, endpoint)
    .first<PushSubscriptionRow>();
}

export async function updatePushPrefs(db: D1Database, userId: string, endpoint: string, prefs: PushPrefs): Promise<boolean> {
  const res = await db
    .prepare(
      `UPDATE push_subscriptions SET daily_reminder = ?, reminder_hour = ?, budget_alert = ?, updated_at = ?
       WHERE user_id = ? AND endpoint = ?`
    )
    .bind(prefs.dailyReminder ? 1 : 0, prefs.reminderHour, prefs.budgetAlert ? 1 : 0, new Date().toISOString(), userId, endpoint)
    .run();
  return Number(res.meta?.changes ?? 0) > 0;
}

export async function deletePushSubscription(db: D1Database, userId: string, endpoint: string): Promise<void> {
  await db.prepare('DELETE FROM push_subscriptions WHERE user_id = ? AND endpoint = ?').bind(userId, endpoint).run();
}

/** 送一則通知，並依結果更新或刪除訂閱 */
export async function deliverPush(
  db: D1Database,
  sub: Pick<PushSubscriptionRow, 'endpoint' | 'p256dh' | 'auth' | 'failure_count'>,
  payload: PushPayload,
  keys: VapidKeys,
  fetchImpl: typeof fetch = fetch,
  ttl = 6 * 60 * 60
): Promise<boolean> {
  const res = await sendWebPush(
    { endpoint: sub.endpoint, p256dh: sub.p256dh, auth: sub.auth },
    payload,
    keys,
    { ttl, topic: payload.tag.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 32) || undefined },
    fetchImpl
  );
  if (res.ok) {
    if (Number(sub.failure_count) > 0) {
      await db.prepare('UPDATE push_subscriptions SET failure_count = 0 WHERE endpoint = ?').bind(sub.endpoint).run();
    }
    return true;
  }
  console.warn('[push] send failed:', res.status, res.detail);
  if (res.gone || Number(sub.failure_count) + 1 >= MAX_CONSECUTIVE_FAILURES) {
    await db.prepare('DELETE FROM push_subscriptions WHERE endpoint = ?').bind(sub.endpoint).run();
  } else {
    await db
      .prepare('UPDATE push_subscriptions SET failure_count = failure_count + 1 WHERE endpoint = ?')
      .bind(sub.endpoint)
      .run();
  }
  return false;
}

/** 今天（本地時區）有沒有手動記過帳：日期是今天、或今天才新增的紀錄都算；自動入帳不算 */
export async function hasManualEntryToday(db: D1Database, userId: string, todayYmd: string, dayStartIso: string): Promise<boolean> {
  const where = `deleted_at IS NULL AND source != '自動入帳' AND (date = ? OR created_at >= ?)`;
  try {
    // v2.0.0 (0025): entries a member writes into someone else's shared ledger carry updated_by
    const row = await db
      .prepare(`SELECT 1 AS hit FROM cashflow_logs WHERE (user_id = ? OR updated_by = ?) AND ${where} LIMIT 1`)
      .bind(userId, userId, todayYmd, dayStartIso)
      .first<{ hit: number }>();
    return Boolean(row);
  } catch {
    const row = await db
      .prepare(`SELECT 1 AS hit FROM cashflow_logs WHERE user_id = ? AND ${where} LIMIT 1`)
      .bind(userId, todayYmd, dayStartIso)
      .first<{ hit: number }>();
    return Boolean(row);
  }
}

/** 個人主帳本這個月的預算使用率（%），算法同首頁「還可以花」；沒有預算時回傳 null */
export async function computeMonthlyBudgetUsagePct(db: D1Database, userId: string, yearMonth: string): Promise<number | null> {
  const settings = await ensureAppSettings(db, userId);
  const budget = Number(settings.monthlyDailyBudget || 0);
  if (!(budget > 0)) return null;
  const logRows = await db
    .prepare('SELECT * FROM cashflow_logs WHERE user_id = ? AND year_month = ? AND ledger_id = ? AND deleted_at IS NULL')
    .bind(userId, yearMonth, DEFAULT_LEDGER_ID)
    .all<Record<string, unknown>>();
  const sinkingRows = await db
    .prepare('SELECT * FROM sinking_fund_items WHERE user_id = ? AND deleted_at IS NULL')
    .bind(userId)
    .all<Record<string, unknown>>();
  const logs = (logRows.results || []).map(mapCashFlowRow);
  const sinking = (sinkingRows.results || []).map(mapSinkingRow);
  const monthly = aggregatePeriodMetrics(logs, computeSinkingReserveForMonth(sinking, yearMonth), true, sinking);
  return (computeBudgetUsage(monthly, settings.budgetScope).spent / budget) * 100;
}

export interface PushRunSummary {
  hour: number;
  subscriptions: number;
  dailySent: number;
  dailySkipped: number;
  budgetSent: number;
  failed: number;
  stoppedEarly: boolean;
  d1Queries: number;
}

/**
 * 每小時的推播排程。依「使用者」分組，每個人只查一次今天有沒有記帳、算一次預算。
 * 每次呼叫的 D1 查詢與對外請求有上限（Workers 免費方案各 50），超過就停，剩下的下一小時再處理
 * （每日提醒只在設定的那個整點送，錯過就不補送）。
 */
export async function runPushNotifications(
  rawDb: D1Database,
  keys: VapidKeys,
  now: Date,
  options: { fetchImpl?: typeof fetch; timeZone?: string; d1QueryBudget?: number; subrequestBudget?: number } = {}
): Promise<PushRunSummary> {
  const timeZone = options.timeZone?.trim() || APP_TIMEZONE;
  const counter = countD1Queries(rawDb);
  const db = counter.db;
  const d1Budget = Math.max(10, Math.floor(options.d1QueryBudget ?? 50));
  const sendBudget = Math.max(1, Math.floor(options.subrequestBudget ?? 50));
  let sends = 0;
  const canQuery = (need: number) => counter.used() + need + 2 <= d1Budget;
  const canSend = () => sends < sendBudget;
  const fetchImpl = options.fetchImpl ?? fetch;

  const hour = hourInTimeZone(now, timeZone);
  const today = getDatePartsInTimeZone(now, timeZone);
  const dayStartIso = startOfLocalDayUtc(now, timeZone).toISOString();
  const budgetHour = isBudgetAlertHour(hour);
  const summary: PushRunSummary = {
    hour,
    subscriptions: 0,
    dailySent: 0,
    dailySkipped: 0,
    budgetSent: 0,
    failed: 0,
    stoppedEarly: false,
    d1Queries: 0,
  };

  const rows = await db
    .prepare(
      `SELECT s.* FROM push_subscriptions s JOIN users u ON u.id = s.user_id AND u.is_active = 1
       WHERE (s.daily_reminder = 1 AND s.reminder_hour = ? AND (s.last_daily_on IS NULL OR s.last_daily_on != ?))
          OR (? = 1 AND s.budget_alert = 1)
       ORDER BY s.user_id`
    )
    .bind(hour, today.ymd, budgetHour ? 1 : 0)
    .all<PushSubscriptionRow>();
  const subs = rows.results || [];
  summary.subscriptions = subs.length;

  const byUser = new Map<string, PushSubscriptionRow[]>();
  for (const s of subs) {
    const list = byUser.get(s.user_id) || [];
    list.push(s);
    byUser.set(s.user_id, list);
  }

  outer: for (const [userId, list] of byUser) {
    // ---- daily reminder
    const dailyDue = list.filter((s) => Number(s.daily_reminder) === 1 && Number(s.reminder_hour) === hour && s.last_daily_on !== today.ymd);
    if (dailyDue.length) {
      if (!canQuery(1 + dailyDue.length * 2)) {
        summary.stoppedEarly = true;
        break;
      }
      const logged = await hasManualEntryToday(db, userId, today.ymd, dayStartIso);
      for (const s of dailyDue) {
        if (!logged) {
          if (!canSend()) {
            summary.stoppedEarly = true;
            break outer;
          }
          sends++;
          const ok = await deliverPush(db, s, dailyReminderPayload(today.ymd), keys, fetchImpl, 3 * 60 * 60);
          if (ok) summary.dailySent++;
          else summary.failed++;
        } else {
          summary.dailySkipped++;
        }
        // mark the day as handled either way, so a later run the same day does not ask again
        await db.prepare('UPDATE push_subscriptions SET last_daily_on = ? WHERE endpoint = ?').bind(today.ymd, s.endpoint).run();
      }
    }

    // ---- budget alert
    if (!budgetHour) continue;
    const budgetSubs = list.filter((s) => Number(s.budget_alert) === 1);
    if (!budgetSubs.length) continue;
    if (!canQuery(4 + budgetSubs.length * 2)) {
      summary.stoppedEarly = true;
      break;
    }
    let pct: number | null = null;
    try {
      pct = await computeMonthlyBudgetUsagePct(db, userId, today.yearMonth);
    } catch (err) {
      console.error('[push] budget calculation failed:', userId, err);
      continue;
    }
    const level = budgetAlertLevel(pct);
    if (level === 0) continue;
    for (const s of budgetSubs) {
      if (!shouldSendBudgetAlert(level, today.yearMonth, { month: s.budget_month, level: Number(s.budget_level) })) continue;
      if (!canSend()) {
        summary.stoppedEarly = true;
        break outer;
      }
      sends++;
      const ok = await deliverPush(db, s, budgetAlertPayload(level, today.month), keys, fetchImpl);
      if (ok) {
        summary.budgetSent++;
        await db
          .prepare('UPDATE push_subscriptions SET budget_month = ?, budget_level = ? WHERE endpoint = ?')
          .bind(today.yearMonth, level, s.endpoint)
          .run();
      } else {
        summary.failed++;
      }
    }
  }

  summary.d1Queries = counter.used();
  return summary;
}
