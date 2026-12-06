import { lazyModule, openDeferred } from './deferredUi';
import type { UiContext } from './state';

const projectTagsModule = lazyModule(() => import('./projectTagsUi'));

export function openProjectTagsModal(ctx: UiContext, initialTag?: string, scope?: string): void {
  const engine = ctx.engine;
  void openDeferred(projectTagsModule, (ui) => {
    if (ctx.engine === engine) ui.openProjectTagsModal(ctx, initialTag, scope);
  });
}
