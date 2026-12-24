/// <reference types="vite/client" />
import { bindAssetSections } from './ui/assetSections';
import { getDatePartsInTimeZone } from '../../shared/dates';
import './styles.css';
import { DEFAULT_LEDGER_ID } from '../../shared/constants';
import { CURRENCY_META, SUPPORTED_CURRENCY_CODES, isValidFxRateForCurrency, resolveFxRate } from '../../shared/currency';
import { computeAllSavingsSummary, computeStockPortfolioSummary } from '../../shared/calculations';
import { computeAllCreditCardsSummary } from '../../shared/creditCard';
import type { PnlColorScheme } from '../../shared/types';
import { normalizeEnabledCurrencies, normalizePnlColorScheme } from '../../shared/validation';
import { LocalFinanceDB, OpenCancelledError } from './db/localDb';
import { UpgradeFailedError } from './db/dbLayout';
import {
  DB_OPEN_BLOCKED_ID,
  DB_OPEN_ERROR_ID,
  DB_UPGRADE_BANNER_ID,
  notifyDbOpenOutcome,
  promptDbOpenFailure,
  setDbOpenBlockedNotice,
  showDbClosedByUpgradeBanner,
} from './ui/dbUpgradeUi';
import { SyncEngine, type SyncStatus } from './sync/syncEngine';
import {
  fetchAuthStatus,
  getRememberedAccount,
  logoutSession,
  PENDING_SERVER_LOGOUT_KEY,
  saveRememberedAccount,
  setAuthExpectedUser,
} from './auth/authClient';
import { createCrossTabChannel } from './sync/crossTab';
import { closeModal, el, fmtMoney, isDesktopDevice, openModal, setLoading, showToast, bindSubmit } from './ui/helpers';
import {
  applyAutoCategoryRuleToForm,
  bindLedgerSearchEvents,
  bindLedgerUndo,
  clearAutoCategoryRuleUi,
  flushLedgerDeletes,
  readLedgerView,
  saveLedgerView,
  getTodayYmd,
  renderLogCategories,
  renderCardRecommendBar,
  renderLogCurrencyButtons,
  renderLogTab,
  resetLedgerSearch,
  renderSinkingLinkField,
  updateFxPreview,
  updateSavingsPreview,
} from './ui/logTab';
import { openFeatureFinder } from './ui/featureFinderEntry';
import { openCategoryRulesModal } from './ui/categoryRulesEntry';
import { openEinvoiceImportModal } from './ui/einvoiceImportEntry';
import { bindQuickTemplatesAndAutocompleteEvents, closeAutocompleteDropdown } from './ui/quickTemplatesUi';
import { renderQaMoreSummary, setQuickAddExpanded, syncQuickAddExpansion } from './ui/quickAddExpansion';
import { assetsModule, openAccountTransferModal, openSavingsAccountModal } from './ui/assetEntries';
import { bindDeferredUiRecovery, lazyModule, openDeferred, renderDeferred } from './ui/deferredUi';
import { attachFxConverter, attachFxConverterById } from './ui/fxConvert';
import { memoModule, resetHomeMemoOrder } from './ui/memoWidgets';
import {
  bindAffordabilityEntries, bindStockScreenshotEntry, initAiAsk, initAiMeterPhoto, openAffordability, openAiAsk,
} from './ui/aiFeatureEntries';
import { openCreateSplitModal } from './ui/splitsUi';
import { openJoinSharedLedgerModal } from './ui/sharedLedgerUi';
import { cancelReorder, startReorder } from './ui/reorderHelper';
import {
  applyInitialAuthStatus,
  closeLockScreen,
  isAnyLockEnabled,
  openAuthScreen,
  openLockScreen,
  reconcileLockScreenAfterStatusChange,
  refreshPinStatus,
  showSecurityNotices,
  openSecurityModal,
  triggerPinKey,
  unlockLockScreenWithFaceId,
  updateSecurityButtons,
} from './ui/securityUi';
import { initBottomNavScrub } from './ui/tabBarScrub';
import { openHelpGuideModal } from './ui/helpGuideEntry';
import { initFloatingCalculator, openCalculatorFor } from './ui/calculatorUi';
import { readLastAutoRefresh, shouldAutoRefreshQuotes, writeLastAutoRefresh } from './ui/quoteRefresh';
import { renderHomeTab, renderSimpleAccountsRow, renderSimpleStocksRow } from './ui/homeTab';
import { bindBudgetScopeForm, readBudgetScopeForm } from './ui/budgetScopeUi';
import { bindMoreTabEvents, renderMoreTab } from './ui/moreTab';
import { initPet, petOnEntrySaved, petOnTabChange, setPetActions } from './ui/petUi';
import { aiPetLine } from './ui/petTalkAi';
import { clearManualWarranty, readManualWarranty, saveWarrantyMemo, syncManualWarrantyScope } from './ui/warrantyEntry';
import { bindMonthlyWrappedEntries } from './ui/monthlyWrappedEntry';
import { bindYearlyWrappedEntries } from './ui/yearlyWrappedEntry';
import { openCardPickerModal } from './ui/cardPickerEntry';
import { openDividendTaxModal } from './ui/dividendTaxEntry';
import { openInsuranceModal } from './ui/insuranceEntry';
import { bindMonthCloseEntries, syncMonthCloseEntries } from './ui/monthCloseEntry';
import { bindSwipeToDismiss } from './ui/sheetSwipe';
import {
  BACKGROUND_LOCK_GRACE_MS,
  canSkipColdStartLock,
  readUnlockedActivity,
  UNLOCKED_ACTIVITY_WRITE_THROTTLE_MS,
  writeUnlockedActivity,
} from './ui/lockGrace';
import { initLaunchSplash, markLaunchReady } from './ui/launchSplash';
import { appIconAssets, readAppIcon } from './ui/appIconLogic';
import { initAiHomeEntry, initAiQuickEntry, isAiQuickEntryReady, maybeRefreshAiStatus, openAiQuickEntry } from './ui/aiUi';
import {
  clearPendingQuickAction,
  clearShareInboxCache,
  flushPendingQuickAction,
  parseQuickActionMeta,
  setPendingQuickAction,
  stripQuickActionFromUrl,
} from './ui/quickActions';
import { bindAppearance } from './ui/appearance';
import { renderLedgerSwitcherBar, resolveActiveLedger } from './ui/ledgerUi';
import {
  CLASSIC_TABS,
  SIMPLE_SECONDARY_PARENT,
  getCurrentUiVariant,
  readUiVariant,
  resolveTabForVariant,
  simpleNavHighlight,
  writeUiVariant,
  type UiVariant,
} from './ui/uiVariant';
import type {
  AppUiState,
  StockCardDisplayMode,
  StockChartDimension,
  StockChartType,
  UiContext,
} from './ui/state';
import { applyAuthMetaToState, createDefaultLedgerSearchState } from './ui/state';

const conflictsModule = lazyModule(() => import('./ui/conflictUi'));
const stocksModule = lazyModule(() => import('./ui/stocksTab'));
const overviewModule = lazyModule(() => import('./ui/overviewTab'));
const accountsModule = lazyModule(() => import('./ui/accountsTab'));
const configModule = lazyModule(() => import('./ui/configTab'));
const utilityModule = lazyModule(() => import('./ui/utilityTab'));
const cashSplitModule = lazyModule(() => import('./ui/cashSplitUi'));

const RECURRING_ELIGIBLE_LOG = ['其他收入', '投資流出', '固定支出'];
/** v2.62.0: 簡潔版工具頁的標題（切換列在簡潔版隱藏） */
const TOOLS_SUBHEAD_TITLES: Record<string, string> = {
  recurring: '固定收支與訂閱',
  sinking: '大額攤提',
  utility: '5F／6F 水電分攤',
  cashsplit: '現金分配計算機',
  memo: 'Memo 快速筆記',
};

function quickAddOpen(): boolean {
  return document.getElementById('quickAddBackdrop')?.classList.contains('open') === true;
}

/**
 * M12 (v1.8.14): register the Service Worker and offer updates. A new version installs in the background and
 * waits; the user is asked ("有新版本") and only on confirmation does the page send SKIP_WAITING, after which the
 * page reloads once when the new worker takes control. Unsynced data is safe: it lives in IndexedDB.
 */
function showUpdateBanner(worker: ServiceWorker | null, reason: 'update' | 'other-tab' | 'chunk' = 'update'): void {
  const activatedElsewhere = reason === 'other-tab';
  const existing = document.getElementById('swUpdateBanner');
  if (existing && (reason === 'update' || existing.dataset.reason === reason)) return;
  existing?.remove();
  const bar = document.createElement('div');
  bar.id = 'swUpdateBanner';
  bar.dataset.reason = reason;
  bar.className = 'update-banner';
  bar.setAttribute('role', 'status');
  bar.setAttribute('aria-live', 'polite');
  const text = document.createElement('span');
  text.textContent = reason === 'chunk' ? '功能無法載入，可能已有新版本。請重新整理。'
    : activatedElsewhere ? '新版本已在其他分頁啟用，請重新整理'
    : '有新版本可以使用';
  const later = document.createElement('button');
  later.type = 'button';
  later.className = 'btn btn-sm';
  later.textContent = '稍後';
  later.addEventListener('click', () => bar.remove());
  const apply = document.createElement('button');
  apply.type = 'button';
  apply.className = 'btn btn-tinted btn-sm';
  apply.textContent = reason === 'update' ? '立即更新' : '重新整理';
  apply.addEventListener('click', () => {
    apply.disabled = true;
    // Review (M12): another tab may already have activated this worker — then only a reload is needed
    if (!worker || activatedElsewhere || worker.state === 'activated' || worker.state === 'redundant') {
      window.location.reload();
      return;
    }
    updateRequested = true;
    worker.postMessage({ type: 'SKIP_WAITING' });
  });
  bar.appendChild(text);
  bar.appendChild(later);
  bar.appendChild(apply);
  document.body.appendChild(bar);
}

let updateRequested = false;

function registerServiceWorker(): void {
  // Review (M12): the dev server serves untransformed sources; never let a Service Worker cache them
  if (!import.meta.env.PROD) return;
  if (!('serviceWorker' in navigator)) return;
  const hadControllerAtLoad = Boolean(navigator.serviceWorker.controller);
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (updateRequested) {
      updateRequested = false;
      window.location.reload();
      return;
    }
    // First install (clients.claim) — nothing to do. Otherwise another tab activated a new version while this
    // tab still runs the old bundle: ask for a reload instead of silently continuing with old code.
    if (hadControllerAtLoad && navigator.serviceWorker.controller) {
      showUpdateBanner(navigator.serviceWorker.controller, 'other-tab');
    }
  });
  window.addEventListener('load', () => {
    navigator.serviceWorker
      .register('/sw.js')
      .then((reg) => {
        const offer = (worker: ServiceWorker | null) => {
          if (worker && navigator.serviceWorker.controller) showUpdateBanner(worker);
        };
        const track = (incoming: ServiceWorker) => {
          if (incoming.state === 'installed') offer(incoming);
          incoming.addEventListener('statechange', () => {
            if (incoming.state === 'installed') offer(incoming);
          });
        };
        if (reg.waiting) offer(reg.waiting);
        if (reg.installing) track(reg.installing); // an update that started before `load`
        reg.addEventListener('updatefound', () => {
          if (reg.installing) track(reg.installing);
        });
        // Check for a new version when the app comes back to the foreground
        document.addEventListener('visibilitychange', () => {
          if (document.visibilityState === 'visible') void reg.update().catch(() => undefined);
        });
      })
      .catch(() => {
        // Ignore registration errors in unsupported dev contexts
      });
  });
}

type AppTab = AppUiState['activeTab'];
/** v2.3.0: set in bindEvents; runs when the 持股 tab is shown */
let maybeAutoRefreshQuotes: () => void = () => {};
// v2.2.0: apply the stored 介面版本 before anything renders, so the 經典版 layout never flashes first
document.documentElement.dataset.ui = readUiVariant(localStorage);
const ALL_TABS: AppTab[] = ['home', 'log', 'overview', 'assets', 'stocks', 'tools', 'more', 'accounts'];
const dirtyTabs = new Set<AppTab>(ALL_TABS);
let renderTabImpl: ((tab: AppTab) => void) | null = null;

function renderTabIfDirty(tab: AppTab): void {
  if (!dirtyTabs.has(tab) || !renderTabImpl) return;
  dirtyTabs.delete(tab);
  renderTabImpl(tab);
}

function renderSyncPill(status: SyncStatus): void {
  const pill = el('syncStatusPill');
  pill.className = `sync-pill ${status.state}`;
  // v1.8.15: rejections no longer turn the engine state into 'conflict' (so offline / pending stay visible);
  // the pill still shows them as a warning together with that state
  const rejectionOnly =
    (status.rejectedCount || 0) > 0 &&
    (status.state === 'synced' || status.state === 'pending' || status.state === 'offline');
  if (rejectionOnly) pill.className = 'sync-pill conflict';
  if (status.state === 'conflict' || rejectionOnly) {
    const cCount = status.conflictCount || 0;
    const rCount = status.rejectedCount || 0;
    const fCount = status.frozenOutboxCount || 0;
    if (fCount > 0) {
      pill.textContent = `⚠ 待確認 (${fCount + cCount + rCount})`;
      pill.title = `雲端已從備份還原，有 ${fCount} 筆還原前離線異動待確認，點擊處理`;
    } else if (cCount > 0 && rCount > 0) {
      pill.textContent = `⚠ 異常 (${cCount + rCount})`;
      pill.title = `有 ${cCount} 筆版本衝突與 ${rCount} 筆同步失敗，點擊處理`;
    } else if (rCount > 0) {
      // Status pill: rejections must not hide offline / pending state
      const offline = typeof navigator !== 'undefined' && navigator.onLine === false;
      const extra = offline
        ? ' · 離線'
        : status.pendingCount > 0
          ? ` · 待同步 ${status.pendingCount}`
          : '';
      pill.textContent = `⚠ 同步失敗 (${rCount})${extra}`;
      pill.title = `有 ${rCount} 筆異動被伺服器拒絕${
        status.pendingCount > 0 ? `，另有 ${status.pendingCount} 筆待同步` : ''
      }，點擊同步並檢視原因`;
    } else {
      pill.textContent = `⚠ 衝突 (${cCount || 1})`;
      pill.title = '偵測到離線與雲端版本衝突，點擊選擇保留版本';
    }
  } else if (status.state === 'synced') {
    pill.textContent = '● 已同步';
    pill.title = '點擊立即同步';
  } else if (status.state === 'syncing') {
    pill.textContent = '↻ 同步中';
    pill.title = '正在同步雲端資料';
  } else if (status.state === 'pending') {
    pill.textContent = `☁ 待同步 (${status.pendingCount})`;
    pill.title = '點擊立即上傳待同步資料';
  } else if (status.state === 'offline') {
    pill.textContent = status.pendingCount > 0 ? `✈ 離線 (${status.pendingCount})` : '✈ 離線模式';
    pill.title = '目前處於離線模式，恢復網路後自動同步';
  } else {
    pill.textContent = status.pendingCount > 0 ? `🔒 需登入 (${status.pendingCount})` : '🔒 請重新登入';
    pill.title = '點擊重新登入以同步';
  }
}

/**
 * H3 / M11: While the sign-in or lock screen is open, the app behind it must be neither readable (the overlay
 * is only a blur) nor reachable by keyboard / screen readers. Watches both overlays' `open` class.
 */
function concealAppWhileOverlayOpen(): void {
  const overlayIds = ['authScreen', 'lockScreen'];
  // M12: the update prompt stays usable on the sign-in screen (it is hidden while the lock screen is open)
  const keepVisible = new Set([
    ...overlayIds,
    'toast',
    'loadingBar',
    'swUpdateBanner',
    // Pkg LS1: keep launch splash interactive so tap-to-skip still works while lock screen opens behind it
    'launchSplash',
    // Pkg I1: database conversion prompts carry no financial data and must stay usable
    DB_UPGRADE_BANNER_ID,
    DB_OPEN_BLOCKED_ID,
    DB_OPEN_ERROR_ID,
  ]);
  const overlays = overlayIds
    .map((id) => document.getElementById(id))
    .filter((n): n is HTMLElement => Boolean(n));
  const apply = () => {
    const covered = overlays.some((o) => o.classList.contains('open'));
    document.body.classList.toggle('app-concealed', covered);
    document.body.classList.toggle('lock-open', Boolean(document.getElementById('lockScreen')?.classList.contains('open')));
    // Every other top-level element (topbar, content, nav, modal sheet, calculator…) is hidden and inert
    for (const part of Array.from(document.body.children) as HTMLElement[]) {
      if (keepVisible.has(part.id) || part.tagName === 'SCRIPT') continue;
      if (covered) {
        part.setAttribute('inert', '');
        part.setAttribute('aria-hidden', 'true');
      } else {
        part.removeAttribute('inert');
        part.removeAttribute('aria-hidden');
      }
    }
  };
  const observer = new MutationObserver(apply);
  for (const o of overlays) observer.observe(o, { attributes: true, attributeFilter: ['class'] });
  apply();
}

async function bootstrap(): Promise<void> {
  initLaunchSplash();
  bindDeferredUiRecovery(() => {
    showUpdateBanner(null, 'chunk');
    void navigator.serviceWorker?.getRegistration().then((registration) => {
      const banner = document.getElementById('swUpdateBanner');
      if (!registration?.waiting || banner?.dataset.reason !== 'chunk') return;
      banner.remove();
      showUpdateBanner(registration.waiting, 'chunk');
    }).catch(() => undefined);
  });
  registerServiceWorker();

  bindAppearance();

  const storedIdle = localStorage.getItem('finance_idle_minutes');
  const parsedIdle = storedIdle !== null && !Number.isNaN(Number(storedIdle)) ? Number(storedIdle) : 5;
  const storedAlloc = localStorage.getItem('finance_alloc_mode');
  const storedStockView = localStorage.getItem('finance_stock_view_mode');
  const storedCardMode = localStorage.getItem('finance_stock_card_mode');
  const storedChartType = localStorage.getItem('finance_stock_chart_type');
  const storedChartDim = localStorage.getItem('finance_stock_chart_dim');
  const storedPnlScheme = normalizePnlColorScheme(localStorage.getItem('finance_pnl_scheme'));
  const remembered = getRememberedAccount();
  const now = new Date();

  document.documentElement.dataset.pnlScheme = storedPnlScheme;
  document.documentElement.classList.remove('pnl-scheme-intl', 'pnl-scheme-tw', 'pnl-scheme-tw_stocks');
  document.documentElement.classList.add(`pnl-scheme-${storedPnlScheme}`);

  const urlParams = new URLSearchParams(window.location.search);
  const inviteParam = (urlParams.get('invite') || '').trim();
  const resetParam = (urlParams.get('reset') || '').trim();
  const userParam = (urlParams.get('user') || '').trim();
  const joinLedgerParam = (urlParams.get('joinLedger') || '').trim();
  const quickActionMeta = parseQuickActionMeta(window.location.search);
  setPendingQuickAction(!inviteParam && !resetParam ? quickActionMeta : null);

  const validChartType: StockChartType =
    storedChartType === 'pie' || storedChartType === 'hbar' || storedChartType === 'treemap'
      ? storedChartType
      : 'donut';
  const validChartDim: StockChartDimension =
    storedChartDim === 'category' || storedChartDim === 'cost' || storedChartDim === 'market'
      ? storedChartDim
      : 'value';
  const validCardMode: StockCardDisplayMode = storedCardMode === 'flip' ? 'flip' : 'list';

  const state: AppUiState = {
    masked: localStorage.getItem('finance_masked') === '1',
    activeTab: readUiVariant(localStorage) === 'simple' ? 'home' : 'log',
    activeLedgerId: localStorage.getItem('finance_active_ledger_id') || DEFAULT_LEDGER_ID,
    assetsLedgerScope: 'net_worth',
    overviewLedgerScope: 'net_worth',
    recurringLedgerScope: 'all',
    logSubtab: 'entry',
    ledgerMode: readLedgerView(),
    ledgerPage: 1,
    pageSize: 10,
    selectedCalendarDay: getTodayYmd(),
    ledgerSearch: createDefaultLedgerSearchState(),
    overviewPeriod: 'monthly',
    overviewExpandedGroups: [],
    chartMetric: 'netCashFlow',
    toolsSubtab: 'recurring',
    recurringFilter: 'all',
    allocMode: storedAlloc === 'pct' || storedAlloc === 'amt' ? storedAlloc : 'both',
    allocHighlight: null,
    networthChartMode: 'line',
    networthChartRange: '12m',
    networthChartSelectedYm: null,
    networthCustomEditorOpen: false,
    stocksSubtab: 'holdings',
    dividendCalendarYear: getDatePartsInTimeZone(now).year,
    dividendCalendarSelectedMonth: null,
    rebalanceKind: 'category',
    rebalanceMode: 'buy_only',
    rebalanceContribution: '',
    rebalanceExcludeUntargeted: false,
    stockPriceViewMode: storedStockView === 'total' ? 'total' : 'unit',
    stockCardDisplayMode: validCardMode,
    flippedStockIds: [],
    stockChartType: validChartType,
    stockChartDimension: validChartDim,
    stockChartHighlight: null,
    pnlColorScheme: storedPnlScheme,
    reorderSection: null,
    reorderDraftIds: [],
    selectedYear: getDatePartsInTimeZone(now).year, // review (v1.8.15): APP_TIMEZONE month
    selectedMonth: getDatePartsInTimeZone(now).month,
    logType: '日常花費',
    logCurrency: 'TWD',
    logCategory: '餐飲',
    logCategoryTouched: false,
    logLinkedAccountId: null,
    logLinkedAccountTouched: false,
    accountsSelectedId: null,
    accountsMonth: null,
    savingsExpanded: false,
    idleMinutes: [0, 5, 15, 30, 60].includes(parsedIdle) ? parsedIdle : 5,
    lastActivityAt: Date.now(),
    pinEnabled: false,
    pinId: null,
    hasLocalPin: false,
    offlinePinEnabled: true,
    biometricLockEnabled: false,
    passkeys: [],
    passkeyCount: 0,
    authenticated: false,
    initialized: true,
    currentUser: null,
  };

  let syncDebounce: number | undefined;
  // Pkg I1 §2.1 第 5 點：轉換被其他分頁擋住超過 3 秒時提示關閉其他分頁
  const createLocalDb = (name: string) => new LocalFinanceDB(name, { onOpenBlocked: setDbOpenBlockedNotice });
  let activeDb = createLocalDb(LocalFinanceDB.dbNameForUser(remembered?.id));
  /**
   * Pkg I1 §2.1 第 4、6 點：開啟或轉換失敗時資料庫維持原狀；顯示原因並等使用者選擇「重試」，
   * 或（只限可判定為只清快取的情況）確認後「清除快取並重新下載」。
   */
  const runEngineInit = async (engine: SyncEngine): Promise<boolean> => {
    let action: 'retry' | 'clear' = 'retry';
    for (;;) {
      try {
        const outcome = action === 'clear' ? await engine.clearAmbiguousCacheAndInit() : await engine.init();
        notifyDbOpenOutcome(outcome);
        return true;
      } catch (err) {
        // PR 111 審核 P3: an account switch closed this database while it was still opening (e.g. blocked by
        // another tab). The engine has been replaced; whoever replaced it opens the new one.
        if (err instanceof OpenCancelledError) return false;
        if (!(err instanceof UpgradeFailedError)) throw err;
        action = await promptDbOpenFailure(err);
      }
    }
  };
  const engineReady = new WeakMap<SyncEngine, Promise<boolean>>();
  /** Resolves true once the engine is open, false when its open was cancelled by an account switch. */
  const initEngineWithRecovery = (engine: SyncEngine): Promise<boolean> => {
    let ready = engineReady.get(engine);
    if (!ready) {
      ready = runEngineInit(engine);
      engineReady.set(engine, ready);
    }
    return ready;
  };
  /**
   * Bootstrap: waits until the current engine is open. An account switch may replace ctx.engine meanwhile; then
   * wait for the replacement too, so the lock screen and the rest of startup always use loaded data.
   */
  const initCurrentEngine = async (): Promise<void> => {
    for (;;) {
      const engine = ctx.engine;
      const opened = await initEngineWithRecovery(engine);
      if (ctx.engine !== engine) continue;
      if (opened) return;
      throw new OpenCancelledError();
    }
  };
  const accountChannel = createCrossTabChannel('personal-finance-account-sync');

  const createSyncEngineForDb = (db: LocalFinanceDB, expectedUserId?: string): SyncEngine => {
    const engine: SyncEngine = new SyncEngine(db, {
      expectedUserId,
      onStatusChange: (status) => renderSyncPill(status),
      onSnapshotChange: () => {
        // M9: a PIN / Face ID change made in another tab reloads this engine — pick the new lock settings up
        if (ctx.engine === engine) {
          applyAuthMetaToState(ctx.state, engine.getMeta());
          updateSecurityButtons(ctx);
          reconcileLockScreenAfterStatusChange(ctx);
        }
        ctx.renderAll();
      },
      onError: (msg) => showToast(`本機資料儲存失敗：${msg}`, 'error'),
      // Pkg I1 §2.2: another tab's version converted the database; this tab must reload
      onDbClosedByUpgrade: () => {
        if (ctx.engine === engine) showDbClosedByUpgradeBanner();
      },
      onAuthRequired: () => {
        ctx.state.authenticated = false;
        openAuthScreen(ctx, 'login', '登入憑證已過期，重新登入後將自動上傳待同步帳目', () => {
          void ctx.engine.syncNow();
        });
      },
      onAccountMismatch: (info) => {
        ctx.state.authenticated = false;
        showToast(info.error, 'error');
        openAuthScreen(ctx, 'login', info.error, () => {
          void fetchAuthStatus().then(async (auth) => {
            if (auth.authenticated && auth.user) {
              await applyInitialAuthStatus(ctx, auth);
              void ctx.engine.syncNow(true);
            }
          });
        });
      },
    });
    return engine;
  };

  const applyPnlSchemeDom = (scheme: PnlColorScheme) => {
    const normalized = normalizePnlColorScheme(scheme);
    state.pnlColorScheme = normalized;
    document.documentElement.dataset.pnlScheme = normalized;
    document.documentElement.classList.remove('pnl-scheme-intl', 'pnl-scheme-tw', 'pnl-scheme-tw_stocks');
    document.documentElement.classList.add(`pnl-scheme-${normalized}`);
    localStorage.setItem('finance_pnl_scheme', normalized);
  };

  const ctx: UiContext = {
    state,
    engine: null as unknown as SyncEngine,
    applyPnlColorScheme: (scheme) => {
      applyPnlSchemeDom(scheme);
    },
    renderAll: () => {
      const snap = ctx.engine.getSnapshot();
      if (snap.settings.pnlColorScheme) {
        applyPnlSchemeDom(snap.settings.pnlColorScheme);
      }
      const autoFx = snap.settings.autoFxEnabled !== false;
      const enabledCurrs = normalizeEnabledCurrencies(snap.settings.enabledCurrencies);
      const extraCount = enabledCurrs.filter((c) => c !== 'TWD' && c !== 'USD').length;
      const fxEl = el('fxTopPill');
      fxEl.textContent = `USD ${Number(snap.settings.usdTwdRate || 32.5).toFixed(2)}${extraCount > 0 ? ` · +${extraCount}幣` : ''}${autoFx ? '' : ' · 手動'}`;
      fxEl.title = autoFx ? '多幣別與自動匯率設定（點擊調整）' : '多幣別與手動匯率設定（點擊調整）';
      // v2.24.0: 簡潔版的記帳面板開著時改了幣別或匯率（面板不屬於目前分頁），幣別按鈕與換算也要馬上更新
      if (quickAddOpen()) {
        renderLogCurrencyButtons(ctx);
        updateFxPreview(ctx);
      }
      // v1.8.15 performance: only the visible tab is rendered now; the others are marked dirty and rendered
      // when they are opened (each tab reads the engine snapshot, not another tab's DOM)
      for (const tab of ALL_TABS) dirtyTabs.add(tab);
      renderTabIfDirty(ctx.state.activeTab);
      // v2.60.0 (Pkg G §6.1): 月結入口（首頁時間窗、資產負債頁頂部、更多列提示）
      syncMonthCloseEntries(ctx);
    },
    scheduleSync: () => {
      window.clearTimeout(syncDebounce);
      syncDebounce = window.setTimeout(() => {
        void ctx.engine.syncNow();
      }, 300);
    },
    navigateToTab: () => {},
    setUiVariant: () => {},
    openQuickAdd: () => {},
    applyUtilityTabVisibility: () => {
      const show =
        ctx.state.currentUser !== null
          ? ctx.state.currentUser.showUtilityTab
          : Boolean(remembered?.showUtilityTab);
      const bar = el('toolsSubtabBar');
      const utilBtn = bar.querySelector<HTMLButtonElement>('[data-tools-sub="utility"]');
      if (utilBtn) {
        utilBtn.style.display = show ? '' : 'none';
      }
      bar.classList.toggle('cols-5', show);
      bar.classList.toggle('cols-4', !show);
      if (!show && ctx.state.toolsSubtab === 'utility') {
        ctx.state.toolsSubtab = 'recurring';
        bar.querySelectorAll<HTMLButtonElement>('[data-tools-sub]').forEach((b) => {
          b.classList.toggle('active', b.dataset.toolsSub === 'recurring');
        });
        el('subtab-recurring').style.display = 'flex';
        el('subtab-sinking').style.display = 'none';
        el('subtab-utility').style.display = 'none';
        el('subtab-cashsplit').style.display = 'none';
        el('subtab-memo').style.display = 'none';
        if (ctx.state.activeTab === 'tools') renderToolsSubtab(ctx);
      }
    },
    switchAccountDb: async (user) => {
      memoModule.current()?.closeMemoSheet();
      const prevUserId = ctx.state.currentUser?.id || remembered?.id || null;
      ctx.state.currentUser = user;
      setAuthExpectedUser(ctx.state.currentUser?.id ?? null);
      cancelReorder(ctx, true);
      saveRememberedAccount(user);
      const nextDbName = LocalFinanceDB.dbNameForUser(user.id);
      if (activeDb.getDbName() !== nextDbName) {
        // v1.8.15: let queued local operations finish before the database is closed
        await flushLedgerDeletes(ctx);
        await ctx.engine?.destroy();
        activeDb.close();
        activeDb = createLocalDb(nextDbName);
        const nextEngine = createSyncEngineForDb(activeDb, user.id);
        clearManualWarranty();
        ctx.engine = nextEngine;
        // Cancelled: a later account switch already replaced this engine and finishes the switch itself
        if (!(await initEngineWithRecovery(nextEngine))) return;
        applyAuthMetaToState(state, nextEngine.getMeta());
        state.activeLedgerId = DEFAULT_LEDGER_ID;
        localStorage.setItem('finance_active_ledger_id', DEFAULT_LEDGER_ID);
        state.assetsLedgerScope = 'net_worth';
        state.overviewLedgerScope = 'net_worth';
        state.recurringLedgerScope = 'all';
        state.flippedStockIds = [];
        state.logLinkedAccountTouched = false;
        state.ledgerSearch = createDefaultLedgerSearchState();
        state.ledgerPage = 1;
        state.networthChartSelectedYm = null;
        state.dividendCalendarYear = getDatePartsInTimeZone(new Date()).year;
        assetsModule.current()?.resetCreditCardUiState();
        state.dividendCalendarSelectedMonth = null;
        state.rebalanceContribution = '';
        state.rebalanceExcludeUntargeted = false;
      } else {
        ctx.engine?.setExpectedUserId(user.id);
      }
      if (prevUserId && prevUserId !== user.id) {
        accountChannel?.postMessage({ type: 'account_changed', userId: user.id });
      }
      ctx.applyUtilityTabVisibility();
      ctx.renderAll();
    },
  };

  renderTabImpl = (tab) => {
    const isActive = () => {
      if (ctx.state.activeTab === tab) return true;
      dirtyTabs.add(tab);
      return false;
    };
    if (tab === 'home') renderHomeTab(ctx);
    else if (tab === 'more') renderMoreTab(ctx);
    else if (tab === 'log') renderLogTab(ctx);
    else if (tab === 'overview') {
      renderDeferred(el('tab-overview'), overviewModule, isActive, (ui) => ui.renderOverviewTab(ctx));
    } else if (tab === 'assets') {
      renderDeferred(el('tab-assets'), assetsModule, isActive, (ui) => {
        ui.renderAssetsTab(ctx);
        renderSimpleStocksRow(ctx);
        renderSimpleAccountsRow(ctx);
      });
    } else if (tab === 'accounts') {
      renderDeferred(el('tab-accounts'), accountsModule, isActive, (ui) => ui.renderAccountsTab(ctx));
    } else if (tab === 'stocks') {
      renderDeferred(el('tab-stocks'), stocksModule, isActive, (ui) => ui.renderStocksTab(ctx));
    } else {
      renderToolsSubtab(ctx);
    }
  };
  ctx.engine = createSyncEngineForDb(activeDb, remembered?.id);

  if (accountChannel) {
    accountChannel.onmessage = (data: unknown) => {
      const msg = data as { type?: string; userId?: string } | null;
      if (!msg) return;
      if (msg.type === 'logout') {
        // H3: the other tab deletes this account's local data on logout — reload into the clean state
        clearPendingQuickAction();
        void clearShareInboxCache();
        ctx.engine.haltForAccountMismatch();
        ctx.engine.destroy();
        ctx.state.authenticated = false;
        document.body.classList.add('app-concealed');
        window.location.reload();
        return;
      }
      if (msg.type !== 'account_changed') return;
      const currentId = ctx.state.currentUser?.id || remembered?.id;
      if (msg.userId && msg.userId !== currentId) {
        ctx.engine.haltForAccountMismatch();
        showToast('其他分頁已切換登入帳號，正在同步切換對應帳本…');
        void fetchAuthStatus()
          .then(async (auth) => {
            if (auth.authenticated && auth.user) {
              await applyInitialAuthStatus(ctx, auth);
              void ctx.engine.syncNow(true);
            } else {
              ctx.state.authenticated = false;
              openAuthScreen(ctx, 'login', '其他分頁已切換或登出帳號，請重新登入', () => {
                void ctx.engine.syncNow(true);
              });
            }
          })
          .catch(() => {});
      }
    };
  }

  // 1. 0ms 立即從該帳號專屬的本機 IndexedDB 載入畫面（離線也能秒開）
  await initCurrentEngine();
  applyAuthMetaToState(state, ctx.engine.getMeta());

  el<HTMLInputElement>('dateInput').value = getTodayYmd();
  renderLogCurrencyButtons(ctx);
  renderLogCategories(ctx);
  ctx.applyUtilityTabVisibility();
  updateSecurityButtons(ctx);
  ctx.renderAll();

  if (!inviteParam && !resetParam && isAnyLockEnabled(ctx)) {
    // v2.56.1: App 被關閉或被系統清除後重開，若距離最後一次已解鎖的操作仍在寬限時間內（依閒置設定），不重新上鎖
    const coldStartRecord = readUnlockedActivity();
    if (canSkipColdStartLock(coldStartRecord, remembered?.id, state.idleMinutes, Date.now()) && coldStartRecord) {
      state.lastActivityAt = coldStartRecord.at;
    } else {
      openLockScreen(ctx, '');
    }
  }
  markLaunchReady();
  const chosenAppIcon = readAppIcon();
  if (chosenAppIcon !== 'classic' && navigator.onLine !== false && typeof fetch === 'function') {
    void fetch(appIconAssets(chosenAppIcon).icon192).catch(() => undefined);
  }

  // 申請瀏覽器持久化儲存（降低 iOS 清理機率）
  if (navigator.storage && typeof navigator.storage.persist === 'function') {
    navigator.storage.persist().catch(() => {});
  }

  bindEvents(ctx);
  concealAppWhileOverlayOpen();

  // 網址帶入邀請碼或密碼重置碼時，直接開啟對應畫面
  if (inviteParam) {
    clearPendingQuickAction();
    stripQuickActionFromUrl();
    closeLockScreen(ctx);
    openAuthScreen(ctx, 'register', '', () => void ctx.engine.syncNow(true), { inviteCode: inviteParam });
    return;
  }
  if (resetParam) {
    clearPendingQuickAction();
    stripQuickActionFromUrl();
    closeLockScreen(ctx);
    openAuthScreen(ctx, 'reset', '', () => void ctx.engine.syncNow(true), {
      resetCode: resetParam,
      username: userParam,
    });
    return;
  }

  // H3: a logout that could not reach the server must be completed before the session cookie is trusted again
  let pendingServerLogout = false;
  try {
    pendingServerLogout = localStorage.getItem(PENDING_SERVER_LOGOUT_KEY) === '1';
  } catch {
    pendingServerLogout = false;
  }
  if (pendingServerLogout) {
    clearPendingQuickAction();
    stripQuickActionFromUrl();
    void clearShareInboxCache();
    const done = navigator.onLine ? await logoutSession(false, false) : false;
    if (!done) {
      closeLockScreen(ctx);
      openAuthScreen(ctx, 'login', '已登出，請重新登入', () => void ctx.engine.syncNow(true));
      return;
    }
  }

  const finishOfflineQuickAction = () => {
    if (isAnyLockEnabled(ctx)) return;
    if (remembered || ctx.engine.getMeta().lastSyncedAt) {
      flushPendingQuickAction(ctx);
    } else {
      clearPendingQuickAction();
      stripQuickActionFromUrl();
    }
  };

  // 2. 背景檢查雲端登入狀態並自動同步
  if (navigator.onLine) {
    try {
      const auth = await fetchAuthStatus();
      state.initialized = auth.initialized;
      state.authenticated = auth.authenticated;
      if (auth.authenticated && auth.user) {
        // v2.53.0 (Pkg H1 §3.3 A): Bind account first (switchAccountDb), then apply PIN state & reconcile lock screen.
        await applyInitialAuthStatus(ctx, auth);
        showSecurityNotices(auth.securityNotices);
        void ctx.engine.syncNow();
        if (joinLedgerParam) {
          try {
            const cleanUrl = new URL(window.location.href);
            cleanUrl.searchParams.delete('joinLedger');
            window.history.replaceState({}, '', cleanUrl.pathname + cleanUrl.search + cleanUrl.hash);
          } catch {
            // ignore
          }
          openJoinSharedLedgerModal(ctx, joinLedgerParam);
        }
      } else if (!auth.initialized) {
        clearPendingQuickAction();
        stripQuickActionFromUrl();
        await ctx.engine.applyServerPinState({ pinEnabled: false, pinId: null, pinRev: 0, source: 'status' });
        await ctx.engine.updateLocalBiometricCache(false, []);
        applyAuthMetaToState(state, ctx.engine.getMeta());
        updateSecurityButtons(ctx);
        closeLockScreen(ctx);
        openAuthScreen(ctx, 'setup', '', () => void ctx.engine.syncNow(true));
      } else {
        // H3: the server is reachable and says this device is not signed in (logged out or session expired).
        // Never show the cached ledger without signing in again — offline-first viewing is only for real offline.
        clearPendingQuickAction();
        stripQuickActionFromUrl();
        closeLockScreen(ctx);
        openAuthScreen(
          ctx,
          'login',
          ctx.engine.getMeta().lastSyncedAt ? '登入已失效，請重新登入後繼續使用' : '',
          () => void ctx.engine.syncNow(true)
        );
      }
    } catch {
      // 離線或伺服器暫時無法連線，維持本機模式運作
      finishOfflineQuickAction();
    }
  } else {
    finishOfflineQuickAction();
  }
}

let utilityEventsBound = false;
function renderToolsSubtab(ctx: UiContext): void {
  const sub = ctx.state.toolsSubtab;
  const region = el(`subtab-${sub}`);
  const isActive = () => {
    if (ctx.state.activeTab === 'tools') return ctx.state.toolsSubtab === sub;
    dirtyTabs.add('tools');
    return false;
  };
  if (sub === 'utility') {
    renderDeferred(region, utilityModule, isActive, (ui) => {
      if (!utilityEventsBound) {
        ui.bindUtilityTabEvents(ctx);
        utilityEventsBound = true;
      }
      ui.renderUtilityTab(ctx);
    });
  } else if (sub === 'cashsplit') {
    renderDeferred(region, cashSplitModule, isActive, (ui) => ui.renderCashSplitTab(ctx));
  } else if (sub === 'memo') {
    renderDeferred(region, memoModule, isActive, (ui) => ui.renderMemoTab(ctx));
  } else {
    renderDeferred(region, configModule, isActive, (ui) => ui.renderConfigTab(ctx));
  }
}

function bindEvents(ctx: UiContext): void {
  // Bottom Nav (支援點擊切換 ＋ 按住左右滑動高亮膠囊、放開切換分頁)
  const navButtons = Array.from(document.querySelectorAll<HTMLButtonElement>('#bottomNav .nav-btn'));
  const simpleNavButtons = Array.from(document.querySelectorAll<HTMLButtonElement>('#simpleNav [data-simple-tab]'));
  const tabOrder: Array<AppUiState['activeTab']> = CLASSIC_TABS;
  const TAB_LABELS: Partial<Record<AppTab, string>> = { home: '首頁', log: '明細', stocks: '持股', assets: '資產', more: '更多' };
  // v2.2.0 簡潔版：從哪一頁點進總覽／持股／工具，返回鍵就回到那一頁
  let simpleReturnTab: AppTab | null = null;
  // v2.35.0: 現金與活存頁的「返回」回到進來的那一頁（兩個版本都適用）
  let accountsReturnTab: AppTab | null = null;
  /** 經典版底部導覽沒有的分頁，亮它所屬的那一格 */
  const classicHighlight = (tab: AppTab): AppTab => (tab === 'accounts' ? 'assets' : tab);

  const showTab = (tab: AppTab) => {
    if (ctx.state.activeTab !== tab) void flushLedgerDeletes(ctx);
    if (ctx.state.activeTab !== tab && ctx.state.reorderSection) {
      cancelReorder(ctx);
    }
    ctx.state.activeTab = tab;
    renderTabIfDirty(tab); // v1.8.15: tabs are rendered lazily
    if (tab === 'stocks') maybeAutoRefreshQuotes();
    navButtons.forEach((b) => b.classList.toggle('active', b.dataset.tab === classicHighlight(tab)));
    const highlighted = simpleNavHighlight(tab);
    simpleNavButtons.forEach((b) => b.classList.toggle('active', b.dataset.simpleTab === highlighted));
    el('simpleMoreBtn').classList.toggle('active', highlighted === 'more');
    document.querySelectorAll('.tab-view').forEach((v) => v.classList.toggle('active', v.id === 'tab-' + tab));
    window.scrollTo({ top: 0, behavior: 'smooth' });
    petOnTabChange(tab);
  };

  const activateTabByIndex = (idx: number) => {
    const safeIdx = Math.max(0, Math.min(navButtons.length - 1, idx));
    const btn = navButtons[safeIdx];
    showTab((btn.dataset.tab as AppUiState['activeTab']) || tabOrder[safeIdx]);
  };

  const navScrub = initBottomNavScrub({
    navEl: el('bottomNav'),
    buttons: navButtons,
    pillEl: el('navPill'),
    getActiveIndex: () => Math.max(0, tabOrder.indexOf(classicHighlight(ctx.state.activeTab))),
    onSelectIndex: (idx) => activateTabByIndex(idx),
  });

  ctx.navigateToTab = (tab) => {
    const variant = getCurrentUiVariant();
    const target = resolveTabForVariant(tab, variant);
    if (target === 'home' && ctx.state.activeTab !== 'home') {
      resetHomeMemoOrder();
      dirtyTabs.add('home');
    }
    if (target === 'accounts' && ctx.state.activeTab !== 'accounts') {
      accountsReturnTab = ctx.state.activeTab;
      ctx.state.accountsSelectedId = null;
      ctx.state.accountsMonth = null;
      dirtyTabs.add('accounts');
    }
    if (variant === 'simple') {
      document.getElementById('quickAddBackdrop')?.classList.remove('open');
      if (SIMPLE_SECONDARY_PARENT[target]) {
        const from = ctx.state.activeTab;
        if (!SIMPLE_SECONDARY_PARENT[from]) simpleReturnTab = from;
        const label = TAB_LABELS[simpleReturnTab || SIMPLE_SECONDARY_PARENT[target]!] || '返回';
        document.querySelectorAll<HTMLElement>(`#tab-${target} [data-simple-back-label]`).forEach((n) => {
          n.textContent = label;
        });
      } else {
        simpleReturnTab = null;
      }
      showTab(target);
      return;
    }
    showTab(target);
    navScrub.syncPill(false);
  };

  navButtons.forEach((btn, idx) => {
    btn.addEventListener('click', () => {
      activateTabByIndex(idx);
      navScrub.syncPill(false);
    });
  });

  simpleNavButtons.forEach((btn) => {
    btn.addEventListener('click', () => ctx.navigateToTab(btn.dataset.simpleTab as AppTab));
  });
  // v2.3.0: 「更多」moved from the bottom nav to the top bar (the bottom nav now has 持股)
  el('simpleMoreBtn').addEventListener('click', () => ctx.navigateToTab('more'));
  // v2.71.0 (Pkg R1): 經典版頂列的找功能
  el('featureFinderBtn').addEventListener('click', () => openFeatureFinder(ctx));
  document.querySelectorAll<HTMLButtonElement>('[data-simple-back]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const current = ctx.state.activeTab;
      ctx.navigateToTab(simpleReturnTab || SIMPLE_SECONDARY_PARENT[current] || 'home');
    });
  });
  document.querySelectorAll<HTMLButtonElement>('[data-accounts-back]').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (ctx.state.accountsSelectedId) {
        ctx.state.accountsSelectedId = null;
        ctx.state.accountsMonth = null;
        dirtyTabs.add('accounts');
        renderTabIfDirty('accounts');
        window.scrollTo({ top: 0 });
        return;
      }
      ctx.navigateToTab(accountsReturnTab || 'assets');
    });
  });
  document.querySelectorAll<HTMLButtonElement>('[data-goto-tab]').forEach((btn) => {
    btn.addEventListener('click', () => ctx.navigateToTab(btn.dataset.gotoTab as AppTab));
  });
  el('homeAllLedgerBtn').addEventListener('click', () => {
    resetLedgerSearch(ctx);
    dirtyTabs.add('log');
    ctx.navigateToTab('log');
  });

  // v2.2.0 簡潔版「記一筆」底部面板（沿用 #expenseForm，搬進面板）
  const expenseForm = el<HTMLFormElement>('expenseForm');
  // v2.36.0: 金額欄位的幣別換算（記一筆、明細金額篩選、每月預算）
  {
    const amountInput = el<HTMLInputElement>('amountInput');
    attachFxConverter(amountInput, {
      ctx,
      targetCurrency: () => ctx.state.logCurrency || 'TWD',
      note: { input: el<HTMLInputElement>('noteInput'), maxLength: 200 },
      panelAfter: amountInput.parentElement!,
    });
    for (const id of ['ledgerMinAmountInput', 'ledgerMaxAmountInput', 'budgetInput']) {
      attachFxConverterById(id, { ctx, targetCurrency: () => 'TWD' });
    }
  }
  const quickAddBackdrop = el('quickAddBackdrop');
  const QA_SEG_FOR_TYPE: Record<string, string> = {
    日常花費: '日常花費',
    稅金與大額: '日常花費',
    固定支出: '日常花費',
    其他收入: '其他收入',
    投資流出: '投資流出',
  };
  const syncQaTypeSeg = () => {
    const active = QA_SEG_FOR_TYPE[ctx.state.logType] || '';
    document.querySelectorAll<HTMLButtonElement>('#qaTypeSeg [data-qa-type]').forEach((b) => {
      const on = b.dataset.qaType === active;
      b.classList.toggle('active', on);
      b.setAttribute('aria-checked', on ? 'true' : 'false');
    });
  };
  document.querySelectorAll<HTMLButtonElement>('#qaTypeSeg [data-qa-type]').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelector<HTMLButtonElement>(`#logTypeChips [data-type="${btn.dataset.qaType}"]`)?.click();
      syncQaTypeSeg();
    });
  });
  el('logTypeChips').addEventListener('click', () => window.setTimeout(syncQaTypeSeg, 0));
  el('qaMoreToggle').addEventListener('click', () => {
    setQuickAddExpanded(!expenseForm.classList.contains('qa-expanded'));
    renderQaMoreSummary(ctx);
  });
  // v2.62.0: 收合時摘要列出已填的進階項目（§3.1 B）
  el('noteInput').addEventListener('input', () => renderQaMoreSummary(ctx));
  el('makeRecurringCheckbox').addEventListener('change', () => renderQaMoreSummary(ctx));
  el('logTypeChips').addEventListener('click', () => window.setTimeout(() => renderQaMoreSummary(ctx), 0));
  el('amountCalcBtn').addEventListener('click', () => openCalculatorFor(el<HTMLInputElement>('amountInput')));
  // v2.24.0: 簡潔版沒有頂端的匯率小標籤，記帳面板裡直接開多幣別與匯率設定
  el('qaFxBtn').addEventListener('click', () => el('fxTopPill').click());

  const renderQuickAddLedgerBar = () => {
    renderLedgerSwitcherBar(ctx, el('quickAddLedgerBar'), {
      mode: 'single',
      selectedValue: resolveActiveLedger(ctx).id,
      onSelect: (nextId) => {
        ctx.state.activeLedgerId = nextId;
        syncManualWarrantyScope(ctx);
        localStorage.setItem('finance_active_ledger_id', nextId);
        ctx.state.logLinkedAccountTouched = false;
        ctx.state.ledgerPage = 1;
        renderLogTab(ctx);
        renderQuickAddLedgerBar();
        syncQaTypeSeg();
      },
    });
  };
  const closeQuickAdd = () => {
    quickAddBackdrop.classList.remove('open');
    closeAutocompleteDropdown();
  };
  ctx.openQuickAdd = (refreshAi = true) => {
    if (refreshAi) void maybeRefreshAiStatus();
    if (getCurrentUiVariant() !== 'simple') {
      ctx.navigateToTab('log');
      document.querySelector<HTMLButtonElement>('#logSubtabBar [data-log-sub="entry"]')?.click();
      return;
    }
    if (!el<HTMLInputElement>('dateInput').value) el<HTMLInputElement>('dateInput').value = getTodayYmd();
    renderLogTab(ctx); // refreshes the form's chips, templates and linked accounts
    renderQuickAddLedgerBar();
    syncQaTypeSeg();
    // v2.62.0（Pkg M1）: 更多選項 starts collapsed; it opens by itself only when the form already holds
    // advanced values (note, monthly auto-entry, a type the 支出／收入／投資 switch cannot show)
    setQuickAddExpanded(false);
    syncQuickAddExpansion(ctx);
    quickAddBackdrop.classList.add('open');
    el<HTMLInputElement>('amountInput').focus();
  };
  el('simpleAddBtn').addEventListener('click', () => ctx.openQuickAdd());
  el('quickAddCloseBtn').addEventListener('click', closeQuickAdd);
  // v2.56.1: 觸控裝置可往下滑關閉「記一筆」面板
  bindSwipeToDismiss(el('quickAddSheet'), {
    onDismiss: closeQuickAdd,
    isEnabled: () => quickAddBackdrop.classList.contains('open'),
  });
  quickAddBackdrop.addEventListener('click', (e) => {
    if (e.target === quickAddBackdrop) closeQuickAdd();
  });
  quickAddBackdrop.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !el('modalBackdrop').classList.contains('open') && !el('calcBackdrop').classList.contains('open')) {
      closeQuickAdd();
    }
  });
  expenseForm.addEventListener('finance:entry-saved', () => {
    if (getCurrentUiVariant() === 'simple') closeQuickAdd();
  });

  // v2.2.0 簡潔版資產頁：一顆「＋」收納原本的 5 顆操作按鈕
  el('simpleAssetsRefreshBtn').addEventListener('click', () => el('refreshMarketBtn').click());
  el('simpleAssetsAddBtn').addEventListener('click', () => {
    const body = openModal('資產操作');
    const list = document.createElement('div');
    list.className = 'simple-action-list';
    const actions: Array<[string, string, string]> = [
      ['addSavingsBtn', '新增活存帳戶', 'btn btn-primary'],
      ['addAssetBtn', '新增資產或負債', 'btn btn-tinted'],
      ['transferAccountBtn', '帳戶互轉（活存／定存）', 'btn btn-tinted'],
      ['runSnapshotBtn', '記錄本月淨值快照', 'btn btn-outline'],
    ];
    for (const [id, label, cls] of actions) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = cls + ' btn-block';
      b.textContent = label;
      b.addEventListener('click', () => {
        closeModal();
        el(id).click();
      });
      list.appendChild(b);
    }
    body.appendChild(list);
  });

  bindMoreTabEvents(ctx);

  const applyUiVariant = (variant: UiVariant) => {
    document.documentElement.dataset.ui = variant;
    if (variant === 'simple') {
      el('quickAddBody').appendChild(expenseForm);
      expenseForm.style.display = '';
      // v2.62.0: 連動活存／信用卡幾乎每筆都要選，簡潔版放在首層的日期與項目名稱前面（§3.1 A）
      el('logDateItemRow').before(el('logSavingsField'));
    } else {
      el('recurringToggleBox').before(el('logSavingsField'));
      closeQuickAdd();
      const ledgerPanel = el('ledgerPanel');
      ledgerPanel.parentNode?.insertBefore(expenseForm, ledgerPanel);
      expenseForm.classList.remove('qa-expanded');
      el('qaMoreToggle').setAttribute('aria-expanded', 'false');
      expenseForm.style.display = ctx.state.logSubtab === 'entry' ? '' : 'none';
    }
    simpleReturnTab = null;
    accountsReturnTab = null;
    for (const tab of ALL_TABS) dirtyTabs.add(tab);
    showTab(resolveTabForVariant(ctx.state.activeTab, variant));
    if (variant === 'classic') window.requestAnimationFrame(() => navScrub.syncPill(false));
  };
  ctx.setUiVariant = (variant) => {
    if (variant === getCurrentUiVariant()) return;
    void flushLedgerDeletes(ctx);
    writeUiVariant(localStorage, variant);
    if (variant === 'simple') ctx.state.activeTab = 'home';
    applyUiVariant(variant);
    showToast(variant === 'simple' ? '已切換為簡潔版' : '已切換為經典版', 'success');
  };
  applyUiVariant(readUiVariant(localStorage));

  const topbar = document.querySelector<HTMLElement>('.topbar')!;
  const updateTopbarHeight = () => {
    document.documentElement.style.setProperty('--topbar-height', `${topbar.offsetHeight}px`);
  };
  updateTopbarHeight();
  new ResizeObserver(updateTopbarHeight).observe(topbar);

  // Topbar actions
  const openConflicts = () => {
    const engine = ctx.engine;
    void openDeferred(conflictsModule, (ui) => {
      if (ctx.engine === engine) ui.openConflictsModal(ctx);
    });
  };
  el('syncStatusPill').addEventListener('click', async () => {
    // Conflicts and frozen (post-restore) changes need a decision first. Rejections alone do not block a
    // manual sync: sync first, then the modal below lists the rejections.
    if (ctx.engine.getConflicts().length > 0 || ctx.engine.getFrozenOutbox().length > 0) {
      openConflicts();
      return;
    }
    if (ctx.engine.getStatus().state === 'auth_required') {
      openAuthScreen(ctx, 'login', '請重新登入以同步資料', () => void ctx.engine.syncNow());
      return;
    }
    const res = await ctx.engine.syncNow();
    if (ctx.engine.getConflicts().length > 0 || ctx.engine.getRejections().length > 0) {
      const cCnt = ctx.engine.getConflicts().length;
      const rCnt = ctx.engine.getRejections().length;
      showToast(
        rCnt > 0
          ? `偵測到 ${rCnt} 筆同步被拒${cCnt > 0 ? `與 ${cCnt} 筆衝突` : ''}，請檢視原因`
          : `偵測到 ${cCnt} 筆離線版本衝突，請選擇保留版本`,
        'error'
      );
      openConflicts();
    } else if (res.ok) {
      showToast('雲端同步完成', 'success');
    } else if (!res.authRequired) {
      showToast(res.error || '目前處於離線模式');
    }
  });

  el('refreshBtn').addEventListener('click', async () => {
    setLoading(true);
    const res = await ctx.engine.syncNow(true);
    setLoading(false);
    if (res.ok) showToast('已重新同步最新雲端帳本', 'success');
    else if (!res.authRequired) showToast(res.error || '同步失敗', 'error');
  });

  const fxPillEl = document.getElementById('fxTopPill');
  if (fxPillEl) {
    fxPillEl.style.cursor = 'pointer';
    fxPillEl.addEventListener('click', () => {
      const s = ctx.engine.getSnapshot().settings;
      const autoFx = s.autoFxEnabled !== false;
      const draftEnabled = new Set<string>(normalizeEnabledCurrencies(s.enabledCurrencies));
      const draftRates: Record<string, number> = {};
      for (const code of SUPPORTED_CURRENCY_CODES) {
        if (code === 'TWD') continue;
        draftRates[code] = resolveFxRate(code, s);
      }

      const body = openModal('多幣別與匯率設定');
      const form = document.createElement('form');
      form.className = 'reb-modal-form';

      const curSection = document.createElement('div');
      const curLabel = document.createElement('label');
      curLabel.className = 'section-label';
      curLabel.textContent = '啟用幣別（顯示於快速記帳與帳戶表單）';
      const curChips = document.createElement('div');
      curChips.className = 'chip-group';
      curSection.appendChild(curLabel);
      curSection.appendChild(curChips);
      form.appendChild(curSection);

      const ratesSection = document.createElement('div');
      ratesSection.className = 'fx-rates-list';
      form.appendChild(ratesSection);

      const rateInputs = new Map<string, HTMLInputElement>();

      const renderRatesList = () => {
        // Persist in-progress edits before re-rendering
        for (const [code, inp] of rateInputs.entries()) {
          const v = Number(inp.value);
          if (Number.isFinite(v) && v > 0) draftRates[code] = v;
        }
        rateInputs.clear();
        ratesSection.innerHTML = '';
        const list = SUPPORTED_CURRENCY_CODES.filter((c) => c !== 'TWD' && (c === 'USD' || draftEnabled.has(c)));
        for (const code of list) {
          const meta = CURRENCY_META[code];
          const row = document.createElement('div');
          row.className = 'reb-edit-row';
          const left = document.createElement('div');
          left.className = 'reb-edit-left';
          const titleEl = document.createElement('strong');
          titleEl.textContent = `1 ${code} (${meta.label})`;
          const hintEl = document.createElement('span');
          hintEl.className = 'muted tnum';
          hintEl.style.fontSize = '11px';
          hintEl.textContent = `= ? TWD（合理範圍 ${meta.minTwdRate}～${meta.maxTwdRate}）`;
          left.appendChild(titleEl);
          left.appendChild(hintEl);

          const inp = document.createElement('input');
          inp.type = 'number';
          inp.inputMode = 'decimal';
          // v1.12.3: auto-updated rates carry 4–6 decimals; a fixed step made the browser's native validation
          // (stepMismatch) silently block the whole form. Range checks are done by isValidFxRateForCurrency.
          inp.step = 'any';
          inp.className = 'tnum reb-pct-input';
          inp.style.width = '96px';
          inp.value = String(draftRates[code] ?? meta.defaultTwdRate);
          rateInputs.set(code, inp);

          row.appendChild(left);
          row.appendChild(inp);
          ratesSection.appendChild(row);
        }
      };

      const renderCurChips = () => {
        curChips.innerHTML = '';
        for (const code of SUPPORTED_CURRENCY_CODES) {
          const meta = CURRENCY_META[code];
          const btn = document.createElement('button');
          btn.type = 'button';
          const isOn = code === 'TWD' || draftEnabled.has(code);
          btn.className = 'chip-btn sm' + (isOn ? ' active' : '');
          btn.textContent = `${code} ${meta.label}`;
          if (code === 'TWD') {
            btn.disabled = true;
          } else {
            btn.addEventListener('click', () => {
              if (draftEnabled.has(code)) draftEnabled.delete(code);
              else draftEnabled.add(code);
              renderCurChips();
              renderRatesList();
            });
          }
          curChips.appendChild(btn);
        }
      };

      renderCurChips();
      renderRatesList();

      const autoRow = document.createElement('label');
      autoRow.className = 'tpl-oneclick-box';
      const autoCb = document.createElement('input');
      autoCb.type = 'checkbox';
      autoCb.checked = autoFx;
      const autoTxt = document.createElement('span');
      autoTxt.textContent = '允許系統每日排程自動更新所有外幣匯率（關閉後將保留您的手動匯率，不被排程覆蓋）';
      autoRow.appendChild(autoCb);
      autoRow.appendChild(autoTxt);
      form.appendChild(autoRow);

      const footer = document.createElement('div');
      footer.className = 'reb-modal-footer';
      const cancelBtn = document.createElement('button');
      cancelBtn.type = 'button';
      cancelBtn.className = 'btn btn-outline btn-sm';
      cancelBtn.textContent = '取消';
      cancelBtn.addEventListener('click', () => closeModal());
      const saveBtn = document.createElement('button');
      saveBtn.type = 'submit';
      saveBtn.className = 'btn btn-primary btn-sm';
      saveBtn.textContent = '儲存多幣別設定';
      footer.appendChild(cancelBtn);
      footer.appendChild(saveBtn);
      form.appendChild(footer);

      bindSubmit(form, async (e) => {
        e.preventDefault();
        try {
          const nextRates: Record<string, number> = { ...draftRates };
          for (const [code, inp] of rateInputs.entries()) {
            const val = Number(inp.value);
            if (!isValidFxRateForCurrency(code, val)) {
              const meta = CURRENCY_META[code as keyof typeof CURRENCY_META];
              throw new Error(`${code} 匯率超出合理範圍（須介於 ${meta.minTwdRate}～${meta.maxTwdRate}）`);
            }
            nextRates[code] = val;
          }
          const usdRate = nextRates.USD ?? s.usdTwdRate ?? 32.5;
          const enabledList = SUPPORTED_CURRENCY_CODES.filter((c) => c === 'TWD' || draftEnabled.has(c));
          await ctx.engine.saveMultiCurrencySettings({
            usdTwdRate: usdRate,
            fxRates: nextRates,
            enabledCurrencies: enabledList,
            autoFxEnabled: autoCb.checked,
          });
          closeModal();
          showToast(
            autoCb.checked
              ? `已更新多幣別設定（共 ${enabledList.length} 幣別，自動更新開啟）`
              : `已更新多幣別與手動匯率設定（共 ${enabledList.length} 幣別）`,
            'success'
          );
          ctx.scheduleSync();
        } catch (err) {
          showToast(err instanceof Error ? err.message : '匯率格式不正確', 'error');
        }
      });

      body.appendChild(form);
    });
  }

  el('maskBtn').addEventListener('click', () => {
    ctx.state.masked = !ctx.state.masked;
    localStorage.setItem('finance_masked', ctx.state.masked ? '1' : '0');
    updateSecurityButtons(ctx);
    ctx.renderAll();
    showToast(ctx.state.masked ? '已開啟金額隱私遮罩' : '已顯示實際金額');
  });

  el('securityBtn').addEventListener('click', () => openSecurityModal(ctx));
  el('lockNowBtn').addEventListener('click', () => openLockScreen(ctx, '已手動上鎖'));
  el('lockFaceIdBtn').addEventListener('click', () => void unlockLockScreenWithFaceId(ctx));
  el('lockUsePasswordBtn').addEventListener('click', () => {
    closeLockScreen(ctx);
    openAuthScreen(ctx, 'login', '請輸入主密碼驗證解鎖', () => {
      void ctx.engine.syncNow();
    });
  });

  // Modal backdrop close (mobile closes on tap; desktop shakes to prevent accidental data loss)
  el('closeModalBtn').addEventListener('click', closeModal);
  // v2.56.1: 觸控裝置可往下滑關閉彈窗（滑鼠點背景仍維持電腦版防誤觸）
  bindSwipeToDismiss(el('modalSheet'), {
    onDismiss: closeModal,
    isEnabled: () => el('modalBackdrop').classList.contains('open'),
  });
  el('modalBackdrop').addEventListener('click', (e) => {
    if ((e.target as HTMLElement).id !== 'modalBackdrop') return;
    if (isDesktopDevice()) {
      const sheet = el('modalSheet');
      sheet.classList.remove('shake');
      void sheet.offsetWidth;
      sheet.classList.add('shake');
      showToast('電腦版防誤觸：請點右上角「✕」關閉');
    } else {
      closeModal();
    }
  });

  // PIN keypad & desktop keyboard support
  el('pinPad').addEventListener('click', (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLElement>('.pin-key');
    if (btn?.dataset.k) void triggerPinKey(ctx, btn.dataset.k);
  });
  window.addEventListener('keydown', (e) => {
    if (!el('lockScreen').classList.contains('open')) return;
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key >= '0' && e.key <= '9') {
      e.preventDefault();
      void triggerPinKey(ctx, e.key);
    } else if (e.key === 'Backspace') {
      e.preventDefault();
      void triggerPinKey(ctx, 'del');
    } else if (e.key === 'Enter') {
      e.preventDefault();
      void triggerPinKey(ctx, 'go');
    }
  });

  // Tab 1 live savings strip toggle
  el('savingsStripToggle').addEventListener('click', () => {
    ctx.state.savingsExpanded = !ctx.state.savingsExpanded;
    renderLogTab(ctx);
  });

  // Tab 1 subtabs & ledger modes
  const switchLogSubtab = (sub: 'entry' | 'ledger') => {
    if (ctx.state.logSubtab !== sub) void flushLedgerDeletes(ctx);
    ctx.state.logSubtab = sub;
    document.querySelectorAll<HTMLButtonElement>('#logSubtabBar .seg-btn').forEach((b) => {
      b.classList.toggle('active', b.dataset.logSub === sub);
    });
    // v2.2.0: in the 簡潔版 the form lives in the 記一筆 sheet and is always shown there
    el('expenseForm').style.display = sub === 'entry' || getCurrentUiVariant() === 'simple' ? '' : 'none';
    el('ledgerPanel').style.display = sub === 'ledger' ? 'flex' : 'none';
  };
  document.querySelectorAll<HTMLButtonElement>('#logSubtabBar .seg-btn').forEach((btn) => {
    btn.addEventListener('click', () => switchLogSubtab(btn.dataset.logSub as 'entry' | 'ledger'));
  });

  document.querySelectorAll<HTMLButtonElement>('#ledgerModeToggle .mini-seg-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (btn.disabled) return;
      ctx.state.ledgerMode = btn.dataset.ledgerMode as 'list' | 'calendar';
      saveLedgerView(ctx.state.ledgerMode);
      renderLogTab(ctx);
    });
  });

  bindLedgerSearchEvents(ctx);
  bindLedgerUndo(ctx);
  bindAssetSections();
  bindQuickTemplatesAndAutocompleteEvents(ctx);

  document.getElementById('openSplitExpenseBtn')?.addEventListener('click', () => {
    openCreateSplitModal(ctx);
  });

  const shiftMonth = (delta: number) => {
    let y = ctx.state.selectedYear;
    let m = ctx.state.selectedMonth + delta;
    if (m < 1) { m = 12; y -= 1; }
    if (m > 12) { m = 1; y += 1; }
    ctx.state.selectedYear = y;
    ctx.state.selectedMonth = m;
    ctx.state.ledgerPage = 1;
    ctx.renderAll(); // 0ms 純本機切換！
  };
  el('ledgerPrevMonthBtn').addEventListener('click', () => shiftMonth(-1));
  el('ledgerNextMonthBtn').addEventListener('click', () => shiftMonth(1));
  el('homePrevMonthBtn').addEventListener('click', () => shiftMonth(-1));
  el('homeNextMonthBtn').addEventListener('click', () => shiftMonth(1));
  el('homeCurrentMonthBtn').addEventListener('click', () => {
    const today = getDatePartsInTimeZone(new Date());
    ctx.state.selectedYear = today.year;
    ctx.state.selectedMonth = today.month;
    ctx.state.ledgerPage = 1;
    ctx.renderAll();
  });
  el('prevMonthBtn').addEventListener('click', () => shiftMonth(-1));
  el('nextMonthBtn').addEventListener('click', () => shiftMonth(1));

  el('prevPageBtn').addEventListener('click', () => {
    if (ctx.state.ledgerPage > 1) { ctx.state.ledgerPage--; renderLogTab(ctx); }
  });
  el('nextPageBtn').addEventListener('click', () => {
    ctx.state.ledgerPage++; renderLogTab(ctx);
  });
  el('calQuickAddBtn').addEventListener('click', () => {
    if (ctx.state.selectedCalendarDay) {
      el<HTMLInputElement>('dateInput').value = ctx.state.selectedCalendarDay;
      updateSavingsPreview(ctx);
    }
    if (getCurrentUiVariant() === 'simple') ctx.openQuickAdd(false);
    else switchLogSubtab('entry');
    showToast(`已帶入日期 ${ctx.state.selectedCalendarDay}`);
  });

  // Expense form
  document.querySelectorAll<HTMLButtonElement>('#logTypeChips .chip-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('#logTypeChips .chip-btn').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      ctx.state.logType = btn.dataset.type || '日常花費';
      delete el('categoryChips').dataset.copiedCategory;
      document.querySelectorAll<HTMLButtonElement>('[data-copy-only]').forEach((button) => {
        button.hidden = button.dataset.type !== ctx.state.logType;
      });
      clearAutoCategoryRuleUi(ctx);
      renderLogCategories(ctx);
      renderSinkingLinkField(ctx);
      updateSavingsPreview(ctx);
      const show = RECURRING_ELIGIBLE_LOG.includes(ctx.state.logType);
      el('recurringToggleBox').style.display = show ? 'flex' : 'none';
      if (!show) el<HTMLInputElement>('makeRecurringCheckbox').checked = false;
    });
  });

  el('openCategoryRulesBtn').addEventListener('click', () => openCategoryRulesModal(ctx));
  el('ledgerEinvoiceImportBtn').addEventListener('click', () => openEinvoiceImportModal(ctx));

  document.querySelectorAll<HTMLButtonElement>('.curr-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.curr-btn').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      ctx.state.logCurrency = btn.dataset.curr || 'TWD';
      updateFxPreview(ctx);
    });
  });

  document.querySelectorAll<HTMLButtonElement>('[data-add]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const inp = el<HTMLInputElement>('amountInput');
      inp.value = String((parseFloat(inp.value) || 0) + parseFloat(btn.dataset.add || '0'));
      updateFxPreview(ctx);
    });
  });
  el('amountInput').addEventListener('input', () => updateFxPreview(ctx));
  el<HTMLSelectElement>('logSinkingSelect').addEventListener('change', () => {
    el<HTMLSelectElement>('logSinkingSelect').dataset.touched = '1';
    renderSinkingLinkField(ctx);
  });
  el('itemNameInput').addEventListener('input', () => renderSinkingLinkField(ctx));
  el('noteInput').addEventListener('blur', () => applyAutoCategoryRuleToForm(ctx));
  el('dateInput').addEventListener('change', () => updateSavingsPreview(ctx));

  bindSubmit(el('expenseForm'), async (e) => {
    e.preventDefault();
    const amount = parseFloat(el<HTMLInputElement>('amountInput').value);
    const date = el<HTMLInputElement>('dateInput').value;
    if (!date || Number.isNaN(amount) || amount <= 0) {
      showToast('請確認日期與大於 0 的金額', 'error');
      return;
    }
    try {
      const makeRecurring = el<HTMLInputElement>('makeRecurringCheckbox').checked;
      const linkedAccountId = ctx.state.logLinkedAccountId;
      const warranty = readManualWarranty(ctx);
      const engine = ctx.engine;
      const created = await engine.addCashFlow({
        date,
        type: ctx.state.logType,
        category: ctx.state.logCategory,
        itemName: el<HTMLInputElement>('itemNameInput').value.trim() || ctx.state.logCategory,
        amount,
        currency: ctx.state.logCurrency,
        note: el<HTMLInputElement>('noteInput').value.trim(),
        // v2.5.0: 稅金與大額 → which 攤提 it belongs to (dropped for other types by the validation)
        sinkingItemId:
          el('logSinkingField').style.display !== 'none' ? el<HTMLSelectElement>('logSinkingSelect').value || null : null,
        linkedAccountId,
        ledgerId: ctx.state.activeLedgerId,
        makeRecurring,
      });
      clearManualWarranty();
      const memoWarning = await saveWarrantyMemo(engine, created, warranty);
      el<HTMLInputElement>('amountInput').value = '';
      el<HTMLInputElement>('itemNameInput').value = '';
      el<HTMLInputElement>('noteInput').value = '';
      clearAutoCategoryRuleUi(ctx);
      delete el<HTMLSelectElement>('logSinkingSelect').dataset.touched;
      renderSinkingLinkField(ctx);
      el<HTMLInputElement>('makeRecurringCheckbox').checked = false;
      closeAutocompleteDropdown();
      updateFxPreview(ctx);

      let savingsSuffix = '';
      if (linkedAccountId) {
        const snap = ctx.engine.getSnapshot();
        const sav = computeAllSavingsSummary(
          snap.assetItems,
          snap.cashflowLogs,
          snap.savingsAdjustments || [],
          snap.settings,
          ctx.state.activeLedgerId
        );
        const acc = sav.accounts.find((a) => a.account.id === linkedAccountId);
        if (acc) {
          savingsSuffix = `｜${acc.account.itemName} 剩 ${fmtMoney(acc.currentBalanceTwd, ctx.state.masked)}`;
        } else {
          const cc = computeAllCreditCardsSummary(
            snap.assetItems,
            snap.cashflowLogs,
            snap.savingsAdjustments || [],
            snap.installmentPlans || [],
            snap.settings,
            ctx.state.activeLedgerId
          );
          const cardSum = cc.cards.find((c) => c.card.id === linkedAccountId);
          if (cardSum) {
            savingsSuffix = `｜💳 ${cardSum.card.itemName} 未繳 ${fmtMoney(cardSum.currentBalanceTwd, ctx.state.masked)}`;
          }
        }
      }

      showToast(
        `已記帳：${created.itemName} (${fmtMoney(created.twdAmount, ctx.state.masked)})${savingsSuffix}${makeRecurring ? ' + 已加入每月固定' : ''}${memoWarning ? `。${memoWarning}` : ''}`,
        memoWarning ? 'error' : 'success'
      );
      el('expenseForm').dispatchEvent(new CustomEvent('finance:entry-saved'));
      petOnEntrySaved(created.type);
      ctx.scheduleSync();
    } catch (err) {
      showToast(err instanceof Error ? err.message : '寫入失敗', 'error');
    }
  });

  // Tab 2 Overview events
  el('overviewHelpBtn').addEventListener('click', () => openHelpGuideModal('savings'));

  document.querySelectorAll<HTMLButtonElement>('[data-period]').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('[data-period]').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      ctx.state.overviewPeriod = btn.dataset.period as 'monthly' | 'yearly';
      overviewModule.current()?.renderOverviewTab(ctx);
    });
  });

  document.querySelectorAll<HTMLButtonElement>('#chartMetricPills .chip-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('#chartMetricPills .chip-btn').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      ctx.state.chartMetric = btn.dataset.metric as AppUiState['chartMetric'];
      overviewModule.current()?.renderTrendChart(ctx);
    });
  });

  bindBudgetScopeForm(ctx);
  bindSubmit(el('budgetForm'), async (e) => {
    e.preventDefault();
    try {
      await ctx.engine.saveBudgetSettings(
        parseFloat(el<HTMLInputElement>('budgetInput').value),
        parseInt(el<HTMLInputElement>('emergencyInput').value, 10),
        readBudgetScopeForm()
      );
      showToast('已更新預算與預備金參數', 'success');
      ctx.scheduleSync();
    } catch (err) {
      showToast(err instanceof Error ? err.message : '儲存失敗', 'error');
    }
  });

  // Tab 5 Tools subtab events (固定收支 / 大額攤提 / 水電分攤 / 現金分配)
  document.querySelectorAll<HTMLButtonElement>('#toolsSubtabBar [data-tools-sub]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const sub = btn.dataset.toolsSub as AppUiState['toolsSubtab'];
      if (ctx.state.reorderSection) cancelReorder(ctx);
      ctx.state.toolsSubtab = sub;
      document.querySelectorAll('#toolsSubtabBar [data-tools-sub]').forEach((b) => b.classList.toggle('active', b === btn));
      el('subtab-recurring').style.display = sub === 'recurring' ? 'flex' : 'none';
      el('subtab-sinking').style.display = sub === 'sinking' ? 'flex' : 'none';
      el('subtab-utility').style.display = sub === 'utility' ? 'flex' : 'none';
      el('subtab-cashsplit').style.display = sub === 'cashsplit' ? 'flex' : 'none';
      el('subtab-memo').style.display = sub === 'memo' ? 'flex' : 'none';
      // v2.62.0: 簡潔版隱藏切換列，標題改成目前的工具名稱（§3.3）
      el('toolsSubheadTitle').textContent = TOOLS_SUBHEAD_TITLES[sub] || '工具';
      renderToolsSubtab(ctx);
    });
  });

  document.querySelectorAll<HTMLButtonElement>('#recurringFilterPills .chip-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (ctx.state.reorderSection === 'recurring') cancelReorder(ctx, true);
      document.querySelectorAll('#recurringFilterPills .chip-btn').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      ctx.state.recurringFilter = btn.dataset.filter as AppUiState['recurringFilter'];
      configModule.current()?.renderConfigTab(ctx);
    });
  });

  el('addRecurringBtn').addEventListener('click', () => configModule.current()?.openRecurringModal(ctx, null));
  el('addSinkingBtn').addEventListener('click', () => configModule.current()?.openSinkingModal(ctx, null));
  el('reorderRecurringBtn').addEventListener('click', () => {
    startReorder(
      ctx,
      'recurring',
      (configModule.current()?.getFilteredRecurringItems(ctx) || []).map((i) => i.id)
    );
  });
  el('reorderSinkingBtn').addEventListener('click', () => {
    startReorder(
      ctx,
      'sinking',
      (configModule.current()?.getActiveSinkingItems(ctx) || []).map((i) => i.id)
    );
  });

  el('runRecurringBtn').addEventListener('click', async () => {
    const ym = `${ctx.state.selectedYear}-${String(ctx.state.selectedMonth).padStart(2, '0')}`;
    if (!confirm(`確定執行 ${ym} 的常態收支自動入帳？（已存在項目自動略過）`)) return;
    setLoading(true);
    try {
      await ctx.engine.syncNow();
      const res = await fetch('/api/automation/recurring', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ year: ctx.state.selectedYear, month: ctx.state.selectedMonth }),
      });
      const json = (await res.json()) as { insertedCount?: number; skippedCount?: number; error?: string };
      if (!res.ok) throw new Error(json.error || '入帳失敗');
      await ctx.engine.syncNow();
      showToast(`${ym} 入帳完成：新增 ${json.insertedCount} 筆，略過 ${json.skippedCount} 筆`, 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : '請於連線狀態下執行', 'error');
    } finally {
      setLoading(false);
    }
  });

  // v2.3.0: one refresh at a time; `silent` is the automatic refresh when the 持股 tab opens with stale quotes
  // (no loading overlay and no toast unless something was updated)
  let marketRefreshing = false;
  const setHeroRefreshState = (busy: boolean) => {
    const btn = el<HTMLButtonElement>('stocksHeroRefreshBtn');
    btn.disabled = busy;
    btn.classList.toggle('spinning', busy);
    el('stocksHeroRefreshLabel').textContent = busy ? '更新中…' : '更新報價';
  };
  const refreshMarketAction = async (opts: { silent?: boolean } = {}): Promise<{ ok: boolean; message?: string }> => {
    if (marketRefreshing) return { ok: false, message: '報價正在更新中' };
    marketRefreshing = true;
    if (!opts.silent) setLoading(true);
    setHeroRefreshState(true);
    try {
      const headers: Record<string, string> = {};
      if (ctx.state.currentUser?.id) headers['x-expected-user'] = ctx.state.currentUser.id;
      const res = await fetch('/api/market/refresh', {
        method: 'POST',
        credentials: 'same-origin',
        headers,
      });
      const json = (await res.json()) as {
        usdTwdRate?: number;
        updatedTickers?: unknown[];
        failedTickers?: string[];
        error?: string;
      };
      if (!res.ok) throw new Error(json.error || '行情更新失敗');
      await ctx.engine.syncNow();
      const updatedCount = json.updatedTickers?.length || 0;
      const failed = Array.isArray(json.failedTickers) ? json.failedTickers : [];
      if (opts.silent) {
        if (updatedCount > 0) showToast(`已自動更新 ${updatedCount} 檔報價`, 'success');
      } else if (failed.length > 0) {
        showToast(
          `匯率 ${json.usdTwdRate}｜已更新 ${updatedCount} 檔（未取得：${failed.join('、')}）`,
          updatedCount > 0 ? 'success' : 'error'
        );
      } else {
        showToast(`匯率 ${json.usdTwdRate}｜已更新 ${updatedCount} 檔台美股價`, 'success');
      }
      return { ok: updatedCount > 0 || failed.length === 0 };
    } catch (err) {
      const message = err instanceof Error ? err.message : '行情更新需要網路連線';
      if (!opts.silent) showToast(message, 'error');
      return { ok: false, message };
    } finally {
      marketRefreshing = false;
      setHeroRefreshState(false);
      if (!opts.silent) setLoading(false);
    }
  };
  maybeAutoRefreshQuotes = () => {
    if (!ctx.state.authenticated) return;
    const snap = ctx.engine.getSnapshot();
    const portfolio = computeStockPortfolioSummary(snap.assetItems, snap.stockTransactions || [], snap.settings);
    const nowMs = Date.now();
    const due = shouldAutoRefreshQuotes({
      nowMs,
      latestQuoteIso: portfolio.latestPriceUpdatedAt,
      lastAttemptMs: readLastAutoRefresh(localStorage),
      hasPositions: portfolio.positions.length > 0,
      online: navigator.onLine,
    });
    if (!due) return;
    writeLastAutoRefresh(localStorage, nowMs);
    void refreshMarketAction({ silent: true });
  };
  el('stocksHeroRefreshBtn').addEventListener('click', () => void refreshMarketAction());

  // v2.14.0: 小平安的快捷選單用的動作
  setPetActions({
    add: () => ctx.openQuickAdd(),
    ai: () => openAiQuickEntry(ctx, 'text'),
    photo: () => openAiQuickEntry(ctx, 'photo'),
    ask: () => openAiAsk(ctx),
    afford: () => openAffordability(ctx),
    aiReady: isAiQuickEntryReady,
    aiLine: (info) => aiPetLine(ctx, info),
    sync: async () => {
      const res = await ctx.engine.syncNow();
      if (res.ok) showToast('已同步最新資料', 'success');
      else if (!res.authRequired) showToast(res.error || '同步失敗', 'error');
      return { ok: res.ok, message: res.error };
    },
    stocks: () => refreshMarketAction(),
    budget: () => {
      const simple = getCurrentUiVariant() === 'simple';
      ctx.navigateToTab(simple ? 'home' : 'log');
      if (!simple) document.getElementById('logBudgetCard')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    },
    mask: () => el('maskBtn').click(),
    hasStocks: () => {
      const snap = ctx.engine.getSnapshot();
      return computeStockPortfolioSummary(snap.assetItems, snap.stockTransactions || [], snap.settings).positions.length > 0;
    },
  });

  // Tab 3 Assets events
  document.querySelectorAll<HTMLButtonElement>('#allocModeToggle .mini-seg-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      ctx.state.allocMode = btn.dataset.allocMode as 'both' | 'pct' | 'amt';
      localStorage.setItem('finance_alloc_mode', ctx.state.allocMode);
      assetsModule.current()?.renderAssetsTab(ctx);
    });
  });

  el('addSavingsBtn').addEventListener('click', () => openSavingsAccountModal(ctx, null));
  el('addAssetBtn').addEventListener('click', () => assetsModule.current()?.openAssetModal(ctx, null));
  el('transferAccountBtn').addEventListener('click', () => openAccountTransferModal(ctx));
  el('refreshMarketBtn').addEventListener('click', () => void refreshMarketAction());
  el('reorderSavingsBtn').addEventListener('click', () => {
    startReorder(ctx, 'assets_savings', assetsModule.current()?.getAssetSectionIds(ctx, 'assets_savings') || []);
  });
  el('reorderAutoAssetsBtn').addEventListener('click', () => {
    startReorder(ctx, 'assets_auto', assetsModule.current()?.getAssetSectionIds(ctx, 'assets_auto') || []);
  });
  el('reorderManualAssetsBtn').addEventListener('click', () => {
    startReorder(ctx, 'assets_manual', assetsModule.current()?.getAssetSectionIds(ctx, 'assets_manual') || []);
  });

  el('runSnapshotBtn').addEventListener('click', async () => {
    if (!confirm('確定將目前的資產負債（含各帳戶與持股明細）寫入本月快照？本月已有的快照會被覆蓋。')) return;
    setLoading(true);
    try {
      await ctx.engine.syncNow();
      const res = await fetch('/api/automation/snapshot', { method: 'POST', credentials: 'same-origin' });
      const json = (await res.json()) as { yearMonth?: string; netWorth?: number; error?: string };
      if (!res.ok) throw new Error(json.error || '快照失敗');
      await ctx.engine.syncNow();
      showToast(`${json.yearMonth} 淨資產快照完成：NT$ ${(json.netWorth || 0).toLocaleString()}`, 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : '建立快照需要網路連線', 'error');
    } finally {
      setLoading(false);
    }
  });

  // Tab 4 Stocks events
  document.querySelectorAll<HTMLButtonElement>('#stockViewModeToggle .mini-seg-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      ctx.state.stockPriceViewMode = btn.dataset.stockView === 'total' ? 'total' : 'unit';
      localStorage.setItem('finance_stock_view_mode', ctx.state.stockPriceViewMode);
      stocksModule.current()?.renderStocksTab(ctx);
    });
  });
  document.querySelectorAll<HTMLButtonElement>('#stocksSubtabBar [data-stocks-sub]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const nextSub = btn.dataset.stocksSub === 'watchlist' ? 'watchlist' : 'holdings';
      if (ctx.state.reorderSection === 'stocks' || ctx.state.reorderSection === 'watchlist') {
        cancelReorder(ctx, true);
      }
      ctx.state.stocksSubtab = nextSub;
      stocksModule.current()?.renderStocksTab(ctx);
    });
  });
  document.querySelectorAll<HTMLButtonElement>('#stockCardModeToggle .mini-seg-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      ctx.state.stockCardDisplayMode = btn.dataset.cardMode === 'flip' ? 'flip' : 'list';
      localStorage.setItem('finance_stock_card_mode', ctx.state.stockCardDisplayMode);
      stocksModule.current()?.renderStocksTab(ctx);
    });
  });
  el('addStockBtn').addEventListener('click', () => {
    if (ctx.state.stocksSubtab === 'watchlist') {
      stocksModule.current()?.openWatchlistModal(ctx, null);
    } else {
      stocksModule.current()?.openStockBaselineModal(ctx, null);
    }
  });
  el('stocksRefreshMarketBtn').addEventListener('click', () => void refreshMarketAction());
  el('reorderStocksBtn').addEventListener('click', () => {
    if (ctx.state.stocksSubtab === 'watchlist') {
      startReorder(ctx, 'watchlist', stocksModule.current()?.getOrderedWatchlistIds(ctx) || []);
    } else {
      startReorder(ctx, 'stocks', stocksModule.current()?.getOrderedStockIds(ctx) || []);
    }
  });

  // Global non-disruptive floating mini calculator
  initFloatingCalculator();

  // v2.12.0: 小平安
  initPet(ctx);
  initAiQuickEntry(ctx);
  initAiHomeEntry(ctx);
  bindStockScreenshotEntry(ctx);
  bindMonthlyWrappedEntries(ctx);
  bindYearlyWrappedEntries(ctx);
  document.getElementById('openCardPickerBtn')?.addEventListener('click', () => openCardPickerModal(ctx));
  document.getElementById('openDividendTaxBtn')?.addEventListener('click', () => openDividendTaxModal(ctx));
  document.getElementById('openInsuranceBtn')?.addEventListener('click', () => openInsuranceModal(ctx));
  bindMonthCloseEntries(ctx);
  for (const fieldId of ['amountInput', 'itemNameInput', 'noteInput', 'dateInput']) {
    document.getElementById(fieldId)?.addEventListener('input', () => renderCardRecommendBar(ctx));
  }
  bindAffordabilityEntries(ctx);
  initAiAsk(ctx);
  initAiMeterPhoto(ctx);

  // iOS PWA Auto-Sync on reconnect / return to foreground + Idle Auto-Lock
  const checkIdle = () => {
    if (ctx.state.idleMinutes <= 0) return;
    if (el('lockScreen').classList.contains('open')) return;
    if (Date.now() - ctx.state.lastActivityAt < ctx.state.idleMinutes * 60 * 1000) return;

    el('calcBackdrop').classList.remove('open');
    el('calcFabBtn').classList.remove('is-open');
    closeModal();
    if (isAnyLockEnabled(ctx)) {
      openLockScreen(ctx, `閒置超過 ${ctx.state.idleMinutes} 分鐘，已自動鎖定`);
    } else if (!ctx.state.masked) {
      ctx.state.masked = true;
      updateSecurityButtons(ctx);
      ctx.renderAll();
    }
  };

  // v2.56.1: 只在「已解鎖、未開啟登入畫面」時記錄操作時間，供冷啟動寬限判斷
  const isUnlockedForeground = () =>
    !el('lockScreen').classList.contains('open') && !el('authScreen').classList.contains('open');
  let lastPersistedActivityAt = 0;
  const persistUnlockedActivity = (force = false) => {
    if (!isUnlockedForeground()) return;
    const at = ctx.state.lastActivityAt;
    if (!force && at - lastPersistedActivityAt < UNLOCKED_ACTIVITY_WRITE_THROTTLE_MS) return;
    lastPersistedActivityAt = at;
    writeUnlockedActivity(ctx.state.currentUser?.id || getRememberedAccount()?.id, at);
  };
  const touchActivity = () => {
    ctx.state.lastActivityAt = Date.now();
    persistUnlockedActivity();
  };
  ['pointerdown', 'keydown', 'touchstart'].forEach((evt) => {
    window.addEventListener(evt, touchActivity, { passive: true });
  });

  window.addEventListener('online', () => {
    showToast('網路已恢復，正在背景同步...', 'success');
    void ctx.engine.syncNow();
    // §3.6: Background PIN version confirmation on reconnect (throttled to 60 s per tab)
    void refreshPinStatus(ctx);
  });
  window.addEventListener('offline', () => {
    renderSyncPill({
      ...ctx.engine.getStatus(),
      state: 'offline',
    });
  });
  window.addEventListener('pagehide', () => persistUnlockedActivity(true));
  let hiddenAt = 0;
  document.addEventListener('visibilitychange', () => {
    // M11: when the app goes to the background, conceal it at once (the OS app-switcher snapshot must not show
    // balances) but only lock if it stays away for a while — a quick switch to copy an OTP or a file picker
    // must not discard the open form or force an unlock.
    if (document.visibilityState === 'hidden') {
      persistUnlockedActivity(true);
      if (isAnyLockEnabled(ctx)) {
        hiddenAt = Date.now();
        document.body.classList.add('app-backgrounded');
      }
      return;
    }
    if (document.visibilityState === 'visible') {
      const awayMs = hiddenAt ? Date.now() - hiddenAt : 0;
      hiddenAt = 0;
      document.body.classList.remove('app-backgrounded');
      // v2.56.1: 有設定閒置分鐘數時，背景時間視同閒置，由下方 checkIdle 依最後操作時間判斷；
      // 閒置保護設為「關閉」時，仍保留背景超過 30 秒即鎖定
      if (
        ctx.state.idleMinutes <= 0 &&
        awayMs > BACKGROUND_LOCK_GRACE_MS &&
        isAnyLockEnabled(ctx) &&
        !el('lockScreen').classList.contains('open') &&
        !el('authScreen').classList.contains('open')
      ) {
        openLockScreen(ctx, '已自動鎖定');
      }
      checkIdle();
      if (navigator.onLine) {
        void ctx.engine.syncNow();
        // §3.6: Background PIN version confirmation when returning to foreground (throttled to 60 s per tab)
        void refreshPinStatus(ctx);
      }
    }
  });
  window.setInterval(checkIdle, 15000);
}

void bootstrap();
