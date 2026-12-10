import type { AssetItem } from '../../../../shared/types';
import { showToast } from '../helpers';
import type { UiContext } from '../state';

// Pkg K2（SDD_stocks_tab_split.md §4）：自 stocksTab.ts 原樣搬移

/**
 * Q8 / F5: Right after a ticker replacement (or creating an auto-updated holding / watchlist item without a price),
 * push the edit to the server and fetch a quote for THAT asset only, so the holding never sits at price 0 until the
 * next scheduled run (or gets recorded as 0 by a month-end snapshot). Best-effort: offline / failures simply leave
 * the "報價待更新" state for the next scheduled or manual refresh.
 */
export async function refreshQuoteForAsset(ctx: UiContext, assetId: string): Promise<void> {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
  try {
    await ctx.engine.syncNow();
    const headers: Record<string, string> = { 'content-type': 'application/json' };
    if (ctx.state.currentUser?.id) headers['x-expected-user'] = ctx.state.currentUser.id;
    const res = await fetch('/api/market/refresh', {
      method: 'POST',
      credentials: 'same-origin',
      headers,
      body: JSON.stringify({ assetIds: [assetId] }),
    });
    if (!res.ok) return;
    const json = (await res.json().catch(() => ({}))) as { updatedTickers?: unknown[] };
    await ctx.engine.syncNow();
    if ((json.updatedTickers?.length || 0) > 0) {
      showToast('已取得最新報價', 'success');
    }
  } catch {
    // Leave "報價待更新" for the next scheduled / manual refresh
  }
}

export function needsImmediateQuote(asset: AssetItem): boolean {
  return asset.updateMode === '自動更新' && Boolean((asset.ticker || '').trim()) && !asset.priceUpdatedAt;
}
