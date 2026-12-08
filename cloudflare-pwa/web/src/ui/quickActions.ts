/**
 * v2.49.0: 主畫面快速入口（manifest shortcuts、share_target、?action= deep link）。
 *
 * 安全原則（SDD QC-1～QC-4）：
 * - 白名單比對，未知值一律忽略，不把參數拼進 DOM 或 selector。
 * - 待執行的 action 只暫存在記憶體，不寫入 localStorage，等鎖屏解除後才觸發；未登入時捨棄。
 * - 執行前以 history.replaceState 移除 action 參數，重新整理不會重觸發。
 * - 分享圖片暫存在獨立 Cache（finance-share-inbox），讀取後（成功、取消、過期或登出）一律立即刪除。
 */
import {
  attachSharedImageToAi,
  isAiQuickEntryReady,
  maybeRefreshAiStatus,
  openAiPhotoPrompt,
  openAiQuickEntry,
  prefillSharedTextToAi,
  showAiNotConfiguredNotice,
} from './aiUi';
import { showToast } from './helpers';
import { renderLogCategories } from './logTab';
import type { UiContext } from './state';

export type QuickAction = 'add-expense' | 'add-income' | 'ai-text' | 'ai-photo' | 'shared-image';
export type ShareTargetError = 'type' | 'size' | 'offline-sw' | 'empty' | 'read';

export const QUICK_ACTIONS: readonly QuickAction[] = [
  'add-expense',
  'add-income',
  'ai-text',
  'ai-photo',
  'shared-image',
] as const;

const QUICK_ACTION_SET = new Set<string>(QUICK_ACTIONS);
const SHARE_ERROR_SET = new Set<string>(['type', 'size', 'offline-sw', 'empty', 'read']);

export const SHARE_INBOX_CACHE = 'finance-share-inbox';
export const SHARE_LATEST_IMAGE_URL = '/__share/latest';
export const SHARE_LATEST_TEXT_URL = '/__share/latest-text';
export const SHARE_TTL_MS = 10 * 60 * 1000;

export interface QuickActionMeta {
  action: QuickAction;
  error?: ShareTargetError;
  more?: boolean;
}

/**
 * 純函式：嚴格白名單解析 URL search 的 ?action= 參數。
 * 未知值、大小寫不符、重複出現 action 參數、空值或過長字串一律回傳 null。
 */
export function parseQuickAction(search: string): QuickAction | null {
  if (!search || typeof search !== 'string') return null;
  let params: URLSearchParams;
  try {
    params = new URLSearchParams(search);
  } catch {
    return null;
  }
  const all = params.getAll('action');
  if (all.length !== 1) return null;
  const raw = all[0];
  if (!raw || raw.length > 32 || !QUICK_ACTION_SET.has(raw)) return null;
  return raw as QuickAction;
}

export function parseQuickActionMeta(search: string): QuickActionMeta | null {
  const action = parseQuickAction(search);
  if (!action) return null;
  const params = new URLSearchParams(search);
  const rawErr = params.get('error') || '';
  const error = SHARE_ERROR_SET.has(rawErr) ? (rawErr as ShareTargetError) : undefined;
  const more = params.get('more') === '1' ? true : undefined;
  return { action, error, more };
}

/** 移除網址列上的 action（及 share_target 附加的 error/more）參數 */
export function stripQuickActionFromUrl(): void {
  try {
    const url = new URL(window.location.href);
    const hadAction = url.searchParams.has('action');
    if (!hadAction) return;
    url.searchParams.delete('action');
    url.searchParams.delete('error');
    url.searchParams.delete('more');
    window.history.replaceState({}, '', url.pathname + url.search + url.hash);
  } catch {
    // ignore
  }
}

/** 僅暫存在記憶體的待執行 quick action（不寫 localStorage，避免鎖屏或共用裝置殘留） */
let pendingAction: QuickActionMeta | null = null;

export function setPendingQuickAction(meta: QuickActionMeta | null): void {
  pendingAction = meta;
}

export function clearPendingQuickAction(): void {
  pendingAction = null;
}

export function flushPendingQuickAction(ctx: UiContext): void {
  const next = pendingAction;
  if (!next) return;
  pendingAction = null;
  stripQuickActionFromUrl();
  void runQuickAction(ctx, next.action, next);
}

/** 清除 share_target 暫存快取（讀取後、取消、過期或登出時呼叫） */
export async function clearShareInboxCache(): Promise<void> {
  if (typeof caches === 'undefined') return;
  try {
    const cache = await caches.open(SHARE_INBOX_CACHE);
    await Promise.all([
      cache.delete(SHARE_LATEST_IMAGE_URL).catch(() => false),
      cache.delete(SHARE_LATEST_TEXT_URL).catch(() => false),
    ]);
  } catch {
    // ignore
  }
}

function openEntryWithType(ctx: UiContext, presetType: '日常花費' | '其他收入'): void {
  if (document.documentElement.dataset.ui === 'simple') {
    ctx.openQuickAdd();
  } else {
    ctx.navigateToTab('log');
  }
  const chip = document.querySelector<HTMLButtonElement>(`#logTypeChips [data-type="${presetType}"]`);
  if (chip) {
    chip.click();
  } else {
    ctx.state.logType = presetType;
    renderLogCategories(ctx);
  }
  window.setTimeout(() => {
    const amt = document.getElementById('amountInput') as HTMLInputElement | null;
    amt?.focus();
  }, 80);
}

async function ensureAiStatusLoaded(): Promise<boolean> {
  if (isAiQuickEntryReady()) return true;
  if (typeof navigator !== 'undefined' && navigator.onLine !== false) {
    await maybeRefreshAiStatus(false).catch(() => null);
  }
  return isAiQuickEntryReady();
}

function shareErrorMessage(error: ShareTargetError): string {
  switch (error) {
    case 'offline-sw':
      return 'App 剛完成啟動或更新，請重新分享一次。';
    case 'type':
      return '不支援的圖片格式，請分享 PNG、JPG、WebP 或 HEIC 圖片。';
    case 'size':
      return '圖片檔案過大（上限 15 MB），請壓縮後再分享。';
    case 'empty':
      return '沒有收到可讀取的圖片或文字內容。';
    default:
      return '無法讀取分享內容，請重新分享一次。';
  }
}

async function consumeSharedInbox(ctx: UiContext, meta?: { error?: ShareTargetError; more?: boolean }): Promise<void> {
  if (meta?.error) {
    await clearShareInboxCache();
    showToast(shareErrorMessage(meta.error), 'error');
    return;
  }

  let sharedImage: Blob | null = null;
  let sharedText: string | null = null;
  let expired = false;

  if (typeof caches !== 'undefined') {
    try {
      const cache = await caches.open(SHARE_INBOX_CACHE);
      const imgRes = await cache.match(SHARE_LATEST_IMAGE_URL);
      const txtRes = imgRes ? undefined : await cache.match(SHARE_LATEST_TEXT_URL);
      const hit = imgRes || txtRes;
      if (hit) {
        const sharedAt = Number(hit.headers.get('x-shared-at') || '0');
        if (!Number.isFinite(sharedAt) || sharedAt <= 0 || Date.now() - sharedAt > SHARE_TTL_MS) {
          expired = true;
        } else if (imgRes) {
          sharedImage = await imgRes.blob();
        } else if (txtRes) {
          sharedText = (await txtRes.text()).trim();
        }
      }
    } catch {
      // ignore storage read error
    } finally {
      await clearShareInboxCache();
    }
  }

  if (expired) {
    showToast('分享內容已超過 10 分鐘過期，請重新分享。');
    return;
  }
  if (!sharedImage && !sharedText) {
    return;
  }
  if (meta?.more) {
    showToast('一次只能分享一張圖片，已先帶入第一張。');
  }

  const ready = await ensureAiStatusLoaded();
  if (!ready) {
    showAiNotConfiguredNotice(ctx, 'AI 記帳尚未設定，請先填入 Gemini 金鑰，就能把分享的截圖或文字自動轉成草稿。');
    showToast('AI 記帳尚未設定，請先到設定填寫 Gemini 金鑰');
    return;
  }

  if (sharedImage) {
    await attachSharedImageToAi(ctx, sharedImage);
  } else if (sharedText) {
    prefillSharedTextToAi(ctx, sharedText);
  }
}

export async function runQuickAction(
  ctx: UiContext,
  action: QuickAction,
  meta?: { error?: ShareTargetError; more?: boolean }
): Promise<void> {
  stripQuickActionFromUrl();
  switch (action) {
    case 'add-expense':
      openEntryWithType(ctx, '日常花費');
      return;
    case 'add-income':
      openEntryWithType(ctx, '其他收入');
      return;
    case 'ai-text': {
      const ready = await ensureAiStatusLoaded();
      if (ready) {
        openAiQuickEntry(ctx, 'text');
      } else {
        openEntryWithType(ctx, '日常花費');
        showToast('AI 記帳尚未設定，已先開啟一般記帳表單');
      }
      return;
    }
    case 'ai-photo': {
      const ready = await ensureAiStatusLoaded();
      if (ready) {
        openAiPhotoPrompt(ctx);
      } else {
        openEntryWithType(ctx, '日常花費');
        showToast('AI 記帳尚未設定，已先開啟一般記帳表單');
      }
      return;
    }
    case 'shared-image':
      await consumeSharedInbox(ctx, meta);
      return;
  }
}
