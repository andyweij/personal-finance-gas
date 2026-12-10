import type { StockPositionSummary } from '../../../../shared/types';
import { fmtMoney, fmtPct } from '../helpers';
import type { UiContext } from '../state';
import { openStockBaselineModal } from './baselineModal';
import { openQuickStockCategoryPicker } from './categoryModals';
import { openStockDividendModal } from './dividendModal';
import {
  fmtCurrencyAmount,
  fmtPrice,
  fmtQuoteTimestamp,
  fmtShares,
  fmtSignedCurrency,
  fmtSignedPct,
} from './format';
import { openStockHistoryModal } from './historyModal';
import { needsImmediateQuote } from './quotes';
import { openStockTradeModal } from './tradeModal';

// Pkg K2（SDD_stocks_tab_split.md §4）：自 stocksTab.ts 原樣搬移

export function createDailyChangeBadge(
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

export function toggleStockFlip(ctx: UiContext, assetId: string, innerEl: HTMLElement): void {
  const idx = ctx.state.flippedStockIds.indexOf(assetId);
  if (idx >= 0) {
    ctx.state.flippedStockIds.splice(idx, 1);
    innerEl.classList.remove('is-flipped');
  } else {
    ctx.state.flippedStockIds.push(assetId);
    innerEl.classList.add('is-flipped');
  }
}

export function renderStockMetricsGrid(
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

export function renderStockCardActions(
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

export function renderStockPositionCard(
  ctx: UiContext,
  pos: StockPositionSummary,
  weightPct = 0,
  onReRender: () => void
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
  catBtn.addEventListener('click', () => openQuickStockCategoryPicker(ctx, pos.asset, onReRender));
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

export function renderStockFlipCard(
  ctx: UiContext,
  pos: StockPositionSummary,
  weightPct = 0,
  onReRender: () => void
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
    openQuickStockCategoryPicker(ctx, pos.asset, onReRender);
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
