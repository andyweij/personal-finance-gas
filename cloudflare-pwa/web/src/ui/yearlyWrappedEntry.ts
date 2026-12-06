import { lazyModule, openDeferred } from './deferredUi';
import { el } from './helpers';
import type { UiContext } from './state';

const yearlyWrappedModule = lazyModule(() => import('./yearlyWrappedImage'));

export function openYearlyWrapped(ctx: UiContext, scope?: string): void {
  const engine = ctx.engine;
  void openDeferred(yearlyWrappedModule, (ui) => {
    if (ctx.engine === engine) ui.openYearlyWrapped(ctx, scope);
  });
}

export function bindYearlyWrappedEntries(ctx: UiContext): void {
  const btn = document.getElementById('overviewYearlyWrappedBtn');
  if (btn) {
    btn.addEventListener('click', () => openYearlyWrapped(ctx, ctx.state.overviewLedgerScope || 'net_worth'));
  }
}
