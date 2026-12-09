import { STOCK_TX_TYPES } from './constants';
import { resolveFxRate, type FxRateSource } from './currency';
import type { ProjectedDividend } from './dividendForecast';
import { roundTo } from './format';
import { computeCustomNetWorth, type NetWorthCustomSelection } from './netWorthCustom';
import type {
  AssetItem,
  CashFlowLog,
  NetWorthHistory,
  RebalanceTargetKind,
  RebalanceTargetRule,
  StockPortfolioSummary,
  StockTransaction,
} from './types';

const YM_PREFIX = /^(\d{4})-(\d{2})-\d{2}$/;

function shiftYearMonth(ym: string, deltaMonths: number): string | null {
  const m = /^(\d{4})-(\d{2})$/.exec(ym.trim());
  if (!m) return null;
  const total = Number(m[1]) * 12 + (Number(m[2]) - 1) + deltaMonths;
  if (total < 0) return '0000-01';
  const y = Math.floor(total / 12);
  const mo = (total % 12) + 1;
  return `${String(y).padStart(4, '0')}-${String(mo).padStart(2, '0')}`;
}

export interface NetWorthTrendPoint {
  yearMonth: string;
  snapshotDate: string;
  totalAssets: number;
  totalLiabilities: number;
  netWorth: number;
  highLiquidityAssets: number;
  investmentAssets: number;
  insuranceAssets: number;
  otherAssets: number;
  savingsRate: number;
  /** v2.11.0: 依自訂勾選計算的淨資產；未傳入勾選或舊快照無法算出時為 null */
  customNetWorth: number | null;
}

export interface NetWorthTrendSummary {
  points: NetWorthTrendPoint[];
  startNetWorth: number;
  endNetWorth: number;
  deltaAmount: number;
  deltaPct: number | null;
  /** v2.11.0: 期間內第一個到最後一個有值的自訂淨資產變化；不足 2 點為 null */
  customDeltaAmount: number | null;
  customDeltaPct: number | null;
  /** 有自訂淨資產數值的點數 */
  customPointCount: number;
  minNetWorth: number;
  maxNetWorth: number;
  maxTotalAssets: number;
}

export function computeNetWorthTrendSeries(
  history: NetWorthHistory[],
  range: '12m' | 'all' = '12m',
  customSelection?: NetWorthCustomSelection | null
): NetWorthTrendSummary {
  const byYm = new Map<string, NetWorthHistory>();
  for (const h of history || []) {
    if (!h || !h.yearMonth) continue;
    const prev = byYm.get(h.yearMonth);
    if (!prev || String(h.updatedAt || '') >= String(prev.updatedAt || '')) {
      byYm.set(h.yearMonth, h);
    }
  }

  const sorted = Array.from(byYm.values()).sort((a, b) => a.yearMonth.localeCompare(b.yearMonth));
  let sliced = sorted;
  if (range === '12m' && sorted.length > 0) {
    const latestYm = sorted[sorted.length - 1].yearMonth;
    const cutoffYm = shiftYearMonth(latestYm, -11);
    sliced = cutoffYm
      ? sorted.filter((h) => h.yearMonth >= cutoffYm)
      : sorted.length > 12
        ? sorted.slice(sorted.length - 12)
        : sorted;
  }

  const points: NetWorthTrendPoint[] = sliced.map((h) => {
    const totalAssets = roundTo(Number(h.totalAssets || 0), 0);
    const totalLiabilities = roundTo(Number(h.totalLiabilities || 0), 0);
    const netWorth = roundTo(Number(h.netWorth ?? totalAssets - totalLiabilities), 0);
    const highLiquidityAssets = Math.max(0, roundTo(Number(h.highLiquidityAssets || 0), 0));
    const investmentAssets = Math.max(0, roundTo(Number(h.investmentAssets || 0), 0));
    const insuranceAssets = Math.max(0, roundTo(Number(h.insuranceAssets || 0), 0));
    const otherAssets = Math.max(
      0,
      roundTo(totalAssets - highLiquidityAssets - investmentAssets - insuranceAssets, 0)
    );
    return {
      yearMonth: h.yearMonth,
      snapshotDate: h.snapshotDate || `${h.yearMonth}-28`,
      totalAssets,
      totalLiabilities,
      netWorth,
      highLiquidityAssets,
      investmentAssets,
      insuranceAssets,
      otherAssets,
      savingsRate: Number.isFinite(Number(h.savingsRate)) ? Number(h.savingsRate) : 0,
      customNetWorth: customSelection ? computeCustomNetWorth(h, customSelection) : null,
    };
  });

  if (!points.length) {
    return {
      points: [],
      startNetWorth: 0,
      endNetWorth: 0,
      deltaAmount: 0,
      deltaPct: null,
      customDeltaAmount: null,
      customDeltaPct: null,
      customPointCount: 0,
      minNetWorth: 0,
      maxNetWorth: 0,
      maxTotalAssets: 0,
    };
  }

  const startNetWorth = points[0].netWorth;
  const endNetWorth = points[points.length - 1].netWorth;
  const deltaAmount = roundTo(endNetWorth - startNetWorth, 0);
  const deltaPct =
    points.length >= 2 && startNetWorth > 0 ? roundTo((deltaAmount / startNetWorth) * 100, 1) : null;

  const customVals = points.map((p) => p.customNetWorth).filter((v): v is number => v !== null);
  let customDeltaAmount: number | null = null;
  let customDeltaPct: number | null = null;
  if (customVals.length >= 2) {
    const first = customVals[0];
    customDeltaAmount = roundTo(customVals[customVals.length - 1] - first, 0);
    customDeltaPct = first > 0 ? roundTo((customDeltaAmount / first) * 100, 1) : null;
  }

  let minNetWorth = points[0].netWorth;
  let maxNetWorth = points[0].netWorth;
  let maxTotalAssets = points[0].totalAssets;
  for (const p of points) {
    if (p.netWorth < minNetWorth) minNetWorth = p.netWorth;
    if (p.netWorth > maxNetWorth) maxNetWorth = p.netWorth;
    if (p.totalAssets > maxTotalAssets) maxTotalAssets = p.totalAssets;
  }

  return {
    points,
    startNetWorth,
    endNetWorth,
    deltaAmount,
    deltaPct,
    customDeltaAmount,
    customDeltaPct,
    customPointCount: customVals.length,
    minNetWorth,
    maxNetWorth,
    maxTotalAssets,
  };
}

export interface DividendDetailItem {
  txId: string;
  assetId: string;
  assetName: string;
  ticker: string;
  date: string;
  currency: string;
  rawAmount: number;
  twdAmount: number;
  usedHistoricalFx: boolean;
  note: string;
}

export interface DividendMonthBucket {
  month: number; // 1..12
  yearMonth: string;
  totalTwd: number;
  count: number;
  items: DividendDetailItem[];
  /** Pkg J1: 預估（尚未入帳）的股利，與已入帳分開 */
  projectedTotalTwd: number;
  projectedItems: ProjectedDividendDetail[];
}

export interface ProjectedDividendDetail {
  assetId: string;
  assetName: string;
  ticker: string;
  date: string;
  currency: string;
  rawAmount: number;
  twdAmount: number;
}

export interface DividendCalendarSummary {
  year: number;
  availableYears: number[];
  months: DividendMonthBucket[];
  annualTotalTwd: number;
  /** 已入帳 + 預估 */
  annualWithProjectedTwd: number;
  projectedCount: number;
  /** 含預估的單月最大值（長條圖比例用） */
  maxMonthWithProjectedTwd: number;
  averageMonthsCount: number;
  monthlyAverageTwd: number;
  maxMonthTwd: number;
  peakMonth: number | null;
  expenseCoveragePct: number | null;
  hasEstimatedFx: boolean;
  txCount: number;
}

export interface DividendCalendarOptions {
  cashflowLogs?: CashFlowLog[];
  referenceDateYmd?: string;
  /** Pkg J1: 所選年度內的預估股利（呼叫端以 projectDividends 計算） */
  projected?: ProjectedDividend[];
  /** Pkg J1: 有預估股利的年度，併入年份選單 */
  projectedYears?: number[];
}

export function computeDividendCalendar(
  assets: AssetItem[],
  transactions: StockTransaction[],
  fxSource: FxRateSource,
  year: number,
  monthlyConsumptionTwd?: number,
  options?: DividendCalendarOptions
): DividendCalendarSummary {
  const assetById = new Map<string, AssetItem>();
  for (const a of assets || []) {
    if (!a || a.deletedAt || a.isWatchlist) continue;
    assetById.set(a.id, a);
  }

  const cashflowById = new Map<string, CashFlowLog>();
  for (const log of options?.cashflowLogs || []) {
    if (!log || log.deletedAt) continue;
    cashflowById.set(log.id, log);
  }

  const yearSet = new Set<number>();
  const months: DividendMonthBucket[] = Array.from({ length: 12 }, (_, idx) => {
    const m = idx + 1;
    return {
      month: m,
      yearMonth: `${year}-${String(m).padStart(2, '0')}`,
      totalTwd: 0,
      count: 0,
      items: [],
      projectedTotalTwd: 0,
      projectedItems: [],
    };
  });

  let txCount = 0;
  let hasEstimatedFx = false;
  for (const tx of transactions || []) {
    if (!tx || tx.deletedAt) continue;
    if (tx.txType !== STOCK_TX_TYPES.CASH_DIVIDEND) continue;
    const rawAmount = Number(tx.totalAmount || 0);
    if (!Number.isFinite(rawAmount) || rawAmount <= 0) continue;
    const asset = assetById.get(tx.assetId);
    if (!asset) continue;

    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(tx.date || '').trim());
    if (!match) continue;
    const txYear = Number(match[1]);
    const txMonth = Number(match[2]);
    if (txMonth < 1 || txMonth > 12) continue;

    yearSet.add(txYear);
    if (txYear !== year) continue;

    const currency = String(asset.currency || 'TWD').toUpperCase();
    let twdAmount: number;
    let usedHistoricalFx = false;
    if (currency === 'TWD') {
      twdAmount = roundTo(rawAmount, 0);
    } else {
      const linkedCf = tx.linkedCashflowId ? cashflowById.get(tx.linkedCashflowId) : undefined;
      if (linkedCf && Number.isFinite(Number(linkedCf.twdAmount)) && Number(linkedCf.twdAmount) > 0) {
        twdAmount = roundTo(Number(linkedCf.twdAmount), 0);
        usedHistoricalFx = true;
      } else {
        const rate = resolveFxRate(currency, fxSource);
        twdAmount = roundTo(rawAmount * rate, 0);
        hasEstimatedFx = true;
      }
    }
    const bucket = months[txMonth - 1];
    bucket.items.push({
      txId: tx.id,
      assetId: asset.id,
      assetName: asset.itemName,
      ticker: asset.ticker || '',
      date: tx.date,
      currency,
      rawAmount,
      twdAmount,
      usedHistoricalFx,
      note: tx.note || '',
    });
    bucket.count += 1;
    txCount += 1;
  }

  let projectedCount = 0;
  for (const p of options?.projected || []) {
    const match = YM_PREFIX.exec(p.date);
    const asset = assetById.get(p.assetId);
    if (!match || !asset || Number(match[1]) !== year) continue;
    const bucket = months[Number(match[2]) - 1];
    if (!bucket) continue;
    bucket.projectedItems.push({
      assetId: asset.id, assetName: asset.itemName, ticker: asset.ticker || '', date: p.date,
      currency: p.currency, rawAmount: p.amountNative, twdAmount: p.twdAmount,
    });
    projectedCount += 1;
  }

  let annualRaw = 0;
  let annualProjectedRaw = 0;
  let maxMonthWithProjectedTwd = 0;
  let maxMonthTwd = 0;
  let peakMonth: number | null = null;
  for (const bucket of months) {
    bucket.items.sort((a, b) => b.date.localeCompare(a.date) || b.twdAmount - a.twdAmount);
    bucket.totalTwd = roundTo(
      bucket.items.reduce((s, it) => s + it.twdAmount, 0),
      0
    );
    bucket.projectedItems.sort((a, b) => a.date.localeCompare(b.date) || b.twdAmount - a.twdAmount);
    bucket.projectedTotalTwd = roundTo(bucket.projectedItems.reduce((s, it) => s + it.twdAmount, 0), 0);
    annualRaw += bucket.totalTwd;
    annualProjectedRaw += bucket.projectedTotalTwd;
    maxMonthWithProjectedTwd = Math.max(maxMonthWithProjectedTwd, bucket.totalTwd + bucket.projectedTotalTwd);
    if (bucket.totalTwd > maxMonthTwd) {
      maxMonthTwd = bucket.totalTwd;
      peakMonth = bucket.month;
    }
  }

  let averageMonthsCount = 12;
  let ytdCutoffYmd: string | null = null;
  if (options?.referenceDateYmd) {
    const refTrimmed = options.referenceDateYmd.trim();
    const refMatch = /^(\d{4})-(\d{2})-\d{2}$/.exec(refTrimmed);
    if (refMatch) {
      const refYear = Number(refMatch[1]);
      const refMonth = Number(refMatch[2]);
      if (year === refYear && refMonth >= 1 && refMonth <= 12) {
        averageMonthsCount = refMonth;
        ytdCutoffYmd = refTrimmed;
      }
    }
  }

  const annualTotalTwd = roundTo(annualRaw, 0);
  const averageNumeratorTwd = ytdCutoffYmd
    ? roundTo(
        months.reduce(
          (sum, b) =>
            sum +
            b.items.reduce((s, it) => (it.date <= ytdCutoffYmd! ? s + it.twdAmount : s), 0),
          0
        ),
        0
      )
    : annualTotalTwd;
  const monthlyAverageTwd = roundTo(averageNumeratorTwd / averageMonthsCount, 0);
  const cons = Number(monthlyConsumptionTwd || 0);
  const expenseCoveragePct =
    Number.isFinite(cons) && cons > 0 ? roundTo((monthlyAverageTwd / cons) * 100, 1) : null;

  yearSet.add(year);
  for (const y of options?.projectedYears || []) yearSet.add(y);
  const availableYears = Array.from(yearSet).sort((a, b) => b - a);

  return {
    year,
    availableYears,
    months,
    annualTotalTwd,
    annualWithProjectedTwd: roundTo(annualTotalTwd + annualProjectedRaw, 0),
    projectedCount,
    maxMonthWithProjectedTwd,
    averageMonthsCount,
    monthlyAverageTwd,
    maxMonthTwd,
    peakMonth,
    expenseCoveragePct,
    hasEstimatedFx,
    txCount,
  };
}

export type RebalanceMode = 'buy_only' | 'full';

export interface RebalanceRow {
  key: string;
  label: string;
  currentValueTwd: number;
  currentPct: number;
  targetPct: number;
  driftPct: number;
  targetValueAfterTwd: number;
  actionTwd: number;
  postValueTwd: number;
  postPct: number;
  isUntargeted: boolean;
  isMissingHolding: boolean;
}

export interface RebalancePlan {
  mode: RebalanceMode;
  kind: RebalanceTargetKind;
  excludeUntargeted: boolean;
  currentTotalTwd: number;
  newContributionTwd: number;
  projectedTotalTwd: number;
  targetPctSum: number;
  isValidTargets: boolean;
  rows: RebalanceRow[];
  totalBuyTwd: number;
  totalSellTwd: number;
}

export interface RebalancePlanOptions {
  excludeUntargeted?: boolean;
}

/**
 * Largest-remainder integer allocation: rounds `ideals` to integers whose exact sum equals `targetSum`.
 * Preserves sign constraints when all ideals >= 0.
 */
function roundToExactSum(ideals: number[], targetSum: number): number[] {
  const targetInt = roundTo(targetSum, 0);
  const floors = ideals.map((v) => Math.floor(v));
  const fracs = ideals.map((v, i) => ({ i, frac: v - floors[i] }));
  let diff = targetInt - floors.reduce((s, x) => s + x, 0);
  if (diff > 0) {
    fracs.sort((a, b) => b.frac - a.frac || a.i - b.i);
    for (let k = 0; k < diff && k < fracs.length; k++) {
      floors[fracs[k].i] += 1;
    }
  } else if (diff < 0) {
    fracs.sort((a, b) => a.frac - b.frac || a.i - b.i);
    for (let k = 0; k < -diff && k < fracs.length; k++) {
      floors[fracs[k].i] -= 1;
    }
  }
  return floors.map((v) => (Object.is(v, -0) ? 0 : v));
}

export function computeRebalancePlan(
  portfolio: StockPortfolioSummary,
  rules: RebalanceTargetRule[],
  kind: RebalanceTargetKind,
  newContributionTwd: number,
  mode: RebalanceMode = 'buy_only',
  options?: RebalancePlanOptions
): RebalancePlan {
  const contribution = Math.max(0, roundTo(Number(newContributionTwd || 0), 0));
  const excludeUntargeted = Boolean(options?.excludeUntargeted);
  const kindRules = (rules || []).filter((r) => r.kind === kind);
  const targetPctSum = roundTo(
    kindRules.reduce((s, r) => s + Number(r.targetPct || 0), 0),
    2
  );
  const isValidTargets = kindRules.length > 0 && Math.abs(targetPctSum - 100) <= 0.01;

  // Aggregate current holdings by key
  const buckets = new Map<
    string,
    {
      key: string;
      label: string;
      currentValueTwd: number;
      targetPct: number;
      isUntargeted: boolean;
      matchedHolding: boolean;
    }
  >();

  for (const r of kindRules) {
    buckets.set(r.key, {
      key: r.key,
      label: r.label || r.key,
      currentValueTwd: 0,
      targetPct: roundTo(Number(r.targetPct || 0), 2),
      isUntargeted: false,
      matchedHolding: false,
    });
  }

  for (const pos of portfolio?.positions || []) {
    const val = Math.max(0, roundTo(Number(pos.marketValueTwd || 0), 0));
    const key =
      kind === 'category'
        ? String(pos.asset.stockCategory || '').trim() || '未分類'
        : pos.asset.id;
    const defaultLabel =
      kind === 'category'
        ? key
        : pos.asset.ticker
          ? `${pos.asset.itemName} (${pos.asset.ticker})`
          : pos.asset.itemName;

    // For ticker mode, also match if rule key equals ticker code
    let resolvedKey = key;
    if (kind === 'ticker' && !buckets.has(key) && pos.asset.ticker) {
      const upperTicker = pos.asset.ticker.trim().toUpperCase();
      for (const rk of buckets.keys()) {
        if (rk.trim().toUpperCase() === upperTicker) {
          resolvedKey = rk;
          break;
        }
      }
    }

    const existing = buckets.get(resolvedKey);
    if (existing) {
      existing.currentValueTwd = roundTo(existing.currentValueTwd + val, 0);
      existing.matchedHolding = true;
    } else {
      buckets.set(resolvedKey, {
        key: resolvedKey,
        label: defaultLabel,
        currentValueTwd: val,
        targetPct: 0,
        isUntargeted: true,
        matchedHolding: true,
      });
    }
  }

  const list = Array.from(buckets.values());
  const currentTotalTwd = roundTo(
    list.reduce((s, b) => s + b.currentValueTwd, 0),
    0
  );
  const projectedTotalTwd = roundTo(currentTotalTwd + contribution, 0);

  const targetedCurrentTwd = roundTo(
    list.reduce((s, b) => s + (b.isUntargeted ? 0 : b.currentValueTwd), 0),
    0
  );
  const effectiveCurrentBase = excludeUntargeted ? targetedCurrentTwd : currentTotalTwd;
  const effectiveProjectedBase = roundTo(effectiveCurrentBase + contribution, 0);

  let actions: number[] = list.map(() => 0);

  if (isValidTargets) {
    if (mode === 'full') {
      if (excludeUntargeted) {
        const targetedIndices: number[] = [];
        list.forEach((b, i) => {
          if (!b.isUntargeted) targetedIndices.push(i);
        });
        const ideals = targetedIndices.map(
          (i) => effectiveProjectedBase * (list[i].targetPct / 100) - list[i].currentValueTwd
        );
        const rounded = roundToExactSum(ideals, contribution);
        targetedIndices.forEach((idx, pos) => {
          actions[idx] = rounded[pos];
        });
      } else {
        const ideals = list.map((b) => projectedTotalTwd * (b.targetPct / 100) - b.currentValueTwd);
        actions = roundToExactSum(ideals, contribution);
      }
    } else if (contribution > 0) {
      // buy_only water-fill: never sell overweight buckets; distribute 100% of `contribution` to most-underweight targets
      const activeIndices = new Set<number>();
      list.forEach((b, i) => {
        if (b.targetPct > 0) activeIndices.add(i);
      });

      let impliedTotal = 0;
      while (activeIndices.size > 0) {
        let sumCurrent = 0;
        let sumWeight = 0;
        for (const idx of activeIndices) {
          sumCurrent += list[idx].currentValueTwd;
          sumWeight += list[idx].targetPct / 100;
        }
        if (sumWeight <= 0) break;
        impliedTotal = (sumCurrent + contribution) / sumWeight;

        const overweight: number[] = [];
        for (const idx of activeIndices) {
          const desired = impliedTotal * (list[idx].targetPct / 100);
          if (list[idx].currentValueTwd > desired + 1e-9) {
            overweight.push(idx);
          }
        }
        if (overweight.length === 0) break;
        for (const idx of overweight) activeIndices.delete(idx);
      }

      if (activeIndices.size > 0) {
        const activeArr = Array.from(activeIndices);
        const ideals = activeArr.map((idx) =>
          Math.max(0, impliedTotal * (list[idx].targetPct / 100) - list[idx].currentValueTwd)
        );
        const rounded = roundToExactSum(ideals, contribution);
        activeArr.forEach((idx, pos) => {
          actions[idx] = Math.max(0, rounded[pos]);
        });
      }
    }
  }

  let totalBuyTwd = 0;
  let totalSellTwd = 0;
  const rows: RebalanceRow[] = list.map((b, i) => {
    const actionTwd = actions[i] || 0;
    if (actionTwd > 0) totalBuyTwd += actionTwd;
    else if (actionTwd < 0) totalSellTwd += Math.abs(actionTwd);

    const isExcludedRow = excludeUntargeted && b.isUntargeted;
    const pctBaseCur = isExcludedRow ? currentTotalTwd : effectiveCurrentBase;
    const pctBasePost = isExcludedRow ? projectedTotalTwd : effectiveProjectedBase;
    const currentPct = pctBaseCur > 0 ? roundTo((b.currentValueTwd / pctBaseCur) * 100, 1) : 0;
    const postValueTwd = roundTo(b.currentValueTwd + actionTwd, 0);
    const postPct = pctBasePost > 0 ? roundTo((postValueTwd / pctBasePost) * 100, 1) : 0;
    const targetValueAfterTwd = isExcludedRow
      ? b.currentValueTwd
      : roundTo(effectiveProjectedBase * (b.targetPct / 100), 0);
    const driftPct = isExcludedRow ? 0 : roundTo(currentPct - b.targetPct, 1);

    return {
      key: b.key,
      label: b.label,
      currentValueTwd: b.currentValueTwd,
      currentPct,
      targetPct: b.targetPct,
      driftPct,
      targetValueAfterTwd,
      actionTwd,
      postValueTwd,
      postPct,
      isUntargeted: b.isUntargeted,
      isMissingHolding: kind === 'ticker' && !b.isUntargeted && !b.matchedHolding,
    };
  });

  rows.sort((a, b) => {
    if (a.isUntargeted !== b.isUntargeted) return a.isUntargeted ? 1 : -1;
    return b.targetPct - a.targetPct || b.currentValueTwd - a.currentValueTwd;
  });

  return {
    mode,
    kind,
    excludeUntargeted,
    currentTotalTwd,
    newContributionTwd: contribution,
    projectedTotalTwd,
    targetPctSum,
    isValidTargets,
    rows,
    totalBuyTwd: roundTo(totalBuyTwd, 0),
    totalSellTwd: roundTo(totalSellTwd, 0),
  };
}
