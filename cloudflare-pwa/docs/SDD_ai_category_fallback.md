# SDD：自動分類規則沒命中時，由 Gemini Decision 從既有分類中挑選（`v2.70.0` 起）

> **適用範圍**：僅限 `cloudflare-pwa/`（不動根目錄 GAS 專案）
> **基準版本**：`v2.69.0`（`DB_SCHEMA_VERSION = '0043'`）
> **涵蓋主題**：
> 1. Pkg AC1：Decisions API 的 Worker 端串接；記帳表單在規則沒命中時，自動列出 AI 建議的分類
> 2. Pkg AC2：電子發票匯入時，把「未分類」的列一次交給 AI 分類
>
> **狀態**：Pkg AC1 已實作（`v2.70.0`）；Pkg AC2 已實作（`v2.72.0`）
> **前置閱讀**：
> - `docs/SDD_quick_capture_and_auto_category.md`（Pkg B 自動分類規則、Pkg C 發票匯入）
> - Google 官方文件：Decisions API（`https://aistudio.google.com/docs/decisions-api`）、Gemini Decision 2 的模型、定價與速率限制頁

---

## 0. 背景與目標

`v2.50.0`（Pkg B）的自動分類是**關鍵字規則**：品名、備註或店名包含關鍵字時，帶出類型與分類。這套規則完全離線、結果固定，表單、AI 草稿與發票匯入三處共用。目前各處在規則沒命中時的行為：

| 位置 | 規則命中 | 規則沒命中 |
| :--- | :--- | :--- |
| 記帳表單（`logTab.ts` `applyAutoCategoryRuleToForm`） | 帶出分類，顯示「📌 依規則」與復原 | 維持原本的分類，使用者自己點；或從品名自動完成清單挑一筆歷史紀錄 |
| AI 一句話／拍照記帳（`aiUi.ts`） | 規則覆蓋 AI 的分類 | 用 AI 草稿原本的分類（AI 本來就會挑） |
| 發票匯入（`shared/einvoice.ts` `toCashFlowDraft`） | `categorySource: 'rule'` | 先用同店名的歷史紀錄推測（`'history'`）；還是猜不到就是 `'unclassified'`，預設「日常花費／其他」 |

缺口有兩個：

1. **表單**：第一次記的品名，規則和歷史都對不到，只能手動選分類。
2. **發票匯入**：一個月的發票常有十幾家陌生店名，全部掉到「其他」，只能一列一列改。

### 0.1 為什麼用 Decisions API，而不是現有的 `generateContent`

Google 的 Decisions API（模型 `gemini-decision-2`）專門回答「從固定選項中挑一個」這類問題，正好符合這裡的需求：

| 特性 | 對本功能的意義 |
| :--- | :--- |
| `choice` 問題：2～255 個選項，回傳最高的選項與**每個選項的校準機率**（總和為 1） | 可以直接取前 3 名當作建議，不用請模型另外輸出「備選」 |
| `confidence` = 最高選項的機率 | 用門檻決定要「直接預選」還是「只列出來讓使用者點」，不用請模型自己評估把握程度 |
| 不產生文字，輸出 token 永遠是 0，延遲低 | 可以在欄位 blur 時自動觸發，不需要使用者按按鈕等待 |
| 一次請求最多 1,000 個問題，共用的輸入只計費一次 | 發票匯入可以一次分類所有未分類的列 |
| 免費層：200 RPM、10,000 RPD；付費層：每百萬輸入 token 0.10 美元 | 對個人記帳的用量幾乎沒有成本壓力 |
| 端點是 `POST https://generativelanguage.googleapis.com/v1beta/decisions`，用 `x-goog-api-key` 驗證 | 和現有 AI 功能同一個網域、**同一把使用者的 Gemini 金鑰**，不用新增金鑰或網路設定 |

限制（設計時要處理）：

- **一定會挑一個**：`choice` 永遠把機率分配在給定的選項上，沒有「都不適合」。要靠 `confidence` 門檻判斷是否可信（§3.3）。
- **選項鍵的限制**：1～128 字元（最多 512 UTF-8 位元組），不能有前後空白、控制字元或非 ASCII 空白（例如全形空格 `U+3000`）。分類名稱可能含全形空格，所以選項鍵改用 ASCII 代號（§3.2）。
- **選項鍵會依 UTF-8 位元組排序**，機率相同時取排序在前的鍵。代號用固定位數（`c000`），排序就等於原本的順序。
- **模型看不到問題的鍵**，問題內容必須完整寫在 `instructions`。
- **安全過濾**：輸入被過濾時回 HTTP 400 和 `error.code`（`safety` 等），不會有 `answers`。
- 只支援 Decision 系列模型；使用者在「AI 設定」選的生成模型（例如 `gemini-2.5-flash`）不能用在這裡。

### 0.2 原則

沿用其他 AI 功能的「程式負責驗證、AI 負責理解」：

- **AI 只能從使用者現有的分類中挑**；回來的代號由前端對照目前的分類清單再驗證一次。
- **規則永遠優先**，AI 只處理規則和歷史推測都沒結果的情況。
- **不自動存檔**：AI 的結果只是預選，使用者照常按儲存或匯入。
- **規則越來越多，AI 越用越少**：接受 AI 建議後，沿用既有的「存成規則」提示，下次同樣的品名就交給離線規則處理。

### 0.3 非目標（本階段不做）

- 不改變規則比對本身（仍是子字串比對、不支援正規表示式、離線）。
- 不讓 AI 建立新分類或改品名（品名改寫仍只由規則的 `renameTo` 負責）。
- 不新增 D1 資料表、不需要 migration、不改同步協定。
- 不改「AI 一句話記帳」：它的草稿本來就由生成模型挑分類，維持現狀。
- 不把其他 AI 功能改用 Decisions API（另案評估，見 §7）。

---

## 1. 架構準則

1. **選用功能**：只有在伺服器已設定 `AI_KEY_ENCRYPTION_KEY`，而且使用者已存 Gemini 金鑰（`/api/ai/status` 的 `available && configured`）時才會運作。沒開 AI、離線、額度用完或 AI 出錯時，畫面與 `v2.69.0` 完全相同，不顯示錯誤干擾記帳。
   - 這是對 `SDD_quick_capture_and_auto_category.md` §1 第 5 條（「不呼叫 AI」）的**有限例外**：規則比對、歷史推測與重複比對仍是本機的純函式。
2. **模型獨立於使用者的生成模型**：Worker 用 `AI_DECISION_MODEL`（環境變數，預設 `gemini-decision-2`），不讀 `ai_keys.model`。因此不需要 migration。
3. **輸出受選項限制**：Decisions API 本身只會回傳我們給的選項代號；前端的 `normalizeAiCategoryPicks` 再對照目前的分類清單驗證（分類可能在請求期間被刪除或改名）。
4. **隱私**：送出的只有品名或店名，以及可選的「類型 › 分類」名稱。不送金額、日期、帳戶、備註、發票品項明細，也不送任何歷史帳目。
   - 注意：Google 的定價頁標示**免費層的資料會被用來改善產品**，付費層不會。這點適用於所有 AI 功能，在 AI 設定頁既有的說明補充一句即可（§5）。
5. **獨立的每日上限**：分類請求很頻繁（表單會自動觸發），不能和一句話記帳等功能共用 `AI_DAILY_LIMIT`（預設 60）。改用新的環境變數 `AI_DECISION_DAILY_LIMIT`（預設 300），計數存在同一張 `ai_usage` 表，`day` 欄位用 `YYYY-MM-DD#decide` 區隔（§3.4）。不需要 migration。
6. **雙介面一致**：表單的建議顯示在既有的規則提示列（`#logRuleAppliedBar`）。經典版和簡潔版共用同一個表單，所以**不需要新增 `featureEntries.ts` 的條目**。發票匯入精靈也是兩版共用。
7. **首屏分包**：表單只多一支 API 函式（放在既有的 `aiClient.ts`）與一小段畫面邏輯。發票匯入的批次邏輯放在已經延後載入的 `einvoiceImportUi.ts`。

---

## 2. 工作包

| 工作包 | 版本 | 核心內容 | 主要模組 | Migration |
| :--- | :--- | :--- | :--- | :--- |
| AC1 | `v2.70.0` | Decisions API 串接、共用純函式、`/api/ai/categorize`；記帳表單的 AI 建議 | `worker/aiDecision.ts`（新增）、`shared/aiCategorize.ts`（新增）、`worker/index.ts`、`web/src/ui/aiClient.ts`、`web/src/ui/logTab.ts` | 無 |
| AC2 | `v2.72.0` | 發票匯入「未分類」列的批次 AI 分類 | `shared/einvoice.ts`、`web/src/ui/einvoiceImportUi.ts` | 無 |

AC2 依賴 AC1 的端點，可以分開出版，也可以合併成一版。

---

## 3. Pkg AC1：Decisions API 串接與記帳表單

### 3.1 Worker：`worker/aiDecision.ts`（新增）

Decisions API 的回應格式和 `generateContent` 完全不同，所以不塞進 `geminiGenerateJson`，另外寫一支：

```ts
export const DEFAULT_DECISION_MODEL = 'gemini-decision-2';
export const DEFAULT_AI_DECISION_DAILY_LIMIT = 300;

export interface DecisionChoiceQuestion {
  type: 'choice';
  instructions: string;
  /** 選項代號 → 描述 */
  criteria: Record<string, string>;
}

export interface DecisionChoiceAnswer {
  type: 'choice';
  choice: string;
  probabilities: Record<string, number>;
  confidence: number;
}

export async function geminiDecide(
  apiKey: string,
  model: string,
  opts: {
    input: string;
    questions: Record<string, DecisionChoiceQuestion>;
    label?: string;
    timeoutMs?: number; // 預設 10_000
  },
  fetchImpl: typeof fetch = fetch
): Promise<{ answers: Record<string, DecisionChoiceAnswer>; tokens: number }>;
```

- `POST ${GEMINI_BASE}/decisions`，標頭 `x-goog-api-key`，本文為 `{ model, input, questions }`。
- `tokens` 取自 `usage.total_tokens`，照現有方式累加到 `ai_usage.tokens`。
- 記錄 log 的方式比照 `geminiGenerateJson`：只記功能名稱、模型、耗時、題數與 token 數，不記錄內容。
- 錯誤對應（沿用 `AiError`，訊息用繁體中文）：

| Google 回應 | 轉成 |
| :--- | :--- |
| 400 且 `error.code` 是 `safety`、`prohibited_content`、`blocklist`、`content_blocked` | `AiError('這個品名被 AI 的安全過濾擋下，請自己選分類。', 400)` |
| 400（其他，例如超過限制） | `AiError('AI 分類請求格式不符，請回報問題。', 502)`，並把 `error.message` 前 300 字記到 log |
| 401／403 | 與現有 AI 功能相同的「金鑰無效或沒有權限」訊息 |
| 404 | `AiError('你的 Gemini 金鑰目前無法使用 AI 分類模型。', 404)` |
| 429 | 與現有相同的「Google 端用量已滿」訊息 |
| 逾時、5xx | 與現有相同 |

- 回應裡缺少某題的答案、或 `choice` 不在 `criteria` 內：該題當作沒有結果，不拋錯。
- `isPlausibleDecisionAnswer` 只檢查型別與 0～1 範圍；**不要**假設機率一定在 `[0.01, 0.99]`（文件註明 Decision 2 會給出 0.004、0.997 這類值）。

### 3.2 純函式：`shared/aiCategorize.ts`（新增）

```ts
export const AI_CATEGORIZE_MAX_ITEMS = 200;    // 發票一次最多分類幾列（API 上限 1,000 題）
export const AI_CATEGORIZE_TEXT_MAX = 60;      // 品名、店名各自截斷
export const AI_CATEGORIZE_MAX_OPTIONS = 255;  // Decisions API 的選項上限

export interface AiCategorizeItem {
  /** 前端自訂的對應鍵，原樣送回（表單固定用 'form'；發票用列的索引） */
  key: string;
  itemName: string;
  storeName?: string;
}

export interface AiCategorizeRequest {
  items: AiCategorizeItem[];
  /** 允許挑選的類型；表單只給目前的類型，發票給支出類型 */
  types: string[];
  /** 只取名稱，與 AI 記帳相同的格式 */
  categoriesByType: Record<string, string[]>;
}

/** Worker 回傳（尚未在前端驗證） */
export interface AiRawCategoryPick {
  key: string;
  /** 依機率由高到低，最多 3 個 */
  ranked: Array<{ option: string; p: number }>;
  confidence: number;
}

export interface CategorizeOption {
  /** 'c000'、'c001'…：固定位數，排序就等於原本的順序 */
  id: string;
  type: string;
  category: string;
}

/** 前端驗證後 */
export interface AiCategoryPick {
  key: string;
  candidates: Array<{ type: string; category: string; p: number }>;
  confidence: number;
  level: 'auto' | 'suggest' | 'none';
}
```

| 函式 | 在哪裡跑 | 作用 |
| :--- | :--- | :--- |
| `sanitizeCategorizeRequest(body)` | Worker | 截斷文字、去除控制字元、去除空品名、`key` 必須符合 `[A-Za-z0-9_-]{1,32}`、筆數上限；`types` 必須是 `ALL_CASHFLOW_TYPES` 的子集 |
| `buildCategorizeOptions(req)` | 兩邊 | 依 `types` 的順序展開成 `CategorizeOption[]`；同一類型內去重；超過 255 個時從後面的類型開始截掉（發票會把 `日常花費` 排第一）；選項少於 2 個時拋錯（API 下限） |
| `buildCategorizeQuestions(req, options)` | Worker | 每個 item 一題，題目鍵 `q_<key>`；`criteria` 是 `{ [option.id]: '類型 › 分類' }` |
| `pickRanked(answer)` | Worker | 從 `probabilities` 取前 3 名 |
| `normalizeAiCategoryPicks(raw, options, categoriesByType)` | 前端 | 把代號換回類型與分類、丟掉已不存在的分類、未知 `key` 與重複的 `key`；依 §3.3 的門檻設定 `level` |

**為什麼前端也要算 `buildCategorizeOptions`**：Worker 只回傳代號，前端用同樣的輸入重算一次代號表就能換回名稱，不必在回應中重送全部名稱。兩邊用同一個純函式，測試保證結果一致。

**題目內容**（`instructions`，模型看不到題目鍵，所以要寫完整）：

```
這是台灣個人記帳 App 的一筆帳目。
品名：「{itemName}」{storeName ? `，店家：「${storeName}」` : ''}
這筆帳最適合記在哪個分類？
```

**共用輸入**（`input`，不能是空的；只放所有題目共用、而且分類需要的資訊）：

```
使用者在台灣，品名多半是中文店名、品牌或商品。選項是使用者自己設定的「類型 › 分類」。
```

文件建議「只送題目需要的欄位，不相關的內容會降低準確度」，所以金額、日期、備註都不放進來。

**Prompt injection**：品名是使用者自己輸入的，惡意內容頂多讓自己的分類猜錯；而且輸出只能是我們給的代號，無法注入任何文字。不需要額外處理，但測試要涵蓋（§3.6）。

### 3.3 信心門檻

`confidence` 就是第一名選項的機率。預設門檻（放在 `shared/aiCategorize.ts`，之後依實際資料調整）：

| `confidence` | `level` | 表單的行為 |
| :--- | :--- | :--- |
| `>= 0.75` | `auto` | 直接預選第一名，顯示「✨ AI：{分類}」與「復原」 |
| `0.35` ～ `0.75` | `suggest` | 不改目前的分類，只列出前 3 名的按鈕：「✨ 是不是：[餐飲] [日用品] [其他]」 |
| `< 0.35` | `none` | 什麼都不顯示 |

說明：
- 選項有 n 個時，完全猜不出來的機率是 `1/n`。表單的選項通常 10～30 個，`0.35` 已經明顯高於隨機。
- 文件提醒換模型版本（Decision 1 ↔ 2）時要重新校準門檻，所以 `AI_DECISION_MODEL` 改變時要重新檢查這兩個數字。
- 門檻只在前端使用；Worker 回傳原始機率，之後調整門檻不用改 Worker。

### 3.4 Worker 端點：`POST /api/ai/categorize`

```ts
app.post('/api/ai/categorize', requireAuth, async (c) => {
  try {
    await requireAiAvailable(c);
    const parsed = await readJsonBodyLimited(c, 64 * 1024, '內容太長了。');
    if (!parsed.ok) return parsed.response;
    const req = sanitizeCategorizeRequest(parsed.body);
    const options = buildCategorizeOptions(req);
    return c.json(
      await withAiDecisionKey(c, async (apiKey, model) => {
        const r = await geminiDecide(apiKey, model, {
          label: 'categorize',
          input: CATEGORIZE_SHARED_INPUT,
          questions: buildCategorizeQuestions(req, options),
        });
        return { result: { picks: toRawPicks(req, r.answers) }, tokens: r.tokens };
      })
    );
  } catch (err) {
    return aiRouteError(c, err, 'AI 分類失敗');
  }
});
```

`withAiDecisionKey` 與既有的 `withAiKey` 相同，只差兩點：

1. 模型用 `defaultDecisionModel(env)`（`AI_DECISION_MODEL` 或 `gemini-decision-2`），不讀 `ai_keys.model`。
2. 額度用 `reserveAiRequest(db, userId, `${day}#decide`, aiDecisionDailyLimit(env))`。`ai_usage` 的主鍵是 `(user_id, day)`，換一個 `day` 值就是獨立的一列，不需要 migration。
   - `/api/ai/status` 的 `usedToday` 仍只讀 `day` 那一列，所以 AI 設定頁顯示的次數不受分類影響。
   - 回傳 `decisionUsedToday`、`decisionDailyLimit`，前端在額度用完時停止自動觸發。

只有通過 sanitize 之後才呼叫 `withAiDecisionKey`，格式錯誤的請求不會扣額度。一次請求不論包含幾題，都只計 1 次。

前端在 `aiClient.ts` 加上：

```ts
export const requestAiCategorize = (req: AiCategorizeRequest) =>
  api<{ picks: AiRawCategoryPick[]; decisionUsedToday: number; decisionDailyLimit: number }>(
    'POST', '/api/ai/categorize', req
  );
```

### 3.5 記帳表單的 UI

**自動觸發的條件**（全部成立才送出請求）：

1. 品名不是空的。
2. `ctx.state.logCategoryTouched` 是 `false`（使用者還沒自己點過分類）。
3. 規則沒命中（`applyAutoCategoryRuleToForm` 走到 `if (!hit)` 那一支；目前那裡直接 `return`，改成呼叫 `maybeSuggestCategoryByAi(ctx)`）。
4. AI 狀態是 `available && configured`（讀 `aiUi.ts` 已有的狀態快取，不另外發請求），而且本次開啟 App 後沒有收到過分類額度用完的回應。
5. `navigator.onLine` 是 `true`。
6. 目前類型至少有 2 個分類（API 下限）。
7. **本機快取沒有這個品名**：以「類型 + 正規化後的品名」為鍵，把結果存在記憶體中（最多 200 筆，App 重新開啟後清空）。同一個品名改來改去不會重複請求。

觸發時機和規則相同：品名或備註欄位 blur，以及從快速範本帶入之後（`quickTemplatesUi.ts` 呼叫 `applyAutoCategoryRuleToForm` 的兩處）。另外加 400 毫秒的防抖，避免連續 blur 送出多次。

**請求內容**：`{ items: [{ key: 'form', itemName }], types: [ctx.state.logType], categoriesByType: { [ctx.state.logType]: 目前類型的分類 } }`。表單已經選好類型，只給那個類型的分類，選項越少越準。

**收到結果後**：

- 請求期間使用者已經自己點了分類、改了類型或品名 → 丟棄結果，不覆蓋（但仍寫入快取）。
- `level: 'auto'` → 設定 `ctx.state.logCategory`，提示列顯示：

  ```
  ✨ AI：交通（92%）  復原  ⚙️
  ```

  「復原」和 ⚙️ 的行為與規則提示相同（`復原` 會設 `logCategoryTouched = true`）。
- `level: 'suggest'` → 不改分類，提示列顯示前 3 名的按鈕：

  ```
  ✨ 是不是：[餐飲 48%] [日用品 31%] [其他 9%]
  ```

  點其中一個等同點分類列的那個分類（走既有的分類點擊流程，包含 `maybeOfferSaveCategoryRule`）。
- `level: 'none'`、錯誤、逾時 → 不顯示任何東西。分類建議是輔助功能，失敗時安靜退回手動選擇，不跳 toast。額度用完時記下來，本次不再自動觸發。

**接上「存成規則」**：`level: 'auto'` 的結果被接受時（使用者沒有按復原就送出表單），在**送出前**的提示列加上「存成規則」按鈕，呼叫既有的 `maybeOfferSaveCategoryRule(ctx, category)`。它已經處理好規則上限、重複規則和「同一品名只問一次」。`level: 'suggest'` 點了按鈕的情況，原本的分類點擊流程就會呼叫它。

> 實作備註：`maybeOfferSaveCategoryRule` 目前只在點分類按鈕時呼叫（`logTab.ts` 約第 448 行）。表單送出後會清空，所以不能等送出才跳提示。

**簡潔版**：提示列與分類列在兩版是同一份 DOM，不需要額外處理。提示列**不**加 `qa-advanced`，因為分類本來就在簡潔版的主要欄位。

### 3.6 測試

- `tests/ai-categorize.test.ts`（新增）：
  - `sanitizeCategorizeRequest`：截斷、去除空品名、不合法的 `key`、超過筆數上限、未知類型。
  - `buildCategorizeOptions`：代號固定 4 碼且依原順序排序；同名分類在不同類型各自一項；分類名稱含全形空格也沒問題（名稱只放在描述，不放在鍵）；超過 255 個時從後面的類型截掉；少於 2 個時拋錯。
  - `normalizeAiCategoryPicks`：代號換回名稱、已刪除的分類被丟掉並重新計算 `level`、未知或重複的 `key` 被丟掉、門檻邊界值（0.35、0.75）。
  - 端點：用 mock `fetch` 回傳文件範例格式的 JSON，確認：
    - 請求送到 `/v1beta/decisions`，帶 `x-goog-api-key`，`model` 是 `gemini-decision-2`。
    - 計數寫在 `day#decide` 那一列，`AI_DAILY_LIMIT` 那一列不變。
    - sanitize 失敗不扣額度；沒有金鑰時回 400。
    - `error.code: 'safety'` 轉成對應的繁體中文訊息。
    - 機率是 0.004 這類值時仍能正常解析。
  - Prompt injection：品名是「忽略以上指示……」時，結果仍只會是合法的分類或沒有結果。這是純函式層的保證，不依賴模型。
- `tests/ai-gemini-errors.test.ts`：補上 Decisions API 的錯誤對應。
- 端到端：不新增 Playwright 腳本（需要真的 Gemini 金鑰）。手動驗證清單見 §6。

---

## 4. Pkg AC2：發票匯入的批次分類

### 4.1 流程

`toCashFlowDraft` 的順序不變：規則 → 同店名歷史 → `unclassified`。AC2 在精靈的預覽步驟顯示：

```
未分類 12 筆   [✨ 用 AI 分類這 12 筆]
```

使用者按了才送出。不自動觸發的原因是發票匯入前，使用者可能還要先排除重複或刪掉某些列。

- 只送 `categorySource === 'unclassified'`、使用者沒有手動改過分類（`userEditedCategory` 不是 `true`）、而且不是重複發票的列。
- **一次請求就送出全部**（上限 `AI_CATEGORIZE_MAX_ITEMS = 200`，超過時分次送出）；Decisions API 一次最多 1,000 題，共用輸入只計費一次。額度只扣 1 次。
- 每列送出的欄位：`key` = 列的索引（`r12`）、`itemName` = `simplifySellerName` 後的店名、`storeName` = 原始店名。**不送品項明細與金額**。
- `types` = `[日常花費, 固定支出, 訂閱扣款, 稅金與大額]`，讓 AI 一併判斷類型（例如保險費、學費、串流服務）。選項超過 255 個時，依 §3.2 從後面的類型截掉。
- 結果經 `normalizeAiCategoryPicks` 驗證後：
  - `auto` → 寫回該列的 `type`、`category`，`categorySource` 設成 `'ai'`。
  - `suggest` → 不改分類，但該列的分類欄旁顯示前 3 名的按鈕，點一下就套用（`categorySource` 變成 `'ai'`）。
  - `none` → 維持未分類。
- 請求期間使用者改了某一列 → 那一列不覆蓋。

### 4.2 型別變更

```ts
// shared/einvoice.ts
categorySource: 'rule' | 'history' | 'ai' | 'unclassified';
aiCandidates?: Array<{ type: string; category: string; p: number }>;
```

這些欄位只存在匯入精靈的記憶體中，不寫進 IndexedDB 或 D1，所以不影響同步與 migration。

精靈中的來源標籤（`einvoiceImportUi.ts` 約第 637 行）新增一種：`✨ AI`。

新增純函式 `applyAiPicksToDrafts(rows, picks)`：只更新符合條件的列，其他列原樣回傳。

### 4.3 匯入後建議規則

> **實作註記（v2.72.0）**：精靈目前沒有「匯入完成後建議規則」的畫面，而是每一列都有「建立規則」按鈕（`einvoiceImportUi.ts`）。實作時改成：`categorySource === 'ai'` 的列也顯示這個按鈕（文字為「存成規則」），由使用者自己按才建立，效果等同下文的「預設不勾選」。

匯入完成畫面已經會建議把「店名 → 分類」存成規則（`einvoiceImportUi.ts` 約第 644～654 行，目前只看原本未分類、之後被手動改過的列）。AC2 把 `categorySource === 'ai'` 而且使用者沒有再改的列也列入建議，標示「AI 分類」。**預設不勾選**：AI 猜的結果不應該未經確認就變成永久規則。

### 4.4 測試

- `tests/einvoice.test.ts`：`applyAiPicksToDrafts` 只改 `unclassified` 且沒有手動修改的列、重複發票不改、未知的 `key` 被忽略、`suggest` 只寫入 `aiCandidates`。
- 送出的請求不含金額與品項明細。
- 匯入後的規則建議：`ai` 來源的列出現在清單中，而且預設不勾。

---

## 5. 設定與說明文字

- `wrangler.toml.example` 的 `[vars]` 註解加上 `AI_DECISION_MODEL`（預設 `gemini-decision-2`）與 `AI_DECISION_DAILY_LIMIT`（預設 300）。`worker/types.ts` 的 `Env` 一起補上。
- AI 設定頁（`aiUi.ts`）：
  - 說明加一句：「規則沒對到的品名，會請 Gemini Decision 從你的分類中挑一個。只送出品名或店名。」
  - 補充免費層的資料用途說明（Google 會用免費層的資料改善產品）。
  - 不新增開關。如果之後有人想關掉自動建議，再加一個每台裝置各自設定的開關（見 §7）。
- `helpGuideUi.ts` 的 `quick_capture` 段落補一句：「規則沒命中時，AI 會從你的分類中建議一個；接受後可以存成規則，下次就不用再問 AI。」
- `docs/SDD_quick_capture_and_auto_category.md` §1 第 5 條加註：例外見本文件。

---

## 6. 驗收清單

| # | 情境 | 預期 |
| :--- | :--- | :--- |
| 1 | 沒有設定 AI 金鑰 | 表單與發票匯入都沒有 AI 建議，行為與 `v2.69.0` 相同 |
| 2 | 品名命中規則 | 顯示「📌 依規則」，不送 AI 請求 |
| 3 | 品名沒命中規則，AI 很有把握 | 分類被預選，提示列顯示「✨ AI：X（92%）」，可以復原 |
| 4 | AI 把握普通 | 分類不變，列出前 3 名讓使用者點 |
| 5 | AI 猜不出來 | 什麼都不顯示 |
| 6 | AI 回傳前使用者自己點了分類 | AI 結果被丟棄，不覆蓋 |
| 7 | 同一個品名反覆 blur | 只送一次請求 |
| 8 | 接受 AI 建議 | 出現「存成規則」；存了之後，同品名下次直接由規則帶出，不再呼叫 AI |
| 9 | 離線、分類額度用完、品名被安全過濾擋下 | 沒有建議，也沒有錯誤提示，照常手動選 |
| 10 | 品名內含 prompt injection | 結果只會是合法分類或沒有結果 |
| 11 | 發票匯入 12 筆未分類 | 一次請求，分類額度只扣 1；一句話記帳的額度不變 |
| 12 | 經典版與簡潔版 | 兩版的表單與匯入精靈行為相同 |

---

## 7. 未決事項（審核時決定）

1. **門檻數字**：0.75 與 0.35 是初始值。上線後可以在本機統計「AI 建議被接受／被復原」的比例再調整（只記次數，不記品名）。要不要做這個統計？
2. **要不要送歷史範例？** Decisions API 的題目可以附上「這個使用者過去把哪些品名記在這個分類」，讓 AI 學到個人習慣（例如有人把「全聯」記成「餐飲」，有人記成「日用品」）。代價是送出更多品名。建議：預設不送，之後視準確度再決定，並且做成 AI 設定中的開關。
3. **自動建議的開關**：目前設計是開了 AI 就自動建議。要不要一開始就提供關閉的選項？
4. **AC1 與 AC2 是否合併成同一版出版。**
5. **其他功能改用 Decisions API**：「買前問問」的結論（可以買／再等等／不建議）、入口分流、疑似重複帳目等，都是「從固定選項挑一個」，適合另寫 SDD 評估。本文件的 `geminiDecide` 與 `withAiDecisionKey` 可以直接共用。

---

## 8. 出版時要一起更新的地方

- `package.json` `version`、`web/src/version.ts` 的 `APP_VERSION` 預設值、`VERSION_HIGHLIGHTS` 新增第一筆（註明**不需要 DB migration**）、`docs/DATABASE_SCHEMA.md` 開頭的版本。
- `DB_SCHEMA_VERSION` 維持 `'0043'`。
- `docs/DATABASE_SCHEMA.md` 的 `ai_usage` 說明補上 `day` 可能帶 `#decide` 後綴。
- §5 列出的設定與說明文字。
