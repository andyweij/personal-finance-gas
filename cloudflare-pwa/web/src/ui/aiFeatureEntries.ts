import { isAiQuickEntryReady, onAiStatusChange } from './aiUi';
import { lazyModule, openDeferred } from './deferredUi';
import { el, showToast } from './helpers';
import type { UiContext } from './state';

const askModule = lazyModule(() => import('./aiAskUi'));
const meterModule = lazyModule(() => import('./aiMeterUi'));
const affordabilityModule = lazyModule(() => import('./aiAffordabilityUi'));
const stockScreenshotModule = lazyModule(() => import('./aiStockTxUi'));

export function openAiAsk(ctx: UiContext, initial = ''): void {
  const engine = ctx.engine;
  void openDeferred(askModule, (ui) => {
    if (ctx.engine === engine) ui.openAiAskModal(ctx, initial);
  });
}

export function openAffordability(ctx: UiContext): void {
  const engine = ctx.engine;
  void openDeferred(affordabilityModule, (ui) => {
    if (ctx.engine === engine) ui.openAffordability(ctx);
  });
}

/** 明細頁搜尋列旁的「✨ 問 AI」（設定好金鑰才出現） */
export function initAiAsk(ctx: UiContext): void {
  const row = document.querySelector('#ledgerSearchCard .ledger-search-row');
  if (!row || document.getElementById('ledgerAiAskBtn')) return;
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.id = 'ledgerAiAskBtn';
  btn.className = 'btn btn-tinted btn-sm ledger-ai-ask';
  btn.textContent = '✨ 問 AI';
  btn.title = '用一句話問帳本，例如「去年車子花了多少？」';
  btn.addEventListener('click', () => {
    const q = (document.getElementById('ledgerSearchInput') as HTMLInputElement | null)?.value.trim() || '';
    // a plain keyword is better served by the normal search; only carry over something that reads like a question
    openAiAsk(ctx, q.length >= 6 ? q : '');
  });
  row.appendChild(btn);
  const sync = () => (btn.hidden = !isAiQuickEntryReady());
  onAiStatusChange(sync);
  sync();
}

export function initAiMeterPhoto(ctx: UiContext): void {
  const header = document.getElementById('utCurTotal')?.closest('.card')?.querySelector('.card-header');
  if (!header || document.getElementById('utAiPhotoBtn')) return;
  const file = document.createElement('input');
  file.type = 'file';
  file.accept = 'image/*';
  file.id = 'utAiPhotoFile';
  file.hidden = true;
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.id = 'utAiPhotoBtn';
  btn.className = 'btn btn-tinted btn-sm';
  btn.textContent = '📷 拍照帶入';
  btn.title = '拍電錶或台電／自來水帳單，自動讀出度數或金額';
  btn.addEventListener('click', () => file.click());
  let busy = false;
  file.addEventListener('change', () => {
    const f = file.files?.[0];
    file.value = '';
    if (!f || busy) return;
    if (navigator.onLine === false) {
      showToast('需要網路連線才能用 AI 讀取', 'error');
      return;
    }
    busy = true;
    btn.disabled = true;
    btn.textContent = 'AI 讀取中…';
    void (async () => {
      try {
        const engine = ctx.engine;
        const ui = await meterModule.load();
        if (ctx.engine === engine) await ui.readMeterPhoto(f, () => ctx.engine === engine);
      } catch (err) {
        showToast(err instanceof Error ? err.message : 'AI 讀取失敗', 'error');
      } finally {
        busy = false;
        btn.disabled = false;
        btn.textContent = '📷 拍照帶入';
      }
    })();
  });
  header.appendChild(btn);
  header.appendChild(file);
  const sync = () => (btn.hidden = !isAiQuickEntryReady());
  onAiStatusChange(sync);
  sync();
}

export function bindStockScreenshotEntry(ctx: UiContext): void {
  const button = el<HTMLButtonElement>('stockScreenshotBtn');
  const file = el<HTMLInputElement>('stockScreenshotFile');
  const update = () => { button.hidden = !isAiQuickEntryReady(); };
  update();
  onAiStatusChange(update);
  button.addEventListener('click', () => {
    if (navigator.onLine === false) {
      showToast('需要網路連線才能讀取券商截圖。', 'error');
      return;
    }
    file.click();
  });
  file.addEventListener('change', () => {
    const selected = file.files?.[0];
    file.value = '';
    if (selected && isAiQuickEntryReady()) {
      const engine = ctx.engine;
      void openDeferred(stockScreenshotModule, (ui) => {
        if (ctx.engine === engine) ui.openStockScreenshot(ctx, selected);
      });
    }
  });
}

export function bindAffordabilityEntries(ctx: UiContext): void {
  for (const id of ['homeAffordabilityBtn', 'entryAffordabilityBtn']) {
    el(id).addEventListener('click', () => openAffordability(ctx));
  }
}
