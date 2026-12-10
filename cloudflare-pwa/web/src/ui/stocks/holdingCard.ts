import type { UiContext } from '../state';
import { fmtSignedPct } from './format';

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
