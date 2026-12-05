import { lazyModule, openDeferred } from './deferredUi';
import type * as Assets from './assetsTab';
import type { UiContext } from './state';

export const assetsModule = lazyModule(() => import('./assetsTab'));

function openFromAssets(ctx: UiContext, open: (ui: typeof Assets) => void): void {
  const engine = ctx.engine;
  void openDeferred(assetsModule, (ui) => {
    if (ctx.engine === engine) open(ui);
  });
}

export function openAccountTransferModal(ctx: UiContext, ...args: Tail<Parameters<typeof Assets.openAccountTransferModal>>): void {
  openFromAssets(ctx, (ui) => ui.openAccountTransferModal(ctx, ...args));
}

export function openSavingsAccountModal(ctx: UiContext, ...args: Tail<Parameters<typeof Assets.openSavingsAccountModal>>): void {
  openFromAssets(ctx, (ui) => ui.openSavingsAccountModal(ctx, ...args));
}

type Tail<T> = T extends [unknown, ...infer Rest] ? Rest : never;
