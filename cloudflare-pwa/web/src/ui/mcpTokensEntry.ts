/**
 * v2.65.0 (Pkg N, docs/SDD_mcp_server.md §4.8, §8.1): 設定視窗裡「連接 AI 助理（MCP）」的卡片。
 * 管理畫面按需載入。伺服器沒開放、也沒有有效權杖時不顯示。
 */
import { authedHeaders } from '../auth/authClient';
import { lazyModule, openDeferred } from './deferredUi';
import { activeTokens, shouldShowEntry, type McpTokenStatus } from './mcpTokensLogic';
import type { UiContext } from './state';

const mcpModule = lazyModule(() => import('./mcpTokensUi'));

/** 上次看得到這張卡片的帳號 id：離線或讀取失敗時才知道要不要顯示，也避免卡片晚一步出現把畫面往下推 */
const ENTRY_SEEN_KEY = 'finance_mcp_entry_v1';

function readSeen(userId: string): boolean {
  try {
    return localStorage.getItem(ENTRY_SEEN_KEY) === userId;
  } catch {
    return false;
  }
}

function writeSeen(userId: string, seen: boolean): void {
  try {
    if (seen) localStorage.setItem(ENTRY_SEEN_KEY, userId);
    else if (localStorage.getItem(ENTRY_SEEN_KEY) === userId) localStorage.removeItem(ENTRY_SEEN_KEY);
  } catch {
    /* ignore */
  }
}

export async function fetchMcpTokenStatus(): Promise<McpTokenStatus> {
  const res = await fetch('/api/mcp-tokens', { credentials: 'same-origin', headers: authedHeaders() });
  const body = (await res.json().catch(() => ({}))) as Partial<McpTokenStatus> & { error?: string };
  if (!res.ok || !Array.isArray(body.tokens)) throw new Error(body.error || '讀取權杖清單失敗');
  return { enabled: body.enabled === true, tokens: body.tokens };
}

export function buildMcpSettingsSlot(ctx: UiContext): HTMLElement {
  const slot = document.createElement('div');
  slot.id = 'mcpSettingsSlot';
  const userId = ctx.state.currentUser?.id;
  if (!userId) return slot;
  const engine = ctx.engine;

  const render = (status: McpTokenStatus | null) => {
    slot.innerHTML = '';
    const card = document.createElement('div');
    card.className = 'ai-card';
    const title = document.createElement('div');
    title.className = 'ai-card-title';
    title.textContent = '連接 AI 助理（MCP）';
    const sub = document.createElement('div');
    sub.className = 'muted ai-card-sub';
    const offline = navigator.onLine === false;
    const count = status ? activeTokens(status).length : 0;
    sub.textContent = offline
      ? '需要網路連線才能管理。已建立的連線不受這台裝置離線影響。'
      : status && !status.enabled
        ? `管理員已關閉此功能，AI 助理目前無法查詢。你還有 ${count} 個權杖，可以在這裡撤銷。`
        : `讓 Claude 等 AI 助理查詢你的帳務，只能讀取、不能修改。${count ? `目前有 ${count} 個有效權杖。` : ''}`;
    const open = document.createElement('button');
    open.type = 'button';
    open.id = 'openMcpTokensBtn';
    open.className = 'btn btn-outline btn-sm';
    open.textContent = '管理連線';
    open.disabled = offline;
    open.addEventListener('click', () => {
      void openDeferred(mcpModule, (ui) => {
        // 載入期間可能已換帳號，或使用者已離開設定視窗
        if (ctx.engine === engine && slot.isConnected) ui.openMcpTokensModal(ctx);
      });
    });
    card.appendChild(title);
    card.appendChild(sub);
    card.appendChild(open);
    slot.appendChild(card);
  };

  if (readSeen(userId)) render(null);
  if (navigator.onLine === false) return slot;
  void fetchMcpTokenStatus().then(
    (status) => {
      if (ctx.state.currentUser?.id !== userId) return;
      const show = shouldShowEntry(status);
      writeSeen(userId, show);
      if (show) render(status);
      else slot.innerHTML = '';
    },
    () => undefined // 讀不到時維持原狀；管理畫面會顯示錯誤並可重試
  );
  return slot;
}
