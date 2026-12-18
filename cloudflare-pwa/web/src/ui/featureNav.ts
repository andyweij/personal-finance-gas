/**
 * v2.71.0 (Pkg R1)：依目前的介面版本打開一個功能（找功能、日後的 AI 分流共用）。
 * 規格：docs/SDD_feature_finder.md §3.3
 *
 * - 簡潔版：「更多」的列走 moreTab.ts 的 MORE_ACTIONS（和點那一列完全相同）；底部導覽切分頁；＋記一筆開面板；
 *   其他頁面上的元素和經典版一樣處理。
 * - 元素：先切到所在分頁（記帳頁的記一筆／明細、工具頁的子分頁也會切好），按鈕就點它，
 *   其他元素就展開所在區塊、捲過去並短暫標示。元素不在畫面上時改開使用說明，沒有說明就提示一下。
 */
import { isAiQuickEntryReady, openAiPhotoPrompt, openAiQuickEntry, openAiSettings } from './aiUi';
import { openAiAsk } from './aiFeatureEntries';
import { openAiHealthCheck } from './aiHealthCard';
import { openAssetSection } from './assetSections';
import { whenRegionReady } from './deferredUi';
import {
  FEATURE_ACTIONS,
  FEATURE_ENTRIES,
  type ClassicEntry,
  type FeatureAction,
  type FeatureActionId,
  type FeatureEntry,
  type MoreEntryId,
} from './featureEntries';
import { showToast } from './helpers';
import { openHelpGuideModal } from './helpGuideEntry';
import type { HelpSectionId } from './helpSections';
import { MORE_ACTIONS, openToolsSubtab } from './moreTab';
import type { AppUiState, UiContext } from './state';
import { getCurrentUiVariant } from './uiVariant';

type AppTab = AppUiState['activeTab'];

const FLASH_MS = 1500;

/** 每個動作型條目怎麼打開（漏寫一個 TypeScript 就會報錯） */
export const FEATURE_ACTION_HANDLERS: Record<FeatureActionId, (ctx: UiContext) => void> = {
  ai_quick_entry: (ctx) => openAiQuickEntry(ctx, 'text'),
  // 從列表點進來仍是使用者的點擊，瀏覽器肯打開相機／相簿；保險起見改顯示「選擇照片」按鈕
  ai_photo: (ctx) => openAiPhotoPrompt(ctx),
  // v2.73.0：iOS 要在點擊當下才能開麥克風，從找功能過去只把 🎤 標出來，由使用者自己按
  ai_voice: (ctx) => openAiQuickEntry(ctx, 'voice'),
  ai_ask: (ctx) => openAiAsk(ctx),
  ai_health: (ctx) => openAiHealthCheck(ctx),
};

const TOOLS_SUBTABS: ReadonlySet<string> = new Set(['recurring', 'sinking', 'utility', 'cashsplit', 'memo']);

function isShown(node: HTMLElement): boolean {
  if (node.hidden || node.closest('[hidden]')) return false;
  return node.getClientRects().length > 0;
}

function flash(node: HTMLElement): void {
  node.classList.remove('feature-flash');
  // reflow so the animation restarts when the same element is flashed twice
  void node.offsetWidth;
  node.classList.add('feature-flash');
  window.setTimeout(() => node.classList.remove('feature-flash'), FLASH_MS);
}

/** 記帳頁的記一筆／明細、工具頁的子分頁：元素在哪一邊就切到哪一邊 */
function showContainingSubtab(target: HTMLElement): void {
  const logSub = target.closest('#ledgerPanel') ? 'ledger' : target.closest('#expenseForm') ? 'entry' : null;
  if (logSub) document.querySelector<HTMLButtonElement>(`#logSubtabBar [data-log-sub="${logSub}"]`)?.click();
  const toolsSub = target.closest<HTMLElement>('[id^="subtab-"]')?.id.slice(7);
  if (toolsSub && TOOLS_SUBTABS.has(toolsSub)) {
    document.querySelector<HTMLButtonElement>(`#toolsSubtabBar [data-tools-sub="${toolsSub}"]`)?.click();
  }
}

/** 找不到目標時的退路：help 開說明；emptyHint 用在「沒有資料時本來就不顯示」的卡片 */
interface NavHints {
  help?: HelpSectionId;
  emptyHint?: string;
}

function fallback({ help, emptyHint }: NavHints, targetExists = false): void {
  if (emptyHint && targetExists) {
    showToast(emptyHint);
    return;
  }
  if (help) {
    showToast('這個功能目前不在畫面上，先打開使用說明');
    openHelpGuideModal(help);
  } else {
    showToast('這個功能目前不在畫面上');
  }
}

/** 明細的分類、帳戶等篩選收在「篩選」抽屜裡，沒展開就先展開 */
function openLedgerFilters(target: HTMLElement): void {
  if (!target.closest('#ledgerFilterDrawer')) return;
  const toggle = document.getElementById('ledgerFilterToggleBtn');
  if (toggle && toggle.getAttribute('aria-expanded') !== 'true') toggle.click();
}

function revealElement(elementId: string, open: ClassicEntry['open'], hints: NavHints): void {
  const target = document.getElementById(elementId);
  if (!target) {
    fallback(hints);
    return;
  }
  showContainingSubtab(target);
  openLedgerFilters(target);
  openAssetSection(target);
  if (open === 'click' || (open !== 'reveal' && target instanceof HTMLButtonElement)) {
    // 頂列的匯率小標籤在簡潔版是隱藏的，但點擊事件照樣有效（同 MORE_ACTIONS.fx）
    if (target instanceof HTMLButtonElement && target.disabled) {
      fallback(hints);
      return;
    }
    target.click();
    return;
  }
  if (!isShown(target)) {
    fallback(hints, true);
    return;
  }
  target.scrollIntoView({ behavior: 'smooth', block: 'start' });
  flash(target);
}

function openElementOnTab(
  ctx: UiContext,
  tab: AppTab | undefined,
  elementId: string,
  open: ClassicEntry['open'],
  hints: NavHints
): void {
  if (elementId.startsWith('subtab-') && TOOLS_SUBTABS.has(elementId.slice(7))) {
    openToolsSubtab(ctx, elementId.slice(7) as AppUiState['toolsSubtab']);
    return;
  }
  if (!tab) {
    revealElement(elementId, open, hints);
    return;
  }
  ctx.navigateToTab(tab);
  const region = document.getElementById(`tab-${tab}`);
  if (!region) {
    revealElement(elementId, open, hints);
    return;
  }
  whenRegionReady(region, () => {
    if (ctx.state.activeTab !== tab) return;
    revealElement(elementId, open, hints);
  });
}

function openEntry(ctx: UiContext, entry: FeatureEntry): void {
  const hints: NavHints = { help: entry.help, emptyHint: entry.emptyHint };
  if (getCurrentUiVariant() === 'simple') {
    const s = entry.simple;
    switch (s.kind) {
      case 'more':
        MORE_ACTIONS[entry.id as MoreEntryId](ctx);
        return;
      case 'nav':
        ctx.navigateToTab(s.tab);
        return;
      case 'quickadd':
        ctx.openQuickAdd();
        return;
      case 'element':
        openElementOnTab(ctx, s.tab, s.elementId, undefined, hints);
        return;
    }
  }
  const c = entry.classic;
  openElementOnTab(ctx, c.tab, c.elementId, c.open, hints);
}

function findEntry(id: string): FeatureEntry | undefined {
  return (FEATURE_ENTRIES as readonly FeatureEntry[]).find((e) => e.id === id);
}

function findAction(id: string): FeatureAction | undefined {
  return (FEATURE_ACTIONS as readonly FeatureAction[]).find((a) => a.id === id);
}

/** 動作型條目需要 AI 卻還沒設定 */
export function needsAiSetup(id: string): boolean {
  return Boolean(findAction(id)?.needsAi) && !isAiQuickEntryReady();
}

/** 依目前的介面版本打開功能；回傳是否找到這個 id */
export function openFeatureEntry(ctx: UiContext, id: string): boolean {
  const action = findAction(id);
  if (action) {
    if (action.needsAi && !isAiQuickEntryReady()) {
      openAiSettings();
      return true;
    }
    FEATURE_ACTION_HANDLERS[action.id as FeatureActionId](ctx);
    return true;
  }
  const entry = findEntry(id);
  if (!entry) return false;
  const via = entry.finderVia ? findEntry(entry.finderVia) : undefined;
  openEntry(ctx, via || entry);
  return true;
}
