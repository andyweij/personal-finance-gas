import type { AuthUser, CachedPasskeyDto, PnlColorScheme, RebalanceTargetKind } from '../../../shared/types';
import type { RebalanceMode } from '../../../shared/analytics';
import type { LedgerDatePreset } from '../../../shared/ledgerSearch';
import type { SyncEngine } from '../sync/syncEngine';
import type { LocalMeta } from '../db/localDb';

export interface LedgerSearchUiState {
  query: string;
  datePreset: LedgerDatePreset;
  dateFrom: string;
  dateTo: string;
  types: string[];
  category: string;
  linkedAccountId: string;
  minAmount: string;
  maxAmount: string;
  ids: string[];
  scopeMode: 'active' | 'net_worth' | 'all';
  filtersExpanded: boolean;
}

export function createDefaultLedgerSearchState(): LedgerSearchUiState {
  return {
    query: '',
    datePreset: 'month',
    dateFrom: '',
    dateTo: '',
    types: [],
    category: '',
    linkedAccountId: '',
    minAmount: '',
    maxAmount: '',
    ids: [],
    scopeMode: 'active',
    filtersExpanded: false,
  };
}

export type StockChartType = 'donut' | 'pie' | 'hbar' | 'treemap';
export type StockChartDimension = 'value' | 'category' | 'cost' | 'market';
export type StockCardDisplayMode = 'list' | 'flip';
export type ReorderSectionKey =
  | 'stocks'
  | 'watchlist'
  | 'recurring'
  | 'sinking'
  | 'assets_savings'
  /** v2.64.0（Pkg M3）：現金與活存頁的連動活存排序（只列可編輯帳戶） */
  | 'accounts_savings'
  | 'assets_auto'
  | 'assets_manual';

export interface AppUiState {
  masked: boolean;
  /** v2.2.0: 'home' and 'more' exist only in the 簡潔版 */
  activeTab: 'home' | 'log' | 'overview' | 'assets' | 'stocks' | 'tools' | 'more' | 'accounts';
  /** v2.35.0: 現金與活存頁目前打開的帳戶（null = 帳戶列表） */
  accountsSelectedId: string | null;
  /** v2.35.0: 帳戶明細的往來紀錄月份 YYYY-MM（null = 本月） */
  accountsMonth: string | null;
  logSubtab: 'entry' | 'ledger';
  ledgerMode: 'list' | 'calendar';
  ledgerPage: number;
  pageSize: number;
  selectedCalendarDay: string;
  ledgerSearch: LedgerSearchUiState;
  overviewPeriod: 'monthly' | 'yearly';
  overviewExpandedGroups: string[];
  chartMetric: 'netCashFlow' | 'investment' | 'totalSavings' | 'daily' | 'income';
  toolsSubtab: 'recurring' | 'sinking' | 'utility' | 'cashsplit' | 'memo';
  recurringFilter: 'all' | 'income' | 'invest' | 'fixed' | 'sub';
  allocMode: 'both' | 'pct' | 'amt';
  allocHighlight: string | null;
  networthChartMode: 'line' | 'area';
  networthChartRange: '12m' | 'all';
  networthChartSelectedYm: string | null;
  /** v2.11.0: 自訂淨資產統計的勾選面板是否展開 */
  networthCustomEditorOpen: boolean;
  stocksSubtab: 'holdings' | 'watchlist';
  dividendCalendarYear: number;
  dividendCalendarSelectedMonth: number | null;
  rebalanceKind: RebalanceTargetKind;
  rebalanceMode: RebalanceMode;
  rebalanceContribution: string;
  rebalanceExcludeUntargeted: boolean;
  stockPriceViewMode: 'unit' | 'total';
  stockCardDisplayMode: StockCardDisplayMode;
  flippedStockIds: string[];
  stockChartType: StockChartType;
  stockChartDimension: StockChartDimension;
  stockChartHighlight: string | null;
  pnlColorScheme: PnlColorScheme;
  reorderSection: ReorderSectionKey | null;
  reorderDraftIds: string[];
  selectedYear: number;
  selectedMonth: number;
  activeLedgerId: string;
  assetsLedgerScope: string;
  overviewLedgerScope: string;
  recurringLedgerScope: string;
  logType: string;
  logCurrency: string;
  logCategory: string;
  logCategoryTouched: boolean;
  logLinkedAccountId: string | null;
  logLinkedAccountTouched: boolean;
  savingsExpanded: boolean;
  idleMinutes: number;
  lastActivityAt: number;
  pinEnabled: boolean;
  pinId: string | null;
  hasLocalPin: boolean;
  offlinePinEnabled: boolean;
  biometricLockEnabled: boolean;
  passkeys: CachedPasskeyDto[];
  passkeyCount: number;
  authenticated: boolean;
  initialized: boolean;
  currentUser: AuthUser | null;
}

export interface UiContext {
  state: AppUiState;
  engine: SyncEngine;
  renderAll: () => void;
  scheduleSync: () => void;
  navigateToTab: (tab: AppUiState['activeTab']) => void;
  switchAccountDb: (user: AuthUser) => Promise<void>;
  applyUtilityTabVisibility: () => void;
  applyPnlColorScheme: (scheme: PnlColorScheme) => void;
  /** v2.2.0: switch between the 簡潔版 and 經典版 on this device */
  setUiVariant: (variant: 'classic' | 'simple') => void;
  /** v2.2.0: open the 記一筆 sheet (簡潔版); in the 經典版 it goes to the entry form */
  openQuickAdd: (refreshAi?: boolean) => void;
}


/**
 * M9 (v1.8.12) / Pkg H1 (v2.53.0): the lock-screen settings live in the engine's stored meta (shared by all tabs).
 * Copy them into the UI state whenever the engine reloads, so a PIN / Face ID change made in another tab is used here too.
 * UI state never holds the verifier hash itself — only pinId, hasLocalPin, and offlinePinEnabled.
 */
export function applyAuthMetaToState(
  state: AppUiState,
  meta: Pick<
    LocalMeta,
    'pinEnabled' | 'pinId' | 'pinLocal' | 'offlinePinEnabled' | 'biometricLockEnabled' | 'passkeys'
  >
): void {
  state.pinEnabled = Boolean(meta.pinEnabled);
  state.pinId = meta.pinId ?? null;
  state.offlinePinEnabled = meta.offlinePinEnabled !== false;
  state.hasLocalPin = Boolean(
    meta.pinLocal &&
      state.offlinePinEnabled &&
      state.pinId &&
      meta.pinLocal.pinId === state.pinId
  );
  state.biometricLockEnabled = Boolean(meta.biometricLockEnabled);
  state.passkeys = meta.passkeys || [];
  state.passkeyCount = state.passkeys.length;
}
