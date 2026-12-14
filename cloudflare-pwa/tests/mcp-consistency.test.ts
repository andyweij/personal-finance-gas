/**
 * Pkg N (docs/SDD_mcp_server.md §9 正確性): the tools read merged or filtered rows; these tests recompute every number
 * from all rows with the shared functions. The rules are written out here on purpose instead of calling tool code.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { computeBudgetUsage, resolveLedgerBudgetScope } from '../shared/budget';
import {
  aggregatePeriodMetrics, computeAllSavingsSummary, computeNetWorthSummary, computeSinkingReserveForMonth,
  computeStockPortfolioSummary, filterCashFlowsByLedgerScope,
} from '../shared/calculations';
import { computeCategoryBudgetStatuses } from '../shared/categoryBudget';
import { buildUpcomingObligations, projectAccountLiquidity } from '../shared/cashflowForecast';
import { addMonthsToYm } from '../shared/creditCard';
import { searchCashFlowLogs } from '../shared/ledgerSearch';
import type { McpScope } from '../worker/mcp/auth';
import { ALL_SCOPES, loadEverything, readAllPages, runTool, seedRandomAccount, toolContext } from './helpers/mcpFixture';
import { createTestD1 } from './helpers/mockD1';

const TODAYS = [
  '2026-12-13', '2026-12-31', '2026-01-01', '2026-01-31', '2026-02-28', '2024-02-29', '2026-03-01', '2026-03-31',
  '2026-05-15', '2026-07-31', '2026-09-30', '2026-11-30',
];
const PER_DAY = 6;
const NO_PORTFOLIO: McpScope[] = ['summary:read', 'forecast:read', 'transactions:read'];

let db: D1Database;
const cases: Array<{ user: string; today: string }> = [];

beforeAll(async () => {
  db = createTestD1();
  let seed = 1;
  // All accounts share one database and reuse the same ids, so any mix-up between users also fails these tests
  for (const today of TODAYS) {
    for (let i = 0; i < PER_DAY; i++) {
      const user = `u${seed}`;
      await seedRandomAccount(db, user, today, seed++);
      cases.push({ user, today });
    }
  }
}, 120_000);

type Everything = Awaited<ReturnType<typeof loadEverything>>;
const liveLogs = (all: Everything) => all.cashflowLogs.filter((l) => !l.deletedAt);

function expectedOverview(all: Everything, today: string, month: string) {
  const logs = filterCashFlowsByLedgerScope(liveLogs(all), 'net_worth', all.ledgers).filter((l) => l.yearMonth === month);
  const m = aggregatePeriodMetrics(logs, computeSinkingReserveForMonth(all.sinkingItems, month), true, all.sinkingItems);
  const n = computeNetWorthSummary(
    all.assetItems, all.settings, m.totalConsumption, all.cashflowLogs, all.savingsAdjustments, all.stockTransactions, today, all.ledgers
  );
  return {
    net_worth: n.netWorth, total_assets: n.totalAssets, total_liabilities: n.totalLiabilities, debt_ratio_percent: n.debtRatio,
    emergency_fund_months: n.emergencyMonths, month_income: m.totalIncome, month_consumption: m.totalConsumption,
    month_investment: m.investment, month_free_cash_flow: m.freeCashFlow, month_savings_rate_percent: m.savingsRate,
    asset_breakdown: {
      cash: n.cashUsdValue, stocks: n.stockValue, funds: n.fundStructuredValue, insurance: n.insuranceValue, other: n.otherAssetsValue,
    },
  };
}

function expectedForecast(all: Everything, today: string, days: number, ledgerId: string, dividends: boolean) {
  const items = buildUpcomingObligations(
    { ...all, ledgerId, insurancePolicies: all.settings.insurancePolicies, includeDividendEstimates: dividends }, today, days
  );
  const savings = computeAllSavingsSummary(all.assetItems, all.cashflowLogs, all.savingsAdjustments, all.settings, ledgerId);
  const sum = (direction: string) => items.filter((o) => o.direction === direction).reduce((s, o) => s + o.twdAmount, 0);
  return {
    income: sum('in'),
    expense: sum('out'),
    items: items.map((o) => [
      o.date, o.title, o.direction, o.amountNative, o.currency, o.twdAmount, o.isEstimate, Boolean(o.overdue),
      all.assetItems.find((a) => a.id === o.accountId)?.itemName ?? '',
    ].join('|')).sort(),
    accounts: projectAccountLiquidity(items, savings.accounts, all.settings).map((a) => ({
      name: a.accountName, currency: a.currency, lowest_projected_balance: a.lowestProjectedBalanceNative,
      lowest_balance_date: a.lowestBalanceDate, shortfall: a.shortfallNative,
    })),
  };
}

const itemLines = (pages: any[]) =>
  pages.flatMap((p) => p.items).map((o: any) =>
    [o.date, o.title, o.direction, o.amount, o.currency, o.amount_twd, o.is_estimate, o.overdue, o.account ?? ''].join('|')).sort();

/** How many accounts give a different overview or forecast than the reference when `target` is used to read. */
async function countMismatches(target: D1Database): Promise<{ overview: number; forecast: number }> {
  const bad = { overview: 0, forecast: 0 };
  for (const { user, today } of cases) {
    const all = await loadEverything(db, user);
    const ctx = toolContext(target, user, today);
    const overview = await runTool(ctx, 'get_financial_overview');
    const wanted = expectedOverview(all, today, today.slice(0, 7));
    if (Object.entries(wanted).some(([k, v]) => JSON.stringify(overview[k]) !== JSON.stringify(v))) bad.overview++;
    for (const ledger of ['default', 'L2']) {
      const got = await readAllPages(ctx, 'get_upcoming_payments', { days: 90, ledger });
      const want = expectedForecast(all, today, 90, ledger, true);
      if (JSON.stringify([itemLines(got), got[0].accounts]) !== JSON.stringify([want.items, want.accounts])) {
        bad.forecast++;
        break;
      }
    }
  }
  return bad;
}

/** Reads through the same database, but with one part of the SQL changed. */
function withSqlChange(from: string, to: string): { db: D1Database; changed: () => number } {
  let changed = 0;
  return {
    changed: () => changed,
    db: new Proxy(db, {
      get(target, prop) {
        if (prop !== 'prepare') return Reflect.get(target, prop);
        return (sql: string) => {
          if (sql.includes(from)) changed++;
          return target.prepare(sql.split(from).join(to));
        };
      },
    }),
  };
}

describe('MCP numbers equal the app (all rows, many dates)', () => {
  it('overview and forecasts match for every account, with and without merging rows', async () => {
    expect(cases).toHaveLength(TODAYS.length * PER_DAY);
    expect(await countMismatches(db)).toEqual({ overview: 0, forecast: 0 });
  }, 60_000);

  // Without these, a passing comparison would prove nothing: each rule must be needed by the test data
  it.each([
    ['rows in the reconciliation month', 'OR (c.linked_account_id, c.year_month) IN (', 'OR 0 AND (c.linked_account_id, c.year_month) IN ('],
    ['fractional amounts', 'c.twd_amount <> CAST(c.twd_amount AS INTEGER)', '0'],
    ['entries linked to a dividend', 'OR c.id IN (SELECT linked_cashflow_id', 'OR 0 AND c.id IN (SELECT linked_cashflow_id'],
    ['large payments', "c.type = '稅金與大額' OR c.installment_plan_id IS NOT NULL", 'c.installment_plan_id IS NOT NULL'],
    ['exact dates in recent months', 'c.date >= ?3', "c.date >= '9999' || ?3"],
  ])('control: leaving out %s is detected', async (_name, from, to) => {
    const broken = withSqlChange(from, to);
    const bad = await countMismatches(broken.db);
    expect(broken.changed()).toBeGreaterThan(0);
    expect(bad.overview + bad.forecast).toBeGreaterThan(0);
  }, 60_000);

  it('overview of an earlier month uses that month for income and spending only', async () => {
    for (const { user, today } of cases) {
      const month = addMonthsToYm(today.slice(0, 7), -2);
      const got = await runTool(toolContext(db, user, today), 'get_financial_overview', { month });
      expect(got).toMatchObject(expectedOverview(await loadEverything(db, user), today, month));
      expect(got.warnings.join()).toContain(month);
    }
  }, 60_000);

  it('cash-flow totals never include estimated dividends; the list does only with portfolio:read', async () => {
    let withDividend = 0;
    for (const { user, today } of cases) {
      const all = await loadEverything(db, user);
      const plain = expectedForecast(all, today, 30, 'default', false);
      const dividends = expectedForecast(all, today, 30, 'default', true);
      if (dividends.items.length > plain.items.length) withDividend++;

      const summary = await runTool(toolContext(db, user, today), 'get_cashflow_summary');
      expect(summary).toMatchObject({ expected_income: plain.income, expected_expense: plain.expense, net: plain.income - plain.expense });

      const without = await readAllPages(toolContext(db, user, today, NO_PORTFOLIO), 'get_upcoming_payments', {});
      const full = await readAllPages(toolContext(db, user, today, ALL_SCOPES), 'get_upcoming_payments', {});
      expect(itemLines(without)).toEqual(plain.items);
      expect(itemLines(full)).toEqual(dividends.items);
      // The lowest balance does not count on a dividend, so it is the same either way
      expect(without[0].accounts).toEqual(plain.accounts);
      expect(full[0].accounts).toEqual(plain.accounts);
      expect(full[0]).toMatchObject({ total_income: dividends.income, total_expense: dividends.expense });
    }
    expect(withDividend).toBe(cases.length);
  }, 60_000);

  it('spending breakdown and budgets match for each ledger', async () => {
    for (const { user, today } of cases) {
      const all = await loadEverything(db, user);
      const ctx = toolContext(db, user, today);
      const to = today.slice(0, 7);
      const from = addMonthsToYm(to, -5);
      for (const ledger of [undefined, 'default', 'L2']) {
        const logs = filterCashFlowsByLedgerScope(liveLogs(all), ledger ?? 'net_worth', all.ledgers)
          .filter((l) => l.yearMonth >= from && l.yearMonth <= to);
        const m = aggregatePeriodMetrics(logs, 0, false);
        const args = { from_month: from, to_month: to, ...(ledger ? { ledger } : {}) };
        const byCategory = await runTool(ctx, 'get_spending_breakdown', args);
        expect(byCategory).toMatchObject({ total_income: m.totalIncome, total_consumption: m.totalConsumption, total_investment: m.investment });
        for (const g of byCategory.groups) {
          const sum = logs.filter((l) => l.category === g.key && ['日常花費', '固定支出', '訂閱扣款', '稅金與大額'].includes(l.type))
            .reduce((s, l) => s + l.twdAmount, 0);
          expect(g.consumption).toBe(Math.round(sum));
        }
        const byMonth = await runTool(ctx, 'get_spending_breakdown', { ...args, group_by: 'month' });
        expect(byMonth.groups.map((g: any) => g.key)).toEqual([0, 1, 2, 3, 4, 5].map((i) => addMonthsToYm(from, i)));
        for (const g of byMonth.groups) {
          const mm = aggregatePeriodMetrics(logs.filter((l) => l.yearMonth === g.key), 0, false);
          expect(g).toEqual({ key: g.key, consumption: mm.totalConsumption, income: mm.totalIncome, investment: mm.investment });
        }
        const byType = await runTool(ctx, 'get_spending_breakdown', { ...args, group_by: 'type' });
        expect(byType.groups.map((g: any) => g.consumption)).toEqual([m.dailyExpense, m.fixedExpense, m.subscription, m.taxLargeActual]);
      }
      for (const id of ['default', 'L2']) {
        const ledger = all.ledgers.find((l) => l.id === id)!;
        const main = id === 'default';
        const logs = filterCashFlowsByLedgerScope(liveLogs(all), id, all.ledgers).filter((l) => l.yearMonth === to);
        const metrics = aggregatePeriodMetrics(
          logs, main ? computeSinkingReserveForMonth(all.sinkingItems, to) : 0, main, main ? all.sinkingItems : undefined
        );
        const usage = computeBudgetUsage(metrics, resolveLedgerBudgetScope(ledger, all.settings.budgetScope));
        const budget = main ? 20_000 : ledger.monthlyDailyBudget ?? null;
        const got = await runTool(ctx, 'get_budget_status', { ledger: id });
        expect(got).toMatchObject({ budget, spent: usage.spent, remaining: budget === null ? null : budget - usage.spent });
        const statuses = main
          ? computeCategoryBudgetStatuses(logs, all.settings.categoryBudgets, { sinkingItems: all.sinkingItems, useSinkingCoverage: true })
          : [];
        expect(got.category_budgets.map((s: any) => [s.category, s.budget, s.spent, s.remaining, s.usage_percent]))
          .toEqual(statuses.map((s) => [s.category, s.limitTwd, s.spentTwd, s.remainingTwd, s.usagePct]));
      }
    }
  }, 60_000);

  it('portfolio matches', async () => {
    for (const { user, today } of cases) {
      const all = await loadEverything(db, user);
      const p = computeStockPortfolioSummary(all.assetItems, all.stockTransactions, all.settings);
      const got = await runTool(toolContext(db, user, today), 'get_portfolio');
      expect(got).toMatchObject({ total_market_value: p.totalMarketValueTwd, total_cost: p.totalCostBasisTwd, total_unrealized_pnl: p.totalUnrealizedPnlTwd });
      expect(got.items.map((i: any) => [i.name, i.shares, i.market_value_twd])).toEqual(
        p.positions.map((x) => [x.asset.itemName, x.currentShares, x.marketValueTwd])
      );
    }
  });

  it('search matches searchCashFlowLogs, in SQL and in the JavaScript fallback', async () => {
    const queries = [
      '', 'coffee', '咖啡 2026', 'ACC1', '旅遊', '餐飲 lunch', 'café', 'éclair', 'ａｂｃ', '100%_', '_', '%', '日常', '保險 a', '-12-', 'card4 交通',
    ];
    const filters = [
      {}, { types: ['日常花費', '稅金與大額'] }, { category: '交通', min_amount: 400, max_amount: 50 }, { ledger: 'L2' }, { include_notes: true },
    ];
    let hits = 0;
    for (const { user, today } of cases.filter((_, i) => i % 4 === 0)) {
      const all = await loadEverything(db, user);
      const names = new Map(all.assetItems.filter((a) => a.isLinkedSavings || a.isCreditCard).map((a) => [a.id, a.itemName]));
      const ledgerNames = new Map(all.ledgers.map((l) => [l.id, l.name]));
      const from = `${addMonthsToYm(today.slice(0, 7), -8)}-03`;
      for (const query of queries) {
        for (const f of filters as Array<Record<string, any>>) {
          const logs = f.include_notes ? all.cashflowLogs : all.cashflowLogs.map((l) => ({ ...l, note: '' }));
          const want = searchCashFlowLogs(
            logs,
            {
              query, datePreset: 'custom', dateFrom: from, dateTo: today, types: f.types, category: f.category,
              minAmount: f.min_amount, maxAmount: f.max_amount, ledgerScope: f.ledger ?? 'all',
            },
            all.ledgers, f.ledger ?? 'default', { accountNameById: names }
          );
          const pages = await readAllPages(toolContext(db, user, today), 'search_transactions', { query, from, to: today, limit: 100, ...f });
          const label = JSON.stringify({ user, query, ...f });
          expect(pages[0], label).toMatchObject({
            total_income: want.summary.totalIncome, total_expense: want.summary.totalExpense, total_investment: want.summary.totalInvestment,
          });
          const line = (x: unknown[]) => x.join('|');
          expect(pages.flatMap((p) => p.items).map((i: any) => line([i.date, i.type, i.category, i.item, i.amount_twd, i.amount, i.currency, i.ledger, i.account ?? ''])).sort(), label)
            .toEqual(want.items.map((l) => line([
              l.date, l.type, l.category, l.itemName, l.twdAmount, l.amount, l.currency, ledgerNames.get(l.ledgerId!), names.get(l.linkedAccountId!) ?? '',
            ])).sort());
          expect(pages[0].page.total_count, label).toBe(want.items.length);
          if (query && want.items.length) hits++;
        }
      }
    }
    expect(hits).toBeGreaterThan(300);
  }, 120_000);
});
