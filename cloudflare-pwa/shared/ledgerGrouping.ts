import { aggregatePeriodMetrics, isCashFlowConsumption } from './calculations';
import type { CashFlowLog } from './types';

export interface DayLogGroup {
  date: string;
  logs: CashFlowLog[];
  dayExpenseTwd: number;
  dayIncomeTwd: number;
}

export interface CalendarDayCell extends DayLogGroup {
  inMonth: boolean;
  count: number;
  isNoSpendDay: boolean;
}

export interface CategoryShare {
  category: string;
  amountTwd: number;
  percent: number;
}

export function groupLogsByDate(logs: CashFlowLog[]): DayLogGroup[] {
  const groups = new Map<string, CashFlowLog[]>();
  for (const log of logs) {
    if (log.deletedAt) continue;
    const day = groups.get(log.date) || [];
    day.push(log);
    groups.set(log.date, day);
  }
  return Array.from(groups, ([date, day]) => {
    const metrics = aggregatePeriodMetrics(day, 0, false);
    return { date, logs: day, dayExpenseTwd: metrics.totalConsumption, dayIncomeTwd: metrics.totalIncome };
  });
}

export function computeMonthDailyCalendar(yearMonth: string, logs: CashFlowLog[], todayYmd: string): CalendarDayCell[] {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(yearMonth)) return [];
  const first = new Date(yearMonth + '-01T00:00:00Z');
  const groups = new Map(groupLogsByDate(logs).map((group) => [group.date, group]));
  const cursor = new Date(first);
  cursor.setUTCDate(1 - first.getUTCDay());
  const cells: CalendarDayCell[] = [];
  do {
    const date = cursor.toISOString().slice(0, 10);
    const inMonth = date.startsWith(yearMonth);
    const group = inMonth ? groups.get(date) : undefined;
    const day = group || { date, logs: [], dayExpenseTwd: 0, dayIncomeTwd: 0 };
    cells.push({
      ...day,
      inMonth,
      count: day.logs.length,
      isNoSpendDay: inMonth && date <= todayYmd && !day.logs.some(
        (log) => isCashFlowConsumption(log.type) && log.twdAmount > 0
      ),
    });
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  } while (cursor.getUTCMonth() === first.getUTCMonth() || cursor.getUTCDay() !== 0);
  return cells;
}

export function computeTopExpenseCategories(logs: CashFlowLog[], limit = 3): CategoryShare[] {
  const categories = new Map<string, number>();
  let total = 0;
  for (const log of logs) {
    if (log.deletedAt || !isCashFlowConsumption(log.type)) continue;
    const category = log.category || '其他';
    total += log.twdAmount;
    categories.set(category, (categories.get(category) || 0) + log.twdAmount);
  }
  if (total <= 0) return [];
  return [...categories]
    .filter(([, amount]) => amount > 0)
    .sort((a, b) => b[1] - a[1])
    .slice(0, Math.max(0, limit))
    .map(([category, amount]) => ({ category, amountTwd: Math.round(amount), percent: 100 * amount / total }));
}
