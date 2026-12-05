import { lazyModule, openDeferred } from './deferredUi';
import { el } from './helpers';
import type { UiContext } from './state';

const monthlyWrappedModule = lazyModule(() => import('./monthlyWrappedImage'));

export function openMonthlyWrapped(ctx: UiContext, scope?: string): void {
  const engine = ctx.engine;
  void openDeferred(monthlyWrappedModule, (ui) => {
    if (ctx.engine === engine) ui.openMonthlyWrapped(ctx, scope);
  });
}

export function bindMonthlyWrappedEntries(ctx: UiContext): void {
  el('overviewMonthlyWrappedBtn').addEventListener('click', () => openMonthlyWrapped(ctx, ctx.state.overviewLedgerScope || 'net_worth'));
  el('homeMonthlyWrappedBtn').addEventListener('click', () => openMonthlyWrapped(ctx));
}
