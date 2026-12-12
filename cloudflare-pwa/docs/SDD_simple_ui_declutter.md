# SDD：簡潔版 UI 減法與頻率分層優化（Pkg M）

> **適用範圍**：僅限 `cloudflare-pwa/` 的簡潔版（`:root[data-ui="simple"]`），不動根目錄 GAS 專案、不改資料庫與同步協定、**經典版（`classic`）畫面與行為不變**
> **基準版本**：`v2.60.1`（`DB_SCHEMA_VERSION = '0041'`）
> **工作包代號**：Pkg M，分三個獨立 PR 依序落地：
> - **M1**：「＋記一筆」首層減法與預設收合 ＋「更多」頁依頻率重組與工具子頁去雜訊；
> - **M2**：首頁（`#tab-home`）區塊瘦身、AI／問答膠囊列與情境提醒整合；
> - **M3**：持股頁看盤優先（圖表下移收合）、資產頁消除雙重清單、明細頁收合日期預設列。
>
> **版本**：M1、M2、M3 各取實作時的下一個 minor 或 patch 版本（例如 `v2.61.0`～`v2.63.0`），`VERSION_HIGHLIGHTS` 註明「不需要資料庫遷移」。
> **狀態**：M1 已實作（`v2.62.0`，PR #119）、M2 已實作（`v2.63.0`，PR #120、#121）、M3 已實作（`v2.64.0`，PR #122）。審核紀錄見 PR #116、#117。

---

## 0. 背景與問題診斷

### 0.1 現況

簡潔版自 `v2.2.0` 引入時，設計初衷是「共用同一份資料與邏輯，只保留日常最核心的記帳與速覽動線，把進階欄位收進『更多選項』、把低頻工具收進右上角『更多』」。但從 `v2.2` 一路擴充至 `v2.60.1`（41 個登記功能入口與多項 AI 入口）後，新功能多半直接平鋪加進各分頁，出現四個結構性混亂：

1. **首頁（`#tab-home`）從「3 個區塊」膨脹到最多「15～16 個區塊」**：
   - 依序堆疊了：標題、`#homeLedgerBar`、本月可花 Hero 卡、`#homeAiBar`（最多 4 顆大按鈕：說一句話、拍收據、問問帳本、月度財務健檢）、`#homeMonthlyWrappedBtn`、`#homeMonthCloseBtn`、`#homeTaxSeasonBanner`、`#homeForecastWarnings`、`#homeInsightsCard`、`#homeStats`（收入／總支出／儲蓄率）、獨立佔滿整列的 `#homeAffordabilityBtn`（買前問問）、`#homeExpenseCategories`、`#homeCategoryBudgets`、`#homeMemoBlock`（含常駐虛線 `＋ Memo` 大按鈕）、`#homeRecentList`（最近 5 筆交易）、`#homeOverviewLink`。
   - **月底至月初橫幅塞車**：每逢月底／月初，健檢、回顧卡、月結、異常留意與活存預警會同時出現 5～6 張全寬卡片或按鈕，把日常最常核對的「最近 5 筆交易」擠到兩三個螢幕以下。
   - **入口分裂**：Hero 下方已有 `#homeAiBar`，中段又插了一顆全寬 `#homeAffordabilityBtn`。

2. **「＋記一筆」底部面板（`#quickAddSheet`）預設全展開，失去簡潔初衷**：
   - `web/src/main.ts` 的 `ctx.openQuickAdd` 自 `v2.6.0` 起每次開啟都強制執行 `expenseForm.classList.add('qa-expanded')`，導致所有 `.qa-advanced` 進階欄位預設全開。
   - 原因追溯：`#logSavingsField`（連動活存／信用卡）當初被標上 `.qa-advanced`，而日常記帳幾乎每筆都需要選刷哪張卡或扣哪個帳戶；為了不用每次點開「更多選項」，改為預設全開，結果把**第二排重複的交易類型（`#logTypeChips`）**、`+100/+500/+1000`、備註、固定自動入帳、拆帳、存範本也全部攤在畫面上，連同未隱藏的 `#entryAffordabilityBtn`（買前問問）與 `#openCategoryRulesBtn`（自動規則），整個面板高達十餘層控制項。

3. **「更多」頁（`#tab-more`）23 列扁平排長龍，高低頻倒置**：
   - `web/src/ui/featureEntries.ts` 目前僅分 3 組（`automation` 5 項、`planning` **13 項**、`account` 5 項）。
   - `planning` 依功能開發先後排列，導致一年才用一次的「年度回顧長圖」「股利稅務試算」「保單總覽」排在最上方，而日常聚餐或隨手記會用的「代墊與拆帳」「Memo 快速筆記」反而埋在第 9、11 列。
   - `recurring`（固定收支）與 `subscription_radar`（訂閱雷達）在 `MORE_ACTIONS` 點進去完全是同一個畫面（`openToolsSubtab(ctx, 'recurring')`），卻佔了兩列。
   - 從「更多」點進固定收支、大額攤提、Memo 等工具（`#tab-tools`）時，頂部仍露出經典版擁擠的 5 格子分頁列（`#toolsSubtabBar`），破壞單一工具頁的簡潔感。

4. **「持股」頁、「資產」頁與「明細」頁存在重複清單與低頻按鈕干擾**：
   - **持股頁（`#tab-stocks`）**：簡潔版與經典版完全相同，未做任何減法。使用者點進「持股」想看股價與損益，必須先滑過「總市值卡 → 配置圖 → 配息月曆大卡 → `💰 股利稅務試算`（一年用一次）→ 再平衡大卡 → 雙重更新報價按鈕」才看得到第一檔持股。
   - **資產頁（`#tab-assets`）**：簡潔版上方已放置 `#simpleStocksRow`（投資持股摘要捷徑）與 `#simpleAccountsRow`（現金與活存摘要捷徑，點擊進入 `#tab-accounts` 專頁），但往下滑又重複渲染完整的 `#savingsAccountsList` 與 `#assetInvestmentsSection` 列表，且內嵌 `#openCardPickerBtn`、`#openInsuranceBtn` 與預設展開的 12 個月歷史快照文字列表。
   - **明細頁（`#tab-log`）**：上方同時常駐 `#ledgerDatePresetRow`（本月／近 3 月／今年／全部／自訂）與 `#ledgerMonthNav`（`‹ YYYY-MM ›`）兩排時間控制項，列表標題旁還常駐低頻批次工具 `#ledgerEinvoiceImportBtn`（`🧾 匯入發票`）。

### 0.2 目標

1. 依 **「每日高頻 ／ 每週每月中頻 ／ 情境觸發 ／ 年度與設定低頻」** 四層邏輯重整簡潔版資訊層級。
2. 讓「＋記一筆」恢復**預設收合進階欄位**，同時將高頻必選的「連動活存／信用卡」提回首層，達成 3 秒內完成日常記帳。
3. 消除首頁、資產頁、持股頁、明細頁與更多頁的重複入口與低頻常駐按鈕，確保每個核心分頁第一屏都聚焦在最常看的資訊。
4. 全程**不影響經典版**、不刪減任何既有功能、不新增資料庫遷移或網路請求。

### 0.3 非目標

- 不修改經典版（`:root[data-ui="classic"]`）的任何排版、入口位置或預設展開狀態。
- 不修改 `shared/` 的任何財務計算公式、`worker/` API 或 D1 資料表結構。
- 不改變底部導覽列（`首頁 ／ 明細 ／ ＋記一筆 ／ 持股 ／ 資產`）與右上角「更多」的第一層骨架。

---

## 1. 硬性架構準則（全階段共通不變量）

1. **經典版零退化**：
   - CSS 隱藏與排版覆寫一律冠上 `:root[data-ui="simple"]` 選擇器；
   - TypeScript 行為差異一律以 `getCurrentUiVariant() === 'simple'` 判斷，或僅作用於簡潔版專屬容器（`#tab-home`、`#tab-more`、`#quickAddSheet`）。
2. **雙介面功能可達性守恆（Feature Entry Parity）**：
   - `web/src/ui/featureEntries.ts` 的每一筆 `FeatureEntry` 在經典版與簡潔版皆維持有效且可實際點擊到達的入口；
   - 在簡潔版某分頁隱藏某顆次要按鈕前（如記帳表單內的 `#openCategoryRulesBtn`、持股頁的 `#openDividendTaxBtn`、資產頁的 `#openCardPickerBtn`／`#openInsuranceBtn`、明細頁的 `#ledgerEinvoiceImportBtn`），必須確認該功能在 `featureEntries.ts` 的 `simple` 入口本就指向 `more` 或其他簡潔版主要位置；
   - 每個 PR 必須通過 `tests/feature-entries.test.ts` 與 `tests/e2e/ui-variants.e2e.mjs`（含 `classic` 與 `simple` 全路徑點擊）。
3. **本機儲存無敏感資訊守恆（相容 `Pkg L`）**：
   - 新增的介面折疊記憶 key（如持股分析區收合狀態）僅儲存 `'0'`／`'1'` 布林偏好，命名以 `finance_` 開頭，絕不寫入任何金額、品名或帳本名稱。
4. **首屏分包守恆**：
   - 不新增從首屏主包到延遲載入模組（`chunk-stocks`、`chunk-tools`、`chunk-ai-modals` 等）的靜態 `import`；每個 PR 以 `npm run build:web` 驗證首屏 bundle 不膨脹。
5. **隱私遮罩與無障礙守恆**：
   - 所有新增或合併後的提示字串（如合併後的「固定收支與訂閱」右側摘要）在 `ctx.state.masked === true` 時一律遮蔽金額；
   - 收合元件一律使用原生 `<details>`／`<summary>` 或維護正確的 `aria-expanded` 屬性，觸控點擊目標維持最小高度 `>= 36px`（主要列 `>= 44px`）。

---

## 2. 功能頻率四層分級表

| 層級 | 頻率定義 | 涵蓋功能 | 簡潔版放置原則 |
| --- | --- | --- | --- |
| **L1 每日高頻** | 每天開 App 必看或必操作 | 本月可花預算、收支三格統計、最近 5 筆交易、記一筆（類型／金額／分類／**連動帳戶或信用卡**／日期與品名／AI 一句話與拍收據）、流水帳列表與月曆、持股清單與總市值、整合淨資產與走勢圖 | 各主頁**第一屏直達**、記一筆**首層常駐（免點展開）** |
| **L2 每週／每月中頻** | 聚餐拆帳、隨手筆記、對帳、月底例行 | 代墊與拆帳、Memo 快速筆記、買前問問、問問帳本、刷卡選卡小幫手、匯入電子發票、隨手計算機、月結對帳精靈、固定收支（含訂閱雷達）、大額攤提、預算設定、專案與旅遊標籤 | 集中在 **「更多」頁上半部（常用工具 ／ 每月帳務）**；首頁僅保留輕量膠囊快捷 |
| **L3 情境／季節觸發** | 僅在特定日期區間或資料異常時才有意義 | 月底／月初（月結、月度回顧卡、AI 月度健檢）、5 月報稅季股利提示、未來 30 天活存不足預警、異常與漲價留意、超支分類信封 | **平時完全隱藏（0 高度）**；觸發時在首頁整合為緊湊提醒區，避免多張全寬橫幅洗版 |
| **L4 每季／年度／設定低頻** | 初次設定後極少更動，或一年僅檢視 1～2 次 | 年度回顧長圖、月度回顧卡（非月底主動開啟）、財務目標、股利稅務試算、保單總覽、現金分配計算機、5F／6F 水電分攤、帳本與共享管理、多幣別匯率設定、自動分類規則、帳號安全／配色／備份、使用說明、介面版本切換 | 從各主頁與記帳表單移除常駐按鈕；收納於 **「更多」頁設定區與底部預設收合的「年度與進階工具」** |

---

## 3. Pkg M1：「＋記一筆」首層減法與「更多」頁重整

### 3.1 「＋記一筆」底部面板（`#quickAddSheet` / `#expenseForm`）

#### A. 欄位層級調整（`web/index.html`、`web/src/styles.css`）

1. **「連動活存／信用卡」（`#logSavingsField`）提回首層**：
   - 移除 `web/index.html` 中 `#logSavingsField` 的 `qa-advanced` class，使其在簡潔版預設收合狀態下依然顯示於分類與日期之間（連同既有刷卡回饋推薦條 `#cardRecommendBar` 與餘額變化預覽 `#savingsDeltaPreview`）。
   - 當目前帳本完全沒有任何可連動活存帳戶與信用卡時（`#logSavingsChips` 無選項或僅有「不連動」單一空態），簡潔版自動隱藏 `#logSavingsField`，為純現金記帳使用者再省下一區塊高度。
2. **簡潔版隱藏表單內的重複跨頁入口**：
   - 在 `:root[data-ui="simple"]` 隱藏 `#entryAffordabilityBtn`（`🤔 買前問問`，簡潔版入口為首頁 `#homeAffordabilityBtn` 與更多頁）及 `#openCategoryRulesBtn`（`⚙️ 自動規則`，簡潔版入口為更多頁；當輸入品名實際命中規則時，`#logRuleAppliedBar` 與 `#logRuleSavePrompt` 仍照常顯示）。
   - `#qaFxBtn`（`💱 幣別／匯率`）加上 `qa-advanced` class：首層保留 `#logCurrencySeg`（已啟用幣別切換）與 `#fxPreview`（外幣折合台幣即時預覽），需要新增幣別或改匯率時展開「更多選項」或從「更多」頁進入即可。
3. **「更多選項」（`.qa-advanced`）收納範圍**：
   - 細分交易類型（`#logTypeChips`：稅金／大額、固定支出補登等）與對應攤提（`#logSinkingField`）；
   - 快捷加總鍵（`+100`、`+500`、`+1000`）；
   - 備註與 `#專案標籤` 候選晶片（`#noteInput`、`#noteTagChips`）；
   - 設為每月固定自動入帳（`#recurringToggleBox`）；
   - `拆帳`（`#openSplitExpenseBtn`）、`☆ 存範本`（`#saveAsTemplateBtn`）與 `💱 幣別／匯率`（`#qaFxBtn`）。

#### B. 預設收合與智慧自動展開（`web/src/main.ts`）

- 修改 `ctx.openQuickAdd`（目前位於 `main.ts` 約第 1075 行）：
  - **一般新增時預設收合**：移除原本強制展開的 `expenseForm.classList.add('qa-expanded')`，改為預設不加 `qa-expanded`（`aria-expanded="false"`）。
  - **智慧自動展開條件**（防止複製舊帳或外部帶入時藏住已有值的欄位）：開啟面板時若滿足下列任一條件，自動加上 `qa-expanded` 並設 `aria-expanded="true"`：
    1. `#noteInput` 有非空字串；
    2. `#makeRecurringCheckbox` 為勾選狀態；
    3. `ctx.state.logType` 為首層三段切換無法直接表達的進階類型（如 `'稅金與大額'`、`'固定支出'`、`'固定收入'`、`'訂閱扣款'`）。
  - **判斷時機不只在開啟時**：上述條件抽成單一函式（例如 `syncQuickAddExpansion(ctx)`），除了 `openQuickAdd` 開啟面板時呼叫，**凡是在面板已開啟後改寫表單的流程，寫入完成後都要再呼叫一次**。目前已知的是「帶入表單」範本（`web/src/ui/quickTemplatesUi.ts` 的 Fill form 分支，會寫入 `ctx.state.logType` 與 `#noteInput`）：若只在開啟時判斷，使用者會在首層只看到「日常花費」的情況下把「稅金與大額」存出去。此函式**只負責自動展開、不會自動收合**，使用者手動展開的狀態不受影響；`#qaMoreSummary` 的已填提示也一併更新。
  - **複製舊帳的既有行為不變**：`web/src/ui/logTab.ts` 的複製流程會清空 `#noteInput` 並取消勾選 `#makeRecurringCheckbox`，因此複製時只會因條件 3（進階類型）自動展開；本包不改為「複製時帶入備註」。
  - **未送出的表單值**：`openQuickAdd` 不會清空表單，上次關閉面板時未送出的備註或固定入帳勾選會保留，下次開啟時依條件 1、2 自動展開，讓使用者看得到殘留值（此為預期行為）。
  - **動態摘要（`#qaMoreSummary`）**：現有文字為 `類型、帳戶、備註、拆帳、範本`；「帳戶」提回首層後，收合時預設改顯示 `類型、備註、拆帳、範本、幣別`（「固定入帳」僅部分類型才出現，不列入預設文字）；若當次展開填寫了備註或勾選固定入帳後又手動收合，摘要改以醒目色顯示已填項目（例如 `已填備註 · 已勾選固定入帳`），避免忘記。

### 3.2 「更多」頁重組（`web/src/ui/featureEntries.ts`、`web/src/ui/moreTab.ts`）

#### A. 分組定義擴充為 4 組

將 `MoreGroup` 由 `'automation' | 'planning' | 'account'` 調整為依頻率排列的 4 組：

```ts
export type MoreGroup = 'frequent' | 'monthly' | 'account' | 'low_freq';

export const MORE_GROUP_TITLES: Record<MoreGroup, string> = {
  frequent: '常用工具',
  monthly: '每月帳務與預算',
  account: '帳本與系統設定',
  low_freq: '年度與進階工具',
};
```

各組項目與固定順序如下（`buildMoreEntries` 依 `MORE_GROUP_ORDER = ['frequent', 'monthly', 'account', 'low_freq']` 建立，不再受 `FEATURE_ENTRIES` 宣告先後影響分組順序）：

| 分組 | 呈現形式 | 包含項目（依序） |
| --- | --- | --- |
| **1. 常用工具**（`frequent`） | 預設展開清單 | 1. `splits`（代墊與拆帳，補上右側未結清筆數／金額提示 `moreSplitsHint`）<br>2. `memo`（Memo 快速筆記，補上右側筆記數提示 `moreMemoHint`）<br>3. `card_picker`（刷卡選卡小幫手）<br>4. `einvoice_import`（匯入電子發票）<br>5. `calculator`（計算機） |
| **2. 每月帳務與預算**（`monthly`） | 預設展開清單 | 1. `month_close`（月結對帳精靈）<br>2. `recurring`（更名為「**固定收支與訂閱**」，整併訂閱雷達提示）<br>3. `sinking`（大額攤提）<br>4. `budget_settings`（預算與緊急預備金）<br>5. `projects`（專案與旅遊標籤） |
| **3. 帳本與系統設定**（`account`） | 預設展開清單 | 1. `ledgers`（帳本與共享）<br>2. `fx`（多幣別與匯率）<br>3. `category_rules`（自動分類規則，自原規劃組移入設定組）<br>4. `settings`（帳號、安全、配色與備份）<br>5. `help`（使用說明） |
| **4. 年度與進階工具**（`low_freq`） | **預設收合** `<details class="more-fold" id="moreLowFreqFold">`（記憶展開偏好於 `finance_more_low_freq_open_v1`） | 1. `monthly_wrapped`（月度回顧卡）<br>2. `yearly_wrapped`（年度回顧長圖）<br>3. `goals`（財務目標）<br>4. `dividend_tax`（股利稅務試算）<br>5. `insurance`（保單總覽）<br>6. `cash_split`（現金分配計算機）<br>7. `utility`（5F／6F 水電分攤，依帳號 `showUtilityTab` 權限顯示） |

#### B. 合併重複的「訂閱雷達」列

- 現況：`recurring` 與 `subscription_radar` 在 `moreTab.ts` 皆執行 `openToolsSubtab(ctx, 'recurring')`。
- 改動：
  1. `featureEntries.ts` 中 `subscription_radar` 的 `simple` 改為 `{ kind: 'element', tab: 'tools', elementId: 'subscriptionRadarCard' }`（由 `recurring` 進入 `#tab-tools` 時即在同頁頂部可見，`tests/feature-entries.test.ts` 的 `reachable` 與 `element` 檢查完全相容）。
  2. `moreTab.ts` 的 `moreRecurringHint` 合併兩者資訊：若有免費試用中項目，顯示 `${activeRecurring} 項 · ${radar.trials.length} 項試用中`；否則若有訂閱月均金額，顯示 `${activeRecurring} 項 · 訂閱 ${fmtMoney(radar.monthlyTotalTwd, masked, '')}/月`。

#### C. 介面版本切換卡瘦身

- `#tab-more` 最底部的 `.ui-variant-card` 改為單列左右排版（左側文字「介面版本」，右側 `#moreUiVariantSeg`），移除兩行常駐解釋文字，切換時既有的 Toast（`已切換為經典版`）已足夠回饋。

### 3.3 工具子頁（`#tab-tools`）在簡潔版隱藏 5 格切換列

- 在 `web/src/styles.css` 新增 `:root[data-ui="simple"] #toolsSubtabBar { display: none; }`（DOM 保留，`openToolsSubtab` 內的 `.click()` 不受影響）。
- 點擊 `#toolsSubtabBar [data-tools-sub]` 時，同步將 `#tab-tools .simple-subhead-title` 文字更新為該子分頁對應標題（`固定收支與訂閱`、`大額攤提`、`5F／6F 水電分攤`、`現金分配計算機`、`Memo 快速筆記`），讓使用者從「更多」進入任一工具時看到的是乾淨的單一功能頁與返回鍵。

---

## 4. Pkg M2：首頁（`#tab-home`）減法與情境提醒整合

### 4.1 首頁區塊新順序（最近交易上提至第一屏）

將 `web/index.html` 中 `#tab-home` 的垂直結構重排為：

```
1. 頁面標題「首頁」
2. #homeLedgerBar（僅在啟用帳本數 > 1 或有共享帳本時顯示；單一預設帳本時於簡潔版自動隱藏）
3. .home-hero（本月還可以花 / 淨結餘主卡）
4. #homeQuickBar（單排橫滑快捷膠囊列：AI 記帳、拍收據、問帳本、買前問問）
5. #homeRemindersBar + 條件式警示（月底月結／回顧／健檢晶片列、報稅季、活存不足預警、異常留意卡 —— 平時全空 0 高度）
6. #homeStats（收入 ／ 總支出 ／ 儲蓄率 三格統計）
7. 「最近交易」標題 + #homeRecentList（最近 5 筆交易 + 全部明細）  ⬅ 上提至此！
8. 本月消費結構（#homeExpenseCategories 分類色條 + #homeCategoryBudgets 警戒子預算）
9. #homeMemoBlock（僅在有置頂 Memo 時顯示）
10. #homeOverviewLink（年度趨勢與大項統計入口卡）
```

### 4.2 AI 與買前問問整併為單排膠囊列（`#homeQuickBar`）

- 修改 `web/src/ui/aiUi.ts` 的 `initAiHomeEntry` 與 `web/index.html` 的 `#homeAffordabilityBtn`：
  - 在 `.home-hero` 下方建立單排橫向膠囊容器 `#homeQuickBar`（`display: flex; gap: 8px; overflow-x: auto`），並將 `#homeAffordabilityBtn` 放入此列末端（保留原 id `#homeAffordabilityBtn`，確保 `featureEntries.ts` 與 `bindAffordabilityEntries` 不變）。
  - 當 `isAiQuickEntryReady() === true` 時，於 `#homeAffordabilityBtn` 前方渲染精簡膠囊按鈕（保留原 id）：
    - `#homeAiTextBtn`：`✨ 一句話記帳`
    - `#homeAiPhotoBtn`：`📷 拍收據`
    - `#homeAiAskBtn`：`🔎 問問帳本`
  - 移除原本膠囊內的雙行範例副標題（如 `例如「午餐 120、捷運 30」`），使整組快捷區從原本近 180px 高度濃縮為 **單行 38px 膠囊列**（範例文字點進彈窗／輸入框 placeholder 原本就看得到）。
  - 當 AI 未設定且 `setupTipVisible()` 為真時，設定提示卡顯示於 `#homeQuickBar` 下方，關閉後不再佔位。

### 4.3 月底／月初週期性入口合併（`#homeRemindersBar`）

- 將以下三個「月底～月初限定」按鈕統一收進 `#homeRemindersBar`（`display: flex; flex-wrap: wrap; gap: 8px`，內部無可見子元素時 `hidden = true`）：
  1. `#homeMonthCloseBtn`（`🧾 M 月月結` / `✓ M 月已月結`）
  2. `#homeMonthlyWrappedBtn`（`🖼️ 月度回顧卡`，月底最後 3 天顯示）
  3. `#homeAiHealthBtn`（`🩺 M 月財務健檢`，每月 25 日後～次月 7 日且已設定 AI 時顯示，由 `aiUi.ts` 掛入 `#homeRemindersBar`）
- 效果：平時（每月 8～24 日）此區完全不佔高度；到了月底，三顆按鈕會並排成緊湊的一列（或兩列）晶片，不再連排三張全寬大按鈕。

### 4.3a 條件式警示卡的優先順序與收合

§4.3 只壓縮了三個週期性入口；`#homeTaxSeasonBanner`（報稅季）、`#homeForecastWarnings`（未來 30 天活存不足）、`#homeInsightsCard`（異常與漲價留意）仍是全寬卡片，三者同時觸發時依舊會把最近交易推出首屏。簡潔版規則如下（經典版不變）：

1. **優先順序**（風險高者優先）：① `#homeForecastWarnings`（活存不足，可能造成扣款失敗）→ ② `#homeInsightsCard`（異常與漲價）→ ③ `#homeTaxSeasonBanner`（報稅季提醒）。
2. **同時只展開一張**：已觸發的警示中，只有優先順序最高的一張以完整卡片顯示；其餘改以緊湊晶片附加在 `#homeRemindersBar` 尾端（例如 `⚠️ 異常留意 2 項`、`📅 報稅季提醒`），晶片高度與週期性晶片一致。
3. **點晶片切換**：點擊晶片後展開該張卡片，原本展開的那張收合為晶片；切換只存在記憶體，不寫入 `localStorage`。**重新渲染首頁時保留使用者點開的那一張**（實作時修訂：切換金額遮罩等操作也會重新渲染首頁，若每次都重設，使用者剛點開的卡會立刻被收回）；被選的卡片不再觸發時，自動退回優先順序最高的已觸發警示；重新整理頁面後回到預設。
4. **元素 id 不變**：三張卡片保留原 id 與原渲染函式（`renderCashflowForecast`、`renderInsightsCard`、報稅季橫幅），只由容器決定顯示完整卡片或晶片；`featureEntries.ts` 中 `insights` 的簡潔版入口 `homeInsightsCard` 不變。
5. **狀態變動時重新同步，不只在首頁渲染時計算**：展開哪一張、哪些縮成晶片，由單一函式（例如 `syncHomeAlerts()`）計算。函式分開追蹤兩種狀態，不可混用：
   - **是否觸發**：由各警示自己的渲染結果決定（卡片有內容，且不是因為使用者關閉或停用而隱藏）。
   - **目前是否展開**：由同步函式決定，例如在卡片上加 `data-alert-collapsed` 屬性或 class 來收成晶片。**不可**直接改寫警示自己用來表示「沒有觸發」的 `hidden`。否則收成晶片的警示在下次同步時會被誤判為未觸發，再也切不回完整卡片。

   以下時機都要呼叫這個函式，確保任何時候最多只有一張完整卡，也沒有過期晶片：
   - 首頁渲染完成時。
   - **異常留意卡延遲載入完成時**：`web/src/ui/insightsEntry.ts` 的 `renderInsightsCard` 會在首頁首次渲染後，於閒置時才載入模組並渲染。載入完成後必須再同步一次，否則可能與活存不足卡同時以完整卡片出現；
   - **使用者關閉或停用某項警示時**：例如報稅提示的 ✕（`homeTab.ts` 關閉後設 `banner.hidden = true`）、異常留意在設定中停用。關閉後要移除對應晶片；若關閉的是目前展開的卡，改由下一順位展開；
   - 活存不足預警因資料變動（記帳、轉帳補款）而出現或消失時，也就是 `renderCashflowForecast` 重繪 `#homeForecastWarnings` 之後。
   - 實作上可在容器上使用 `MutationObserver` 監看三張卡片的 `hidden` 與子節點變化，或在上述各渲染函式結尾呼叫同步函式；兩者擇一，但不可只依賴首頁渲染當下的狀態。
6. **活存不足多列時的高度上限**：`#homeForecastWarnings` 會為每個不足的帳戶各畫一列。展開時最多顯示 1 列，其餘以 `另有 N 個帳戶不足 ›` 一行文字收合（點擊展開全部）；縮成晶片時顯示 `⚠️ 活存不足 N 個帳戶`。
7. **首屏驗收基準**：在 390×844 手機視窗（`ui-variants.e2e.mjs` 預設視窗）、月底三顆週期性晶片與三種警示同時觸發、**兩個以上活存帳戶同時不足**、AI 已設定的情況下，`#homeRecentList` 第一筆交易至少有一行內容位於**固定底部導覽（`#simpleNav`）上緣之上**。也就是說，第一筆交易標題文字的下緣要小於 `#simpleNav` 的 `getBoundingClientRect().top`，而不是只拿交易列上緣和視窗高度比較，因為底部導覽是 `position: fixed`，會蓋住視窗底部。

### 4.4 首頁置頂 Memo 空態不佔位（`web/src/ui/memoWidgets.ts`）

- 修改 `renderHomeMemos`：
  - 當 `!isHomeMemosEnabled()` **或目前沒有任何置頂 Memo（`pinned.length === 0`）** 時，`#homeMemoBlock` 清空並設為 `hidden = true`（移除無置頂時常駐在首頁的虛線 `#homeMemoAddBtn` 大按鈕）。
  - 當有置頂 Memo 時，照常顯示 `📌 置頂 Memo` 標題（右側提供 `＋ 新增` 與 `全部 Memo` 文字按鈕）與最多 2 張置頂卡片，並支援直接勾選待辦。

---

## 5. Pkg M3：持股頁、資產頁與明細頁去重

### 5.1 持股頁（`#tab-stocks`）：看盤優先、分析圖表下移收合

1. **簡潔版區塊順序（CSS flex `order` 或 DOM 調整，經典版維持原順序）**：
   - 簡潔版從上到下為：
     1. `.simple-page-title`（「持股」）
     2. 持股總市值 Hero 卡（含今日漲跌徽章、價差／含息淨利、配息回本條與右下角 `#stocksHeroRefreshBtn`「更新報價」）
     3. `#stocksSubtabBar`（`我的持股` ／ `觀察清單`）
     4. `.stock-toolbar`（`+ 新增持股`、`#stockScreenshotBtn`、`#reorderStocksBtn`、`#stockCardModeToggle`）
     5. `#stocksPortfolioList` ／ `#stocksWatchlistList`（**第一屏直接看到持股卡片**）
     6. 底部可收合分析區 `#stocksAnalyticsSection`
2. **移除簡潔版重複與年度低頻按鈕**：
   - `:root[data-ui="simple"] #stocksRefreshMarketBtn { display: none; }`（Hero 卡已有 `#stocksHeroRefreshBtn`）。
   - `:root[data-ui="simple"] #openDividendTaxBtn { display: none; }`（`featureEntries.ts` 的簡潔版入口已在「更多 → 股利稅務試算」，5 月報稅季另有首頁橫幅）。
3. **底部折疊分析區（`#stocksAnalyticsSection`）**：
   - 在簡潔版將 `#stocksChartCard`（持股配置圖）、`#stocksDividendCard`（配息月曆與近期除息）、`#stocksRebalanceCard`（再平衡試算）收進位於持股清單下方的 `<details class="asset-section" id="stocksAnalyticsSection">`（`<summary>` 標題：`📊 配息月曆、配置與再平衡`）。
   - 僅當至少有一張分析卡可見（即有持股資料）時才顯示 `#stocksAnalyticsSection`；簡潔版預設收合，點擊後記憶於 `localStorage` `finance_stocks_analytics_open_v1`。
   - **經典版不受影響**：在經典版不套用折疊隱藏（或透過 CSS `display: contents` 維持原本在 Hero 卡下方的展開順序）。

### 5.2 資產頁（`#tab-assets`）：消除捷徑卡與下方列表重複

1. **隱藏與上方捷徑卡重複的完整列表**：
   - 簡潔版上方已有 `#simpleAccountsRow`（顯示活存帳戶數與總額，點擊進入 `#tab-accounts` 現金與活存專頁），故在 `:root[data-ui="simple"]` 隱藏下方重複的活存區塊（包裹 `#savingsAccountsList` 的區塊）。
   - **前置條件：先搬移舊區塊獨有的兩個入口，再隱藏**。舊活存區塊有兩項操作是 `#tab-accounts` 目前沒有的，直接隱藏會讓簡潔版失去入口：
     1. **對帳校準**（`openReconcileModal`）：加到 `web/src/ui/accountsTab.ts` 活存帳戶詳情的操作列（`row.kind === 'linked_savings'` 且帳本非唯讀時，與「存入／轉出」並列）。月結精靈（`shared/monthClose.ts` 的 `monthCloseTargetMonth`）只在每月 25 日～次月 5 日開放，不能當作校準的替代入口。
     2. **排序**（`#reorderSavingsBtn`）：在 `#tab-accounts` 的活存帳戶清單提供排序（沿用 `renderReorderList` 與既有的 `reorderAssets`）。`reorderAssets` 儲存時會排除唯讀帳本的帳戶，所以顯示門檻與排序清單都**只計算可編輯的連動活存帳戶**（`!ctx.engine.isLedgerReadOnly(getEffectiveLedgerId(account))`）：至少兩個可編輯帳戶才顯示排序，排序清單也只列這些帳戶；唯讀共享帳本的帳戶保持原位、不出現在拖曳清單。這樣不會出現「一個可編輯加一個唯讀就顯示排序，拖完卻沒有任何變更」的情況。
   - 以上兩項為 M3 第一步，完成且有測試後才加入隱藏 `#savingsAccountsList` 區塊的 CSS。
   - 簡潔版上方已有 `#simpleStocksRow`（顯示持股檔數與總市值，點擊進入 `#tab-stocks`）：在 `assetsTab.ts` 建立 `autoItems` 時，簡潔版**逐筆排除** `isStockAsset(item)` 為真的項目（這些已在持股頁列出），只渲染其餘自動更新項目（例如外幣資產）；排除後為空則整個 `#assetInvestmentsSection` 隱藏。混有外幣與股票時，區塊仍顯示，但只列非股票項目。
   - 自動區的排序（`#reorderAutoAssetsBtn`）在簡潔版以排除後的清單判斷是否顯示（兩筆以上），並只對這個子集排序；`reorderAssets` 本身就是子集排序（`applySubsetReorder`），不會打亂股票的相對順序。
2. **隱藏瑣碎切換器與跨頁低頻按鈕**：
   - `:root[data-ui="simple"] #allocModeToggle { display: none; }`（簡潔版資產配置固定顯示資訊最完整的「比例＋金額」）。
   - 只隱藏切換器不夠：使用者若曾在經典版選過「比例」或「金額」（`localStorage` `finance_alloc_mode` 為 `pct`／`amt`），簡潔版會卡在單欄且無法切回。因此 `assetsTab.ts` 渲染配置磚時改用「有效模式」：`getCurrentUiVariant() === 'simple' ? 'both' : ctx.state.allocMode`。**不改寫** `ctx.state.allocMode` 與 `finance_alloc_mode`，切回經典版時保留原偏好。
   - `:root[data-ui="simple"] #openCardPickerBtn, :root[data-ui="simple"] #openInsuranceBtn { display: none; }`（兩者在 `featureEntries.ts` 的簡潔版入口皆已在「更多」頁）。
3. **歷史快照預設收合**：
   - `#assetHistorySection`（最近 12 個月快照列表）在簡潔版若 `localStorage`（`finance_assets_collapsed_v1`）尚無使用者手動展開紀錄，預設設為收合（上方已有 `#networthChartCard` 淨值走勢圖可看趨勢）。
   - 「尚無手動展開紀錄」定義為：`finance_assets_collapsed_v1` 物件（以區塊 id 為鍵、`true` 表示收合）中**沒有 `assetHistorySection` 這個鍵**；一旦有鍵，一律依其值。
   - 此 key 為兩版共用：使用者在經典版展開或收合過快照區，切到簡潔版時沿用同一偏好（預期行為，不另開簡潔版專屬 key）；經典版本身在無鍵時的預設狀態不變。

### 5.3 明細頁（`#tab-log`）：收合日期範圍列與隱藏批次匯入鈕

1. **隱藏列表頭部的 `#ledgerEinvoiceImportBtn`**：
   - `:root[data-ui="simple"] #ledgerEinvoiceImportBtn { display: none; }`（簡潔版統一從「更多 → 匯入電子發票」開啟）。
2. **收合雙重時間列（`#ledgerDatePresetRow`）**：
   - 在簡潔版，當日期範圍為預設單月（`ctx.state.ledgerSearch.datePreset === 'month'`）且篩選抽屜（`#ledgerFilterDrawer`）未展開時，隱藏 `#ledgerDatePresetRow`（`本月 / 近 3 月 / 今年 / 全部 / 自訂日期`），畫面上只留 `#ledgerMonthNav`（`‹ YYYY-MM ›` ＋ `列表／月曆`）。
   - 當使用者點擊「篩選」（展開 `#ledgerFilterDrawer`）或目前處於跨月預設（`3m`、`year`、`all`、`custom`）時，顯示 `#ledgerDatePresetRow` 讓使用者隨時切回「本月」。

---

## 6. 測試更新清單（對照現有單元與 E2E 測試）

為確保每個 PR 的 CI 一次通過，實作各階段時須同步更新以下既有測試斷言（經典版測試路徑全部保留不動）：

### M1 測試更新
1. `tests/feature-entries.test.ts`：
   - 無須放寬規則；確認 `subscription_radar` 改為 `{ kind: 'element', tab: 'tools', elementId: 'subscriptionRadarCard' }` 後所有 41 項入口檢查通過。
2. `tests/e2e/ui-variants.e2e.mjs`：
   - **記一筆面板預設收合**（原第 1586～1595 行）：
     - 改為驗證開啟 `#simpleAddBtn` 後：`#logSavingsField` 首層可見（當有連動帳戶時）、`#noteInput` 預設不可見（`更多選項 starts collapsed`）；
     - 點擊 `#qaMoreToggle` 展開後，`#noteInput` 與 `#qaFxBtn` 可見，接著繼續執行原本點擊 `#qaFxBtn` 啟用 `JPY` 的測試流程；
     - 新增一項檢查：從明細左滑「複製」一筆「稅金與大額」或「固定支出補登」類型的交易開啟記一筆面板時，`更多選項` 會智慧自動展開（§3.1 B 條件 3），且 `#logTypeChips` 顯示該類型；
     - 新增一項檢查：一般開啟時先填備註、不送出即關閉面板，再次開啟時 `更多選項` 自動展開並顯示該備註（§3.1 B 條件 1）。
     - 新增一項檢查：面板在收合狀態下，套用一個含備註且類型為「稅金與大額」的「帶入表單」範本，套用後 `更多選項` 自動展開，`#noteInput` 顯示範本備註、`#logTypeChips` 顯示「稅金 / 大額」。
   - **「更多」頁折疊分組遍歷**（原第 1641～1663 行，以及第 1257、1840、1871 行）：
     - 在點擊位於 `#moreLowFreqFold`（年度與進階工具）內的項目（如 `monthly_wrapped`、`dividend_tax`、`insurance`）前，若 `#moreLowFreqFold` 尚未 `open`，先點擊 `#moreLowFreqFold > summary` 展開，再點擊目標列；
     - 驗證 `#tab-tools` 在簡潔版開啟時 `#toolsSubtabBar` 不可見，且 `.simple-subhead-title` 顯示對應工具名稱。

### M2 測試更新
1. `tests/e2e/ui-variants.e2e.mjs`：
   - **首頁置頂 Memo 流程**（原第 1666～1687 行）：
     - 初始無置頂 Memo 時，驗證 `#homeMemoBlock` 不佔位（`!isVisible(page, 'homeMemoAddBtn')`）；
     - 改由 `#simpleMoreBtn` → `[data-more-action="memo"]` → `#memoAddBtn` 新增並點擊 `#memoPinBtn` 置頂後，回到首頁驗證 `#homeMemoBlock .memo-card` 出現 1 張且可直接勾選待辦；取消置頂後首頁區塊再次自動隱藏。
   - **首頁快捷膠囊與月底提醒匣**（原第 324、1128、1302、1971 行）：
     - `#homeAiTextBtn`、`#homeAiPhotoBtn`、`#homeAiAskBtn`、`#homeAffordabilityBtn`、`#homeMonthlyWrappedBtn`、`#homeMonthCloseBtn` 的元素 id 均維持不變，既有點擊測試直接相容，額外驗證多個月底按鈕同時出現時位於同一容器 `#homeRemindersBar` 內。
   - **警示優先順序與首屏**（新增，依 §4.3a）：在 390×844 視窗，以固定日期（月底）與測試資料同時觸發活存不足（**兩個以上活存帳戶同時不足**）、異常留意與報稅季（報稅季需把日期設在 5 月，可拆成兩組情境：5 月底與一般月底），驗證：
     - 只有優先順序最高的警示是完整卡片，其餘為 `#homeRemindersBar` 內的晶片；點晶片會切換展開的卡片；
     - 活存不足卡展開時只顯示 1 列與「另有 N 個帳戶不足」；
     - `#homeRecentList` 第一筆交易的標題文字下緣小於 `#simpleNav` 的上緣（不能被固定底部導覽蓋住）。
   - **延遲載入與關閉後的同步**（新增，依 §4.3a-5）：
     - **首次載入**：重新整理首頁後，等異常留意卡延遲載入完成（`#homeInsightsCard` 有內容），再驗證三張警示卡中可見的完整卡片仍只有 1 張；
     - **關閉後**：在報稅提示為晶片或完整卡時各關閉一次，驗證對應晶片消失、`#homeRemindersBar` 沒有殘留晶片，且完整卡片仍只有 1 張（關閉的是展開中那張時，由下一順位展開）。

### M3 測試更新
1. `tests/e2e/ui-variants.e2e.mjs`：
   - **持股頁配息月曆 E2E**（`checkDividendForecast`，原第 733～746 行）：
     - 在 `variant === 'simple'` 進入 `#tab-stocks` 後，先驗證 `#stocksPortfolioList` 位於 `#stocksAnalyticsSection` 上方且 `#stocksAnalyticsSection` 預設收合，接著點擊 `#stocksAnalyticsSection > summary` 展開後再選取 `#stocksDividendCard select.div-year-select`。
   - **明細頁行動版篩選重置 E2E**（`checkMobileFilterReset`，原第 1314～1340 行）：
     - 在 `variant === 'simple'` 點擊 `#ledgerDatePresetRow [data-date-preset="custom"]` 前，先點擊 `#ledgerFilterToggleBtn` 展開篩選抽屜（因為預設單月時 `#ledgerDatePresetRow` 已收納進篩選模式）。
   - **資產頁去重檢查**（`checkAssetSections`，原第 588～599 行）：
     - 新增斷言：簡潔版資產頁顯示 `#simpleAccountsRow` 且 `#savingsAccountsList` 隱藏，`#assetHistorySection` 初始為收合狀態。
     - **混合資產情境**：同時有一檔股票與一筆外幣自動更新資產時，簡潔版 `#assetInvestmentsSection` 可見，但 `#autoAssetsList` 只列外幣項目、不含該股票；經典版兩者都列出。
     - **既有單欄偏好情境**：預先把 `finance_alloc_mode` 設為 `pct`，簡潔版配置磚同時顯示金額與佔比；切回經典版時 `#allocModeToggle` 仍是「比例」，`localStorage` 值未被改寫。
   - **活存入口搬移**（新增，依 §5.2-1 前置條件）：
     - 在**非月結開放期間**（固定日期為每月 6～24 日之一），簡潔版從 `#simpleAccountsRow` 進入 `#tab-accounts` → 點活存帳戶詳情 → 「對帳校準」能開啟校準對話框並完成校準；
     - 有兩個以上**可編輯**活存帳戶時，`#tab-accounts` 的排序入口可見，排序後順序寫入並在重新渲染後保留；
     - **混合權限**：只有一個可編輯帳戶加一個唯讀共享帳本帳戶時，排序入口不顯示；兩個可編輯加一個唯讀時，排序清單只列兩個可編輯帳戶，儲存後唯讀帳戶的位置不變；
     - 唯讀共享帳本的活存帳戶不顯示校準按鈕。

---

## 7. 風險與因應

| 風險 | 對策 |
| --- | --- |
| 記帳面板預設收合後，使用者複製舊帳或從外部帶入分期／備註時沒看到已填寫的進階欄位 | §3.1 B「智慧自動展開」：只要備註、固定入帳或進階交易類型非預設值，開啟面板時自動展開 `qa-expanded`，並在收合按鈕顯示動態摘要 |
| 把隱藏按鈕寫在通用 selector 誤傷經典版 | §1 第 1 點：所有隱藏樣式一律限定 `:root[data-ui="simple"]`，並由 `ui-variants.e2e.mjs` 雙版本完整跑過一次 |
| 持股頁用 CSS 或 DOM 搬動分析卡時破壞經典版順序或動態載入時機 | 使用包裹容器 `<details id="stocksAnalyticsSection">`，在經典版以 CSS `:root:not([data-ui="simple"]) #stocksAnalyticsSection` 保持展開（或依 `uiVariant` 切換 `open` 與 `order`），不改變 `renderDividendCalendarCard`／`renderStockChartCard`／`renderRebalanceCard` 的內部渲染邏輯 |
| 隱藏資產頁活存區塊後，簡潔版失去「對帳校準」與「排序」入口 | §5.2-1 前置條件：先把兩項操作搬到 `#tab-accounts`，有測試後才隱藏舊區塊；校準驗收刻意選在月結開放期間以外 |
| 範本或其他流程在面板開啟後才寫入進階欄位，收合狀態下看不到 | §3.1 B：展開判斷抽成單一函式，凡在面板開啟後改寫表單的流程寫完都再呼叫一次（只展開、不收合） |
| 多項情境警示同時觸發，最近交易仍被推出首屏 | §4.3a：依風險排序、同時只展開一張，其餘縮成晶片；警示延遲載入、關閉或資料變動時都重新同步；活存不足最多展開 1 列；e2e 以 390×844 視窗驗證第一筆交易不被固定底部導覽遮住 |
| 「更多」頁低頻項目收進 `<details>` 後使用者一時找不到某工具 | `<summary>` 副標題明確列出代表項目（例如 `回顧圖卡、目標、報稅、保單、分攤計算…`），且點開一次即記在裝置 `localStorage` |

---

## 8. 待決定事項（已於實作時決定）

以下四項都照建議實作，各項最後的「**決定**」記錄實際結果。

1. **「＋記一筆」首層是否只提回「連動活存／信用卡」，而將「備註」留在更多選項？**
   - **建議**：是。「連動帳戶／信用卡」幾乎每筆都會選，而「備註」並非每筆必填（品名已能涵蓋大多數資訊）；若編輯或複製有備註的帳會自動展開。若使用者習慣每筆都寫備註／`#標籤`，也可將備註一併留首層。
   - **決定**：照建議。M1（`v2.62.0`）把 `#logSavingsField` 移到首層、日期之前，備註仍在「更多選項」；已填備註、勾選每月固定入帳或屬於進階類型時，會自動展開（`quickAddExpansion.ts`）。
2. **單一帳本時，簡潔版首頁是否自動隱藏 `#homeLedgerBar`？**
   - **建議**：當啟用帳本只有 1 本且非共享帳本時隱藏首頁的帳本切換列（想新增第 2 本帳本可從「更多 → 帳本與共享」建立，建立後首頁即自動出現切換列），可為單帳本使用者省下一整排高度。
   - **決定**：照建議。M2（`v2.63.0`）在 `homeTab.ts` 中，只有一本帳本且不是共同帳本時設 `#homeLedgerBar.hidden`。
3. **「更多」頁頂部的「常用工具」要用標準清單列還是 2×3 宮格磁貼？**
   - **建議**：M1 先維持與下方一致的標準清單列（支援右側即時狀態提示文字如「2 筆未結清」「5 則筆記」，視覺最統一）；若後續覺得宮格更省高度再微調 CSS。
   - **決定**：照建議，四組都用標準清單列；「代墊與拆帳」「Memo」右側顯示未結清筆數與筆記數。
4. **特定個人工具（如 `5F／6F 水電分攤`、`現金分配計算機`、`專案與旅遊標籤`）的預設分組**：
   - **建議**：`專案與旅遊標籤` 放第 2 組（每月帳務與預算），`水電分攤`（每兩月抄表一次）與 `現金分配計算機` 放第 4 組折疊區（點開一次會記住展開狀態）。可依實際使用頻率隨時在 `featureEntries.ts` 調整 `group` 欄位。
   - **決定**：照建議。`featureEntries.ts` 的 `MORE_LAYOUT` 實際分組如下：
     - 常用工具：代墊與拆帳、Memo 快速筆記、刷卡選卡小幫手、匯入電子發票、計算機
     - 每月帳務與預算：月結對帳精靈、固定收支與訂閱、大額攤提、預算與緊急預備金、專案與旅遊標籤
     - 帳本與系統設定：帳本與共享、多幣別與匯率、自動分類規則、帳號、安全、配色與備份、使用說明
     - 年度與進階工具（預設收合，展開狀態記在 `finance_more_low_freq_open_v1`）：月度回顧卡、年度回顧長圖、財務目標、股利稅務試算、保單總覽、現金分配計算機、5F／6F 水電分攤
