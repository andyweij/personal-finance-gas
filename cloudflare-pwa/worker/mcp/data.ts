/**
 * Pkg N (docs/SDD_mcp_server.md §5): read-only data loading for the MCP tools.
 *
 * Every loader issues ONE db.batch(), so the rows come from a single consistent snapshot and count as one D1 query.
 * Nothing here writes: exportFullSnapshot() is not used because it creates missing baseline rows.
 *
 * Correlated subqueries are forbidden in this file. One of them made a single call read about 7 million rows, more
 * than the whole account's daily allowance, with no visible change in the result (§5.2).
 */
import { ensureActiveLedgers } from '../../shared/calculations';
import { CASHFLOW_TYPES } from '../../shared/constants';
import type {
  AppSettings, AssetItem, CashFlowLog, InstallmentPlan, Ledger, RecurringItem, SavingsAdjustment, SinkingFundItem,
  StockTransaction,
} from '../../shared/types';
import {
  mapAppSettingsRow, mapAssetRow, mapCashFlowRow, mapInstallmentPlanRow, mapLedgerRow, mapRecurringRow,
  mapSavingsAdjustmentRow, mapSinkingRow, mapStockTransactionRow,
} from '../sync';
import type { McpScope } from './auth';

/** An error whose message is written for the user and may be returned to the AI client. */
export class McpToolError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'McpToolError';
  }
}

export interface McpToolContext {
  db: D1Database;
  /** Always taken from the verified token, never from tool arguments */
  userId: string;
  scopes: readonly McpScope[];
  /** YYYY-MM-DD in APP_TIMEZONE, fixed for the whole call (§5.4) */
  today: string;
  /** Rows D1 reports as read, accumulated for the daily limit (§4.5) */
  stats: { rowsRead: number };
}

export type Row = Record<string, unknown>;

/** Runs all statements in one batch and returns the rows by name. */
export async function readBatch<K extends string>(
  ctx: McpToolContext,
  statements: Record<K, D1PreparedStatement>
): Promise<Record<K, Row[]>> {
  const names = Object.keys(statements) as K[];
  const results = await ctx.db.batch<Row>(names.map((name) => statements[name]));
  const out = {} as Record<K, Row[]>;
  names.forEach((name, i) => {
    ctx.stats.rowsRead += Number(results[i]?.meta?.rows_read ?? 0);
    out[name] = results[i]?.results ?? [];
  });
  return out;
}

/* ==================== Columns (never SELECT *: §6.3 lists fields that must not even be read) ==================== */

const SETTINGS_COLS =
  'monthly_daily_budget, emergency_target_months, usd_twd_rate, enabled_currencies_json, fx_rates_json, ' +
  'budget_scope_json, category_budgets_json, custom_categories_json, updated_at, version';
const LEDGER_COLS =
  'id, name, include_in_net_worth, monthly_daily_budget, budget_scope_json, sort_order, created_at, updated_at';
const ASSET_COLS =
  'id, major_type, sub_category, liquidity, item_name, ticker, quantity_or_amount, currency, unit_price, ' +
  'previous_close, cost_basis, price_updated_at, is_linked_savings, balance_anchor_date, balance_anchor_at, ' +
  'is_default_savings, is_amortizing_loan, loan_annual_rate, loan_monthly_payment, loan_billing_day, is_credit_card, ' +
  'credit_billing_day, credit_due_day, stock_category, is_watchlist, ledger_id, exclude_from_net_worth, sort_order, created_at';
const ADJUSTMENT_COLS = 'id, account_id, date, amount, twd_amount, transfer_group_id, created_at';
const STOCK_TX_COLS = 'id, asset_id, date, tx_type, shares, total_amount, fee, linked_cashflow_id, created_at';
const SINKING_COLS =
  'id, item_name, category, total_amount, months, status, start_ym, repeat_yearly, fund_kind, sort_order, created_at';
const RECURRING_COLS =
  'id, item_name, category, type, amount, currency, cycle, billing_spec, post_day, trial_end_date, status, ' +
  'linked_account_id, ledger_id, sort_order, created_at';
const INSTALLMENT_COLS =
  'id, ledger_id, card_account_id, item_name, category, total_amount, total_installments, posted_installments, ' +
  'start_ym, post_day, currency, status, created_at';

/* ==================== Statements ==================== */

const liveRows = (ctx: McpToolContext, table: string, cols: string) =>
  ctx.db.prepare(`SELECT ${cols} FROM ${table} WHERE user_id = ?1 AND deleted_at IS NULL`).bind(ctx.userId);

/** Rows every tool needs: the change counter, whether the account has data, its own ledgers, and joined ledgers. */
export const commonStatements = (ctx: McpToolContext, opts: { insurance?: boolean } = {}) => ({
  state: ctx.db.prepare('SELECT change_seq FROM user_sync_state WHERE user_id = ?1').bind(ctx.userId),
  settings: ctx.db
    .prepare(
      `SELECT ${SETTINGS_COLS}${opts.insurance ? ', insurance_policies_json' : ''} FROM app_settings WHERE user_id = ?1`
    )
    .bind(ctx.userId),
  ledgers: liveRows(ctx, 'ledgers', LEDGER_COLS),
  // §5.5: ledgers shared by other people are not read; only their existence is checked, for the warning
  joined: ctx.db
    .prepare(
      `SELECT 1 AS n FROM ledger_members lm
       JOIN ledgers l ON l.user_id = lm.owner_user_id AND l.id = lm.ledger_id AND l.deleted_at IS NULL
       WHERE lm.member_user_id = ?1 AND lm.owner_user_id <> ?1 AND lm.revoked_at IS NULL LIMIT 1`
    )
    .bind(ctx.userId),
});

export interface McpCommonData {
  changeSeq: number;
  settings: AppSettings;
  ledgers: Ledger[];
  warnings: string[];
}

export const JOINED_LEDGER_WARNING = '未包含他人分享給你的帳本，數字可能與 App 不同。';

export function readCommon(
  rows: Record<'state' | 'settings' | 'ledgers' | 'joined', Row[]>
): McpCommonData {
  // The row is created by the first sync; this service must not create it (§5.1)
  if (!rows.settings[0]) throw new McpToolError('這個帳號還沒有資料。請先開啟 App 並完成同步。');
  return {
    changeSeq: Number(rows.state[0]?.change_seq ?? 0),
    settings: mapAppSettingsRow(rows.settings[0]),
    ledgers: ensureActiveLedgers(rows.ledgers.map(mapLedgerRow)),
    warnings: rows.joined.length > 0 ? [JOINED_LEDGER_WARNING] : [],
  };
}

/* ==================== Cash-flow rows, merged where only the sum matters (§5.2) ==================== */

const TAX_LARGE = `'${CASHFLOW_TYPES.TAX_LARGE}'`;

/** Entries in the month of their account's reconciliation date: before or after it decides whether they count */
const IN_ANCHOR_MONTH = `(c.linked_account_id, c.year_month) IN (
  SELECT id, substr(balance_anchor_date, 1, 7) FROM asset_items WHERE user_id = ?1 AND balance_anchor_date IS NOT NULL)`;
/** Card balances round every entry, so fractions must not be summed first */
const IS_FRACTIONAL = 'c.twd_amount <> CAST(c.twd_amount AS INTEGER)';

const OVERVIEW_RAW = `c.year_month = ?2 OR ${IN_ANCHOR_MONTH} OR ${IS_FRACTIONAL}`;
const OVERVIEW_WHERE = 'c.deleted_at IS NULL AND (c.linked_account_id IS NOT NULL OR c.year_month = ?2)';

/** Must match how shared/cashflowForecast.ts decides that something is already paid */
const FORECAST_RAW = `c.type = ${TAX_LARGE} OR c.installment_plan_id IS NOT NULL
  OR c.recurring_dedup_key LIKE 'rec:%' OR c.recurring_dedup_key LIKE 'inst:%' OR c.id LIKE 'ins-%'
  OR c.year_month >= ?2 OR ${IN_ANCHOR_MONTH} OR ${IS_FRACTIONAL}
  OR c.id IN (SELECT linked_cashflow_id FROM stock_transactions WHERE user_id = ?1 AND linked_cashflow_id IS NOT NULL)`;
/** Deleted entries stay in: a deleted recurring or installment entry means "handled", not "still due" */
const FORECAST_WHERE = `((${FORECAST_RAW}) OR (c.linked_account_id IS NOT NULL AND c.deleted_at IS NULL))`;

/**
 * One scan. Rows matching `raw` each form their own group and keep every field; the rest are summed per day, or per
 * month before ?3 (only the last two card statements need exact dates).
 */
function mergedLogsSql(raw: string, where: string): string {
  const rawId = `CASE WHEN (${raw}) THEN c.id END`;
  const keep = (col: string, otherwise = "''") => `CASE WHEN (${raw}) THEN c.${col} ELSE ${otherwise} END AS ${col}`;
  return `SELECT COALESCE(${rawId}, 'merged:' || MIN(c.rowid)) AS id, MAX(c.date) AS date, c.year_month, c.type,
      ${keep('category')}, ${keep('item_name')}, SUM(c.amount) AS amount, c.currency, c.fx_rate,
      SUM(c.twd_amount) AS twd_amount, ${keep('source')}, ${keep('recurring_dedup_key', 'NULL')},
      c.linked_account_id, c.ledger_id, ${keep('installment_plan_id', 'NULL')}, ${keep('installment_seq', 'NULL')},
      ${keep('sinking_item_id', 'NULL')}, ${keep('created_at')}, c.deleted_at
    FROM cashflow_logs c
    WHERE c.user_id = ?1 AND ${where}
    GROUP BY ${rawId}, CASE WHEN c.date >= ?3 THEN c.date ELSE c.year_month END,
      c.type, c.currency, c.linked_account_id, c.ledger_id`;
}

const OVERVIEW_LOGS_SQL = mergedLogsSql(OVERVIEW_RAW, OVERVIEW_WHERE);
const FORECAST_LOGS_SQL = mergedLogsSql(FORECAST_RAW, FORECAST_WHERE);

/** Totals per month, type, category and ledger; 稅金與大額 stays raw because it is matched to 攤提 by name */
const PERIOD_LOGS_SQL = `SELECT COALESCE(CASE WHEN c.type = ${TAX_LARGE} THEN c.id END, 'merged:' || MIN(c.rowid)) AS id,
      MAX(c.date) AS date, c.year_month, c.type, c.category,
      CASE WHEN c.type = ${TAX_LARGE} THEN c.item_name ELSE '' END AS item_name,
      SUM(c.twd_amount) AS amount, 'TWD' AS currency, 1 AS fx_rate, SUM(c.twd_amount) AS twd_amount, '' AS source,
      c.ledger_id, CASE WHEN c.type = ${TAX_LARGE} THEN c.sinking_item_id END AS sinking_item_id, '' AS created_at
    FROM cashflow_logs c
    WHERE c.user_id = ?1 AND c.deleted_at IS NULL AND c.year_month >= ?2 AND c.year_month <= ?3
    GROUP BY CASE WHEN c.type = ${TAX_LARGE} THEN c.id END, c.year_month, c.type, c.category, c.ledger_id`;

/** First day of the month three months before today's: earlier entries only affect balances */
function mergeByMonthBefore(today: string): string {
  const [y, m] = today.split('-').map(Number);
  return new Date(Date.UTC(y, m - 4, 1)).toISOString().slice(0, 10);
}

/* ==================== Loaders ==================== */

export interface McpOverviewData extends McpCommonData {
  cashflowLogs: CashFlowLog[];
  assetItems: AssetItem[];
  savingsAdjustments: SavingsAdjustment[];
  stockTransactions: StockTransaction[];
  sinkingItems: SinkingFundItem[];
}

export async function loadOverviewData(ctx: McpToolContext, month: string): Promise<McpOverviewData> {
  const rows = await readBatch(ctx, {
    ...commonStatements(ctx),
    logs: ctx.db.prepare(OVERVIEW_LOGS_SQL).bind(ctx.userId, month, mergeByMonthBefore(ctx.today)),
    assets: liveRows(ctx, 'asset_items', ASSET_COLS),
    adjustments: liveRows(ctx, 'savings_adjustments', ADJUSTMENT_COLS),
    stockTx: liveRows(ctx, 'stock_transactions', STOCK_TX_COLS),
    sinking: liveRows(ctx, 'sinking_fund_items', SINKING_COLS),
  });
  return {
    ...readCommon(rows),
    cashflowLogs: rows.logs.map(mapCashFlowRow),
    assetItems: rows.assets.map(mapAssetRow),
    savingsAdjustments: rows.adjustments.map(mapSavingsAdjustmentRow),
    stockTransactions: rows.stockTx.map(mapStockTransactionRow),
    sinkingItems: rows.sinking.map(mapSinkingRow),
  };
}

export interface McpForecastData extends McpOverviewData {
  recurringItems: RecurringItem[];
  installmentPlans: InstallmentPlan[];
}

export async function loadForecastData(ctx: McpToolContext): Promise<McpForecastData> {
  const rows = await readBatch(ctx, {
    ...commonStatements(ctx, { insurance: true }),
    logs: ctx.db.prepare(FORECAST_LOGS_SQL).bind(ctx.userId, ctx.today.slice(0, 7), mergeByMonthBefore(ctx.today)),
    assets: liveRows(ctx, 'asset_items', ASSET_COLS),
    adjustments: liveRows(ctx, 'savings_adjustments', ADJUSTMENT_COLS),
    stockTx: liveRows(ctx, 'stock_transactions', STOCK_TX_COLS),
    sinking: liveRows(ctx, 'sinking_fund_items', SINKING_COLS),
    recurring: liveRows(ctx, 'recurring_items', RECURRING_COLS),
    installments: liveRows(ctx, 'installment_plans', INSTALLMENT_COLS),
  });
  return {
    ...readCommon(rows),
    cashflowLogs: rows.logs.map(mapCashFlowRow),
    assetItems: rows.assets.map(mapAssetRow),
    savingsAdjustments: rows.adjustments.map(mapSavingsAdjustmentRow),
    stockTransactions: rows.stockTx.map(mapStockTransactionRow),
    sinkingItems: rows.sinking.map(mapSinkingRow),
    recurringItems: rows.recurring.map(mapRecurringRow),
    installmentPlans: rows.installments.map(mapInstallmentPlanRow),
  };
}

export interface McpPeriodData extends McpCommonData {
  cashflowLogs: CashFlowLog[];
  sinkingItems: SinkingFundItem[];
}

/** Entries of whole months, already totalled; enough for category statistics and budgets. */
export async function loadPeriodData(ctx: McpToolContext, fromMonth: string, toMonth: string): Promise<McpPeriodData> {
  const rows = await readBatch(ctx, {
    ...commonStatements(ctx),
    logs: ctx.db.prepare(PERIOD_LOGS_SQL).bind(ctx.userId, fromMonth, toMonth),
    sinking: liveRows(ctx, 'sinking_fund_items', SINKING_COLS),
  });
  return {
    ...readCommon(rows),
    cashflowLogs: rows.logs.map(mapCashFlowRow),
    sinkingItems: rows.sinking.map(mapSinkingRow),
  };
}

export interface McpPortfolioData extends McpCommonData {
  assetItems: AssetItem[];
  stockTransactions: StockTransaction[];
}

export async function loadPortfolioData(ctx: McpToolContext): Promise<McpPortfolioData> {
  const rows = await readBatch(ctx, {
    ...commonStatements(ctx),
    assets: liveRows(ctx, 'asset_items', ASSET_COLS),
    stockTx: liveRows(ctx, 'stock_transactions', STOCK_TX_COLS),
  });
  return {
    ...readCommon(rows),
    assetItems: rows.assets.map(mapAssetRow),
    stockTransactions: rows.stockTx.map(mapStockTransactionRow),
  };
}

/** Only for resolving a ledger name before a query that filters by it. */
export async function loadLedgers(ctx: McpToolContext): Promise<Ledger[]> {
  const rows = await readBatch(ctx, { ledgers: liveRows(ctx, 'ledgers', LEDGER_COLS) });
  return ensureActiveLedgers(rows.ledgers.map(mapLedgerRow));
}

/** §6: a ledger may be given by id or by name; an ambiguous name is an error, never a guess. */
export function resolveLedger(ledgers: Ledger[], wanted: string): Ledger {
  const key = wanted.trim();
  const byId = ledgers.find((l) => l.id === key);
  if (byId) return byId;
  const list = (items: Ledger[]) => items.map((l) => `「${l.name}」（id: ${l.id}）`).join('、');
  const byName = ledgers.filter((l) => l.name.trim() === key);
  if (byName.length === 1) return byName[0];
  if (byName.length > 1) throw new McpToolError(`有多本同名的帳本，請改用 id 指定：${list(byName)}。`);
  throw new McpToolError(`找不到帳本「${key}」。可用的帳本：${list(ledgers)}。`);
}
