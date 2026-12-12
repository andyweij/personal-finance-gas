import { computeStockPortfolioSummary, computeWatchlistSummary } from '../../../shared/calculations';
import { getCurrentUiVariant } from './uiVariant';
import { el, fmtMoney, fmtPct } from './helpers';
import { renderDividendCalendarCard } from './dividendCalendarUi';
import { renderRebalanceCard } from './rebalanceUi';
import { renderReorderList } from './reorderHelper';
import { renderStockChartCard } from './stockCharts';
import type { UiContext } from './state';
import { openStockBaselineModal } from './stocks/baselineModal';
import { openStockCategoryManagerModal } from './stocks/categoryModals';
import { fmtPrice, fmtQuoteTimestamp, fmtShares, fmtSignedCurrency, fmtSignedPct } from './stocks/format';
import { renderStockFlipCard, renderStockPositionCard } from './stocks/holdingCard';
import { renderWatchlistCard, renderWatchlistFlipCard } from './stocks/watchlistCard';
import { openWatchlistModal } from './stocks/watchlistModal';

export { openStockBaselineModal } from './stocks/baselineModal';
export { openQuickStockCategoryPicker, openStockCategoryManagerModal } from './stocks/categoryModals';
export { openStockDividendModal } from './stocks/dividendModal';
export { fmtQuoteTimestamp } from './stocks/format';
export { openStockHistoryModal } from './stocks/historyModal';
export { getAllStockCategories, getOrderedStockIds, getOrderedWatchlistIds } from './stocks/ordering';
export { openStockTradeModal } from './stocks/tradeModal';
export { openWatchlistModal } from './stocks/watchlistModal';

export function renderStocksTab(ctx: UiContext): void {
  const snap = ctx.engine.getSnapshot();
  const portfolio = computeStockPortfolioSummary(
    snap.assetItems,
    snap.stockTransactions || [],
    snap.settings
  );
  const watchlist = computeWatchlistSummary(snap.assetItems);
  const masked = ctx.state.masked;
  const viewMode = ctx.state.stockPriceViewMode;
  const cardMode = ctx.state.stockCardDisplayMode;
  const subtab = ctx.state.stocksSubtab;

  document.querySelectorAll<HTMLButtonElement>('#stockViewModeToggle .mini-seg-btn').forEach((b) => {
    b.classList.toggle('active', b.dataset.stockView === viewMode);
  });
  document.querySelectorAll<HTMLButtonElement>('#stockCardModeToggle .mini-seg-btn').forEach((b) => {
    b.classList.toggle('active', b.dataset.cardMode === cardMode);
  });
  document.querySelectorAll<HTMLButtonElement>('#stocksSubtabBar [data-stocks-sub]').forEach((b) => {
    b.classList.toggle('active', b.dataset.stocksSub === subtab);
  });

  el('stocksCountBadge').textContent = `${portfolio.positions.length} 檔`;
  el('stocksHoldingsSubBadge').textContent = String(portfolio.positions.length);
  el('stocksWatchlistSubBadge').textContent = String(watchlist.items.length);
  el('stocksMarketValueHero').textContent = fmtMoney(portfolio.totalMarketValueTwd, masked);

  // Hero today's total daily PnL badge
  const heroDailyBadge = el('stocksHeroDailyBadge');
  if (portfolio.totalDailyPnlTwd !== null && portfolio.totalDailyChangePct !== null) {
    heroDailyBadge.style.display = 'inline-flex';
    const dirCls =
      portfolio.totalDailyPnlTwd > 0 ? 'pos' : portfolio.totalDailyPnlTwd < 0 ? 'neg' : 'flat';
    heroDailyBadge.className = `daily-change-pill ${dirCls} tnum`;
    const arrow =
      portfolio.totalDailyPnlTwd > 0 ? '▲' : portfolio.totalDailyPnlTwd < 0 ? '▼' : '▬';
    heroDailyBadge.textContent = masked
      ? `今日 ${arrow} •••`
      : `今日 ${arrow} ${fmtSignedCurrency(portfolio.totalDailyPnlTwd, 'TWD', false)} (${fmtSignedPct(portfolio.totalDailyChangePct, false, 2)})`;
  } else {
    heroDailyBadge.style.display = 'none';
  }

  // Latest stock quote & FX updated timestamp bar
  const latestStockTs = [portfolio.latestPriceUpdatedAt, watchlist.latestPriceUpdatedAt]
    .filter((v): v is string => Boolean(v))
    .sort()
    .pop() || null;
  const fxTs = snap.settings.fxUpdatedAt || null;
  const updatedBar = el('stocksQuoteUpdatedBar');
  if (latestStockTs || fxTs) {
    const parts: string[] = [];
    if (latestStockTs) parts.push(`股價更新：${fmtQuoteTimestamp(latestStockTs)}`);
    if (fxTs) parts.push(`匯率更新：${fmtQuoteTimestamp(fxTs)}`);
    updatedBar.textContent = parts.join(' · ');
  } else {
    updatedBar.textContent = '股價尚未更新 · 點右側「更新報價」同步最新行情與昨收';
  }

  const priceOnlyEl = el('stocksPricePnlText');
  const priceOnlySubEl = el('stocksPricePnlSub');
  const divAdjEl = el('stocksDivPnlText');
  const divAdjSubEl = el('stocksDivPnlSub');

  if (!portfolio.hasAnyCostBasis) {
    priceOnlyEl.textContent = '尚未設定成本';
    priceOnlyEl.style.color = 'var(--text-muted)';
    priceOnlySubEl.textContent = '點各檔「設成本」即可計算';
    divAdjEl.textContent = fmtMoney(portfolio.totalCashDividendsTwd, masked);
    divAdjEl.style.color = 'var(--text-secondary)';
    divAdjSubEl.textContent = '累計現金配息';
  } else {
    const pSign = portfolio.totalUnrealizedPnlTwd > 0 ? '+' : '';
    priceOnlyEl.textContent = masked
      ? 'NT$ •••••'
      : `${pSign}${fmtMoney(portfolio.totalUnrealizedPnlTwd, false)} (${fmtSignedPct(portfolio.totalUnrealizedRoiPct, false)})`;
    priceOnlyEl.style.color =
      portfolio.totalUnrealizedPnlTwd > 0
        ? 'var(--stock-pos)'
        : portfolio.totalUnrealizedPnlTwd < 0
          ? 'var(--stock-neg)'
          : 'var(--text)';
    priceOnlySubEl.textContent = `投入成本 ${fmtMoney(portfolio.totalCostBasisTwd, masked)}`;

    const dSign = portfolio.totalReturnPnlTwd > 0 ? '+' : '';
    divAdjEl.textContent = masked
      ? 'NT$ •••••'
      : `${dSign}${fmtMoney(portfolio.totalReturnPnlTwd, false)} (${fmtSignedPct(portfolio.totalReturnRoiPct, false)})`;
    divAdjEl.style.color =
      portfolio.totalReturnPnlTwd > 0
        ? 'var(--stock-pos)'
        : portfolio.totalReturnPnlTwd < 0
          ? 'var(--stock-neg)'
          : 'var(--text)';
    const realizedSuffix =
      portfolio.totalRealizedPnlTwd !== 0
        ? ` · 已實現 ${fmtSignedCurrency(portfolio.totalRealizedPnlTwd, 'TWD', masked)}`
        : '';
    divAdjSubEl.textContent = `累計配息 ${fmtMoney(portfolio.totalCashDividendsTwd, masked)}${realizedSuffix}`;
  }

  // Overall cost recovery bar
  const recoveryBar = el('stocksRecoveryFill');
  const recoveryPctText = el('stocksRecoveryPctText');
  const unrecoveredText = el('stocksUnrecoveredText');
  recoveryBar.style.width = `${Math.min(100, Math.max(0, portfolio.overallCostRecoveryPct))}%`;
  recoveryBar.style.background =
    portfolio.overallCostRecoveryPct >= 100 ? 'var(--stock-pos-bar)' : 'var(--primary)';
  recoveryPctText.textContent = `整體配息回本：${fmtPct(portfolio.overallCostRecoveryPct, 1)}`;
  if (!portfolio.hasAnyCostBasis) {
    unrecoveredText.textContent = '尚未設定成本';
  } else if (portfolio.totalUnrecoveredCostTwd === 0 && portfolio.totalCashDividendsTwd > 0) {
    unrecoveredText.textContent =
      portfolio.totalExcessRecoveredCashTwd > 0
        ? `已回本！超額回收 +${fmtMoney(portfolio.totalExcessRecoveredCashTwd, masked)}`
        : '剩餘未回本 NT$ 0（已回本）';
  } else {
    unrecoveredText.textContent = `未回本成本 ${fmtMoney(portfolio.totalUnrecoveredCostTwd, masked)}`;
  }

  // Render stock allocation chart, dividend calendar, and rebalance cards (holdings only)
  const chartCard = el('stocksChartCard');
  const dividendCard = el('stocksDividendCard');
  const dividendTaxBtn = document.getElementById('openDividendTaxBtn');
  const rebalanceCard = el('stocksRebalanceCard');
  if (subtab === 'holdings') {
    renderStockChartCard(ctx, portfolio, chartCard, {
      onManageCategories: () => openStockCategoryManagerModal(ctx, () => renderStocksTab(ctx)),
    });
    renderDividendCalendarCard(ctx, dividendCard);
    if (dividendTaxBtn) dividendTaxBtn.style.display = '';
    renderRebalanceCard(ctx, portfolio, rebalanceCard);
  } else {
    chartCard.style.display = 'none';
    dividendCard.style.display = 'none';
    if (dividendTaxBtn) dividendTaxBtn.style.display = 'none';
    rebalanceCard.style.display = 'none';
  }

  // 經典版的「股利稅務試算」按鈕即使沒有持股也照常顯示；簡潔版由 CSS 隱藏（入口在「更多」）
  const analyticsParts = [chartCard, dividendCard, rebalanceCard];
  if (dividendTaxBtn && getCurrentUiVariant() !== 'simple') analyticsParts.push(dividendTaxBtn);
  syncStocksAnalyticsSection(analyticsParts);

  // Action button label & reorder button visibility
  const addBtn = el<HTMLButtonElement>('addStockBtn');
  addBtn.textContent = subtab === 'watchlist' ? '+ 新增觀察' : '+ 新增持股';

  const reorderBtn = el<HTMLButtonElement>('reorderStocksBtn');
  const isReorderingHoldings = ctx.state.reorderSection === 'stocks';
  const isReorderingWatchlist = ctx.state.reorderSection === 'watchlist';
  if (subtab === 'holdings') {
    reorderBtn.style.display = portfolio.positions.length >= 2 && !isReorderingHoldings ? '' : 'none';
  } else {
    reorderBtn.style.display = watchlist.items.length >= 2 && !isReorderingWatchlist ? '' : 'none';
  }

  const portfolioList = el('stocksPortfolioList');
  const watchlistList = el('stocksWatchlistList');
  portfolioList.style.display = subtab === 'holdings' ? 'flex' : 'none';
  watchlistList.style.display = subtab === 'watchlist' ? 'flex' : 'none';

  // ---- Render Holdings Subtab ----
  if (subtab === 'holdings') {
    portfolioList.innerHTML = '';

    if (!portfolio.positions.length) {
      const empty = document.createElement('div');
      empty.className = 'card';
      empty.style.cssText = 'text-align:center;padding:28px 18px;display:flex;flex-direction:column;align-items:center;gap:10px';
      const title = document.createElement('div');
      title.style.cssText = 'font-size:15px;font-weight:700';
      title.textContent = '尚無股票持股紀錄';
      const desc = document.createElement('div');
      desc.className = 'muted';
      desc.textContent = '可直接建立持股並填入平均成本（支援單價 39 或總額 39,000），之後隨時加碼與登錄配息配股';
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn btn-primary btn-sm';
      btn.textContent = '+ 建立第一檔持股';
      btn.addEventListener('click', () => openStockBaselineModal(ctx, null));
      empty.appendChild(title);
      empty.appendChild(desc);
      empty.appendChild(btn);
      portfolioList.appendChild(empty);
      return;
    }

    if (isReorderingHoldings && portfolio.positions.length >= 2) {
      renderReorderList(ctx, {
        container: portfolioList,
        section: 'stocks',
        wrapInCard: true,
        items: portfolio.positions.map((pos) => {
          const weightPct =
            portfolio.totalMarketValueTwd > 0
              ? ((pos.marketValueTwd / portfolio.totalMarketValueTwd) * 100).toFixed(1)
              : '0.0';
          return {
            id: pos.asset.id,
            title: pos.asset.itemName,
            badge: pos.asset.ticker || pos.asset.subCategory,
            subtitle: `${fmtShares(pos.currentShares)} 股 · 市值 ${fmtMoney(pos.marketValueTwd, masked)} (${weightPct}%)`,
          };
        }),
        onSave: (orderedIds) => ctx.engine.reorderAssets(orderedIds),
        onReRender: () => renderStocksTab(ctx),
      });
      return;
    }

    for (const pos of portfolio.positions) {
      const weightPct =
        portfolio.totalMarketValueTwd > 0
          ? (pos.marketValueTwd / portfolio.totalMarketValueTwd) * 100
          : 0;
      portfolioList.appendChild(
        cardMode === 'flip'
          ? renderStockFlipCard(ctx, pos, weightPct, () => renderStocksTab(ctx))
          : renderStockPositionCard(ctx, pos, weightPct, () => renderStocksTab(ctx))
      );
    }
    return;
  }

  // ---- Render Watchlist Subtab ----
  watchlistList.innerHTML = '';

  if (!watchlist.items.length) {
    const empty = document.createElement('div');
    empty.className = 'card';
    empty.style.cssText = 'text-align:center;padding:28px 18px;display:flex;flex-direction:column;align-items:center;gap:10px';
    const title = document.createElement('div');
    title.style.cssText = 'font-size:15px;font-weight:700';
    title.textContent = '觀察清單目前是空的';
    const desc = document.createElement('div');
    desc.className = 'muted';
    desc.textContent = '加入想追蹤的台股或美股／ETF，系統會自動同步現價與昨收漲跌，但不會計入你的總資產與持股損益';
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'btn btn-primary btn-sm';
    btn.textContent = '+ 加入第一檔觀察標的';
    btn.addEventListener('click', () => openWatchlistModal(ctx, null));
    empty.appendChild(title);
    empty.appendChild(desc);
    empty.appendChild(btn);
    watchlistList.appendChild(empty);
    return;
  }

  if (isReorderingWatchlist && watchlist.items.length >= 2) {
    renderReorderList(ctx, {
      container: watchlistList,
      section: 'watchlist',
      wrapInCard: true,
      items: watchlist.items.map((w) => ({
        id: w.asset.id,
        title: w.asset.itemName,
        badge: w.asset.ticker || w.asset.subCategory,
        subtitle:
          w.marketPrice > 0
            ? `現價 ${fmtPrice(w.marketPrice, masked, w.asset.currency)}`
            : '尚未取得報價',
      })),
      onSave: (orderedIds) => ctx.engine.reorderAssets(orderedIds),
      onReRender: () => renderStocksTab(ctx),
    });
    return;
  }

  for (const item of watchlist.items) {
    watchlistList.appendChild(
      cardMode === 'flip' ? renderWatchlistFlipCard(ctx, item) : renderWatchlistCard(ctx, item, () => renderStocksTab(ctx))
    );
  }
}

/**
 * v2.64.0（Pkg M3 §5.1）：分析區（配置圖、配息月曆、再平衡）。
 * - 至少一張分析卡可見時才顯示；
 * - 簡潔版排在持股清單下方（CSS order）、預設收合，展開狀態記在 finance_stocks_analytics_open_v1（只存 '0'／'1'）；
 * - 經典版一律展開，並隱藏 summary，畫面與原本相同。
 */
const STOCKS_ANALYTICS_OPEN_KEY = 'finance_stocks_analytics_open_v1';
let stocksAnalyticsBound = false;

function readStocksAnalyticsOpen(): boolean {
  try {
    return localStorage.getItem(STOCKS_ANALYTICS_OPEN_KEY) === '1';
  } catch {
    return false;
  }
}

function syncStocksAnalyticsSection(cards: HTMLElement[]): void {
  const section = el<HTMLDetailsElement>('stocksAnalyticsSection');
  const simple = getCurrentUiVariant() === 'simple';
  if (!stocksAnalyticsBound) {
    stocksAnalyticsBound = true;
    el('stocksAnalyticsSummary').addEventListener('click', () => {
      // click 在 details 切換前觸發：記下切換後的狀態
      if (getCurrentUiVariant() !== 'simple') return;
      try {
        localStorage.setItem(STOCKS_ANALYTICS_OPEN_KEY, section.open ? '0' : '1');
      } catch {
        // 無法儲存時只影響這次的展開記憶
      }
    });
  }
  section.hidden = !cards.some((card) => card.style.display !== 'none');
  const open = simple ? readStocksAnalyticsOpen() : true;
  if (section.open !== open) section.open = open;
}
