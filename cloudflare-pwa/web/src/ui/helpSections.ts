/**
 * v2.71.0: 使用說明的段落 id（只放型別，不 import 畫面模組；featureEntries.ts 也會用到）。
 * 段落內容在 helpGuideUi.ts。
 */
export type HelpSectionId =
  | 'start'
  | 'quick_capture'
  | 'savings'
  | 'ledgers'
  | 'recurring'
  | 'credit'
  | 'splits'
  | 'goals'
  | 'stocks'
  | 'savings_link'
  | 'loans'
  | 'insurance'
  | 'month_close'
  | 'sync'
  | 'privacy'
  | 'mcp';
