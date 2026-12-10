import type { AssetItem, WatchlistItemSummary } from '../../../../shared/types';
import { showToast } from '../helpers';
import type { UiContext } from '../state';
import { openStockBaselineModal } from './baselineModal';
import { openQuickStockCategoryPicker } from './categoryModals';
import { fmtPrice, fmtQuoteTimestamp } from './format';
import { createDailyChangeBadge, toggleStockFlip } from './holdingCard';
import { openWatchlistModal } from './watchlistModal';

// Pkg K2（SDD_stocks_tab_split.md §4）：自 stocksTab.ts 原樣搬移

export function renderWatchlistActions(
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

export function renderWatchlistCard(ctx: UiContext, item: WatchlistItemSummary, onReRender: () => void): HTMLElement {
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
  catBtn.addEventListener('click', () => openQuickStockCategoryPicker(ctx, item.asset, onReRender));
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

export function renderWatchlistFlipCard(ctx: UiContext, item: WatchlistItemSummary): HTMLElement {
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
