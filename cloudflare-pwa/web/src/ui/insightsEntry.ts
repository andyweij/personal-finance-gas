/**
 * v2.52.0 (Pkg D): 異常與漲價偵測的按需載入入口（SDD §1.4 首屏分包守恆）。
 * 首次渲染時透過 requestIdleCallback（不支援時退回 setTimeout）載入 insightsUi 與偵測引擎；
 * 載入完成後再渲染（例如切換隱私遮罩）直接同步呼叫，避免閃爍。
 */
import { lazyModule, renderDeferred } from './deferredUi';
import type { UiContext } from './state';

const insightsModule = lazyModule(() => import('./insightsUi'));

function scheduleIdle(task: () => void): void {
  const ric = (window as Window & { requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number })
    .requestIdleCallback;
  if (typeof ric === 'function') {
    ric(task, { timeout: 250 });
  } else {
    window.setTimeout(task, 0);
  }
}

const pendingSeq = new Map<string, number>();

export function renderInsightsCard(ctx: UiContext, containerId: string, scope: string): void {
  const loaded = insightsModule.current();
  if (loaded) {
    loaded.renderInsightsCard(ctx, containerId, scope);
    return;
  }
  const seq = (pendingSeq.get(containerId) || 0) + 1;
  pendingSeq.set(containerId, seq);
  scheduleIdle(() => {
    if (pendingSeq.get(containerId) !== seq) return;
    void insightsModule.load().then((mod) => {
      if (pendingSeq.get(containerId) !== seq) return;
      mod.renderInsightsCard(ctx, containerId, scope);
    });
  });
}

export function buildInsightSettingsSlot(ctx: UiContext): HTMLDivElement {
  const slot = document.createElement('div');
  renderDeferred(
    slot,
    insightsModule,
    () => slot.isConnected,
    (mod) => {
      slot.replaceChildren(mod.buildInsightSettingsCard(ctx));
    }
  );
  return slot;
}
