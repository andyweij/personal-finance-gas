/**
 * v2.2.1: 功能入口清單 —— 每個功能在「經典版」與「簡潔版」各從哪裡進去。
 *
 * 新增功能時：
 *   1. 功能本體（邏輯、區塊、彈窗）只寫一份，兩個版本共用。
 *   2. 在這份清單加一筆，寫明經典版與簡潔版的入口。
 *      - 簡潔版入口是「更多」的一列時，moreTab.ts 的 MORE_ACTIONS 必須補上處理（TypeScript 會擋）。
 *   3. tests/feature-entries.test.ts 會對照 index.html 檢查兩邊的入口都存在；
 *      tests/e2e/ui-variants.e2e.mjs 會在兩個版本實際點過一次。
 *
 * 這個檔案只放資料（不 import 任何畫面模組），測試可以直接讀。
 */
import type { AppUiState } from './state';

type AppTab = AppUiState['activeTab'];

/** 經典版入口：`elementId` 是功能所在的元素；有 `tab` 時該元素必須在那個分頁裡，沒有則是全域元素（頂列、浮動按鈕） */
export interface ClassicEntry {
  tab?: AppTab;
  elementId: string;
}

/** 「更多」列點下去的結果，供端到端測試驗證 */
export type MoreOutcome = { kind: 'tab'; tab: AppTab; elementId?: string } | { kind: 'modal' } | { kind: 'calculator' };

/**
 * v2.62.0（Pkg M1）：「更多」依使用頻率分成 4 組（docs/SDD_simple_ui_declutter.md §3.2）。
 * 分組與組內順序以 MORE_LAYOUT 為準，不受 FEATURE_ENTRIES 的宣告先後影響。
 */
export type MoreGroup = 'frequent' | 'monthly' | 'account' | 'low_freq';

export const MORE_GROUP_TITLES: Record<MoreGroup, string> = {
  frequent: '常用工具',
  monthly: '每月帳務與預算',
  account: '帳本與系統設定',
  low_freq: '年度與進階工具',
};

export const MORE_GROUP_ORDER: readonly MoreGroup[] = ['frequent', 'monthly', 'account', 'low_freq'];

/** 預設收合的分組（`<details>`，展開與否記在這台裝置） */
export const MORE_FOLDED_GROUPS: ReadonlySet<MoreGroup> = new Set<MoreGroup>(['low_freq']);

export type SimpleEntry =
  /** 簡潔版底部導覽的分頁 */
  | { kind: 'nav'; tab: AppTab }
  /** ＋記一筆面板 */
  | { kind: 'quickadd' }
  /** 簡潔版某一頁上的按鈕或連結（`elementId` 必須在 `tab` 分頁裡） */
  | { kind: 'element'; tab: AppTab; elementId: string }
  /** 「更多」頁的一列 */
  | {
      kind: 'more';
      group: MoreGroup;
      color: string;
      /** 24×24 stroke 圖示的 SVG 內容 */
      icon: string;
      /** 列右側的提示文字元素 id（moreTab.ts 填入內容） */
      hintId?: string;
      outcome: MoreOutcome;
    };

export interface FeatureEntry {
  id: string;
  label: string;
  classic: ClassicEntry;
  simple: SimpleEntry;
}

export const FEATURE_ENTRIES = [
  {
    id: 'affordability',
    label: '買前問問',
    classic: { tab: 'log', elementId: 'entryAffordabilityBtn' },
    simple: { kind: 'element', tab: 'home', elementId: 'homeAffordabilityBtn' },
  },
  {
    id: 'budget_summary',
    label: '本月預算與收支',
    classic: { tab: 'log', elementId: 'logBudgetCard' },
    simple: { kind: 'nav', tab: 'home' },
  },
  {
    id: 'ledger',
    label: '流水帳明細',
    classic: { tab: 'log', elementId: 'ledgerPanel' },
    simple: { kind: 'nav', tab: 'log' },
  },
  {
    id: 'ledger_calendar',
    label: '流水帳月曆',
    classic: { tab: 'log', elementId: 'ledgerModeToggle' },
    simple: { kind: 'element', tab: 'log', elementId: 'ledgerModeToggle' },
  },
  {
    id: 'ledger_month',
    label: '切換月份',
    classic: { tab: 'log', elementId: 'ledgerMonthNavControls' },
    simple: { kind: 'element', tab: 'home', elementId: 'homeMonthNav' },
  },
  {
    id: 'expense_categories',
    label: '消費分類篩選',
    classic: { tab: 'log', elementId: 'ledgerCategoryFilterSelect' },
    simple: { kind: 'element', tab: 'home', elementId: 'homeExpenseCategories' },
  },
  {
    id: 'entry',
    label: '記一筆',
    classic: { tab: 'log', elementId: 'expenseForm' },
    simple: { kind: 'quickadd' },
  },
  {
    id: 'overview',
    label: '年度趨勢與大項統計',
    classic: { tab: 'overview', elementId: 'overviewKpis' },
    simple: { kind: 'element', tab: 'home', elementId: 'homeOverviewLink' },
  },
  {
    id: 'insights',
    label: '異常與漲價留意',
    classic: { tab: 'overview', elementId: 'overviewInsightsCard' },
    simple: { kind: 'element', tab: 'home', elementId: 'homeInsightsCard' },
  },
  {
    id: 'monthly_wrapped',
    label: '月度回顧卡',
    classic: { tab: 'overview', elementId: 'overviewMonthlyWrappedBtn' },
    simple: {
      kind: 'more',
      group: 'low_freq',
      color: '#26765e',
      icon: '<rect x="3" y="4" width="18" height="16" rx="3"/><circle cx="9" cy="9" r="1.5"/><path d="m4 17 5-4 3 3 4-5 4 5"/>',
      outcome: { kind: 'modal' },
    },
  },
  {
    id: 'yearly_wrapped',
    label: '年度回顧長圖',
    classic: { tab: 'overview', elementId: 'overviewYearlyWrappedBtn' },
    simple: {
      kind: 'more',
      group: 'low_freq',
      color: '#1b6b58',
      icon: '<rect x="4" y="2" width="16" height="20" rx="3"/><path d="M8 7h8M8 12h5M8 17h8"/>',
      outcome: { kind: 'modal' },
    },
  },
  {
    id: 'projects',
    label: '專案與旅遊標籤',
    classic: { tab: 'overview', elementId: 'overviewProjectsCard' },
    simple: {
      kind: 'more',
      group: 'monthly',
      color: '#0D9488',
      icon: '<path d="M20.59 13.41l-7.17 7.17a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82z"/><line x1="7" y1="7" x2="7.01" y2="7"/>',
      hintId: 'moreProjectsHint',
      outcome: { kind: 'modal' },
    },
  },
  {
    id: 'card_picker',
    label: '刷卡選卡小幫手',
    classic: { tab: 'assets', elementId: 'openCardPickerBtn' },
    simple: {
      kind: 'more',
      group: 'frequent',
      color: '#7C3AED',
      icon: '<rect x="2" y="5" width="20" height="14" rx="2"/><line x1="2" y1="10" x2="22" y2="10"/><path d="M7 15h4"/>',
      outcome: { kind: 'modal' },
    },
  },
  {
    id: 'category_rules',
    label: '自動分類規則',
    classic: { tab: 'log', elementId: 'openCategoryRulesBtn' },
    simple: {
      kind: 'more',
      group: 'account',
      color: '#D97706',
      icon: '<path d="M4 6h16M4 12h10M4 18h6"/><path d="m16 14 2 2 4-4"/>',
      hintId: 'moreCategoryRulesHint',
      outcome: { kind: 'modal' },
    },
  },
  {
    id: 'dividend_tax',
    label: '股利稅務試算',
    classic: { tab: 'stocks', elementId: 'openDividendTaxBtn' },
    simple: {
      kind: 'more',
      group: 'low_freq',
      color: '#0F766E',
      icon: '<path d="M12 2v20M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6"/>',
      outcome: { kind: 'modal' },
    },
  },
  {
    id: 'insurance',
    label: '保單總覽',
    classic: { tab: 'assets', elementId: 'openInsuranceBtn' },
    simple: {
      kind: 'more',
      group: 'low_freq',
      color: '#4F46E5',
      icon: '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/><path d="m9 12 2 2 4-4"/>',
      outcome: { kind: 'modal' },
    },
  },
  {
    id: 'assets',
    label: '資產負債',
    classic: { tab: 'assets', elementId: 'assetsHeroCard' },
    simple: { kind: 'nav', tab: 'assets' },
  },
  {
    id: 'cash_accounts',
    label: '現金與活存帳戶',
    classic: { tab: 'assets', elementId: 'savingsViewAllBtn' },
    simple: { kind: 'element', tab: 'assets', elementId: 'simpleAccountsRow' },
  },
  {
    id: 'cashflow_forecast',
    label: '未來 30 天預計現金流',
    classic: { tab: 'assets', elementId: 'assetsForecast' },
    simple: { kind: 'element', tab: 'assets', elementId: 'assetsForecast' },
  },
  {
    id: 'asset_sections',
    label: '資產區塊收合',
    classic: { tab: 'assets', elementId: 'assetCardsSection' },
    simple: { kind: 'element', tab: 'assets', elementId: 'assetCardsSection' },
  },
  {
    id: 'stock_screenshot',
    label: '券商成交／配息截圖',
    classic: { tab: 'stocks', elementId: 'stockScreenshotBtn' },
    simple: { kind: 'element', tab: 'stocks', elementId: 'stockScreenshotBtn' },
  },
  {
    id: 'stocks',
    label: '投資持股',
    classic: { tab: 'stocks', elementId: 'stocksPortfolioList' },
    simple: { kind: 'nav', tab: 'stocks' },
  },
  {
    id: 'recurring',
    label: '固定收支與訂閱',
    classic: { tab: 'tools', elementId: 'subtab-recurring' },
    simple: {
      kind: 'more',
      group: 'monthly',
      color: '#2F6FD0',
      icon: '<path d="M17 2.1l4 4-4 4"/><path d="M3 12.2v-2a4 4 0 0 1 4-4h12.8M7 21.9l-4-4 4-4"/><path d="M21 11.8v2a4 4 0 0 1-4 4H4.2"/>',
      hintId: 'moreRecurringHint',
      outcome: { kind: 'tab', tab: 'tools', elementId: 'subtab-recurring' },
    },
  },
  {
    id: 'subscription_radar',
    label: '訂閱雷達',
    classic: { tab: 'tools', elementId: 'subscriptionRadarCard' },
    // v2.62.0: 和「固定收支與訂閱」是同一頁，簡潔版不再另佔一列；從那一列進入後就在頁面頂部
    simple: { kind: 'element', tab: 'tools', elementId: 'subscriptionRadarCard' },
  },
  {
    id: 'sinking',
    label: '大額攤提',
    classic: { tab: 'tools', elementId: 'subtab-sinking' },
    simple: {
      kind: 'more',
      group: 'monthly',
      color: '#E8913A',
      icon: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Z"/><path d="M14 2v6h6"/>',
      hintId: 'moreSinkingHint',
      outcome: { kind: 'tab', tab: 'tools', elementId: 'subtab-sinking' },
    },
  },
  {
    id: 'month_close',
    label: '月結對帳精靈',
    classic: { tab: 'assets', elementId: 'openMonthCloseBtn' },
    simple: {
      kind: 'more',
      group: 'monthly',
      color: '#0E9F6E',
      icon: '<path d="M9 11l3 3 8-8"/><path d="M20 12v7a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h9"/>',
      hintId: 'moreMonthCloseHint',
      outcome: { kind: 'modal' },
    },
  },
  {
    id: 'month_close_home',
    label: '首頁月結入口（月底到月初）',
    classic: { tab: 'assets', elementId: 'openMonthCloseBtn' },
    simple: { kind: 'element', tab: 'home', elementId: 'homeMonthCloseBtn' },
  },
  {
    id: 'budget_settings',
    label: '預算與緊急預備金',
    classic: { tab: 'overview', elementId: 'budgetForm' },
    simple: {
      kind: 'more',
      group: 'monthly',
      color: '#34A853',
      icon: '<circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/>',
      hintId: 'moreBudgetHint',
      outcome: { kind: 'tab', tab: 'overview', elementId: 'budgetForm' },
    },
  },
  {
    id: 'goals',
    label: '財務目標',
    classic: { tab: 'overview', elementId: 'overviewGoalsCard' },
    simple: {
      kind: 'more',
      group: 'low_freq',
      color: '#C2185B',
      icon: '<circle cx="12" cy="12" r="10"/><circle cx="12" cy="12" r="6"/><circle cx="12" cy="12" r="2"/>',
      outcome: { kind: 'tab', tab: 'overview', elementId: 'overviewGoalsCard' },
    },
  },
  {
    id: 'splits',
    label: '代墊與拆帳',
    classic: { tab: 'assets', elementId: 'assetsSplitsCard' },
    simple: {
      kind: 'more',
      group: 'frequent',
      color: '#6E3FBF',
      icon: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75"/>',
      hintId: 'moreSplitsHint',
      outcome: { kind: 'tab', tab: 'assets', elementId: 'assetsSplitsCard' },
    },
  },
  {
    id: 'utility',
    label: '5F／6F 水電分攤',
    classic: { tab: 'tools', elementId: 'subtab-utility' },
    simple: {
      kind: 'more',
      group: 'low_freq',
      color: '#0A84A8',
      icon: '<path d="M12 2.7s-6 6.3-6 11.3a6 6 0 0 0 12 0c0-5-6-11.3-6-11.3Z"/>',
      outcome: { kind: 'tab', tab: 'tools', elementId: 'subtab-utility' },
    },
  },
  {
    id: 'memo',
    label: 'Memo 快速筆記',
    classic: { tab: 'tools', elementId: 'subtab-memo' },
    simple: {
      kind: 'more',
      group: 'frequent',
      color: '#F5A623',
      icon: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Z"/><path d="M14 2v6h6M8 13h8M8 17h5"/>',
      hintId: 'moreMemoHint',
      outcome: { kind: 'tab', tab: 'tools', elementId: 'subtab-memo' },
    },
  },
  {
    id: 'cash_split',
    label: '現金分配計算機',
    classic: { tab: 'tools', elementId: 'subtab-cashsplit' },
    simple: {
      kind: 'more',
      group: 'low_freq',
      color: '#B8860B',
      icon: '<rect x="2" y="6" width="20" height="12" rx="2"/><circle cx="12" cy="12" r="2.5"/><path d="M6 12h.01M18 12h.01"/>',
      outcome: { kind: 'tab', tab: 'tools', elementId: 'subtab-cashsplit' },
    },
  },
  {
    id: 'calculator',
    label: '計算機',
    classic: { elementId: 'calcFabBtn' },
    simple: {
      kind: 'more',
      group: 'frequent',
      color: '#636366',
      icon: '<rect x="4" y="2" width="16" height="20" rx="2"/><path d="M8 6h8M8 10h.01M12 10h.01M16 10h.01M8 14h.01M12 14h.01M16 14h.01M8 18h.01M12 18h.01M16 18h.01"/>',
      outcome: { kind: 'calculator' },
    },
  },
  {
    id: 'ledgers',
    label: '帳本與共享',
    classic: { tab: 'log', elementId: 'logLedgerBar' },
    simple: {
      kind: 'more',
      group: 'account',
      color: '#5856D6',
      icon: '<path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20V2H6.5A2.5 2.5 0 0 0 4 4.5v15Z"/>',
      hintId: 'moreLedgersHint',
      outcome: { kind: 'modal' },
    },
  },
  {
    // v2.24.0: 簡潔版沒有頂端的匯率小標籤，改從「更多」與記帳面板進去
    id: 'fx',
    label: '多幣別與匯率',
    classic: { elementId: 'fxTopPill' },
    simple: {
      kind: 'more',
      group: 'account',
      color: '#30B0C7',
      icon: '<circle cx="12" cy="12" r="10"/><path d="M16 8h-6a2 2 0 1 0 0 4h4a2 2 0 1 1 0 4H8M12 6v2M12 16v2"/>',
      hintId: 'moreFxHint',
      outcome: { kind: 'modal' },
    },
  },
  {
    id: 'einvoice_import',
    label: '匯入電子發票',
    classic: { tab: 'log', elementId: 'ledgerEinvoiceImportBtn' },
    simple: {
      kind: 'more',
      group: 'frequent',
      color: '#0D9488',
      icon: '<path d="M4 2v20l2-1 2 1 2-1 2 1 2-1 2 1 2-1 2 1V2l-2 1-2-1-2 1-2-1-2 1-2-1-2 1-2-1Z"/><path d="M8 7h8M8 11h8M8 15h5"/>',
      outcome: { kind: 'modal' },
    },
  },
  {
    id: 'settings',
    label: '帳號、安全、配色與備份',
    classic: { elementId: 'securityBtn' },
    simple: {
      kind: 'more',
      group: 'account',
      color: '#3A3A3C',
      icon: '<rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/>',
      outcome: { kind: 'modal' },
    },
  },
  {
    id: 'help',
    label: '使用說明',
    classic: { tab: 'overview', elementId: 'overviewHelpBtn' },
    simple: {
      kind: 'more',
      group: 'account',
      color: '#8E8E93',
      icon: '<circle cx="12" cy="12" r="10"/><path d="M9.1 9a3 3 0 0 1 5.8 1c0 2-3 3-3 3M12 17h.01"/>',
      outcome: { kind: 'modal' },
    },
  },
  {
    id: 'more_page',
    label: '更多（固定收支、攤提、設定等入口）',
    // 經典版沒有「更多」頁，這些功能分散在工具分頁與頂列設定
    classic: { tab: 'tools', elementId: 'toolsSubtabBar' },
    simple: { kind: 'element', tab: 'more', elementId: 'moreEntries' },
  },
  {
    id: 'ui_variant',
    label: '介面版本切換',
    // 經典版在「設定」視窗裡（由頂列的設定鍵開啟）
    classic: { elementId: 'securityBtn' },
    simple: { kind: 'element', tab: 'more', elementId: 'moreUiVariantSeg' },
  },
  {
    // v2.65.0 (Pkg N): 兩個版本都在「設定」視窗裡（AI 記帳下方），伺服器沒開放時不顯示。
    // 簡潔版從「更多 → 帳號、安全、配色與備份」進入
    id: 'mcp_tokens',
    label: '連接 AI 助理（MCP）',
    classic: { elementId: 'securityBtn' },
    simple: { kind: 'element', tab: 'more', elementId: 'moreEntries' },
  },
] as const satisfies readonly FeatureEntry[];

type Entry = (typeof FEATURE_ENTRIES)[number];
/** 簡潔版入口在「更多」頁的功能 id */
export type MoreEntryId = Extract<Entry, { simple: { kind: 'more' } }>['id'];

export type MoreFeatureEntry = FeatureEntry & { simple: Extract<SimpleEntry, { kind: 'more' }> };

/** 每一組的列與順序（§3.2 A）。tests/feature-entries.test.ts 會檢查這裡和每筆入口的 `group` 一致、不漏不重複。 */
export const MORE_LAYOUT: Record<MoreGroup, readonly MoreEntryId[]> = {
  frequent: ['splits', 'memo', 'card_picker', 'einvoice_import', 'calculator'],
  monthly: ['month_close', 'recurring', 'sinking', 'budget_settings', 'projects'],
  account: ['ledgers', 'fx', 'category_rules', 'settings', 'help'],
  low_freq: ['monthly_wrapped', 'yearly_wrapped', 'goals', 'dividend_tax', 'insurance', 'cash_split', 'utility'],
};

export function getMoreEntries(): MoreFeatureEntry[] {
  return (FEATURE_ENTRIES as readonly FeatureEntry[]).filter(
    (e): e is MoreFeatureEntry => e.simple.kind === 'more'
  );
}

/** 依 MORE_GROUP_ORDER 與 MORE_LAYOUT 排好的「更多」分組 */
export function getMoreGroups(): Array<{ group: MoreGroup; entries: MoreFeatureEntry[] }> {
  const byId = new Map(getMoreEntries().map((e) => [e.id, e]));
  return MORE_GROUP_ORDER.map((group) => ({
    group,
    entries: MORE_LAYOUT[group].map((id) => byId.get(id)).filter((e): e is MoreFeatureEntry => Boolean(e)),
  }));
}
