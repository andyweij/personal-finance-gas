# SDD：快速記帳入口、記帳自動分類規則與電子發票載具匯入（`v2.49.0` ～ `v2.51.0`）

> **適用範圍**：僅限 `cloudflare-pwa/`（不動根目錄 GAS 專案）
> **基準版本**：`v2.48.1`（`DB_SCHEMA_VERSION = '0036'`）
> **涵蓋主題**（「第一級：成本低、每天都會用到」）：
> 1. 主畫面快速入口：manifest `shortcuts`、`share_target`，以及 iOS 用的 deep link（`?action=`）
> 2. 記帳自動分類規則（關鍵字 → 類型／分類／品名）
> 3. 電子發票載具 CSV 匯入（含重複比對）
>
> **狀態**：已實作（PR 87）：Pkg A `v2.49.0`、Pkg B `v2.50.0`（migration `0037`）、Pkg C `v2.51.0`。審核經過見 PR 84、85。

---

## 0. 背景與目標

目前最常做的事是「記一筆」，但入口必須「開 App → 切到記帳頁或按＋ → 選類型 → 選分類 → 輸入」。本階段的目標是把**記帳的摩擦**降到最低：

| 痛點 | 對應方案 | 預期效果 |
| :--- | :--- | :--- |
| 開 App 後還要多點幾下才能記帳 | Pkg A：主畫面長按捷徑、iOS 捷徑 deep link | 從主畫面一步進到記帳表單或 AI 拍照 |
| 付款截圖要先存相簿，再回 App 選照片 | Pkg A：`share_target` 接收分享的圖片 | 在付款 App 按「分享 → 金流嶼」直接送進 AI 拍照記帳 |
| 每次都要手動選分類，同一家店要選很多次 | Pkg B：自動分類規則 | 記帳表單、AI 草稿和發票匯入共用同一套規則自動帶出分類 |
| 電子發票的消費要一筆筆重打 | Pkg C：載具 CSV 匯入 | 一次匯入整月發票，自動分類並排除已記過的帳 |

### 非目標（本階段不做）

- 不串接財政部電子發票 API（需要申請 appID，且要把載具驗證碼交給伺服器，隱私與維運成本都高）。
- 不做銀行或信用卡帳單自動抓取。
- 規則**不**支援正規表示式（避免 ReDoS，並與 `shared/autocomplete.ts` 的純子字串比對一致）。
- 不改動同步協定、不新增 D1 資料表。

---

## 1. 硬性架構準則（沿用並適用全部工作包）

1. **Cloudflare 免費方案預算守恆**：單次請求或 Cron 的 D1 查詢數 `<= 50`（`worker/d1Budget.ts`）。本階段新增的規則設定附掛在既有 `app_settings` 同步列，**同步 +0 D1 查詢**；發票匯入走既有 `SyncEngine` 外送佇列（每次請求最多 `SYNC_MAX_MUTATIONS_PER_REQUEST = 20` 筆），不新增後端匯入端點。
2. **單一向後相容遷移（`0037`）**：只有 Pkg B 需要 `ALTER TABLE app_settings ADD COLUMN category_rules_json TEXT NOT NULL DEFAULT '[]'`。比照 `0036`，沿用 `worker/sync.ts` 的 `optionalSettingCols` 機制，偵測未升級的資料庫並提示，不會讓舊資料庫同步失敗。
3. **雙介面版本對齊**：新增的入口都要登記在 `web/src/ui/featureEntries.ts`（簡潔版放在「更多」的話，要補 `moreTab.ts` 的 `MORE_ACTIONS`），並通過 `tests/feature-entries.test.ts` 和 `tests/e2e/ui-variants.e2e.mjs`。
4. **首屏分包守恆**：規則管理彈窗、發票匯入精靈都用 `deferredUi.ts` 的 `lazyModule(() => import(...))` 按需載入。
5. **100% 離線優先與確定性計算**：規則比對、發票解析和重複比對全部是 `shared/` 的純函式，在本機完成，不呼叫 AI、不發網路請求（寫入後由 `SyncEngine` 背景同步）。
   - `v2.70.0` 起的有限例外：規則沒命中時，記帳表單可選擇性地請 AI 補分類；規則比對本身不變。見 [SDD_ai_category_fallback.md](./SDD_ai_category_fallback.md)。
6. **隱私**：分享進來的圖片只暫存在本機（Cache Storage），交給 AI 解析或使用者取消後立即刪除；發票 CSV 不上傳伺服器原檔，只送出使用者確認後的記帳資料。
7. **多 manifest 一致性**：App 圖示功能（`v2.48.0`）有 7 份 manifest（`manifest.webmanifest` 與 `manifest-*.webmanifest`）。`shortcuts` 與 `share_target` 必須**每一份都相同**，由新增的單元測試把關。

---

## 2. 工作包拆分與依賴

```mermaid
flowchart TD
    Base["基準 v2.48.1 (Schema 0036)"]
    PA["Pkg A (v2.49.0): 快速入口<br/>shortcuts + share_target + ?action= deep link"]
    M37["Migration 0037<br/>app_settings.category_rules_json"]
    PB["Pkg B (v2.50.0): 記帳自動分類規則"]
    PC["Pkg C (v2.51.0): 電子發票載具 CSV 匯入"]

    Base --> PA
    Base --> M37 --> PB --> PC
```

| 工作包 | 版本 | 核心內容 | 主要模組 | Migration |
| :--- | :--- | :--- | :--- | :--- |
| **Pkg A** 快速入口 | `v2.49.0` | 7 份 manifest 加 `shortcuts`／`share_target`；`main.ts` 解析 `?action=`；`sw.js` 接收分享 POST；Worker 的 `/share-target` 後援；iOS 捷徑教學 | `web/public/*.webmanifest`, `web/public/sw.js`, `web/src/main.ts`, `web/src/ui/quickActions.ts`（新）, `web/src/ui/aiUi.ts`, `worker/index.ts`, `wrangler.toml.example`, `helpGuideUi.ts` | 無 |
| **Pkg B** 自動分類規則 | `v2.50.0` | `shared/categoryRules.ts` 純函式；設定裡的規則管理；套用在記帳表單、AI 草稿；從現有流水帳一鍵產生建議規則 | `migrations/0037_category_rules.sql`, `shared/categoryRules.ts`（新）, `shared/types.ts`, `shared/validation.ts`, `worker/sync.ts`, `web/src/sync/syncEngine.ts`, `web/src/ui/categoryRulesUi.ts`（新）, `logTab.ts`, `aiUi.ts` | **`0037`** |
| **Pkg C** 電子發票匯入 | `v2.51.0` | `shared/einvoice.ts` 解析與重複比對；匯入精靈（預覽、勾選、帳本與帳戶選擇）；套用 Pkg B 規則；批次寫入 | `shared/einvoice.ts`（新）, `web/src/ui/einvoiceImportUi.ts`（新）, `web/src/sync/syncEngine.ts`, `featureEntries.ts` | 無 |

**建議實作順序**：A → B → C。A 和 B 互不相依，可以並行；C 依賴 B 的規則引擎。每個工作包各開一個 PR。

---

## 3. Pkg A：主畫面快速入口（`v2.49.0`）

### 3.1 平台支援現況（設計前提）

| 能力 | Android Chrome（已安裝 PWA） | 桌面 Chrome / Edge | iOS / iPadOS Safari |
| :--- | :---: | :---: | :---: |
| manifest `shortcuts`（長按圖示選單） | ✅ | ✅（右鍵 Dock／工作列） | ❌ 不支援 |
| manifest `share_target`（出現在分享選單） | ✅ | ⚠️ 部分平台 | ❌ 不支援 |
| URL deep link（`/?action=...`） | ✅ | ✅ | ✅ |

因此 iPhone 使用者的主路徑是 **deep link 加上 Apple「捷徑」App**：在捷徑 App 建立「打開 URL `https://<網域>/?action=add-expense`」，可以加入主畫面、設定「背面輕點」或 iPhone 15 Pro 以後的動作按鈕。App 內的使用說明要提供可複製的網址與步驟。

> ⚠️ iOS 的「打開 URL」會在 Safari 開啟，不一定進入已加入主畫面的 PWA（standalone）。所以 `?action=` 必須在**一般瀏覽器分頁**也能正常運作（登入狀態、IndexedDB 都要可用）。iOS 上 PWA 與 Safari 的儲存空間是分開的，教學裡必須說明「第一次要在 Safari 登入一次」。

### 3.2 Deep link 協定：`?action=`

| `action` 值 | 行為 | 前提 |
| :--- | :--- | :--- |
| `add-expense` | 開啟記帳表單，類型預選「日常花費」，焦點放在金額 | 無 |
| `add-income` | 開啟記帳表單，類型預選「其他收入」 | 無 |
| `ai-text` | 開啟 AI 一句話記帳並聚焦輸入框 | `isAiQuickEntryReady()`；否則退回 `add-expense` 並顯示「AI 記帳尚未設定」提示 |
| `ai-photo` | 開啟記帳表單並顯示「📷 選擇照片」大按鈕 | 同上 |
| `shared-image` | 讀取 Service Worker 暫存的分享圖片，送進 AI 拍照記帳 | 由 `share_target` 流程產生，不給使用者手動使用 |
| 其他 / 空值 | 忽略，照常開啟 | — |

規則：

1. 白名單比對，未知值一律忽略（不得把參數拼進 DOM 或 selector）。
2. **等鎖屏解除後才執行**。有 PIN／Face ID 鎖時先把 action 暫存在記憶體（不寫 `localStorage`），`closeLockScreen` 之後再觸發。未登入時捨棄，不在登入後執行（避免共用裝置誤觸）。
3. 執行前用 `history.replaceState` 移除 `action` 參數，重新整理不會再觸發（比照現有 `joinLedger` 的做法）。
4. 兩種介面都支援：簡潔版呼叫 `ctx.openQuickAdd()`，經典版呼叫 `ctx.navigateToTab('log')`，與 `openAiQuickEntry` 現有邏輯一致。
5. 新模組 `web/src/ui/quickActions.ts` 輸出 `parseQuickAction(search: string): QuickAction | null`（純函式，可單元測試）和 `runQuickAction(ctx, action)`。

#### `ai-photo` 的瀏覽器限制

`input[type=file].click()` 必須在使用者手勢內呼叫，從 deep link 開啟時**不能**自動跳出相機。因此 `ai-photo` 只會開啟面板並顯示醒目的「📷 選擇照片」按鈕，讓使用者再點一下。這是刻意的設計，不是缺陷。

### 3.3 manifest `shortcuts`

7 份 manifest 都加入以下內容（`icons` 用通用的 96×96 圖示，與 App 圖示款式無關）：

```json
"shortcuts": [
  { "name": "記一筆支出", "short_name": "支出", "url": "/?action=add-expense", "icons": [{ "src": "/icons/shortcut-expense-96.png", "sizes": "96x96", "type": "image/png" }] },
  { "name": "記一筆收入", "short_name": "收入", "url": "/?action=add-income", "icons": [{ "src": "/icons/shortcut-income-96.png", "sizes": "96x96", "type": "image/png" }] },
  { "name": "AI 拍照記帳", "short_name": "拍照", "url": "/?action=ai-photo", "icons": [{ "src": "/icons/shortcut-photo-96.png", "sizes": "96x96", "type": "image/png" }] }
]
```

- Android 最多顯示 4 個，這裡先放 3 個。
- 沒有設定 AI 金鑰的使用者點「AI 拍照記帳」會退回一般記帳並顯示提示（見 3.2）。manifest 是靜態檔案，無法依使用者動態隱藏。
- 新增 3 張 96×96 PNG 到 `web/public/icons/`，會進入 precache（不在 `icons/app/` 排除路徑內）。

### 3.4 manifest `share_target`

```json
"share_target": {
  "action": "/share-target",
  "method": "POST",
  "enctype": "multipart/form-data",
  "params": {
    "title": "title",
    "text": "text",
    "files": [{ "name": "image", "accept": ["image/png", "image/jpeg", "image/webp", "image/heic"] }]
  }
}
```

#### 流程

```mermaid
sequenceDiagram
    participant OS as 付款 App / 相簿
    participant SW as sw.js
    participant C as Cache Storage<br/>(finance-share-inbox)
    participant App as main.ts / aiUi.ts
    OS->>SW: POST /share-target (multipart, image)
    SW->>SW: 驗證型別與大小 (≤ 15 MB)
    SW->>C: put('/__share/latest', 圖片, 附時間戳)
    SW-->>OS: 303 → /?action=shared-image
    App->>App: 鎖屏解除後 runQuickAction
    App->>C: match('/__share/latest')
    alt 10 分鐘內且 AI 已設定
        App->>App: prepareReceiptImage(blob) → AI 草稿預覽卡
    else AI 未設定
        App->>App: 提示「AI 記帳尚未設定」，提供「去設定」
    end
    App->>C: delete('/__share/latest')（成功、取消或過期都刪）
```

#### `sw.js` 變更

- 目前 `fetch` handler 第一行就 `if (req.method !== 'GET') return;`。要在這行**之前**加入：`req.method === 'POST' && url.pathname === '/share-target'` 時呼叫 `handleShareTarget(event)`。
- `handleShareTarget`：
  - `await request.formData()`，取 `image`（只取第一張；多張時其餘忽略並在 URL 加 `&more=1` 讓 App 提示「一次只能分享一張」）。
  - 檢查 `file.type` 在白名單內、`file.size <= 15 MB`，否則 303 到 `/?action=shared-image&error=type|size`。
  - 存到**獨立的** cache `finance-share-inbox`，不跟版本 cache 混用，才不會被 `activate` 清掉。headers 帶 `x-shared-at`。
  - 同時只保留一張（覆蓋寫入）。
  - 回應 `Response.redirect(new URL('/?action=shared-image', request.url).href, 303)`。**所有重新導向（含錯誤分支）一律用絕對 URL**，統一透過一個小工具 `shareRedirect(request, params)` 產生。
    - 說明：依 Fetch 規範，瀏覽器的 SW 會以 SW 腳本網址為基準解析相對路徑，所以 `'/?action=...'` 在瀏覽器裡其實可以用；但 Node 等沒有基準網址的環境會拋出 `TypeError: Failed to parse URL`，單元測試會失敗。改用絕對 URL 在兩種環境的行為一致（PR 84 審核建議 1）。
- `activate` 只會刪除開頭是 `finance-pwa`（`CACHE_PREFIX`）或 `finance-theme-guardian-` 的舊 cache，`finance-share-inbox` 不會被清掉。命名時**不可**以 `finance-pwa` 開頭，並在 `sw.js` 加註解說明，避免之後有人改名誤踩。
- 只分享文字（`text`）時，例如銀行 App 分享一段扣款通知文字：存成 `/__share/latest-text`，App 端填進 AI 一句話記帳輸入框（不自動送出）。

#### Worker 後援（Service Worker 尚未接管時）

第一次安裝後 SW 還沒啟用，或使用者清除了網站資料時，POST 會直接打到 Worker。目前 `run_worker_first = ["/api/*"]`，靜態資產層不接受 POST，所以要：

1. `wrangler.toml.example` 改成 `run_worker_first = ["/api/*", "/share-target"]`，並在 README 部署章節說明既有部署要同步修改 `wrangler.toml`。
2. `worker/index.ts` 新增 `app.post('/share-target', ...)`：**不讀取 body**，直接回 `303 → /?action=shared-image&error=offline-sw`，App 顯示「請重新分享一次」。不存任何資料、不需驗證、0 次 D1 查詢。

#### `aiUi.ts` 變更

`QuickEntryUi` 介面加上 `attachImage(blob: Blob): Promise<void>`，重用現有 `prepareReceiptImage(f)` 和 `parse()` 流程（目前寫在 `file.addEventListener('change', ...)` 裡，抽成共用函式）。

#### CSP

`_headers` 的 `form-action 'self'` 不影響 share target（由作業系統發起）。不需修改 CSP。

### 3.5 使用說明（`helpGuideUi.ts`）

新增「快速記帳入口」一節：

- Android：長按 App 圖示；從其他 App 分享圖片到「金流嶼」。
- iPhone：用「捷徑」App 建立「打開 URL」，提供 4 個可複製的網址（`add-expense`、`add-income`、`ai-text`、`ai-photo`），附加入主畫面和「背面輕點」的步驟。
- 網址用 `location.origin` 動態產生，不寫死網域。

### 3.6 測試

| 測試 | 內容 |
| :--- | :--- |
| `tests/manifest-shortcuts.test.ts`（新） | 7 份 manifest 的 `shortcuts`、`share_target` 完全相同；每個 shortcut URL 的 `action` 都在 `parseQuickAction` 白名單內；圖示檔案存在 |
| `tests/quick-actions.test.ts`（新） | `parseQuickAction` 白名單、大小寫、重複參數、惡意值（`<script>`、超長字串）都回 `null` |
| `tests/sw-share-target.test.ts`（新，沿用 `tests/pwa.test.ts` 的 SW 測試方式） | 合法圖片 → 回應狀態碼 `303`，`Location` 是同源絕對 URL `…/?action=shared-image`，並寫入 inbox；超過大小、錯誤型別 → `303`，`Location` 帶對應的 `error`；GET 請求行為不變 |
| Worker 測試 | `POST /share-target` 回 303、不讀 body、0 次 D1 查詢 |
| `tests/e2e/ui-variants.e2e.mjs` | 兩個版本分別開 `/?action=add-expense`，記帳表單可見且類型正確；網址參數已清除 |

---

## 4. Pkg B：記帳自動分類規則（`v2.50.0`）

### 4.1 與既有功能的分工

| 功能 | 依據 | 特性 |
| :--- | :--- | :--- |
| 品項自動完成（`shared/autocomplete.ts`） | 歷史流水帳的出現頻率 | 被動、會隨時間漂移；只在輸入品名時提供下拉建議 |
| 快速記帳範本（`quickTemplates`） | 使用者手動建立的完整範本 | 一鍵帶入全部欄位，需要使用者主動點選 |
| AI 記帳分類 | Gemini 判斷 | 需要金鑰、有每日次數上限、結果不一定穩定 |
| **自動分類規則（新）** | 使用者定義的「關鍵字 → 分類」 | **確定性**、離線、跨入口共用；優先於 AI 和歷史推測 |

### 4.2 資料模型

```ts
// shared/types.ts
export type CategoryRuleField = 'itemName' | 'note' | 'any';

export interface CategoryRule {
  id: string;               // crypto.randomUUID()，≤ 64 字元
  keyword: string;          // 1～40 字元，trim 後比對，大小寫不敏感（全形英數字先轉半形）
  field: CategoryRuleField; // 預設 'any'：品名或備註任一包含即符合
  type: string;             // 必須是 ALL_CASHFLOW_TYPES 之一
  category: string;         // 必須存在於該 type 的分類（含 customCategories）
  renameTo?: string;        // 選填，0～40 字元：把品名改成固定名稱（例如「全聯福利中心台北長安店」→「全聯」）
  enabled: boolean;
}

// AppSettings 新增
categoryRules?: CategoryRule[]; // v2.50.0 (0037)；未設定 = []
```

- 最多 **100** 條規則（`CATEGORY_RULES_MAX`），JSON 序列化後約 ≤ 15 KB。
- **順序即優先序**：由上往下，第一條符合的規則生效。UI 支援上下移動。
- 刪除分類後，引用該分類的規則**保留但標示失效**（套用時跳過），在規則清單顯示 ⚠️，不自動刪除使用者的資料。

### 4.3 遷移與同步

```sql
-- migrations/0037_category_rules.sql
-- v2.50.0: 記帳自動分類規則（向後相容、+0 D1 查詢）
ALTER TABLE app_settings ADD COLUMN category_rules_json TEXT NOT NULL DEFAULT '[]';
```

- `worker/sync.ts`：
  - 讀取：`categoryRules: normalizeCategoryRules(row.category_rules_json)`。
  - 寫入：`p.categoryRules !== undefined ? runValidation(() => validateCategoryRulesInput(p.categoryRules, customCategories)) : normalizeCategoryRules(existing.categoryRules)`，舊版客戶端沒有送這個欄位時保留伺服器上的值。
  - 加入 `optionalSettingCols`：`{ col: 'category_rules_json', label: '自動分類規則', hasNonDefaultPayload: p.categoryRules !== undefined && rules.length > 0 }`。資料庫未升級且使用者真的有規則時，回傳友善錯誤；沒有規則時靜默略過。
  - JSON 備份匯入（`sync.ts` 約 4627 行一帶）比照 `quickTemplates` 處理 `replace`／`merge`。
- `shared/validation.ts`：`validateCategoryRulesInput` 檢查筆數、長度、`type`／`category` 合法性、`id` 不重複；`normalizeCategoryRules` 用於讀取時容錯（壞資料丟棄，不拋錯）。
- `web/src/sync/syncEngine.ts`：新增 `saveCategoryRules(rules)`，比照 `saveQuickTemplates`（樂觀鎖 `baseVersion`、衝突欄位名稱加進 `conflictUi.ts` 的對照表）。
- `version.ts`：`DB_SCHEMA_VERSION = '0037'`。

### 4.4 比對引擎（`shared/categoryRules.ts`）

```ts
export interface RuleMatchInput { itemName: string; note?: string; storeName?: string; type?: string }
export interface RuleMatchResult { rule: CategoryRule; type: string; category: string; itemName: string }

export function normalizeForMatch(s: string): string;            // NFKC → toLowerCase → 去除前後空白
export function matchCategoryRule(
  rules: CategoryRule[],
  input: RuleMatchInput,
  categoriesByType: Record<string, string[]>
): RuleMatchResult | null;
export function suggestRulesFromLogs(logs: CashFlowLog[], existing: CategoryRule[], opts?: { minCount?: number; limit?: number }): CategoryRule[];
```

- 比對：`normalizeForMatch(target).includes(normalizeForMatch(keyword))`，**不使用 RegExp**。
- `field: 'any'` 比對 `itemName`、`note` 和 `storeName`（發票店名，Pkg C 使用）。
- 輸入有 `type` 時（例如使用者已經選好「其他收入」），**只**套用相同 `type` 的規則，不會把收入改成支出。
- `suggestRulesFromLogs`：找出同一品名出現 ≥ 3 次、且 ≥ 80% 都歸在同一分類的項目，產生候選規則（例如「全聯 → 日常花費／日用品，過去 12 次中 11 次」），讓使用者勾選加入。這能解決「規則要一條條手動建」的冷啟動問題。

### 4.5 套用位置與 UX

| 入口 | 觸發時機 | 行為 |
| :--- | :--- | :--- |
| 記帳表單（兩個版本共用） | 品名欄 `blur` 或選擇自動完成項目後 | 只在**使用者尚未手動選過分類**時套用（新增 `state.logCategoryTouched`，比照現有 `logLinkedAccountTouched`）。套用後在分類列上方顯示小標籤「📌 依規則：全聯 → 日用品」和「復原」連結 |
| AI 記帳草稿 | `normalizeAiDrafts` 之後 | 每筆草稿跑一次規則，符合時覆蓋 AI 給的分類，草稿卡顯示 📌；使用者在卡片上手動修改分類則以手動為準 |
| 發票匯入（Pkg C） | 解析後 | 見 5.4 |
| 快速記帳範本 | — | **不套用**（範本是使用者明確指定的完整內容） |
| 常態收支自動入帳（Cron） | — | **不套用**（伺服器端不跑規則，維持 Worker 行為不變） |

**規則管理介面**（`categoryRulesUi.ts`，lazy load）：

- 入口：經典版放在「設定 → 分類管理」旁邊；簡潔版放在「更多 → 規劃與工具 → 自動分類規則」。登記在 `featureEntries.ts`。
- 清單：關鍵字、範圍、→ 類型／分類、改名、啟用開關、上下移、刪除。
- 「從我的帳本找建議」按鈕：呼叫 `suggestRulesFromLogs`，勾選後加入。
- 「測試」欄：輸入一段文字，即時顯示會命中哪條規則（不寫入資料）。
- 記帳表單的「📌 依規則」標籤旁提供「⚙️」連結到規則管理；手動改了分類時，顯示一次性提示「要把『全聯 → 餐飲』存成規則嗎？」（同一品名一個工作階段只問一次）。

### 4.6 共同帳本

規則屬於**個人設定**（存在個人的 `app_settings`），不隨共同帳本同步。成員在共同帳本記帳時套用的是自己的規則。這與 `customCategories`、`quickTemplates` 的現行行為一致。

### 4.7 測試

| 測試 | 內容 |
| :--- | :--- |
| `tests/category-rules.test.ts`（新） | 比對（大小寫、全半形、`field`、`type` 限定）、優先序、失效分類跳過、`renameTo`、`suggestRulesFromLogs` 門檻 |
| `tests/validation.test.ts` 擴充 | 上限 100 條、長度、非法 type／category、重複 id |
| Worker + D1 測試 | 未升級資料庫（無 `category_rules_json` 欄位）時：沒有規則 → 同步成功；有規則 → 友善錯誤。已升級時讀寫往返一致；舊版客戶端不送欄位時保留伺服器資料 |
| `tests/sync-versioning.test.ts` 擴充 | 兩台裝置同時修改規則 → 產生衝突並可解決 |
| `tests/feature-entries.test.ts` / e2e | 兩個版本的入口都存在且能開啟 |

---

## 5. Pkg C：電子發票載具 CSV 匯入（`v2.51.0`）

### 5.1 檔案來源

使用者在**財政部電子發票整合服務平台**（`einvoice.nat.gov.tw`）登入手機條碼載具 →「消費明細查詢」→ 下載 CSV。本功能只讀取使用者自己下載的檔案，不連線財政部。

### 5.2 檔案格式（⚠️ 需以真實樣本確認）

根據公開資料，載具消費明細 CSV 常見為「主檔 + 明細」的 `|` 分隔格式：

```text
表頭=M|載具自訂名稱|發票日期|發票號碼|發票金額|發票狀態|折讓|賣方統一編號|賣方名稱|賣方地址|買方統編|消費類別
表頭=D|發票號碼|小計|品項名稱
M|手機條碼|20261203|AB12345678|159|開立|否|12345678|全聯實業股份有限公司|...|  |
D|AB12345678|89|鮮奶
D|AB12345678|70|吐司
```

**這個格式未經本專案驗證**。實作前需要使用者提供 1～2 份去識別化的真實檔案，放進 `tests/fixtures/einvoice/`，再定稿解析規則。解析器的設計原則是**寬鬆辨識、嚴格輸出**：

- **編碼**：先試 UTF-8（含 BOM），遇到 `U+FFFD` 替換字元時改用 `new TextDecoder('big5')` 重新解碼。
- **分隔符**：從前幾列偵測 `|` 或 `,`；以表頭列對應欄位名稱，而不是寫死欄位位置。
- **日期**：同時接受西元 `YYYYMMDD`、`YYYY/MM/DD` 和民國 `YYYMMDD`／`YYY/MM/DD`（`1131203` → `2024-12-03`），使用 `shared/dates.ts`。
- **金額**：去除千分位逗號，必須是正數（四捨五入到整數元）。
- **狀態**：只匯入「開立」；「作廢」、「折讓」列入「已略過」清單並說明原因。
- 無法辨識的檔案：顯示「看起來不是電子發票載具明細」，並列出偵測到的前 3 列欄位，方便回報。
- 檔案大小上限 2 MB、最多 2,000 張發票（超過時請使用者縮短日期區間）。

### 5.3 解析結果模型（`shared/einvoice.ts`）

```ts
export interface EInvoiceRecord {
  invoiceNo: string;      // 兩碼英文 + 8 碼數字，正規化成大寫
  date: string;           // YYYY-MM-DD
  amount: number;         // TWD
  sellerName: string;
  sellerTaxId?: string;
  items: Array<{ name: string; amount: number }>;
  status: 'issued' | 'void' | 'allowance' | 'unknown';
}

export function parseEInvoiceCsv(bytes: Uint8Array): { records: EInvoiceRecord[]; skipped: Array<{ line: number; reason: string }>; format: string };
export function toCashFlowDraft(r: EInvoiceRecord, rules: CategoryRule[], ctx: DraftContext): EInvoiceDraft;
export function findDuplicates(drafts: EInvoiceDraft[], logs: CashFlowLog[]): Map<string, DuplicateMatch>;
```

### 5.4 轉換成記帳草稿

| 欄位 | 來源 |
| :--- | :--- |
| `date` | 發票日期 |
| `type` / `category` | ① Pkg B 規則（用 `sellerName`、第一個品項名比對）→ ② 歷史推測：同店名在過去流水帳最常用的分類（重用 `buildAutocompleteSuggestions` 的分類統計）→ ③ 預設「日常花費／其他」並標示「待分類」 |
| `itemName` | 規則的 `renameTo` → 精簡店名（去除「股份有限公司」「有限公司」「實業」等常見後綴，例如「全聯實業股份有限公司」→「全聯」）→ 原始店名 |
| `amount` / `currency` | 發票金額 / `TWD` |
| `note` | `品項：鮮奶、吐司…`（最多 60 字）＋ 換行 ＋ `[發票 AB12345678]`（使用者編輯備註時可能刪掉標記，所以確定重複檢查以 id 為主、標記為輔） |
| `source` | `'匯入'`（`SOURCE_OPTIONS` 既有值） |
| `ledgerId` / `linkedAccountId` | 匯入精靈上方選擇的帳本與付款帳戶（信用卡或活存），套用到全部；可在預覽中逐筆修改 |

### 5.5 重複比對

匯入最大的風險是**跟手動記過的帳重複**。用兩層比對：

**帳本範圍策略：一張發票只能存在一個帳本**（PR 84 審核建議 2）。一張發票代表一筆真實消費，同時記在兩個帳本會讓淨資產和儲蓄率重複計算，所以禁止跨帳本重複匯入。這個規則由客戶端的跨帳本比對保證；確定性 id 則包含帳本（見 5.6），避免碰到伺服器的帳本邊界限制。

1. **確定重複**（不可匯入，**跨所有帳本比對**）：本機快照裡任何帳本（個人帳本與自己參與的共同帳本）的流水帳，只要 id 解析出相同的發票號碼（`einv-<任何帳本>-<invoiceNo>`），或 `note` 含 `[發票 <invoiceNo>]`，就代表之前匯入過。預覽中顯示既有紀錄**所在的帳本名稱**（例如「已在『家庭共同帳本』」）。
   - **換帳本流程**：現行編輯功能不允許修改流水帳的帳本（`updateCashFlow` 的 ledger 不可變），所以流程是「刪除原紀錄 → 重新匯入，這張發票會歸為『之前匯入後已刪除』→ 勾選並選擇新帳本」。因為新帳本的 id 不同（5.6），這會在新帳本**新增**一筆，不會去復活原帳本的 tombstone，所以個人帳本與共同帳本之間、或兩個共同帳本之間都可以這樣換，**不會觸發 SL-5**。
   - 寫入權限照舊：目標若是共同帳本，使用者必須是 `owner` 或 `editor`，帳本選單只列出可寫入的帳本（`viewer` 不顯示）。
2. **可能重複**（預設不勾選，可以手動勾選匯入）：日期相差 ≤ 1 天、`twdAmount` 完全相同，而且滿足以下任一條件：
   - 精簡店名與既有 `itemName` 互相包含；
   - 既有紀錄的 `source` 是「手機記帳」且同一天同金額只有一筆。

   預覽中並排顯示既有那筆的品名和分類，讓使用者判斷。
3. 其餘為**新項目**（預設勾選）。

比對範圍：

- 「確定重複」：**全部帳本**，用發票號碼建索引（`Map<invoiceNo, CashFlowLog>`），O(N)。
- 「可能重複」：發票日期區間 ±1 天、**目標帳本**的流水帳。模糊比對跨帳本容易誤報（例如家人在共同帳本記了同金額的另一筆消費），所以只限目標帳本。

全部在本機記憶體完成，2,000 張 × 當月數百筆的成本可以忽略。

### 5.6 寫入與冪等

- `syncEngine.ts` 新增 `addCashFlowBatch(payloads, { idFor?: (p) => string })`：
  - 一次驗證全部（`validateCashFlowInput`），任何一筆失敗都整批不寫，並回報是哪一筆。
  - 單一 IndexedDB transaction 寫入本機，產生 N 個 `upsert` mutation 進外送佇列；由現有分批機制每次送 20 筆，不改同步協定。
  - 回傳寫入筆數；UI 顯示「已加入 N 筆，正在背景同步（剩 M 筆）」。
- **確定性 id 包含帳本**：`einvoiceRecordId(ledgerId, invoiceNo) = 'einv-' + ledgerId + '-' + invoiceNo`（例如 `einv-default-AB12345678`；帳本是 UUID 時最長 52 字元，在既有 64 字元的 id 慣例內）。解析時用 `/^einv-(.+)-([A-Z]{2}\d{8})$/` 取回帳本與發票號碼。
  - **為什麼要包含帳本**（PR 85 複審）：伺服器 `readExistingRow()` 以 `user_id + id` 查找，而 SL-5 防搬移檢查（`worker/sync.ts` 約 1934～1949 行）對 **tombstone 一樣生效**：同一個 `user_id` 底下，用同一個 id 從共同帳本「復活」到個人帳本（或反向）會被拒絕，造成「原紀錄已刪、新紀錄同步失敗」。id 包含帳本之後，**匯入到不同帳本一定是全新的 id，永遠不會碰到其他帳本的 tombstone**，不需要放寬任何安全檢查。
  - **同一帳本內**重新匯入時，id 相同。遇到自己的 tombstone 會復活（目標帳本與原帳本相同，SL-5 允許）；遇到未刪除的紀錄會進入衝突視窗（見下）。
  - 「一張發票只存在一個帳本」**完全由客戶端保證**（5.5 的跨帳本確定重複），伺服器只負責同一帳本內的冪等。共同帳本的紀錄本來就存在擁有者的 `user_id` 底下，跨擁有者時伺服器無論如何都擋不到，所以這個分工跟現況一致。
  - **伺服器現行行為**（已查證 `worker/sync.ts` 約 1060～1110 行）：`baseVersion: null` 的 upsert 遇到**未刪除**的同 id 紀錄時，拋出 `VersionConflictError`，進入衝突視窗；遇到 **tombstone** 時會 `shouldApply` 並讓它復活，但仍然要通過後面的 SL-4／SL-5 帳本邊界檢查。
  - **tombstone 的限制**：本機快照套用 delta 時會直接移除已刪除的紀錄（`syncEngine.ts` 約 4514 行），客戶端看不到 tombstone。對策是在本機 IndexedDB `kv` 維護 `einvoiceImported:<userId>`，記錄已匯入的發票（`{ invoiceNo, ledgerId, importedAt }`，以 `invoiceNo` 為鍵；最多 5,000 筆，FIFO 淘汰）。命中但流水帳裡找不到的發票，歸為「之前匯入後已刪除」，預設不勾選，提示中顯示原帳本名稱。
  - 已知限制：在 A 裝置匯入並刪除、再到 B 裝置重新匯入時，B 裝置沒有這份清單，會當成新項目。匯入同一帳本會讓 tombstone 復活，匯入其他帳本則新增一筆。兩種結果都能正常同步，不會被伺服器拒絕，只是使用者可能需要再刪一次。本階段接受。
  - 兩台裝置**同時**把同一個檔案匯入**同一個帳本**時，後到的那台會在衝突視窗看到這些紀錄，選「採用雲端」即可，不會產生重複帳。同時匯入**不同帳本**時，兩台裝置的本機檢查都看不到對方，會產生兩筆，下次匯入預覽或對帳時才會被發現。這個情境極少見，本階段接受，並寫進使用說明。
- 匯入完成後在流水帳以 `source = 匯入` 加上匯入時間篩選，提供「復原這次匯入」按鈕，批次刪除剛寫入的紀錄（24 小時內有效，只存在記憶體和 `kv`）。

### 5.7 匯入精靈 UI（`einvoiceImportUi.ts`，lazy load）

1. **選檔**：說明如何從財政部平台下載（附平台網址文字，不做外部連結預覽），選擇 `.csv` 檔案。
2. **設定**：帳本、付款帳戶（預設帳本的預設活存；有信用卡時顯示信用卡選項）、日期範圍篩選。
3. **預覽**：分成「新項目 / 可能重複 / 已匯入過 / 已略過」四個分頁，每列顯示日期、品名、分類（可直接改）、金額、規則或推測來源的標記（📌 規則 / 🕘 歷史 / ❔ 待分類）。上方顯示勾選筆數與總金額（隱私遮罩開啟時遮蔽金額）。
4. 「❔ 待分類」的項目可以一鍵「建立規則」，建立後即時重新套用到整批。
5. **確認寫入**：顯示結果與「復原這次匯入」。

入口：經典版放在「流水帳 → 匯入／匯出」區塊（與現有 CSV 匯入並列）；簡潔版放在「更多 → 帳本與帳號 → 匯入電子發票」。登記在 `featureEntries.ts`。

### 5.8 測試

| 測試 | 內容 |
| :--- | :--- |
| `tests/einvoice.test.ts`（新） | 以 `tests/fixtures/einvoice/*.csv`（去識別化真實樣本 + 人造邊界案例）測試：UTF-8、BOM、Big5、`|`／`,`、民國／西元日期、作廢與折讓略過、千分位、空白列、壞列回報行號 |
| 轉換 | 規則優先於歷史推測、`renameTo`、店名後綴精簡、`note` 長度上限、發票號碼標記格式、`einvoiceRecordId` 產生與解析的往返（含 `default` 與 UUID 帳本） |
| 重複比對 | 確定重複（note 標記、id）**跨帳本**生效，並回傳既有紀錄所在帳本；**同一使用者把同一張發票分別匯入兩個帳本**時，第二次被判為確定重複；匯入他人擁有的共同帳本後，再匯入個人帳本也會被擋下；本機已匯入清單命中但紀錄已刪除；可能重複（±1 天、同金額、店名包含）只比對目標帳本 |
| `SyncEngine` | `addCashFlowBatch` 全有或全無；60 筆分 3 次同步送完；同一檔案重複匯入時全部被歸為「確定重複」；匯入後刪除的發票在同一台裝置預設排除；兩台裝置同時匯入同一帳本時，後到者得到衝突而不是重複紀錄 |
| Worker + D1（**伺服器同步結果**，不只看本機預覽） | 以 `einv-<ledgerId>-<invoiceNo>` 寫入後檢查 D1：① 帳本擁有者把發票匯入自己的**共同帳本** → 刪除 → 重新匯入**個人帳本**：新增一筆成功，共同帳本的 tombstone 維持刪除，沒有 `RejectError`；② 反向（個人 → 刪除 → 共同帳本）同樣成功；③ 共同帳本 A → 刪除 → 共同帳本 B 成功；④ 同一帳本刪除後重新匯入：同一個 id 復活；⑤ 對照組：**舊格式** `einv-<invoiceNo>` 從共同帳本復活到個人帳本會被 SL-5 拒絕（證明這個 id 設計是必要的）；⑥ `viewer` 匯入共同帳本被拒 |
| e2e | 兩個版本開啟匯入精靈、載入 fixture、預覽四個分頁、寫入後流水帳出現資料 |

---

## 6. 安全與隱私檢查表

| 編號 | 風險 | 對策 |
| :--- | :--- | :--- |
| QC-1 | `?action=` 被拿來注入（XSS／selector injection） | 白名單 enum，未知值丟棄；不把參數內容放進 DOM |
| QC-2 | 共用裝置上，有人透過捷徑繞過鎖屏 | action 只在鎖屏解除後執行；未登入時捨棄 |
| QC-3 | 分享進來的圖片殘留在裝置上 | 獨立 cache，只保留一張；10 分鐘過期；使用後、取消或過期一律刪除；登出時清除 |
| QC-4 | 惡意大型檔案或非圖片透過 share target 進來 | SW 檢查 MIME 白名單與 15 MB 上限；`prepareReceiptImage` 再縮圖一次 |
| QC-5 | Worker `/share-target` 被當成攻擊面 | 不讀 body、不存資料、不查 D1，只回 303 |
| QC-6 | 規則關鍵字造成 ReDoS | 只用子字串比對，不用 RegExp；長度 ≤ 40、筆數 ≤ 100 |
| QC-7 | 發票 CSV 解析造成 CSV／公式注入 | 只讀取欄位值，不寫回 CSV；之後匯出流水帳時沿用 `escapeCsvCell` 的公式注入防護 |
| QC-8 | 發票 CSV 內含載具號碼等個資 | 只在本機解析；不上傳原檔；載具號碼不寫入任何紀錄 |
| QC-9 | 推播或鎖屏顯示金額 | 本階段不新增推播；隱私遮罩開啟時，匯入預覽遮蔽金額 |

---

## 7. 待確認事項（請審核者與使用者回覆）

1. **電子發票 CSV 實際格式**：需要一份去識別化的真實下載檔（5.2）。這會決定 Pkg C 是否能照現在的設計進行。
2. **確定性 id 的格式**（5.6）：採用 `einv-<ledgerId>-<invoiceNo>`，讓換帳本永遠是新增一筆，不碰其他帳本的 tombstone，也就不觸發 SL-5；同一帳本內的冪等則交給樂觀鎖，衝突視窗是最後防線。本文件**不建議**為了發票放寬 SL-5，或在 `sync.ts` 加 `einv-` 專屬分支。若未來要支援「保留同一筆紀錄的歷史、直接搬到其他帳本」，應另外設計一個有權限檢查的搬移 API，不在本階段範圍內（PR 85 複審）。
3. **規則套用範圍**：AI 草稿被規則覆蓋分類是否符合預期？另一個做法是「AI 優先，規則只在 AI 給『其他』時補位」。本文件建議**規則優先**，因為規則是使用者明確表達的意圖。
4. **Shortcut 第 4 格**：是否要加「問問帳本」或「切到本月總覽」？目前保留空位。
5. **iOS 捷徑教學的呈現方式**：純文字步驟，或附截圖（需要另外準備圖片資產）。

---

## 8. 版本與文件更新清單

每個工作包合併時：

- `package.json` 版本號、`web/src/version.ts` 的 `APP_VERSION` 預設值與 `VERSION_HIGHLIGHTS` 新增一條（Pkg B 註明「需要資料庫遷移 `0037`」）。
- `README.md` 核心特色補一行；Pkg A 在部署章節補充 `run_worker_first` 的修改。
- `docs/DATABASE_SCHEMA.md` 補上 `app_settings.category_rules_json`（Pkg B）。
- `helpGuideUi.ts` 使用說明補對應章節。
