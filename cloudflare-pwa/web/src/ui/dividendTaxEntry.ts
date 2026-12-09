import { lazyModule, openDeferred } from './deferredUi';
import type { UiContext } from './state';

const dividendTaxModule = lazyModule(() => import('./dividendTaxUi'));

export function openDividendTaxModal(ctx: UiContext, initialYear?: number): void {
  const engine = ctx.engine;
  void openDeferred(dividendTaxModule, (ui) => {
    if (ctx.engine === engine) ui.openDividendTaxModal(ctx, initialYear);
  });
}
