import { computeBudgetUsage, resolveLedgerBudgetScope } from './budget';
import {
  aggregatePeriodMetrics, computeSinkingReserveForMonth, filterCashFlowsByLedgerScope,
  getEffectiveLedgerId, isLedgerIncludedInNetWorth,
} from './calculations';
import { DEFAULT_LEDGER_ID } from './constants';
import { addDaysYmd } from './dates';
import { computeMonthDailyCalendar, computeTopExpenseCategories } from './ledgerGrouping';
import type { FinanceSnapshot, Ledger } from './types';

export function buildMonthlyWrapped(
  snapshot: Pick<FinanceSnapshot, 'cashflowLogs' | 'sinkingItems' | 'settings'>,
  ledgers: Ledger[],
  scope: string,
  yearMonth: string,
  today: string,
) {
  const scopedLogs = filterCashFlowsByLedgerScope(snapshot.cashflowLogs, scope, ledgers);
  const monthLogs = scopedLogs.filter((log) => log.yearMonth === yearMonth);
  const prevMonth = addDaysYmd(yearMonth + '-01', -1).slice(0, 7);
  const scopedLedgers = ledgers.filter((ledger) => !ledger.deletedAt && (
    scope === 'all' || scope === ledger.id
    || (scope === 'net_worth' && isLedgerIncludedInNetWorth(ledger.id, ledgers))
  ));
  const sinking = scopedLedgers.some((ledger) => ledger.id === DEFAULT_LEDGER_ID) ? snapshot.sinkingItems : undefined;
  const metricsForMonth = (ym: string, logs: typeof monthLogs) => aggregatePeriodMetrics(
    logs, sinking ? computeSinkingReserveForMonth(sinking, ym) : 0, Boolean(sinking), sinking,
  );
  const current = metricsForMonth(yearMonth, monthLogs);
  const previous = metricsForMonth(prevMonth, scopedLogs.filter((log) => log.yearMonth === prevMonth));
  let budgetLimit = 0;
  let budgetSpent = 0;
  for (const ledger of scopedLedgers) {
    const isDefault = ledger.id === DEFAULT_LEDGER_ID;
    const limit = isDefault ? snapshot.settings.monthlyDailyBudget : Number(ledger.monthlyDailyBudget || 0);
    if (limit <= 0) continue;
    const logs = monthLogs.filter((log) => getEffectiveLedgerId(log) === ledger.id);
    const metrics = isDefault ? metricsForMonth(yearMonth, logs) : aggregatePeriodMetrics(logs, 0, false);
    budgetLimit += limit;
    budgetSpent += computeBudgetUsage(metrics, resolveLedgerBudgetScope(ledger, snapshot.settings.budgetScope)).spent;
  }
  const budget = budgetLimit > 0 ? {
    percent: 100 * budgetSpent / budgetLimit,
    status: budgetSpent <= budgetLimit ? 'within' as const : 'over' as const,
  } : null;
  const hasActivity = monthLogs.some((log) => log.date <= today);
  const remark = !hasActivity ? '有了記帳紀錄，就能看見每月的變化。'
    : budget?.status === 'over' ? '下個月，先從最大的支出分類找調整空間。'
    : current.savingsRate >= 30 ? '這個月留下一筆結餘，繼續朝目標前進。'
    : '每一筆紀錄，都讓下個月更好規劃。';
  return {
    yearMonth,
    savingsRate: current.totalIncome > 0 ? current.savingsRate : null,
    savingsTrend: current.totalIncome > 0 && previous.totalIncome > 0
      ? Math.sign(current.savingsRate - previous.savingsRate) : null,
    noSpendDays: computeMonthDailyCalendar(yearMonth, monthLogs, today).filter((day) => day.isNoSpendDay).length,
    categories: computeTopExpenseCategories(monthLogs),
    budget,
    remark,
    companionPose: !hasActivity || budget?.status === 'over' ? 'review' as const : 'waving' as const,
    income: current.totalIncome,
    consumption: current.totalConsumption,
  };
}

export type MonthlyWrapped = ReturnType<typeof buildMonthlyWrapped>;
