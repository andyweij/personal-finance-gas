import { lazyModule, openDeferred } from './deferredUi';
import type { UiContext } from './state';

const categoryRulesModule = lazyModule(() => import('./categoryRulesUi'));

export interface CategoryRulePrefill {
  keyword?: string;
  type?: string;
  category?: string;
  onSaved?: () => void;
}

export function openCategoryRulesModal(ctx: UiContext, prefill?: CategoryRulePrefill): void {
  const engine = ctx.engine;
  void openDeferred(categoryRulesModule, (ui) => {
    if (ctx.engine === engine) ui.openCategoryRulesModal(ctx, prefill);
  });
}
