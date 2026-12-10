import { DEFAULT_STOCK_CATEGORIES } from '../../../../shared/constants';
import { computeStockPortfolioSummary, computeWatchlistSummary } from '../../../../shared/calculations';
import { normalizeStockCategory } from '../../../../shared/validation';
import type { UiContext } from '../state';

// Pkg K2（SDD_stocks_tab_split.md §4）：自 stocksTab.ts 原樣搬移

export function getAllStockCategories(ctx: UiContext): string[] {
  const snap = ctx.engine.getSnapshot();
  const seen = new Set<string>();
  const out: string[] = [];
  const push = (raw: string | undefined) => {
    const cleaned = normalizeStockCategory(raw);
    if (!cleaned || seen.has(cleaned)) return;
    seen.add(cleaned);
    out.push(cleaned);
  };
  for (const d of DEFAULT_STOCK_CATEGORIES) push(d);
  for (const c of snap.settings.customStockCategories || []) push(c);
  for (const a of snap.assetItems) {
    if (!a.deletedAt && a.stockCategory) push(a.stockCategory);
  }
  return out;
}

export function getOrderedStockIds(ctx: UiContext): string[] {
  const snap = ctx.engine.getSnapshot();
  const portfolio = computeStockPortfolioSummary(
    snap.assetItems,
    snap.stockTransactions || [],
    snap.settings
  );
  return portfolio.positions.map((p) => p.asset.id);
}

export function getOrderedWatchlistIds(ctx: UiContext): string[] {
  const snap = ctx.engine.getSnapshot();
  return computeWatchlistSummary(snap.assetItems).items.map((w) => w.asset.id);
}
