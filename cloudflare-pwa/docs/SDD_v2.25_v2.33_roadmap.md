# SDD：金流嶼下一階段演進規格與實作拆分藍圖（`v2.25.0` ～ `v2.33.0`）

> **適用範圍**：僅限 `cloudflare-pwa/`（不動根目錄 GAS 專案）
> **基準版本**：`v2.24.0`（`DB_SCHEMA_VERSION = '0033'`）
> **涵蓋主題**：介面與操作體驗升級（UI/UX Polish）、未來 30 天活存現金流預警、推播通知第二階段、Gemini AI 進階場景擴充、月度回顧圖卡與前端分包加速
> **修訂紀錄**：
> - r1（PR #49）：初版。
> - r2：依程式碼對照審查修訂 —— 修正 Pkg 3 分期／綁卡固定支出重複扣款、補上貸款月付與卡費扣款帳戶口徑；Pkg 4 改寫 Cron 查詢條件、補發時段、`db.batch()` 預算設計與偏好設定 API；Pkg 7 以實測 bundle（893 KB）重訂目標並列出需先解開的靜態依賴；補齊 Pkg 1／2／5／6 細節；AI 三個新功能改用 minor 版號，全體版號順延至 `v2.33.0`（檔名同步由 `SDD_v2.25_v3.0_roadmap.md` 更名）。

---

## 1. 硬性架構準則（全階段共通不變量）

任何階段之設計與實作皆須遵守以下既有系統紅線：

1. **Cloudflare 免費方案預算守恆**：單次 HTTP 請求或單次 Cron 觸發之 D1 查詢數嚴格 `<= 50`（透過 `worker/d1Budget.ts` 的 `countD1Queries` 驗證；注意一次 `db.batch([...])` 只計 1 次）、外部 Subrequests `<= 50`。
2. **多租戶嚴格隔離與隱私**：新建資料表一律無 `DEFAULT 'owner'`；Web Push 鎖屏通知文字**絕不包含具體金額或百分比數字**；AI 功能維持帳號自備金鑰（`0033` `ai_keys` AES-GCM 加密）與每日配額（`ai_usage`）。
3. **AI 零幻覺原則（Deterministic Math First）**：所有金額加減、匯率換算、預算餘額、目標達成月數推估 **100% 由 `shared/` 純函式計算**；Gemini 僅負責「非結構化輸入 → 結構化 `responseSchema` 草稿」或「已算好之去識別化統計 → 白話建議」，寫入前必經使用者點擊確認與 `shared/validation.ts` 驗證。
4. **雙介面版本對齊（Classic & Simple UI Parity）**：凡新增功能入口，必須同步定義於 `web/src/ui/featureEntries.ts`（簡潔版若位於「更多」頁須補齊 `moreTab.ts` 的 `MORE_ACTIONS`），並通過 `tests/feature-entries.test.ts` 與 `tests/e2e/ui-variants.e2e.mjs`。
5. **100% 離線優先**：除呼叫 Gemini API 與手動更新報價外，所有檢視、篩選、月曆切換、現金流預警與左滑編輯皆於本機 IndexedDB 完成，不發出網路請求。
6. **版號規則**：新功能遞增 minor（`v2.x.0`）；patch（`v2.x.y`）僅用於修正。

---

## 2. 總體歸納：哪些一起做、哪些必須分開？

為避免單一 PR 過大難以審查、降低熱門檔案（如 `logTab.ts`、`assetsTab.ts`、`main.ts`）合併衝突，並將「有資料庫遷移／排程風險」的項目隔離，全部提議歸納為 **7 個工作包（Work Packages，Pkg 5 再拆 3 個 PR）**：

```mermaid
flowchart TD
    Base["基準 v2.24.0 (Schema 0033)"]
    P1["Pkg 1 (v2.25.0): 首頁與明細體驗升級<br/>日期吸頂分組 + 月曆檢視 + 左滑 Undo + 首頁切月"]
    P2["Pkg 2 (v2.26.0): 資產頁折疊瘦身與正名<br/>走勢圖上提 + 區塊收合記憶 + 投資持股正名"]
    P3["Pkg 3 (v2.27.0): 未來 30 天活存水位預警<br/>shared/cashflowForecast.ts + 餘額不足警示"]
    P4["Pkg 4 (v2.28.0): 推播第二階段 (Migration 0034)<br/>信用卡繳款日 + 攤提到期 + 年繳續約提醒"]
    P5A["Pkg 5A (v2.29.0): AI 拍發票雙寫保固 Memo"]
    P5B["Pkg 5B (v2.30.0): AI 買前問問衝動消費模擬器"]
    P5C["Pkg 5C (v2.31.0): AI 拍券商成交／配息截圖"]
    P6["Pkg 6 (v2.32.0): 月度回顧故事卡圖片匯出"]
    P7["Pkg 7 (v2.33.0): 前端 Code Splitting 動態分包"]

    Base --> P1
    Base --> P2
    Base --> P3
    P3 --> P4
    P3 -.選用串接.-> P5B
    Base --> P5A
    Base --> P5B
    Base --> P5C
    Base --> P6
    P1 & P2 & P5A & P5B & P5C & P6 --> P7
```

> 版號為建議發版順序；實際依合併先後遞增 minor 版號即可，不必保留空號。

### 2.1 歸納與拆分決策表

| 工作包 | 建議版本 | 歸納內容 | 為何合併 ／ 為何拆開？ | Migration | 可否並行開發 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Pkg 1**<br>首頁與明細體驗升級 | `v2.25.0` | 1. 明細依日期分組吸頂標題（含當日小計）<br>2. 明細「列表／月曆熱力圖」切換（標示無消費日）<br>3. 明細左滑「複製／刪除」＋ 5 秒 Undo Toast<br>4. 簡潔版首頁 `‹ 月份 ›` 切換 ＋ 前三大分類色條 | **合併規格、可分 commit**：四者皆集中在 `homeTab.ts` 與 `logTab.ts` 的日常檢視動線，且共用「單日收支彙總」與「當月分類佔比」計算輔助函式。若 PR 過大，可拆成 1a（1、2、4 檢視類）與 1b（3 左滑／Undo，涉及寫入）。 | 無 | ✅ 可與 Pkg 2、3、5、6 並行 |
| **Pkg 2**<br>資產頁瘦身與正名 | `v2.26.0` | 1. 淨資產走勢圖上提至 Hero 卡下方<br>2. 信用卡／代墊拆帳／歷史快照支援折疊記憶與空態自動收合<br>3. 「台股持股」正名為「投資持股」 | **合併實作**：集中於 `assetsTab.ts`、`index.html` 與 `featureEntries.ts`，與明細頁零重疊。 | 無 | ✅ 可與 Pkg 1、3、5、6 並行 |
| **Pkg 3**<br>未來 30 天活存預警 | `v2.27.0` | 1. `shared/cashflowForecast.ts` 預測引擎<br>2. 首頁／資產頁「未來 30 天待扣款與活存餘額不足預警卡」＋ 一鍵開啟轉帳補錢 | **必須與 Pkg 4 拆開**：先以純前端 0 Migration 驗證固定收支、信用卡結帳週期、貸款月付與攤提的預測口徑完全正確，不混入後端排程複雜度。 | 無 | ✅ 獨立 `shared/` 模組，可並行 |
| **Pkg 4**<br>推播通知第二階段 | `v2.28.0` | 1. 信用卡繳款日前 3 天與當天推播<br>2. 先存後付攤提到期未繳推播<br>3. 年繳固定支出扣款前 7 天續訂評估推播 | **必須獨立 PR**：唯一需要 **D1 Migration `0034`**（偏好欄位與去重欄位）且修改每小時 Cron（`worker/push.ts`），需單獨驗證 50-query 預算。 | **`0034`** | ⚠️ 依賴 Pkg 3 的到期判定純函式 |
| **Pkg 5A / 5B / 5C**<br>Gemini 進階三部曲 | `v2.29.0`<br>`v2.30.0`<br>`v2.31.0` | • **5A**：拍購買憑證同步建立關聯保固 Memo<br>• **5B**：「買前問問」預算／預備金／目標延後模擬器<br>• **5C**：持股頁拍券商成交／配息截圖帶入草稿 | **三個必須各自獨立 PR**：每個 AI 場景有獨立的 `responseSchema`、System Prompt 與預覽確認彈窗，可獨立調校 Prompt、互不阻塞。 | 無（沿用 `0033`） | ✅ 5A、5B、5C 彼此可完全並行 |
| **Pkg 6**<br>月度回顧故事卡 | `v2.32.0` | 總覽頁匯出「金流嶼月度回顧卡」PNG（支援隱私遮罩只秀比率與小狗夥伴徽章、一鍵分享） | **獨立實作**：純前端 Canvas 2D 排版（延伸 `utilitySheetImage.ts`），不碰任何核心帳務與同步邏輯。 | 無 | ✅ 完全獨立 |
| **Pkg 7**<br>前端動態分包加速 | `v2.33.0` | 先解開跨模組靜態依賴，再以動態 `import()` 拆分持股頁、工具分頁與 AI 彈窗 | **必須放最後單獨做**：會改動 `main.ts` 與多個 UI 模組的匯入樹，若與其他 UI 分支同時進行極易產生 merge conflict。 | 無 | ⛔ 等前序 UI PR 合併後單獨執行 |

---

## 3. 各工作包詳細規格設計

### 3.1 Package 1：首頁與明細體驗升級（`v2.25.0`）

#### A. 資料與純函式設計（`shared/ledgerGrouping.ts`，新增）
- `groupLogsByDate(logs: CashFlowLog[]): DayLogGroup[]`
  - 輸入已篩選排序之流水帳，依 `date`（`YYYY-MM-DD`）分組，保留輸入順序。
  - 每組計算 `dayExpenseTwd`（當日消費性支出合計）與 `dayIncomeTwd`（當日收入合計，不含帳戶互轉與拆帳收回，口徑與 `shared/calculations.ts` 的 `aggregatePeriodMetrics` 一致；應直接複用其分類判斷輔助函式，不另寫一套）。
- `computeMonthDailyCalendar(yearMonth: string, logs: CashFlowLog[], todayYmd: string): CalendarDayCell[]`
  - 回傳該月每一天（含前後補齊週日～週六格位，補齊格標 `inMonth: false`）之消費總額、收入總額、筆數，以及 `isNoSpendDay: boolean`（`date <= todayYmd`、且當日無消費性支出）。
- `computeTopExpenseCategories(logs: CashFlowLog[], limit = 3): CategoryShare[]`
  - 回傳當月前三大消費分類名稱、金額與佔總消費百分比（供簡潔版首頁色條使用）。總消費為 0 時回傳空陣列。

#### B. 介面行為（`web/src/ui/logTab.ts`、`homeTab.ts`、`styles.css`）
1. **日期分組標題列（Sticky Day Header）**：
   - 列表模式下，對**目前頁面**（`logs.slice(start, start + state.pageSize)`，見 `logTab.ts` 分頁邏輯）的資料分組；同一天跨頁時，下一頁開頭重複顯示該日標題，小計仍以**整日**（分頁前的完整篩選結果）計算，避免跨頁小計失真。
   - 每組上方渲染 `.ledger-day-header`（顯示 `12/04 週四（今天）` 與右側 `-1,250` / `+3,000`；開啟隱私遮罩時遮蔽小計）。
   - CSS：`position: sticky; top: <實際頂欄高度>` 微毛玻璃背景。目前 `styles.css` 沒有 `--topbar-height` 變數，需新增並由頂欄實際高度定義，經典版／簡潔版各自驗證。
2. **「列表 ／ 月曆」視圖切換**：
   - 於明細面板上方新增 `.mini-seg`（`列表` | `月曆`，沿用現有 `.mini-seg` 樣式），狀態存於 `localStorage`（鍵 `finance_ledger_view_v1`，讀寫包 try/catch，失效時預設「列表」）。
   - 月曆視圖以 7 欄網格呈現，依當日消費強度顯示淡色熱力底色（以當月單日最大值分 4 級）；`isNoSpendDay` 標示小綠芽圓點；點擊任一日期於月曆下方展開該日明細並提供「＋ 補記這天」按鈕（自動預填該日期）。
   - 月曆模式下沿用目前的月份與篩選條件；搜尋模式（跨月結果）時停用月曆切換並顯示提示。
3. **手機左滑快捷 ＋ 5 秒復原（Undo Toast）**：
   - 支援觸控水平滑動（門檻 `48px`；水平位移未大於垂直位移時視為捲動，不觸發；桌面版保留列尾按鈕）：
     - **複製（再記一筆）**：帶入該筆分類、名稱、金額、幣別與帳戶至記帳表單（日期改為今天）。
     - **刪除**（僅限一般流水帳；分期、拆帳、定期自動入帳等連動項目維持既有保護說明，不提供左滑刪除）。
   - **延遲刪除機制**：`syncEngine.deleteCashFlow(id)` 會直接把資料從 snapshot 移除並送出 `delete` mutation，沒有軟刪除可復原，因此改為 UI 端延遲提交：
     - 左滑刪除時先在 UI 隱藏該列，放入 `pendingDeletes` 佇列並顯示底部 Toast「已刪除『午餐』 · **復原**」；倒數 5 秒後才呼叫 `deleteCashFlow`。
     - 連續刪除多筆時，每筆各自計時；Toast 只顯示最新一筆，並註明「另有 N 筆待刪除」，按「復原」僅復原最新一筆。
     - **提早提交**：沿用 `memoUi.ts`／`cashSplitUi.ts` 既有的 `flushPending` 模式，在 `visibilitychange`（`hidden`）與 `pagehide` 時立即提交佇列；切換分頁時亦提交。不可只依賴 `pagehide`（iOS PWA 不保證觸發）。
     - 若在倒數期間收到同步更新導致該筆已被他人修改或刪除，取消本地待刪並重新渲染。
4. **簡潔版首頁切月與前三大分類色條**：
   - `#homeHeroTitle` 旁新增 `‹` `›` 按鈕（非本月時顯示「回本月」膠囊），直接連動 `state.selectedYear` / `selectedMonth`。
   - `#homeStats` 下方新增單行緊湊分類色條與圖例，點擊某分類即跳至 `log` 分頁並套用該月＋該分類篩選。

#### C. 測試
- `tests/ledger-grouping.test.ts`：分組順序、跨頁同日、無消費日判定、互轉／拆帳排除、空月份。
- Undo：以 fake timers 驗證 5 秒後才呼叫 `deleteCashFlow`、復原不呼叫、`visibilitychange` 立即提交。

---

### 3.2 Package 2：資產頁資訊架構瘦身與正名（`v2.26.0`）

1. **區塊順序重排與可折疊記憶（`web/src/ui/assetsTab.ts`、`web/index.html`）**：
   - 將 `#networthChartCard`（淨資產歷史走勢圖）由頁面最底部上移至 `#assetsHeroCard` 正下方，打開資產頁第一眼即可檢視淨值趨勢與自訂統計線。
   - 為「信用卡與分期」「代墊與拆帳」「自動更新投資」「其他資產與負債」「最近 12 月快照」加入統一的輕量折疊標題組件：
     - 使用者手動展開／收合狀態依區塊 ID 儲存於本機 `localStorage`（`finance_assets_collapsed_v1`，讀寫包 try/catch）。
     - 智慧預設：若使用者從未手動切換，當「信用卡未繳總額 = 0 且無進行中分期」或「待收回代墊 = 0」時，預設收合為單行摘要卡（例如 `信用卡 · 目前無未繳帳單`），點擊即展開。
     - `featureEntries.ts` 中指向被收合區塊的入口（例如從「更多」跳到信用卡），跳轉時須自動展開目標區塊。
2. **「台股持股」正名為「投資持股」**：
   - 實際需修改處（以 `grep -rn "台股持股"` 為準）：`web/src/ui/featureEntries.ts`（`label: '台股持股'`）、`web/index.html` 簡潔版資產頁入口列 `#simpleStocksRow` 的標題、`web/src/ui/homeTab.ts` 相關註解。
   - 底部導覽與持股頁標題目前已是「持股」，不需更動；經典版「自動更新區（股票 / 美金）」標籤可一併評估改為「自動更新區（投資 / 外幣）」。
   - **不修改** `web/src/version.ts` 中過去版本的 changelog 文字。
   - 同步更新 `helpGuideUi.ts` 說明文字與 E2E 中以文字定位的選擇器（如有）。

---

### 3.3 Package 3：未來 30 天活存扣款水位預警（`v2.27.0`）

#### A. 核心演算法（`shared/cashflowForecast.ts`，新增純函式模組）
```ts
export interface UpcomingObligation {
  date: string; // YYYY-MM-DD (落在 [today, today + 30d])
  sourceKind: 'recurring' | 'credit_card_due' | 'loan_payment' | 'sinking_due';
  sourceId: string;
  direction: 'out' | 'in';
  title: string;
  amountNative: number;
  currency: string;
  twdAmount: number;
  /** 扣款／入帳的活存帳戶；解析規則見下方「帳戶歸屬」 */
  accountId: string | null;
  /** true = 金額仍會變動（例如尚未結帳的卡費，以目前累積金額為下限） */
  isEstimate: boolean;
}

export interface AccountLiquidityStatus {
  accountId: string;
  accountName: string;
  currency: string;
  currentBalanceNative: number;
  upcomingOutflowNative: number;
  upcomingInflowNative: number;
  lowestProjectedBalanceNative: number;
  lowestBalanceDate: string | null;
  shortfallNative: number; // 若波谷 < 0，差額為正數
}

export function buildUpcomingObligations(input: ForecastInput, todayYmd: string, horizonDays = 30): UpcomingObligation[];
export function projectAccountLiquidity(obligations: UpcomingObligation[], accounts: SavingsAccountSummary[]): AccountLiquidityStatus[];
```

- **波谷水位檢查（Running Minimum）**：
  - 不能只算「30 天總收入 − 30 天總支出」。若 5 號要扣卡費 `25,000`、10 號才發薪水 `50,000`，而目前活存只有 `15,000`，5 號當天仍會扣款失敗。
  - 因此依日期逐日模擬未來 30 天餘額序列（同一天內**先扣款、後入帳**，取保守值），找出最低波谷；只要波谷 `< 0`，即標記「將於 `MM/DD` 出現差額 `X` 元」。

- **納入來源與口徑**：
  1. **固定收支（`recurring_items`）**：啟用中項目依 `shouldPostRecurringItem(cycle, billingSpec, y, m)` 與 `postDay` 推算落在期間內的日期。
     - 若 `linkedAccountId` 指向**信用卡**（`isCreditCard`），該筆**不直接扣活存**，視為該卡的新增消費，併入下一期卡費（見 2）。
     - 當月已入帳者（`cashflow_logs.recurringDedupKey` 已存在）排除。
  2. **信用卡卡費（`credit_card_due`）**：以 `shared/creditCard.ts` 的 `computeBillingCycleWindow` 與卡片摘要計算：
     - 已出帳未繳金額 → 落在該期繳款日，`isEstimate: false`。
     - 若下一期的繳款日也落在 30 天內：以「目前未出帳累積金額 + 期間內預計併入的綁卡固定支出 + 期間內到期的分期」為下限，`isEstimate: true`。
     - **分期不另列項目**：`installment_plans` 有 `cardAccountId`，每期本來就會成為卡片消費，只透過卡費計入，避免重複扣款。未綁卡的分期（`cardAccountId` 為空）才以分期本身的 `postDay` 列為支出。
     - 已繳清的當期帳單排除。
  3. **貸款月付（`loan_payment`）**：`isAmortizingLoan` 的負債，依 `computeLoanAmortizationSummary` 的 `nextPaymentDate` 與 `loanMonthlyPayment` 列入。
     - **去重**：貸款本身只會自動攤還餘額，不產生流水帳，使用者常另建一筆固定支出來記錄房貸。若存在啟用中的固定支出同時滿足「同幣別、金額差距 ≤ 1%、`postDay` 與 `loanBillingDay` 相差 ≤ 3 天」，視為同一筆，只保留固定支出那筆。此規則須有單元測試，並在時間軸上標示來源，讓使用者看得出是否被合併。
  4. **先存後付攤提到期（`sinking_due`）**：`fundKind === 'save_first'` 且依 `shared/sinkingProgress.ts` 的 `getSinkingProgress` 判定 `paymentDue`（到期月、尚未連結實際支出）的項目，以該期金額列入，日期取到期月 1 號（或今天，若已過）。

- **帳戶歸屬（`accountId`）**：
  - 固定收支：使用 `linkedAccountId`（非信用卡時）。
  - 信用卡卡費、貸款月付、未綁卡分期、攤提：資料模型**沒有**扣款帳戶欄位，本階段一律歸入**預設活存**（`isDefaultSavings`；沿用 `calculations.ts` 的預設帳戶判斷，含沒有明確預設時的回退規則）。
  - 若沒有任何活存帳戶，`accountId = null`，只顯示時間軸，不做不足判定。
  - 「每張卡指定扣款帳戶」需新增欄位與 migration，列為後續議題，不在本包範圍。
- **多帳本**：預測以目前選取帳本（`ledgerId`）為範圍，與資產頁一致。
- **多幣別**：水位以各帳戶原幣計算；`twdAmount` 只用於排序與總覽顯示，以 `resolveFxRate` 換算。

#### B. 介面呈現
- **有帳戶即將不足（`shortfallNative > 0`）**：於簡潔版首頁（Hero 卡下方）與經典版記帳／資產頁顯示醒目橘色預警條：`⚠️ 玉山活存於 12/10 預計扣款後不足 4,200`，右側附「⇄ 轉帳補款」按鈕（點開 `openAccountTransferModal` 並自動預填轉入帳戶與建議補款差額）。含 `isEstimate` 項目時，文案加註「（含未結帳卡費估計）」。
- **水位全部安全**：於資產頁活存區上方提供可展開的「📅 未來 30 天預計現金流（共 N 筆待扣／待入）」時間軸小卡，並在 `featureEntries.ts` 註冊入口。
- 隱私遮罩開啟時，金額與差額皆遮蔽，只保留日期與帳戶名稱。

#### C. 測試（`tests/cashflow-forecast.test.ts`）
- 發薪日晚於扣款日的波谷案例；綁卡固定支出不扣活存；分期不重複計入；貸款與固定支出去重（命中與不命中）；已入帳固定收支排除；已繳卡費排除；跨月、月底 31 日夾到月末；無活存帳戶。

---

### 3.4 Package 4：推播通知第二階段 —— 帳單與到期防呆（`v2.28.0`）

#### A. 資料庫遷移（`migrations/0034_push_bill_alerts.sql`）
向後相容擴充 `push_subscriptions` 表（無新表；此表不參與同步，+0 同步負擔）：
```sql
ALTER TABLE push_subscriptions ADD COLUMN bill_alert INTEGER NOT NULL DEFAULT 1 CHECK (bill_alert IN (0, 1));
ALTER TABLE push_subscriptions ADD COLUMN sent_alerts_json TEXT NOT NULL DEFAULT '{}';
```
- `sent_alerts_json`：每個裝置的去重鍵 Map（例如 `{"cc:asset1:2026-12-20:-3":"2026-12-17", "sink:s1:2026-12":"2026-12-05", "rec:r1:2026-12-15:-7":"2026-12-08"}`，值為發送日）。寫入時修剪發送日超過 45 天的鍵，確保欄位 `< 2 KB`。
- 同步更新：`DB_SCHEMA_VERSION = '0034'`（`web/src/version.ts`）、`docs/DATABASE_SCHEMA.md`。

#### B. 偏好設定 API 與 UI
- `shared/pushNotifications.ts` 的 `PushPrefs` 新增 `billAlert: boolean`，並更新 `worker/push.ts` 的 `PushSubscriptionRow` 型別與驗證。
- `worker/push.ts` 的 `updatePushPrefs` SQL 加入 `bill_alert = ?`；`upsertPushSubscription` 不覆寫既有偏好。
- `web/src/ui/pushUi.ts` 新增「帳單與到期提醒」開關，與現有「每日記帳提醒」「預算提醒」並列。
- `tests/push-notifications.test.ts` 補偏好讀寫測試。

#### C. 推播觸發規則（`shared/pushNotifications.ts` ＆ `worker/push.ts`）
- **發送時段**：台灣時間 `09:00`～`11:59`（`BILL_ALERT_HOURS = { from: 9, to: 12 }`）。9 點是主要發送時間；因預算或額度提早停下而沒處理到的使用者，10、11 點的 Cron 會再處理，`sent_alerts_json` 保證同一則只發一次。
- **到期判定**：直接複用 Pkg 3 的 `buildUpcomingObligations`（只取 `credit_card_due`、`sinking_due` 與年繳 `recurring`），不另寫一套日期規則。
1. **信用卡繳款提醒**：有已出帳未繳餘額的信用卡，於繳款日**前 3 天**與**當天**各推播一次：
   - 文字（不含金額）：`「玉山卡」本期帳單將在 3 天後截止繳款，記得確認扣款帳戶喔`
2. **先存後付攤提到期提醒**：`save_first` 攤提進入到期月且尚未連結實際支出時，於到期月內第一次符合發送時段的 Cron 提醒一次。
3. **年繳固定支出續訂提醒**：`cycle === '年繳'` 的啟用中固定支出，於扣款日前 7 天提醒一次：`年繳項目「○○」將在 7 天後扣款，可先確認是否繼續使用`。
- **錯過的提醒**：若前 3 天那次因故沒發出，而當天那次仍在時段內，只發當天那則；不補發已過期的「前 3 天」提醒。
- **隱私**：通知文字只含卡片或項目名稱、天數，不含金額與百分比。

#### D. Cron 查詢條件修改
現行查詢只撈「每日提醒到點」或「預算時段內」的訂閱，帳單提醒的訂閱不會被撈到，必須加入第三個條件：
```sql
SELECT s.* FROM push_subscriptions s JOIN users u ON u.id = s.user_id AND u.is_active = 1
WHERE (s.daily_reminder = 1 AND s.reminder_hour = ? AND (s.last_daily_on IS NULL OR s.last_daily_on != ?))
   OR (? = 1 AND s.budget_alert = 1)
   OR (? = 1 AND s.bill_alert = 1)
ORDER BY s.user_id
```

#### E. D1 查詢預算設計
- 預算提醒時段（8～22 點）涵蓋 9～11 點，帳單提醒會與預算提醒共用同一次 Cron 的 50 次額度，必須合併估算。
- **每位使用者的帳單資料以一次 `db.batch([...])` 讀取**（`countD1Queries` 將整個 batch 計為 1 次）：`asset_items`（信用卡、活存）、該卡帳單期間內的 `cashflow_logs`、`installment_plans`、`recurring_items`、`sinking_fund_items`。
- 每個裝置發送成功後 1 次 `UPDATE push_subscriptions SET sent_alerts_json = ?`；同一裝置同一輪多則提醒合併為一次寫入。
- 進入使用者迴圈前以 `canQuery(1 + 裝置數)` 檢查，額度不足時設定 `stoppedEarly` 並停止，留給下一個整點。
- **通知對象**：以 `asset_items.user_id`（資料擁有者）為準，只通知擁有者自己的裝置；共同帳本其他成員本階段不通知（避免同一張卡多人重複收到），列為後續議題。
- 測試：模擬 20 位使用者、每人 2 個裝置、同時符合預算與帳單提醒，驗證單輪 `d1Queries <= 50`、提早停下後下一小時補發、同一則不重複發送。

---

### 3.5 Package 5：Gemini AI 進階場景三部曲（`v2.29.0` ～ `v2.31.0`，拆成 3 個獨立 PR）

三個子項目皆複用 `worker/ai.ts` 既有的 `geminiGenerateJson`、`reserveAiRequest` 每日配額與 AES-GCM 金鑰機制，**0 資料庫遷移**。

#### PR 5A（`v2.29.0`）：拍發票／購買證明 → 雙寫「流水帳 ＋ 保固規格 Memo」
- **擴充 `GEMINI_QUICK_ENTRY_SCHEMA`（`shared/aiQuickEntry.ts`）**：每筆草稿新增可選 `suggestedMemo` 物件（`title`、`modelOrSpec`、`warrantyMonths`、`serialOrOrderNo`、`checklistItems`）。
- **轉成 Memo**：`Memo` 只有 `title`、`body`（Markdown）、`tags`、`linkedCashflowIds`，沒有結構化欄位，因此由新增的純函式 `buildWarrantyMemo(draft, purchaseDate)` 轉換：
  - `body` 為固定 Markdown 範本：型號／規格、序號或訂單編號、購買日、保固到期日（購買日 + `warrantyMonths`，由純函式計算，不交給 AI）、`checklistItems` 轉為 `- [ ]` 清單。
  - `tags` 固定加上 `保固`。
  - 所有欄位經 `shared/validation.ts` 的長度與格式檢查後才寫入。
- 當照片或文字包含 3C、家電、眼鏡、大型家具、年度保單／合約資訊時，AI 預覽卡該筆底部多出預設勾選的 **`[✓] 📝 同步建立保固／規格 Memo 並連結此筆帳`**（可點開微調內容）。
- **多筆草稿**：快速記帳一次可能解析出多筆，Memo 只綁定附帶 `suggestedMemo` 的那一筆；若同一張發票有多筆都帶 `suggestedMemo`，各自建立一篇 Memo。
- **寫入順序**：按下確認後，先建立 `CashFlowLog` 取得 `id`，再呼叫 `syncEngine.saveMemo` 建立 `linkedCashflowIds: [id]`、`ledgerId` 與該筆流水帳相同的 Memo。Memo 建立失敗時保留已建的流水帳，並顯示「Memo 建立失敗，可稍後從明細手動新增」。

#### PR 5B（`v2.30.0`）：「🤔 買前問問（Can I Afford This?）」衝動消費模擬器
- **流程定案：表單直填 + 單次 Gemini 請求**（每次使用只消耗 1 次每日額度）：
  1. 使用者在表單填寫品項、金額、幣別，並勾選要比較的方案（一次付清／分 3、6、12 期）。不使用 AI 解析輸入，避免多耗一次額度。
  2. 前端以 `shared/aiAffordability.ts` 純函式算出「購買前 vs 各方案」的**精確對照表**：
     - 本月剩餘可用預算變化（與每日可用金額變化）
     - 預設活存未來 30 天最低水位變化（Pkg 3 已上線時串接 `projectAccountLiquidity`；未上線時隱藏此列）
     - 緊急預備金可支撐月數變化（沿用 `shared/calculations.ts` 既有的預備金計算）
     - 進行中財務目標（`shared/goals.ts`）預估達成月份延後幾個月
  3. 將對照表中的**比例與月數變化**（不含帳戶名稱、不含絕對金額）連同品項類別交給 Gemini，依目前小狗夥伴與語氣（`shared/aiPetTalk.ts` 的 `gentle`「溫柔誇誇」／`strict`「嚴格守財」）產生一段短評與建議方案（立即買／分期買／下個月再買／先存進目標桶），以 `responseSchema` 限制建議只能是這四種之一。
  4. 對照表數字一律來自純函式，Gemini 回覆中的數字不顯示、不採用。
- 下方附「決定買了 → 帶入記帳」與「忍住了！記一筆省下來的 Memo」兩顆行動按鈕。
- 未設定金鑰、離線或額度用完時，仍顯示對照表，只是沒有 AI 短評。
- 入口：簡潔版首頁、記帳面板 AI 列與小狗夥伴快捷選單（註冊於 `featureEntries.ts`）。

#### PR 5C（`v2.31.0`）：持股頁「📷 拍券商成交／配息截圖」快速入帳
- **新增 `shared/aiStockTx.ts` ＋ `/api/ai/stock-tx`**：
  - 於 `stocksTab.ts` 頂部操作列新增「📷 拍成交／配息截圖」按鈕（未設定 AI 金鑰時隱藏）。
  - 支援台灣與海外常見券商 App 之單筆／多筆成交回報或股息入帳通知截圖。
  - `responseSchema` 解析出：`ticker`、`market`（`TW` / `US` / `UK` / `JP` / `unknown`）、`txType`（`buy` / `sell` / `cash_dividend` / `stock_dividend`，與 `StockTransactionType` 一致）、`date`、`shares`、`grossAmount`、`fee`、`tax`、`currency`。
- **金額口徑**：AI 只回傳原始欄位，由純函式換算成 `StockTransaction.totalAmount`，與現有型別定義一致：
  - `buy`：成本 = 成交金額 + 手續費（含費用總成本）
  - `sell`：淨收入 = 成交金額 − 手續費 − 交易稅
  - `cash_dividend`：淨入帳（扣除二代健保等費用後）；`shares = 0`
  - `stock_dividend`：`shares` 為配發股數，`totalAmount = 0`
  - `fee` 欄位存手續費與稅費合計，供顯示。
- **日期**：民國年轉西元由純函式處理（例如 `113/12/04` → `2024-12-04`），不交給 AI。
- **代號比對**：純函式正規化後比對現有持股 `assetItems.ticker`：台股去掉 `.TW` / `.TWO` 後綴比對數字代號（`2330` 對應 `2330.TW`），美股不分大小寫，其他市場比對完整代號。比對不到時提示「新增持股並入帳」，新持股的幣別依 `market` 預設，使用者可在預覽中修改。
- 顯示草稿預覽清單，確認後寫入 `stock_transactions`（可選連動活存，透過既有 `linkedCashflowId` 機制建立流水帳）。

---

### 3.6 Package 6：月度財務回顧故事卡匯出（`v2.32.0`）

- **模組位置**：`shared/monthlyWrapped.ts`（純資料彙整）＋ `web/src/ui/monthlyWrappedImage.ts`（Canvas 2D 高解析繪製，參考 `utilitySheetImage.ts` 的 DPR 縮放與 Web Share `navigator.share({ files })` 實作；不支援分享時改為下載 PNG）。
- **卡片內容（`1080 × 1440` 3:4 比例，支援淺色與深色兩款底圖）**：
  - 月份標題與「金流嶼」品牌徽章
  - 本月真實儲蓄率、預算達成狀態、🌱 無消費天數（複用 Pkg 1 的 `computeMonthDailyCalendar`）
  - 消費結構 Top 3 圓環比例（複用 Pkg 1 的 `computeTopExpenseCategories`）
  - 小狗夥伴當月代表插圖 ＋ 一句月度總評（內建文案，不呼叫 AI）
  - **隱私開關（預設開啟「隱藏絕對金額」）**：開啟時整張圖僅呈現百分比、天數與成長箭頭，完全不露出收入與資產絕對數字。
- **離線圖片備援**：`vite.config.ts` 的 `swPrecachePlugin` 刻意不預快取 `pet/<skin>/` 下的其他夥伴圖檔。繪圖前先 `await` 載入目前夥伴的圖片，失敗時改用已預快取的預設夥伴圖或純文字徽章，不能讓匯出失敗。
- **字型**：Canvas 使用系統字型堆疊，繪製前 `await document.fonts.ready`。
- **入口**：總覽頁月份列旁「🖼️ 月度回顧卡」按鈕（與簡潔版「更多」／月底首頁提示），註冊於 `featureEntries.ts`。

---

### 3.7 Package 7：前端 Code Splitting 動態分包加速（`v2.33.0`）

- **現況（`v2.24.0` 實測 `npm run build:web`）**：單一 `index-*.js` 約 **893 KB**（gzip 約 271 KB），CSS 約 105 KB。Pkg 1～6 合併後還會再增加。
- **步驟 0：量測**。開工時先加入 bundle 分析（例如 `rollup-plugin-visualizer`，只在分析指令啟用），列出各模組大小，再依實測訂定首屏主包目標。暫定目標：首屏主包比切分前**減少 35% 以上**，並寫進 PR 說明。
- **步驟 1：先解開跨模組靜態依賴**（只改 `main.ts` 切不出 chunk，因為下列模組被首屏模組靜態匯入）：
  - `memoUi.ts` 被 `logTab.ts`（`createCashflowMemoBadge`）、`homeTab.ts`（`renderHomeMemos`）、`cashflowEditUi.ts`（`createRelatedMemosSection`）靜態匯入 → 把這三個小函式抽到新的輕量模組（例如 `memoWidgets.ts`），`memoUi.ts` 的完整編輯介面才能延遲載入。
  - `aiHealthUi.ts` 被 `overviewTab.ts`（`renderAiHealthCard`）與 `aiUi.ts` 靜態匯入；`aiAskUi.ts` 被 `aiUi.ts` 靜態匯入 → 卡片渲染抽出，開啟彈窗改為 `await import()`。
  - `stocksTab.ts`（含 `stockCharts.ts`、`dividendCalendarUi.ts`、`rebalanceUi.ts`）只由 `main.ts` 匯入，可直接切分。
  - 每個抽出步驟單獨 commit，並以 `npm run build:web` 確認 chunk 確實分離。
- **步驟 2：切分邊界（`web/src/main.ts` ＆ `vite.config.ts`）**：
  1. `chunk-stocks`：`stocksTab.ts`、`stockCharts.ts`、`dividendCalendarUi.ts`、`rebalanceUi.ts`（首次切到持股頁時載入）。
  2. `chunk-tools-extra`：`utilityTab.ts`、`utilitySheetImage.ts`、`cashSplitUi.ts`、`memoUi.ts`（完整介面）、`monthlyWrappedImage.ts`。
  3. `chunk-ai-modals`：`aiAskUi.ts`、`aiHealthUi.ts`（彈窗部分）、`aiMeterUi.ts`，以及 Pkg 5 新增的彈窗。
  - 載入期間顯示骨架畫面；分頁切換時若 chunk 尚未載入完成，不可出現空白頁。
- **離線安全性**：
  - `swPrecachePlugin()` 的 `closeBundle` 會遞迴掃描 `dist/web/` 所有產出檔案（排除 `.map` 與非預設夥伴圖）並寫入 `self.__PRECACHE_MANIFEST__`，因此 Service Worker 安裝完成即預快取所有分包，離線時切換分頁與彈窗不需網路。
  - **版本切換風險**：`sw.js` 在新版啟用時會刪除舊 cache。若使用者在另一個分頁還開著舊版頁面，之後該頁 `import()` 舊 hash 的 chunk 會失敗。須加入：
    - 監聽 `vite:preloadError` 與動態 `import()` 的錯誤，顯示「已有新版本，重新整理即可」並提供一鍵重新載入（避免無限重載：同一 session 只自動重載一次）。
- **新增 E2E 驗證**：於 `tests/e2e/pwa-offline.e2e.mjs` 斷網狀態下逐一開啟持股頁、水電匯出圖片、Memo 與 AI 彈窗，確認動態 `import()` 全部命中快取無報錯。

#### v2.33.0 實作量測

`npm run build:web:analyze` 列出各分包的模組大小，並加總入口與靜態依賴。以下使用正式產物，以十進位 kB 計算。

| 首屏 JavaScript | v2.32.0 | v2.33.0 | 降幅 |
| --- | ---: | ---: | ---: |
| 壓縮前 | 951.8 kB | 590.8 kB | 37.9% |
| Gzip | 293.5 kB | 187.1 kB | 36.3% |

資產、總覽、固定收支／攤提、同步衝突與說明也改成使用時載入。遇到舊分包失效時會顯示重新整理按鈕，由使用者決定何時重新整理，以保留正在操作的畫面。

---

## 4. 建議執行順序與驗收清單

建議採 **「先打磨高頻介面 → 再補齊現金流預警與推播 → 接著挑喜歡的 AI 單元 → 最後做分包最佳化」** 的節奏推進：

1. **第一波（最有感日常體驗）**：執行 **Pkg 1（`v2.25.0` 首頁與明細升級）** ＋ **Pkg 2（`v2.26.0` 資產頁折疊瘦身）**。
2. **第二波（主動防呆管家）**：執行 **Pkg 3（`v2.27.0` 未來 30 天活存水位預警）** → 穩定後接 **Pkg 4（`v2.28.0` 帳單到期推播）**。
3. **第三波（AI 與分享亮點，可任選順序）**：依需求挑選 **Pkg 5A / 5B / 5C** 與 **Pkg 6（月度回顧圖卡）**。5B 若在 Pkg 3 之後做，可直接串接活存水位。
4. **收尾最佳化**：待上述 UI 穩定合併後，單獨執行 **Pkg 7（`v2.33.0` Code Splitting）**。

**每一個 PR 合併前必跑驗收指令**：
```bash
cd cloudflare-pwa
npm run typecheck
npm test
npm run build:web
# 涉及雙介面入口或 Service Worker 分包時加跑：
npm run test:e2e
```

**每一個 PR 須同步更新**：`package.json` 版號、`web/src/version.ts`（版本與 changelog；有 migration 時含 `DB_SCHEMA_VERSION`）、`helpGuideUi.ts` 中受影響的說明。

---

## 5. 後續議題（不在本藍圖範圍）

- 信用卡指定扣款帳戶欄位（需 migration），讓 Pkg 3 的卡費不必一律歸入預設活存。
- 共同帳本成員的帳單推播（決定通知對象與去重方式）。
- 貸款與固定支出的明確關聯欄位，取代 Pkg 3 的金額／日期比對去重。
