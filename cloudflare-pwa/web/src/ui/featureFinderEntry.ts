/** v2.71.0 (Pkg R1)：「找功能」按需載入（首屏只帶這個小檔案） */
import { lazyModule, openDeferred } from './deferredUi';
import type { UiContext } from './state';

const featureFinderModule = lazyModule(() => import('./featureFinderUi'));

export function openFeatureFinder(ctx: UiContext): void {
  const engine = ctx.engine;
  void openDeferred(featureFinderModule, (ui) => {
    if (ctx.engine === engine) ui.openFeatureFinder(ctx);
  });
}
