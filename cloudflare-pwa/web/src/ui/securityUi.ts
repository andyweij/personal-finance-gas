import { todayInTimeZone } from '../../../shared/dates';
import { exportCashFlowCsv } from '../../../shared/csv';
import {
  changeMyPassword,
  clearRememberedAccount,
  fetchAuthStatus,
  getRememberedAccount,
  loginWithPasskey,
  loginWithPassword,
  logoutSession,
  registerPasskey,
  registerWithInvite,
  resetPasswordWithResetCode,
  savePinConfig,
  setupMasterPassword,
  updateMyProfile,
  verifyOfflinePin, setAuthExpectedUser
} from '../auth/authClient';
import { triggerOfflineFaceIdUnlock } from '../auth/offlineWebAuthn';
import { openFamilyAdminModal } from './adminUi';
import { openHelpGuideModal } from './helpGuideEntry';
import {
  closeModal,
  downloadTextFile,
  el,
  EYE_OFF_SVG,
  EYE_OPEN_SVG,
  makeInputField,
  openModal,
  setLoading,
  showToast, bindSubmit } from './helpers';
import { APP_VERSION, BUILD_COMMIT, DB_SCHEMA_VERSION } from '../version';
import { getCurrentUiVariant } from './uiVariant';
import { buildPushSettingsCard } from './pushUi';
import { buildInsightSettingsSlot } from './insightsEntry';
import { buildAiSettingsCard } from './aiUi';
import { getPetSkin, getPetTalkStyle, hasCustomPetPosition, isPetEnabled, resetPetPosition, setPetEnabled, setPetSkin, setPetTalkStyle } from './petUi';
import { clearPetTalkCache } from './petTalkAi';
import { PET_SKINS, petSpriteUrl, readPetAiTalk, writePetAiTalk } from './petLogic';
import { PET_TALK_STYLES } from '../../../shared/aiPetTalk';
import { lazyModule, renderDeferred } from './deferredUi';
import { renderLockTheme, renderThemedPinDots } from './lockTheme';
import { readThemePack } from './themePackLogic';
import { clearPendingQuickAction, clearShareInboxCache, flushPendingQuickAction } from './quickActions';
import { openCategoryRulesModal } from './categoryRulesEntry';
import { openEinvoiceImportModal } from './einvoiceImportEntry';
import type { UiContext } from './state';
import { applyAuthMetaToState } from './state';

let pinInput = '';
let pinVerifySeq = 0;
let pinFeedbackTimer: ReturnType<typeof setTimeout> | undefined;
const themeStudio = lazyModule(() => import('./themeStudioUi'));

/**
 * M11: local PIN attempt throttling (per device, survives reload). After 5 wrong PINs the keypad is locked
 * for 30 s, doubling with each further failure up to 15 minutes. A successful unlock resets it.
 */
const PIN_ATTEMPTS_KEY = 'pf_pin_attempts';
const PIN_FREE_ATTEMPTS = 5;

function readPinAttempts(): { fails: number; lockedUntil: number } {
  try {
    const raw = localStorage.getItem(PIN_ATTEMPTS_KEY);
    if (!raw) return { fails: 0, lockedUntil: 0 };
    const parsed = JSON.parse(raw) as { fails?: number; lockedUntil?: number };
    return { fails: Number(parsed.fails) || 0, lockedUntil: Number(parsed.lockedUntil) || 0 };
  } catch {
    return { fails: 0, lockedUntil: 0 };
  }
}

function pinLockRemainingSec(): number {
  const { lockedUntil } = readPinAttempts();
  return Math.max(0, Math.ceil((lockedUntil - Date.now()) / 1000));
}

function recordPinFailure(): void {
  const cur = readPinAttempts();
  const fails = cur.fails + 1;
  const over = fails - PIN_FREE_ATTEMPTS;
  const lockedUntil = over >= 0 ? Date.now() + Math.min(15 * 60_000, 30_000 * 2 ** over) : 0;
  try {
    localStorage.setItem(PIN_ATTEMPTS_KEY, JSON.stringify({ fails, lockedUntil }));
  } catch {
    // storage unavailable — throttling falls back to none
  }
}

function resetPinFailures(): void {
  try {
    localStorage.removeItem(PIN_ATTEMPTS_KEY);
  } catch {
    // ignore
  }
}

function showPinLockedMessage(): boolean {
  const wait = pinLockRemainingSec();
  if (wait <= 0) return false;
  pinInput = '';
  renderPinDots();
  el('pinError').textContent = `PIN 錯誤次數過多，請於 ${wait} 秒後再試`;
  return true;
}

export type AuthScreenMode = 'setup' | 'login' | 'register' | 'reset';

export interface AuthPrefill {
  username?: string;
  inviteCode?: string;
  resetCode?: string;
  forceSwitchAccount?: boolean;
}

export function isAnyLockEnabled(ctx: UiContext): boolean {
  return Boolean(
    (ctx.state.pinEnabled && ctx.state.pinHash) ||
      (ctx.state.biometricLockEnabled && ctx.state.passkeys.length > 0)
  );
}

export function updateSecurityButtons(ctx: UiContext): void {
  const lockedCapable = isAnyLockEnabled(ctx);
  el('lockNowBtn').style.display = lockedCapable ? 'inline-flex' : 'none';
  el('securityBtn').classList.toggle('active', lockedCapable || ctx.state.idleMinutes > 0);
  el('maskEyeSvg').innerHTML = ctx.state.masked ? EYE_OFF_SVG : EYE_OPEN_SVG;
  el('maskBtn').classList.toggle('active', ctx.state.masked);
}

function clearAuthQueryParams(): void {
  try {
    const url = new URL(window.location.href);
    if (url.searchParams.has('invite') || url.searchParams.has('reset') || url.searchParams.has('user')) {
      url.searchParams.delete('invite');
      url.searchParams.delete('reset');
      url.searchParams.delete('user');
      window.history.replaceState({}, '', url.pathname + url.search + url.hash);
    }
  } catch {
    // Ignore history API issues
  }
}

export function openAuthScreen(
  ctx: UiContext,
  mode: AuthScreenMode,
  hintMsg = '',
  onSuccess?: () => void,
  prefill: AuthPrefill = {}
): void {
  const titles: Record<AuthScreenMode, string> = {
    setup: '首次初始化金流嶼',
    login: '登入金流嶼',
    register: '使用邀請碼註冊帳號',
    reset: '使用重置碼重設密碼',
  };
  const subs: Record<AuthScreenMode, string> = {
    setup: '建立第一位管理員帳號與主密碼（需輸入 SETUP_SECRET）',
    login: '支援 Face ID / Passkey 免帳號一鍵登入，或以主密碼登入',
    register: '每個家庭成員皆有完全獨立的私人帳本，邀請碼註冊後立即失效',
    reset: '輸入管理員提供的一次性重置碼並自行設定新密碼',
  };

  el('authTitle').textContent = titles[mode];
  el('authSub').textContent = hintMsg || subs[mode];
  el('authError').textContent = '';

  const body = el('authBody');
  body.innerHTML = '';

  // Mode switcher for non-setup flows
  if (mode !== 'setup') {
    const seg = document.createElement('div');
    seg.className = 'seg-bar cols-3';
    seg.style.marginBottom = '14px';
    const tabs: Array<{ id: AuthScreenMode; label: string }> = [
      { id: 'login', label: '登入' },
      { id: 'register', label: '邀請碼註冊' },
      { id: 'reset', label: '重設密碼' },
    ];
    for (const t of tabs) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'seg-btn' + (mode === t.id ? ' active' : '');
      btn.textContent = t.label;
      btn.addEventListener('click', () => openAuthScreen(ctx, t.id, '', onSuccess));
      seg.appendChild(btn);
    }
    body.appendChild(seg);
  }

  const finishAuthenticatedUser = async (
    user: { id: string; username: string; displayName: string; role: 'admin' | 'member'; showUtilityTab: boolean } | null,
    toastMsg: string
  ) => {
    clearAuthQueryParams();
    ctx.state.authenticated = true;
    if (user) {
      await ctx.switchAccountDb(user);
    }
    try {
      const status = await fetchAuthStatus();
      if (status.authenticated && status.user) {
        if (!user || status.user.id !== user.id) {
          await ctx.switchAccountDb(status.user);
        }
        ctx.state.currentUser = status.user;
        setAuthExpectedUser(ctx.state.currentUser?.id ?? null);
        // M9: store the server's PIN / passkeys, then read all lock settings back from the shared meta
        await ctx.engine.updateLocalPinCache(Boolean(status.pinEnabled), status.pinSalt || null, status.pinHash || null);
        await ctx.engine.updateLocalPasskeysCache(status.passkeys || []);
        applyAuthMetaToState(ctx.state, ctx.engine.getMeta());
        ctx.applyUtilityTabVisibility();
        showSecurityNotices(status.securityNotices);
        updateSecurityButtons(ctx);
      }
    } catch {
      // Proceed even if status fetch fails
    }
    el('authScreen').classList.remove('open');
    showToast(toastMsg, 'success');
    onSuccess?.();
  };

  if (mode === 'login') {
    const supportsWebAuthn = typeof window !== 'undefined' && typeof window.PublicKeyCredential !== 'undefined';
    const remembered = prefill.forceSwitchAccount ? null : getRememberedAccount();

    if (supportsWebAuthn) {
      const pkBtn = document.createElement('button');
      pkBtn.type = 'button';
      pkBtn.className = 'btn btn-primary btn-block';
      pkBtn.style.marginBottom = '14px';
      pkBtn.textContent = '使用 Face ID / Passkey 一鍵登入';
      pkBtn.addEventListener('click', async () => {
        el('authError').textContent = '';
        setLoading(true);
        try {
          const user = await loginWithPasskey();
          await finishAuthenticatedUser(user, `Passkey 登入成功${user ? `（${user.displayName}）` : ''}`);
        } catch (err) {
          el('authError').textContent = err instanceof Error ? err.message : 'Passkey 登入失敗';
        } finally {
          setLoading(false);
        }
      });
      body.appendChild(pkBtn);
    }

    const form = document.createElement('form');

    if (remembered && !prefill.username) {
      const card = document.createElement('div');
      card.style.cssText =
        'display:flex;justify-content:space-between;align-items:center;gap:8px;padding:10px 12px;border-radius:11px;background:var(--surface-alt);margin-bottom:12px';
      const info = document.createElement('div');
      const label = document.createElement('div');
      label.style.cssText = 'font-size:13px;font-weight:700';
      label.textContent = `以 ${remembered.displayName} 繼續登入`;
      const sub = document.createElement('div');
      sub.className = 'muted';
      sub.style.fontSize = '11px';
      sub.textContent = `帳號：@${remembered.username}（只需輸入主密碼）`;
      info.appendChild(label);
      info.appendChild(sub);

      const switchBtn = document.createElement('button');
      switchBtn.type = 'button';
      switchBtn.className = 'btn btn-outline btn-sm';
      switchBtn.textContent = '切換帳號';
      switchBtn.addEventListener('click', () => {
        clearRememberedAccount();
        openAuthScreen(ctx, 'login', hintMsg, onSuccess, { forceSwitchAccount: true });
      });

      card.appendChild(info);
      card.appendChild(switchBtn);
      form.appendChild(card);

      const hiddenUser = document.createElement('input');
      hiddenUser.type = 'hidden';
      hiddenUser.id = 'authUser';
      hiddenUser.value = remembered.username;
      form.appendChild(hiddenUser);
    } else {
      form.appendChild(
        makeInputField('帳號', 'authUser', 'text', prefill.username || '', '例如 admin 或 mom', true)
      );
    }

    form.appendChild(makeInputField('主密碼', 'authPwd', 'password', '', '輸入主密碼', true));

    const submit = document.createElement('button');
    submit.type = 'submit';
    submit.className = supportsWebAuthn ? 'btn btn-outline btn-block' : 'btn btn-primary btn-block';
    submit.textContent = '以主密碼登入';
    form.appendChild(submit);

    // 若已有本機離線快取資料，允許上次登入者在離線時繼續檢視與記帳
    // H3: only when the device is really offline — when the server is reachable, signing in is required
    if (ctx.engine.getMeta().lastSyncedAt && remembered && typeof navigator !== 'undefined' && navigator.onLine === false) {
      const offlineBtn = document.createElement('button');
      offlineBtn.type = 'button';
      offlineBtn.className = 'btn btn-outline btn-block';
      offlineBtn.style.marginTop = '8px';
      offlineBtn.textContent = `暫時離線繼續使用（${remembered.displayName}）`;
      offlineBtn.addEventListener('click', () => {
        el('authScreen').classList.remove('open');
      });
      form.appendChild(offlineBtn);
    }

    bindSubmit(form, async (e) => {
      e.preventDefault();
      el('authError').textContent = '';
      setLoading(true);
      try {
        const username = el<HTMLInputElement>('authUser').value.trim();
        const pwd = el<HTMLInputElement>('authPwd').value;
        const user = await loginWithPassword(pwd, username);
        await finishAuthenticatedUser(user, '驗證成功，正在同步最新帳本...');
      } catch (err) {
        el('authError').textContent = err instanceof Error ? err.message : '驗證失敗';
      } finally {
        setLoading(false);
      }
    });

    body.appendChild(form);
    el('authScreen').classList.add('open');
    return;
  }

  if (mode === 'setup') {
    const form = document.createElement('form');
    form.appendChild(
      makeInputField('初始化密鑰 (SETUP_SECRET)', 'authSecret', 'password', '', 'wrangler secret 設定之密鑰', true)
    );
    form.appendChild(makeInputField('管理員帳號', 'authUser', 'text', 'admin', '例如 admin 或 andy', true));
    form.appendChild(makeInputField('顯示名稱', 'authDisplay', 'text', '管理員', '例如 Andy', false));
    form.appendChild(makeInputField('設定主密碼（至少 8 碼）', 'authPwd', 'password', '', '建議含英數符號', true));

    const submit = document.createElement('button');
    submit.type = 'submit';
    submit.className = 'btn btn-primary btn-block';
    submit.textContent = '完成初始化並進入系統';
    form.appendChild(submit);

    bindSubmit(form, async (e) => {
      e.preventDefault();
      el('authError').textContent = '';
      setLoading(true);
      try {
        const sec = el<HTMLInputElement>('authSecret').value;
        const username = el<HTMLInputElement>('authUser').value.trim();
        const displayName = el<HTMLInputElement>('authDisplay').value.trim();
        const pwd = el<HTMLInputElement>('authPwd').value;
        const user = await setupMasterPassword(sec, pwd, username, displayName);
        ctx.state.initialized = true;
        await finishAuthenticatedUser(user, '初始化完成，已自動登入！');
      } catch (err) {
        el('authError').textContent = err instanceof Error ? err.message : '初始化失敗';
      } finally {
        setLoading(false);
      }
    });

    body.appendChild(form);
    el('authScreen').classList.add('open');
    return;
  }

  if (mode === 'register') {
    const form = document.createElement('form');
    form.appendChild(
      makeInputField('一次性邀請碼', 'regInvite', 'text', prefill.inviteCode || '', 'INV-XXXX-XXXX-XXXX', true)
    );
    form.appendChild(makeInputField('自訂登入帳號（英數字）', 'regUser', 'text', '', '例如 mom、david', true));
    form.appendChild(makeInputField('顯示名稱', 'regDisplay', 'text', '', '例如 媽媽（選填）', false));
    form.appendChild(makeInputField('設定主密碼（至少 8 碼）', 'regPwd', 'password', '', '此密碼僅你本人知道', true));
    form.appendChild(makeInputField('確認主密碼', 'regPwd2', 'password', '', '再次輸入主密碼', true));

    const submit = document.createElement('button');
    submit.type = 'submit';
    submit.className = 'btn btn-primary btn-block';
    submit.textContent = '完成註冊並建立專屬帳本';
    form.appendChild(submit);

    bindSubmit(form, async (e) => {
      e.preventDefault();
      el('authError').textContent = '';
      const pwd = el<HTMLInputElement>('regPwd').value;
      const pwd2 = el<HTMLInputElement>('regPwd2').value;
      if (pwd !== pwd2) {
        el('authError').textContent = '兩次輸入的密碼不一致。';
        return;
      }
      setLoading(true);
      try {
        const user = await registerWithInvite({
          inviteCode: el<HTMLInputElement>('regInvite').value.trim(),
          username: el<HTMLInputElement>('regUser').value.trim(),
          displayName: el<HTMLInputElement>('regDisplay').value.trim(),
          password: pwd,
        });
        await finishAuthenticatedUser(user, '註冊成功！已建立專屬獨立帳本');
      } catch (err) {
        el('authError').textContent = err instanceof Error ? err.message : '註冊失敗';
      } finally {
        setLoading(false);
      }
    });

    body.appendChild(form);
    el('authScreen').classList.add('open');
    return;
  }

  // mode === 'reset'
  const form = document.createElement('form');
  form.appendChild(makeInputField('帳號', 'rstUser', 'text', prefill.username || '', '輸入你的帳號', true));
  form.appendChild(
    makeInputField('一次性密碼重置碼', 'rstCode', 'text', prefill.resetCode || '', 'RST-XXXX-XXXX-XXXX', true)
  );
  form.appendChild(makeInputField('設定新密碼（至少 8 碼）', 'rstPwd', 'password', '', '僅你本人知道的新密碼', true));
  form.appendChild(makeInputField('確認新密碼', 'rstPwd2', 'password', '', '再次輸入新密碼', true));

  const submit = document.createElement('button');
  submit.type = 'submit';
  submit.className = 'btn btn-primary btn-block';
  submit.textContent = '重設密碼';
  form.appendChild(submit);

  bindSubmit(form, async (e) => {
    e.preventDefault();
    el('authError').textContent = '';
    const pwd = el<HTMLInputElement>('rstPwd').value;
    const pwd2 = el<HTMLInputElement>('rstPwd2').value;
    if (pwd !== pwd2) {
      el('authError').textContent = '兩次輸入的新密碼不一致。';
      return;
    }
    setLoading(true);
    try {
      const username = el<HTMLInputElement>('rstUser').value.trim();
      await resetPasswordWithResetCode({
        username,
        resetCode: el<HTMLInputElement>('rstCode').value.trim(),
        newPassword: pwd,
      });
      clearAuthQueryParams();
      showToast('密碼已重設完成，請以新密碼登入', 'success');
      openAuthScreen(ctx, 'login', '密碼已重設完成，請輸入新密碼登入', onSuccess, { username });
    } catch (err) {
      el('authError').textContent = err instanceof Error ? err.message : '重設密碼失敗';
    } finally {
      setLoading(false);
    }
  });

  body.appendChild(form);
  el('authScreen').classList.add('open');
}

/* ==================== Offline Face ID + PIN Lock Screen ==================== */

function renderPinDots(): void {
  renderThemedPinDots(el('pinDots'), readThemePack(), pinInput.length);
}

function resetPinFeedback(): void {
  clearTimeout(pinFeedbackTimer);
  el('pinDots').classList.remove('pin-shake');
  const guardian = document.getElementById('lockGuardianSlot');
  if (guardian) delete guardian.dataset.guardianState;
}

function showPinFeedback(): void {
  resetPinFeedback();
  const dots = el('pinDots');
  // Restart the animation if another failed attempt follows immediately.
  void dots.offsetWidth;
  dots.classList.add('pin-shake');
  const guardian = document.getElementById('lockGuardianSlot');
  if (guardian) guardian.dataset.guardianState = 'error';
  pinFeedbackTimer = setTimeout(resetPinFeedback, 1200);
}

export function openLockScreen(ctx: UiContext, errMsg = ''): void {
  pinInput = '';
  pinVerifySeq += 1;
  resetPinFeedback();
  renderLockTheme(document, readThemePack());
  const hasFaceId = ctx.state.passkeys.length > 0;
  const hasPin = Boolean(ctx.state.pinEnabled && ctx.state.pinHash);

  el('pinError').textContent = errMsg;
  el('lockFaceIdBtn').style.display = hasFaceId ? 'inline-flex' : 'none';
  el('pinDots').style.display = hasPin ? 'flex' : 'none';
  el('pinPad').style.display = hasPin ? 'grid' : 'none';
  el('lockUsePasswordBtn').style.display = !hasPin ? 'inline-flex' : 'none';

  el('lockSub').textContent =
    hasFaceId && hasPin
      ? '輸入 4～6 位數 PIN 正確即自動解鎖，或點擊刷 Face ID'
      : hasFaceId
        ? '點擊下方按鈕刷 Face ID 解鎖（支援離線驗證）'
        : hasPin
          ? '輸入 4～6 位數 PIN 正確即自動解鎖（離線可用）'
          : '點擊下方按鈕使用主密碼登入';

  if (hasPin) {
    renderPinDots();
  }
  el('lockScreen').classList.add('open');
}

export function closeLockScreen(ctx: UiContext): void {
  pinInput = '';
  pinVerifySeq += 1;
  ctx.state.lastActivityAt = Date.now();
  resetPinFeedback();
  el('lockScreen').classList.remove('open');
  flushPendingQuickAction(ctx);
}

export async function unlockLockScreenWithFaceId(ctx: UiContext): Promise<void> {
  el('pinError').textContent = '';
  const btn = el<HTMLButtonElement>('lockFaceIdBtn');
  btn.disabled = true;
  setLoading(true);

  try {
    let verified = false;
    if (navigator.onLine) {
      try {
        const user = await loginWithPasskey(ctx.state.currentUser?.username);
        ctx.state.authenticated = true;
        if (user && (!ctx.state.currentUser || user.id !== ctx.state.currentUser.id)) {
          await ctx.switchAccountDb(user);
        }
        verified = true;
      } catch (err) {
        if (err instanceof Error && err.name === 'NotAllowedError') {
          throw new Error('已取消 Face ID 驗證');
        }
        verified = await triggerOfflineFaceIdUnlock(ctx.state.passkeys);
      }
    } else {
      verified = await triggerOfflineFaceIdUnlock(ctx.state.passkeys);
    }

    if (verified) {
      closeLockScreen(ctx);
      ctx.scheduleSync();
    } else {
      el('pinError').textContent = 'Face ID 驗證未通過，請重試';
    }
  } catch (err) {
    const msg =
      err instanceof Error && err.name === 'NotAllowedError'
        ? '已取消 Face ID 驗證'
        : err instanceof Error
          ? err.message
          : 'Face ID 驗證失敗';
    el('pinError').textContent = msg;
  } finally {
    btn.disabled = false;
    setLoading(false);
  }
}

/**
 * H1: tell the member when their password was reset with an admin-issued code (and that passkeys and PIN were
 * cleared). Shown once per device per event; the event itself stays on the server for 30 days.
 */
const ACK_NOTICES_KEY = 'pf_ack_security_notices';

export function showSecurityNotices(
  notices: Array<{ id: string; kind: string; createdAt: string; actorDisplayName: string | null }> | undefined
): void {
  if (!notices || notices.length === 0) return;
  let acked: string[] = [];
  try {
    acked = JSON.parse(localStorage.getItem(ACK_NOTICES_KEY) || '[]') as string[];
  } catch {
    acked = [];
  }
  const fresh = notices.filter((n) => !acked.includes(n.id));
  if (fresh.length === 0) return;

  const body = openModal('帳號安全通知');
  for (const n of fresh) {
    const p = document.createElement('p');
    p.style.margin = '0 0 10px';
    const when = new Date(n.createdAt).toLocaleString('zh-TW', { timeZone: 'Asia/Taipei', hour12: false });
    p.textContent =
      n.kind === 'password_reset_with_admin_code'
        ? `你的主密碼曾於 ${when} 透過管理員${n.actorDisplayName ? `「${n.actorDisplayName}」` : ''}產生的重置碼重設；為了安全，原有的 Passkey 與 PIN 已一併清除。若這不是你本人操作，請立即變更主密碼並與管理員確認。`
        : `帳號安全事件（${n.kind}）：${when}`;
    body.appendChild(p);
  }
  const ok = document.createElement('button');
  ok.type = 'button';
  ok.className = 'btn btn-primary btn-block';
  ok.textContent = '我知道了';
  ok.addEventListener('click', () => {
    try {
      localStorage.setItem(ACK_NOTICES_KEY, JSON.stringify([...acked, ...fresh.map((n) => n.id)].slice(-50)));
    } catch {
      // ignore
    }
    closeModal();
  });
  body.appendChild(ok);
}

export async function triggerPinKey(ctx: UiContext, k: string): Promise<void> {
  el('pinError').textContent = '';
  if (k !== 'del' && showPinLockedMessage()) return;
  if (k === 'del') {
    pinVerifySeq += 1;
    pinInput = pinInput.slice(0, -1);
    renderPinDots();
    return;
  }

  if (k === 'ok') {
    if (pinInput.length < 4) {
      el('pinError').textContent = 'PIN 碼至少 4 位數字';
      return;
    }
    const seq = ++pinVerifySeq;
    const candidate = pinInput;
    const ok = await verifyOfflinePin(candidate, ctx.state.pinSalt || '', ctx.state.pinHash || '');
    if (seq !== pinVerifySeq) return;
    if (ok) {
      resetPinFailures();
      closeLockScreen(ctx);
      ctx.scheduleSync();
    } else {
      recordPinFailure();
      pinInput = '';
      renderPinDots();
      showPinFeedback();
      if (!showPinLockedMessage()) el('pinError').textContent = 'PIN 碼不正確，請重試';
    }
    return;
  }

  if (/^\d$/.test(k) && pinInput.length < 6) {
    pinInput += k;
    renderPinDots();

    // Support seamless auto-unlock for 4-, 5-, and 6-digit PINs without pressing OK
    if (pinInput.length >= 4 && ctx.state.pinSalt && ctx.state.pinHash) {
      const seq = ++pinVerifySeq;
      const candidate = pinInput;
      const ok = await verifyOfflinePin(candidate, ctx.state.pinSalt, ctx.state.pinHash);
      if (ok && el('lockScreen').classList.contains('open') && pinInput.startsWith(candidate)) {
        resetPinFailures();
        closeLockScreen(ctx);
        ctx.scheduleSync();
        return;
      }
      // Only auto-clear and show error if user has reached the 6-digit maximum and still no match
      if (!ok && candidate.length === 6 && seq === pinVerifySeq) {
        recordPinFailure();
        pinInput = '';
        renderPinDots();
        showPinFeedback();
        if (!showPinLockedMessage()) el('pinError').textContent = 'PIN 碼不正確，請重試';
      }
    }
  }
}

/* ==================== Profile & Password Sub-Modals ==================== */

function openProfileEditModal(ctx: UiContext): void {
  const user = ctx.state.currentUser;
  if (!user) return;
  const body = openModal('編輯帳號與顯示名稱');
  const form = document.createElement('form');
  form.appendChild(makeInputField('登入帳號', 'profUser', 'text', user.username, '英數字帳號', true));
  form.appendChild(makeInputField('顯示名稱', 'profDisplay', 'text', user.displayName, '例如 Andy、媽媽', true));

  const submit = document.createElement('button');
  submit.type = 'submit';
  submit.className = 'btn btn-primary btn-block';
  submit.textContent = '儲存個人資料';
  form.appendChild(submit);

  bindSubmit(form, async (e) => {
    e.preventDefault();
    setLoading(true);
    try {
      const updated = await updateMyProfile({
        username: el<HTMLInputElement>('profUser').value.trim(),
        displayName: el<HTMLInputElement>('profDisplay').value.trim(),
      });
      ctx.state.currentUser = updated;
      setAuthExpectedUser(ctx.state.currentUser?.id ?? null);
      showToast('個人資料已更新', 'success');
      openSecurityModal(ctx);
    } catch (err) {
      showToast(err instanceof Error ? err.message : '更新失敗', 'error');
    } finally {
      setLoading(false);
    }
  });
  body.appendChild(form);
}

function openChangePasswordModal(ctx: UiContext): void {
  const body = openModal('變更主密碼');
  const form = document.createElement('form');
  form.appendChild(makeInputField('目前主密碼', 'chgCurPwd', 'password', '', '輸入目前主密碼', true));
  form.appendChild(makeInputField('新主密碼（至少 8 碼）', 'chgNewPwd', 'password', '', '輸入新密碼', true));
  form.appendChild(makeInputField('確認新主密碼', 'chgNewPwd2', 'password', '', '再次輸入新密碼', true));

  const submit = document.createElement('button');
  submit.type = 'submit';
  submit.className = 'btn btn-primary btn-block';
  submit.textContent = '更新主密碼';
  form.appendChild(submit);

  bindSubmit(form, async (e) => {
    e.preventDefault();
    const cur = el<HTMLInputElement>('chgCurPwd').value;
    const next = el<HTMLInputElement>('chgNewPwd').value;
    const next2 = el<HTMLInputElement>('chgNewPwd2').value;
    if (next !== next2) return showToast('兩次輸入的新密碼不一致', 'error');
    setLoading(true);
    try {
      await changeMyPassword(cur, next);
      showToast('主密碼已更新（其他裝置已自動登出）', 'success');
      openSecurityModal(ctx);
    } catch (err) {
      showToast(err instanceof Error ? err.message : '變更密碼失敗', 'error');
    } finally {
      setLoading(false);
    }
  });
  body.appendChild(form);
}

/* ==================== Security, Account, Family & Data Migration Modal ==================== */

export function openSecurityModal(ctx: UiContext): void {
  const body = openModal('帳號、顯示與安全設定');
  const user = ctx.state.currentUser;

  const guideBtn = document.createElement('button');
  guideBtn.type = 'button';
  guideBtn.className = 'btn btn-tinted btn-block btn-sm';
  guideBtn.style.marginBottom = '12px';
  guideBtn.textContent = '📖 使用指南與計算口徑說明（離線可查）';
  guideBtn.addEventListener('click', () => openHelpGuideModal());
  body.appendChild(guideBtn);

  // 0. Current Account + Utility Tab Toggle + Admin Family Entry
  if (user) {
    const accCard = document.createElement('div');
    accCard.style.cssText = 'padding:12px 13px;border-radius:12px;background:var(--surface-alt);margin-bottom:14px';

    const head = document.createElement('div');
    head.style.cssText = 'display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:8px';
    const titleWrap = document.createElement('div');
    const nameEl = document.createElement('div');
    nameEl.style.cssText = 'font-size:14px;font-weight:700';
    nameEl.textContent = `${user.displayName} (@${user.username})`;
    const subEl = document.createElement('div');
    subEl.className = 'muted';
    subEl.style.fontSize = '11px';
    subEl.textContent = '完全獨立個人帳本 · 雲端與本機資料庫雙重隔離';
    titleWrap.appendChild(nameEl);
    titleWrap.appendChild(subEl);

    const badge = document.createElement('span');
    badge.className = 'badge' + (user.role === 'admin' ? ' green' : '');
    badge.style.marginRight = '0';
    badge.textContent = user.role === 'admin' ? '管理員' : '家庭成員';
    head.appendChild(titleWrap);
    head.appendChild(badge);
    accCard.appendChild(head);

    const btnRow = document.createElement('div');
    btnRow.style.cssText = 'display:flex;gap:6px;flex-wrap:wrap;margin-bottom:10px';
    const profBtn = document.createElement('button');
    profBtn.type = 'button';
    profBtn.className = 'btn btn-outline btn-sm';
    profBtn.textContent = '編輯帳號/名稱';
    profBtn.addEventListener('click', () => openProfileEditModal(ctx));

    const pwdBtn = document.createElement('button');
    pwdBtn.type = 'button';
    pwdBtn.className = 'btn btn-outline btn-sm';
    pwdBtn.textContent = '變更主密碼';
    pwdBtn.addEventListener('click', () => openChangePasswordModal(ctx));

    btnRow.appendChild(profBtn);
    btnRow.appendChild(pwdBtn);

    if (user.role === 'admin') {
      const adminBtn = document.createElement('button');
      adminBtn.type = 'button';
      adminBtn.className = 'btn btn-tinted btn-sm';
      adminBtn.textContent = '👨‍👩‍👧 家庭成員與邀請碼';
      adminBtn.addEventListener('click', () => void openFamilyAdminModal(ctx));
      btnRow.appendChild(adminBtn);
    }
    accCard.appendChild(btnRow);

    // Toggleable 5F/6F Utility Subtab
    const utilRow = document.createElement('div');
    utilRow.style.cssText =
      'display:flex;justify-content:space-between;align-items:center;gap:10px;padding-top:10px;border-top:0.5px solid var(--sep)';
    const utilText = document.createElement('div');
    const utilTitle = document.createElement('div');
    utilTitle.style.cssText = 'font-size:13px;font-weight:600';
    utilTitle.textContent = '顯示「水電分攤」工具分頁';
    const utilSub = document.createElement('div');
    utilSub.className = 'muted';
    utilSub.style.fontSize = '11px';
    utilSub.textContent = '預設僅管理員開啟，可隨時依個人需要切換';
    utilText.appendChild(utilTitle);
    utilText.appendChild(utilSub);

    const sw = document.createElement('label');
    sw.className = 'switch';
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.checked = user.showUtilityTab;
    cb.addEventListener('change', async () => {
      try {
        const updated = await updateMyProfile({ showUtilityTab: cb.checked });
        ctx.state.currentUser = updated;
        setAuthExpectedUser(ctx.state.currentUser?.id ?? null);
        ctx.applyUtilityTabVisibility();
        showToast(updated.showUtilityTab ? '已顯示水電分攤分頁' : '已隱藏水電分攤分頁', 'success');
      } catch (err) {
        cb.checked = !cb.checked;
        showToast(err instanceof Error ? err.message : '更新失敗', 'error');
      }
    });
    const sl = document.createElement('span');
    sl.className = 'slider';
    sw.appendChild(cb);
    sw.appendChild(sl);
    utilRow.appendChild(utilText);
    utilRow.appendChild(sw);
    accCard.appendChild(utilRow);

    body.appendChild(accCard);
  }

  // v2.2.0: 介面版本（簡潔版／經典版），只存在這台裝置
  const variantCard = document.createElement('div');
  variantCard.style.cssText = 'padding:12px 13px;border-radius:12px;background:var(--surface-alt);margin-bottom:14px';
  const variantTitle = document.createElement('div');
  variantTitle.style.cssText = 'font-size:13px;font-weight:700;margin-bottom:3px';
  variantTitle.textContent = '介面版本（只套用在這台裝置）';
  const variantSub = document.createElement('div');
  variantSub.className = 'muted';
  variantSub.style.cssText = 'font-size:11px;margin-bottom:10px';
  variantSub.textContent = '簡潔版：首頁、明細、＋記一筆、資產、更多；經典版：原本的 5 分頁。兩者共用同一份資料。';
  const variantSeg = document.createElement('div');
  variantSeg.className = 'mini-seg';
  variantSeg.setAttribute('role', 'radiogroup');
  variantSeg.setAttribute('aria-label', '介面版本');
  const renderVariantSeg = () => {
    variantSeg.innerHTML = '';
    const current = getCurrentUiVariant();
    for (const [id, label] of [['simple', '簡潔版'], ['classic', '經典版']] as const) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'mini-seg-btn' + (current === id ? ' active' : '');
      b.setAttribute('role', 'radio');
      b.setAttribute('aria-checked', current === id ? 'true' : 'false');
      b.textContent = label;
      b.addEventListener('click', () => {
        ctx.setUiVariant(id);
        renderVariantSeg();
        appearanceRegion.dispatchEvent(new Event('theme-studio-variant-change'));
      });
      variantSeg.appendChild(b);
    }
  };
  renderVariantSeg();
  variantCard.appendChild(variantTitle);
  variantCard.appendChild(variantSub);
  variantCard.appendChild(variantSeg);
  body.appendChild(variantCard);

  // v2.13.0: 通知（只套用在這台裝置）
  body.appendChild(buildPushSettingsCard());
  // v2.52.0 (Pkg D): 異常與漲價留意規則開關（只套用在這台裝置）
  body.appendChild(buildInsightSettingsSlot(ctx));
  body.appendChild(buildAiSettingsCard());

  const appearanceRegion = document.createElement('section');
  appearanceRegion.className = 'theme-studio';
  body.appendChild(appearanceRegion);
  renderDeferred(appearanceRegion, themeStudio, () => appearanceRegion.isConnected, (module) => {
    module.renderThemeStudio(appearanceRegion);
  });

  // v2.12.0: 小平安（只套用在這台裝置）；v2.20.0：可以選擇夥伴（巴哥犬小平安／柴犬栗栗）
  const petCard = document.createElement('div');
  petCard.style.cssText = 'padding:12px 13px;border-radius:12px;background:var(--surface-alt);margin-bottom:14px';
  const petTitle = document.createElement('div');
  petTitle.style.cssText = 'font-size:13px;font-weight:700;margin-bottom:3px';
  petTitle.textContent = 'App 夥伴（只套用在這台裝置）';
  const petSub = document.createElement('div');
  petSub.className = 'muted';
  petSub.style.cssText = 'font-size:11px;margin-bottom:10px';
  petSub.textContent = '在畫面上走來走去的小夥伴（小狗或 Q 版少年陳平安）：會看向你點的地方，點一下會跳，按住可以拖到任何地方，心情跟著本月預算。';
  const petSeg = document.createElement('div');
  petSeg.className = 'mini-seg';
  petSeg.setAttribute('role', 'radiogroup');
  petSeg.setAttribute('aria-label', 'App 夥伴');
  const skinSeg = document.createElement('div');
  skinSeg.className = 'mini-seg pet-skin-seg';
  skinSeg.setAttribute('role', 'radiogroup');
  skinSeg.setAttribute('aria-label', '選擇夥伴');
  const renderSkinSeg = () => {
    skinSeg.innerHTML = '';
    const current = getPetSkin();
    for (const info of PET_SKINS) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'mini-seg-btn' + (current === info.id ? ' active' : '');
      b.setAttribute('role', 'radio');
      b.setAttribute('aria-checked', current === info.id ? 'true' : 'false');
      const img = document.createElement('img');
      img.src = petSpriteUrl('idle', info.id);
      img.alt = '';
      img.decoding = 'async';
      b.appendChild(img);
      b.appendChild(document.createTextNode(`${info.name}・${info.breed}`));
      b.addEventListener('click', () => {
        setPetSkin(info.id);
        renderSkinSeg();
      });
      skinSeg.appendChild(b);
    }
  };
  renderSkinSeg();
  const renderPetSeg = () => {
    petSeg.innerHTML = '';
    const on = isPetEnabled();
    for (const [value, label] of [[true, '顯示'], [false, '隱藏']] as const) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'mini-seg-btn' + (on === value ? ' active' : '');
      b.setAttribute('role', 'radio');
      b.setAttribute('aria-checked', on === value ? 'true' : 'false');
      b.textContent = label;
      b.addEventListener('click', () => {
        setPetEnabled(value);
        renderPetSeg();
      });
      petSeg.appendChild(b);
    }
    if (on && hasCustomPetPosition()) {
      const reset = document.createElement('button');
      reset.type = 'button';
      reset.className = 'mini-seg-btn';
      reset.textContent = '放回底部';
      reset.addEventListener('click', () => {
        resetPetPosition();
        renderPetSeg();
      });
      petSeg.appendChild(reset);
    }
  };
  renderPetSeg();
  petCard.appendChild(petTitle);
  petCard.appendChild(petSub);
  petCard.appendChild(petSeg);
  petCard.appendChild(skinSeg);

  // v2.23.0: 說話語氣與 AI 台詞
  const talkLabel = document.createElement('div');
  talkLabel.style.cssText = 'font-size:12px;font-weight:700;margin:12px 0 6px';
  talkLabel.textContent = '說話語氣';
  const styleSeg = document.createElement('div');
  styleSeg.className = 'mini-seg pet-style-seg';
  styleSeg.setAttribute('role', 'radiogroup');
  styleSeg.setAttribute('aria-label', '說話語氣');
  const renderStyleSeg = () => {
    styleSeg.innerHTML = '';
    const current = getPetTalkStyle();
    for (const st of PET_TALK_STYLES) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'mini-seg-btn' + (current === st.id ? ' active' : '');
      b.dataset.petStyle = st.id;
      b.setAttribute('role', 'radio');
      b.setAttribute('aria-checked', current === st.id ? 'true' : 'false');
      b.title = st.hint;
      b.textContent = st.id === 'strict' ? `🧐 ${st.label}` : `🥰 ${st.label}`;
      b.addEventListener('click', () => {
        setPetTalkStyle(st.id);
        renderStyleSeg();
      });
      styleSeg.appendChild(b);
    }
  };
  renderStyleSeg();
  const aiTalkLabel = document.createElement('div');
  aiTalkLabel.style.cssText = 'font-size:12px;font-weight:700;margin:12px 0 3px';
  aiTalkLabel.textContent = '✨ AI 客製台詞';
  const aiTalkSub = document.createElement('div');
  aiTalkSub.className = 'muted';
  aiTalkSub.style.cssText = 'font-size:11px;margin-bottom:6px';
  aiTalkSub.textContent =
    '設定好 AI 金鑰後，小狗會依本月預算使用率、連續記帳天數與花最多的分類，用你選的語氣說客製台詞。每 6 小時最多更新一次（用 1 次 AI 額度），只送百分比、天數與分類名稱，不送金額。沒開 AI 或離線時說內建台詞。';
  const aiTalkSeg = document.createElement('div');
  aiTalkSeg.className = 'mini-seg pet-ai-talk-seg';
  aiTalkSeg.setAttribute('role', 'radiogroup');
  aiTalkSeg.setAttribute('aria-label', 'AI 客製台詞');
  const renderAiTalkSeg = () => {
    aiTalkSeg.innerHTML = '';
    const on = readPetAiTalk(localStorageSafe());
    for (const [value, label] of [[true, '開啟'], [false, '關閉']] as const) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'mini-seg-btn' + (on === value ? ' active' : '');
      b.dataset.petAiTalk = value ? 'on' : 'off';
      b.setAttribute('role', 'radio');
      b.setAttribute('aria-checked', on === value ? 'true' : 'false');
      b.textContent = label;
      b.addEventListener('click', () => {
        writePetAiTalk(localStorageSafe(), value);
        clearPetTalkCache();
        renderAiTalkSeg();
      });
      aiTalkSeg.appendChild(b);
    }
  };
  renderAiTalkSeg();
  petCard.appendChild(talkLabel);
  petCard.appendChild(styleSeg);
  petCard.appendChild(aiTalkLabel);
  petCard.appendChild(aiTalkSub);
  petCard.appendChild(aiTalkSeg);
  body.appendChild(petCard);

  // 0.5 Display Preference: Positive / Negative Color Scheme (synced per user)
  const schemeCard = document.createElement('div');
  schemeCard.style.cssText = 'padding:12px 13px;border-radius:12px;background:var(--surface-alt);margin-bottom:14px';
  const schemeTitle = document.createElement('div');
  schemeTitle.style.cssText = 'font-size:13px;font-weight:700;margin-bottom:3px';
  schemeTitle.textContent = '正負數配色風格（同步至所有裝置）';
  const schemeSub = document.createElement('div');
  schemeSub.className = 'muted';
  schemeSub.style.cssText = 'font-size:11px;margin-bottom:10px';
  schemeSub.textContent = '依個人習慣切換國際綠紅或台股紅綠；系統提示與刪除警示色不受影響';
  schemeCard.appendChild(schemeTitle);
  schemeCard.appendChild(schemeSub);

  const schemeList = document.createElement('div');
  schemeList.className = 'scheme-options';
  const currentScheme = ctx.state.pnlColorScheme;
  const schemeOptions: Array<{
    id: 'intl' | 'tw' | 'tw_stocks';
    title: string;
    sub: string;
    posCls: 'green' | 'red';
    negCls: 'green' | 'red';
  }> = [
    {
      id: 'intl',
      title: '全站正綠負紅（預設）',
      sub: '國際直覺風格：正值 / 獲利為綠，負值 / 虧損為紅',
      posCls: 'green',
      negCls: 'red',
    },
    {
      id: 'tw',
      title: '全站正紅負綠（台股風格）',
      sub: '台股看盤風格：全站正值 / 獲利為紅，負值 / 虧損為綠',
      posCls: 'red',
      negCls: 'green',
    },
    {
      id: 'tw_stocks',
      title: '僅持股正紅負綠（混合模式）',
      sub: '記帳與總覽維持正綠負紅，持股損益改為台股紅漲綠跌',
      posCls: 'red',
      negCls: 'green',
    },
  ];

  for (const opt of schemeOptions) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'scheme-option' + (currentScheme === opt.id ? ' active' : '');

    const left = document.createElement('div');
    const t = document.createElement('div');
    t.className = 'scheme-option-title';
    t.textContent = opt.title;
    const s = document.createElement('div');
    s.className = 'scheme-option-sub';
    s.textContent = opt.sub;
    left.appendChild(t);
    left.appendChild(s);

    const preview = document.createElement('div');
    preview.className = 'scheme-preview tnum';
    const p1 = document.createElement('span');
    p1.className = `scheme-pill ${opt.posCls}`;
    p1.textContent = '+12%';
    const p2 = document.createElement('span');
    p2.className = `scheme-pill ${opt.negCls}`;
    p2.textContent = '-4%';
    preview.appendChild(p1);
    preview.appendChild(p2);

    btn.appendChild(left);
    btn.appendChild(preview);
    btn.addEventListener('click', async () => {
      try {
        ctx.applyPnlColorScheme(opt.id);
        await ctx.engine.savePnlColorScheme(opt.id);
        ctx.applyPnlColorScheme(opt.id);
        ctx.renderAll();
        ctx.scheduleSync();
        showToast(`已切換配色：${opt.title}`, 'success');
        openSecurityModal(ctx);
      } catch (err) {
        showToast(err instanceof Error ? err.message : '儲存配色失敗', 'error');
      }
    });
    schemeList.appendChild(btn);
  }
  schemeCard.appendChild(schemeList);
  body.appendChild(schemeCard);

  // 1. Passkey (Face ID / Touch ID) + 啟動/閒置 Face ID 鎖定開關
  const pkCard = document.createElement('div');
  pkCard.style.cssText = 'padding:12px 13px;border-radius:12px;background:var(--surface-alt);margin-bottom:14px';
  const pkTitle = document.createElement('div');
  pkTitle.style.cssText = 'font-size:13px;font-weight:700;margin-bottom:4px';
  pkTitle.textContent = 'Face ID / Touch ID (Passkey)';
  const pkSub = document.createElement('div');
  pkSub.className = 'muted';
  pkSub.style.marginBottom = '10px';
  pkSub.textContent = `目前已綁定 ${ctx.state.passkeyCount} 組 Passkey（支援免帳號一鍵登入與離線解鎖）。`;
  pkCard.appendChild(pkTitle);
  pkCard.appendChild(pkSub);

  const pkBtn = document.createElement('button');
  pkBtn.type = 'button';
  pkBtn.className = 'btn btn-tinted btn-sm';
  pkBtn.textContent = '+ 綁定此裝置的 Passkey';
  pkBtn.addEventListener('click', async () => {
    setLoading(true);
    try {
      await registerPasskey(navigator.platform || '我的裝置');
      const status = await fetchAuthStatus();
      ctx.state.passkeyCount = status.passkeyCount || 0;
      ctx.state.passkeys = status.passkeys || [];
      ctx.state.biometricLockEnabled = true;
      await ctx.engine.updateLocalBiometricCache(true, ctx.state.passkeys);
      updateSecurityButtons(ctx);
      showToast('Face ID 綁定成功！之後可直接免帳密一鍵登入與解鎖', 'success');
      openSecurityModal(ctx);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Passkey 綁定失敗', 'error');
    } finally {
      setLoading(false);
    }
  });
  pkCard.appendChild(pkBtn);

  if (ctx.state.passkeys.length > 0) {
    const bioRow = document.createElement('div');
    bioRow.style.cssText =
      'display:flex;justify-content:space-between;align-items:center;gap:10px;margin-top:12px;padding-top:10px;border-top:0.5px solid var(--sep)';
    bioRow.innerHTML = `<div><div style="font-size:13px;font-weight:600">啟動與閒置時用 Face ID 解鎖</div><div class="muted" style="font-size:11px">支援飛航模式離線刷臉解鎖；部分裝置的 Passkey（例如某些 Windows Hello）無法離線驗證，建議同時設定 PIN 作為備援</div></div>`;
    const sw = document.createElement('label');
    sw.className = 'switch';
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.checked = ctx.state.biometricLockEnabled;
    cb.addEventListener('change', async () => {
      ctx.state.biometricLockEnabled = cb.checked;
      await ctx.engine.updateLocalBiometricCache(cb.checked);
      updateSecurityButtons(ctx);
      showToast(cb.checked ? '已開啟 Face ID 鎖定保護' : '已關閉 Face ID 鎖定保護', 'success');
    });
    const sl = document.createElement('span');
    sl.className = 'slider';
    sw.appendChild(cb);
    sw.appendChild(sl);
    bioRow.appendChild(sw);
    pkCard.appendChild(bioRow);
  }
  body.appendChild(pkCard);

  // 2. Idle Auto-Lock
  const idleLabel = document.createElement('label');
  idleLabel.className = 'section-label';
  idleLabel.textContent = '閒置自動鎖定 / 遮罩時間';
  body.appendChild(idleLabel);

  const idleGrid = document.createElement('div');
  idleGrid.style.cssText = 'display:grid;grid-template-columns:repeat(5,1fr);gap:6px;margin-bottom:14px';
  for (const mins of [5, 15, 30, 60, 0]) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'chip-btn sm tnum' + (ctx.state.idleMinutes === mins ? ' active' : '');
    b.style.padding = '7px 2px';
    b.textContent = mins === 0 ? '關閉' : `${mins} 分`;
    b.addEventListener('click', () => {
      ctx.state.idleMinutes = mins;
      localStorage.setItem('finance_idle_minutes', String(mins));
      ctx.state.lastActivityAt = Date.now();
      updateSecurityButtons(ctx);
      openSecurityModal(ctx);
      showToast(mins === 0 ? '已關閉閒置保護' : `閒置保護設為 ${mins} 分鐘`, 'success');
    });
    idleGrid.appendChild(b);
  }
  body.appendChild(idleGrid);

  // 3. Offline App PIN
  const pinForm = document.createElement('form');
  pinForm.style.marginBottom = '16px';
  if (ctx.state.pinEnabled) {
    pinForm.appendChild(makeInputField('目前 4～6 位 PIN 碼', 'secCurPin', 'password', '', '輸入目前 PIN', true));
  }
  pinForm.appendChild(
    makeInputField(
      ctx.state.pinEnabled ? '新 PIN 碼（要變更才填）' : '啟用離線 4～6 位數 PIN 鎖',
      'secNewPin',
      'password',
      '',
      '例如 2580',
      !ctx.state.pinEnabled
    )
  );
  const pinBtns = document.createElement('div');
  pinBtns.style.cssText = `display:grid;grid-template-columns:${ctx.state.pinEnabled ? '1fr 1fr' : '1fr'};gap:8px`;
  const savePinBtn = document.createElement('button');
  savePinBtn.type = 'submit';
  savePinBtn.className = 'btn btn-primary btn-sm';
  savePinBtn.textContent = ctx.state.pinEnabled ? '更新 PIN 碼' : '啟用離線 PIN 鎖';
  pinBtns.appendChild(savePinBtn);

  if (ctx.state.pinEnabled) {
    const offBtn = document.createElement('button');
    offBtn.type = 'button';
    offBtn.className = 'btn btn-danger btn-sm';
    offBtn.textContent = '關閉 PIN 鎖';
    offBtn.addEventListener('click', async () => {
      const cur = el<HTMLInputElement>('secCurPin').value.trim();
      if (!cur) return showToast('請先輸入目前 PIN 碼', 'error');
      setLoading(true);
      try {
        const res = await savePinConfig({ enable: false, currentPin: cur });
        ctx.state.pinEnabled = res.pinEnabled;
        ctx.state.pinSalt = res.pinSalt;
        ctx.state.pinHash = res.pinHash;
        await ctx.engine.updateLocalPinCache(false, null, null);
        updateSecurityButtons(ctx);
        closeModal();
        showToast('已關閉 PIN 鎖', 'success');
      } catch (err) {
        showToast(err instanceof Error ? err.message : '關閉失敗', 'error');
      } finally {
        setLoading(false);
      }
    });
    pinBtns.appendChild(offBtn);
  }
  pinForm.appendChild(pinBtns);
  bindSubmit(pinForm, async (e) => {
    e.preventDefault();
    const cur = ctx.state.pinEnabled ? el<HTMLInputElement>('secCurPin').value.trim() : '';
    const nextPin = el<HTMLInputElement>('secNewPin').value.trim();
    if (!/^\d{4,6}$/.test(nextPin)) return showToast('PIN 碼需為 4～6 位純數字', 'error');
    setLoading(true);
    try {
      const res = await savePinConfig({ enable: true, currentPin: cur, newPin: nextPin });
      ctx.state.pinEnabled = res.pinEnabled;
      ctx.state.pinSalt = res.pinSalt;
      ctx.state.pinHash = res.pinHash;
      await ctx.engine.updateLocalPinCache(res.pinEnabled, res.pinSalt, res.pinHash);
      updateSecurityButtons(ctx);
      closeModal();
      showToast('已更新離線 PIN 鎖', 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : '更新 PIN 失敗', 'error');
    } finally {
      setLoading(false);
    }
  });
  body.appendChild(pinForm);

  // 4. Backup & GAS CSV Migration
  const dataBox = document.createElement('div');
  dataBox.style.cssText = 'border-top:0.5px solid var(--sep);padding-top:14px;display:flex;flex-direction:column;gap:8px';
  const dataTitle = document.createElement('div');
  dataTitle.className = 'section-label';
  dataTitle.textContent = '個人資料備份與原 Google Sheets 遷移';
  dataBox.appendChild(dataTitle);

  const exportRow = document.createElement('div');
  exportRow.style.cssText = 'display:grid;grid-template-columns:1fr 1fr;gap:8px';
  const expJsonBtn = document.createElement('button');
  expJsonBtn.type = 'button';
  expJsonBtn.className = 'btn btn-outline btn-sm';
  expJsonBtn.textContent = '匯出完整 JSON';
  expJsonBtn.addEventListener('click', () => {
    const data = ctx.engine.getBackupSnapshot();
    const ymd = todayInTimeZone(); // v1.8.15: file name uses the APP_TIMEZONE date (not UTC)
    const suffix = user ? `-${user.username}` : '';
    downloadTextFile(
      `personal-finance-backup${suffix}-${ymd}.json`,
      JSON.stringify({ exportedAt: new Date().toISOString(), version: 1, data }, null, 2),
      'application/json'
    );
    showToast('已下載完整 JSON 備份', 'success');
  });

  const expCsvBtn = document.createElement('button');
  expCsvBtn.type = 'button';
  expCsvBtn.className = 'btn btn-outline btn-sm';
  expCsvBtn.textContent = '匯出流水帳 CSV';
  expCsvBtn.addEventListener('click', () => {
    const csv = exportCashFlowCsv(ctx.engine.getBackupSnapshot().cashflowLogs);
    const ymd = todayInTimeZone();
    downloadTextFile(`CashFlow_Log-${ymd}.csv`, csv, 'text/csv;charset=utf-8');
    showToast('已匯出 UTF-8 BOM CSV', 'success');
  });
  exportRow.appendChild(expJsonBtn);
  exportRow.appendChild(expCsvBtn);
  dataBox.appendChild(exportRow);

  const fileInput = document.createElement('input');
  fileInput.type = 'file';
  fileInput.accept = '.csv,text/csv';
  fileInput.multiple = true;
  fileInput.style.display = 'none';
  fileInput.addEventListener('change', async () => {
    const files = Array.from(fileInput.files || []);
    if (!files.length) return;
    setLoading(true);
    try {
      const summaries: string[] = [];
      for (const file of files) {
        const csvText = await file.text();
        const headers: Record<string, string> = { 'content-type': 'application/json' };
        if (ctx.state.currentUser?.id) headers['x-expected-user'] = ctx.state.currentUser.id;
        const res = await fetch('/api/import/csv', {
          method: 'POST',
          credentials: 'same-origin',
          headers,
          body: JSON.stringify({ csvText }),
        });
        const json = (await res.json()) as {
          ok?: boolean;
          label?: string;
          importedCount?: number;
          error?: string;
        };
        if (!res.ok) throw new Error(`${file.name}：${json.error || 'CSV 匯入失敗'}`);
        summaries.push(`${json.label || file.name} ${json.importedCount || 0} 筆`);
      }
      await ctx.engine.syncNow(true);
      closeModal();
      showToast(`匯入完成：${summaries.join('、')}`, 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : '匯入失敗', 'error');
    } finally {
      fileInput.value = '';
      setLoading(false);
    }
  });
  const impCsvBtn = document.createElement('button');
  impCsvBtn.type = 'button';
  impCsvBtn.className = 'btn btn-tinted btn-sm';
  impCsvBtn.textContent = '匯入原 Google Sheets CSV（可多選 5 分頁）';
  impCsvBtn.addEventListener('click', () => fileInput.click());

  const csvHint = document.createElement('div');
  csvHint.className = 'muted';
  csvHint.style.fontSize = '11px';
  csvHint.textContent =
    '自動辨識：CashFlow_Log、Recurring_Config（固定/訂閱）、Annual_Sinking_Fund（攤提）、Assets_Liabilities（資產負債）、NetWorth_History';

  const jsonInput = document.createElement('input');
  jsonInput.type = 'file';
  jsonInput.accept = '.json,application/json';
  jsonInput.style.display = 'none';
  jsonInput.addEventListener('change', async () => {
    const file = jsonInput.files?.[0];
    if (!file) return;
    setLoading(true);
    try {
      const parsed = JSON.parse(await file.text());
      // v2.0.0 review finding 4 (SL-8): restoring a backup overwrites the records of ledgers the owner shares with
      // other members (their later edits included) — say so before doing it.
      const backupLedgerIds = new Set(
        ((parsed.data || parsed)?.ledgers || []).map((l: { id?: unknown }) => String(l?.id || ''))
      );
      const sharedWithOthers = (ctx.engine.getMeta().sharedLedgers || []).filter(
        (s) => s.myRole === 'owner' && s.memberCount > 1 && backupLedgerIds.has(s.ledgerId)
      );
      if (sharedWithOthers.length > 0) {
        const names = sharedWithOthers
          .map((s) => ctx.engine.getSnapshot().ledgers?.find((l) => l.id === s.ledgerId)?.name || s.ledgerId)
          .join('、');
        if (
          !confirm(
            `備份中包含你與其他成員共用的帳本（${names}）。還原會以備份內容覆蓋這些帳本中的同一筆紀錄，成員在備份之後所做的修改可能被覆寫。確定要還原嗎？`
          )
        ) {
          return;
        }
      }
      const headers: Record<string, string> = { 'content-type': 'application/json' };
      if (ctx.state.currentUser?.id) headers['x-expected-user'] = ctx.state.currentUser.id;
      const res = await fetch('/api/import/json', {
        method: 'POST',
        credentials: 'same-origin',
        headers,
        body: JSON.stringify({ mode: 'merge', data: parsed.data || parsed }),
      });
      const json = (await res.json()) as { ok?: boolean; error?: string; recoveredLedgers?: number };
      if (!res.ok) throw new Error(json.error || 'JSON 還原失敗');
      await ctx.engine.syncNow(true);
      closeModal();
      const recovered = Number(json.recoveredLedgers || 0);
      // v1.8.17 review finding 2: records pointing at a missing ledger are kept under a recovered ledger
      showToast(
        recovered > 0
          ? `完整 JSON 備份還原完成！有紀錄指向不存在的帳本，已重建 ${recovered} 個「復原的帳本」（不計入淨資產），請到帳本管理確認或轉移。`
          : '完整 JSON 備份還原完成！',
        'success'
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'JSON 還原失敗', 'error');
    } finally {
      jsonInput.value = '';
      setLoading(false);
    }
  });
  const impJsonBtn = document.createElement('button');
  impJsonBtn.type = 'button';
  impJsonBtn.className = 'btn btn-outline btn-sm';
  impJsonBtn.textContent = '從 JSON 備份檔還原';
  impJsonBtn.addEventListener('click', () => jsonInput.click());

  const rulesBtn = document.createElement('button');
  rulesBtn.type = 'button';
  rulesBtn.className = 'btn btn-outline btn-sm';
  rulesBtn.textContent = '⚙️ 記帳自動分類規則';
  rulesBtn.addEventListener('click', () => openCategoryRulesModal(ctx));

  const einvBtn = document.createElement('button');
  einvBtn.type = 'button';
  einvBtn.className = 'btn btn-tinted btn-sm';
  einvBtn.textContent = '🧾 匯入電子發票載具 CSV';
  einvBtn.addEventListener('click', () => openEinvoiceImportModal(ctx));

  dataBox.appendChild(rulesBtn);
  dataBox.appendChild(einvBtn);
  dataBox.appendChild(fileInput);
  dataBox.appendChild(impCsvBtn);
  dataBox.appendChild(csvHint);
  dataBox.appendChild(jsonInput);
  dataBox.appendChild(impJsonBtn);

  // Logout
  const logoutBtn = document.createElement('button');
  logoutBtn.type = 'button';
  logoutBtn.className = 'btn btn-danger btn-sm';
  logoutBtn.style.marginTop = '6px';
  logoutBtn.textContent = '登出此裝置';
  logoutBtn.addEventListener('click', async () => {
    // H3: logging out deletes this account's local data, so first try to upload pending changes
    let pending = ctx.engine.getStatus().pendingCount || 0;
    if (pending > 0) {
      await ctx.engine.syncNow().catch(() => undefined);
      pending = ctx.engine.getStatus().pendingCount || 0;
    }
    if (
      pending > 0 &&
      !confirm(`還有 ${pending} 筆變更尚未同步到雲端，登出會刪除這台裝置上的資料，這些變更將會遺失。確定要登出？`)
    ) {
      return;
    }
    setLoading(true);
    let wipe: 'deleted' | 'blocked' = 'deleted';
    try {
      // If the server cannot be reached, logoutSession records a pending server logout that the next start
      // completes before showing anything (the HttpOnly cookie cannot be cleared from script)
      await logoutSession(false);
      ctx.state.authenticated = false;
      ctx.state.currentUser = null;
      setAuthExpectedUser(null);
      clearRememberedAccount();
      clearPendingQuickAction();
      await clearShareInboxCache();
      wipe = await ctx.engine.wipeLocalData();
    } finally {
      setLoading(false);
    }
    if (wipe === 'blocked') {
      alert('此網站還有其他分頁開著，請關閉其他分頁，才能完成刪除這台裝置上的資料。');
    }
    // Reload into a clean state: no remembered account and no local ledger left on this device
    window.location.reload();
  });
  dataBox.appendChild(logoutBtn);

  body.appendChild(dataBox);

  const verFooter = document.createElement('div');
  verFooter.className = 'settings-version-footer tnum';
  verFooter.textContent = `金流嶼 v${APP_VERSION} (${BUILD_COMMIT}) · Schema v${DB_SCHEMA_VERSION}`;
  body.appendChild(verFooter);
}

function localStorageSafe(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}
