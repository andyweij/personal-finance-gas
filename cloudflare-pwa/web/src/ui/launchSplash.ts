/**
 * Pkg LS1（SDD_launch_splash.md §3）：開啟 App 的開場畫面播放機制。
 * - 時間上下限集中在這裡，必須與 web/index.html inline <style> 一致（tests/launch-splash.test.ts 驗證）。
 * - 結束路徑（initLaunchSplash 直接移除、關閉設定、淡出結束、CSS 上限 animationend、備援計時器）
 *   一律收斂到模組內的 cleanupLaunchSplash()。
 */

/** 動畫至少播這麼久（毫秒），避免一閃即逝；App 比這更早準備好時，等到這個時間才開始淡出 */
export const LAUNCH_SPLASH_MIN_MS = 600;
/** 開場畫面最多擋住操作這麼久（毫秒）：到這個時間點一定已經淡出完畢、不再攔截點擊（含淡出時間） */
export const LAUNCH_SPLASH_MAX_MS = 1600;
/** 淡出時間（毫秒） */
export const LAUNCH_SPLASH_FADE_MS = 220;
/** 最晚開始淡出的時間點（毫秒）＝ MAX_MS − FADE_MS */
export const LAUNCH_SPLASH_LATEST_FADE_START_MS = LAUNCH_SPLASH_MAX_MS - LAUNCH_SPLASH_FADE_MS; // 1380
/** §3.4 CSS 上限動畫的名稱（animationend 用來辨識） */
export const LAUNCH_SPLASH_CAP_ANIMATION = 'launch-splash-cap';
/** 本機設定 key：關閉時存 '0'，開啟時移除 key（比照 finance_home_memos） */
export const LAUNCH_SPLASH_PREF_KEY = 'finance_launch_splash';
/** Pkg LS2 本機設定 key：iOS 啟動圖獨立開關，關閉時存 '0'，開啟時移除 key */
export const IOS_STARTUP_IMAGE_PREF_KEY = 'finance_ios_startup_image';

/** 偵測是否為 iOS 裝置（與 theme-init.js 判斷一致） */
export function isIosDevice(nav?: { standalone?: unknown; userAgent?: string }): boolean {
  const target = nav ?? (typeof navigator !== 'undefined' ? (navigator as { standalone?: unknown; userAgent?: string }) : undefined);
  if (!target) return false;
  return typeof target.standalone === 'boolean' || /iPhone/.test(target.userAgent || '');
}

/** 讀取這台 iOS 裝置是否啟用啟動圖（預設開啟） */
export function isIosStartupImageEnabled(storage?: Pick<Storage, 'getItem'>): boolean {
  try {
    const store = storage ?? localStorage;
    return store.getItem(IOS_STARTUP_IMAGE_PREF_KEY) !== '0';
  } catch {
    return true;
  }
}

/** 寫入這台 iOS 裝置的啟動圖開關（重新加入主畫面後生效） */
export function setIosStartupImageEnabled(enabled: boolean, storage?: Pick<Storage, 'setItem' | 'removeItem'>): void {
  try {
    const store = storage ?? localStorage;
    if (enabled) {
      store.removeItem(IOS_STARTUP_IMAGE_PREF_KEY);
    } else {
      store.setItem(IOS_STARTUP_IMAGE_PREF_KEY, '0');
    }
  } catch {
    /* ignore storage failures */
  }
}

const SPLASH_ID = 'launchSplash';
const LEAVING_CLASS = 'launch-splash--leaving';
const DB_PROMPT_IDS = ['dbUpgradeBanner', 'dbOpenBlockedNotice', 'dbOpenError'];
const CLICK_SWALLOW_MS = 500;
const BACKUP_GRACE_MS = 500;

/**
 * 計算還要等幾毫秒才能開始淡出。
 * - 0 表示現在就可以開始淡出；
 * - null 表示還沒準備好，交給 CSS 上限處理。
 */
export function launchSplashDelay(
  now: number,
  readyAt: number | null,
  opts?: { min?: number; latest?: number }
): number | null {
  if (readyAt === null) return null;
  const min = opts?.min ?? LAUNCH_SPLASH_MIN_MS;
  const latest = opts?.latest ?? LAUNCH_SPLASH_LATEST_FADE_START_MS;
  return Math.max(0, Math.min(latest, Math.max(min, readyAt)) - now);
}

/** 讀取這台裝置是否開啟開場動畫（預設開啟） */
export function isLaunchSplashEnabled(storage?: Pick<Storage, 'getItem'>): boolean {
  try {
    const store = storage ?? localStorage;
    return store.getItem(LAUNCH_SPLASH_PREF_KEY) !== '0';
  } catch {
    return true;
  }
}

/** 寫入這台裝置的開場動畫開關（下次冷啟動生效） */
export function setLaunchSplashEnabled(enabled: boolean, storage?: Pick<Storage, 'setItem' | 'removeItem'>): void {
  try {
    const store = storage ?? localStorage;
    if (enabled) {
      store.removeItem(LAUNCH_SPLASH_PREF_KEY);
    } else {
      store.setItem(LAUNCH_SPLASH_PREF_KEY, '0');
    }
  } catch {
    /* ignore storage failures */
  }
}

let initialized = false;
let leaving = false;
let cleanedUp = false;
let readyAt: number | null = null;

let splashEl: HTMLElement | null = null;
let readyTimer: ReturnType<typeof setTimeout> | null = null;
let fadeTimer: ReturnType<typeof setTimeout> | null = null;
let backupTimer: ReturnType<typeof setTimeout> | null = null;

let onPointerDown: ((e: PointerEvent) => void) | null = null;
let onKeyDown: ((e: KeyboardEvent) => void) | null = null;
let onAnimationEnd: ((e: AnimationEvent) => void) | null = null;
let onTransitionEnd: ((e: TransitionEvent) => void) | null = null;

function isInsideDbPrompt(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  return DB_PROMPT_IDS.some((id) => {
    const el = document.getElementById(id);
    return Boolean(el && el.contains(target));
  });
}

/**
 * §3.6：淡出期間開場畫面 pointer-events: none，同一次點擊的 click 可能落到底下元素。
 * 在 document 捕獲階段吃掉這一次 click，500ms 內沒有 click 就自動解除。
 * 注意：不由 cleanupLaunchSplash() 解除，避免淡出 220ms 清理後 click 穿透。
 */
function installClickSwallower(): void {
  let done = false;
  const swallow = (e: MouseEvent) => {
    if (done) return;
    done = true;
    clearTimeout(timer);
    document.removeEventListener('click', swallow, true);
    e.preventDefault();
    e.stopPropagation();
  };
  const timer = setTimeout(() => {
    if (done) return;
    done = true;
    document.removeEventListener('click', swallow, true);
  }, CLICK_SWALLOW_MS);
  document.addEventListener('click', swallow, true);
}

function cleanupLaunchSplash(): void {
  if (cleanedUp) return;
  cleanedUp = true;

  if (readyTimer !== null) {
    clearTimeout(readyTimer);
    readyTimer = null;
  }
  if (fadeTimer !== null) {
    clearTimeout(fadeTimer);
    fadeTimer = null;
  }
  if (backupTimer !== null) {
    clearTimeout(backupTimer);
    backupTimer = null;
  }

  const el = splashEl ?? document.getElementById(SPLASH_ID);
  if (el) {
    if (onPointerDown) el.removeEventListener('pointerdown', onPointerDown);
    if (onAnimationEnd) el.removeEventListener('animationend', onAnimationEnd);
    if (onTransitionEnd) el.removeEventListener('transitionend', onTransitionEnd);
    el.remove();
  }
  if (onKeyDown) {
    document.removeEventListener('keydown', onKeyDown, true);
  }

  onPointerDown = null;
  onKeyDown = null;
  onAnimationEnd = null;
  onTransitionEnd = null;
  splashEl = null;

  document.documentElement.removeAttribute('data-launching');
}

function startLeaving(): void {
  if (cleanedUp || leaving) return;
  const el = splashEl ?? document.getElementById(SPLASH_ID);
  if (!el) {
    cleanupLaunchSplash();
    return;
  }
  leaving = true;
  if (readyTimer !== null) {
    clearTimeout(readyTimer);
    readyTimer = null;
  }

  onTransitionEnd = (e: TransitionEvent) => {
    if (e.target === el && e.propertyName === 'opacity') {
      cleanupLaunchSplash();
    }
  };
  el.addEventListener('transitionend', onTransitionEnd);
  el.classList.add(LEAVING_CLASS);
  fadeTimer = setTimeout(cleanupLaunchSplash, LAUNCH_SPLASH_FADE_MS);
}

/** bootstrap() 一開始呼叫：綁定跳過與清理監聽器；已關閉或超過 MAX_MS 時直接移除 */
export function initLaunchSplash(): void {
  if (initialized || cleanedUp) return;
  const el = document.getElementById(SPLASH_ID);
  if (!el) return;

  initialized = true;
  splashEl = el;

  const disabled = document.documentElement.getAttribute('data-launch-splash') === 'off';
  if (disabled || performance.now() >= LAUNCH_SPLASH_MAX_MS) {
    cleanupLaunchSplash();
    return;
  }

  onPointerDown = (e: PointerEvent) => {
    e.preventDefault();
    installClickSwallower();
    dismissLaunchSplash('skip');
  };
  el.addEventListener('pointerdown', onPointerDown);

  onKeyDown = (e: KeyboardEvent) => {
    if (isInsideDbPrompt(e.target)) return;
    if (e.key !== 'Enter' && e.key !== ' ' && e.key !== 'Escape') return;
    e.preventDefault();
    e.stopPropagation();
    dismissLaunchSplash('skip');
  };
  document.addEventListener('keydown', onKeyDown, true);

  onAnimationEnd = (e: AnimationEvent) => {
    if (e.target === el && e.animationName === LAUNCH_SPLASH_CAP_ANIMATION) {
      cleanupLaunchSplash();
    }
  };
  el.addEventListener('animationend', onAnimationEnd);

  const backupDelay = Math.max(0, LAUNCH_SPLASH_MAX_MS + BACKUP_GRACE_MS - performance.now());
  backupTimer = setTimeout(cleanupLaunchSplash, backupDelay);
}

/** 主程式在 App 準備好時呼叫（§3.2 條件 1） */
export function markLaunchReady(): void {
  if (cleanedUp || leaving) return;
  if (!splashEl && !document.getElementById(SPLASH_ID)) return;
  if (readyAt !== null) return;

  const now = performance.now();
  readyAt = now;
  const delay = launchSplashDelay(now, readyAt);
  if (delay === null) return;
  if (delay <= 0) {
    startLeaving();
    return;
  }
  readyTimer = setTimeout(startLeaving, delay);
}

/** 立即開始淡出（§3.2 條件 3、4）；重複呼叫無害 */
export function dismissLaunchSplash(_reason: 'skip' | 'prompt'): void {
  if (cleanedUp || leaving) return;
  if (!splashEl && !document.getElementById(SPLASH_ID)) return;
  startLeaving();
}
