# SDD：金流嶼下一階段演進規格與實作拆分藍圖（`v2.25.0` ～ `v2.31.0`）

> **適用範圍**：僅限 `cloudflare-pwa/`（不動根目錄 GAS 專案）
> **基準版本**：`v2.24.0`（`DB_SCHEMA_VERSION = '0033'`）
> **涵蓋主題**：介面與操作體驗升級（UI/UX Polish）、未來 30 天活存現金流預警、推播通知第二階段、Gemini AI 進階場景擴充、月度回顧圖卡與前端分包加速

---

## 1. 硬性架構準則（全階段共通不變量）

任何階段之設計與實作皆須遵守以下既有系統紅線：

1. **Cloudflare 免費方案預算守恆**：單次 HTTP 請求或單次 Cron 觸發之 D1 查詢數嚴格 `<= 50`（透過 `countD1Queries` 驗證）、外部 Subrequests `<= 50`。
2. **多租戶嚴格隔離與隱私**：新建資料表一律無 `DEFAULT 'owner'`；Web Push 鎖屏通知文字**絕不包含具體金額或百分比數字**；AI 功能維持帳號自備金鑰（`0033` `ai_keys` AES-GCM 加密）與每日配額（`ai_usage`）。
3. **AI 零幻覺原則（Deterministic Math First）**：所有金額加減、匯率換算、預算餘額、目標達成月數推估 **100% 由 `shared/` 純函式計算**；Gemini 僅負責「非結構化輸入 → 結構化 `responseSchema` 草稿」或「已算好之去識別化統計 → 白話建議」，寫入前必經使用者點擊確認與 `shared/validation.ts` 驗證。
4. **雙介面版本對齊（Classic & Simple UI Parity）**：凡新增功能入口，必須同步定義於 `web/src/ui/featureEntries.ts`（簡潔版若位於「更多」頁須補齊 `moreTab.ts` 的 `MORE_ACTIONS`），並通過 `tests/feature-entries.test.ts` 與 `tests/e2e/ui-variants.e2e.mjs`。
5. **100% 離線優先**：除呼叫 Gemini API 與手動更新報價外，所有檢視、篩選、月曆切換、現金流預警與左滑編輯皆於本機 IndexedDB `0ms` 完成。

---

## 2. 總體歸納：哪些一起做、哪些必須分開？

為避免單一 PR 過大難以審查、降低熱門檔案（如 `logTab.ts`、`assetsTab.ts`、`main.ts`）合併衝突，並將「有資料庫遷移／排程風險」的項目隔離，全部提議歸納為 **7 個工作包（Work Packages）**：

```mermaid
flowchart TD
    Base["基準 v2.24.0 (Schema 0033)"]
    P1["Pkg 1 (v2.25.0): 首頁與明細體驗升級<br/>日期吸頂分組 + 月曆檢視 + 左滑 Undo + 首頁切月"]
    P2["Pkg 2 (v2.26.0): 資產頁折疊瘦身與正名<br/>走勢圖上提 + 區塊收合記憶 + 投資持股正名"]
    P3["Pkg 3 (v2.27.0): 未來 30 天活存水位預警<br/>shared/cashflowForecast.ts + 餘額不足警示"]
    P4["Pkg 4 (v2.28.0): 推播第二階段 (Migration 0034)<br/>信用卡繳款日 + 攤提到期 + 年繳續約提醒"]
    P5A["Pkg 5A (v2.29.0): AI 拍發票雙寫保固 Memo"]
    P5B["Pkg 5B (v2.29.1): AI 買前問問衝動消費模擬器"]
    P5C["Pkg 5C (v2.29.2): AI 拍券商成交／配息截圖"]
    P6["Pkg 6 (v2.30.0): 月度回顧故事卡圖片匯出"]
    P7["Pkg 7 (v2.31.0): 前端 Code Splitting 動態分包"]

    Base --> P1
    Base --> P2
    Base --> P3
    P3 --> P4
    Base --> P5A
    Base --> P5B
    Base --> P5C
    Base --> P6
    P1 & P2 & P5A & P5B & P5C & P6 --> P7
```

### 2.1 歸納與拆分決策表

| 工作包 | 建議版本 | 歸納內容 | 為何合併 ／ 為何拆開？ | Migration | 可否並行開發 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Pkg 1**<br>首頁與明細體驗升級 | `v2.25.0` | 1. 明細依日期分組吸頂標題（含當日小計）<br>2. 明細「列表／月曆熱力圖」切換（標示無消費日）<br>3. 明細左滑「複製／刪除」＋ 5 秒 Undo Toast<br>4. 簡潔版首頁 `‹ 月份 ›` 切換 ＋ 前三大分類色條 | **合併實作**：四者皆集中在 `homeTab.ts` 與 `logTab.ts` 的日常檢視動線，且共用「單日收支彙總」與「當月分類佔比」計算輔助函式，一次改完畫面最一致。 | 無 | ✅ 可與 Pkg 2、3、5、6 並行 |
| **Pkg 2**<br>資產頁瘦身與正名 | `v2.26.0` | 1. 淨資產走勢圖上提至 Hero 卡下方<br>2. 信用卡／代墊拆帳／歷史快照支援折疊記憶與空態自動收合<br>3. 全站「台股持股」正名為「投資持股」 | **合併實作**：集中於 `assetsTab.ts`、`index.html` 與 `featureEntries.ts`，與明細頁零重疊，做成一個清爽的 UI 結構 PR。 | 無 | ✅ 可與 Pkg 1、3、5、6 並行 |
| **Pkg 3**<br>未來 30 天活存預警 | `v2.27.0` | 1. `shared/cashflowForecast.ts` 預測引擎<br>2. 首頁／資產頁「未來 30 天待扣款與活存餘額不足預警卡」＋ 一鍵開啟轉帳補錢 | **必須與 Pkg 4 拆開**：先以純前端 0 Migration 驗證固定收支、信用卡結帳週期、分期與攤提的預測口徑完全正確，不混入後端排程複雜度。 | 無 | ✅ 獨立 `shared/` 模組，可並行 |
| **Pkg 4**<br>推播通知第二階段 | `v2.28.0` | 1. 信用卡繳款日前 3 天與當天推播<br>2. 大額攤提到期未繳推播<br>3. 年繳訂閱扣款前 7 天續訂評估推播 | **必須獨立 PR**：唯一需要 **D1 Migration `0034`**（紀錄去重欄位避免重複推播）且修改每小時 Cron（`worker/push.ts`），需單獨驗證 50-query 預算。 | **`0034`** | ⚠️ 依賴 Pkg 3 的到期判定口徑 |
| **Pkg 5A / 5B / 5C**<br>Gemini 進階三部曲 | `v2.29.0`<br>`v2.29.1`<br>`v2.29.2` | • **5A**：拍購買憑證同步建立關聯保固 Memo<br>• **5B**：「買前問問」預算／預備金／目標延後模擬器<br>• **5C**：持股頁拍券商成交／配息截圖帶入草稿 | **三個必須各自獨立 PR**：每個 AI 場景有獨立的 `responseSchema`、System Prompt 與預覽確認彈窗，拆成 3 個小 PR 可獨立調校 Prompt、互不阻塞。 | 無（沿用 `0033`） | ✅ 5A、5B、5C 彼此可完全並行 |
| **Pkg 6**<br>月度回顧故事卡 | `v2.30.0` | 總覽頁匯出「金流嶼月度回顧卡」PNG（支援隱私遮罩只秀比率與小狗夥伴徽章、一鍵分享） | **獨立實作**：純前端 Canvas 2D 排版（延伸 `utilitySheetImage.ts`），不碰任何核心帳務與同步邏輯。 | 無 | ✅ 完全獨立 |
| **Pkg 7**<br>前端動態分包加速 | `v2.31.0` | 動態 `import()` 拆分 `stocksTab`、工具分頁與各 AI 彈窗，主包由 ~830 KB 降至 ~350 KB 內 | **必須放最後單獨做**：會改動 `main.ts` 的靜態匯入樹，若與其他 UI 分支同時進行極易產生 merge conflict。 | 無 | ⛔ 等前序 UI PR 合併後單獨執行 |

---

## 3. 各工作包詳細規格設計

### 3.1 Package 1：首頁與明細體驗升級（`v2.25.0`）

#### A. 資料與純函式設計（`shared/ledgerGrouping.ts`，新增）
- `groupLogsByDate(logs: CashFlowLog[]): DayLogGroup[]`
  - 輸入已篩選排序之流水帳，依 `date`（`YYYY-MM-DD`）分組。
  - 每組計算 `dayExpenseTwd`（當日消費性支出合計）與 `dayIncomeTwd`（當日收入合計，不含帳戶互轉與拆帳收回，口徑與 `aggregatePeriodMetrics` 一致）。
- `computeMonthDailyCalendar(yearMonth: string, logs: CashFlowLog[]): CalendarDayCell[]`
  - 回傳該月每一天（含前後補齊週日～週六格位）之消費總額、收入總額、筆數，以及 `isNoSpendDay: boolean`（已過或當日、且當日無日常花費紀錄）。
- `computeTopExpenseCategories(logs: CashFlowLog[], limit = 3): CategoryShare[]`
  - 回傳當月前三大消費分類名稱、金額與佔總消費百分比（供簡潔版首頁色條使用）。

#### B. 介面行為（`web/src/ui/logTab.ts`、`homeTab.ts`、`styles.css`）
1. **日期分組標題列（Sticky Day Header）**：
   - 列表模式下（非搜尋高亮跨年超過 200 筆分頁時，分頁內仍依日期分組），每組上方渲染 `.ledger-day-header`（顯示 `12/04 週四（今天）` 與右側 `-1,250` / `+3,000`；開啟隱私遮罩時遮蔽小計）。
   - CSS 設定 `position: sticky; top: var(--topbar-height)` 微毛玻璃背景。
2. **「列表 ／ 月曆」視圖切換**：
   - 於明細面板上方新增 `.mini-seg`（`列表` | `月曆`），狀態存於本機 `uiState.ledgerViewMode`。
   - 月曆視圖以 7 欄網格呈現，依當日消費強度顯示淡色熱力底色；`isNoSpendDay` 標示小綠芽圓點；點擊任一日期於月曆下方展開該日明細並提供「＋ 補記這天」按鈕（自動預填該日期）。
3. **手機左滑快捷 ＋ 5 秒復原（Undo Toast）**：
   - 支援觸控水平滑動（門檻 `48px`，鎖定垂直捲動時不誤觸；桌面版保留列尾按鈕）：
     - **複製（再記一筆）**：帶入該筆分類、名稱、金額、幣別與帳戶至記帳表單（日期改為今天）。
     - **刪除**（僅限一般流水帳；分期與拆帳連動項目維持既有保護說明）：不在當下立即呼叫 `deleteCashFlow`，而是先在 UI 視覺隱藏該列並顯示底部 5 秒倒數 Toast「已刪除『午餐』 · **復原**」；5 秒未按復原或切換頁面／關閉分頁（`pagehide`）時才正式執行軟刪除同步，兼顧零打斷體驗與零額外 `version` 抖動。
4. **簡潔版首頁切月與前三大分類色條**：
   - `homeHeroTitle` 旁新增 `‹` `›` 按鈕（非本月時顯示「回本月」膠囊），直接連動 `selectedYear` / `selectedMonth`。
   - `homeStats` 下方新增單行緊湊分類色條與圖例，點擊某分類即跳至 `log` 分頁並套用該月＋該分類篩選。

---

### 3.2 Package 2：資產頁資訊架構瘦身與正名（`v2.26.0`）

1. **區塊順序重排與可折疊記憶（`web/src/ui/assetsTab.ts`、`web/index.html`）**：
   - 將 `#networthChartCard`（淨資產歷史走勢圖）由頁面最底部上移至 `#assetsHeroCard` 正下方，打開資產頁第一眼即可檢視淨值面積／折線趨勢與自訂統計線。
   - 為「信用卡與分期」「代墊與拆帳」「自動更新投資」「其他資產與負債」「最近 12 月快照」加入統一的輕量折疊標題組件：
     - 使用者手動展開／收合狀態依區塊 ID 儲存於本機 `localStorage`（`finance_assets_collapsed_v1`）。
     - 智慧預設：若使用者從未手動切換，當「信用卡未繳總額 = 0 且無進行中分期」或「待收回代墊 = 0」時，預設收合為單行摘要卡（例如 `信用卡 · 目前無未繳帳單`），點擊即展開。
2. **「台股持股」全面正名為「投資持股」**：
   - 更新 `featureEntries.ts`、`index.html`（底部導覽、簡潔版資產頁入口列 `#simpleStocksRow`、分頁標題）由「台股持股」改為「投資持股」，準確反映已支援之美股、英股、日股與多幣別 ETF。

---

### 3.3 Package 3：未來 30 天活存扣款水位預警（`v2.27.0`）

#### A. 核心演算法（`shared/cashflowForecast.ts`，新增純函式模組）
```ts
export interface UpcomingObligation {
  date: string; // YYYY-MM-DD (落在 [today, today + 30d])
  sourceKind: 'recurring' | 'credit_card_due' | 'installment' | 'sinking_due';
  title: string;
  amountNative: number;
  currency: string;
  twdAmount: number;
  linkedAccountId: string | null; // null = 未綁定特定活存（歸入預設活存或未指定池）
}

export interface AccountLiquidityStatus {
  accountId: string;
  accountName: string;
  currency: string;
  currentBalanceNative: number;
  upcomingOutflowNative: number;
  upcomingInflowNative: number; // 例如綁定該活存的固定薪資收入（且發薪日早於扣款日，同時檢查最低波谷水位！）
  lowestProjectedBalanceNative: number;
  lowestBalanceDate: string | null;
  shortfallNative: number; // 若波谷 < 0，差額為正數
}
```
- **關鍵精準度設計（波谷水位檢查 Running Minimum）**：
  - 不能只算「30 天總收入 - 30 天總支出」！若 5 號要扣卡費 `25,000`、10 號才發薪水 `50,000`，而目前活存只有 `15,000`，5 號當天仍會扣款失敗。
  - 因此依日期逐日模擬未來 30 天餘額序列，找出**最低波谷（`lowestProjectedBalanceNative`）**；只要波谷 `< 0`，即精準標記「將於 `MM/DD` 出現差額 `X` 元」。
  - **防重複扣除**：當月已入帳的固定收支（比對 `cashflow_logs.recurringDedupKey`）、已繳清的當期信用卡帳單、已記繳費的當期攤提自動排除，絕不重複計入待扣款！

#### B. 介面呈現
- **有帳戶即將不足（`shortfallNative > 0`）**：於簡潔版首頁（Hero 卡下方）與經典版記帳／資產頁顯示醒目橘色預警條：`⚠️ 玉山活存於 12/10 預計扣款後不足 4,200`，右側附「⇄ 轉帳補款」按鈕（點開 `openAccountTransferModal` 並自動預填轉入帳戶與建議補款差額）。
- **水位全部安全**：於資產頁活存區上方提供可展開的「📅 未來 30 天預計現金流（共 N 筆待扣／待入）」時間軸小卡，並在 `featureEntries.ts` 註冊入口。

---

### 3.4 Package 4：推播通知第二階段 —— 帳單與到期防呆（`v2.28.0`）

#### A. 資料庫遷移（`migrations/0034_push_bill_alerts.sql`）
向後相容擴充 `push_subscriptions` 表（無新表、+0 同步負擔）：
```sql
ALTER TABLE push_subscriptions ADD COLUMN bill_alert INTEGER NOT NULL DEFAULT 1;
ALTER TABLE push_subscriptions ADD COLUMN sent_alerts_json TEXT NOT NULL DEFAULT '{}';
```
- `sent_alerts_json`：儲存輕量去重鍵 Map（例如 `{"cc:asset1:2026-12:-3":1, "sink:s1:2026-12":1, "rec:r1:2026-12":1}`），過期超過 45 天的鍵於寫入時自動修剪，確保欄位永遠 `< 2 KB`。

#### B. 推播觸發規則（`shared/pushNotifications.ts` ＆ `worker/push.ts`）
僅在安靜時段外（台灣時間 `09:00` 整點檢查一次即可，避免每小時重複掃描資產表，大幅節省 D1 查詢！）執行：
1. **信用卡繳款提醒**：有已出帳未繳餘額（`statementUnpaid > 0`）之信用卡，於繳款日**前 3 天**與**當天**各推播一次：
   - 文字（不含金額）：`「玉山卡」本期帳單將在 3 天後截止繳款，記得確認扣款帳戶喔`
2. **大額攤提到期提醒**：`save_first`（先存後付）攤提進入到期月且尚未連結實際支出時，於當月 5 號提醒一次。
3. **年繳訂閱續訂提醒**：週期為「年繳」之啟用中固定支出，於扣款日前 7 天提醒一次：`年繳項目「○○」將在 7 天後扣款，可先確認是否繼續使用`。

#### C. D1 查詢預算驗證
- 帳單檢查僅在 `hourInTimeZone === 9` 觸發，與每日記帳提醒批次共用使用者設定查詢，並在達 `D1_QUERY_BUDGET - 8` 前安全分批停下（下一輪或隔日不爆表），補齊單元測試驗證 `<= 50 queries`。

---

### 3.5 Package 5：Gemini AI 進階場景三部曲（`v2.29.0` ～ `v2.29.2`，拆成 3 個獨立 PR）

三個子項目皆複用 `worker/ai.ts` 既有的 `geminiGenerateJson`、`reserveAiRequest` 每日配額與 AES-GCM 金鑰機制，**0 資料庫遷移**。

#### PR 5A（`v2.29.0`）：拍發票／購買證明 → 雙寫「流水帳 ＋ 保固規格 Memo」
- **擴充 `GEMINI_QUICK_ENTRY_SCHEMA`（`shared/aiQuickEntry.ts`）**：在草稿物件新增可選 `SuggestedMemo` 欄位（`title`、`modelOrSpec`、`warrantyMonths`、`serialOrOrderNo`、`checklistItems`）。
- 當照片或文字包含 3C、家電、眼鏡、大型家具、年度保單／合約資訊時，AI 預覽卡底部多出一個預設勾選的 **`[✓] 📝 同步建立保固／規格 Memo 並連結此筆帳`**（可點開微調內容）。
- 按下確認記帳時，前端先建立 `CashFlowLog` 取得 `id`，再呼叫 `saveMemo` 建立 `linkedCashflowIds: [id]` 之 Memo，一氣呵成。

#### PR 5B（`v2.29.1`）：「🤔 買前問問（Can I Afford This?）」衝動消費模擬器
- **兩階段零幻覺架構（`shared/aiAffordability.ts` ＋ `web/src/ui/aiAffordUi.ts`）**：
  1. 使用者輸入想買的項目與金額（例如 *「想買 28,000 的新相機，一次付還是分 6 期？」*）。
  2. **第一階段（小模型解析或表單直填，或合併為單次請求）**：前端先以 `shared/` 純函式算出「購買前 vs 一次付清 vs 零利率分 6/12 期」的**精確對照表**：
     - 本月剩餘可用預算變化（與每日可用金額變化）
     - 預設活存扣款後之未來 30 天最低水位（若 Pkg 3 已上線可直接串接）
     - 緊急預備金可支撐月數變化（例如 `6.2 個月 → 5.3 個月`）
     - 進行中財務目標（`shared/goals.ts`）預估達成月份延後幾個月
  3. **第二階段（Gemini 給出角色化建議）**：將上述不含隱私帳號的百分比與月數變化交給 Gemini，依目前設定的小狗夥伴（小平安／栗栗）與語氣（`🥰 溫柔誇誇` vs `🧐 嚴格守財`）產生一段短評與「建議方案（立即買／分期買／下個月再買／先存進目標桶）」，下方附「決定買了 → 帶入記帳」與「忍住了！記一筆省下來的 Memo」兩顆行動按鈕。
- 入口：簡潔版首頁、記帳面板 AI 列與小狗夥伴快捷選單（註冊於 `featureEntries.ts`）。

#### PR 5C（`v2.29.2`）：持股頁「📷 拍券商成交／配息截圖」快速入帳
- **新增 `shared/aiStockTx.ts` ＋ `/api/ai/stock-tx`**：
  - 於 `stocksTab.ts` 頂部操作列新增「📷 拍成交／配息截圖」按鈕（未設定 AI 金鑰時隱藏）。
  - 支援台灣與海外常見券商 App（如元大、富邦、國泰、永豐大戶投、豐存股、Firstrade、IBKR）之單筆／多筆定期定額成交回報或股息入帳通知截圖。
  - `responseSchema` 解析出：`ticker`、`txType`（`buy` / `sell` / `cash_dividend` / `stock_dividend`）、`date`（民國年自動轉西元）、`shares`、`totalAmount`、`fee`、`currency`。
  - 前端自動比對現有持股 `assetItems`（若為尚未建檔之新標的，提示「自動新增持股並入帳」），顯示草稿預覽清單確認後寫入 `stock_transactions`（並可選連動扣減／入帳活存）。

---

### 3.6 Package 6：月度財務回顧故事卡匯出（`v2.30.0`）

- **模組位置**：`shared/monthlyWrapped.ts`（純資料彙整）＋ `web/src/ui/monthlyWrappedImage.ts`（Canvas 2D 高解析繪製，參考 `utilitySheetImage.ts` 的 DPR 縮放與 Web Share `navigator.share({ files })` 實作）。
- **卡片內容（`1080 × 1440` 3:4 社群／LINE 友善比例，支援淺色與深色兩款底圖）**：
  - 月份標題與「金流嶼」品牌徽章
  - 本月真實儲蓄率、預算達成狀態、🌱 無消費天數
  - 消費結構 Top 3 圓環比例
  - 小平安或栗栗當月代表插圖 ＋ 一句月度總評
  - **隱私開關（預設開啟「隱藏絕對金額」）**：開啟時整張圖僅呈現百分比、天數與成長箭頭，完全不露出收入與資產絕對數字，安心傳給伴侶或留存相簿。
- **入口**：總覽頁月份列旁「🖼️ 月度回顧卡」按鈕（與簡潔版「更多」／月底首頁提示）。

---

### 3.7 Package 7：前端 Code Splitting 動態分包加速（`v2.31.0`）

- **目標**：解決目前單一 JS bundle 約 `827 KB`（minified）造成的行動裝置首次解析延遲，目標將首屏核心包（App Shell + Auth + SyncEngine + HomeTab + LogTab）壓低至 **`350 KB` 以下**。
- **切分邊界（`web/src/main.ts` ＆ `vite.config.ts`）**：
  1. `chunk-stocks`：延遲載入 `stocksTab.ts`、`stockCharts.ts`、`dividendCalendarUi.ts`、`rebalanceUi.ts`（首次切到持股頁時載入）。
  2. `chunk-tools-extra`：延遲載入 `utilityTab.ts`、`utilitySheetImage.ts`、`cashSplitUi.ts`、`memoUi.ts`。
  3. `chunk-ai-modals`：延遲載入 `aiAskUi.ts`、`aiHealthUi.ts`、`aiMeterUi.ts`（及 Pkg 5 新增彈窗）。
- **離線安全性保證**：
  - 檢視 `vite.config.ts` 之 `swPrecachePlugin()`：其 `closeBundle` 會遞迴掃描 `dist/web/assets/*` 所有產出的 hashed JS/CSS 分包並寫入 `self.__PRECACHE_MANIFEST__`。
  - 因此切分後，Service Worker 安裝完成即**全數預快取所有分包**，飛航模式下切換任何分頁與彈窗依然 100% 零網路請求秒開！
  - 新增 E2E 驗證：於 `tests/e2e/pwa-offline.e2e.mjs` 斷網狀態下逐一點開持股頁、水電匯出圖片與 Memo，確認動態 `import()` 100% 命中快取無報錯。

---

## 4. 建議執行順序與驗收清單

建議採 **「先打磨高頻介面 → 再補齊現金流預警與推播 → 接著挑喜歡的 AI 單元 → 最後做分包最佳化」** 的節奏推進：

1. **第一波（最有感日常體驗）**：執行 **Pkg 1（`v2.25.0` 首頁與明細升級）** ＋ **Pkg 2（`v2.26.0` 資產頁折疊瘦身）**。
2. **第二波（主動防呆管家）**：執行 **Pkg 3（`v2.27.0` 未來 30 天活存水位預警）** → 穩定後接 **Pkg 4（`v2.28.0` 帳單到期推播）**。
3. **第三波（AI 與分享亮點，可任選順序）**：依需求挑選 **Pkg 5A / 5B / 5C** 與 **Pkg 6（月度回顧圖卡）**。
4. **收尾最佳化**：待上述 UI 穩定合併後，單獨執行 **Pkg 7（`v2.31.0` Code Splitting）**。

**每一個 PR 合併前必跑驗收指令**：
```bash
cd cloudflare-pwa
npm run typecheck
npm test
npm run build:web
# 涉及雙介面入口或 Service Worker 分包時加跑：
npm run test:e2e
```
