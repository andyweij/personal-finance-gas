import { lazyModule, openDeferred } from './deferredUi';
import type { UiContext } from './state';

/** v2.59.0 (Pkg F §5.4): 保單總覽按需載入，不增加首屏分包。 */
const insuranceModule = lazyModule(() => import('./insuranceUi'));

export function openInsuranceModal(ctx: UiContext): void {
  const engine = ctx.engine;
  void openDeferred(insuranceModule, (ui) => {
    if (ctx.engine === engine) ui.openInsuranceModal(ctx);
  });
}
