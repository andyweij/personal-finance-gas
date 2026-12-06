import { lazyModule, openDeferred } from './deferredUi';
import type { UiContext } from './state';

const cardPickerModule = lazyModule(() => import('./cardPickerUi'));

export function openCardPickerModal(ctx: UiContext, prefill?: { category?: string; itemName?: string; amount?: number }): void {
  const engine = ctx.engine;
  void openDeferred(cardPickerModule, (ui) => {
    if (ctx.engine === engine) ui.openCardPickerModal(ctx, prefill);
  });
}
