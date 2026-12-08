import { lazyModule, openDeferred } from './deferredUi';
import type { UiContext } from './state';

const einvoiceImportModule = lazyModule(() => import('./einvoiceImportUi'));

export function openEinvoiceImportModal(ctx: UiContext): void {
  const engine = ctx.engine;
  void openDeferred(einvoiceImportModule, (ui) => {
    if (ctx.engine === engine) ui.openEinvoiceImportModal(ctx);
  });
}
