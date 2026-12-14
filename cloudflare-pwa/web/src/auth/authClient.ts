import { createCrossTabChannel } from '../sync/crossTab';
import {
  startAuthentication,
  startRegistration,
  type PublicKeyCredentialCreationOptionsJSON,
  type PublicKeyCredentialRequestOptionsJSON,
} from '@simplewebauthn/browser';
import type {
  AdminUserSummary,
  AuthStatusResponse,
  AuthUser,
  InviteSummary,
} from '../../../shared/types';
import { forgetPushOnLogout } from '../ui/pushClient';
import { APP_VERSION } from '../version';

const LAST_ACCOUNT_KEY = 'finance_last_account_v1';

export interface RememberedAccount {
  id: string;
  username: string;
  displayName: string;
  showUtilityTab?: boolean;
}

/**
 * P2-S11: The account THIS tab believes it is signed in as (per tab, unlike localStorage which every tab
 * shares). Sent as X-Expected-User on authenticated writes so the server refuses (409) a write made after
 * another tab switched the shared session cookie to a different account.
 */
let tabExpectedUserId: string | null = null;

export function setAuthExpectedUser(userId: string | null | undefined): void {
  tabExpectedUserId = userId || null;
}

export function authedHeaders(extra: Record<string, string> = {}): Record<string, string> {
  return tabExpectedUserId ? { ...extra, 'x-expected-user': tabExpectedUserId } : extra;
}

export function getRememberedAccount(): RememberedAccount | null {
  try {
    const raw = localStorage.getItem(LAST_ACCOUNT_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<RememberedAccount>;
    if (!parsed.username) return null;
    return {
      id: parsed.id || 'owner',
      username: parsed.username,
      displayName: parsed.displayName || parsed.username,
      showUtilityTab: parsed.showUtilityTab,
    };
  } catch {
    return null;
  }
}

export function saveRememberedAccount(user: AuthUser): void {
  try {
    const data: RememberedAccount = {
      id: user.id,
      username: user.username,
      displayName: user.displayName || user.username,
      showUtilityTab: user.showUtilityTab,
    };
    localStorage.setItem(LAST_ACCOUNT_KEY, JSON.stringify(data));
  } catch {
    // Ignore storage errors
  }
}

export function clearRememberedAccount(): void {
  try {
    localStorage.removeItem(LAST_ACCOUNT_KEY);
  } catch {
    // Ignore
  }
}

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function fromHex(hex: string): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(new ArrayBuffer(hex.length / 2));
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

/**
 * 離線驗證本機快取的 App PIN 雜湊（與伺服器相同 PBKDF2-SHA256 參數）
 */
export async function verifyOfflinePin(
  pin: string,
  saltHex: string,
  expectedHashHex: string
): Promise<boolean> {
  if (!saltHex || !expectedHashHex) return false;
  const keyMaterial = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(pin.trim()),
    'PBKDF2',
    false,
    ['deriveBits']
  );
  const bits = await crypto.subtle.deriveBits(
    {
      name: 'PBKDF2',
      salt: fromHex(saltHex),
      iterations: 100_000,
      hash: 'SHA-256',
    },
    keyMaterial,
    256
  );
  const computed = toHex(new Uint8Array(bits));
  if (computed.length !== expectedHashHex.length) return false;
  let diff = 0;
  for (let i = 0; i < computed.length; i++) {
    diff |= computed.charCodeAt(i) ^ expectedHashHex.charCodeAt(i);
  }
  return diff === 0;
}

export async function fetchAuthStatus(opts?: { signal?: AbortSignal }): Promise<AuthStatusResponse> {
  const res = await fetch('/api/auth/status', {
    credentials: 'same-origin',
    headers: { 'x-client-version': APP_VERSION },
    ...(opts?.signal ? { signal: opts.signal } : {}),
  });
  if (!res.ok) throw new Error('無法取得驗證狀態');
  return (await res.json()) as AuthStatusResponse;
}

export async function setupMasterPassword(
  setupSecret: string,
  password: string,
  username = 'admin',
  displayName = '管理員'
): Promise<AuthUser | null> {
  const res = await fetch('/api/auth/setup', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ setupSecret, username, displayName, password }),
  });
  const body = (await res.json().catch(() => ({}))) as { error?: string; user?: AuthUser };
  if (!res.ok) throw new Error(body.error || '初始化失敗');
  if (body.user) saveRememberedAccount(body.user);
  return body.user || null;
}

export async function loginWithPassword(
  password: string,
  username?: string
): Promise<AuthUser | null> {
  const res = await fetch('/api/auth/login', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: username?.trim() || undefined, password }),
  });
  const body = (await res.json().catch(() => ({}))) as { error?: string; user?: AuthUser };
  if (!res.ok) throw new Error(body.error || '登入失敗');
  if (body.user) saveRememberedAccount(body.user);
  return body.user || null;
}

export async function registerWithInvite(payload: {
  inviteCode: string;
  username: string;
  displayName: string;
  password: string;
}): Promise<AuthUser | null> {
  const res = await fetch('/api/auth/register-invite', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const body = (await res.json().catch(() => ({}))) as { error?: string; user?: AuthUser };
  if (!res.ok) throw new Error(body.error || '邀請碼註冊失敗');
  if (body.user) saveRememberedAccount(body.user);
  return body.user || null;
}

export async function resetPasswordWithResetCode(payload: {
  username: string;
  resetCode: string;
  newPassword: string;
}): Promise<void> {
  const res = await fetch('/api/auth/reset-password', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const body = (await res.json().catch(() => ({}))) as { error?: string };
  if (!res.ok) throw new Error(body.error || '重設密碼失敗');
}

export async function updateMyProfile(patch: {
  username?: string;
  displayName?: string;
  showUtilityTab?: boolean;
}): Promise<AuthUser> {
  const res = await fetch('/api/auth/profile', {
    method: 'PATCH',
    credentials: 'same-origin',
    headers: authedHeaders({ 'content-type': 'application/json' }),
    body: JSON.stringify(patch),
  });
  const body = (await res.json().catch(() => ({}))) as { error?: string; user?: AuthUser };
  if (!res.ok || !body.user) throw new Error(body.error || '更新個人資料失敗');
  saveRememberedAccount(body.user);
  return body.user;
}

export async function changeMyPassword(
  currentPassword: string,
  newPassword: string
): Promise<void> {
  const res = await fetch('/api/auth/change-password', {
    method: 'POST',
    credentials: 'same-origin',
    headers: authedHeaders({ 'content-type': 'application/json' }),
    body: JSON.stringify({ currentPassword, newPassword }),
  });
  const body = (await res.json().catch(() => ({}))) as { error?: string };
  if (!res.ok) throw new Error(body.error || '變更密碼失敗');
}

/**
 * H3: set when logout could not reach the server (offline / 5xx). The HttpOnly session cookie cannot be cleared
 * from script, so the server logout is retried at the next start before anything is shown.
 */
export const PENDING_SERVER_LOGOUT_KEY = 'pf_pending_server_logout';

/** Returns true only when the server confirmed the session was revoked. */
export async function logoutSession(allDevices = false, broadcast = true): Promise<boolean> {
  let ok = false;
  // v2.13.0: stop this account's reminders on this device (needs the session, so before the logout call)
  await forgetPushOnLogout();
  try {
    const res = await fetch(`/api/auth/logout${allDevices ? '?all=1' : ''}`, {
      method: 'POST',
      credentials: 'same-origin',
    });
    ok = res.ok;
  } catch {
    ok = false;
  } finally {
    // P2-C10: tell other tabs even if the request failed (e.g. offline) — this tab is logging out either way
    if (broadcast) {
      try {
        const ch = createCrossTabChannel('personal-finance-account-sync');
        ch?.postMessage({ type: 'logout' });
        ch?.close();
      } catch {
        // Ignore cross-tab messaging errors
      }
    }
  }
  try {
    if (ok) localStorage.removeItem(PENDING_SERVER_LOGOUT_KEY);
    else localStorage.setItem(PENDING_SERVER_LOGOUT_KEY, '1');
  } catch {
    // storage unavailable
  }
  return ok;
}

export async function registerPasskey(deviceName = '我的裝置'): Promise<void> {
  const optRes = await fetch('/api/auth/passkey/register/options', {
    method: 'POST',
    credentials: 'same-origin',
    headers: authedHeaders(),
  });
  if (!optRes.ok) throw new Error('無法啟動 Passkey 註冊');
  const optionsJSON = (await optRes.json()) as PublicKeyCredentialCreationOptionsJSON;
  const attResp = await startRegistration({ optionsJSON });

  const verRes = await fetch('/api/auth/passkey/register/verify', {
    method: 'POST',
    credentials: 'same-origin',
    headers: authedHeaders({ 'content-type': 'application/json' }),
    body: JSON.stringify({ response: attResp, deviceName }),
  });
  const verBody = (await verRes.json().catch(() => ({}))) as { error?: string };
  if (!verRes.ok) throw new Error(verBody.error || 'Passkey 綁定失敗');
}

export async function loginWithPasskey(username?: string): Promise<AuthUser | null> {
  const optRes = await fetch('/api/auth/passkey/login/options', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(username ? { username } : {}),
  });
  const optBody = (await optRes.json()) as PublicKeyCredentialRequestOptionsJSON & { error?: string };
  if (!optRes.ok) throw new Error(optBody.error || '尚未綁定 Passkey');

  const asseResp = await startAuthentication({ optionsJSON: optBody });
  const verRes = await fetch('/api/auth/passkey/login/verify', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(asseResp),
  });
  const verBody = (await verRes.json().catch(() => ({}))) as { error?: string; user?: AuthUser };
  if (!verRes.ok) throw new Error(verBody.error || 'Passkey 登入失敗');
  if (verBody.user) saveRememberedAccount(verBody.user);
  return verBody.user || null;
}

export interface SavePinConfigResponse {
  userId: string;
  pinEnabled: boolean;
  pinId: string | null;
  pinRev: number;
}

export async function savePinConfig(
  payload: {
    enable: boolean;
    currentPin?: string;
    newPin?: string;
  },
  expectedUserId?: string
): Promise<SavePinConfigResponse> {
  const headers = expectedUserId
    ? {
        'content-type': 'application/json',
        'x-expected-user': expectedUserId,
        'x-client-version': APP_VERSION,
      }
    : authedHeaders({ 'content-type': 'application/json', 'x-client-version': APP_VERSION });
  const res = await fetch('/api/auth/pin', {
    method: 'POST',
    credentials: 'same-origin',
    headers,
    body: JSON.stringify(payload),
  });
  const body = (await res.json().catch(() => ({}))) as {
    error?: string;
    userId?: string;
    pinEnabled?: boolean;
    pinId?: string | null;
    pinRev?: number;
  };
  if (!res.ok) throw new Error(body.error || 'PIN 設定失敗');
  return {
    userId: String(body.userId || ''),
    pinEnabled: Boolean(body.pinEnabled),
    pinId: body.pinId ?? null,
    pinRev: Number(body.pinRev ?? 0),
  };
}

export type VerifyOnlinePinResult =
  | { ok: true; userId: string; pinId: string; pinRev: number }
  | { ok: false; kind: 'incorrect'; error: string }
  | { ok: false; kind: 'rate_limited'; error: string; retryAfterSec: number }
  | { ok: false; kind: 'not_enabled'; error: string }
  | { ok: false; kind: 'format'; error: string }
  | { ok: false; kind: 'auth_required'; error: string }
  | { ok: false; kind: 'account_mismatch'; error: string; expectedUserId?: string; actualUserId?: string }
  | { ok: false; kind: 'network'; error: string };

/** v2.53.0 (Pkg H1 §2.4/§3.5): Verify PIN online against server with strict x-expected-user binding. */
export async function verifyOnlinePin(pin: string, expectedUserId: string): Promise<VerifyOnlinePinResult> {
  let res: Response;
  try {
    res = await fetch('/api/auth/pin/verify', {
      method: 'POST',
      credentials: 'same-origin',
      headers: {
        'content-type': 'application/json',
        'x-expected-user': expectedUserId,
      },
      body: JSON.stringify({ pin }),
    });
  } catch {
    return { ok: false, kind: 'network', error: '無法連線至伺服器' };
  }

  if (res.status >= 500) {
    return { ok: false, kind: 'network', error: '伺服器暫時無法回應' };
  }

  const body = (await res.json().catch(() => ({}))) as {
    ok?: boolean;
    error?: string;
    code?: string;
    userId?: string;
    pinId?: string | null;
    pinRev?: number;
    retryAfterSec?: number;
    expectedUserId?: string;
    actualUserId?: string;
  };

  if (res.status === 200 && body.ok && body.userId && body.pinId) {
    return {
      ok: true,
      userId: String(body.userId),
      pinId: String(body.pinId),
      pinRev: Number(body.pinRev ?? 0),
    };
  }
  if (res.status === 401) {
    return { ok: false, kind: 'auth_required', error: body.error || 'AUTH_REQUIRED' };
  }
  if (res.status === 409 || body.code === 'ACCOUNT_MISMATCH') {
    return {
      ok: false,
      kind: 'account_mismatch',
      error: body.error || '目前瀏覽器登入帳號已變更，請重新整理或切換帳號。',
      expectedUserId: body.expectedUserId,
      actualUserId: body.actualUserId,
    };
  }
  if (res.status === 429 || body.code === 'RATE_LIMITED') {
    return {
      ok: false,
      kind: 'rate_limited',
      error: body.error || '嘗試次數過多，請稍後再試。',
      retryAfterSec: Number(body.retryAfterSec) || 900,
    };
  }
  if (res.status === 400 && body.code === 'PIN_NOT_ENABLED') {
    return { ok: false, kind: 'not_enabled', error: body.error || '這個帳號沒有啟用 PIN 鎖。' };
  }
  if (res.status === 400 && body.code === 'PIN_FORMAT') {
    return { ok: false, kind: 'format', error: body.error || 'PIN 碼需為 4～6 位純數字。' };
  }
  return { ok: false, kind: 'incorrect', error: body.error || 'PIN 碼不正確。' };
}

/* ==================== Admin Family Management API ==================== */

export async function fetchAdminDashboard(): Promise<{
  users: AdminUserSummary[];
  invites: InviteSummary[];
}> {
  const res = await fetch('/api/admin/users', { credentials: 'same-origin' });
  const body = (await res.json().catch(() => ({}))) as {
    error?: string;
    users?: AdminUserSummary[];
    invites?: InviteSummary[];
  };
  if (!res.ok) throw new Error(body.error || '無法取得成員清單');
  return { users: body.users || [], invites: body.invites || [] };
}

export async function adminCreateInvite(note: string, expiresInDays = 7): Promise<{
  id: string;
  inviteCode: string;
  note: string;
  expiresAt: string;
}> {
  const res = await fetch('/api/admin/invites', {
    method: 'POST',
    credentials: 'same-origin',
    headers: authedHeaders({ 'content-type': 'application/json' }),
    body: JSON.stringify({ note, expiresInDays }),
  });
  const body = (await res.json().catch(() => ({}))) as {
    error?: string;
    id?: string;
    inviteCode?: string;
    note?: string;
    expiresAt?: string;
  };
  if (!res.ok || !body.inviteCode) throw new Error(body.error || '產生邀請碼失敗');
  return {
    id: body.id || '',
    inviteCode: body.inviteCode,
    note: body.note || '',
    expiresAt: body.expiresAt || '',
  };
}

export async function adminRevokeInvite(inviteId: string): Promise<void> {
  const res = await fetch(`/api/admin/invites/${encodeURIComponent(inviteId)}`, {
    method: 'DELETE',
    credentials: 'same-origin',
    headers: authedHeaders(),
  });
  const body = (await res.json().catch(() => ({}))) as { error?: string };
  if (!res.ok) throw new Error(body.error || '作廢邀請碼失敗');
}

export async function adminCreateResetCode(
  userId: string,
  expiresInMinutes = 30
): Promise<{ resetCode: string; username: string; expiresAt: string }> {
  const res = await fetch(`/api/admin/users/${encodeURIComponent(userId)}/reset-code`, {
    method: 'POST',
    credentials: 'same-origin',
    headers: authedHeaders({ 'content-type': 'application/json' }),
    body: JSON.stringify({ expiresInMinutes }),
  });
  const body = (await res.json().catch(() => ({}))) as {
    error?: string;
    resetCode?: string;
    username?: string;
    expiresAt?: string;
  };
  if (!res.ok || !body.resetCode) throw new Error(body.error || '產生重置碼失敗');
  return {
    resetCode: body.resetCode,
    username: body.username || '',
    expiresAt: body.expiresAt || '',
  };
}

export async function adminUpdateMember(
  userId: string,
  patch: { isActive?: boolean; showUtilityTab?: boolean }
): Promise<AdminUserSummary> {
  const res = await fetch(`/api/admin/users/${encodeURIComponent(userId)}`, {
    method: 'PATCH',
    credentials: 'same-origin',
    headers: authedHeaders({ 'content-type': 'application/json' }),
    body: JSON.stringify(patch),
  });
  const body = (await res.json().catch(() => ({}))) as { error?: string; user?: AdminUserSummary };
  if (!res.ok || !body.user) throw new Error(body.error || '更新成員失敗');
  return body.user;
}
