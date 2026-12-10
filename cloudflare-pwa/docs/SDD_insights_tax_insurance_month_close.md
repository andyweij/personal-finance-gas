# SDD：異常與漲價偵測、股利稅務試算、保單總覽與月結對帳精靈（`v2.52.0` ～ `v2.60.0`）

> **適用範圍**：僅限 `cloudflare-pwa/`（不動根目錄 GAS 專案）
> **前置文件**：[SDD_quick_capture_and_auto_category.md](./SDD_quick_capture_and_auto_category.md)（`v2.49.0`～`v2.51.0`，佔用 migration `0037`）
> **基準版本**：假設前置文件已完成，`DB_SCHEMA_VERSION = '0037'`。若前置文件的版本號或遷移編號在實作時有變動，本文件的版本號與遷移編號依序順延，內容不受影響。
>
> **版本順延紀錄**：Pkg D 已於 `v2.52.0` 完成（PR 88）。Pkg H（[SDD_pin_device_verifier.md](./SDD_pin_device_verifier.md)）的 H1 先於 Pkg E 實作，佔用 `v2.53.0` 與 migration `0038`（`0038_pin_rev.sql`，PR 91），因此 Pkg E～G 曾順延為 `v2.54.0`～`v2.56.0`、遷移 `0039`。
>
> **第二次順延**：Pkg E 之前又完成了以下兩項：
> - 帳本預算計入範圍（PR 95，`v2.54.0`），佔用 migration `0039`（`0039_ledger_budget_scope.sql`）；
> - Pkg H2（PR 93，`v2.55.0`），不需要 migration。
>
> 目前 `main` 為 `v2.55.0`、`DB_SCHEMA_VERSION = '0039'`，因此 Pkg E～G 再順延為 **`v2.56.0`～`v2.58.0`**，遷移改為 **`0040`**。實作 Pkg E 時以當時 `web/src/version.ts` 的 `APP_VERSION` 與 `DB_SCHEMA_VERSION` 為準，若已不是 `2.55.0`／`0039`，再依序順延。
>
> **第三次順延**：
> - Pkg E 已於 `v2.56.0` 完成（PR 97），並建立 migration `0040`。Pkg F、G 需要的 `insurance_policies_json`、`month_close_json` 欄位已在 `0040` 一起建立。
> - 之後又完成了 Pkg J（[SDD_dividend_forecast.md](./SDD_dividend_forecast.md)）：J1（PR 101，`v2.57.0`，不需要 migration）與 J2（PR 102、104，`v2.58.0`，migration `0041_dividend_schedule.sql`）。
> - Pkg K（[SDD_stocks_tab_split.md](./SDD_stocks_tab_split.md)，PR 109）屬內部重構，使用 PATCH 版本 `v2.58.1`～`v2.58.3`。
>
> 目前 `main` 為 `v2.58.3`、`DB_SCHEMA_VERSION = '0041'`，因此 **Pkg F 預留 `v2.59.0`、Pkg G 預留 `v2.60.0`**。兩者都沿用 `0040` 已建立的欄位，**不需要新的 migration**，`DB_SCHEMA_VERSION` 維持 `'0041'`。
>
> **順延條件**：PATCH 版本（例如 `v2.58.4`）不影響 F、G 的預留版本。只有在 `v2.59.0` 或 `v2.60.0` 已被其他功能使用時，才依 F、G 的順序改用下一個可用的 MINOR 版本。實作時以當時 `web/src/version.ts` 與 `VERSION_HIGHLIGHTS` 判斷。
>
> **涵蓋主題**（「第二級：台灣情境的財務深度」與「第三級：智慧提醒」）：
> 1. 異常與漲價偵測（重複記帳、固定費用變動、分類暴增、大額單筆）
> 2. 股利的二代健保補充保費與綜所稅試算
> 3. 保單繳費與到期總覽
> 4. 月結對帳精靈
>
> **不在範圍**：除權息行事曆已經存在（`web/src/ui/dividendCalendarUi.ts`、`shared/analytics.ts` 的 `computeDividendCalendar`），本階段不重做。
>
> **狀態**：Pkg D（`v2.52.0`）、Pkg E（`v2.56.0`）已實作；**Pkg F 已實作（v2.59.0）**；**Pkg G 已實作（v2.60.0）**。本文件只描述規格與拆分方式，不含程式碼變更。

---

## 0. 背景與目標

前一階段讓「記帳」變快；這一階段讓**記下來的資料變成有用的提醒與決策**，並補上台灣使用者每年都會遇到的兩件事：報稅（股利）與保單。

| 痛點 | 對應方案 | 預期效果 |
| :--- | :--- | :--- |
| 同一筆記了兩次、電信費悄悄漲價、某個分類突然花很多，都要自己翻帳才會發現 | Pkg D：異常偵測 | 首頁與總覽自動列出值得留意的項目，點一下就跳到相關明細 |
| 不知道今年股利會被扣多少補充保費；五月報稅時不知道合併或分開計稅哪個划算 | Pkg E：股利稅務試算 | 全年股利、已扣與預估補充保費、兩種計稅方式的試算比較 |
| 保單散在各家公司，繳費月份、還要繳幾年、何時滿期都記不清楚 | Pkg F：保單總覽 | 一頁看完所有保單、年繳保費日曆、到期與繳費提醒 |
| 帳越記越偏，月底快照的資產有些是好幾個月前的數字 | Pkg G：月結對帳精靈 | 每月一次、照步驟完成對帳、更新手動資產、回顧異常、更新快照 |

### 非目標

- **不做報稅**：Pkg E 只是試算，不產生申報資料，也不取代財政部的報稅系統。所有稅率、級距、門檻都放在一個每年更新的設定檔，畫面上一律標示「試算僅供參考」。
- **不串接保險公司或保險存摺**，保單資料由使用者自行輸入。
- 異常偵測**不用 AI**，全部是可以預期、可以測試的規則；也不從伺服器推播（見 3.6）。
- 不新增 D1 資料表、不改同步協定。

---

## 1. 硬性架構準則（全部工作包適用）

1. **Cloudflare 免費方案預算守恆**：單次請求或 Cron 的 D1 查詢數 `<= 50`（`worker/d1Budget.ts`）。本階段新增的資料都附掛在既有的 `app_settings` 同步列，**同步 +0 D1 查詢**。推播排程（`worker/push.ts`）本來就會讀取 `app_settings`（約 217 行），保單提醒也是 **+0 查詢**。
2. **單一向後相容遷移（`0040`）**：3 個新欄位統一放在 `migrations/0040_tax_insurance_month_close.sql`，全部是 `ALTER TABLE app_settings ADD COLUMN ... NOT NULL DEFAULT ...`，在 Pkg E 一次建立（比照 `0036` 的做法）。寫入時沿用 `worker/sync.ts` 的 `optionalSettingCols` 偵測未升級的資料庫。
3. **雙介面版本對齊**：新增入口登記在 `web/src/ui/featureEntries.ts`（簡潔版放在「更多」時要補 `moreTab.ts` 的 `MORE_ACTIONS`），並通過 `tests/feature-entries.test.ts` 與 `tests/e2e/ui-variants.e2e.mjs`。
4. **首屏分包守恆**：稅務試算、保單總覽、月結精靈都用 `deferredUi.ts` 的 `lazyModule` 按需載入。異常偵測的首頁卡片只載入輕量的結果渲染，計算本身在 `requestIdleCallback`（不支援時用 `setTimeout`）裡執行。
5. **100% 離線優先與確定性計算**：所有判斷與試算都是 `shared/` 的純函式，可以單元測試，不呼叫 AI。唯一需要網路的步驟是月結精靈的「更新本月快照」，它沿用既有的 `/api/automation/snapshot`。
6. **隱私**：隱私遮罩開啟時，所有金額一律遮蔽，只顯示百分比與筆數。推播文字不含金額（沿用 `v2.39`～`v2.43` 的準則）。保單號碼屬於個資，只存在使用者自己的 `app_settings`，不寫進推播或匯出的 CSV。
7. **個人設定，不隨共同帳本同步**：稅務設定、保單、月結紀錄都屬於個人的 `app_settings`，與 `customCategories`、`quickTemplates` 的現行行為一致。

---

## 2. 工作包拆分與依賴

```mermaid
flowchart TD
    Base["基準 v2.55.x (Schema 0039，含 Pkg D、Pkg H 與帳本預算範圍)"]
    PD["Pkg D (v2.52.0): 異常與漲價偵測"]
    M40["Migration 0040<br/>tax_profile / insurance_policies / month_close"]
    PE["Pkg E (v2.56.0): 股利稅務試算"]
    PF["Pkg F (v2.59.0): 保單總覽"]
    PG["Pkg G (v2.60.0): 月結對帳精靈"]

    Base --> PD
    Base --> M40 --> PE
    M40 --> PF
    M40 --> PG
    PD --> PG
    PF -.選用：保價金更新步驟.-> PG
```

| 工作包 | 版本 | 核心內容 | 主要模組 | Migration |
| :--- | :--- | :--- | :--- | :--- |
| **Pkg D** 異常偵測 | `v2.52.0` | 4 種偵測規則、首頁／總覽「留意」卡片、忽略清單（每台裝置） | `shared/insights.ts`（新）, `web/src/ui/insightsUi.ts`（新）, `homeTab.ts`, `overviewTab.ts` | 無 |
| **Pkg E** 股利稅務試算 | `v2.56.0` | 年度股利彙整（毛額、已扣與預估補充保費、美股預扣）、合併與分開計稅比較、年度稅制設定檔 | `migrations/0040_*.sql`, `shared/taxRules.ts`（新）, `shared/dividendTax.ts`（新）, `web/src/ui/dividendTaxUi.ts`（新）, `worker/sync.ts`, `syncEngine.ts` | **`0040`**（本包建立） |
| **Pkg F** 保單總覽 | `v2.59.0` | 保單資料、年繳保費日曆、繳費與滿期提醒、一鍵記錄保費、連結保價金資產與大額攤提 | `shared/insurance.ts`（新）, `web/src/ui/insuranceUi.ts`（新）, `shared/cashflowForecast.ts`, `shared/pushNotifications.ts`, `shared/constants.ts`, `web/src/sync/syncEngine.ts`, `worker/push.ts` | 沿用 `0040`（不需要新的 migration） |
| **Pkg G** 月結對帳精靈 | `v2.60.0` | 6 步驟精靈：待確認項目 → 活存對帳 → 信用卡對帳 → 手動資產更新 → 異常回顧 → 更新快照；月結紀錄 | `shared/monthClose.ts`（新）, `web/src/ui/monthCloseUi.ts`（新）, `homeTab.ts`, `assetsTab.ts`, `creditCardUi.ts` | 沿用 `0040`（不需要新的 migration） |

**建議實作順序**：D → E → F → G，每包各開一個 PR。D 不需要遷移，可以最先上線；G 會用到 D 的偵測結果，以及 F 的保價金資產（可選）。

### Migration `0040`

```sql
-- migrations/0040_tax_insurance_month_close.sql
-- v2.56.0: 股利稅務設定、保單、月結紀錄（向後相容、+0 D1 查詢；保單與月結欄位供 v2.59.0、v2.60.0 使用）
ALTER TABLE app_settings ADD COLUMN tax_profile_json TEXT NOT NULL DEFAULT '{}';
ALTER TABLE app_settings ADD COLUMN insurance_policies_json TEXT NOT NULL DEFAULT '[]';
ALTER TABLE app_settings ADD COLUMN month_close_json TEXT NOT NULL DEFAULT '{}';
```

- **取捨**：Pkg F、G 的欄位在 Pkg E 一次建立，換取只跑一次遷移；代價是欄位名稱提早定案。之後若要改結構，另開新的遷移（目前已用到 `0041`，下一個是 `0042`），不回頭修改已套用的 `0040`。
- 3 個欄位各自比照 `quickTemplates` 的處理方式：讀取時 `normalize*` 容錯（壞資料丟棄、不拋錯）；寫入時 `p.x !== undefined ? validate*(p.x) : normalize*(existing.x)`，舊版客戶端不送欄位時保留伺服器上的值；加入 `optionalSettingCols`；JSON 備份匯入匯出比照 `quickTemplates`；衝突欄位名稱加進 `conflictUi.ts`。
- **為什麼放在 `app_settings` 而不是新資料表**：保單最多 50 筆、設定與月結紀錄都很小（序列化後合計 ≤ 40 KB），而且屬於個人設定。新資料表需要 entity registry、delta 讀取、共同帳本權限等一整套機制，成本遠高於收益。代價是這幾項與其他設定共用同一個樂觀鎖版本，兩台裝置同時修改設定時，比較容易出現衝突視窗；以這些資料的修改頻率，可以接受。

---

## 3. Pkg D：異常與漲價偵測（`v2.52.0`）

### 3.1 偵測規則

全部在 `shared/insights.ts`，輸入是快照（`cashflowLogs`、`recurringItems`、`splitReceivables`、`settings`）、今天日期與帳本範圍，輸出 `Insight[]`。

| 代號 | 名稱 | 觸發條件 | 排除 | 等級 |
| :--- | :--- | :--- | :--- | :--- |
| **D1** | 疑似重複記帳 | 一般交易以同一帳本、同一天、`twdAmount` 相同及正規化品名相同比對（NFKC、小寫、去空白；兩筆都沒有品名時比對分類）。同一發票號碼另做跨帳本精確比對 | 有 `recurringDedupKey` 的自動入帳；同一 `installmentPlanId`；被 `SplitReceivable.sourceCashflowId` 引用的紀錄（拆帳時自己那一份）；兩筆都是發票匯入且發票號碼不同（id 為 `einv-` 開頭，見前置文件 §5.6） | ⚠️ 警告 |
| **D2** | 固定費用變動（漲價） | 同一品名在最近 4 個完整月份中，至少 3 個月各出現 1 次，且這幾次金額的變異係數 ≤ 5%；**本月**同品名的金額與過去平均相差 ≥ 10% 且 ≥ NT$50 | 自動入帳（金額由使用者在常態收支設定，變動是使用者自己改的） | ℹ️ 資訊 |
| **D3** | 分類花費暴增 | 「日常花費」某分類**本月至今**的金額 > 過去 3 個完整月份平均月花費 × 1.5，且差額 ≥ NT$3,000。為避免月初誤報，本月需已過 10 天，或本月至今已超過平均的 2 倍 | 該分類已設定子預算（`categoryBudgets`）時跳過，已有預算警示，不重複提醒；過去 3 個月有任一月份沒有資料時跳過 | ℹ️ 資訊 |
| **D4** | 大額單筆 | 單筆 `twdAmount` > **同類型同分類**（以「類型＋分類」分組，例如「日常花費／其他」與「固定支出／其他」分開）過去 6 個月單筆中位數 × 5，且 ≥ NT$5,000；該組過去 6 個月至少要有 5 筆，才有比較基準 | 「稅金與大額」「投資流出」與收入類型（本來就是大額或不是支出）；有 `sinkingItemId` 的紀錄；**候選紀錄**排除有 `recurringDedupKey` 的自動入帳（例如年繳訂閱，金額由使用者在常態收支設定，理由同 D2），但這些紀錄仍計入中位數樣本 | ℹ️ 資訊 |

- 門檻值集中在 `INSIGHT_THRESHOLDS` 常數，方便調整與測試。本階段不開放使用者修改門檻，只提供每條規則的開關（見 3.4）。
- 範圍：只看最近 35 天內發生的異常（D2～D4 以本月為主；D1 往回看 35 天）。避免舊資料一直被翻出來。
- 帳本範圍：一般規則跟總覽目前選的範圍一致（`filterCashFlowsByLedgerScope`），D1 的一般交易比對以同帳本為限。
- D1 的發票精確比對以目前快照中使用者有權查看且未刪除的流水帳建索引，沿用前置文件 §5.5–5.6 的發票編號解析規則，優先使用確定性 ID，其次使用備註標記。只要同一號碼出現在不同帳本，且至少一筆屬於目前畫面選定範圍及回顧期間，就提示一次並列出涉及的帳本。比對可命中其它可見帳本中較早的紀錄。此規則可捕捉兩台裝置離線時同時將同一張發票匯到不同帳本的情況。
- 效能：一次掃描，以 `Map` 分組，O(N)。以 2 萬筆流水帳估算應在 50 ms 內完成；測試要包含 2 萬筆的效能案例。

### 3.2 資料模型

```ts
export type InsightKind = 'duplicate' | 'recurring_change' | 'category_spike' | 'large_single';

export interface Insight {
  id: string;            // 穩定識別碼，用於忽略，例如 `dup:<idA>:<idB>`、`dup-invoice:<invoiceNo>`、`spike:<ym>:<category>`
  kind: InsightKind;
  level: 'warn' | 'info';
  title: string;         // 不含金額，例如「電信費 本月比過去平均多 30%」
  detail: { amountTwd?: number; baselineTwd?: number; pct?: number; count?: number };
  logIds: string[];      // 相關流水帳，用於跳轉
  ledgerIds: string[];   // 涉及的帳本，跨帳本發票可能有多個
  detectedFor: string;   // YYYY-MM
}

export function detectInsights(input: InsightInput, opts?: { enabled?: Partial<Record<InsightKind, boolean>> }): Insight[];
```

`title` 刻意不含金額，隱私遮罩開啟時也能直接顯示；金額放在 `detail`，由 UI 依遮罩狀態決定是否顯示。

### 3.3 呈現

- **簡潔版**：首頁本月預算卡片下方，顯示「🔔 留意（N）」卡片，最多 3 筆，其餘收在「查看全部」。沒有任何項目時不顯示卡片。
- **經典版**：總覽頁頂部同樣的卡片。
- 每一筆可以：
  - **點擊**：跳到流水帳並套用篩選，只顯示 `logIds` 這幾筆（沿用 `shared/ledgerSearch.ts` 的 `LedgerSearchFilter`，新增選填的 `ids` 條件）。跨帳本提示會列出各帳本，提供對應明細的入口並保留原有查閱權限。
  - **D1 專屬「刪除其中一筆」**：列出相關紀錄及其帳本。使用者只能選擇有權刪除的紀錄，走現有的 `deleteCashFlow` 並帶 `expected` 版本。
  - **忽略**：寫入本機忽略清單（見 3.4）。
- 不打擾原則：新出現的 ⚠️ 警告（D1）在首頁卡片標上小紅點；ℹ️ 資訊類不加紅點。

### 3.4 忽略清單與開關

- 忽略清單存在**本機** IndexedDB `kv` 的 `insightDismissed:<userId>`（`Record<insightId, dismissedAt>`），保留 90 天後自動清除。
- **刻意不同步**：每忽略一次就同步一次 `app_settings`，會讓設定版本頻繁跳動，增加其他設定的衝突機率。代價是在別的裝置上會再看到同一筆；以「提醒」的性質，可以接受。
- 規則開關存在 `localStorage`（`finance_insight_rules`），在設定「通知與提醒」區塊切換，屬於每台裝置的偏好。

### 3.5 與既有功能的關係

| 既有功能 | 關係 |
| :--- | :--- |
| 分類子預算警示（`v2.39.0`） | D3 對已設預算的分類讓位，不重複提醒 |
| 訂閱雷達（`v2.41.0`） | 訂閱是自動入帳，金額由使用者控制，不屬於 D2 的偵測範圍 |
| AI 財務健檢（`v2.19.0`） | 健檢是 AI 的月度敘述；偵測結果可作為健檢的輸入（選用：把 `Insight.title` 清單放進健檢的上下文，不含金額）。本階段只預留介面，不強制串接 |

### 3.6 為什麼不推播

推播由伺服器的每小時排程送出。要在伺服器上跑偵測，就必須讀取最近 4～6 個月的全部流水帳，每位使用者每天至少多 1 次大型查詢，回應也大。這與免費方案的預算準則衝突，而且這些提醒並不緊急。本階段只在 App 內顯示；若之後要推播，只考慮 D1（重複記帳），而且應在使用者記帳的當下由客戶端提醒，不走伺服器。

### 3.7 測試

| 測試 | 內容 |
| :--- | :--- |
| `tests/insights.test.ts`（新） | 各規則的觸發與不觸發邊界（門檻 ±1）；排除條件（自動入帳、分期、拆帳、發票號碼不同、已設子預算、大額類型）；D4 不同類型的同名分類（例如兩種「其他」）不混合比較；D4 自動入帳的年繳項目不觸發但仍計入樣本；月初保護；一般交易的帳本隔離；兩台裝置將同一張發票匯入可見的不同帳本後會提示，刪除或無權查看的紀錄不參與比對；`id` 穩定（同樣的資料兩次計算得到相同 id）；2 萬筆效能 |
| UI | 忽略後不再出現、90 天後清除；隱私遮罩下不顯示金額；`ids` 篩選只顯示相關紀錄 |
| e2e | 兩個版本在有異常資料時都看得到卡片，點擊後跳到流水帳 |

---

## 4. Pkg E：股利二代健保補充保費與綜所稅試算（`v2.56.0`）

### 4.1 年度稅制設定檔（`shared/taxRules.ts`）

稅制每年可能調整，所以**所有數字集中在一個依年度索引的常數表**，程式邏輯不寫死任何數字。

```ts
export interface TaxYearRules {
  incomeYear: number;                 // 所得年度（西元），例如 2026 = 民國 115 年度，於 2027 年 5 月申報
  source: string;                     // 財政部／健保署公告出處（網址或公告文號），每年更新時必填
  verifiedAt: string;                 // 最後核對日期 YYYY-MM-DD
  brackets: Array<{ upTo: number | null; rate: number; progressiveDiff: number }>;
  dividendCreditRate: number;         // 合併計稅：股利可抵減稅額比率
  dividendCreditCap: number;          // 每一申報戶可抵減上限
  separateDividendRate: number;       // 分開計稅單一稅率
  nhiSupplementRate: number;          // 二代健保補充保費費率
  nhiSingleThreshold: number;         // 單次給付達此金額才扣取
  nhiSingleCap: number;               // 單次給付計費上限
  amtOverseasThreshold: number;       // 最低稅負制：海外所得須計入的門檻（僅提示用）
}
```

**以下數值為撰寫時的已知值，實作時必須逐項對照當年度官方公告後才能填入，並填寫 `source` 與 `verifiedAt`**：

| 項目 | 撰寫時已知值 | 需核對 |
| :--- | :--- | :--- |
| 綜所稅級距（以民國 113 年度為例） | 0～590,000：5%；～1,330,000：12%；～2,660,000：20%；～4,980,000：30%；以上：40%（累進差額 0／41,300／147,700／413,700／911,700） | ✅ 每年依物價指數調整，**115 年度的數值必須重新查證** |
| 股利可抵減稅額 | 8.5%，每申報戶上限 80,000 | ✅ |
| 股利分開計稅 | 28% | ✅ |
| 二代健保補充保費費率 | 2.11% | ✅ |
| 補充保費單次扣取門檻（股利） | 單次給付達 20,000 | ✅ |
| 補充保費單次計費上限 | 10,000,000 | ✅ |
| 最低稅負制海外所得門檻 | 每申報戶 100 萬 | ✅ |

- 查不到某年度的設定時，用最近一個已核對的年度計算，並在畫面上明顯標示「使用 X 年度稅制估算」。
- 新增測試 `tests/tax-rules.test.ts`：每個年度的級距必須遞增、累進差額必須跟級距與稅率一致（用程式驗算，避免手誤）、`source` 與 `verifiedAt` 不可為空。

### 4.2 股利資料來源與彙整（`shared/dividendTax.ts`）

| 來源 | 毛額 | 已扣補充保費 | 備註 |
| :--- | :--- | :--- | :--- |
| `stock_transactions` 的 `cash_dividend` | `totalAmount`（淨額）＋ `fee` | `fee`（現有欄位混合了匯費與二代健保，見下） | 主要來源，一筆 = 一次給付 |
| 流水帳「其他收入／股息/配息」 | `twdAmount`（只知道淨額） | 未知 | 已被 `stock_tx.linkedCashflowId` 連結的流水帳**排除**，避免重複計算 |

- **`fee` 的歧義**：現有的現金股利表單欄位叫「匯費 / 二代健保（選填）」（`stocksTab.ts` 約 2420 行），兩者混在一起。本階段**不改資料結構**，改用推估：
  - 台股、單次毛額 ≥ 門檻：預估補充保費 = `min(毛額, 上限) × 費率`。記錄的 `fee` 與預估值相差在 ±1 元內時，視為「已扣補充保費」；否則標示「已扣金額待確認」，並顯示兩個數字讓使用者自行判斷。
  - 單次毛額 < 門檻：預估補充保費為 0，`fee` 視為匯費。
  - 之後若要精確，應另外設計把 `fee` 拆成兩個欄位（需要遷移），不在本階段範圍。
- **所得來源判定**：給付明細能確認股利所得來源時，以明細為準。其次使用資產的明確市場分類（`台股`、`美股/ETF`）輔助判斷，且須能確定配息屬於該來源。幣別只用於換算，台股用 USD 或美股用 TWD 都沿用已確認的所得來源。資料互相矛盾、資產無法辨識，或僅有未註明來源的流水帳時，列入「所得來源待確認」及股利總覽，暫不計入國內股利稅額、補充保費或海外所得門檻判斷。畫面標明試算涵蓋的資料範圍。
  - **已刪除持股**：刪除持股（或同步收到刪除紀錄）時，既有裝置於本機 IndexedDB `kv` 保留精簡的市場分類、幣別與帳本對照，讓同裝置及已同步裝置上的歷史配息仍可正確分類；刪除尚有配息紀錄的持股時會先提示建議改以「賣出」保留 0 股。若於刪除後重新登入或換新裝置（全量同步不含已刪除資產），無對應資產且未於備註註明來源的配息會歸入「所得來源待確認」。
- **美股股利**：不計入綜所稅與補充保費。另外彙整「美國預扣 30% 稅額」（從 `fee` 或備註推估；若無法得知，只顯示淨額），以及海外所得總額（換算台幣）。海外所得接近最低稅負制門檻時顯示提示，**不試算**最低稅負。
- **ETF 的限制**：台股 ETF 的配息可能包含股利所得以外的成分（例如資本利得、收益平準金），補充保費與可抵減稅額只依其中的股利所得部分計算。本工具無法拆分，畫面上提示「ETF 的實際扣費與可抵減稅額以發放通知為準，本試算可能偏高」。

### 4.3 綜所稅試算

使用者在 `taxProfile` 填入**不含股利的綜合所得淨額**（也就是扣除免稅額、扣除額之後的金額；可以參考去年的核定通知書）。本工具刻意不試算免稅額與扣除額，避免變成半套的報稅軟體。

```ts
export interface TaxProfile {
  incomeYear?: number;                    // 預設今年
  netIncomeExDividendTwd?: number | null; // 不含股利的綜合所得淨額（申報戶合計）
  householdNote?: string;                 // 例如「與配偶合併申報」，僅供自己備註
  nhiExempt?: boolean;                    // 免扣取補充保費的身分（例如低收入戶等），true 時預估補充保費一律為 0
  includeLedgerIds?: string[];            // 要計入的帳本；未設定 = 跟淨資產範圍一致
}
```

- 合併計稅：`應納 = 累進稅(淨額 + 股利) − min(股利 × 可抵減比率, 上限)`；結果為負數代表可退稅。
- 分開計稅：`應納 = 累進稅(淨額) + 股利 × 分開計稅稅率`。
- 顯示兩者的應納稅額、差額與「試算建議」，並附上一行說明：「實際申報時，財政部系統會自動幫你選擇對你有利的方式，本試算讓你提早知道大概的金額」。
- **首版只試算已發放股利**：按所得年度納入截至試算日已給付且已登錄的紀錄。現行 `computeDividendCalendar` 的 `hasEstimatedFx` 只表示採用估算匯率。未來若加入「含預估」欄，需另行定義未發放股利的資料來源、給付日、每股金額、持有股數與發放後去重規則。
- 未填淨額時，只顯示補充保費與股利彙整，綜所稅區塊顯示「填入所得淨額後才能試算」。

### 4.4 呈現

- 入口：經典版放在「投資持股 → 除權息行事曆」卡片下方的「💰 股利稅務試算」；簡潔版放在「更多 → 規劃與工具」。
- 內容：年度切換、股利彙整表（每檔：次數、毛額、已扣與預估補充保費）、補充保費合計、綜所稅比較卡、美股海外所得摘要、資料品質提示（「3 筆已扣金額待確認」「2 筆只有淨額」）。
- 每年 4～5 月在首頁顯示一次「報稅季：看看股利怎麼計稅比較划算」提示，可以關閉。

### 4.5 測試

| 測試 | 內容 |
| :--- | :--- |
| `tests/dividend-tax.test.ts`（新） | 補充保費門檻邊界（19,999／20,000）、計費上限、`nhiExempt`；`fee` 與預估值的比對；排除已連結的流水帳；台股與美股以所得來源分流、跨幣別與來源待確認、未來給付日排除；合併與分開計稅的手算對照（含可抵減稅額超過上限、結果為負數的退稅情境）；缺少年度設定時退回最近年度 |
| `tests/tax-rules.test.ts`（新） | 見 4.1 |
| 同步與遷移 | `tax_profile_json` 未升級資料庫偵測、往返、舊版客戶端不覆蓋 |

---

## 5. Pkg F：保單繳費與到期總覽（`v2.59.0`）

### 5.1 資料模型（`app_settings.insurance_policies_json`）

```ts
export type PolicyType = 'life' | 'medical' | 'accident' | 'cancer' | 'long_term_care' | 'savings' | 'investment' | 'property' | 'vehicle' | 'other';
export type PremiumCycle = 'annual' | 'semiannual' | 'quarterly' | 'monthly' | 'single';

export interface InsurancePolicy {
  id: string;
  name: string;                    // 例如「OO 終身醫療」
  insurer: string;                 // 保險公司
  policyType: PolicyType;
  insured: string;                 // 被保險人（自由文字，例如「自己」「媽媽」）
  policyNoMasked?: string;         // 保單號碼只存後 4 碼，例如「****1234」（降低個資風險）
  premium: number;                 // 每期保費（原幣）
  currency: string;                // TWD、USD 等，沿用 enabledCurrencies
  cycle: PremiumCycle;
  firstDueDate: string;            // 第一期（或任一已知期）的繳費日 YYYY-MM-DD，作為推算基準
  payYears?: number | null;        // 繳費年期（例如 20 年期）；null = 繳到保單結束
  maturityDate?: string | null;    // 滿期日或保障終止日；終身型留空
  status: 'active' | 'paid_up' | 'lapsed' | 'terminated';
  linkedAssetId?: string | null;   // 連結「保單(保價金)」資產（儲蓄險、投資型）
  linkedSinkingId?: string | null; // 連結大額攤提（用攤提預存保費時）
  linkedRecurringId?: string | null; // 連結會記錄同一保費的常態收支（類型限制見 5.3）
  linkedAccountId?: string | null; // 預設扣款帳戶（活存或信用卡）
  ledgerId?: string;               // 記錄保費時寫入的帳本，預設 default
  note: string;                    // ≤ 500 字，例如保障內容摘要
  remindDaysBefore?: number;       // 繳費提醒提前天數，預設 14；0 = 不提醒
}
```

- 最多 50 張保單（`INSURANCE_POLICIES_MAX`）。
- `id` 由 `crypto.randomUUID()` 產生，驗證時限制為 1～36 字元、只含英數字與連字號。這是為了讓 5.3 的保費確定性 id 長度有上限，不可放寬。
- **保單號碼只存後 4 碼**：完整號碼在報案、理賠時才需要，存在 App 裡的風險大於便利。輸入框只接受後 4 碼。
- 繳費日推算：從 `firstDueDate` 依 `cycle` 往後推（每月 31 日這類日期依當月最後一天修正，沿用 `shared/dates.ts`），到「`firstDueDate` + `payYears`」或 `maturityDate` 為止，取較早者。`single`（躉繳）只有一期。

### 5.2 推算函式（`shared/insurance.ts`）

```ts
export function listPremiumDueDates(p: InsurancePolicy, fromYmd: string, toYmd: string): string[];
export function nextPremiumDue(p: InsurancePolicy, todayYmd: string): { date: string; amountTwd: number } | null;
export function premiumSummary(p: InsurancePolicy, todayYmd: string): { paidPeriods: number; totalPeriods: number | null; paidUpDate: string | null };
export function annualPremiumCalendar(policies: InsurancePolicy[], year: number, fx: FxRateSource): Array<{ month: number; items: Array<{ policyId: string; amountTwd: number }> }>;
```

- `paidPeriods` 是依日期推算的「理論已繳期數」，不是比對實際付款紀錄；畫面上寫明「依繳費年期推算」。
- 推算到繳費年期結束時，`status` 仍是 `active` 的保單，畫面提示「已繳清？」並提供一鍵改為 `paid_up`。

### 5.3 與既有功能整合

| 整合點 | 做法 |
| :--- | :--- |
| **未來 30 天預計現金流**（`shared/cashflowForecast.ts`） | `UpcomingObligation.sourceKind` 新增 `'insurance_premium'`。`ForecastInput` 加入 `insurancePolicies`，`buildUpcomingObligations` 會把期限內的保費列為支出（`isEstimate: true`）。同一期的保費依下方規則去重。刷卡保費併入信用卡帳單繳款日，直接扣款的保費在到期日列為支出 |
| **繳費提醒推播**（`worker/push.ts`） | 推播排程已讀取 `app_settings`，所以直接解析 `insurance_policies_json`，**+0 D1 查詢**。新增 `collectInsurancePremiumAlerts(policies, today)`，在繳費日前 `remindDaysBefore` 天與前 1 天各提醒一次，沿用 `bill_alert` 開關、`BILL_ALERT_HOURS` 與 `sent_alerts_json` 去重。推播文字：「保費提醒：『OO 終身醫療』將於 3 天後繳費」，**不含金額** |
| **記錄保費** | 保單卡片上的「記錄這期保費」：開啟記帳表單並預填類型「稅金與大額」、分類「保費」、品名、金額、日期、扣款帳戶；有連結大額攤提時一併帶入 `sinkingItemId`。使用者確認後才寫入，並以 5.3 的確定性 id 關聯該保單與期別。現行 `SyncEngine.addCashFlow` 一律產生隨機 UUID，需要新增選填的 `id` 參數（只允許 `ins-` 前綴，並套用與 `addCashFlowBatch` 相同的檢查）；一般記帳不受影響 |
| **保價金** | 連結的「保單(保價金)」資產在保單卡片上顯示目前保價金；月結精靈的「手動資產更新」步驟會優先列出它（Pkg G） |
| **淨資產** | 保單本身**不**計入淨資產，保價金仍由既有資產計算（`NetWorthHistory.insuranceAssets` 不變） |

**與 Pkg J 之後的程式碼整合（v2.57.0、v2.58.0 新增，實作時注意）**：

- **現金流**：`sourceKind` 已有 `'dividend_estimate'`，它不計入 `projectAccountLiquidity` 的最低餘額。`'insurance_premium'` 是確定的支出，**要計入**最低餘額，不可比照預估股利略過。`cashflowForecastUi.ts` 的 `SOURCE_LABELS` 是完整的 `Record`，新增 `'insurance_premium'` 時要一併補上標籤（例如「保費」），否則型別檢查不會通過。
- **推播去重**：`readBillAlertHistory`（`shared/pushNotifications.ts`）只保留特定前綴的去重鍵，目前是 `cc|sink|rec|td|trial|exd`。保費提醒的去重鍵前綴（例如 `ins:`）必須加進這個規則，否則送出紀錄會被丟棄，同一則提醒會重複推播。
- **推播查詢**：`readReminderData` 的 batch 目前有 10 條陳述式（含 J2 的持股與股票交易）。保費提醒只解析已讀取的 `app_settings`，不新增陳述式，仍是 **+0 D1 查詢**。

**保費期別與去重**：以 `policy.id + 原定繳費日（YYYY-MM-DD）` 識別一期。手動確認保費時，使用確定性流水帳 ID：

```ts
insurancePremiumRecordId(ledgerId, policyId, dueYmd) = `ins-${ledgerHash8(ledgerId)}-${policyId}-${dueYmd.replace(/-/g, '')}`
// 例：ins-1a2b3c4d-6f1c…（36 字元 UUID）-20270315，共 58 字元
```

- **id 必須包含帳本**：理由與前置文件 §5.6（PR 85 複審）相同。伺服器以 `user_id + id` 查找紀錄，SL-5 防搬移檢查（`worker/sync.ts` 約 1934～1949 行）對 tombstone 一樣生效。如果 id 不含帳本，某期保費記在共同帳本後刪除、再改記到個人帳本時，會用同一個 id 復活共同帳本的 tombstone 並被 SL-5 拒絕，造成「原紀錄已刪、新紀錄同步失敗」。
- **帳本用 8 碼雜湊而不是完整 id**：`ins-` 加上完整的帳本 UUID、保單 UUID 和日期共 87 字元，超過 64 字元的 id 上限；而前置文件實作的 `addCashFlowBatch` 會把超過 64 字元的 id **直接截斷**，不會報錯。`ledgerHash8` 是 `shared/` 的同步純函式（FNV-1a 32 位元，輸出 8 碼小寫十六進位；`default` 帳本也照算），不依賴非同步的 `crypto.subtle`。雜湊只需要在同一使用者的帳本之間不碰撞，以帳本數量來說機率可以忽略；萬一碰撞，退化成跟 id 不含帳本時一樣的行為，不會產生錯誤資料。
- 填寫不同的付款日也沿用同一個 ID（期別以原定繳費日為準）。表單若發現已有這期紀錄，開啟該筆供檢視或編輯。同步重送走現有樂觀鎖流程。
- 「同一期只記一次」由客戶端保證：以 `/^ins-[0-9a-f]{8}-(.+)-(\d{8})$/` 解析本機快照中**所有可見帳本**的流水帳，取得保單 id 與原定繳費日建立索引。同一期如已在另一帳本入帳，先顯示既有紀錄及帳本，不直接新增。
- **換帳本的流程**比照前置文件：刪除原紀錄後，在新帳本重新記錄。新帳本的 id 不同，伺服器會新增一筆，不會觸發 SL-5；同一帳本內刪除後重新記錄，則會復活原 tombstone（SL-5 允許）。

- 已有該期未刪除的流水帳時，移除該期的額外預估。已入帳的刷卡保費仍由現有信用卡帳單彙總。
- **連結常態收支時的類型差異**：常態收支允許的類型（`RECURRING_CASHFLOW_TYPES`）不含「稅金與大額」，所以透過常態收支自動入帳的保費會是「固定支出」，而「記錄這期保費」寫入的是「稅金與大額／保費」，兩者在統計上會分開。本階段在 `WEBAPP_CATEGORY_MAP` 的「固定支出」加入「保費」分類，連結常態收支時建議使用「固定支出／保費」，並在保單表單提示這個差異；不修改 `RECURRING_CASHFLOW_TYPES`，以免影響既有的預算計入範圍。
- 連結的常態收支已入帳或會產生同一期預估，或連結的大額攤提已產生涵蓋同一期的到期支出時，沿用既有項目，只列一次。兩種連結同時涵蓋該期時，優先保留由實際扣款或信用卡帳單推算出的項目。常態收支的期別對應使用連結 ID 與原定週期日期，並透過現有入帳去重鍵確認。兩種連結皆失效、停用或未涵蓋該期時，恢復保單預估。
- 尚未入帳且預計刷卡的保費，進入既有信用卡帳單預估的待入帳支出，依結帳週期計到繳款日。直接扣款計到保費到期日與對應帳戶。畫面若無有效扣款帳戶，只在全帳本支出預估顯示該期。

### 5.4 呈現

- 入口：經典版放在「資產負債 → 保單(保價金)」區塊旁的「🛡️ 保單總覽」；簡潔版放在「更多 → 規劃與工具 → 保單總覽」。
- 總覽頁：
  - 摘要：有效保單數、今年保費合計（台幣）、下一筆繳費。
  - 年繳保費日曆：12 個月長條，看得出哪幾個月是保費高峰，方便規劃大額攤提。
  - 依被保險人分組的保單卡片：類型圖示、保險公司、每期保費、下次繳費、已繳與總期數、滿期日、連結的保價金。
  - 篩選：狀態、類型、被保險人。
- 新增或編輯保單的表單，支援從「常態收支」或「大額攤提」中挑一筆既有項目帶入名稱與金額，降低初次輸入的負擔。

### 5.5 測試

| 測試 | 內容 |
| :--- | :--- |
| `tests/insurance.test.ts`（新） | 各繳費週期的日期推算（含 1/31、2/29）、繳費年期與滿期日取較早者、躉繳、`paid_up` 與 `lapsed` 不產生未來繳費；年度日曆的外幣換算 |
| `tests/cashflow-forecast.test.ts` 擴充（既有檔案） | 直接扣款與刷卡保費落在正確的到期日或帳單繳款日；手動入帳、重送、常態收支與大額攤提都不重複；連結未涵蓋該期時恢復預估 |
| Worker + D1（伺服器同步結果） | 比照前置文件 §5.8：① 擁有者把某期保費記在自己的共同帳本 → 刪除 → 改記個人帳本：新增成功、共同帳本的 tombstone 維持刪除；② 反向；③ 同一帳本刪除後重新記錄：同一個 id 復活；④ 對照組：不含帳本的 id 從共同帳本復活到個人帳本會被 SL-5 拒絕 |
| `insurancePremiumRecordId` | 長度一律 ≤ 64（UUID 帳本、`default` 帳本）；`ledgerHash8` 對相同輸入結果穩定；解析往返；保單 id 不符合 1～36 字元格式時拒絕，而不是截斷 |
| `tests/push-notifications.test.ts` 擴充（既有檔案） | 提醒天數、前 1 天提醒、去重、文字不含金額、`bill_alert` 關閉時不送 |
| 驗證 | 上限 50、保單號碼只接受 4 碼、幣別必須在啟用清單內、連結的 id 不存在時清空而非拒絕 |

### 5.6 實作備註（v2.59.0）

- **記錄這期保費的表單**：在保單總覽內開啟預填好的記帳表單（類型、分類、品名、金額、日期、扣款帳戶、帳本，有連結大額攤提時帶入 `sinkingItemId`），不共用主記帳表單，避免確定性 id 殘留在一般記帳流程。
- **連結 id 的存在檢查只在客戶端**：`SyncEngine.saveInsurancePolicies` 以本機快照清空不存在的連結；伺服器只驗證格式（+0 D1 查詢）。
- **幣別檢查**：同一張保單沿用原本的幣別時，即使該幣別之後被停用也接受，避免停用幣別後所有設定都無法儲存。
- **推播**：已入帳的期別（伺服器推播已讀取的「稅金與大額」流水帳中的 `ins-` 紀錄）不再提醒。
  - **已知限制**：推播排程只讀主帳本的「稅金與大額」流水帳與刷卡流水帳（沿用既有查詢，+0 D1 查詢）。某期保費記在其他帳本（例如共同帳本）且不是刷卡時，排程看不到這筆紀錄，繳費前仍會提醒。結果只是多一則提醒，不影響現金流或任何金額計算。
- **引擎層帳本檢查**：`SyncEngine.addCashFlow(payload, { id })` 除了格式，也比對 id 內的帳本雜湊與 `ledgerHash8(payload.ledgerId)`，不符時拒絕，避免其他呼叫端把 A 帳本的 id 寫進 B 帳本。

---

## 6. Pkg G：月結對帳精靈（`v2.60.0`）

### 6.1 時機與入口

- 首頁在**每月 25 日到次月 5 日**顯示「🧾 X 月月結」入口（與 AI 財務健檢的時間窗相同）。該月已完成月結時改成「✅ X 月已月結」，點擊可以查看紀錄。
- 經典版放在「資產負債」頁頂部；簡潔版放在首頁與「更多 → 每月自動化」。登記在 `featureEntries.ts`。
- **目標月份**：25 日～月底指「本月」；1～5 日指「上個月」。

### 6.2 步驟

精靈的每一步都可以「略過」，進度存在記憶體；中途關閉會詢問是否保留進度（存在本機 `kv`，24 小時內有效）。

| 步驟 | 內容 | 重用的既有功能 |
| :--- | :--- | :--- |
| **1. 待確認項目** | 目標月份內：分類為「其他」的流水帳筆數（可能需要重新分類）、同步衝突（`conflictCount`）、同步被拒（`kv['rejections']`）。點擊後跳到對應畫面 | `ledgerSearch` 篩選、`conflictUi.ts` |
| **2. 活存帳戶對帳** | 逐一列出啟用中的活存帳戶（`isLinkedSavings`），顯示系統推算餘額，讓使用者輸入網銀實際餘額。有差額時提供兩種處理方式（見 6.3） | `reconcileSavingsAccount` |
| **3. 信用卡對帳** | 逐一列出信用卡，輸入實際未繳金額 | `reconcileCreditCard` |
| **4. 手動資產更新** | 列出 `updateMode === '手動快照'` 且超過 25 天沒更新的資產（定存、基金、結構型商品、保價金、非自動攤還的貸款），可以直接在清單裡修改數值；有連結保單的保價金排在最前面（Pkg F）。自動攤還的貸款顯示「快照校準」按鈕 | 現有資產編輯、`reconcileLoanBalance` |
| **5. 本月回顧** | 目標月份的異常偵測結果（Pkg D），以及本月收入、支出、儲蓄率與上月的比較。提供「AI 財務健檢」入口（有設定 AI 時才顯示） | `detectInsights`、`openAiHealthCheck` |
| **6. 更新快照** | 目標月份是**本月**時：提供「更新本月淨資產快照」，確認本次對帳變更已同步後，呼叫 `/api/automation/snapshot` 並送出目標月份（前置條件見下方）。目標月份是**上個月**時：說明上月快照已在月底自動凍結，這次更新的資產會反映在本月 | `runSnapshotBtn` 的既有流程 |

**快照前置條件**：快照 API 依伺服器資料計算。精靈追蹤本次各步驟的同步變更，收到這些變更均已獲伺服器確認後才請求快照。同步返回失敗、尚待處理、衝突或拒絕時，保留進度並顯示原因。使用者可處理後重試，也可明確略過快照。

請求追加選填的 `expectedYearMonth`。伺服器以同一個台灣時間基準先比對預期月份，再計算快照。若已跨月底，回報月份不符，保留精靈的原月份並轉為上月模式，避免重試寫入錯月。既有手動快照入口仍可省略該欄位。

成功更新快照，或依流程略過第 6 步後，寫入月結紀錄（6.4），並顯示校準帳戶數、差額合計與更新資產數。略過快照的情況在摘要與 `skippedSteps` 中標明。

### 6.3 對帳差額的處理

既有的「對帳校準」會把基準重設到現在，**差額本身不會留下紀錄**。月結時，使用者常常是忘了記某幾筆帳，所以提供兩種選擇：

1. **補記差額**（建議用在差額較小、確定是漏記消費時）：建立一筆流水帳，類型「日常花費」、分類「其他」、品名「月結對帳差額」、連結該帳戶，差額為負時記支出；差額為正時改記「其他收入／其他」。補記後重新計算，差額應為 0。
2. **直接校準**（差額來源不明、或是利息等不想記帳的項目）：呼叫既有的 `reconcileSavingsAccount`，行為與現在完全相同。

兩種方式都只在使用者點選後才執行；預設不做任何事。差額為 0 時顯示 ✅，不需要操作。

### 6.4 月結紀錄（`app_settings.month_close_json`）

```ts
export interface MonthCloseState {
  closes: Record<string, {          // key: YYYY-MM
    closedAt: string;               // ISO
    reconciledAccounts: number;
    diffTwd: number;                // 差額絕對值合計
    updatedAssets: number;
    skippedSteps: number[];
  }>;
}
```

- 只保留最近 24 個月（`MONTH_CLOSE_KEEP`），寫入時自動裁掉舊的。
- 用途：首頁顯示「已月結」、月結精靈顯示上次月結的日期與差額，讓使用者看出帳是否越來越準。
- 同一個月可以重做；重做時覆蓋該月的紀錄。

### 6.5 測試

| 測試 | 內容 |
| :--- | :--- |
| `tests/month-close.test.ts`（新） | 目標月份判斷（25 日、月底、1 日、5 日、6 日）；待確認項目計數；手動資產「超過 25 天」篩選；補記差額的金額與類型（正、負、0）；紀錄只保留 24 個月 |
| `SyncEngine` | 補記差額後帳戶推算餘額等於輸入值；直接校準與既有行為一致 |
| 同步與遷移 | `month_close_json` 未升級資料庫偵測、往返 |
| 快照 API | 使用原入口時可省略預期月份；精靈傳入的月份不同時，回報錯誤且無快照寫入 |
| e2e | 兩個版本走完 6 個步驟。驗證離線恢復、部分同步成功、衝突或拒絕時不呼叫快照；資料確認後才送出；跨月底重試不寫入錯月；明確略過後可完成並標記 |

### 6.6 實作備註（v2.60.0）

- **入口**：首頁的「🧾 X 月月結」只在時間窗內顯示。經典版「資產負債」頁頂部與簡潔版「更多 → 每月自動化」的入口一直都在，非月結期間打開時說明開放時間並顯示最近一次月結紀錄，不進入步驟。
- **信用卡也可以補記差額**：第 3 步與活存相同，提供「補記差額」與「直接校準」。實際未繳比推算多時補記「日常花費／其他」支出，比推算少時補記「其他收入／其他」。
- **補記差額的日期一律用今天**，補記後重新推算的餘額會立即等於輸入值（對帳基準是「現在」，月份內較早的日期可能落在基準之前而不被計入）。第 1 步的「其他」計數不含「月結對帳差額」本身。
- **快照前置條件的追蹤方式**：`SyncEngine.trackMutations()` 記下精靈期間實際寫入本機 outbox 的 mutationId；請求快照前先 `syncNow()`，再以 `evaluateSnapshotReadiness()` 比對 outbox、衝突與被拒清單，只有全部確認才呼叫快照 API。與本次精靈無關的待同步變更不會擋住快照。本機 outbox 會把同一筆紀錄尚未送出的變更合併成一筆並改用新的 mutationId，所以 `trackMutations()` 也記下紀錄鍵（`entity:recordId`），待同步、衝突或被拒清單中只要有本次改過的紀錄，就不視為已確認（PR 113 審查）。
- **中途保留的進度**存在本機 kv（`monthCloseProgress:<userId>`），不同步；為了跳到流水帳、同步衝突或 AI 財務健檢而關閉時不詢問，直接保留。
- **快照 API**：`expectedYearMonth` 格式錯誤回 400；與伺服器台灣時間月份不符回 409 `{ code: 'month_mismatch', yearMonth }`，不寫入任何快照。

---

## 7. 安全與隱私檢查表

| 編號 | 風險 | 對策 |
| :--- | :--- | :--- |
| IT-1 | 偵測結果或推播洩漏金額 | `Insight.title` 與推播文字一律不含金額；隱私遮罩開啟時，UI 只顯示百分比與筆數 |
| IT-2 | 保單號碼外洩 | 只存後 4 碼；不寫進推播、CSV 匯出與 AI 請求 |
| IT-3 | 稅務試算被誤認為正式報稅結果 | 每個畫面都標示「試算僅供參考」，並顯示使用的稅制年度與核對日期 |
| IT-4 | 稅制數字過期或打錯 | 集中在 `taxRules.ts`；測試驗算累進差額；必填 `source`、`verifiedAt`；查無年度時明確標示 |
| IT-5 | 月結精靈誤刪或誤改資料 | 所有寫入都要使用者逐項確認；刪除重複記帳時帶版本做樂觀鎖；補記差額可以從流水帳刪除 |
| IT-6 | `app_settings` 變大，同步負擔增加 | 3 個欄位都有筆數或月份上限，合計 ≤ 40 KB；忽略清單刻意不同步 |
| IT-7 | AI 請求帶出敏感資料 | 偵測結果若提供給 AI 財務健檢，只傳 `title`，不傳金額與保單資料 |

---

## 8. 待確認事項

1. **稅制數值**：115 年度（2026 年所得、2027 年 5 月申報）的級距與扣除額，需要在實作 Pkg E 時查證財政部公告後填入（4.1）。
2. **`fee` 欄位的歧義**（4.2）：本階段用推估判斷是否已扣補充保費。如果你希望精確記錄，可以另外排一個工作包，把現金股利的扣費拆成「匯費」與「補充保費」兩個欄位（需要遷移）。
3. **D2～D4 的門檻**（3.1）：目前的數值是經驗值，建議上線後依實際資料調整。是否需要開放使用者自訂門檻？本文件建議先不開放。
4. **保單是否要計入共同帳本**：本文件設計為個人資料。如果家庭成員想共同管理全家的保單，需要另外設計共享機制，不在本階段範圍。
5. **月結精靈的「補記差額」預設分類**：目前是「日常花費／其他」。如果你習慣記成別的分類，例如新增一個「對帳差額」分類，可以在審核時調整。

---

## 9. 版本與文件更新清單

每個工作包合併時：

- `package.json` 版本號、`web/src/version.ts` 的 `APP_VERSION` 預設值與 `VERSION_HIGHLIGHTS` 新增一條（Pkg E 註明「需要資料庫遷移 `0040`」；Pkg F、G 註明「不需要資料庫遷移」）。
- `README.md` 核心特色補一行。
- `docs/DATABASE_SCHEMA.md` 補上 `app_settings` 的 3 個新欄位（Pkg E）。
- `helpGuideUi.ts` 使用說明補對應章節；Pkg E 的說明要包含「試算僅供參考」與資料品質提示的意義。
