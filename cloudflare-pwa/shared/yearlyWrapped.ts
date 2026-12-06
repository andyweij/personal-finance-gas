/**
 * v2.43.0: 年度財務回顧長圖（Yearly Wrapped）純函式彙總。
 *
 * 100% 離線本機計算，涵蓋全年收支／儲蓄率、淨值成長、股息覆蓋消費天數、
 * 無消費總天數（依有效記帳區間）、前五大分類、最常出現品項 Top 3、年度最大 #專案與夥伴評語。
 */
import {
  aggregatePeriodMetrics,
  computeNetWorthSummary,
  computeSinkingReserveForYear,
  filterAssetsByLedgerScope,
  filterCashFlowsByLedgerScope,
  isCashFlowConsumption,
} from './calculations';
import { DEFAULT_LEDGER_ID, STOCK_TX_TYPES } from './constants';
import { resolveFxRate } from './currency';
import { computeTopExpenseCategories, type CategoryShare } from './ledgerGrouping';
import { buildProjectSummaries } from './projectTags';
import type { FinanceSnapshot, Ledger } from './types';

export interface YearlyTopItem {
  itemName: string;
  count: number;
  twdAmount: number;
}

export interface YearlyTopProject {
  tag: string;
  netSpentTwd: number;
  txCount: number;
}

export interface YearlyWrapped {
  year: number;
  totalIncome: number;
  totalConsumption: number;
  totalInvestment: number;
  savingsRate: number | null;
  savingsRateDelta: number | null;
  netWorthStartTwd: number | null;
  netWorthEndTwd: number | null;
  netWorthDeltaTwd: number | null;
  netWorthGrowthPct: number | null;
  annualDividendTwd: number;
  dividendCoveredDays: number | null;
  noSpendDays: number;
  trackedDays: number;
  trackedFromYm: string | null;
  topCategories: CategoryShare[];
  topItems: YearlyTopItem[];
  topProject: YearlyTopProject | null;
  hasActivity: boolean;
  remark: string;
  companionPose: 'waving' | 'review';
}

function daysInYearMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

function diffDaysInclusive(startYmd: string, endYmd: string): number {
  if (endYmd < startYmd) return 0;
  return Math.round((Date.parse(`${endYmd}T00:00:00Z`) - Date.parse(`${startYmd}T00:00:00Z`)) / 86_400_000) + 1;
}

function pickYearlyRemark(
  petSkin: string,
  hasActivity: boolean,
  savingsRate: number | null,
  netWorthDeltaTwd: number | null
): string {
  if (!hasActivity) {
    if (petSkin === 'chen_pingan') return '萬里路始於足下，明年一筆一劃慢慢記。';
    if (petSkin === 'lili') return '汪！這一年還沒留下足跡，新的一年一起開始記吧！';
    return '這一年還沒有記帳紀錄，從下一筆開始累積吧。';
  }
  const strong = (savingsRate !== null && savingsRate >= 30) || (netWorthDeltaTwd !== null && netWorthDeltaTwd > 0);
  if (petSkin === 'chen_pingan') {
    return strong
      ? '這一年收支有度、根基漸穩，來年繼續沉心前行。'
      : '世事難免起落，回看這一年帳本，來年更知輕重。';
  }
  if (petSkin === 'lili') {
    return strong
      ? '汪！這一年超棒的，幫自己存下滿滿的底氣！'
      : '汪～辛苦了！摸清今年的開銷，明年我們一定更順手！';
  }
  return strong
    ? '這一年穩穩守住節奏，替未來的自己存下更多選擇權。'
    : '每一筆紀錄都看清了去向，明年一定會走得更踏實。';
}

export function buildYearlyWrapped(
  snapshot: Pick<
    FinanceSnapshot,
    'cashflowLogs' | 'sinkingItems' | 'settings' | 'assetItems' | 'savingsAdjustments' | 'stockTransactions' | 'netWorthHistory'
  >,
  ledgers: Ledger[],
  scope: string,
  year: number,
  todayYmd: string,
  petSkin = 'xiao_pingan'
): YearlyWrapped {
  const yearPrefix = `${year}-`;
  const prevYearPrefix = `${year - 1}-`;
  const scopedLogs = filterCashFlowsByLedgerScope(snapshot.cashflowLogs, scope, ledgers);
  const yearLogs = scopedLogs.filter((l) => l.yearMonth.startsWith(yearPrefix));
  const prevYearLogs = scopedLogs.filter((l) => l.yearMonth.startsWith(prevYearPrefix));

  const includeSinking = scope === 'net_worth' || scope === 'all' || scope === DEFAULT_LEDGER_ID;
  const curMetrics = aggregatePeriodMetrics(
    yearLogs,
    includeSinking ? computeSinkingReserveForYear(snapshot.sinkingItems, year) : 0,
    false
  );
  const prevMetrics = aggregatePeriodMetrics(
    prevYearLogs,
    includeSinking ? computeSinkingReserveForYear(snapshot.sinkingItems, year - 1) : 0,
    false
  );

  const savingsRate = curMetrics.totalIncome > 0 ? Math.round(curMetrics.savingsRate * 10) / 10 : null;
  const savingsRateDelta =
    savingsRate !== null && prevMetrics.totalIncome > 0
      ? Math.round((curMetrics.savingsRate - prevMetrics.savingsRate) * 10) / 10
      : null;

  // 淨資產成長（僅於 net_worth／all／default 納入歷史快照；獨立副帳本無獨立歷史快照）
  let netWorthStartTwd: number | null = null;
  let netWorthEndTwd: number | null = null;
  let netWorthDeltaTwd: number | null = null;
  let netWorthGrowthPct: number | null = null;

  if (includeSinking) {
    const history = (snapshot.netWorthHistory || [])
      .slice()
      .sort((a, b) => a.yearMonth.localeCompare(b.yearMonth));
    const prevDec = history.find((h) => h.yearMonth === `${year - 1}-12`);
    const inYear = history.filter((h) => h.yearMonth.startsWith(yearPrefix));
    const startSnap = prevDec || inYear[0] || null;
    const todayYear = Number(todayYmd.slice(0, 4));
    const hasDecSnap = inYear.some((h) => h.yearMonth === `${year}-12`);

    if (startSnap) {
      netWorthStartTwd = Math.round(startSnap.netWorth);
      if (year === todayYear && !hasDecSnap) {
        const liveNw = computeNetWorthSummary(
          snapshot.assetItems,
          snapshot.settings,
          curMetrics.totalConsumption / 12,
          snapshot.cashflowLogs,
          snapshot.savingsAdjustments || [],
          snapshot.stockTransactions || [],
          todayYmd,
          ledgers,
          scope
        );
        netWorthEndTwd = Math.round(liveNw.netWorth);
      } else if (inYear.length > 0) {
        const endSnap = inYear[inYear.length - 1];
        if (endSnap.yearMonth !== startSnap.yearMonth) {
          netWorthEndTwd = Math.round(endSnap.netWorth);
        }
      }
      if (netWorthEndTwd !== null) {
        netWorthDeltaTwd = netWorthEndTwd - netWorthStartTwd;
        netWorthGrowthPct =
          Math.abs(netWorthStartTwd) > 0
            ? Math.round((netWorthDeltaTwd / Math.abs(netWorthStartTwd)) * 1000) / 10
            : null;
      }
    }
  }

  // 年度股息（cash_dividend）與覆蓋消費天數
  const scopedAssetIds = new Set(filterAssetsByLedgerScope(snapshot.assetItems, scope, ledgers).map((a) => a.id));
  const assetById = new Map(snapshot.assetItems.map((a) => [a.id, a]));
  const cfById = new Map(snapshot.cashflowLogs.filter((l) => !l.deletedAt).map((l) => [l.id, l]));
  let annualDividendTwd = 0;
  for (const tx of snapshot.stockTransactions || []) {
    if (tx.deletedAt || tx.txType !== STOCK_TX_TYPES.CASH_DIVIDEND) continue;
    if (!tx.date.startsWith(yearPrefix)) continue;
    if (!scopedAssetIds.has(tx.assetId)) continue;
    const linked = tx.linkedCashflowId ? cfById.get(tx.linkedCashflowId) : undefined;
    if (linked) {
      annualDividendTwd += Number(linked.twdAmount || 0);
    } else {
      const asset = assetById.get(tx.assetId);
      const fx = resolveFxRate(asset?.currency || 'TWD', snapshot.settings);
      annualDividendTwd += Number(tx.totalAmount || 0) * fx;
    }
  }
  annualDividendTwd = Math.round(annualDividendTwd);

  // 無消費日統計（只統計 >= 該年首筆紀錄月份 且 <= todayYmd 的有效區間）
  const activeDatesInYear = yearLogs.map((l) => l.date).filter((d) => d <= todayYmd).sort();
  let noSpendDays = 0;
  let trackedDays = 0;
  let trackedFromYm: string | null = null;
  if (activeDatesInYear.length > 0) {
    trackedFromYm = activeDatesInYear[0].slice(0, 7);
    const startYmd = `${trackedFromYm}-01`;
    const yearEndYmd = `${year}-12-${daysInYearMonth(year, 12)}`;
    const endYmd = todayYmd < yearEndYmd ? todayYmd : yearEndYmd;
    trackedDays = diffDaysInclusive(startYmd, endYmd);
    const spendDays = new Set<string>();
    for (const l of yearLogs) {
      if (l.date >= startYmd && l.date <= endYmd && isCashFlowConsumption(l.type)) {
        spendDays.add(l.date);
      }
    }
    noSpendDays = Math.max(0, trackedDays - spendDays.size);
  }

  const dailyConsumptionAvg = trackedDays > 0 && curMetrics.totalConsumption > 0
    ? curMetrics.totalConsumption / trackedDays
    : 0;
  const dividendCoveredDays =
    annualDividendTwd > 0 && dailyConsumptionAvg > 0
      ? Math.round((annualDividendTwd / dailyConsumptionAvg) * 10) / 10
      : null;

  // Top 5 消費分類
  const topCategories = computeTopExpenseCategories(yearLogs, 5);

  // Top 3 最常出現品項
  const itemAcc = new Map<string, YearlyTopItem>();
  for (const l of yearLogs) {
    if (!isCashFlowConsumption(l.type)) continue;
    const name = String(l.itemName || l.category || '').trim();
    if (!name) continue;
    const prev = itemAcc.get(name) || { itemName: name, count: 0, twdAmount: 0 };
    prev.count += 1;
    prev.twdAmount += Number(l.twdAmount || 0);
    itemAcc.set(name, prev);
  }
  const topItems = [...itemAcc.values()]
    .map((x) => ({ ...x, twdAmount: Math.round(x.twdAmount) }))
    .sort((a, b) => b.count - a.count || b.twdAmount - a.twdAmount)
    .slice(0, 3);

  // 年度最大 #專案標籤
  const yearProjects = buildProjectSummaries(yearLogs, snapshot.settings.projectBudgets)
    .filter((p) => p.txCount > 0 && p.netSpentTwd > 0)
    .sort((a, b) => b.netSpentTwd - a.netSpentTwd || b.txCount - a.txCount);
  const topProject: YearlyTopProject | null = yearProjects[0]
    ? { tag: yearProjects[0].tag, netSpentTwd: yearProjects[0].netSpentTwd, txCount: yearProjects[0].txCount }
    : null;

  const hasActivity = yearLogs.length > 0;
  const remark = pickYearlyRemark(petSkin, hasActivity, savingsRate, netWorthDeltaTwd);
  const companionPose: 'waving' | 'review' =
    !hasActivity || (savingsRate !== null && savingsRate < 15) ? 'review' : 'waving';

  return {
    year,
    totalIncome: Math.round(curMetrics.totalIncome),
    totalConsumption: Math.round(curMetrics.totalConsumption),
    totalInvestment: Math.round(curMetrics.investment),
    savingsRate,
    savingsRateDelta,
    netWorthStartTwd,
    netWorthEndTwd,
    netWorthDeltaTwd,
    netWorthGrowthPct,
    annualDividendTwd,
    dividendCoveredDays,
    noSpendDays,
    trackedDays,
    trackedFromYm,
    topCategories,
    topItems,
    topProject,
    hasActivity,
    remark,
    companionPose,
  };
}
