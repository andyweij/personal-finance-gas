# SDD：找功能（功能目錄、分類篩選、搜尋與 AI 分流）

> **適用範圍**：僅限 `cloudflare-pwa/`（不動根目錄 GAS 專案）
> **基準版本**：`v2.70.0`（`DB_SCHEMA_VERSION = '0043'`）
> **版本號**：Pkg R1 `v2.71.0`（先於 AI 補分類 Pkg AC2 實作）；Pkg R2 暫定 `v2.75.0`（`v2.72.0`～`v2.74.0` 已由 AI 補分類 Pkg AC2、錄音記帳 Pkg V1 與桌布可讀性 Pkg W1／W2 使用），實作時依當時的最新版本調整。
> **涵蓋主題**：
> 1. Pkg R1：功能目錄的資料（每個功能的分類、一行簡介、關鍵字）、共用的「打開功能」函式，以及離線的「找功能」畫面（分類篩選 + 搜尋）
> 2. Pkg R2：本機搜尋找不到時，由 Gemini Decision 從功能清單中挑選；並把「其實是一句記帳」「其實是查帳問題」的輸入分流到 AI 記帳與問問帳本
>
> **狀態**：Pkg R1 已實作（`v2.71.0`）；Pkg R2 尚未實作
> **前置閱讀**：
> - `web/src/ui/featureEntries.ts`（功能入口清單）、`web/src/ui/moreTab.ts`（「更多」頁與 `MORE_ACTIONS`）
> - `docs/SDD_simple_ui_declutter.md`（「更多」頁的分組）
> - `docs/SDD_ai_category_fallback.md`（Decisions API 的串接方式、獨立額度與信心門檻）

---

## 0. 背景與目標

App 目前有 40 多個功能，分散在兩個介面版本的不同位置：

- **經典版**：功能散在 5 個分頁、分頁內的子分頁、頂列圖示和各種卡片按鈕裡。
- **簡潔版**：常用功能在首頁和底部導覽，其餘 22 個收在「更多」頁的 4 個分組，其中「年度與進階工具」預設收合。

使用者知道「有這個功能」，卻常常不知道它在哪裡；新功能出版後也很難被發現。本 SDD 新增一個兩個版本共用的「找功能」畫面：

1. **依分類瀏覽**：上方一排分類按鈕（記帳、分析、資產、投資…），點了只列出那一類的功能，每列一個按鈕，點下去直接打開該功能。
2. **搜尋**：輸入「訂閱」「保險」「匯率」之類的詞，比對功能名稱、簡介與關鍵字，完全在本機進行。
3. **AI 分流**（R2）：搜尋找不到時，例如「薪水進來要存多少？」「我上個月是不是花太多？」，請 Gemini Decision 從功能清單中挑出最可能的幾個。如果輸入其實是一句記帳（「午餐 120」）或一個查帳問題（「這個月吃飯花多少」），直接提供「用 AI 記這筆」「問問帳本」並帶入原文。

### 0.1 每個功能要寫多詳細？

**不需要詳細說明，只要一行簡介和幾個關鍵字。** 理由：

- 「找功能」的列只需要讓使用者判斷「是不是這個」，一行就夠；詳細用法已經寫在「使用說明」（`helpGuideUi.ts` 的 16 段說明），列上可以連過去。
- 本機搜尋需要的是**使用者會打的詞**（同義詞、口語），不是完整說明。例如「代墊與拆帳」的關鍵字是「分帳、AA、幫付、還錢、欠款」。
- Decisions API 的選項描述（`criteria`）文件建議寫「簡短描述」，太長反而降低準確度。
- 長度上限用測試把關（§3.1），避免日後越寫越長。

### 0.2 非目標

- 不改動任何功能本身，也不改變現有入口的位置。
- 不做全文搜尋帳目或 Memo 內容（那是「問問帳本」與 Memo 自己的搜尋）。
- 不讓 AI 直接執行動作：AI 只負責排序候選，使用者點了才打開。
- 不新增 D1 資料表、不需要 migration、不改同步協定。

---

## 1. 架構準則

1. **單一資料來源**：分類、簡介、關鍵字都寫在 `featureEntries.ts`，與既有的入口資料放在一起。新增功能時漏填，由 `tests/feature-entries.test.ts` 擋下。
2. **一個「打開功能」函式**：新增 `openFeatureEntry(ctx, id)`，依目前的介面版本走經典版或簡潔版的入口。「找功能」畫面、AI 分流，以及日後的深層連結都用它。
3. **離線優先**：R1 完全在本機運作，不呼叫任何 API。R2 的 AI 只在本機搜尋沒有好結果、而且使用者按下「請 AI 找」時才呼叫。
4. **隱私**：R2 送出的只有使用者在搜尋框打的那句話，以及功能清單（名稱與簡介，屬於 App 本身的公開內容）。不送任何帳目、金額或帳戶。
5. **額度**：R2 沿用 AI 補分類的獨立額度（`ai_usage` 的 `YYYY-MM-DD#decide` 列、`AI_DECISION_DAILY_LIMIT`），不占 `AI_DAILY_LIMIT`。
6. **雙介面一致**：「找功能」本身也是一個功能，登記在 `featureEntries.ts`，兩個版本都要有入口（§3.4），並通過 `tests/feature-entries.test.ts` 與 `tests/e2e/ui-variants.e2e.mjs`。
7. **首屏分包**：「找功能」畫面用 `deferredUi.ts` 的 `lazyModule` 按需載入。目錄資料本來就在首屏（`featureEntries.ts` 是純資料），不增加首屏體積以外的成本。

---

## 2. 工作包

| 工作包 | 版本（暫定） | 核心內容 | 主要模組 | Migration |
| :--- | :--- | :--- | :--- | :--- |
| R1 | `v2.71.0` | 目錄資料、`openFeatureEntry`、AI 功能補進目錄、「找功能」畫面（分類篩選 + 本機搜尋） | `featureEntries.ts`、`featureFinder.ts`（新增，純函式）、`featureNav.ts`（新增）、`featureFinderUi.ts`（新增）、`moreTab.ts` | 無 |
| R2 | `v2.75.0` | 「請 AI 找」：Decisions API 從功能與意圖中挑選；記帳句子／查帳問題分流 | `shared/aiFeatureRoute.ts`（新增）、`worker/index.ts`、`featureFinderUi.ts` | 無 |

R2 依賴 R1 的目錄資料與 `openFeatureEntry`。

---

## 3. Pkg R1：功能目錄與「找功能」畫面

### 3.1 目錄資料：`featureEntries.ts` 新增欄位

```ts
/** 「找功能」的分類（所有功能都要有，和「更多」頁的 MoreGroup 無關） */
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

export interface FeatureEntry {
  id: string;
  label: string;
  classic: ClassicEntry;
  simple: SimpleEntry;
  /** v2.71.0：找功能的分類 */
  area: FeatureArea;
  /** v2.71.0：一行簡介，6～40 字，說明「這個功能能幫你做什麼」 */
  summary: string;
  /** v2.71.0：使用者可能會打的詞（同義詞、口語），2～8 個，每個 1～10 字 */
  keywords: readonly string[];
  /** v2.71.0：對應的使用說明段落（有的話，列上會出現「看說明」） */
  help?: HelpSectionId;
  /** v2.71.0：不出現在找功能（例如只是某功能的另一個入口） */
  hiddenInFinder?: boolean;
}
```

- `HelpSectionId` 要從 `helpGuideUi.ts` 移到不 import 畫面模組的檔案（例如 `web/src/ui/helpSections.ts`），因為 `featureEntries.ts` 規定只放資料、不 import 畫面模組。
- 現有 42 筆都要補上 `area`、`summary`、`keywords`。範例：

| id | area | summary | keywords |
| :--- | :--- | :--- | :--- |
| `splits` | `assets` | 記下幫別人代墊的錢和拆帳，追蹤誰還沒還 | 分帳、AA、幫付、還錢、欠款 |
| `recurring` | `plan` | 每月固定的收入、支出與訂閱，到期自動記帳 | 訂閱、房租、薪水、月費、扣款、Netflix |
| `fx` | `system` | 啟用其他幣別、設定匯率 | 美金、日幣、外幣、匯率、換錢 |
| `month_close` | `plan` | 每月底一步步對帳、更新資產與淨值快照 | 對帳、月底、結算、淨值 |
| `einvoice_import` | `record` | 匯入電子發票載具的消費紀錄，自動分類並排除重複 | 發票、載具、財政部、匯入 |
| `month_close_home` | `plan` | （首頁的月結入口，與 `month_close` 重複） | — |

  `month_close_home` 這類「同一個功能的第二個入口」設 `hiddenInFinder: true`，避免搜尋結果重複。

- **測試**（`tests/feature-entries.test.ts` 新增）：
  - 每筆都有 `area`（且在 `FEATURE_AREA_TITLES` 內）；沒有 `hiddenInFinder` 的，`summary` 長度 6～40，`keywords` 2～8 個、每個 1～10 字、不重複、不等於 `label`。
  - `help` 存在時必須是合法的 `HelpSectionId`。
  - 每個分類至少有 2 個功能（避免篩選出空列表）。

### 3.2 AI 功能補進目錄：`FEATURE_ACTIONS`

AI 一句話記帳、拍收據、問問帳本、月度健檢的按鈕是程式動態產生的（首頁膠囊列、經典版的 AI 列），沒有固定的元素 id，所以不能放進 `FEATURE_ENTRIES`（它的測試會檢查 `index.html` 裡有那個元素）。改成另一份「動作型條目」：

```ts
/** v2.71.0：沒有固定元素、由程式直接打開的功能（只出現在找功能） */
export interface FeatureAction {
  id: string;
  label: string;
  area: FeatureArea;
  summary: string;
  keywords: readonly string[];
  help?: HelpSectionId;
  /** 需要 AI 設定才能用；沒設定時列上顯示「需要先設定 AI」並改為打開 AI 設定 */
  needsAi?: boolean;
}

export const FEATURE_ACTIONS = [
  { id: 'ai_quick_entry', label: 'AI 一句話記帳', area: 'record', needsAi: true, ... },
  { id: 'ai_photo', label: '拍收據記帳', area: 'record', needsAi: true, ... },
  { id: 'ai_ask', label: '問問帳本', area: 'review', needsAi: true, ... },
  { id: 'ai_health', label: 'AI 月度財務健檢', area: 'review', needsAi: true, ... },
] as const satisfies readonly FeatureAction[];
```

每個動作的實作寫在 `featureNav.ts` 的 `FEATURE_ACTION_HANDLERS: Record<FeatureActionId, (ctx, text?) => void>`（漏寫一個 TypeScript 就會報錯，比照 `MORE_ACTIONS`），呼叫既有的 `openAiQuickEntry`、`openAiPhotoPrompt`、`openAiAskModal`、`openAiHealthCheck`。

### 3.3 共用的「打開功能」：`web/src/ui/featureNav.ts`（新增）

```ts
export function openFeatureEntry(ctx: UiContext, id: FeatureEntryId | FeatureActionId): void;
```

| 條目種類 | 經典版 | 簡潔版 |
| :--- | :--- | :--- |
| `FEATURE_ACTIONS` | 呼叫對應的 handler | 同左 |
| `simple.kind === 'more'` | 依 `classic` 處理（見下列） | 呼叫既有的 `MORE_ACTIONS[id]`（從 `moreTab.ts` 匯出） |
| `simple.kind === 'nav'` | 依 `classic` 處理 | `ctx.navigateToTab(tab)` |
| `simple.kind === 'quickadd'` | 依 `classic` 處理 | 打開「＋記一筆」面板（點 `#simpleAddBtn`） |
| `simple.kind === 'element'` | 依 `classic` 處理 | 切到 `tab`，再處理 `elementId`（見下列） |

處理 `elementId`（兩個版本相同）：

1. 有 `tab` 時先 `ctx.navigateToTab(tab)`，等分頁內容渲染好（沿用 `moreTab.ts` 的 `whenRegionReady`）。工具分頁的子分頁（`subtab-*`）改用 `openToolsSubtab`。
2. 元素是 `<button>`（例如「刷卡選卡小幫手」的 `openCardPickerBtn`）→ 直接點它，打開該功能。
3. 其他元素（卡片、區塊）→ 展開所在的收合區塊（沿用 `openAssetSection`）、捲動到元素，並加上 1.5 秒的醒目外框（`.feature-flash`），讓使用者知道是哪一塊。
4. 元素不存在或被隱藏（例如功能需要某個條件才出現）→ 改為打開「使用說明」的對應段落；沒有對應段落時顯示 toast「這個功能目前不在畫面上」。

如果自動判斷不適用某個入口，可以在條目上加 `classic.open?: 'click' | 'reveal'` 覆寫。

> `moreTab.ts` 的 `openToolsSubtab`、`scrollToSection`、`MORE_ACTIONS` 改為匯出（或搬到 `featureNav.ts`），讓兩邊共用同一份實作，不重複。

### 3.4 「找功能」畫面：`web/src/ui/featureFinderUi.ts`（新增）

以彈窗呈現（沿用 `openModal`），兩個版本共用同一份畫面：

```
┌──────────────────────────────────────┐
│ 找功能                            ✕ │
│ ┌──────────────────────────────────┐ │
│ │ 🔍 搜尋功能，例如「訂閱」「匯率」 │ │
│ └──────────────────────────────────┘ │
│ [全部] [記帳與明細] [分析與回顧]     │
│ [資產與現金] [投資] [預算與規劃] …   │
│                                      │
│ 預算與規劃                           │
│ ┌──────────────────────────────────┐ │
│ │ 固定收支與訂閱               ›  │ │
│ │ 每月固定的收入、支出與訂閱…  說明 │ │
│ ├──────────────────────────────────┤ │
│ │ 月結對帳精靈                 ›  │ │
│ │ 每月底一步步對帳、更新資產…  說明 │ │
│ └──────────────────────────────────┘ │
└──────────────────────────────────────┘
```

- **分類按鈕**：單選；「全部」時依分類分組列出，選了某一類只列那一類。最後選的分類記在這台裝置（`localStorage`，只存分類 id）。
- **每一列**：名稱、一行簡介、右側箭頭；有 `help` 時多一個「說明」連結（`openHelpGuideModal(help)`）。點列 → 關閉彈窗 → `openFeatureEntry(ctx, id)`。
- **搜尋**：輸入時（150 毫秒防抖）用本機的 `searchFeatures`（§3.5）排序，搜尋時忽略分類篩選，直接列出結果。沒有結果時顯示「找不到，換個說法？」，R2 之後再加上「✨ 請 AI 找」。
- **需要 AI 的動作**：沒有設定 AI 時，列上註明「需要先設定 AI」，點了改為打開 AI 設定（`openAiSettings`）。
- **鍵盤**：開啟時游標在搜尋框；↑／↓ 選列、Enter 打開、Esc 關閉。

**入口**（登記為 `featureEntries.ts` 的新條目 `feature_finder`，area `system`）：

| 版本 | 位置 | 元素 |
| :--- | :--- | :--- |
| 經典版 | 頂列新增 🔍 圖示按鈕，放在隱藏金額按鈕左邊 | `#featureFinderBtn` |
| 簡潔版 | 「更多」頁最上方一個假的搜尋框（點了打開「找功能」並聚焦搜尋框） | `#moreFeatureSearch`（`simple: { kind: 'element', tab: 'more', elementId: 'moreFeatureSearch' }`） |

經典版的頂列按鈕在簡潔版隱藏（頂列已有「更多」按鈕，不重複）。

### 3.5 本機搜尋：`web/src/ui/featureFinder.ts`（新增，純函式）

```ts
export interface FinderItem {
  id: string;
  label: string;
  area: FeatureArea;
  summary: string;
  keywords: readonly string[];
  kind: 'entry' | 'action';
}

export function buildFinderCatalog(): FinderItem[];
export function searchFeatures(catalog: readonly FinderItem[], query: string): Array<{ item: FinderItem; score: number }>;
```

比對規則（全部先做 NFKC、轉小寫，沿用 `normalizeForMatch`）：

| 命中 | 分數 |
| :--- | :--- |
| 名稱完全相同 | 100 |
| 名稱以查詢開頭 | 80 |
| 關鍵字完全相同 | 70 |
| 名稱包含查詢 | 60 |
| 關鍵字包含查詢，或查詢包含某個關鍵字 | 45 |
| 簡介包含查詢 | 25 |

- 查詢有空白時拆成多個詞，每個詞都要命中（AND），分數相加。
- 「查詢包含關鍵字」讓「怎麼記訂閱」也能找到「固定收支與訂閱」；關鍵字至少 2 個字才用這條，避免「卡」這種單字到處命中。
- 同分依目錄順序；最多列 12 筆；分數低於 25 不列。
- 不做拼音或錯字容忍（不值得增加的複雜度；AI 分流負責這部分）。

### 3.6 測試

- `tests/feature-finder.test.ts`（新增）：分數規則、AND、多詞、「查詢包含關鍵字」、單字關鍵字不反向比對、`hiddenInFinder` 不出現、上限 12 筆。
- `tests/feature-entries.test.ts`：§3.1 的欄位檢查；`FEATURE_ACTIONS` 每個 id 都有 handler（TypeScript 已保證，測試再確認 id 不和 `FEATURE_ENTRIES` 重複）。
- `tests/e2e/ui-variants.e2e.mjs`：
  - 兩個版本都從入口打開「找功能」。
  - 點每個分類，列表不為空。
  - 搜尋「訂閱」→ 第一筆是「固定收支與訂閱」→ 點下去，結果和從原本入口進去相同（比照既有的 `data-expect` 檢查）。
  - **逐一打開目錄裡的每一個功能**（兩個版本），確認沒有頁面錯誤、也沒有落到「這個功能目前不在畫面上」。這同時驗證了 `openFeatureEntry` 對每個入口都有效。

---

## 4. Pkg R2：AI 分流

### 4.1 什麼時候呼叫

「找功能」的搜尋框按 Enter，或本機搜尋**沒有結果、或最高分低於 60** 時，結果列表下方出現：

```
找不到想要的？  [✨ 請 AI 找]
```

使用者按了才呼叫（搜尋框是邊打邊搜，自動呼叫會在打字途中送出半句話）。條件：AI 已設定、在線上、查詢 2～100 字。

### 4.2 選項

一次 `choice` 題目，選項包含：

1. **目錄中每個功能**（`hiddenInFinder` 除外，約 45 個）：選項鍵 `f_<id>`，描述是「名稱：簡介」。
2. **三個意圖**：
   - `i_record`：「使用者在描述一筆要記的帳（例如：午餐 120、昨天加油 1500）」
   - `i_ask`：「使用者在問自己帳目的數字（例如：這個月吃飯花多少、去年保險繳多少）」
   - `i_other`：「和這個記帳 App 的功能無關」（文件建議用非位置性的鍵名，不用 `none_of_the_above`）

選項總數遠低於 255 的上限。選項鍵只用 ASCII（功能 id 本來就是 `[a-z_]`）。

題目（`instructions`）：「使用者在記帳 App 的『找功能』搜尋框輸入了：「{query}」。哪一個選項最符合他想做的事？」
共用輸入（`input`）：「這是台灣的個人記帳 App，功能清單如選項所示。」

### 4.3 Worker 端點：`POST /api/ai/find-feature`

- 本文：`{ query: string, options: Array<{ id: string; description: string }> }`。
  - 功能清單由前端送出：目錄資料在前端，而且屬於 App 的公開內容，不涉及隱私。
  - sanitize：`query` 1～100 字；`options` 2～80 個；`id` 符合 `^[fi]_[a-z0-9_]{1,40}$` 且不重複；`description` 截到 80 字。
- 呼叫 `geminiDecide`（`worker/aiDecision.ts`，AI 補分類已實作），單一題目、`label: 'find-feature'`。
- 額度：`reserveAiRequest(db, userId, decisionUsageDay(day), aiDecisionDailyLimit(env))`，與 AI 補分類共用。
  - 實作時把 `/api/ai/categorize` 裡「取金鑰 → 扣額度 → 呼叫 → 記 token」的流程抽成 `withAiDecisionKey`，兩個端點共用。
- 回傳：機率前 3 名 `{ ranked: [{ option, p }], decisionUsedToday, decisionDailyLimit }`。

### 4.4 前端呈現

依第一名的種類與信心（門檻比照 AI 補分類，放在 `shared/aiFeatureRoute.ts`，之後可調整）：

| 第一名 | `p >= 0.35` | `p < 0.35` |
| :--- | :--- | :--- |
| 功能 `f_*` | 列出前 3 名中所有功能（`p >= 0.1`），標「✨ AI 建議」，點了照常 `openFeatureEntry` | 「AI 也不確定，試試分類瀏覽？」並切回「全部」 |
| `i_record` | 「這看起來是一筆帳 → [✨ 用 AI 記這筆]」：帶入原文打開 AI 一句話記帳（`prefillSharedTextToAi`，**不自動送出**） | 同上，但同時列出功能候選 |
| `i_ask` | 「這看起來是查帳問題 → [✨ 問問帳本]」：帶入原文打開問問帳本（`openAiAskModal(ctx, query)`，**不自動送出**） | 同上 |
| `i_other` | 「這好像不是 App 裡的功能」 | 同左 |

- 不顯示百分比（和補分類不同，這裡使用者在意的是「去哪裡」，不是 AI 有多確定）。
- 同一個查詢只問一次（記憶體快取，最多 50 筆）。
- 錯誤（離線、額度用完、安全過濾）：顯示一行灰字說明，不跳 toast，分類瀏覽照常可用。
- 帶入 AI 記帳或問問帳本時，**那邊才會用到一般的 AI 額度**；分流本身只扣決策額度。

### 4.5 測試

- `tests/ai-feature-route.test.ts`（新增）：sanitize（長度、id 格式、重複、選項數）、選項與題目組成、結果解析、未知選項丟棄、門檻邊界。
- 端點：mock `fetch`，確認送到 `/v1beta/decisions`、計數在 `#decide` 列、sanitize 失敗不扣額度、安全過濾的訊息。
- e2e：mock `/api/ai/find-feature`，兩個版本各測：功能候選可點、`i_record` 帶入原文到 AI 記帳輸入框、`i_ask` 帶入原文到問問帳本，兩者都沒有自動送出。

---

## 5. 驗收清單

| # | 情境 | 預期 |
| :--- | :--- | :--- |
| 1 | 經典版點頂列 🔍、簡潔版點「更多」頁的搜尋框 | 打開同一個「找功能」，游標在搜尋框 |
| 2 | 點「投資」分類 | 只列出投資相關功能，每列有一行簡介 |
| 3 | 點任一列 | 打開的位置和從原本入口進去相同；兩個版本都是 |
| 4 | 搜尋「訂閱」「美金」「AA」 | 分別找到固定收支與訂閱、多幣別與匯率、代墊與拆帳 |
| 5 | 離線 | 分類與搜尋照常可用，不顯示「請 AI 找」 |
| 6 | 沒設定 AI | 不顯示「請 AI 找」；AI 功能的列註明「需要先設定 AI」 |
| 7 | （R2）搜尋「薪水進來要存多少」找不到，按「請 AI 找」 | 列出 AI 建議的功能（例如財務目標、預算） |
| 8 | （R2）輸入「午餐 120」並按「請 AI 找」 | 出現「用 AI 記這筆」，點了帶入原文、不自動送出 |
| 9 | （R2）輸入「這個月吃飯花多少」 | 出現「問問帳本」，點了帶入原文、不自動送出 |
| 10 | 新增功能時沒填簡介或關鍵字 | `tests/feature-entries.test.ts` 失敗 |

---

## 6. 未決事項（審核時決定）

1. **分類的切法**：§3.1 的 7 類是初稿。要不要直接沿用「更多」頁的 4 組？不建議，因為那 4 組只涵蓋「更多」頁的 22 個功能，而且是依使用頻率分組，不是依主題分組。
2. **經典版入口的位置**：頂列空間有限，🔍 放在隱藏金額按鈕左邊是否擠？替代方案是放在「總覽」分頁的使用說明按鈕旁。
3. **簡潔版要不要也放在首頁？** 目前只放在「更多」頁頂端。首頁已經精簡過（Pkg M2），建議先不放，看使用情況再決定。
4. **R2 的意圖分流要不要也放在首頁的 AI 輸入框？** 也就是讓「AI 一句話記帳」的輸入框在偵測到問題時改問帳本。這會改變既有功能的行為，建議另寫 SDD。
5. **使用統計**：要不要在本機記錄「搜尋了什麼卻沒點任何結果」（只存在這台裝置，用來補關鍵字）？涉及使用者輸入的內容，預設不做。

---

## 7. 出版時要一起更新的地方

- 每個工作包各自更新：`package.json` `version`、`web/src/version.ts` 的 `APP_VERSION` 預設值、`VERSION_HIGHLIGHTS` 新增第一筆（註明**不需要 DB migration**）、`docs/DATABASE_SCHEMA.md` 開頭的版本。
- `DB_SCHEMA_VERSION` 維持 `'0043'`。
- `helpGuideUi.ts` 的「快速上手」段落補一句「找不到功能時，用 🔍 找功能（簡潔版在『更多』頁最上方）」。
- `featureEntries.ts` 檔頭的「新增功能時」說明補上第 4 點：填寫 `area`、`summary`、`keywords`。
- CLAUDE.md 的「Two UI variants」步驟補上同一點。
