import { addDaysYmd } from '../../shared/dates';
import { addMonthsToYm } from '../../shared/creditCard';
import { MCP_TOOLS } from '../../worker/mcp/tools';
import type { McpScope } from '../../worker/mcp/auth';
import type { McpToolContext } from '../../worker/mcp/data';
import {
  mapAppSettingsRow, mapAssetRow, mapCashFlowRow, mapInstallmentPlanRow, mapLedgerRow, mapRecurringRow,
  mapSavingsAdjustmentRow, mapSinkingRow, mapStockTransactionRow,
} from '../../worker/sync';

export const ALL_SCOPES: McpScope[] = ['summary:read', 'forecast:read', 'transactions:read', 'portfolio:read'];
export const TS = '2024-01-01T00:00:00.000Z';

type Values = Record<string, unknown>;

export async function insert(db: D1Database, table: string, values: Values): Promise<void> {
  const cols = Object.keys(values);
  await db.prepare(`INSERT INTO ${table} (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`)
    .bind(...Object.values(values)).run();
}

/** Inserts rows for one user with the columns every finance table shares. */
export function writer(db: D1Database, userId: string) {
  const row = (table: string, v: Values) => insert(db, table, { user_id: userId, created_at: TS, updated_at: TS, ...v });
  return {
    row,
    ledger: (id: string, name: string, v: Values = {}) => row('ledgers', { id, name, include_in_net_worth: 1, ...v }),
    account: (id: string, name: string, v: Values = {}) =>
      row('asset_items', {
        id, major_type: '資產', sub_category: '活存', liquidity: '高流動', item_name: name, quantity_or_amount: 10_000,
        unit_price: 1, currency: 'TWD', is_linked_savings: 1, ...v,
      }),
    card: (id: string, name: string, v: Values = {}) =>
      row('asset_items', {
        id, major_type: '負債', sub_category: '信用卡', item_name: name, quantity_or_amount: 0, unit_price: 1,
        currency: 'TWD', is_credit_card: 1, credit_billing_day: 15, credit_due_day: 1, ...v,
      }),
    stock: (id: string, name: string, v: Values = {}) =>
      row('asset_items', {
        id, major_type: '資產', sub_category: '台股', item_name: name, ticker: '2330', quantity_or_amount: 100,
        unit_price: 50, currency: 'TWD', ...v,
      }),
    log: (id: string, date: string, twd: number, v: Values = {}) =>
      row('cashflow_logs', {
        id, date, year_month: date.slice(0, 7), type: '日常花費', category: '餐飲', item_name: '午餐', amount: twd,
        currency: 'TWD', fx_rate: 1, twd_amount: twd, source: '手動', ledger_id: 'default', created_at: `${date}T04:00:00.000Z`, ...v,
      }),
  };
}

export async function seedAccount(db: D1Database, userId: string, settings: Values = {}) {
  await insert(db, 'users', {
    id: userId, username: userId, password_hash: 'x', password_salt: 's', created_at: TS, updated_at: TS,
  });
  await insert(db, 'user_sync_state', { user_id: userId, change_seq: 1, data_epoch: 1, updated_at: TS });
  await insert(db, 'app_settings', { user_id: userId, updated_at: TS, usd_twd_rate: 31.37, ...settings });
  const w = writer(db, userId);
  await w.ledger('default', '個人主帳本');
  return w;
}

export function toolContext(db: D1Database, userId: string, today: string, scopes: readonly McpScope[] = ALL_SCOPES): McpToolContext {
  return { db, userId, scopes, today, stats: { rowsRead: 0 } };
}

/** Runs a tool the way the SDK does: arguments and result both go through the declared schemas. */
export async function runTool(ctx: McpToolContext, name: string, args: Values = {}): Promise<any> {
  const tool = MCP_TOOLS.find((t) => t.name === name)!;
  const result = await tool.run(ctx, tool.input.parse(args) as never);
  tool.output.parse(result);
  return result;
}

/** Follows next_cursor to the end. */
export async function readAllPages(ctx: McpToolContext, name: string, args: Values): Promise<any[]> {
  const pages: any[] = [];
  let cursor: string | undefined;
  do {
    const page = await runTool(ctx, name, { ...args, ...(cursor ? { cursor } : {}) });
    pages.push(page);
    cursor = page.page.next_cursor ?? undefined;
  } while (cursor);
  return pages;
}

/** The reference: every row and column, with nothing filtered, merged or left out. */
export async function loadEverything(db: D1Database, userId: string) {
  const rows = async (table: string) =>
    (await db.prepare(`SELECT * FROM ${table} WHERE user_id = ?`).bind(userId).all<Record<string, unknown>>()).results;
  return {
    settings: mapAppSettingsRow((await rows('app_settings'))[0]),
    ledgers: (await rows('ledgers')).map(mapLedgerRow),
    cashflowLogs: (await rows('cashflow_logs')).map(mapCashFlowRow),
    assetItems: (await rows('asset_items')).map(mapAssetRow),
    savingsAdjustments: (await rows('savings_adjustments')).map(mapSavingsAdjustmentRow),
    stockTransactions: (await rows('stock_transactions')).map(mapStockTransactionRow),
    sinkingItems: (await rows('sinking_fund_items')).map(mapSinkingRow),
    recurringItems: (await rows('recurring_items')).map(mapRecurringRow),
    installmentPlans: (await rows('installment_plans')).map(mapInstallmentPlanRow),
  };
}

export function seededRandom(seed: number) {
  let state = seed;
  const next = () => ((state = (state * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
  return {
    next,
    int: (n: number) => Math.floor(next() * n),
    chance: (p: number) => next() < p,
    pick: <T>(items: readonly T[]): T => items[Math.floor(next() * items.length)],
  };
}

export const ITEM_NAMES = ['Coffee 咖啡', 'LUNCH', '捷運', '牌照稅', 'Café', 'ÉCLAIR', 'ＡＢＣ', '100%_x', '保險 A'];

/** A random but realistic account around `today`, with every case listed in docs/SDD_mcp_server.md §5.2. */
export async function seedRandomAccount(db: D1Database, userId: string, today: string, seed: number): Promise<void> {
  const r = seededRandom(seed);
  const ago = (days: number) => addDaysYmd(today, -days);
  const at = (date: string) => `${date}T${String(r.int(24)).padStart(2, '0')}:30:00.000Z`;
  const ym = today.slice(0, 7);
  const w = await seedAccount(db, userId, {
    monthly_daily_budget: 20_000,
    category_budgets_json: JSON.stringify({ 餐飲: 5000, 交通: 800 }),
    budget_scope_json: JSON.stringify({ subscription: true, fixedExpense: r.chance(0.5), sinking: r.pick(['off', 'reserve', 'actual']) }),
    insurance_policies_json: JSON.stringify([{
      id: 'pol-1', name: '壽險', insurer: '甲', policyType: 'life', insured: '本人', premium: 1200, currency: 'TWD', cycle: 'monthly',
      firstDueDate: '2023-01-12', payYears: 20, status: 'active', linkedAccountId: r.pick(['a0', 'a4', null]), ledgerId: 'default',
    }]),
  });
  await w.ledger('L2', '旅遊', { include_in_net_worth: r.pick([0, 1]), monthly_daily_budget: r.pick([null, 3000]) });

  const accounts: string[] = [];
  for (let i = 0; i < 6; i++) {
    const anchor = r.chance(0.6) ? ago(r.int(200)) : null;
    const extra = {
      quantity_or_amount: r.int(9999), currency: r.pick(['TWD', 'TWD', 'USD']), ledger_id: r.pick(['default', 'default', 'L2']),
      balance_anchor_date: anchor, balance_anchor_at: anchor && r.chance(0.8) ? at(anchor) : null,
    };
    accounts.push(`a${i}`);
    if (i < 3) await w.account(`a${i}`, `acc${i}`, extra);
    else await w.card(`a${i}`, `card${i}`, { ...extra, credit_billing_day: 1 + r.int(31), credit_due_day: 1 + r.int(31) });
  }
  await w.row('asset_items', {
    id: 'loan', major_type: '負債', sub_category: '車貸', item_name: '車貸', quantity_or_amount: 300_000, unit_price: 1, currency: 'TWD',
    is_amortizing_loan: 1, loan_annual_rate: 2.5, loan_monthly_payment: 9000, loan_billing_day: 1 + r.int(28), balance_anchor_date: ago(60),
  });
  await w.stock('stk', '台積', { cost_basis: r.pick([4000, null]) });
  await w.row('recurring_items', {
    id: 'r1', item_name: '房租', category: '居住', type: '固定支出', amount: 100, cycle: '月繳', post_day: 1 + r.int(28),
    status: '啟用', linked_account_id: r.pick([...accounts, null]),
  });
  await w.row('installment_plans', {
    id: 'p1', ledger_id: 'default', item_name: '手機', total_amount: 2400, total_installments: 24, posted_installments: 8,
    start_ym: addMonthsToYm(ym, -8), post_day: 1 + r.int(28), card_account_id: r.pick(['a4', null]), status: 'active',
  });
  await w.row('sinking_fund_items', {
    id: 's1', item_name: '牌照稅', category: '稅金', total_amount: 25_000, months: 25, status: '啟用',
    start_ym: addMonthsToYm(ym, -24), fund_kind: 'save_first',
  });
  await w.row('savings_adjustments', { id: 'adj', account_id: 'a0', date: ago(r.int(90)), amount: 50, twd_amount: 50 });

  const log = (id: string, date: string, v: Record<string, unknown>) =>
    w.log(id, date, 0, {
      category: r.pick(['餐飲', '交通']), item_name: r.pick(ITEM_NAMES), source: r.pick(['手動', '自動入帳']),
      ledger_id: r.pick(['default', 'default', 'L2']), created_at: at(date), ...v,
    });
  for (let i = 0; i < 150; i++) {
    const usd = r.chance(0.2);
    const amount = r.int(500) + (r.chance(0.15) ? 0.5 : 0);
    await log(`l${i}`, ago(r.chance(0.5) ? r.int(25) - 2 : r.int(220)), {
      type: r.pick(['日常花費', '日常花費', '固定支出', '訂閱扣款', '其他收入', '固定收入', '稅金與大額', '投資流出']),
      amount: usd ? amount / 10 : amount, currency: usd ? 'USD' : 'TWD', twd_amount: usd ? Math.round(amount * 3.137) : amount,
      linked_account_id: r.chance(0.8) ? r.pick(accounts) : null, deleted_at: r.chance(0.05) ? TS : null,
      recurring_dedup_key: i < 2 && r.chance(0.3) ? `rec:r1:${addMonthsToYm(ym, i)}` : r.chance(0.05) ? `rec:r1:x${i}` : null,
      note: r.pick(['', '備註 coffee']),
    });
  }
  // An old payment of a 25-month item that is not linked to any account
  if (r.chance(0.5)) await log('tax', `${addMonthsToYm(ym, -23)}-05`, { type: '稅金與大額', item_name: '牌照稅', amount: 25_000, twd_amount: 25_000 });
  // An instalment posted months ahead
  if (r.chance(0.5)) {
    await log('pre', ago(70), {
      amount: 100, twd_amount: 100, linked_account_id: 'a4', ledger_id: 'default',
      installment_plan_id: 'p1', installment_seq: 9, recurring_dedup_key: 'inst:p1:9',
    });
  }
  // Two fractional card entries on the same day: each is rounded on its own
  for (const i of [1, 2]) await log(`half${i}`, ago(24), { amount: 10.5, twd_amount: 10.5, linked_account_id: 'a5' });
  // A dividend that repeats within the horizon, next to entries it could be merged with
  const dividendDay = addDaysYmd(today, 17 - 365);
  for (const i of [1, 2]) await log(`near${i}`, dividendDay, { type: '其他收入', amount: 5, twd_amount: 5, linked_account_id: 'a0' });
  await log('div', dividendDay, { type: '其他收入', amount: 500, twd_amount: 500, linked_account_id: 'a0' });
  await w.row('stock_transactions', { id: 't1', asset_id: 'stk', date: ago(700), tx_type: 'buy', shares: 100, total_amount: 5000 });
  await w.row('stock_transactions', {
    id: 't2', asset_id: 'stk', date: dividendDay, tx_type: 'cash_dividend', shares: 0, total_amount: 500, linked_cashflow_id: 'div',
  });
}
