import { summarizeCashAccounts } from '../../../shared/cashAccounts';
import { shouldShowTaxSeasonBanner } from '../../../shared/dividendTax';
import { renderCashflowForecast } from './cashflowForecastUi';
import { openDividendTaxModal } from './dividendTaxEntry';
import { renderInsightsCard } from './insightsEntry';
import { openAccountTransferModal } from './assetEntries';
/**
 * v2.2.0 簡潔版「首頁」：本月還可以花（或非預算帳本的本月淨結餘）、收入／總支出／儲蓄率三個數字、最近 5 筆交易。
 * 數字的算法與記帳分頁的預算卡相同（aggregatePeriodMetrics + 當月在期間內的攤提）。
 */
import { renderHomeMemos } from './memoWidgets';
import { initHomeAlerts, syncHomeAlerts } from './homeAlerts';
import { renderCategoryBudgetBars } from './categoryBudgetUi';
import { computeBudgetUsage, describeBudgetUsage, resolveLedgerBudgetScope } from '../../../shared/budget';
import { ALL_CASHFLOW_TYPES, DEFAULT_LEDGER_ID } from '../../../shared/constants';
import { remainingDaysInMonth, todayInTimeZone } from '../../../shared/dates';
import {
  aggregatePeriodMetrics,
  computeSinkingReserveForMonth,
  computeStockPortfolioSummary,
  getEffectiveLedgerId,
  isCashFlowConsumption,
} from '../../../shared/calculations';
import { computeTopExpenseCategories } from '../../../shared/ledgerGrouping';
import type { CashFlowLog } from '../../../shared/types';
import { el, fmtMoney, fmtPct } from './helpers';
import { renderLedgerSwitcherBar, getActiveLedgers, resolveActiveLedger } from './ledgerUi';
import { createLedgerRow, getSelectedYearMonth, linkableAccountNames } from './logTab';
import { createDefaultLedgerSearchState, type UiContext } from './state';

const RECENT_COUNT = 5;
const TAX_SEASON_DISMISS_KEY = 'finance_tax_season_banner_dismissed_year';

function renderTaxSeasonBanner(ctx: UiContext, todayYmd: string): void {
  const banner = document.getElementById('homeTaxSeasonBanner');
  if (!banner) return;
  let dismissedYear: number | null = null;
  try {
    const raw = localStorage.getItem(TAX_SEASON_DISMISS_KEY);
    if (raw) {
      const n = Number(raw);
      if (Number.isInteger(n)) dismissedYear = n;
    }
  } catch {
    /* ignore storage restrictions */
  }
  const check = shouldShowTaxSeasonBanner(todayYmd, dismissedYear);
  if (!check.show) {
    banner.hidden = true;
    banner.replaceChildren();
    return;
  }
  banner.hidden = false;
  banner.replaceChildren();

  const textBtn = document.createElement('button');
  textBtn.type = 'button';
  textBtn.className = 'tax-season-banner-cta';
  textBtn.textContent = '💰 報稅季：看看股利怎麼計稅比較划算';
  textBtn.addEventListener('click', () => openDividendTaxModal(ctx, check.filingIncomeYear));

  const dismissBtn = document.createElement('button');
  dismissBtn.type = 'button';
  dismissBtn.className = 'tax-season-banner-close';
  dismissBtn.setAttribute('aria-label', '關閉報稅季提示');
  dismissBtn.textContent = '✕';
  dismissBtn.addEventListener('click', () => {
    try {
      localStorage.setItem(TAX_SEASON_DISMISS_KEY, String(check.calendarYear));
    } catch {
      /* ignore */
    }
    banner.hidden = true;
    banner.replaceChildren();
  });

  banner.appendChild(textBtn);
  banner.appendChild(dismissBtn);
}

export function renderHomeTab(ctx: UiContext): void {
  const snap = ctx.engine.getSnapshot();
  const ledgers = getActiveLedgers(ctx);
  const activeLedger = resolveActiveLedger(ctx);
  const masked = ctx.state.masked;
  // v2.63.0（Pkg M2）: 情境警示同時只展開一張，其餘收成晶片（§4.3a）
  initHomeAlerts();
  renderCashflowForecast(ctx, activeLedger, 'homeForecastWarnings', (accountId, amount) =>
    openAccountTransferModal(ctx, undefined, { accountId, amount })
  );
  renderInsightsCard(ctx, 'homeInsightsCard', activeLedger.id);
  const ym = getSelectedYearMonth(ctx.state.selectedYear, ctx.state.selectedMonth);
  const today = todayInTimeZone();
  renderTaxSeasonBanner(ctx, today);

  renderLedgerSwitcherBar(ctx, el('homeLedgerBar'), {
    mode: 'single',
    selectedValue: activeLedger.id,
    onSelect: (nextId) => {
      ctx.state.activeLedgerId = nextId;
      localStorage.setItem('finance_active_ledger_id', nextId);
      ctx.state.logLinkedAccountTouched = false;
      ctx.state.ledgerPage = 1;
      ctx.renderAll();
    },
  });
  // v2.62.0: 只有一本非共享帳本時不需要切換列；建立第二本後自動出現（§4.1-2）
  el('homeLedgerBar').hidden = ledgers.length <= 1 && !ledgers[0]?.isShared;

  const ledgerLogs = snap.cashflowLogs.filter((l) => !l.deletedAt && getEffectiveLedgerId(l) === activeLedger.id);
  const monthLogs = ledgerLogs.filter((l) => l.yearMonth === ym);
  const isDefaultLedger = activeLedger.id === DEFAULT_LEDGER_ID;
  const monthlySinking = isDefaultLedger ? computeSinkingReserveForMonth(snap.sinkingItems, ym) : 0;
  const monthly = aggregatePeriodMetrics(monthLogs, monthlySinking, isDefaultLedger, isDefaultLedger ? snap.sinkingItems : undefined);
  const budget = isDefaultLedger ? snap.settings.monthlyDailyBudget : Number(activeLedger.monthlyDailyBudget || 0);
  const hasBudget = isDefaultLedger || budget > 0;
  const monthNum = Number(ym.slice(5, 7));
  const daysLeft = remainingDaysInMonth(ym, today);
  el('homeCurrentMonthBtn').hidden = daysLeft !== null;
  el('homeMonthlyWrappedBtn').hidden = daysLeft === null || daysLeft > 3;

  const track = el('homeHeroTrack');
  const valueEl = el('homeHeroValue');
  if (hasBudget) {
    // v2.4.0: 預算池
    const usage = computeBudgetUsage(monthly, resolveLedgerBudgetScope(activeLedger, snap.settings.budgetScope));
    const remaining = Math.round(budget - usage.spent);
    const usagePct = budget > 0 ? (usage.spent / budget) * 100 : 0;
    const breakdown = describeBudgetUsage(usage, (n) => fmtMoney(n, masked, ''));
    const breakdownEl = el('homeHeroBreakdown');
    breakdownEl.textContent = breakdown ? `＝ ${breakdown}` : '';
    breakdownEl.style.display = breakdown ? '' : 'none';
    el('homeHeroTitle').textContent = `${monthNum} 月還可以花`;
    el('homeHeroMeta').textContent = daysLeft !== null ? `剩 ${daysLeft} 天` : ym;
    valueEl.textContent = fmtMoney(remaining, masked);
    valueEl.style.color = remaining < 0 ? 'var(--neg)' : 'var(--text)';
    track.style.display = '';
    const fill = el('homeHeroFill');
    fill.style.width = Math.min(100, Math.max(0, usagePct)) + '%';
    fill.className = 'progress-fill' + (usagePct >= 100 ? ' over' : usagePct >= 80 ? ' warn' : '');
    el('homeHeroSpent').textContent = `已花 ${fmtMoney(usage.spent, masked, '')} ／ 預算 ${fmtMoney(budget, masked, '')}`;
    el('homeHeroDaily').textContent =
      daysLeft !== null && remaining > 0 ? `每日可用 ${fmtMoney(Math.floor(remaining / daysLeft), masked, '')}` : '';
  } else {
    const outflow = Math.round(monthly.totalConsumption + monthly.investment);
    const net = Math.round(monthly.totalIncome - outflow);
    el('homeHeroBreakdown').style.display = 'none';
    el('homeHeroTitle').textContent = `${activeLedger.name} · ${monthNum} 月淨結餘`;
    el('homeHeroMeta').textContent = daysLeft !== null ? `剩 ${daysLeft} 天` : ym;
    valueEl.textContent = fmtMoney(net, masked);
    valueEl.style.color = net < 0 ? 'var(--neg)' : 'var(--text)';
    track.style.display = 'none';
    el('homeHeroSpent').textContent = `收入 ${fmtMoney(monthly.totalIncome, masked, '')} ／ 支出 ${fmtMoney(outflow, masked, '')}`;
    el('homeHeroDaily').textContent = '';
  }

  const stats = el('homeStats');
  stats.innerHTML = '';
  const tiles: Array<{ label: string; value: string; color?: string }> = [
    { label: '收入', value: fmtMoney(monthly.totalIncome, masked, '') },
    { label: '總支出', value: fmtMoney(monthly.totalConsumption, masked, '') },
    {
      label: '儲蓄率',
      value: masked ? '••%' : monthly.totalIncome > 0 ? fmtPct(monthly.savingsRate, 0) : '—',
      color: monthly.totalIncome > 0 && monthly.savingsRate > 0 ? 'var(--pos)' : undefined,
    },
  ];
  for (const t of tiles) {
    const box = document.createElement('div');
    box.className = 'home-stat';
    const lbl = document.createElement('span');
    lbl.className = 'home-stat-label';
    lbl.textContent = t.label;
    const val = document.createElement('span');
    val.className = 'home-stat-value';
    val.textContent = t.value;
    if (t.color) val.style.color = t.color;
    box.appendChild(lbl);
    box.appendChild(val);
    stats.appendChild(box);
  }

  renderHomeExpenseCategories(ctx, monthLogs);
  const homeCatBudgets = document.getElementById('homeCategoryBudgets');
  if (isDefaultLedger) {
    renderCategoryBudgetBars(ctx, homeCatBudgets, monthLogs, {
      sinkingItems: snap.sinkingItems,
      useSinkingCoverage: true,
      onlyAlerting: true,
      maxItems: 4,
    });
  } else if (homeCatBudgets) {
    homeCatBudgets.hidden = true;
  }
  renderHomeMemos(ctx);

  const recent = monthLogs
    .slice()
    .sort((a, b) => b.date.localeCompare(a.date) || String(b.createdAt).localeCompare(String(a.createdAt)))
    .slice(0, RECENT_COUNT);
  const list = el('homeRecentList');
  list.innerHTML = '';
  if (!recent.length) {
    const e = document.createElement('div');
    e.className = 'list-empty';
    e.textContent = '這個月還沒有流水帳紀錄';
    list.appendChild(e);
  } else {
    const names = linkableAccountNames(snap);
    const ledgerNames = new Map(ledgers.map((l) => [l.id, l.name]));
    for (const item of recent) list.appendChild(createLedgerRow(ctx, item, names, [], ledgerNames));
  }
  syncHomeAlerts();
}

function renderHomeExpenseCategories(ctx: UiContext, logs: CashFlowLog[]): void {
  const card = el('homeExpenseCategories');
  const shares = computeTopExpenseCategories(logs);
  card.replaceChildren();
  card.hidden = shares.length === 0;
  if (!shares.length) return;

  const bar = document.createElement('div');
  bar.className = 'home-expense-bar';
  const legend = document.createElement('div');
  legend.className = 'home-expense-legend';
  for (const [index, item] of shares.entries()) {
    const goToCategory = () => {
      ctx.state.ledgerSearch = {
        ...createDefaultLedgerSearchState(),
        category: item.category,
        types: ALL_CASHFLOW_TYPES.filter(isCashFlowConsumption),
      };
      ctx.state.ledgerPage = 1;
      ctx.navigateToTab('log');
      ctx.renderAll();
    };
    const segment = document.createElement('button');
    segment.type = 'button';
    segment.className = `home-expense-color-${index}`;
    segment.style.flexBasis = ctx.state.masked ? `${100 / shares.length}%` : `${item.percent}%`;
    segment.setAttribute('aria-label', `篩選「${item.category}」`);
    segment.addEventListener('click', goToCategory);
    bar.appendChild(segment);

    const label = document.createElement('button');
    label.type = 'button';
    label.className = 'mini-seg-btn';
    const swatch = document.createElement('span');
    swatch.className = `cal-dot home-expense-color-${index}`;
    label.appendChild(swatch);
    label.appendChild(document.createTextNode(item.category + (ctx.state.masked ? '' : ` ${fmtPct(item.percent, 0)}`)));
    label.addEventListener('click', goToCategory);
    legend.appendChild(label);
  }
  card.appendChild(bar);
  card.appendChild(legend);
}

/** v2.2.0 簡潔版資產頁的「投資持股」入口列 */
/** v2.35.0: 簡潔版資產頁「現金與活存」列（帳本範圍同資產頁） */
export function renderSimpleAccountsRow(ctx: UiContext): void {
  const valueEl = document.getElementById('simpleAccountsValue');
  if (!valueEl) return;
  const snap = ctx.engine.getSnapshot();
  const raw = ctx.state.assetsLedgerScope || 'net_worth';
  const scope =
    raw === 'net_worth' || raw === 'all' || (snap.ledgers || []).some((l) => l.id === raw && !l.deletedAt) ? raw : 'net_worth';
  const { count, totalTwd } = summarizeCashAccounts(snap, scope);
  el('simpleAccountsCount').textContent = count ? `${count} 個帳戶` : '';
  valueEl.textContent = count ? fmtMoney(totalTwd, ctx.state.masked) : '';
}

export function renderSimpleStocksRow(ctx: UiContext): void {
  const valueEl = document.getElementById('simpleStocksValue');
  if (!valueEl) return;
  const snap = ctx.engine.getSnapshot();
  const masked = ctx.state.masked;
  const p = computeStockPortfolioSummary(snap.assetItems, snap.stockTransactions || [], snap.settings);
  el('simpleStocksCount').textContent = p.positions.length ? `${p.positions.length} 檔` : '';
  if (!p.positions.length) {
    valueEl.textContent = '';
    el('simpleStocksSub').textContent = '尚無持股，點此新增持股與觀察清單';
    return;
  }
  valueEl.textContent = fmtMoney(p.totalMarketValueTwd, masked);
  const parts: string[] = [];
  if (p.totalDailyChangePct !== null) parts.push(`今日 ${fmtPct(p.totalDailyChangePct, 1, true)}`);
  if (p.hasAnyCostBasis) parts.push(`含息報酬 ${fmtPct(p.totalReturnRoiPct, 1, true)}`);
  el('simpleStocksSub').textContent = parts.length ? parts.join(' · ') : '市值、損益、配息與再平衡';
}
