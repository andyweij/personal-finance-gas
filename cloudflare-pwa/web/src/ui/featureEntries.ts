/**
 * v2.2.1: 功能入口清單 —— 每個功能在「經典版」與「簡潔版」各從哪裡進去。
 *
 * 新增功能時：
 *   1. 功能本體（邏輯、區塊、彈窗）只寫一份，兩個版本共用。
 *   2. 在這份清單加一筆，寫明經典版與簡潔版的入口。
 *      - 簡潔版入口是「更多」的一列時，moreTab.ts 的 MORE_ACTIONS 必須補上處理（TypeScript 會擋）。
 *   3. 填寫找功能用的 area（分類）、summary（一行簡介）、keywords（關鍵字），需要時加 help（說明段落）。
 *   4. tests/feature-entries.test.ts 會對照 index.html 檢查兩邊的入口都存在；
 *      tests/e2e/ui-variants.e2e.mjs 會在兩個版本實際點過一次。
 *
 * 這個檔案只放資料（不 import 任何畫面模組），測試可以直接讀。
 */
import type { AppUiState } from './state';
import type { HelpSectionId } from './helpSections';

type AppTab = AppUiState['activeTab'];

/** 經典版入口：`elementId` 是功能所在的元素；有 `tab` 時該元素必須在那個分頁裡，沒有則是全域元素（頂列、浮動按鈕） */
export interface ClassicEntry {
  tab?: AppTab;
  elementId: string;
  /**
   * v2.71.0: 從「找功能」打開時的做法（預設：按鈕就點它，其他元素就捲過去並標示）。
   * 元素不是 <button> 但點了才會打開功能時（例如頂列的匯率小標籤），寫 'click'。
   */
  open?: 'click' | 'reveal';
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

/**
 * v2.71.0 (Pkg R1)：「找功能」的分類。所有功能都有，和「更多」頁依使用頻率分的 MoreGroup 無關。
 * docs/SDD_feature_finder.md §3.1
 */
export type FeatureArea = 'record' | 'review' | 'assets' | 'invest' | 'plan' | 'tools' | 'system';

export const FEATURE_AREA_TITLES: Record<FeatureArea, string> = {
  record: '記帳與明細',
  review: '分析與回顧',
  assets: '資產與現金',
  invest: '投資',
  plan: '預算與規劃',
  tools: '小工具',
  system: '帳本與設定',
};

export const FEATURE_AREA_ORDER: readonly FeatureArea[] = ['record', 'review', 'assets', 'invest', 'plan', 'tools', 'system'];

/** 找功能的文字限制（tests/feature-entries.test.ts 檢查） */
export const FINDER_SUMMARY_MIN = 6;
export const FINDER_SUMMARY_MAX = 40;
export const FINDER_KEYWORDS_MIN = 2;
export const FINDER_KEYWORDS_MAX = 8;
export const FINDER_KEYWORD_MAX_LEN = 10;

/** v2.71.0：找功能需要的文字（FEATURE_ENTRIES 與 FEATURE_ACTIONS 共用） */
export interface FinderInfo {
  area: FeatureArea;
  /** 一行簡介：這個功能能幫你做什麼（6～40 字） */
  summary: string;
  /** 使用者可能會打的詞（同義詞、口語），2～8 個，每個 1～10 字 */
  keywords: readonly string[];
  /** 對應的使用說明段落（列上出現「說明」） */
  help?: HelpSectionId;
  /** 不出現在找功能（同一個功能的另一個入口、或只是畫面行為） */
  hiddenInFinder?: boolean;
}

export interface FeatureEntry extends FinderInfo {
  id: string;
  label: string;
  classic: ClassicEntry;
  simple: SimpleEntry;
  /** 目標卡片沒資料時本來就隱藏：找功能改顯示這句提示（不當成找不到） */
  emptyHint?: string;
  /** v2.71.0：從找功能打開時，改用另一個條目的入口（例如 MCP 在「設定」視窗裡） */
  finderVia?: string;
}

export const FEATURE_ENTRIES = [
  {
    id: 'affordability',
    label: '買前問問',
    area: 'plan',
    summary: '想買東西前，看看預算和存款撐不撐得住',
    keywords: ['能不能買', '該不該買', '購物', '衝動購物', '買東西'],
    classic: { tab: 'log', elementId: 'entryAffordabilityBtn' },
    simple: { kind: 'element', tab: 'home', elementId: 'homeAffordabilityBtn' },
  },
  {
    id: 'budget_summary',
    label: '本月預算與收支',
    area: 'review',
    summary: '本月花了多少、預算還剩多少',
    keywords: ['本月', '剩多少', '收支', '花費', '預算'],
    help: 'savings',
    classic: { tab: 'log', elementId: 'logBudgetCard' },
    simple: { kind: 'nav', tab: 'home' },
  },
  {
    id: 'ledger',
    label: '流水帳明細',
    area: 'record',
    summary: '查看、編輯、刪除每一筆收支紀錄',
    keywords: ['明細', '紀錄', '帳目', '歷史', '修改', '刪除'],
    help: 'start',
    classic: { tab: 'log', elementId: 'ledgerPanel' },
    simple: { kind: 'nav', tab: 'log' },
  },
  {
    id: 'ledger_calendar',
    label: '流水帳月曆',
    area: 'record',
    summary: '用月曆看每天花了多少',
    keywords: ['月曆', '日曆', '每天', '每日花費'],
    classic: { tab: 'log', elementId: 'ledgerModeToggle' },
    simple: { kind: 'element', tab: 'log', elementId: 'ledgerModeToggle' },
  },
  {
    id: 'ledger_month',
    label: '切換月份',
    area: 'record',
    summary: '切換到其他月份看帳',
    keywords: ['上個月', '月份', '前一個月', '其他月'],
    classic: { tab: 'log', elementId: 'ledgerMonthNavControls' },
    simple: { kind: 'element', tab: 'home', elementId: 'homeMonthNav' },
  },
  {
    id: 'expense_categories',
    label: '消費分類篩選',
    area: 'review',
    summary: '依分類看這個月花在哪裡',
    keywords: ['分類', '類別', '哪類最多', '篩選'],
    classic: { tab: 'log', elementId: 'ledgerCategoryFilterSelect' },
    simple: { kind: 'element', tab: 'home', elementId: 'homeExpenseCategories' },
  },
  {
    id: 'entry',
    label: '記一筆',
    area: 'record',
    summary: '手動記下一筆收入或支出',
    keywords: ['記帳', '新增', '支出', '收入', '花費'],
    help: 'start',
    classic: { tab: 'log', elementId: 'expenseForm' },
    simple: { kind: 'quickadd' },
  },
  {
    id: 'overview',
    label: '年度趨勢與大項統計',
    area: 'review',
    summary: '看整年的收支趨勢、儲蓄率與大項統計',
    keywords: ['趨勢', '年度', '儲蓄率', '統計', '圖表'],
    help: 'savings',
    classic: { tab: 'overview', elementId: 'overviewKpis' },
    simple: { kind: 'element', tab: 'home', elementId: 'homeOverviewLink' },
  },
  {
    id: 'insights',
    label: '異常與漲價留意',
    area: 'review',
    summary: '自動找出異常花費、重複扣款和漲價',
    keywords: ['異常', '漲價', '重複扣款', '提醒'],
    emptyHint: '目前沒有需要留意的異常或漲價，有的話會出現在這一頁',
    classic: { tab: 'overview', elementId: 'overviewInsightsCard' },
    simple: { kind: 'element', tab: 'home', elementId: 'homeInsightsCard' },
  },
  {
    id: 'monthly_wrapped',
    label: '月度回顧卡',
    area: 'review',
    summary: '產生這個月的回顧圖卡，可以存圖分享',
    keywords: ['回顧', '圖卡', '分享', '月報'],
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
    area: 'review',
    summary: '產生整年的回顧長圖',
    keywords: ['年度回顧', '年報', '長圖', '分享'],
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
    area: 'plan',
    summary: '用標籤統計旅遊、裝潢等專案花了多少',
    keywords: ['旅遊', '旅行', '標籤', '專案預算', '出國'],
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
    area: 'tools',
    summary: '刷卡前比較哪張信用卡回饋最好',
    keywords: ['信用卡', '回饋', '刷哪張', '優惠', '現金回饋'],
    help: 'credit',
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
    area: 'system',
    summary: '設定關鍵字，記帳時自動帶出分類',
    keywords: ['自動分類', '規則', '關鍵字', '分類'],
    help: 'quick_capture',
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
    area: 'invest',
    summary: '試算股利的所得稅與二代健保補充保費',
    keywords: ['股利', '報稅', '二代健保', '所得稅', '配息'],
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
    area: 'assets',
    summary: '整理保單、保費繳費日與到期日',
    keywords: ['保險', '保單', '保費', '繳費'],
    help: 'insurance',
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
    area: 'assets',
    summary: '看總資產、負債與淨值',
    keywords: ['資產', '負債', '淨值', '總資產', '身家'],
    classic: { tab: 'assets', elementId: 'assetsHeroCard' },
    simple: { kind: 'nav', tab: 'assets' },
  },
  {
    id: 'cash_accounts',
    label: '現金與活存帳戶',
    area: 'assets',
    summary: '各銀行活存與現金的餘額和往來紀錄',
    keywords: ['活存', '銀行', '餘額', '現金', '轉帳', '對帳'],
    help: 'savings_link',
    classic: { tab: 'assets', elementId: 'savingsViewAllBtn' },
    simple: { kind: 'element', tab: 'assets', elementId: 'simpleAccountsRow' },
  },
  {
    id: 'cashflow_forecast',
    label: '未來 30 天預計現金流',
    area: 'assets',
    summary: '預估未來 30 天的收支，提早發現餘額不足',
    keywords: ['預估', '未來', '餘額不足', '現金流'],
    classic: { tab: 'assets', elementId: 'assetsForecast' },
    simple: { kind: 'element', tab: 'assets', elementId: 'assetsForecast' },
  },
  {
    id: 'asset_sections',
    label: '資產區塊收合',
    area: 'assets',
    summary: '資產頁各區塊的展開與收合',
    keywords: ['收合', '展開'],
    hiddenInFinder: true,
    classic: { tab: 'assets', elementId: 'assetCardsSection' },
    simple: { kind: 'element', tab: 'assets', elementId: 'assetCardsSection' },
  },
  {
    id: 'networth_history',
    label: '淨資產歷史快照',
    area: 'assets',
    summary: '查看每月底的資產負債合計、各帳戶餘額與持股明細',
    keywords: ['快照', '歷史', '月底', '明細', '淨值紀錄'],
    help: 'month_close',
    classic: { tab: 'assets', elementId: 'assetHistorySection' },
    simple: { kind: 'element', tab: 'assets', elementId: 'assetHistorySection' },
  },
  {
    id: 'stock_screenshot',
    label: '券商成交／配息截圖',
    area: 'invest',
    summary: '拍券商成交或配息截圖，AI 幫你帶入交易',
    keywords: ['截圖', '成交', '券商', '配息', 'AI'],
    help: 'stocks',
    classic: { tab: 'stocks', elementId: 'stockScreenshotBtn' },
    simple: { kind: 'element', tab: 'stocks', elementId: 'stockScreenshotBtn' },
  },
  {
    id: 'stocks',
    label: '投資持股',
    area: 'invest',
    summary: '持股、損益、觀察清單與再平衡',
    keywords: ['股票', '持股', 'ETF', '損益', '台股', '美股'],
    help: 'stocks',
    classic: { tab: 'stocks', elementId: 'stocksPortfolioList' },
    simple: { kind: 'nav', tab: 'stocks' },
  },
  {
    id: 'recurring',
    label: '固定收支與訂閱',
    area: 'plan',
    summary: '每月固定的收入、支出與訂閱，到期自動記帳',
    keywords: ['訂閱', '房租', '薪水', '月費', '扣款', 'Netflix'],
    help: 'recurring',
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
    area: 'plan',
    summary: '列出所有訂閱和試用期，避免忘記取消',
    keywords: ['訂閱', '試用', '取消', '串流'],
    help: 'recurring',
    classic: { tab: 'tools', elementId: 'subscriptionRadarCard' },
    // v2.62.0: 和「固定收支與訂閱」是同一頁，簡潔版不再另佔一列；從那一列進入後就在頁面頂部
    simple: { kind: 'element', tab: 'tools', elementId: 'subscriptionRadarCard' },
  },
  {
    id: 'sinking',
    label: '大額攤提',
    area: 'plan',
    summary: '把年繳的大額支出平均攤到每個月',
    keywords: ['年繳', '攤提', '保費', '稅金', '大額'],
    help: 'savings',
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
    area: 'plan',
    summary: '每月底一步步對帳、更新資產與淨值快照',
    keywords: ['對帳', '月底', '結算', '淨值', '月結'],
    help: 'month_close',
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
    area: 'plan',
    summary: '首頁的月結入口（月底到月初才出現）',
    keywords: ['月結', '對帳'],
    help: 'month_close',
    hiddenInFinder: true,
    classic: { tab: 'assets', elementId: 'openMonthCloseBtn' },
    simple: { kind: 'element', tab: 'home', elementId: 'homeMonthCloseBtn' },
  },
  {
    id: 'budget_settings',
    label: '預算與緊急預備金',
    area: 'plan',
    summary: '設定每月預算、分類預算與緊急預備金',
    keywords: ['預算', '緊急預備金', '分類預算', '每月預算'],
    help: 'savings',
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
    area: 'plan',
    summary: '設定存錢目標，推估什麼時候能達成',
    keywords: ['存錢', '目標', '買房', '存款目標', '退休'],
    help: 'goals',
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
    area: 'assets',
    summary: '記下幫別人代墊的錢和拆帳，追蹤誰還沒還',
    keywords: ['分帳', 'AA', '幫付', '還錢', '欠款'],
    help: 'splits',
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
    area: 'tools',
    summary: '分攤 5F／6F 的水電費，可以拍電錶帶入',
    keywords: ['水電', '電費', '水費', '分攤', '電錶'],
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
    area: 'tools',
    summary: '隨手記筆記、清單和表格',
    keywords: ['筆記', '記事', '清單', '待辦', '備忘'],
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
    area: 'tools',
    summary: '把一筆現金分配到不同用途',
    keywords: ['現金', '分配', '信封', '零用錢'],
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
    area: 'tools',
    summary: '算完可以直接帶入金額欄位',
    keywords: ['計算', '加減', '算錢'],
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
    area: 'system',
    summary: '建立多本帳本，或和家人共用帳本',
    keywords: ['共同帳本', '家庭', '共享', '多帳本', '夫妻'],
    help: 'ledgers',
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
    area: 'system',
    summary: '啟用其他幣別、設定匯率',
    keywords: ['美金', '日幣', '外幣', '匯率', '換錢'],
    help: 'recurring',
    classic: { elementId: 'fxTopPill', open: 'click' },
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
    area: 'record',
    summary: '匯入電子發票載具的消費，自動分類並排除重複',
    keywords: ['發票', '載具', '財政部', '匯入', 'CSV'],
    help: 'quick_capture',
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
    area: 'system',
    summary: '帳號、密碼、PIN、Passkey、配色與備份',
    keywords: ['密碼', 'PIN', '備份', '配色', '深色', 'Passkey'],
    help: 'privacy',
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
    area: 'system',
    summary: '每個功能的詳細用法',
    keywords: ['說明', '教學', '怎麼用', '幫助'],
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
    area: 'system',
    summary: '簡潔版的「更多」頁',
    keywords: ['更多', '入口'],
    hiddenInFinder: true,
    // 經典版沒有「更多」頁，這些功能分散在工具分頁與頂列設定
    classic: { tab: 'tools', elementId: 'toolsSubtabBar' },
    simple: { kind: 'element', tab: 'more', elementId: 'moreEntries' },
  },
  {
    id: 'ui_variant',
    label: '介面版本切換',
    area: 'system',
    summary: '在經典版和簡潔版之間切換',
    keywords: ['簡潔版', '經典版', '介面', '版面'],
    // 經典版在「設定」視窗裡（由頂列的設定鍵開啟）
    classic: { elementId: 'securityBtn' },
    simple: { kind: 'element', tab: 'more', elementId: 'moreUiVariantSeg' },
  },
  {
    // v2.65.0 (Pkg N): 兩個版本都在「設定」視窗裡（AI 記帳下方），伺服器沒開放時不顯示。
    // 簡潔版從「更多 → 帳號、安全、配色與備份」進入
    id: 'mcp_tokens',
    label: '連接 AI 助理（MCP）',
    area: 'system',
    summary: '讓 Claude 等 AI 助理唯讀查詢你的帳務',
    keywords: ['MCP', 'Claude', 'AI 助理', '權杖', '連接'],
    help: 'mcp',
    finderVia: 'settings',
    classic: { elementId: 'securityBtn' },
    simple: { kind: 'element', tab: 'more', elementId: 'moreEntries' },
  },
  {
    // v2.71.0 (Pkg R1): 找功能 —— 經典版在頂列，簡潔版在「更多」頁最上方
    id: 'feature_finder',
    label: '找功能',
    area: 'system',
    summary: '依分類瀏覽或搜尋 App 裡的所有功能',
    keywords: ['搜尋', '在哪', '找', '功能'],
    hiddenInFinder: true,
    classic: { elementId: 'featureFinderBtn' },
    simple: { kind: 'element', tab: 'more', elementId: 'moreFeatureSearch' },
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

/** 「找功能」裡的條目 id（FEATURE_ENTRIES 與 FEATURE_ACTIONS） */
export type FeatureEntryId = Entry['id'];

/**
 * v2.71.0 (Pkg R1)：沒有固定元素、由程式直接打開的功能（只出現在找功能）。
 * AI 功能的按鈕是動態產生的，不能放進 FEATURE_ENTRIES（測試會檢查 index.html 裡有那個元素）。
 * 每個 id 的動作寫在 featureNav.ts 的 FEATURE_ACTION_HANDLERS（缺一個 TypeScript 就會報錯）。
 */
export interface FeatureAction extends FinderInfo {
  id: string;
  label: string;
  /** 需要先設定 AI；沒設定時列上註明，點了改為打開 AI 設定 */
  needsAi?: boolean;
}

export const FEATURE_ACTIONS = [
  {
    id: 'ai_quick_entry',
    label: 'AI 一句話記帳',
    area: 'record',
    summary: '打一句話，AI 幫你整理成帳目',
    keywords: ['AI', '一句話', '快速記帳', '語音'],
    needsAi: true,
  },
  {
    id: 'ai_photo',
    label: '拍收據記帳',
    area: 'record',
    summary: '拍收據或付款截圖，AI 幫你帶入帳目',
    keywords: ['收據', '拍照', '截圖', '照片', 'AI'],
    needsAi: true,
  },
  {
    id: 'ai_voice',
    label: '錄音記帳',
    area: 'record',
    summary: '用說的記帳，AI 聽完幫你帶入帳目',
    keywords: ['語音', '錄音', '說話', '麥克風', 'AI'],
    help: 'quick_capture',
    needsAi: true,
  },
  {
    id: 'ai_ask',
    label: '問問帳本',
    area: 'review',
    summary: '用一句話查帳，例如「去年車子花多少」',
    keywords: ['查帳', '花多少', '查詢', '問', 'AI'],
    needsAi: true,
  },
  {
    id: 'ai_health',
    label: 'AI 月度財務健檢',
    area: 'review',
    summary: 'AI 依這個月的收支給你幾點建議',
    keywords: ['健檢', '建議', '分析', '診斷', 'AI'],
    needsAi: true,
  },
] as const satisfies readonly FeatureAction[];

export type FeatureActionId = (typeof FEATURE_ACTIONS)[number]['id'];
