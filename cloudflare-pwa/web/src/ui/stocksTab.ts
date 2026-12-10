import {
  computeStockPortfolioSummary,
  computeStockPositionSummary,
  computeWatchlistSummary,
} from '../../../shared/calculations';
import type {
  AssetItem,
  StockPositionSummary,
  StockTransaction,
  WatchlistItemSummary,
} from '../../../shared/types';
import { normalizeStockCategory, resolveStockModalPriceFields } from '../../../shared/validation';
import {
  bindSubmit,
  closeModal,
  el,
  fmtMoney,
  fmtNum,
  fmtPct,
  makeInputField,
  makeSelectField,
  openModal,
  showToast,
  TRASH_SVG,
} from './helpers';
import { renderDividendCalendarCard } from './dividendCalendarUi';
import { renderRebalanceCard } from './rebalanceUi';
import { renderReorderList } from './reorderHelper';
import { renderStockChartCard } from './stockCharts';
import type { UiContext } from './state';
import { openStockBaselineModal } from './stocks/baselineModal';
import { openQuickStockCategoryPicker, openStockCategoryManagerModal } from './stocks/categoryModals';
import { openStockDividendModal } from './stocks/dividendModal';
import {
  fmtCurrencyAmount,
  fmtPrice,
  fmtQuoteTimestamp,
  fmtShares,
  fmtSignedCurrency,
  fmtSignedPct,
} from './stocks/format';
import { getAllStockCategories } from './stocks/ordering';
import { needsImmediateQuote, refreshQuoteForAsset } from './stocks/quotes';
import { openStockTradeModal } from './stocks/tradeModal';

export { openStockBaselineModal } from './stocks/baselineModal';
export { openQuickStockCategoryPicker, openStockCategoryManagerModal } from './stocks/categoryModals';
export { openStockDividendModal } from './stocks/dividendModal';
export { fmtQuoteTimestamp } from './stocks/format';
export { getAllStockCategories, getOrderedStockIds, getOrderedWatchlistIds } from './stocks/ordering';
export { openStockTradeModal } from './stocks/tradeModal';

function createDailyChangeBadge(
  dailyChange: number | null,
  dailyChangePct: number | null,
  currency: string,
  masked: boolean,
  compact = false
): HTMLSpanElement {
  const pill = document.createElement('span');
  if (dailyChange === null || dailyChangePct === null) {
    pill.className = 'daily-change-pill flat tnum';
    pill.textContent = '昨收待更新';
    return pill;
  }
  const dirCls = dailyChange > 0 ? 'pos' : dailyChange < 0 ? 'neg' : 'flat';
  pill.className = `daily-change-pill ${dirCls} tnum`;
  if (masked) {
    pill.textContent = dailyChange > 0 ? '▲ ••%' : dailyChange < 0 ? '▼ ••%' : '0.00%';
    return pill;
  }
  const arrow = dailyChange > 0 ? '▲' : dailyChange < 0 ? '▼' : '▬';
  const sign = dailyChange > 0 ? '+' : '';
  const absDec = Math.abs(dailyChange) < 1 && dailyChange !== 0 ? 3 : 2;
  const prefix = currency === 'USD' ? 'US$' : '';
  const diffStr = `${sign}${prefix}${dailyChange.toFixed(absDec)}`;
  const pctStr = fmtSignedPct(dailyChangePct, false, 2);
  pill.textContent = compact ? `${arrow} ${pctStr}` : `${arrow} ${diffStr} (${pctStr})`;
  return pill;
}

function toggleStockFlip(ctx: UiContext, assetId: string, innerEl: HTMLElement): void {
  const idx = ctx.state.flippedStockIds.indexOf(assetId);
  if (idx >= 0) {
    ctx.state.flippedStockIds.splice(idx, 1);
    innerEl.classList.remove('is-flipped');
  } else {
    ctx.state.flippedStockIds.push(assetId);
    innerEl.classList.add('is-flipped');
  }
}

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
          ? renderStockFlipCard(ctx, pos, weightPct)
          : renderStockPositionCard(ctx, pos, weightPct)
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
      cardMode === 'flip' ? renderWatchlistFlipCard(ctx, item) : renderWatchlistCard(ctx, item)
    );
  }
}

function renderStockMetricsGrid(
  pos: StockPositionSummary,
  viewMode: 'unit' | 'total',
  masked: boolean,
  curr: string
): HTMLElement {
  const grid = document.createElement('div');
  grid.className = 'stock-metrics-grid';

  // Box 1: 帳面價差（不含息）
  const box1 = document.createElement('div');
  box1.className = 'stock-metric-box';
  const b1Head = document.createElement('div');
  b1Head.className = 'stock-metric-label';
  b1Head.textContent = '帳面價差（不含息）';

  const b1Cost = document.createElement('div');
  b1Cost.className = 'stock-metric-cost tnum';
  b1Cost.textContent =
    viewMode === 'unit'
      ? `原均價 ${fmtPrice(pos.avgCostPerShare, masked, curr)} /股`
      : `投入成本 ${fmtCurrencyAmount(pos.costBasis, curr, masked)}`;

  const b1Pnl = document.createElement('div');
  b1Pnl.className =
    'stock-metric-pnl tnum' +
    (pos.unrealizedPnl > 0 ? ' pos' : pos.unrealizedPnl < 0 ? ' neg' : '');
  if (viewMode === 'unit' && pos.currentShares > 0) {
    const unitDiff = pos.marketPrice - pos.avgCostPerShare;
    const uSign = unitDiff > 0 ? '+' : '';
    b1Pnl.textContent = masked
      ? '•••••'
      : `${uSign}${unitDiff.toFixed(2)}/股 (${fmtSignedPct(pos.unrealizedRoiPct, false)})`;
  } else {
    b1Pnl.textContent = masked
      ? '•••••'
      : `${fmtSignedCurrency(pos.unrealizedPnl, curr, false)} (${fmtSignedPct(pos.unrealizedRoiPct, false)})`;
  }

  const b1Sub = document.createElement('div');
  b1Sub.className = 'stock-metric-sub tnum';
  b1Sub.textContent =
    viewMode === 'unit'
      ? `帳面淨利 ${fmtSignedCurrency(pos.unrealizedPnl, curr, masked)}`
      : `原均價 ${fmtPrice(pos.avgCostPerShare, masked, curr)} /股`;

  box1.appendChild(b1Head);
  box1.appendChild(b1Cost);
  box1.appendChild(b1Pnl);
  box1.appendChild(b1Sub);

  // Box 2: 配息降成本（含息總報酬）
  const box2 = document.createElement('div');
  box2.className = 'stock-metric-box tinted';
  const b2Head = document.createElement('div');
  b2Head.className = 'stock-metric-label';
  b2Head.textContent = '配息扣成本（含息）';

  const b2Cost = document.createElement('div');
  b2Cost.className = 'stock-metric-cost tnum';
  if (pos.isCostRecovered) {
    b2Cost.textContent =
      viewMode === 'unit'
        ? `未回本 ${fmtPrice(0, masked, curr)} /股（歸零）`
        : `未回本 ${fmtCurrencyAmount(0, curr, masked)}（歸零）`;
  } else {
    b2Cost.textContent =
      viewMode === 'unit'
        ? `未回本 ${fmtPrice(pos.unrecoveredCostPerShare, masked, curr)} /股`
        : `未回本 ${fmtCurrencyAmount(pos.unrecoveredCost, curr, masked)}`;
  }

  const b2Pnl = document.createElement('div');
  b2Pnl.className =
    'stock-metric-pnl tnum' +
    (pos.totalReturnPnl > 0 ? ' pos' : pos.totalReturnPnl < 0 ? ' neg' : '');
  b2Pnl.textContent = masked
    ? '•••••'
    : `${fmtSignedCurrency(pos.totalReturnPnl, curr, false)} (${fmtSignedPct(pos.totalReturnRoiPct, false)})`;

  const b2Sub = document.createElement('div');
  b2Sub.className = 'stock-metric-sub tnum';
  if (pos.excessRecoveredCash > 0) {
    b2Sub.textContent = `超額回收 +${fmtCurrencyAmount(pos.excessRecoveredCash, curr, masked)}`;
  } else {
    b2Sub.textContent = `累計配息 ${fmtCurrencyAmount(pos.cumulativeCashDividends, curr, masked)}`;
  }

  box2.appendChild(b2Head);
  box2.appendChild(b2Cost);
  box2.appendChild(b2Pnl);
  box2.appendChild(b2Sub);

  grid.appendChild(box1);
  grid.appendChild(box2);
  return grid;
}

function renderStockCardActions(
  ctx: UiContext,
  pos: StockPositionSummary,
  stopProp = false
): HTMLElement {
  const actions = document.createElement('div');
  actions.className = 'stock-card-actions';

  const wire = (btn: HTMLButtonElement, fn: () => void) => {
    btn.addEventListener('click', (e) => {
      if (stopProp) e.stopPropagation();
      fn();
    });
  };

  const buyBtn = document.createElement('button');
  buyBtn.type = 'button';
  buyBtn.className = 'btn btn-tinted btn-sm';
  buyBtn.textContent = '+ 加碼';
  wire(buyBtn, () => openStockTradeModal(ctx, pos.asset, 'buy'));

  const divBtn = document.createElement('button');
  divBtn.type = 'button';
  divBtn.className = 'btn btn-tinted btn-sm';
  divBtn.textContent = '配息/配股';
  wire(divBtn, () => openStockDividendModal(ctx, pos.asset));

  const sellBtn = document.createElement('button');
  sellBtn.type = 'button';
  sellBtn.className = 'btn btn-outline btn-sm';
  sellBtn.textContent = '賣出';
  wire(sellBtn, () => openStockTradeModal(ctx, pos.asset, 'sell'));

  const histBtn = document.createElement('button');
  histBtn.type = 'button';
  histBtn.className = 'btn btn-outline btn-sm';
  histBtn.textContent = pos.transactionCount > 0 ? `明細 (${pos.transactionCount})` : '設成本';
  wire(histBtn, () =>
    pos.transactionCount > 0
      ? openStockHistoryModal(ctx, pos.asset)
      : openStockBaselineModal(ctx, pos.asset)
  );

  actions.appendChild(buyBtn);
  actions.appendChild(divBtn);
  actions.appendChild(sellBtn);
  actions.appendChild(histBtn);
  return actions;
}

function renderStockPositionCard(
  ctx: UiContext,
  pos: StockPositionSummary,
  weightPct = 0
): HTMLElement {
  const masked = ctx.state.masked;
  const viewMode = ctx.state.stockPriceViewMode;
  const curr = pos.asset.currency || 'TWD';

  const card = document.createElement('div');
  card.className = 'card stock-card';

  // Header row
  const head = document.createElement('div');
  head.className = 'stock-card-head';

  const left = document.createElement('div');
  left.className = 'item-main';
  const titleRow = document.createElement('div');
  titleRow.className = 'stock-title-row';
  const nameSpan = document.createElement('span');
  nameSpan.className = 'stock-name';
  nameSpan.textContent = pos.asset.itemName;
  titleRow.appendChild(nameSpan);

  if (pos.asset.ticker) {
    const tickerBadge = document.createElement('span');
    tickerBadge.className = 'badge';
    tickerBadge.style.marginRight = '0';
    tickerBadge.textContent = pos.asset.ticker;
    titleRow.appendChild(tickerBadge);
  }
  const catBtn = document.createElement('button');
  catBtn.type = 'button';
  catBtn.className = pos.asset.stockCategory ? 'stock-cat-btn set' : 'stock-cat-btn unset';
  catBtn.textContent = pos.asset.stockCategory || '+ 分類';
  catBtn.title = '點擊快速變更持股分類';
  catBtn.addEventListener('click', () => openQuickStockCategoryPicker(ctx, pos.asset, () => renderStocksTab(ctx)));
  titleRow.appendChild(catBtn);

  if (weightPct > 0) {
    const wtBadge = document.createElement('span');
    wtBadge.className = 'badge';
    wtBadge.style.cssText = 'margin-right:0;background:var(--fill);color:var(--text-secondary)';
    wtBadge.textContent = `佔 ${fmtPct(weightPct, 1)}`;
    titleRow.appendChild(wtBadge);
  }
  if (curr === 'USD') {
    const currBadge = document.createElement('span');
    currBadge.className = 'badge';
    currBadge.style.marginRight = '0';
    currBadge.textContent = 'USD';
    titleRow.appendChild(currBadge);
  }
  if (pos.isCostRecovered) {
    const recBadge = document.createElement('span');
    recBadge.className = 'badge stock-recovered';
    recBadge.style.marginRight = '0';
    recBadge.textContent = '✓ 已回本';
    titleRow.appendChild(recBadge);
  }

  const subRow = document.createElement('div');
  subRow.className = 'item-sub tnum';
  const lotsHint =
    curr === 'TWD' && pos.currentShares >= 1000 && pos.currentShares % 1000 === 0
      ? ` (${pos.currentShares / 1000} 張)`
      : '';
  const prevCloseStr =
    pos.previousClose !== null ? ` · 昨收 ${fmtPrice(pos.previousClose, masked, curr)}` : '';
  subRow.textContent =
    viewMode === 'unit'
      ? `持有 ${fmtShares(pos.currentShares)} 股${lotsHint} · 市值 ${fmtCurrencyAmount(pos.marketValue, curr, masked)}${prevCloseStr}`
      : `持有 ${fmtShares(pos.currentShares)} 股${lotsHint} · 現價 ${fmtPrice(pos.marketPrice, masked, curr)}${prevCloseStr}`;

  left.appendChild(titleRow);
  left.appendChild(subRow);

  const right = document.createElement('div');
  right.className = 'stock-head-right tnum';
  const primaryVal = document.createElement('div');
  primaryVal.className = 'stock-head-val';
  if (pos.dailyChange !== null && pos.dailyChange !== 0) {
    primaryVal.style.color = pos.dailyChange > 0 ? 'var(--stock-pos)' : 'var(--stock-neg)';
  }
  primaryVal.textContent =
    viewMode === 'unit'
      ? fmtPrice(pos.marketPrice, masked, curr)
      : fmtCurrencyAmount(pos.marketValue, curr, masked);
  const primaryCaption = document.createElement('div');
  primaryCaption.className = 'stock-head-cap';
  primaryCaption.textContent =
    viewMode === 'unit'
      ? '目前市價 / 股'
      : curr === 'USD'
        ? `約 ${fmtMoney(pos.marketValueTwd, masked)}`
        : '目前總市值';
  right.appendChild(primaryVal);
  right.appendChild(primaryCaption);

  head.appendChild(left);
  head.appendChild(right);
  card.appendChild(head);

  // Daily change strip (yesterday close vs today + per-stock updated time)
  const quoteStrip = document.createElement('div');
  quoteStrip.className = 'stock-quote-strip tnum';
  const stripLeft = document.createElement('div');
  stripLeft.className = 'stock-quote-strip-left';
  stripLeft.appendChild(createDailyChangeBadge(pos.dailyChange, pos.dailyChangePct, curr, masked));
  if (pos.dailyPnlTwd !== null && pos.currentShares > 0) {
    const dpSpan = document.createElement('span');
    dpSpan.className =
      'stock-daily-pnl ' +
      (pos.dailyPnlTwd > 0 ? 'pos' : pos.dailyPnlTwd < 0 ? 'neg' : '');
    dpSpan.textContent = `今日 ${fmtSignedCurrency(pos.dailyPnlTwd, 'TWD', masked)}`;
    stripLeft.appendChild(dpSpan);
  }
  const stripTime = document.createElement('span');
  stripTime.className = 'stock-quote-time';
  stripTime.textContent = pos.asset.priceUpdatedAt
    ? fmtQuoteTimestamp(pos.asset.priceUpdatedAt)
    : needsImmediateQuote(pos.asset)
      ? '報價待更新'
      : pos.asset.updateMode;
  quoteStrip.appendChild(stripLeft);
  quoteStrip.appendChild(stripTime);
  card.appendChild(quoteStrip);

  // Metrics section (Price-only vs Dividend-adjusted coexisting side-by-side)
  if (!pos.hasCostBasis) {
    const prompt = document.createElement('div');
    prompt.className = 'stock-unset-banner';
    const txt = document.createElement('span');
    txt.textContent = '尚未設定成本價，設定後即可檢視價差淨利與配息回本進度';
    const setBtn = document.createElement('button');
    setBtn.type = 'button';
    setBtn.className = 'btn btn-tinted btn-sm';
    setBtn.textContent = '設定成本';
    setBtn.addEventListener('click', () => openStockBaselineModal(ctx, pos.asset));
    prompt.appendChild(txt);
    prompt.appendChild(setBtn);
    card.appendChild(prompt);
  } else {
    card.appendChild(renderStockMetricsGrid(pos, viewMode, masked, curr));

    // Mini recovery bar & badges
    if (
      pos.cumulativeCashDividends > 0 ||
      pos.cumulativeStockDividendShares > 0 ||
      pos.realizedPnl !== 0
    ) {
      const recWrap = document.createElement('div');
      recWrap.className = 'stock-recovery-wrap';

      const track = document.createElement('div');
      track.className = 'progress-track sm';
      const fill = document.createElement('div');
      fill.className = 'progress-fill';
      fill.style.width = `${Math.min(100, Math.max(0, pos.costRecoveryPct))}%`;
      fill.style.background = pos.isCostRecovered ? 'var(--stock-pos-bar)' : 'var(--primary)';
      track.appendChild(fill);

      const meta = document.createElement('div');
      meta.className = 'stock-recovery-meta tnum';
      const parts: string[] = [];
      if (pos.cumulativeCashDividends > 0) {
        parts.push(`配息回本 ${fmtPct(pos.costRecoveryPct, 1)}`);
      }
      if (pos.cumulativeStockDividendShares > 0) {
        parts.push(`累計配股 +${fmtShares(pos.cumulativeStockDividendShares)} 股`);
      }
      if (pos.realizedPnl !== 0) {
        parts.push(`已實現 ${fmtSignedCurrency(pos.realizedPnl, curr, masked)}`);
      }
      meta.textContent = parts.join(' · ');

      recWrap.appendChild(track);
      recWrap.appendChild(meta);
      card.appendChild(recWrap);
    }
  }

  card.appendChild(renderStockCardActions(ctx, pos, false));
  return card;
}

function renderStockFlipCard(
  ctx: UiContext,
  pos: StockPositionSummary,
  weightPct = 0
): HTMLElement {
  const masked = ctx.state.masked;
  const viewMode = ctx.state.stockPriceViewMode;
  const curr = pos.asset.currency || 'TWD';
  const isFlipped = ctx.state.flippedStockIds.includes(pos.asset.id);
  const accentCls =
    pos.dailyChange !== null && pos.dailyChange > 0
      ? ' accent-pos'
      : pos.dailyChange !== null && pos.dailyChange < 0
        ? ' accent-neg'
        : '';

  const scene = document.createElement('div');
  scene.className = 'stock-flip-scene';

  const inner = document.createElement('div');
  inner.className = 'stock-flip-inner' + (isFlipped ? ' is-flipped' : '');

  // ==================== FRONT FACE ====================
  const front = document.createElement('div');
  front.className = 'card stock-card stock-flip-face stock-flip-front' + accentCls;

  const frontTop = document.createElement('div');
  frontTop.className = 'flip-top-row';

  const titleRow = document.createElement('div');
  titleRow.className = 'stock-title-row';
  const nameSpan = document.createElement('span');
  nameSpan.className = 'stock-name';
  nameSpan.textContent = pos.asset.itemName;
  titleRow.appendChild(nameSpan);
  if (pos.asset.ticker) {
    const tickerBadge = document.createElement('span');
    tickerBadge.className = 'badge';
    tickerBadge.style.marginRight = '0';
    tickerBadge.textContent = pos.asset.ticker;
    titleRow.appendChild(tickerBadge);
  }
  const catBtn = document.createElement('button');
  catBtn.type = 'button';
  catBtn.className = pos.asset.stockCategory ? 'stock-cat-btn set' : 'stock-cat-btn unset';
  catBtn.textContent = pos.asset.stockCategory || '+ 分類';
  catBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    openQuickStockCategoryPicker(ctx, pos.asset, () => renderStocksTab(ctx));
  });
  titleRow.appendChild(catBtn);
  if (weightPct > 0) {
    const wtBadge = document.createElement('span');
    wtBadge.className = 'badge';
    wtBadge.style.cssText = 'margin-right:0;background:var(--fill);color:var(--text-secondary)';
    wtBadge.textContent = `佔 ${fmtPct(weightPct, 1)}`;
    titleRow.appendChild(wtBadge);
  }
  if (pos.isCostRecovered) {
    const recBadge = document.createElement('span');
    recBadge.className = 'badge stock-recovered';
    recBadge.style.marginRight = '0';
    recBadge.textContent = '✓ 已回本';
    titleRow.appendChild(recBadge);
  }

  const flipCue = document.createElement('span');
  flipCue.className = 'flip-cue';
  flipCue.textContent = '↻ 翻面';

  frontTop.appendChild(titleRow);
  frontTop.appendChild(flipCue);
  front.appendChild(frontTop);

  // Main price & market value hero
  const hero = document.createElement('div');
  hero.className = 'flip-price-hero tnum';

  const priceBlock = document.createElement('div');
  priceBlock.className = 'flip-price-left';
  const priceMain = document.createElement('div');
  priceMain.className = 'flip-big-price';
  if (pos.dailyChange !== null && pos.dailyChange !== 0) {
    priceMain.style.color = pos.dailyChange > 0 ? 'var(--stock-pos)' : 'var(--stock-neg)';
  }
  priceMain.textContent = fmtPrice(pos.marketPrice, masked, curr);

  const changeRow = document.createElement('div');
  changeRow.className = 'flip-change-row';
  changeRow.appendChild(createDailyChangeBadge(pos.dailyChange, pos.dailyChangePct, curr, masked));
  if (pos.previousClose !== null) {
    const prevSpan = document.createElement('span');
    prevSpan.className = 'flip-prev-close';
    prevSpan.textContent = `昨收 ${fmtPrice(pos.previousClose, masked, curr)}`;
    changeRow.appendChild(prevSpan);
  }
  priceBlock.appendChild(priceMain);
  priceBlock.appendChild(changeRow);

  const valueBlock = document.createElement('div');
  valueBlock.className = 'flip-value-right';
  const valMain = document.createElement('div');
  valMain.className = 'flip-val-num';
  valMain.textContent = fmtCurrencyAmount(pos.marketValue, curr, masked);
  const valSub = document.createElement('div');
  valSub.className = 'flip-val-sub';
  const lotsHint =
    curr === 'TWD' && pos.currentShares >= 1000 && pos.currentShares % 1000 === 0
      ? ` (${pos.currentShares / 1000}張)`
      : '';
  valSub.textContent = `${fmtShares(pos.currentShares)} 股${lotsHint}`;
  valueBlock.appendChild(valMain);
  valueBlock.appendChild(valSub);
  if (pos.dailyPnlTwd !== null && pos.currentShares > 0) {
    const dpEl = document.createElement('div');
    dpEl.className =
      'flip-daily-pnl ' +
      (pos.dailyPnlTwd > 0 ? 'pos' : pos.dailyPnlTwd < 0 ? 'neg' : '');
    dpEl.textContent = `今日 ${fmtSignedCurrency(pos.dailyPnlTwd, 'TWD', masked)}`;
    valueBlock.appendChild(dpEl);
  }

  hero.appendChild(priceBlock);
  hero.appendChild(valueBlock);
  front.appendChild(hero);

  // Bottom quick summary strip
  const summaryRow = document.createElement('div');
  summaryRow.className = 'flip-summary-strip tnum';
  if (pos.hasCostBasis) {
    const pChip = document.createElement('span');
    pChip.className =
      'flip-stat-chip ' +
      (pos.unrealizedPnl > 0 ? 'pos' : pos.unrealizedPnl < 0 ? 'neg' : '');
    pChip.textContent = `價差 ${fmtSignedPct(pos.unrealizedRoiPct, masked)}`;

    const dChip = document.createElement('span');
    dChip.className =
      'flip-stat-chip ' +
      (pos.totalReturnPnl > 0 ? 'pos' : pos.totalReturnPnl < 0 ? 'neg' : '');
    dChip.textContent = `含息 ${fmtSignedPct(pos.totalReturnRoiPct, masked)}`;

    const recChip = document.createElement('span');
    recChip.className = 'flip-stat-chip neutral';
    recChip.textContent = `回本 ${fmtPct(pos.costRecoveryPct, 0)}`;

    summaryRow.appendChild(pChip);
    summaryRow.appendChild(dChip);
    summaryRow.appendChild(recChip);
  } else {
    const unsetChip = document.createElement('span');
    unsetChip.className = 'flip-stat-chip neutral';
    unsetChip.textContent = '點擊翻面設定成本與紀錄交易';
    summaryRow.appendChild(unsetChip);
  }
  front.appendChild(summaryRow);

  // ==================== BACK FACE ====================
  const back = document.createElement('div');
  back.className = 'card stock-card stock-flip-face stock-flip-back' + accentCls;

  const backTop = document.createElement('div');
  backTop.className = 'flip-top-row';
  const backTitle = document.createElement('div');
  backTitle.className = 'stock-title-row';
  const bName = document.createElement('span');
  bName.className = 'stock-name';
  bName.textContent = pos.asset.itemName;
  backTitle.appendChild(bName);
  if (pos.asset.ticker) {
    const bTick = document.createElement('span');
    bTick.className = 'badge';
    bTick.style.marginRight = '0';
    bTick.textContent = pos.asset.ticker;
    backTitle.appendChild(bTick);
  }
  const backCue = document.createElement('span');
  backCue.className = 'flip-cue';
  backCue.textContent = '↺ 翻回行情';
  backTop.appendChild(backTitle);
  backTop.appendChild(backCue);
  back.appendChild(backTop);

  const backMeta = document.createElement('div');
  backMeta.className = 'flip-back-meta tnum';
  const metaBits: string[] = [];
  if (pos.previousClose !== null) {
    metaBits.push(`昨收 ${fmtPrice(pos.previousClose, masked, curr)}`);
  }
  metaBits.push(
    pos.asset.priceUpdatedAt
      ? `更新 ${fmtQuoteTimestamp(pos.asset.priceUpdatedAt)}`
      : needsImmediateQuote(pos.asset)
        ? '報價待更新'
        : pos.asset.updateMode
  );
  if (curr === 'USD') {
    metaBits.push(`市值約 ${fmtMoney(pos.marketValueTwd, masked)}`);
  }
  backMeta.textContent = metaBits.join(' · ');
  back.appendChild(backMeta);

  if (!pos.hasCostBasis) {
    const prompt = document.createElement('div');
    prompt.className = 'stock-unset-banner';
    const txt = document.createElement('span');
    txt.textContent = '尚未設定成本價，設定後即可檢視價差淨利與配息回本';
    const setBtn = document.createElement('button');
    setBtn.type = 'button';
    setBtn.className = 'btn btn-tinted btn-sm';
    setBtn.textContent = '設定成本';
    setBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      openStockBaselineModal(ctx, pos.asset);
    });
    prompt.appendChild(txt);
    prompt.appendChild(setBtn);
    back.appendChild(prompt);
  } else {
    back.appendChild(renderStockMetricsGrid(pos, viewMode, masked, curr));
  }

  back.appendChild(renderStockCardActions(ctx, pos, true));

  inner.appendChild(front);
  inner.appendChild(back);
  scene.appendChild(inner);

  scene.addEventListener('click', () => toggleStockFlip(ctx, pos.asset.id, inner));
  return scene;
}

function renderWatchlistActions(
  ctx: UiContext,
  asset: AssetItem,
  stopProp = false
): HTMLElement {
  const actions = document.createElement('div');
  actions.className = 'watchlist-card-actions';

  const wire = (btn: HTMLButtonElement, fn: () => void) => {
    btn.addEventListener('click', (e) => {
      if (stopProp) e.stopPropagation();
      fn();
    });
  };

  const convBtn = document.createElement('button');
  convBtn.type = 'button';
  convBtn.className = 'btn btn-tinted btn-sm';
  convBtn.textContent = '轉為正式持股';
  wire(convBtn, () => openStockBaselineModal(ctx, asset, { convertFromWatchlist: true }));

  const editBtn = document.createElement('button');
  editBtn.type = 'button';
  editBtn.className = 'btn btn-outline btn-sm';
  editBtn.textContent = '編輯';
  wire(editBtn, () => openWatchlistModal(ctx, asset));

  const delBtn = document.createElement('button');
  delBtn.type = 'button';
  delBtn.className = 'btn btn-outline btn-sm';
  delBtn.style.color = 'var(--danger)';
  delBtn.textContent = '移除';
  wire(delBtn, async () => {
    if (!confirm(`確定從觀察清單移除「${asset.itemName}」？`)) return;
    await ctx.engine.deleteAsset(asset.id);
    showToast(`已移除觀察標的：${asset.itemName}`, 'success');
    ctx.scheduleSync();
  });

  actions.appendChild(convBtn);
  actions.appendChild(editBtn);
  actions.appendChild(delBtn);
  return actions;
}

function renderWatchlistCard(ctx: UiContext, item: WatchlistItemSummary): HTMLElement {
  const masked = ctx.state.masked;
  const curr = item.asset.currency || 'TWD';
  const card = document.createElement('div');
  card.className = 'card stock-card';

  const head = document.createElement('div');
  head.className = 'stock-card-head';

  const left = document.createElement('div');
  left.className = 'item-main';
  const titleRow = document.createElement('div');
  titleRow.className = 'stock-title-row';

  const nameSpan = document.createElement('span');
  nameSpan.className = 'stock-name';
  nameSpan.textContent = item.asset.itemName;
  titleRow.appendChild(nameSpan);

  const watchBadge = document.createElement('span');
  watchBadge.className = 'badge watchlist-tag';
  watchBadge.style.marginRight = '0';
  watchBadge.textContent = '觀察中';
  titleRow.appendChild(watchBadge);

  if (item.asset.ticker) {
    const tickerBadge = document.createElement('span');
    tickerBadge.className = 'badge';
    tickerBadge.style.marginRight = '0';
    tickerBadge.textContent = item.asset.ticker;
    titleRow.appendChild(tickerBadge);
  }
  const catBtn = document.createElement('button');
  catBtn.type = 'button';
  catBtn.className = item.asset.stockCategory ? 'stock-cat-btn set' : 'stock-cat-btn unset';
  catBtn.textContent = item.asset.stockCategory || '+ 分類';
  catBtn.addEventListener('click', () => openQuickStockCategoryPicker(ctx, item.asset, () => renderStocksTab(ctx)));
  titleRow.appendChild(catBtn);

  if (curr === 'USD') {
    const currBadge = document.createElement('span');
    currBadge.className = 'badge';
    currBadge.style.marginRight = '0';
    currBadge.textContent = 'USD';
    titleRow.appendChild(currBadge);
  }

  const subRow = document.createElement('div');
  subRow.className = 'item-sub tnum';
  const subParts: string[] = [item.asset.subCategory || '台股'];
  if (item.previousClose !== null) {
    subParts.push(`昨收 ${fmtPrice(item.previousClose, masked, curr)}`);
  }
  if (item.asset.note) {
    subParts.push(item.asset.note);
  }
  subRow.textContent = subParts.join(' · ');

  left.appendChild(titleRow);
  left.appendChild(subRow);

  const right = document.createElement('div');
  right.className = 'stock-head-right tnum';
  const priceEl = document.createElement('div');
  priceEl.className = 'stock-head-val';
  if (item.dailyChange !== null && item.dailyChange !== 0) {
    priceEl.style.color = item.dailyChange > 0 ? 'var(--stock-pos)' : 'var(--stock-neg)';
  }
  priceEl.textContent =
    item.marketPrice > 0 ? fmtPrice(item.marketPrice, masked, curr) : '待更新';
  const capEl = document.createElement('div');
  capEl.className = 'stock-head-cap';
  capEl.textContent = '目前報價（不計入資產）';
  right.appendChild(priceEl);
  right.appendChild(capEl);

  head.appendChild(left);
  head.appendChild(right);
  card.appendChild(head);

  const strip = document.createElement('div');
  strip.className = 'stock-quote-strip tnum';
  const stripLeft = document.createElement('div');
  stripLeft.className = 'stock-quote-strip-left';
  stripLeft.appendChild(createDailyChangeBadge(item.dailyChange, item.dailyChangePct, curr, masked));
  const stripTime = document.createElement('span');
  stripTime.className = 'stock-quote-time';
  stripTime.textContent = item.priceUpdatedAt
    ? fmtQuoteTimestamp(item.priceUpdatedAt)
    : '尚未自動更新';
  strip.appendChild(stripLeft);
  strip.appendChild(stripTime);
  card.appendChild(strip);

  card.appendChild(renderWatchlistActions(ctx, item.asset, false));
  return card;
}

function renderWatchlistFlipCard(ctx: UiContext, item: WatchlistItemSummary): HTMLElement {
  const masked = ctx.state.masked;
  const curr = item.asset.currency || 'TWD';
  const isFlipped = ctx.state.flippedStockIds.includes(item.asset.id);
  const accentCls =
    item.dailyChange !== null && item.dailyChange > 0
      ? ' accent-pos'
      : item.dailyChange !== null && item.dailyChange < 0
        ? ' accent-neg'
        : '';

  const scene = document.createElement('div');
  scene.className = 'stock-flip-scene';

  const inner = document.createElement('div');
  inner.className = 'stock-flip-inner' + (isFlipped ? ' is-flipped' : '');

  // Front
  const front = document.createElement('div');
  front.className = 'card stock-card stock-flip-face stock-flip-front' + accentCls;

  const frontTop = document.createElement('div');
  frontTop.className = 'flip-top-row';
  const titleRow = document.createElement('div');
  titleRow.className = 'stock-title-row';
  const nameSpan = document.createElement('span');
  nameSpan.className = 'stock-name';
  nameSpan.textContent = item.asset.itemName;
  titleRow.appendChild(nameSpan);
  const watchBadge = document.createElement('span');
  watchBadge.className = 'badge watchlist-tag';
  watchBadge.style.marginRight = '0';
  watchBadge.textContent = '觀察中';
  titleRow.appendChild(watchBadge);
  if (item.asset.ticker) {
    const tickerBadge = document.createElement('span');
    tickerBadge.className = 'badge';
    tickerBadge.style.marginRight = '0';
    tickerBadge.textContent = item.asset.ticker;
    titleRow.appendChild(tickerBadge);
  }
  const flipCue = document.createElement('span');
  flipCue.className = 'flip-cue';
  flipCue.textContent = '↻ 翻面';
  frontTop.appendChild(titleRow);
  frontTop.appendChild(flipCue);
  front.appendChild(frontTop);

  const hero = document.createElement('div');
  hero.className = 'flip-price-hero tnum';
  const priceLeft = document.createElement('div');
  priceLeft.className = 'flip-price-left';
  const bigPrice = document.createElement('div');
  bigPrice.className = 'flip-big-price';
  if (item.dailyChange !== null && item.dailyChange !== 0) {
    bigPrice.style.color = item.dailyChange > 0 ? 'var(--stock-pos)' : 'var(--stock-neg)';
  }
  bigPrice.textContent =
    item.marketPrice > 0 ? fmtPrice(item.marketPrice, masked, curr) : '待更新';
  const changeRow = document.createElement('div');
  changeRow.className = 'flip-change-row';
  changeRow.appendChild(createDailyChangeBadge(item.dailyChange, item.dailyChangePct, curr, masked));
  priceLeft.appendChild(bigPrice);
  priceLeft.appendChild(changeRow);

  const rightBox = document.createElement('div');
  rightBox.className = 'flip-value-right';
  const prevLabel = document.createElement('div');
  prevLabel.className = 'flip-val-sub';
  prevLabel.textContent =
    item.previousClose !== null
      ? `昨收 ${fmtPrice(item.previousClose, masked, curr)}`
      : '昨收待更新';
  const mktLabel = document.createElement('div');
  mktLabel.className = 'flip-val-sub';
  mktLabel.textContent = `${item.asset.subCategory || '台股'} · 不計入總資產`;
  rightBox.appendChild(prevLabel);
  rightBox.appendChild(mktLabel);

  hero.appendChild(priceLeft);
  hero.appendChild(rightBox);
  front.appendChild(hero);

  if (item.asset.note) {
    const noteBar = document.createElement('div');
    noteBar.className = 'flip-summary-strip';
    const noteChip = document.createElement('span');
    noteChip.className = 'flip-stat-chip neutral';
    noteChip.textContent = `筆記：${item.asset.note}`;
    noteBar.appendChild(noteChip);
    front.appendChild(noteBar);
  }

  // Back
  const back = document.createElement('div');
  back.className = 'card stock-card stock-flip-face stock-flip-back' + accentCls;

  const backTop = document.createElement('div');
  backTop.className = 'flip-top-row';
  const bTitle = document.createElement('div');
  bTitle.className = 'stock-title-row';
  const bName = document.createElement('span');
  bName.className = 'stock-name';
  bName.textContent = item.asset.itemName;
  bTitle.appendChild(bName);
  if (item.asset.ticker) {
    const bTick = document.createElement('span');
    bTick.className = 'badge';
    bTick.style.marginRight = '0';
    bTick.textContent = item.asset.ticker;
    bTitle.appendChild(bTick);
  }
  const backCue = document.createElement('span');
  backCue.className = 'flip-cue';
  backCue.textContent = '↺ 翻回行情';
  backTop.appendChild(bTitle);
  backTop.appendChild(backCue);
  back.appendChild(backTop);

  const detailBox = document.createElement('div');
  detailBox.className = 'stock-metric-box tnum';
  const l1 = document.createElement('div');
  l1.className = 'stock-metric-cost';
  l1.textContent = `昨收：${item.previousClose !== null ? fmtPrice(item.previousClose, masked, curr) : '待更新'} · 更新：${item.priceUpdatedAt ? fmtQuoteTimestamp(item.priceUpdatedAt) : '尚未更新'}`;
  const l2 = document.createElement('div');
  l2.className = 'stock-metric-sub';
  l2.textContent = item.asset.note ? `觀察備註：${item.asset.note}` : '尚未填寫觀察備註（可點編輯記錄目標買入價）';
  detailBox.appendChild(l1);
  detailBox.appendChild(l2);
  back.appendChild(detailBox);

  back.appendChild(renderWatchlistActions(ctx, item.asset, true));

  inner.appendChild(front);
  inner.appendChild(back);
  scene.appendChild(inner);
  scene.addEventListener('click', () => toggleStockFlip(ctx, item.asset.id, inner));
  return scene;
}

/* ==================== Modal 0: 新增 / 編輯觀察清單 ==================== */

export function openWatchlistModal(ctx: UiContext, existing: AssetItem | null): void {
  const body = openModal(existing ? `編輯觀察標的 · ${existing.itemName}` : '新增觀察標的');
  const form = document.createElement('form');

  const hint = document.createElement('div');
  hint.className = 'stock-live-preview';
  hint.textContent = '觀察清單僅追蹤最新報價與今日漲跌，不會計入持股市值、資產配置或個人總淨值；隨時可一鍵轉為正式持股。';
  form.appendChild(hint);

  const r0 = document.createElement('div');
  r0.className = 'row-2';
  r0.appendChild(
    makeInputField('股票名稱', 'wlName', 'text', existing?.itemName || '', '例如：台積電、NVDA、0050', true)
  );
  r0.appendChild(
    makeInputField(
      '股票代碼（自動抓報價與昨收）',
      'wlTicker',
      'text',
      existing?.ticker || '',
      '台股如 2330；美股如 NVDA / VOO',
      true
    )
  );
  form.appendChild(r0);

  const r1 = document.createElement('div');
  r1.className = 'row-2';
  r1.appendChild(
    makeSelectField('市場', 'wlSub', ['台股', '美股/ETF'], existing?.subCategory === '美股/ETF' ? '美股/ETF' : '台股')
  );
  r1.appendChild(makeSelectField('幣別', 'wlCurr', ['TWD', 'USD'], existing?.currency || 'TWD'));
  form.appendChild(r1);

  let selectedStockCategory = normalizeStockCategory(existing?.stockCategory);
  const catSection = document.createElement('div');
  catSection.className = 'field';
  const catLbl = document.createElement('label');
  catLbl.textContent = '分類標籤（選填）';
  catSection.appendChild(catLbl);
  const catChipsWrap = document.createElement('div');
  catChipsWrap.className = 'quick-row';
  const renderCatChips = () => {
    catChipsWrap.innerHTML = '';
    const opts = [{ label: '未分類', value: '' }, ...getAllStockCategories(ctx).map((c) => ({ label: c, value: c }))];
    for (const opt of opts) {
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'chip-btn sm' + (selectedStockCategory === opt.value ? ' active' : '');
      chip.textContent = opt.label;
      chip.addEventListener('click', () => {
        selectedStockCategory = opt.value;
        renderCatChips();
      });
      catChipsWrap.appendChild(chip);
    }
  };
  renderCatChips();
  catSection.appendChild(catChipsWrap);
  form.appendChild(catSection);

  const r2 = document.createElement('div');
  r2.className = 'row-2';
  r2.appendChild(
    makeInputField(
      '目前市價（選填，留空則自動更新）',
      'wlPrice',
      'number',
      existing && existing.unitPrice > 0 ? existing.unitPrice : '',
      '留空或填參考價'
    )
  );
  r2.appendChild(
    makeInputField(
      '昨收價（選填，自動更新帶入）',
      'wlPrevClose',
      'number',
      existing && existing.previousClose ? existing.previousClose : '',
      '自動更新將帶入'
    )
  );
  form.appendChild(r2);

  form.appendChild(
    makeInputField('觀察備註（選填）', 'wlNote', 'text', existing?.note || '', '例如：目標買進價 950、等季線回測')
  );

  const subSel = form.querySelector('#wlSub') as unknown as HTMLSelectElement;
  const currSel = form.querySelector('#wlCurr') as unknown as HTMLSelectElement;
  const tickerInp = form.querySelector<HTMLInputElement>('#wlTicker')!;
  const wlPriceInp = form.querySelector<HTMLInputElement>('#wlPrice')!;
  const wlPrevInp = form.querySelector<HTMLInputElement>('#wlPrevClose')!;

  // F6: When editing an existing watchlist item and modifying market price, clear stale previousClose immediately
  if (existing && existing.previousClose != null && existing.previousClose > 0) {
    const initialPrevStr = String(existing.previousClose);
    const initialPriceStr = existing.unitPrice > 0 ? String(existing.unitPrice) : '';
    let prevAutoCleared = false;
    wlPriceInp.addEventListener('input', () => {
      if (!prevAutoCleared && wlPriceInp.value.trim() !== initialPriceStr && wlPrevInp.value.trim() === initialPrevStr) {
        wlPrevInp.value = '';
        prevAutoCleared = true;
      } else if (prevAutoCleared && wlPriceInp.value.trim() === initialPriceStr && wlPrevInp.value.trim() === '') {
        // F6 edge: price typed back to its original value → restore the auto-cleared previous close,
        // otherwise submit would send previousClose: null and wipe the server value.
        wlPrevInp.value = initialPrevStr;
        prevAutoCleared = false;
      }
    });
  }

  subSel.addEventListener('change', () => {
    if (!existing) {
      currSel.value = subSel.value === '美股/ETF' ? 'USD' : 'TWD';
    }
  });
  tickerInp.addEventListener('input', () => {
    if (existing) return;
    const raw = tickerInp.value.trim().toUpperCase();
    if (!raw) return;
    const looksUs =
      /^(?:US|NASDAQ|NYSE|NYSEARCA|ARCA|AMEX|BATS|CBOE):/.test(raw) ||
      /\.US$/.test(raw) ||
      (/^[A-Z]{1,5}(?:[.\-][A-Z]{1,2})?$/.test(raw) && !raw.startsWith('TPE'));
    const looksTw =
      /^(?:TPE|TWSE|TPEX|OTC|TWO|TW):/.test(raw) ||
      /\.(?:TW|TWO)$/.test(raw) ||
      /^\d{4,6}[A-Z]?$/.test(raw);
    if (looksUs && subSel.value !== '美股/ETF') {
      subSel.value = '美股/ETF';
      currSel.value = 'USD';
    } else if (looksTw && subSel.value !== '台股') {
      subSel.value = '台股';
      currSel.value = 'TWD';
    }
  });

  const btns = document.createElement('div');
  btns.style.cssText = 'display:grid;grid-template-columns:1fr 2fr;gap:8px;margin-top:14px';
  const cancelBtn = document.createElement('button');
  cancelBtn.type = 'button';
  cancelBtn.className = 'btn btn-outline';
  cancelBtn.textContent = '取消';
  cancelBtn.addEventListener('click', closeModal);
  const saveBtn = document.createElement('button');
  saveBtn.type = 'submit';
  saveBtn.className = 'btn btn-primary';
  saveBtn.textContent = existing ? '儲存觀察標的' : '加入觀察清單';
  btns.appendChild(cancelBtn);
  btns.appendChild(saveBtn);
  form.appendChild(btns);

  bindSubmit(form, async (e) => {
    e.preventDefault();
    try {
      const ticker = tickerInp.value.trim().toUpperCase();
      const rawPrice = wlPriceInp.value.trim();
      const rawPrev = wlPrevInp.value.trim();
      const tickerChanged = Boolean(
        existing && (existing.ticker || '').trim().toUpperCase() !== ticker
      );
      const priceFields = resolveStockModalPriceFields({
        existing,
        rawPrice,
        rawPrevClose: rawPrev,
        hasPrevCloseInput: true,
        tickerChanged,
        newTicker: ticker,
        defaultNewPrice: 0,
      });
      const savedWatch = await ctx.engine.saveAsset({
        id: existing?.id,
        itemName: el<HTMLInputElement>('wlName').value.trim(),
        majorType: '資產',
        updateMode: ticker ? '自動更新' : '手動快照',
        subCategory: subSel.value,
        liquidity: '高流動',
        quantityOrAmount: 0,
        currency: currSel.value,
        ticker,
        ...priceFields,
        costBasis: null,
        stockCategory: selectedStockCategory,
        isWatchlist: true,
        note: el<HTMLInputElement>('wlNote').value.trim(),
      });
      closeModal();
      const fetchWatchQuote = needsImmediateQuote(savedWatch);
      showToast(
        existing
          ? fetchWatchQuote
            ? '已更新觀察標的（正在取得新代號報價）'
            : '已更新觀察標的'
          : fetchWatchQuote
            ? '已加入觀察清單（正在取得報價）'
            : '已加入觀察清單',
        'success'
      );
      if (fetchWatchQuote) {
        void refreshQuoteForAsset(ctx, savedWatch.id);
      } else {
        ctx.scheduleSync();
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : '儲存失敗', 'error');
    }
  });

  body.appendChild(form);
}

/* ==================== Modal 4: 交易明細與期初設定入口 ==================== */

function txTypeMeta(txType: StockTransaction['txType']): { label: string; cls: string } {
  if (txType === 'buy') return { label: '買入加碼', cls: 'badge' };
  if (txType === 'sell') return { label: '賣出減碼', cls: 'badge red' };
  if (txType === 'cash_dividend') return { label: '現金配息', cls: 'badge green' };
  return { label: '股票配股', cls: 'badge green' };
}

export function openStockHistoryModal(ctx: UiContext, asset: AssetItem): void {
  const snap = ctx.engine.getSnapshot();
  const freshAsset = snap.assetItems.find((a) => a.id === asset.id && !a.deletedAt) || asset;
  const pos = computeStockPositionSummary(freshAsset, snap.stockTransactions || [], snap.settings);
  const curr = freshAsset.currency || 'TWD';
  const masked = ctx.state.masked;

  const body = openModal(`${freshAsset.itemName} · 異動明細與成本`);

  // Baseline summary & edit button
  const baseCard = document.createElement('div');
  baseCard.className = 'stock-baseline-bar';
  const baseInfo = document.createElement('div');
  baseInfo.className = 'tnum';
  const baseTitle = document.createElement('div');
  baseTitle.style.cssText = 'font-size:13px;font-weight:700;color:var(--text)';
  baseTitle.textContent = `期初基準：${fmtShares(pos.baselineShares)} 股`;
  const baseSub = document.createElement('div');
  baseSub.className = 'muted';
  baseSub.textContent = pos.hasCostBasis
    ? `期初總成本 ${fmtCurrencyAmount(pos.baselineCostBasis, curr, masked)}（目前總計 ${fmtShares(pos.currentShares)} 股）`
    : '尚未設定期初成本';
  baseInfo.appendChild(baseTitle);
  baseInfo.appendChild(baseSub);

  const editBaseBtn = document.createElement('button');
  editBaseBtn.type = 'button';
  editBaseBtn.className = 'btn btn-outline btn-sm';
  editBaseBtn.textContent = '編輯期初/設定';
  editBaseBtn.addEventListener('click', () => openStockBaselineModal(ctx, freshAsset));

  baseCard.appendChild(baseInfo);
  baseCard.appendChild(editBaseBtn);
  body.appendChild(baseCard);

  // Transaction list
  const txs = (snap.stockTransactions || [])
    .filter((t) => !t.deletedAt && t.assetId === freshAsset.id)
    .slice()
    .sort((a, b) => b.date.localeCompare(a.date) || b.createdAt.localeCompare(a.createdAt));

  const listWrap = document.createElement('div');
  listWrap.className = 'savings-adj-list';
  listWrap.style.marginTop = '12px';
  listWrap.style.borderTop = 'none';
  listWrap.style.paddingTop = '0';

  const head = document.createElement('div');
  head.style.cssText = 'font-size:12px;font-weight:700;color:var(--text-secondary);margin-bottom:4px';
  head.textContent = `歷史買賣與配息/配股紀錄（共 ${txs.length} 筆）`;
  listWrap.appendChild(head);

  if (!txs.length) {
    const empty = document.createElement('div');
    empty.className = 'muted';
    empty.style.padding = '12px 2px';
    empty.textContent = '尚無買賣或配息/配股異動紀錄';
    listWrap.appendChild(empty);
  } else {
    for (const tx of txs) {
      const row = document.createElement('div');
      row.className = 'savings-adj-item';

      const info = document.createElement('div');
      info.style.minWidth = '0';

      const title = document.createElement('div');
      title.style.cssText = 'display:flex;align-items:center;gap:6px;flex-wrap:wrap;font-weight:600';
      const meta = txTypeMeta(tx.txType);
      const badge = document.createElement('span');
      badge.className = meta.cls;
      badge.style.marginRight = '0';
      badge.textContent = meta.label;
      title.appendChild(badge);

      const descText =
        tx.txType === 'buy'
          ? `+${fmtShares(tx.shares)} 股 (@ ${fmtPrice(tx.shares > 0 ? tx.totalAmount / tx.shares : 0, masked, curr)})`
          : tx.txType === 'sell'
            ? `-${fmtShares(tx.shares)} 股 (@ ${fmtPrice(tx.shares > 0 ? tx.totalAmount / tx.shares : 0, masked, curr)})`
            : tx.txType === 'stock_dividend'
              ? `+${fmtShares(tx.shares)} 股（稀釋均價）`
              : '現金股利（扣未回本成本）';
      title.appendChild(document.createTextNode(descText));

      const sub = document.createElement('div');
      sub.className = 'muted tnum';
      const subParts = [tx.date];
      if (tx.fee > 0) subParts.push(`費用 ${fmtNum(tx.fee)}`);
      if (tx.linkedCashflowId) subParts.push('已連動流水帳');
      if (tx.note) subParts.push(tx.note);
      sub.textContent = subParts.join(' · ');

      info.appendChild(title);
      info.appendChild(sub);

      const right = document.createElement('div');
      right.style.cssText = 'display:flex;align-items:center;gap:8px;flex-shrink:0';
      const amt = document.createElement('span');
      amt.className = 'tnum';
      amt.style.fontWeight = '700';
      if (tx.txType === 'stock_dividend') {
        amt.style.color = 'var(--stock-pos)';
        amt.textContent = `+${fmtShares(tx.shares)}股`;
      } else {
        amt.style.color =
          tx.txType === 'cash_dividend' || tx.txType === 'sell' ? 'var(--stock-pos)' : 'var(--text)';
        amt.textContent =
          (tx.txType === 'cash_dividend' || tx.txType === 'sell' ? '+' : '') +
          fmtCurrencyAmount(tx.totalAmount, curr, masked);
      }

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'icon-btn sm';
      delBtn.style.color = 'var(--text-muted)';
      delBtn.title = '刪除此筆異動';
      delBtn.innerHTML = TRASH_SVG;
      delBtn.addEventListener('click', async () => {
        if (!confirm(`確定刪除 ${tx.date} 的「${meta.label}」紀錄？系統將立即重算股數與成本。`)) {
          return;
        }
        let deleteCf = false;
        if (tx.linkedCashflowId) {
          deleteCf = confirm('此筆紀錄曾同步寫入流水帳，是否一併刪除對應的流水帳紀錄？');
        }
        await ctx.engine.deleteStockTransaction(tx.id, deleteCf);
        showToast('已刪除異動並即時重算持股成本', 'success');
        ctx.scheduleSync();
        openStockHistoryModal(ctx, freshAsset);
      });

      right.appendChild(amt);
      right.appendChild(delBtn);
      row.appendChild(info);
      row.appendChild(right);
      listWrap.appendChild(row);
    }
  }

  body.appendChild(listWrap);
}
