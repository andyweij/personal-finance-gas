/**
 * v2.13.0: 推播訂閱的儲存與每小時的通知排程（每日記帳提醒、預算提醒）。
 * 規則（偏好設定、門檻、文字）在 shared/pushNotifications.ts；加密與傳送在 worker/webPush.ts。
 */
import { buildUpcomingObligations } from '../shared/cashflowForecast';
import { buildRecordedPremiumIndex } from '../shared/insurance';
import { computeBudgetUsage } from '../shared/budget';
import {
  aggregatePeriodMetrics, computeAssetEffectiveShares, computeSinkingReserveForMonth, getEffectiveLedgerId, isStockAsset,
} from '../shared/calculations';
import { APP_TIMEZONE, CASHFLOW_TYPES, DEFAULT_LEDGER_ID, DEFAULT_MONTHLY_DAILY_BUDGET, DEFAULT_USD_TWD_RATE } from '../shared/constants';
import { addDaysYmd, getDatePartsInTimeZone } from '../shared/dates';
import {
  budgetAlertLevel,
  budgetAlertPayload,
  collectBillAlerts,
  collectExDividendAlerts,
  collectInsurancePremiumAlerts,
  collectSubscriptionTrialAlerts,
  collectTimeDepositAlerts,
  dailyReminderPayload,
  hourInTimeZone,
  isBudgetAlertHour,
  isBillAlertHour,
  normalizePushPrefs,
  readBillAlertHistory,
  recordBillAlert,
  shouldSendBudgetAlert,
  startOfLocalDayUtc,
  type PushPayload,
  type PushPrefs,
} from '../shared/pushNotifications';
import { countD1Queries } from './d1Budget';
import { taiwanStockCode } from '../shared/dividendSchedule';
import {
  mapAppSettingsRow, mapAssetRow, mapCashFlowRow, mapInstallmentPlanRow, mapRecurringRow,
  mapSavingsAdjustmentRow, mapSinkingRow, mapStockTransactionRow,
} from './sync';
import {
  base64UrlEncode,
  isAllowedPushEndpoint,
  isValidSubscriptionKeys,
  sendWebPush,
  type PushSendResult,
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
  bill_alert?: number;
  sent_alerts_json?: string;
  last_daily_on: string | null;
  budget_month: string | null;
  budget_level: number;
  failure_count: number;
}

export function rowToPrefs(row: Pick<PushSubscriptionRow, 'daily_reminder' | 'reminder_hour' | 'budget_alert' | 'bill_alert'>): PushPrefs {
  return normalizePushPrefs({
    dailyReminder: Number(row.daily_reminder) === 1,
    reminderHour: Number(row.reminder_hour),
    budgetAlert: Number(row.budget_alert) === 1,
    billAlert: Number(row.bill_alert) === 1,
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
): Promise<PushPrefs> {
  const nowIso = now.toISOString();
  // the same browser may have been subscribed under another account before: the endpoint moves to this one
  const row = await db
    .prepare(
      `INSERT INTO push_subscriptions
         (endpoint, user_id, p256dh, auth, user_agent, daily_reminder, reminder_hour, budget_alert, bill_alert, failure_count, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)
       ON CONFLICT(endpoint) DO UPDATE SET
         user_id = excluded.user_id,
         p256dh = excluded.p256dh,
         auth = excluded.auth,
         user_agent = excluded.user_agent,
         daily_reminder = CASE WHEN push_subscriptions.user_id = excluded.user_id THEN push_subscriptions.daily_reminder ELSE excluded.daily_reminder END,
         reminder_hour = CASE WHEN push_subscriptions.user_id = excluded.user_id THEN push_subscriptions.reminder_hour ELSE excluded.reminder_hour END,
         budget_alert = CASE WHEN push_subscriptions.user_id = excluded.user_id THEN push_subscriptions.budget_alert ELSE excluded.budget_alert END,
         bill_alert = CASE WHEN push_subscriptions.user_id = excluded.user_id THEN push_subscriptions.bill_alert ELSE excluded.bill_alert END,
         last_daily_on = CASE WHEN push_subscriptions.user_id = excluded.user_id THEN push_subscriptions.last_daily_on END,
         budget_month = CASE WHEN push_subscriptions.user_id = excluded.user_id THEN push_subscriptions.budget_month END,
         budget_level = CASE WHEN push_subscriptions.user_id = excluded.user_id THEN push_subscriptions.budget_level ELSE 0 END,
         sent_alerts_json = CASE WHEN push_subscriptions.user_id = excluded.user_id THEN push_subscriptions.sent_alerts_json ELSE '{}' END,
         failure_count = 0,
         updated_at = excluded.updated_at
       RETURNING *`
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
      prefs.billAlert ? 1 : 0,
      nowIso,
      nowIso
    )
    .first<PushSubscriptionRow>();
  if (!row) throw new Error('無法儲存推播訂閱。');
  await db
    .prepare(
      `DELETE FROM push_subscriptions WHERE user_id = ? AND endpoint NOT IN (
         SELECT endpoint FROM push_subscriptions WHERE user_id = ? ORDER BY updated_at DESC LIMIT ?)`
    )
    .bind(userId, userId, MAX_SUBSCRIPTIONS_PER_USER)
    .run();
  return rowToPrefs(row);
}

export async function getPushSubscription(db: D1Database, userId: string, endpoint: string): Promise<PushSubscriptionRow | null> {
  return db
    .prepare('SELECT * FROM push_subscriptions WHERE user_id = ? AND endpoint = ?')
    .bind(userId, endpoint)
    .first<PushSubscriptionRow>();
}

export async function updatePushPrefs(
  db: D1Database, userId: string, endpoint: string, prefs: Omit<PushPrefs, 'billAlert'> & { billAlert?: boolean }
): Promise<PushPrefs | null> {
  const row = await db
    .prepare(
      `UPDATE push_subscriptions SET daily_reminder = ?, reminder_hour = ?, budget_alert = ?,
         bill_alert = COALESCE(?, bill_alert), updated_at = ?
       WHERE user_id = ? AND endpoint = ? RETURNING *`
    )
    .bind(prefs.dailyReminder ? 1 : 0, prefs.reminderHour, prefs.budgetAlert ? 1 : 0,
      prefs.billAlert === undefined ? null : Number(prefs.billAlert), new Date().toISOString(), userId, endpoint)
    .first<PushSubscriptionRow>();
  return row ? rowToPrefs(row) : null;
}

export async function deletePushSubscription(db: D1Database, userId: string, endpoint: string): Promise<void> {
  await db.prepare('DELETE FROM push_subscriptions WHERE user_id = ? AND endpoint = ?').bind(userId, endpoint).run();
}

const DAY_ENTRY_FILTER = "deleted_at IS NULL AND source != '自動入帳' AND (date = ? OR created_at >= ?)";

async function postPush(
  sub: Pick<PushSubscriptionRow, 'endpoint' | 'p256dh' | 'auth'>,
  payload: PushPayload, keys: VapidKeys, fetchImpl: typeof fetch, ttl?: number
) {
  let topic = payload.tag;
  if (!/^[A-Za-z0-9_-]{1,32}$/.test(topic)) {
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(topic));
    topic = base64UrlEncode(new Uint8Array(digest).slice(0, 24));
  }
  let result: PushSendResult;
  try {
    result = await sendWebPush(sub, payload, keys, { ttl, topic }, fetchImpl);
  } catch (error) {
    result = { ok: false, status: 0, gone: false, detail: error instanceof Error ? error.message : String(error) };
  }
  if (!result.ok) logPushFailure(sub.endpoint, payload.tag, result);
  return result;
}

/** Push-service host only: the endpoint path is the device's capability token and must not reach the logs. */
function pushServiceHost(endpoint: string): string {
  try {
    return new URL(endpoint).host;
  } catch {
    return 'invalid-endpoint';
  }
}

/**
 * Short failure code for logs and the test-notification toast, e.g. "403 BadJwtToken".
 * Apple and Mozilla answer with JSON ({"reason": ...} / {"errno": ..., "message": ...}); other bodies are not shown.
 */
export function describePushFailure(result: Extract<PushSendResult, { ok: false }>): string {
  let reason = '';
  try {
    const body = JSON.parse(result.detail) as { reason?: unknown; message?: unknown };
    const raw = typeof body.reason === 'string' ? body.reason : typeof body.message === 'string' ? body.message : '';
    reason = raw.replace(/[^\w .:-]/g, '').trim().slice(0, 60);
  } catch {
    // not JSON
  }
  const code = result.status > 0 ? String(result.status) : 'network';
  return reason ? `${code} ${reason}` : code;
}

function logPushFailure(endpoint: string, tag: string, result: Extract<PushSendResult, { ok: false }>) {
  console.warn('[push] send failed:', {
    host: pushServiceHost(endpoint),
    tag,
    status: result.status,
    gone: result.gone,
    reason: describePushFailure(result),
    detail: result.detail.slice(0, 200),
  });
}

/** 測試通知也沿用訂閱的失敗清理規則。 */
export async function deliverPush(
  db: D1Database,
  sub: Pick<PushSubscriptionRow, 'endpoint' | 'p256dh' | 'auth' | 'failure_count' | 'user_id'>,
  payload: PushPayload, keys: VapidKeys, fetchImpl: typeof fetch = fetch, ttl?: number
): Promise<PushSendResult> {
  const result = await postPush(sub, payload, keys, fetchImpl, ttl);
  if (result.ok) {
    if (Number(sub.failure_count) > 0) {
      await db.prepare('UPDATE push_subscriptions SET failure_count = 0 WHERE user_id = ? AND endpoint = ?')
        .bind(sub.user_id, sub.endpoint).run();
    }
  } else if (result.gone || Number(sub.failure_count) + 1 >= MAX_CONSECUTIVE_FAILURES) {
    await deletePushSubscription(db, sub.user_id, sub.endpoint);
  } else {
    await db.prepare('UPDATE push_subscriptions SET failure_count = failure_count + 1 WHERE user_id = ? AND endpoint = ?')
      .bind(sub.user_id, sub.endpoint).run();
  }
  return result;
}

async function readReminderData(
  db: D1Database, userId: string, today: { ymd: string; yearMonth: string }, dayStartIso: string, billDate: string,
  daily: boolean, budget: boolean, bills: boolean, exDates: ExDateRow[] = []
) {
  // Card debt can include older unpaid purchases and payments. Keep every entry since each card's balance anchor.
  const cardLinked = (accountExpr: string, dateExpr: string) => `EXISTS (
    SELECT 1 FROM asset_items a WHERE a.user_id = ? AND a.id = ${accountExpr}
      AND a.is_credit_card = 1 AND a.deleted_at IS NULL AND (${dateExpr} >= a.balance_anchor_date OR a.balance_anchor_date IS NULL)
  )`;
  // Pkg J2: 明天有除息的公告時才讀持股與交易（同一個 batch，+0 個 D1 查詢）；沒有公告時兩條都回傳空結果
  const withExDates = Number(bills && exDates.length > 0);
  const [settingsRows, cashflowRows, sinkingRows, assetRows, recurringRows, installmentRows, adjustmentRows, dailyRows, stockRows, stockTxRows] =
    await db.batch<Record<string, unknown>>([
      db.prepare('SELECT * FROM app_settings WHERE user_id = ? AND ?').bind(userId, Number(budget || bills)),
      db.prepare(`SELECT c.* FROM cashflow_logs c WHERE c.user_id = ? AND c.deleted_at IS NULL AND (
        (? AND c.ledger_id = ? AND c.year_month = ?) OR
        (? AND (c.ledger_id = ? AND c.type = ? OR ${cardLinked('c.linked_account_id', 'c.date')}))
      )`).bind(userId, Number(budget), DEFAULT_LEDGER_ID, today.yearMonth,
        Number(bills), DEFAULT_LEDGER_ID, CASHFLOW_TYPES.TAX_LARGE, userId),
      db.prepare('SELECT * FROM sinking_fund_items WHERE user_id = ? AND deleted_at IS NULL AND ?')
        .bind(userId, Number(budget || bills)),
      // v2.34.0: 現金類資產也要讀（定存到期提醒）。不直接寫 td_start_date 條件，0035 尚未套用時查詢才不會失敗。
      db.prepare(`SELECT * FROM asset_items WHERE user_id = ? AND deleted_at IS NULL AND ? AND (is_linked_savings = 1 OR is_credit_card = 1
        OR (major_type = '資產' AND unit_price = 1 AND COALESCE(ticker, '') = '' AND COALESCE(is_watchlist, 0) = 0))`)
        .bind(userId, Number(bills)),
      // v2.41.0: 一次讀全部啟用中固定收支（+0 查詢，且不把 trial_end_date 寫入 WHERE 以相容尚未套用 0036 的資料庫）
      db.prepare("SELECT * FROM recurring_items WHERE user_id = ? AND deleted_at IS NULL AND status = '啟用' AND ?")
        .bind(userId, Number(bills)),
      db.prepare("SELECT * FROM installment_plans WHERE user_id = ? AND deleted_at IS NULL AND status = 'active' AND ?")
        .bind(userId, Number(bills)),
      db.prepare(`SELECT s.* FROM savings_adjustments s WHERE s.user_id = ? AND s.deleted_at IS NULL AND ?
        AND ${cardLinked('s.account_id', 's.date')}`).bind(userId, Number(bills), userId),
      db.prepare(`SELECT 1 AS hit FROM cashflow_logs WHERE ? AND (user_id = ? OR updated_by = ?) AND ${DAY_ENTRY_FILTER} LIMIT 1`)
        .bind(Number(daily), userId, userId, today.ymd, dayStartIso),
      db.prepare(`SELECT * FROM asset_items WHERE user_id = ? AND deleted_at IS NULL AND ? AND major_type = '資產'
        AND COALESCE(is_watchlist, 0) = 0 AND COALESCE(ticker, '') != ''`).bind(userId, withExDates),
      db.prepare('SELECT * FROM stock_transactions WHERE user_id = ? AND deleted_at IS NULL AND ?').bind(userId, withExDates),
    ]);
  const settings = mapAppSettingsRow(settingsRows.results[0] ?? {
    monthly_daily_budget: DEFAULT_MONTHLY_DAILY_BUDGET, usd_twd_rate: DEFAULT_USD_TWD_RATE,
  });
  const cashflowLogs = cashflowRows.results.map(mapCashFlowRow);
  const sinkingItems = sinkingRows.results.map(mapSinkingRow);
  let level = budgetAlertLevel(null);
  if (budget && settings.monthlyDailyBudget > 0) {
    const logs = cashflowLogs.filter((log) => log.yearMonth === today.yearMonth && getEffectiveLedgerId(log) === DEFAULT_LEDGER_ID);
    const monthly = aggregatePeriodMetrics(logs, computeSinkingReserveForMonth(sinkingItems, today.yearMonth), true, sinkingItems);
    level = budgetAlertLevel(computeBudgetUsage(monthly, settings.budgetScope).spent / settings.monthlyDailyBudget * 100);
  }

  const assetItems = assetRows.results.map(mapAssetRow);
  const recurringItems = recurringRows.results.map(mapRecurringRow);
  const annualRecurringItems = recurringItems.filter((r) => r.cycle === '年繳');
  const installmentPlans = installmentRows.results.map(mapInstallmentPlanRow);
  const savingsAdjustments = adjustmentRows.results.map(mapSavingsAdjustmentRow);
  const ledgerIds = new Set([DEFAULT_LEDGER_ID, ...[...assetItems, ...annualRecurringItems].map(getEffectiveLedgerId)]);
  const obligations = bills ? [...ledgerIds].flatMap((ledgerId) => buildUpcomingObligations({
    ledgerId, purpose: 'billAlerts', assetItems, cashflowLogs, recurringItems: annualRecurringItems, installmentPlans, savingsAdjustments, sinkingItems, settings,
  }, billDate, 7)) : [];
  const alerts = bills
    ? [
        ...collectBillAlerts(obligations, billDate),
        ...collectTimeDepositAlerts(assetItems, billDate),
        ...collectSubscriptionTrialAlerts(recurringItems, billDate),
        ...collectExDividendAlerts(exDividendHoldings(stockRows.results, stockTxRows.results, exDates), billDate),
        // Pkg F: 保單已在 app_settings 讀取結果裡（+0 D1 查詢）
        ...collectInsurancePremiumAlerts(settings.insurancePolicies || [], billDate, new Set(buildRecordedPremiumIndex(cashflowLogs).keys())),
      ]
    : [];
  return { logged: dailyRows.results.length > 0, level, alerts };
}

interface ExDateRow {
  code: string;
  ex_date: string;
  cash_per_share: number | null;
}

/** 使用者持有、且有除息公告的台股（上市、上櫃代號不重複，用代號比對即可）。 */
function exDividendHoldings(
  assetRows: Array<Record<string, unknown>>, txRows: Array<Record<string, unknown>>, exDates: ExDateRow[]
) {
  if (!exDates.length || !assetRows.length) return [];
  const assets = assetRows.map(mapAssetRow).filter(isStockAsset);
  const transactions = txRows.map(mapStockTransactionRow);
  const byCode = new Map<string, { name: string; shares: number }>();
  for (const asset of assets) {
    const code = taiwanStockCode(asset.ticker, { subCategory: asset.subCategory, currency: asset.currency });
    if (!code) continue;
    const entry = byCode.get(code) || { name: asset.itemName, shares: 0 };
    entry.shares += computeAssetEffectiveShares(asset, transactions);
    byCode.set(code, entry);
  }
  return exDates.flatMap((row) => {
    const held = byCode.get(row.code);
    return held ? [{ code: row.code, name: held.name, shares: held.shares, exDate: row.ex_date, cashPerShare: row.cash_per_share }] : [];
  });
}

/** 明天除息的全市場公告。整次排程只查一次（+1 個 D1 查詢）；資料表尚未建立或查詢失敗時視為沒有公告。 */
async function readTomorrowExDates(db: D1Database, billDate: string): Promise<ExDateRow[]> {
  try {
    const res = await db.prepare('SELECT code, ex_date, cash_per_share FROM dividend_schedule WHERE ex_date = ?')
      .bind(addDaysYmd(billDate, 1)).all<ExDateRow>();
    return res.results || [];
  } catch (error) {
    if (!(error instanceof Error && /no such table.*dividend_schedule/i.test(error.message))) {
      console.error('[push] dividend schedule read failed:', error);
    }
    return [];
  }
}

export interface PushRunSummary {
  hour: number;
  subscriptions: number;
  dailySent: number;
  dailySkipped: number;
  budgetSent: number;
  billSent: number;
  failed: number;
  stoppedEarly: boolean;
  d1Queries: number;
}

function eligibleSubscriptions(db: D1Database, hour: number, today: string, budget: boolean, bills: boolean) {
  return db.prepare(
    `SELECT s.* FROM push_subscriptions s JOIN users u ON u.id = s.user_id AND u.is_active = 1
     WHERE (s.daily_reminder = 1 AND s.reminder_hour = ? AND (s.last_daily_on IS NULL OR s.last_daily_on != ?))
        OR (? = 1 AND s.budget_alert = 1)
        ${bills ? 'OR (? = 1 AND s.bill_alert = 1)' : ''}
     ORDER BY s.user_id, s.endpoint`
  ).bind(hour, today, Number(budget), ...(bills ? [1] : [])).all<PushSubscriptionRow>();
}

export function isMissingBillAlertSchema(error: unknown): boolean {
  return error instanceof Error && /(?:no such column|has no column named).*bill_alert/i.test(error.message);
}

export async function runPushNotifications(
  rawDb: D1Database, keys: VapidKeys, now: Date,
  options: { fetchImpl?: typeof fetch; timeZone?: string; d1QueryBudget?: number; subrequestBudget?: number } = {}
): Promise<PushRunSummary> {
  const timeZone = options.timeZone?.trim() || APP_TIMEZONE;
  const counter = countD1Queries(rawDb);
  const db = counter.db;
  const limit = (value = 50) => Math.min(50, Math.max(1, Math.floor(value)));
  const d1Budget = limit(options.d1QueryBudget);
  const sendBudget = limit(options.subrequestBudget);
  const fetchImpl = options.fetchImpl ?? fetch;
  const hour = hourInTimeZone(now, timeZone);
  const today = getDatePartsInTimeZone(now, timeZone);
  const dayStartIso = startOfLocalDayUtc(now, timeZone).toISOString();
  const budgetHour = isBudgetAlertHour(hour);
  const billDate = getDatePartsInTimeZone(now, APP_TIMEZONE).ymd;
  let billHour = isBillAlertHour(hourInTimeZone(now, APP_TIMEZONE));
  let sends = 0;
  const summary: PushRunSummary = {
    hour, subscriptions: 0, dailySent: 0, dailySkipped: 0, budgetSent: 0, billSent: 0,
    failed: 0, stoppedEarly: false, d1Queries: 0,
  };
  let rows;
  try {
    rows = await eligibleSubscriptions(db, hour, today.ymd, budgetHour, billHour);
  } catch (error) {
    if (!billHour || !isMissingBillAlertSchema(error)) throw error;
    // A Worker may briefly run against the previous schema during rollout.
    billHour = false;
    if (counter.used() >= d1Budget) return { ...summary, stoppedEarly: true, d1Queries: counter.used() };
    rows = await eligibleSubscriptions(db, hour, today.ymd, budgetHour, false);
  }
  summary.subscriptions = rows.results.length;
  // 除息提醒：+1 個 D1 查詢（每次執行），每位使用者 +0（持股與交易放進原本的 batch）。預算不夠時略過這個提醒。
  const exDates = billHour && rows.results.some((sub) => sub.bill_alert) && counter.used() + 2 <= d1Budget
    ? await readTomorrowExDates(db, billDate) : [];
  const byUser = new Map<string, PushSubscriptionRow[]>();
  for (const sub of rows.results) {
    const list = byUser.get(sub.user_id) || [];
    list.push(sub);
    byUser.set(sub.user_id, list);
  }

  for (const [userId, list] of byUser) {
    const devices = list.map((sub) => ({
      sub,
      daily: Boolean(sub.daily_reminder && sub.reminder_hour === hour && sub.last_daily_on !== today.ymd),
      budget: Boolean(budgetHour && sub.budget_alert && !(sub.budget_month === today.yearMonth && sub.budget_level >= 100)),
      bills: Boolean(billHour && sub.bill_alert),
    })).filter(({ daily, budget, bills }) => daily || budget || bills);
    if (!devices.length) continue;
    if (counter.used() + 1 + devices.length > d1Budget || sends >= sendBudget) {
      summary.stoppedEarly = true;
      break;
    }

    let data: Awaited<ReturnType<typeof readReminderData>>;
    try {
      data = await readReminderData(db, userId, today, dayStartIso, billDate,
        devices.some((d) => d.daily), devices.some((d) => d.budget), devices.some((d) => d.bills), exDates);
    } catch (error) {
      console.error('[push] reminder data read failed:', userId, error);
      continue;
    }
    for (const { sub, daily, budget, bills } of devices) {
      let history = readBillAlertHistory(sub.sent_alerts_json, billDate);
      const billQueue = bills ? data.alerts.filter(({ key }) => !history.has(key)) : [];
      const queue = [
        ...(daily && !data.logged ? [{ kind: 'daily' as const, payload: dailyReminderPayload(today.ymd), key: '' }] : []),
        ...(budget && data.level && shouldSendBudgetAlert(data.level, today.yearMonth, { month: sub.budget_month, level: sub.budget_level })
          ? [{ kind: 'budget' as const, payload: budgetAlertPayload(data.level, today.month), key: '' }] : []),
        ...billQueue.map((alert) => ({ ...alert, kind: 'bill' as const })),
      ];
      let lastDaily = sub.last_daily_on;
      let budgetMonth = sub.budget_month;
      let budgetLevel = sub.budget_level;
      let failures = Number(sub.failure_count);
      let remove = false;
      let changed = false;
      if (daily && data.logged) {
        lastDaily = today.ymd;
        summary.dailySkipped++;
        changed = true;
      }
      for (const alert of queue) {
        if (sends >= sendBudget) {
          summary.stoppedEarly = true;
          break;
        }
        const nextHistory = alert.kind === 'bill' ? recordBillAlert(history, alert.key, billDate) : history;
        if (!nextHistory) continue;
        sends++;
        const result = await postPush(sub, alert.payload, keys, fetchImpl, alert.kind === 'bill' ? 3600 : alert.kind === 'daily' ? 10800 : undefined);
        changed = true;
        if (alert.kind === 'daily') lastDaily = today.ymd;
        if (!result.ok) {
          summary.failed++;
          failures++;
          remove = Boolean(result.gone || failures >= MAX_CONSECUTIVE_FAILURES);
          // Retry later without sending multiple messages to this failing endpoint in one run.
          break;
        }
        failures = 0;
        if (alert.kind === 'daily') summary.dailySent++;
        if (alert.kind === 'budget') {
          budgetMonth = today.yearMonth;
          budgetLevel = data.level;
          summary.budgetSent++;
        }
        if (alert.kind === 'bill') {
          history = nextHistory;
          summary.billSent++;
        }
      }

      if (remove) await deletePushSubscription(db, userId, sub.endpoint);
      else if (changed) {
        const withHistory = sub.sent_alerts_json !== undefined;
        await db.prepare(`UPDATE push_subscriptions SET last_daily_on = ?, budget_month = ?, budget_level = ?, failure_count = ?
           ${withHistory ? ', sent_alerts_json = ?' : ''} WHERE user_id = ? AND endpoint = ?`)
          .bind(lastDaily, budgetMonth, budgetLevel, failures,
            ...(withHistory ? [JSON.stringify(Object.fromEntries(history))] : []), userId, sub.endpoint)
          .run();
      }
      if (summary.stoppedEarly) break;
    }
    if (summary.stoppedEarly) break;
  }

  summary.d1Queries = counter.used();
  return summary;
}
