/**
 * v2.13.0: 推播通知的瀏覽器端：判斷支援度、向瀏覽器訂閱、跟伺服器同步訂閱與偏好設定。
 * 畫面在 pushUi.ts。
 */
import { DEFAULT_PUSH_PREFS, normalizePushPrefs, type PushPrefs } from '../../../shared/pushNotifications';

export type PushSupport =
  | { ok: true }
  /** iPhone / iPad 在 Safari 分頁裡：要先加入主畫面 */
  | { ok: false; reason: 'ios-needs-install' }
  | { ok: false; reason: 'unsupported' };

export function isIosDevice(nav: Pick<Navigator, 'userAgent' | 'platform' | 'maxTouchPoints'> = navigator): boolean {
  return /iPad|iPhone|iPod/.test(nav.userAgent) || (nav.platform === 'MacIntel' && nav.maxTouchPoints > 1);
}

export function isStandaloneApp(): boolean {
  const nav = navigator as Navigator & { standalone?: boolean };
  return Boolean(nav.standalone) || (typeof window.matchMedia === 'function' && window.matchMedia('(display-mode: standalone)').matches);
}

export function detectPushSupport(): PushSupport {
  const hasApis = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
  if (hasApis) return { ok: true };
  if (isIosDevice() && !isStandaloneApp()) return { ok: false, reason: 'ios-needs-install' };
  return { ok: false, reason: 'unsupported' };
}

/** VAPID 公鑰（base64url）→ PushManager.subscribe 要的 applicationServerKey */
export function urlBase64ToUint8Array(base64: string): Uint8Array<ArrayBuffer> {
  const padded = (base64 + '='.repeat((4 - (base64.length % 4)) % 4)).replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(padded);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

function sameKey(sub: PushSubscription, publicKey: string): boolean {
  const current = sub.options?.applicationServerKey;
  if (!current) return true; // older browsers do not expose it — assume it matches
  const a = new Uint8Array(current);
  const b = urlBase64ToUint8Array(publicKey);
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

async function api<T>(method: string, path: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, {
      method,
      credentials: 'same-origin',
      headers: body !== undefined ? { 'content-type': 'application/json' } : undefined,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new Error('需要網路連線才能設定通知');
  }
  const data = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new Error(data.error === 'AUTH_REQUIRED' ? '請先重新登入' : data.error || '通知設定失敗');
  return data;
}

export async function fetchPushConfig(): Promise<{ available: boolean; publicKey: string | null }> {
  return api('GET', '/api/push/config');
}

async function registration(): Promise<ServiceWorkerRegistration> {
  const reg = await Promise.race([
    navigator.serviceWorker.ready,
    new Promise<never>((_, reject) => setTimeout(() => reject(new Error('Service Worker 尚未啟動，請重新整理後再試')), 8000)),
  ]);
  return reg;
}

export async function currentBrowserSubscription(): Promise<PushSubscription | null> {
  try {
    return await (await registration()).pushManager.getSubscription();
  } catch {
    return null;
  }
}

export interface PushDeviceState {
  permission: NotificationPermission;
  subscribed: boolean;
  prefs: PushPrefs;
}

/** 這台裝置目前的狀態：瀏覽器有訂閱、而且伺服器上屬於這個帳號，才算開啟 */
export async function readPushDeviceState(): Promise<PushDeviceState> {
  const permission = Notification.permission;
  const sub = await currentBrowserSubscription();
  if (!sub || permission !== 'granted') return { permission, subscribed: false, prefs: DEFAULT_PUSH_PREFS };
  const res = await api<{ subscribed: boolean; prefs: PushPrefs | null }>('POST', '/api/push/subscription/status', {
    endpoint: sub.endpoint,
  });
  return { permission, subscribed: res.subscribed, prefs: normalizePushPrefs(res.prefs ?? DEFAULT_PUSH_PREFS) };
}

/**
 * 開啟通知。`Notification.requestPermission()` 必須在點擊當下呼叫（iOS Safari 等太久就不跳詢問視窗），
 * 所以公鑰要先用 fetchPushConfig 拿好再傳進來。
 */
export async function enablePush(publicKey: string, prefs: PushPrefs): Promise<PushPrefs> {
  const permission = await Notification.requestPermission();
  if (permission !== 'granted') {
    throw new Error(permission === 'denied' ? '通知權限被拒絕了，請到系統設定允許「財務管家」的通知' : '沒有允許通知');
  }
  const reg = await registration();
  let sub = await reg.pushManager.getSubscription();
  if (sub && !sameKey(sub, publicKey)) {
    await sub.unsubscribe().catch(() => false); // the server's key changed: subscribe again
    sub = null;
  }
  if (!sub) {
    sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlBase64ToUint8Array(publicKey) });
  }
  const res = await api<{ prefs: PushPrefs }>('POST', '/api/push/subscription', { subscription: sub.toJSON(), prefs });
  return normalizePushPrefs(res.prefs);
}

export async function savePushPrefs(prefs: PushPrefs): Promise<PushPrefs> {
  const sub = await currentBrowserSubscription();
  if (!sub) throw new Error('這台裝置尚未開啟通知');
  const res = await api<{ prefs: PushPrefs }>('PUT', '/api/push/subscription/prefs', { endpoint: sub.endpoint, prefs });
  return normalizePushPrefs(res.prefs);
}

export async function sendTestPush(): Promise<void> {
  const sub = await currentBrowserSubscription();
  if (!sub) throw new Error('這台裝置尚未開啟通知');
  await api('POST', '/api/push/test', { endpoint: sub.endpoint });
}

/** 關閉這台裝置的通知：伺服器刪除訂閱，瀏覽器也取消訂閱 */
export async function disablePush(): Promise<void> {
  const sub = await currentBrowserSubscription();
  if (!sub) return;
  await api('POST', '/api/push/unsubscribe', { endpoint: sub.endpoint });
  await sub.unsubscribe().catch(() => false);
}

/**
 * 登出前呼叫：這台裝置不再收到這個帳號的提醒。盡力而為（離線或逾時就略過），不擋住登出。
 */
export async function forgetPushOnLogout(timeoutMs = 3000): Promise<void> {
  if (!('serviceWorker' in navigator) || !('PushManager' in window)) return;
  const work = (async () => {
    const reg = await navigator.serviceWorker.getRegistration();
    const sub = await reg?.pushManager.getSubscription();
    if (!sub) return;
    await fetch('/api/push/unsubscribe', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ endpoint: sub.endpoint }),
    }).catch(() => undefined);
    await sub.unsubscribe().catch(() => false);
  })().catch(() => undefined);
  await Promise.race([work, new Promise((r) => setTimeout(r, timeoutMs))]);
}
