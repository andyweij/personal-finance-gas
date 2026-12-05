import { lazyModule, openDeferred } from './deferredUi';
import type { HelpSectionId } from './helpGuideUi';

const helpGuideModule = lazyModule(() => import('./helpGuideUi'));

export function openHelpGuideModal(section?: HelpSectionId): void {
  void openDeferred(helpGuideModule, (ui) => ui.openHelpGuideModal(section));
}
