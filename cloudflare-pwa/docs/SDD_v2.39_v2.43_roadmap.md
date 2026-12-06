# SDD：金流嶼下一階段演進規格與實作拆分藍圖（`v2.39.0` ～ `v2.43.0`）

> **適用範圍**：僅限 `cloudflare-pwa/`（不動根目錄 GAS 專案）
> **基準版本**：`v2.38.2`（`DB_SCHEMA_VERSION = '0035'`）
> **涵蓋主題**：
> 1. 分類子預算（信封預算）
> 2. 跨分類 `#專案標籤` 與旅遊／事件預算追蹤
> 3. 「訂閱雷達」面板 ＋ 免費試用到期保護與 Web Push 推播提醒
> 4. 刷卡選卡小幫手（回饋率 `%` ＋ 每期上限追蹤 ＋ 記帳即時推薦 ＋ 選卡速查表）
> 5. 年度財務回顧長圖（Yearly Wrapped）

---

## 1. 硬性架構準則（全階段共通不變量）

1. **Cloudflare 免費方案預算守恆**：單次 HTTP 請求或單次 Cron 觸發之 D1 查詢數嚴格 `<= 50`（透過 `worker/d1Budget.ts` 驗證；一次 `db.batch([...])` 計 1 次）。本藍圖所有新增欄位皆附掛於既有同步表（`app_settings`、`recurring_items`、`asset_items`），**同步與每小時推播排程皆為 `+0` 額外 D1 查詢**。
2. **單一向後相容資料庫遷移（`0036`）**：全部 4 個新增欄位統一收斂於 `migrations/0036_budgets_projects_subs_perks.sql`，一律採用 `ALTER TABLE ... ADD COLUMN`（純新增欄位，舊版程式碼可直接忽略；D1 不會自動撤銷遷移，故回滾時只需退回程式碼、欄位保留不影響運作），並在 `worker/sync.ts` 具備未升級資料庫偵測與友善提示。
   - **取捨說明**：Pkg 2～4 的欄位於 Pkg 1 即一次建立，以換取只跑一次遷移；代價是這些欄位的形狀提早定案。後續工作包若需調整資料結構，仍須另開新遷移（`0037+`），不得回頭修改已套用的 `0036`。
3. **雙介面版本對齊（Classic & Simple UI Parity）**：凡新增獨立功能入口，同步定義於 `web/src/ui/featureEntries.ts`（簡潔版位於「更多」頁時同步補上 `moreTab.ts` 的 `MORE_ACTIONS`），並通過 `tests/feature-entries.test.ts` 與 `tests/e2e/ui-variants.e2e.mjs`。
4. **首屏分包守恆（沿用 `v2.33.0` Code Splitting）**：獨立彈窗與重型 Canvas 模組（如專案詳情管理、選卡速查表、年度回顧長圖）一律透過 `deferredUi.ts` 的 `lazyModule(() => import(...))` 按需載入，不膨脹首屏 bundle。
5. **100% 離線優先與確定性計算**：所有子預算進度、專案標籤彙總、訂閱年化換算、信用卡回饋剩餘額度與年度回顧統計 **100% 由 `shared/` 純函式於本機完成**，不發網路請求、不依賴 AI 算術。
6. **隱私與鎖屏脫敏**：開啟金額隱私遮罩（`masked`）時，所有絕對金額、回饋上限餘額一律遮蔽；Web Push 鎖屏通知文字絕不包含金額數字；AI 請求絕不帶出 `cardPerks` 等卡片細節。

---

## 2. 工作包拆分與依賴關係（5 個獨立階段）

```mermaid
flowchart TD
    Base["基準 v2.38.2 (Schema 0035)"]
    M36["Migration 0036 (單一遷移一次到位)"]
    P1["Pkg 1 (v2.39.0): 分類子預算 (信封預算)"]
    P2["Pkg 2 (v2.40.0): 跨分類 #專案標籤 與旅遊預算"]
    P3["Pkg 3 (v2.41.0): 訂閱雷達 + 免費試用推播提醒"]
    P4["Pkg 4 (v2.42.0): 刷卡選卡小幫手 + 回饋上限追蹤"]
    P5["Pkg 5 (v2.43.0): 年度財務回顧長圖 (Yearly Wrapped)"]

    Base --> M36
    M36 --> P1
    M36 --> P2
    M36 --> P3
    M36 --> P4
    Base --> P5
    P2 -.選用展示年度最大專案.-> P5
```

| 工作包 | 建議版本 | 核心內容 | 涉及主要模組 | Migration |
| :--- | :--- | :--- | :--- | :--- |
| **Pkg 1**<br>分類子預算 | `v2.39.0` | `0036` 遷移檔與同步基礎設施 ＋ `shared/categoryBudget.ts` ＋ 總覽設定各分類月度軟上限、首頁與預算卡超支／80% 警示進度條 | `migrations/0036_*.sql`, `worker/sync.ts`, `overviewTab.ts`, `homeTab.ts`, `logTab.ts` | **`0036`**（統一於本包建立） |
| **Pkg 2**<br>`#專案標籤` 與預算 | `v2.40.0` | 從流水帳備註自動解析 `#標籤`、跨月跨分類與多幣別統計、專案目標預算與封存、記帳 `#` 標籤候選晶片、明細點擊標籤篩選 | `shared/projectTags.ts`, `projectTagsUi.ts`, `logTab.ts`, `featureEntries.ts` | 沿用 `0036` |
| **Pkg 3**<br>訂閱雷達＋試用推播 | `v2.41.0` | `subtab-recurring` 訂閱雷達儀表板（月均／年化、外幣匯率影響、近期扣款）＋ `trialEndDate` 試用期防提前扣帳保護 ＋ 到期前 3 天／1 天 Web Push | `shared/subscriptionRadar.ts`, `configTab.ts`, `worker/automation.ts`, `shared/pushNotifications.ts`, `worker/push.ts` | 沿用 `0036` |
| **Pkg 4**<br>刷卡選卡小幫手 | `v2.42.0` | 信用卡回饋規則設定（分類／關鍵字、`%`、刷卡或回饋上限、結帳週期／日曆月重算）＋ 記帳即時推薦最優未滿額卡片 ＋ 選卡速查表彈窗 | `shared/cardPerks.ts`, `cardPickerUi.ts`, `creditCardUi.ts`, `logTab.ts`, `featureEntries.ts` | 沿用 `0036` |
| **Pkg 5**<br>年度財務回顧長圖 | `v2.43.0` | 全年儲蓄率、淨值成長、股息總額、無消費總天數、前五大分類、最常出現品項 Top 3 與夥伴年度評語，匯出 `540×960`（`@2x`）淺／深色 PNG | `shared/yearlyWrapped.ts`, `yearlyWrappedImage.ts`, `yearlyWrappedEntry.ts`, `featureEntries.ts` | 無 |

---

## 3. 資料庫遷移規格（`migrations/0036_budgets_projects_subs_perks.sql`）

```sql
-- v2.39.0–v2.42.0: 分類子預算、專案標籤預算、訂閱免費試用到期日、信用卡回饋規則（向後相容、+0 D1 查詢）
ALTER TABLE app_settings ADD COLUMN category_budgets_json TEXT NOT NULL DEFAULT '{}';
ALTER TABLE app_settings ADD COLUMN project_budgets_json TEXT NOT NULL DEFAULT '[]';
ALTER TABLE recurring_items ADD COLUMN trial_end_date TEXT;
ALTER TABLE asset_items ADD COLUMN card_perks_json TEXT;
```

### 同步與向後相容設計（`worker/sync.ts`）
1. **`app_settings`**：比照 `budget_scope_json` 加入 `optionalSettingCols`：
   - `category_budgets_json`：非空物件時 `hasNonDefaultPayload = true`
   - `project_budgets_json`：非空陣列時 `hasNonDefaultPayload = true`
2. **`recurring_items.trial_end_date`**：比照 `0022` `hasRecurringPostDayColumn` 模式，新增 `hasRecurringTrialColumn(db)`（當 `existing` 列未提供線索且寫入非 `null` 的 `trialEndDate` 時才探測一次），完整支援一般同步、共同帳本與 JSON 備份匯出／還原。
3. **`asset_items.card_perks_json`**：比照 `0035` `hasBankCols` 模式，僅在 `isCreditCard === true` 時允許儲存 JSON 字串，非信用卡資產於 `validateAssetInput` 一律正規化為 `null`。
4. **伺服器端輸入驗證（`shared/validation.ts`）**：以下上限不只在介面限制，同步寫入時由 Worker 一律強制（超出即拒絕或截斷並回傳錯誤），避免超大 JSON 寫入 D1：
   - `categoryBudgets`：最多 30 個鍵、鍵長 `1..30`、值為 `1..10_000_000` 正整數。
   - `projectBudgets`：最多 50 筆、`tag` 長度 `1..30` 且不可為純數字、`note` 最多 100 字、`budgetTwd` 為 `null` 或正整數。
   - `cardPerks`：每張卡最多 15 條規則、每條 `matchCategories` 最多 30 個、`matchKeywords` 最多 20 個（每個 `1..30` 字）、`ratePct` 為 `0.01..100`、`capAmount` 為 `null` 或正數。
   - 三個 JSON 欄位序列化後各自不得超過 16 KB。
5. 更新 `DB_SCHEMA_VERSION = '0036'` 與 `docs/DATABASE_SCHEMA.md`。

---

## 4. 各工作包詳細規格

### 4.1 Pkg 1：分類子預算（信封預算，`v2.39.0`）

#### A. 資料模型與純函式（`shared/categoryBudget.ts`）
- `AppSettings.categoryBudgets?: Record<string, number>`：
  - 鍵為分類名稱（去除頭尾空白，長度 `1..30`），值為正整數台幣月上限（`1..10_000_000`），最多設定 **30 個分類**；上限 `<= 0` 或移除即不設限。
  - **分類改名／刪除**：自訂分類改名時，同步將 `categoryBudgets` 對應鍵一併改名；分類被刪除或已不存在時，該鍵於設定介面標示「⚠️ 分類已不存在」並提供一鍵移除，計算時直接略過（不報錯、不靜默消失）。
  - 各分類子預算加總**允許小於、等於或大於**總月度預算（定位為針對易超支分類如「外食」「娛樂」「購物」的選填信封軟上限，不強制每個分類都填，但設定介面會貼心顯示「已設分類合計 NT\$ X / 總預算 NT\$ Y」）。
- **計入口徑（`computeCategoryBudgetStatuses`）**：
  - 輸入當月已依帳本範圍篩選之流水帳 `monthLogs` 與 `categoryBudgets`：
  - 針對設定了上限的分類 `cat`，加總當月滿足「消費性支出（`isCashFlowConsumption(log.type)`，即日常花費、固定支出、訂閱扣款與大額支出，排除投資流出、收入與帳戶互轉；拆帳紀錄原本即僅記個人分攤額）」且 `log.category === cat` 的 `twdAmount`。
  - **與總預算卡口徑一致**：`isCashFlowConsumption` 只依交易類型判斷，本身不處理大額支出準備金（sinking fund）攤提。大額支出的計入方式必須沿用 `aggregatePeriodMetrics(logs, computeSinkingReserveForMonth(...), true, sinkingItems)` 的同一套規則（已由準備金涵蓋的部分不再重複計入當月），不得自行另寫一套，避免分類子預算與總預算卡數字對不上。測試需涵蓋「已由準備金涵蓋的大額支出」案例。
  - 狀態分級：`ok`（`< 80%`）、`warn`（`80% ~ 99.9%`）、`over`（`>= 100%`），回傳 `spentTwd`、`limitTwd`、`remainingTwd`、`usagePct` 與排序（超支與高使用率優先）。
- **多帳本範圍**：與 `AppSettings.monthlyDailyBudget` 對齊，適用於個人主帳本（`default`）及總覽的 `net_worth`／`all` 視角；切換至獨立副帳本時不混套個人分類上限。

#### B. 介面行為
1. **設定入口（`overviewTab.ts` `#budgetForm` 內）**：
   - 在「計入預算的支出」下方新增「✉️ 分類子預算（選填信封上限）」折疊／管理區：可從既有預設分類＋自訂分類下拉選擇並輸入月上限，即時顯示各信封合計。
2. **進度檢視**：
   - **簡潔版首頁（`homeTab.ts`）**：`#homeExpenseCategories` 若某分類有設定子預算，直接顯示 `已花 / 上限` 與 `warn`/`over` 警示色；有任一信封 `>= 80%` 時顯示緊湊信封進度列，點擊即跳至明細篩選該分類。
   - **經典版記帳頁（`logTab.ts` `#logBudgetCard`）與總覽頁（`overviewTab.ts`）**：於總預算進度條下方顯示可收合的信封迷你進度條列；記帳表單點選某個有設信封的分類晶片時，顯示細字提示 `本月此分類剩餘 NT$ 1,850`（隱私遮罩開啟時顯示剩餘百分比 `剩 37%`）。

#### C. 測試（`tests/category-budget.test.ts`）
- 正規化上限與 30 筆限制、伺服器端拒絕超量／超大 JSON、投資與互轉不計入、已由準備金涵蓋的大額支出與總預算卡口徑一致、分類改名／刪除後的處理、80%／100% 狀態判定、`0036` 同步 round-trip、隱私遮罩不露金額。

---

### 4.2 Pkg 2：跨分類 `#專案標籤` 與旅遊／事件預算追蹤（`v2.40.0`）

#### A. 標籤解析與資料模型（`shared/projectTags.ts`）
- **零摩擦自動擷取規則（`extractProjectTags(note: string): string[]`）**：
  - 匹配備註中以字串開頭或空白／標點前置的 `#標籤`：`/(?:^|[\s,，、;；(（\[【])#([^\s#.,，、;；!！?？)）\]】]{1,30})/gu`。
  - **防誤判規則**：
    1. 排除純數字標籤（`/^\d+$/`，例如 `訂單 #1024` 不視為專案標籤；而 `#2026東京行`、`#露營`、`#裝潢` 正常識別）。
    2. 排除夾在英文網址或色碼中間的 `#`（如 `https://a.com#top`、`color:#fff`，因前置字元為英數／`:` 故不命中）。
    3. 排除獨立出現、長得像色碼的標籤（`/^[0-9a-f]{3}$|^[0-9a-f]{6}$/i`，如 `顏色 #fff`、`#a1b2c3`）——前置字元為空白時正則仍會命中，故需在擷取後另行過濾。
    4. 同一筆備註重複寫兩次相同標籤時自動去重（以 `tag.normalize('NFC').toLowerCase()` 為歸納鍵，保留首次出現的大小寫顯示名稱）。
- **專案預算設定（`AppSettings.projectBudgets?: ProjectBudgetConfig[]`）**：
  ```ts
  export interface ProjectBudgetConfig {
    tag: string;               // 不含 #，例如 "2026東京行"
    budgetTwd: number | null;  // 選填專案總預算（TWD 正整數；null = 只統計不設上限）
    archived: boolean;         // true = 已結束封存（收進「已封存專案」，記帳補齊預設不優先彈出）
    note: string;              // 選填備忘（如「2026/11/12–11/17 五天四夜」）
  }
  ```
  - **與共同帳本的關係**：`projectBudgets` 存於各使用者自己的 `app_settings`，屬個人設定，不隨共同帳本分享。共同帳本成員各自看得到帳本內帶 `#標籤` 的流水帳彙總（自動歸納），但專案預算、封存狀態與備忘只有設定者本人看得到。共享專案預算不在本藍圖範圍內。
  - 上限 **50 個專案設定**。**即使沒建立設定**，只要任何一筆流水帳備註寫了 `#北海道`，專案面板就會自動歸納出該專案！
- **跨月跨分類彙總（`buildProjectSummaries`）**：
  - 橫跨所有月份（不限單月，因機票、住宿、當地消費常分散在不同月），依目前帳本範圍彙總每個專案：
    - `totalExpenseTwd`（消費＋大額支出合計）、`refundIncomeTwd`（標記同 `#標籤` 的其他收入／退費）、`netSpentTwd = Math.max(0, totalExpenseTwd - refundIncomeTwd)`
    - `dateRange: { firstDate, lastDate }`、`txCount`
    - `byCategory: Array<{ category, twdAmount, pct }>`（例如：住宿 42%、餐飲 28%、交通 20%、購物 10%）
    - `byCurrency: Array<{ currency, nativeAmount, twdAmount }>`（例如：`JPY ¥115,000` ＋ `TWD 16,800`）
    - 若有設定 `budgetTwd`：計算 `remainingTwd` 與 `usagePct`。

#### B. 介面與雙版本入口
1. **記帳表單 `#` 智慧補齊（`logTab.ts`）**：
   - 在 `#noteInput` 旁／下方提供輕量 `# 標籤` 快捷列（列出未封存的進行中專案與近期常用 `#標籤`，點一下自動附加 `#2026東京行 ` 到備註）；在備註輸入 `#` 時亦可即時過濾選取。
2. **明細列標籤膠囊（`logTab.ts`）**：
   - 明細備註中的 `#標籤` 渲染為可點擊小膠囊，點擊直接開啟該專案的統計明細視窗（或帶入 `#標籤` 搜尋）。
3. **專案與旅遊預算面板（`projectTagsUi.ts`，`lazyModule` 按需載入）**：
   - 註冊於 `featureEntries.ts`：`id: 'projects'`，名稱 `'專案與旅遊標籤'`：
     - **經典版**：總覽頁 `#overviewProjectsCard` 摘要卡（點擊管理／檢視全部）
     - **簡潔版**：「更多 → 規劃與工具」新增一列（右側 hint 顯示進行中專案數）
   - 支援新增預先規劃的專案預算、編輯預算金額、切換「進行中 ／ 已封存」、點開單一專案檢視分類佔比與逐筆明細，以及「＋ 記一筆到此專案」（自動預填 `#標籤`）。

#### C. 測試（`tests/project-tags.test.ts`）
- `#標籤` 擷取邊界測試（URL anchor、`color:#fff` 與獨立 `#fff`／`#a1b2c3` 色碼、`#123` 純數字排除、中英日混合、同筆去重、大小寫歸併）、跨月多幣別與退費沖銷計算、封存狀態與 `0036` 同步。

---

### 4.3 Pkg 3：「訂閱雷達」面板 ＋ 免費試用到期保護與推播提醒（`v2.41.0`）

#### A. 資料模型與試用期防扣帳不變量（`shared/subscriptionRadar.ts`）
- `RecurringItem.trialEndDate?: string | null`（`YYYY-MM-DD`；`null`／未填＝一般正式固定收支）。
- **免費試用期保護規則（核心帳務安全）**：
  1. **排程與手動批次入帳保護**：在 `worker/automation.ts`（`runMonthlyRecurringD1`）與前端「立即入帳本月」中，若 `item.trialEndDate` 有值：
     - **唯一判斷條件**：當該月預計入帳日 `resolveRecurringEntryDate(yearMonth, item.postDay) < item.trialEndDate` 時，跳過不產生扣款流水帳；入帳日 `>= trialEndDate` 時照常入帳。
     - **不可**以「今天 `asOfYmd` 是否仍在試用期內」作為跳過條件：每月固定收支只在 1 號排程執行一次（`automation.ts` 跑完即標記本月 `recurring` 已完成，之後補跑也只補月初前已建立的項目）。例如試用 15 號到期、每月 20 號扣款，若 1 號因「今天仍在試用期」而跳過，本月就不會再跑，20 號那筆試用期滿後的第一筆正式扣款會被永久漏記。
     - 依現行行為，1 號排程本就會先入帳日期在月中的項目（以 `postDay` 為日期），此處與一般固定收支一致。
  2. **未來 30 天現金流預警（`shared/cashflowForecast.ts`）**：
     - 若試用結束後的首次扣款日 `entryDate >= item.trialEndDate` 且落在 `[today, today + 30d]`，仍列入 30 天預計現金流並標註 `isTrialConversion: true`（顯示 `🎁 試用期滿首扣`），確保使用者忘記退訂時活存水位預警不會漏算。
  3. **試用期滿處理（`today >= item.trialEndDate`）**：
     - 訂閱雷達面板置頂提示「⚠️ 免費試用已到期」，提供兩個一鍵按鈕：
       - **「保留並轉正式訂閱」**：清除 `trialEndDate = null`（若當月尚未入帳可一併詢問是否立即補入本期）。
       - **「已退訂（停用）」**：將 `status` 改為 `'停用'` 並清除 `trialEndDate = null`。

#### B. Web Push 推播提醒（`shared/pushNotifications.ts` & `worker/push.ts`）
- 受既有 **「帳單與到期提醒」（`billAlert`）** 開關控制，於台灣時間 `09:00–11:59`（`isBillAlertHour`）發送：
  - 新增純函式 `collectSubscriptionTrialAlerts(recurringItems, todayYmd)`：
    - 對 `status === '啟用'`、未軟刪除且有 `trialEndDate` 的項目計算 `daysLeft`：
    - **`daysLeft === 3`**：去重鍵 `trial:${item.id}:${trialEndDate}:-3`，標題 `'免費試用即將到期'`，內文 `'「${name}」免費試用將在 3 天後結束，若不續訂記得提前取消喔'`
    - **`daysLeft === 1`**：去重鍵 `trial:${item.id}:${trialEndDate}:-1`，標題 `'免費試用明天到期'`，內文 `'「${name}」免費試用明天結束，今天是取消不扣款的最後一天'`
  - `readBillAlertHistory` 白名單正則擴充為 `/^(cc|sink|rec|td|trial):/`。
  - **D1 預算 `+0` 查詢**：將 `worker/push.ts` 帳單提醒 `db.batch` 中讀取 `recurring_items` 那一句查詢原本的 `AND cycle = '年繳'` 移除，改為一次撈取該使用者啟用中的 `recurring_items`（單一使用者通常 `< 30` 筆），在 JS 內分流：`cycle === '年繳'` 交給原本年繳續訂提醒，含 `trialEndDate` 者交給 `collectSubscriptionTrialAlerts`。**不直接把 `trial_end_date` 寫進 SQL `WHERE`，確保 `0036` 尚未套用時推播排程也不會報錯**。原本依賴 SQL 篩選年繳的程式，必須在 JS 端明確補上 `cycle === '年繳'` 判斷，否則月繳項目會誤發年繳續訂提醒。

#### C. 「訂閱雷達」面板介面（`configTab.ts`）
- 於「工具 → 固定收支」（`#subtab-recurring`）頂部（或切換至「訂閱」篩選時展開，並支援一鍵展開／收合）新增 **`#subscriptionRadarCard` 訂閱雷達儀表板**：
  1. **雙核心指標**：啟用中訂閱之 **「每月折合總開銷（TWD）」** 與 **「年化總成本（`× 12`）」**。
  2. **外幣訂閱占比與匯率敏感度**：統計外幣訂閱合計（如 `USD $38.99/月`），顯示佔總訂閱比例與匯率波動影響。
  3. **免費試用倒數雷達**：列出所有設定了 `trialEndDate` 的項目、剩餘天數徽章（`剩 2 天` 橘紅警示）與一鍵「已退訂／轉正式」按鈕。
  4. **近期 14 天即將扣款清單**：依下次實際扣款日排序。
- 固定收支新增／編輯視窗（`openRecurringModal`）新增選填欄位 **「🎁 免費試用到期日（選填）」**（附說明：試用結束前不會自動入帳，並於到期前 3 天與 1 天推播提醒）。
- 註冊於 `featureEntries.ts`：`id: 'subscription_radar'`，名稱 `'訂閱雷達'`（經典版跳至 `tools` `#subscriptionRadarCard`；簡潔版位於「更多 → 每月自動化」，右側 hint 顯示每月訂閱總額或試用倒數數）。

#### D. 測試（`tests/subscription-radar.test.ts` & `tests/push-notifications.test.ts`）
- 月均／年化多幣別換算、試用期間 `runMonthlyRecurringD1` 不提前入帳、**月中到期且扣款日在到期日之後（如 15 號到期、20 號扣款）時 1 號排程照常入帳本月**、到期前 3 天／1 天推播觸發與去重、鎖屏文字不含金額、未套用 `0036` 時推播查詢不壞、**移除 SQL 年繳條件後月繳項目不會觸發年繳續訂提醒**。

---

### 4.4 Pkg 4：刷卡選卡小幫手（`v2.42.0`）

#### A. 回饋規則模型與推薦演算法（`shared/cardPerks.ts`）
- `AssetItem.cardPerks?: CardPerkRule[] | null`（僅信用卡資產有效，每張卡最多 **15 條規則**）：
  ```ts
  export interface CardPerkRule {
    id: string;
    label: string;                         // 例如「行動支付／網購」「日本實體」「一般消費保底」
    ratePct: number;                       // 回饋率 %（0.01 ~ 100，如 3.0）
    matchCategories: string[];             // 適用分類清單（空陣列且無關鍵字 = 全通路保底規則）
    matchKeywords: string[];               // 店名／備註關鍵字（不分大小寫子字串，最多 20 個，如 ["LINE Pay", "蝦皮"]）
    capMode: 'none' | 'spend' | 'reward';  // 無上限 | 每期刷卡金額上限 | 每期回饋金額上限
    capAmount: number | null;              // 上限數值（依卡片原幣；capMode='reward' 時自動反推封頂刷卡額 = floor(capAmount / (ratePct / 100))）
    periodMode: 'statement' | 'calendar_month'; // 依該卡結帳週期重算 | 依日曆月（YYYY-MM）重算
  }
  ```
- **已刷額度計算與精準推薦（`recommendCreditCards`）**：
  1. **計算各規則本期已刷金額（`usedSpendNative`）**：
     - 對每張啟用中信用卡，依規則的 `periodMode` 取得當期時間窗（`'statement'` 使用 `computeBillingCycleWindow(billingDay, dueDay, asOfDateYmd).unbilledStart .. unbilledEnd`；`'calendar_month'` 使用 `asOfDateYmd.slice(0, 7)` 整月）。
     - 掃描該卡於該期間內的消費流水帳（`linkedAccountId === card.id` 且 `isCashFlowConsumption(log)`），每筆流水帳歸入該卡「最優先匹配且回饋率最高」的規則（指定分類／關鍵字規則優先於全通路保底規則），累計各規則已消耗的刷卡額與剩餘可刷額 `remainingSpendNative`。
  2. **單筆消費試算與排序**：
     - 輸入 `{ category, itemName, note, amountNative, currency, dateYmd, ledgerId }`：
     - 對每張卡找出匹配的加碼規則與該卡的全通路保底規則（若無設保底視為 `0%`）：
       - 若加碼規則無上限或 `amount <= remainingSpend`：全額享加碼 `ratePct%`。
       - 若部分超額（`0 < remainingSpend < amount`）：精算**混合實質回饋額** `remainingSpend × bonusRate + (amount - remainingSpend) × baseRate`，並標記 `willExceedCapBy` 提醒超額部分降回保底！
       - 若已滿額（`remainingSpend <= 0`）：自動退回保底 `baseRate%`，並標註原加碼規則 `本期已滿額`。
     - **排序準則**：
       1. 預估回饋台幣價值（或實質有效回饋率 `effectiveRatePct`）由高到低；
       2. 回饋率相同（或所有卡片皆未設回饋規則）時，依 **距離下次繳款截止日天數（`daysToDue`）由長到短** 排序 —— 自動推薦「剛結帳、最晚才需繳款」的卡片以最大化免息期！

#### B. 介面與雙版本入口
1. **信用卡編輯視窗擴充（`creditCardUi.ts`）**：
   - 新增／編輯信用卡時提供「🎁 回饋規則與上限設定（選填）」動態列表：可快速新增「一般保底（如 1% 無上限）」與「指定加碼（勾選分類／填關鍵字、回饋 `%`、上限模式、結帳期／日曆月）」。
2. **記帳表單即時推薦列（`logTab.ts` `#logSavingsField` 內）**：
   - 當交易類型為支出且目前帳本有信用卡時，隨分類／項目名稱／金額／備註變動，0ms 即時顯示單行輕量推薦條：
     - 例：`💳 推薦刷「玉山 UBear」3%（網購 · 尚可刷 6,800）` ＋ **「選用」** 點擊即切換連動信用卡晶片！
     - 若目前手選的卡片在該通路已經滿額，溫和提示 `⚠️ 此卡「網購 3%」本期已滿額，改刷「台新 GOGO」享 3.8%`。
3. **「🃏 選卡速查表」彈窗（`cardPickerUi.ts`，`lazyModule` 按需載入）**：
   - 頂部提供「分類晶片 ＋ 店名關鍵字 ＋ 試算金額」即時模擬排行，下方列出各卡各規則的**本期進度條（已刷 / 封頂上限、距離結帳還有 N 天）**與「編輯規則」捷徑。
   - 註冊於 `featureEntries.ts`：`id: 'card_picker'`，名稱 `'刷卡選卡小幫手'`（經典版位於資產頁信用卡區 `#openCardPickerBtn` 與記帳區按鈕；簡潔版位於「更多 → 規劃與工具」）。

#### C. 測試（`tests/card-perks.test.ts`）
- `reward` 上限反推刷卡封頂額、`statement` 跨月結帳週期 vs `calendar_month` 切分、部分超額混合回饋計算、滿額退回保底、平手時以免息期天數排序、AI 請求不含 `cardPerks`。

---

### 4.5 Pkg 5：年度財務回顧長圖（Yearly Wrapped，`v2.43.0`）

#### A. 年度彙總純函式（`shared/yearlyWrapped.ts`）
- `buildYearlyWrapped(snapshot, ledgers, scope, year, todayYmd)`（100% 離線純函式）：
  1. **年度核心收支**：全年總收入、全年消費總支出、全年投資流出（強制儲蓄）、全年真實儲蓄率（並與 `year - 1` 年度儲蓄率比較增減趨勢）。
  2. **淨資產年度成長**：
     - 起點：優先取 `networthHistory` 中 `year - 1` 年 `12` 月快照；若無則取 `year` 年內最早一筆快照。
     - 終點：若 `year` 為今年且尚未有 12 月快照，取目前即時淨資產（或最新快照）；歷史年份取該年最後一筆快照。
     - 計算 `netWorthDeltaTwd` 與 `netWorthGrowthPct`（快照不足 1 筆時回傳 `null` 優雅顯示 `—`）。
  3. **年度股息與被動現金流**：彙總 `year` 年度內所屬帳本範圍持股之 `cash_dividend` 台幣總額，並換算「相當於幫你付了 N 天的日常消費」。
  4. **年度生活足跡**：
     - 全年 **🌱 無消費總天數**（僅統計 `<= todayYmd` 且 `>= 該年首筆紀錄月份` 的有效日，避免 1 月才開始記帳卻把未記帳月份算成無消費，或清楚標示統計天數範圍）。
     - **年度前 5 大消費分類**（名稱、金額、佔比）。
     - **年度最常出現品項 Top 3**（依出現次數與金額，例如 `午餐 · 142 次`）。
     - **年度最大 `#專案標籤`**（若該年有 `#標籤` 支出，展示花費最高的一項專案名稱與筆數）。
  5. **夥伴年度收官評語**：依目前選用夥伴（小平安／栗栗／陳平安）風格與年度儲蓄率／淨值成長，挑選專屬年度台詞與姿勢（`'waving' | 'review'`）。

#### B. Canvas 長圖排版與介面（`yearlyWrappedImage.ts` & `yearlyWrappedEntry.ts`）
- 畫布尺寸：`540 × 960`（`EXPORT_SCALE = 2`，實際輸出 `1080 × 1920` 9:16 高清直式故事長圖）。
- 支援控制項：
  - **年份切換**：下拉或 `‹ 2026 年 ›`（預設目前總覽選取年份）。
  - **底圖主題**：淺色（暖米白金流嶼風）／ 深色（松墨綠夜色風）。
  - **隱私遮罩（預設勾選）**：勾選時隱藏所有絕對金額（收入、消費、淨值絕對數、股息金額），**只呈現真實儲蓄率 `%`、淨值成長率 `%`、股息覆蓋天數、無消費天數、分類佔比 `%` 與消費次數**，安心分享到社群不露財！
- 雙版本入口（`featureEntries.ts`）：
  - `id: 'yearly_wrapped'`，名稱 `'年度回顧長圖'`：
  - **經典版**：總覽頁月份導覽列 `#overviewYearlyWrappedBtn`（位於「🖼️ 月度回顧卡」旁）
  - **簡潔版**：「更多 → 規劃與工具」新增一列，點擊按需載入彈窗。

#### C. 測試（`tests/yearly-wrapped.test.ts`）
- 全年儲蓄率與跨年比較、淨值成長起訖快照選取（含跨年 12 月銜接與單筆快照邊界）、股息覆蓋天數計算、無消費日有效區間、空年份安全回退、雙介面入口與 E2E 點擊無 JS 錯誤。

---

## 5. 驗收清單（每個階段完成必跑）

1. `npm run typecheck` 零錯誤
2. `npm test` 全數通過（含新增之各包單元測試與 `tests/feature-entries.test.ts`、`tests/d1-query-budget` 檢查）
3. `npm run build:web` 驗證首屏 chunk 大小未因彈窗／Canvas 功能退化
4. `npm run test:e2e:ui` 驗證經典版與簡潔版所有新入口實際點擊零例外、手機寬度無水平溢位
