# SDD：Memo 快速筆記（私人＋共同帳本共用，支援簡易 Markdown 與折疊標題）

> **適用範圍**：僅限 `cloudflare-pwa/`（不動根目錄 GAS 專案）
> **狀態**：`v2.8.0`、`v2.9.0` 已實作（`DB_SCHEMA_VERSION = '0030'`；`v2.9.0` 不需要新的遷移）
> **前置條件**：`v2.7.0`（`DB_SCHEMA_VERSION = '0029'`），已具備 `worker/entityRegistry.ts`、樂觀鎖（`version`）、多租戶隔離與選擇性共同帳本（`0025`）
> **目標版本**：`v2.8.0`（私人 memo＋簡潔版首頁置頂卡片＋連結到流水帳）→ `v2.9.0`（共同帳本共用 memo）；Migration `0030_memos.sql`
> **硬性約束**：維持 Cloudflare Free Tier（每次請求 ≤ 50 次 D1 查詢）、新資料表不使用 `DEFAULT 'owner'`、未使用 memo 的使用者同步成本 +0 次 D1 查詢、100% 離線可用、經典版與簡潔版都有入口（`featureEntries.ts`）

---

## 1. 產品定位與情境

在記帳 App 裡放一個**隨手可記、離線秒存**的筆記區，用來記錄跟錢有關但不適合當成一筆帳的內容：

| 情境 | 範例 | 私人／共用 |
| :--- | :--- | :--- |
| 待辦與提醒 | 「12 月要繳牌照稅、續保機車險」 | 私人 |
| 購物清單 | 「本週採買：☐ 衛生紙 ☐ 洗衣精」 | 共用（家用公費帳本） |
| 旅行規劃 | 「日本行程、預算、待訂項目」，用折疊標題分天 | 共用（旅遊基金帳本） |
| 對帳或決策紀錄 | 「為什麼這個月超支」「換約比較」 | 私人 |

### 1.1 核心原則
1. **預設私人**：新 memo 預設放在個人主帳本（`ledger_id = 'default'`），只有自己看得到。
2. **共用沿用共同帳本**：memo 放在已分享的共同帳本下，就跟該帳本的成員共用；邀請碼、角色（`owner` / `editor` / `viewer`）、撤銷、「管理員也看不到」等規則**全部沿用 `0025`**，不另做一套權限。
3. **快速**：從任何地方 2 次點擊內開始打字；本機 IndexedDB 先存（0ms），背景同步。
4. **安全的 Markdown**：內容可能是別人寫的（共用），渲染時一律先跳脫 HTML，不能執行任何腳本。

### 1.2 不做的事（本期範圍外）
- 圖片或附件上傳（R2 不在免費方案範圍內的使用量考量，且同步複雜度高）
- 即時協作（多人同時打字逐字合併）
- 表格、程式碼區塊高亮等完整 Markdown

---

## 2. 架構方案比較與決策

### 2.1 資料存放

| 比較面向 | **方案 A：新增 `memo` 同步實體（採用）** | 方案 B：存在 `app_settings` 的 JSON 欄位 |
| :--- | :--- | :--- |
| 同步粒度 | 每篇 memo 一列，各自有 `version` | 全部 memo 一個 JSON，改一篇就整包衝突 |
| 共用 | 天然支援 `ledger_id`，可直接套用共同帳本 | `app_settings` 永不共享，無法共用 |
| 大小 | 每列上限 20KB，總量不受單欄限制 | 單欄會越來越大，每次同步整包傳輸 |
| 實作成本 | 中（`entityRegistry` 加一筆＋migration） | 低 |

### 2.2 共用方式

| 比較面向 | **方案 A：掛在共同帳本下（採用）** | 方案 B：單篇 memo 個別分享 |
| :--- | :--- | :--- |
| 權限模型 | 100% 沿用 `ledger_members` | 需新增 `memo_members`、`memo_invites` 與對應 API |
| 同步 | 沿用 `sharedCursors`，共用帳本 delta batch 多 1 條 SELECT | 需新的游標與 batch |
| 使用限制 | 必須先有共同帳本才能共用 | 任一篇可單獨分享 |
| 成本 | 低 | 約為 A 的兩倍 |

**結論**：兩項都採用方案 A。若之後確實需要「不開帳本只分享一篇」，可再以方案 B 擴充，A 的資料模型不需要改。

### 2.3 Markdown 渲染

| 比較面向 | **自寫輕量渲染器（採用）** | `marked` + `DOMPurify` |
| :--- | :--- | :--- |
| 包大小 | 約 3～5KB（未壓縮） | 約 40～60KB |
| 支援範圍 | 剛好是需要的語法，含待辦勾選與折疊標題 | 完整 CommonMark，但折疊與勾選仍需自訂擴充 |
| 安全性 | 先跳脫、後套規則，攻擊面小，可完整單元測試 | 依賴 sanitizer 設定正確 |
| 結論 | ✅ | ❌ 功能過剩 |

---

## 3. 資料模型（`migrations/0030_memos.sql`）

```sql
-- v2.8.0: Memos (quick notes). Composite PK (user_id, id), NO DEFAULT 'owner'.
CREATE TABLE IF NOT EXISTS memos (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  ledger_id TEXT NOT NULL DEFAULT 'default',
  title TEXT NOT NULL DEFAULT '',
  body TEXT NOT NULL DEFAULT '',
  pinned INTEGER NOT NULL DEFAULT 0 CHECK (pinned IN (0, 1)),
  color TEXT NOT NULL DEFAULT '',
  tags_json TEXT NOT NULL DEFAULT '[]',
  linked_cashflow_ids_json TEXT NOT NULL DEFAULT '[]',
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_at TEXT,
  version INTEGER NOT NULL DEFAULT 1,
  change_seq INTEGER NOT NULL DEFAULT 0,
  updated_by TEXT,
  PRIMARY KEY (user_id, id)
);

CREATE INDEX IF NOT EXISTS idx_memos_user_seq ON memos (user_id, change_seq);
CREATE INDEX IF NOT EXISTS idx_memos_user_ledger ON memos (user_id, ledger_id, deleted_at);
```

### 3.1 欄位規則

| 欄位 | 規則 |
| :--- | :--- |
| `title` | 最多 80 字；空白時列表顯示內文第一行 |
| `body` | Markdown 原文，**上限 20,000 字元**（伺服器 `validation.ts` 與前端同時檢查） |
| `color` | 空字串或固定色票 key（`yellow` / `green` / `blue` / `pink` / `gray`），不接受任意 CSS |
| `tags_json` | 字串陣列，每個最多 20 字、最多 10 個 |
| `pinned` | 置頂；置頂者排在最前，其餘依 `updated_at` 由新到舊 |
| `linked_cashflow_ids_json` | 連結的流水帳 id 陣列，最多 20 筆（見 §6.7） |
| `updated_by` | 共用 memo 顯示「最後由 ○○ 編輯」 |

### 3.2 型別（`shared/types.ts`）

```ts
export interface Memo {
  id: string;
  ledgerId: string;
  title: string;
  body: string;
  pinned: boolean;
  color: MemoColor;
  tags: string[];
  linkedCashflowIds: string[];
  sortOrder: number;
  createdAt: string;
  updatedAt: string;
  deletedAt?: string | null;
  version?: number;
  updatedBy?: string | null;
}
export type MemoColor = '' | 'yellow' | 'green' | 'blue' | 'pink' | 'gray';
```

`SyncEntity` 新增 `'memo'`，`SyncDelta` 新增 `memos?: Memo[]`，`FinanceSnapshot` 新增 `memos: Memo[]`。

### 3.3 同步登錄（`worker/entityRegistry.ts`）

```ts
{
  entity: 'memo',
  table: 'memos',
  kind: 'row',
  keyColumn: 'id',
  deltaField: 'memos',
  orderBy: 'pinned DESC, updated_at DESC',
  liveOnlyWhenFull: true,
  optionalTable: true,
  missingTableError: '雲端資料庫尚未套用 0030_memos，請先執行資料庫遷移。',
  prefetchable: true,
}
```

`optionalTable: true` 讓尚未執行 migration 的部署不會整個同步失敗（沿用 `0020` 之後的慣例）。

---

## 4. 共用規則（`v2.9.0`）

在 `SDD_shared_ledgers.md` §4 的實體表加一列：

| 實體 | 隨共同帳本同步 | `owner` | `editor` | `viewer` | 說明 |
| :--- | :---: | :---: | :---: | :---: | :--- |
| `memo` | ✅ | CRUD | CRUD | 唯讀 | `ledger_id = sharedLedgerId`；`viewer` 也不能勾選待辦 |

並沿用 §4.1 的跨帳本隔離硬規則：
- **不可直接搬移**：已存在的 memo 不能用改 `ledgerId` 的方式在私人與共同帳本間搬移。UI 提供「複製到…」：在目標帳本建立新 memo，原 memo 保留（使用者可自行刪除）。
- 撤銷成員時，該成員下次同步收到 `revokedSharedLedgerIds`，本機一併清除該帳本的 memo。
- memo 不參與任何金額計算，所以 `include_in_net_worth` 與 memo 無關。

### 4.1 D1 查詢預算

| 情境 | 變化 |
| :--- | :--- |
| 未使用 memo 的使用者（空拉取） | `readDeltaWithState` 的個人 batch 多 1 條 `SELECT`，仍是 1 次 batch → **+0 次 D1 查詢** |
| 加入共同帳本 | 共享 batch 每個帳本多 1 條 `SELECT`（上限 5 個帳本 × 8 條 = 40 條），仍是 1 次 batch → **+0 次** |
| 寫入 memo | 每筆 mutation 1 次 batch，與其他實體相同 |

---

## 5. Markdown 規格（`shared/memoMarkdown.ts`）

純函式 `renderMemoMarkdown(src: string, opts): string`，回傳安全的 HTML 字串；另有 `toggleTaskAt(src, lineIndex): string` 給待辦勾選使用。

### 5.1 支援語法

| 語法 | 輸出 | 備註 |
| :--- | :--- | :--- |
| `# 標題` | `<h1>` | 不可折疊，作為 memo 內大標 |
| `## 標題`、`### 標題` | `<details open><summary>` | **可折疊**，內容到下一個同級或更高級標題為止 |
| `## 標題 >` | `<details>`（不含 `open`） | 結尾加 ` >` 代表預設收合 |
| `- 文字`、`* 文字` | `<ul><li>` | 2 個空白或 1 個 Tab 縮排 = 下一層，最多 4 層 |
| `1. 文字`、`1、文字` | `<ol><li>` | 接受中文頓號；以第一個數字作為 `start` |
| `- [ ] 文字`、`- [x] 文字` | 待辦勾選框 | 在預覽中點一下就切換，不用進入編輯 |
| `**粗體**`、`*斜體*`、`~~刪除線~~` | `<strong>`、`<em>`、`<del>` | |
| `` `代碼` `` | `<code>` | 內部不再套用其他規則 |
| `[文字](https://…)` | `<a target="_blank" rel="noopener noreferrer">` | 只允許 `http:`、`https:`、`mailto:` |
| 純網址 `https://…` | 自動連結 | 同上 |
| `> 引言` | `<blockquote>` | |
| `---`、`***`、`___`、`- - -` | `<hr>` | 折疊區塊內加 `md-hr-d1`／`md-hr-d2`，往左延伸抵銷縮排，畫成完整的一條（`v2.66.0`） |
| `\| 品項 \| 金額 \|` | `<table>` | 連續以 `\|` 開頭的行；第二行是 `\| --- \| :--: \|` 分隔列時第一行是表頭，`:` 決定對齊；儲存格套用行內語法，`\|` 寫成 `\\|`（`v2.66.0`，§5.5） |
| 空行 | 段落分隔 | 單一換行保留為 `<br>` |

範例：

```markdown
# 日本行程
## Day 1 東京
- 成田 → 上野
- [ ] 買 Suica
## Day 2 鎌倉 >
1. 江之電一日券
2. 長谷寺
## 預算
- 住宿 **24,000**
- 交通 8,000
```

### 5.2 安全性（XSS）
1. 先對整份原文執行 `escapeHtml`（`& < > " '`），**之後**才套用 Markdown 規則；規則只會產生白名單標籤。
2. 連結 URL 先解析 `new URL()`，協定不在白名單就輸出純文字；`href` 屬性再跳脫一次。
3. 不支援任何原始 HTML（`<details>` 也不能手寫），避免共用 memo 成為注入管道。
4. 測試矩陣包含：`<script>`、`<img onerror>`、`javascript:` / `data:` / 大小寫混淆的協定、`"` 屬性跳脫、巢狀強調符號、未閉合語法。

### 5.3 折疊狀態
- 每台裝置各自記住收合狀態：`localStorage['finance_memo_fold:<userId>:<memoId>']` 存收合的標題索引陣列。
- 不同步到雲端，所以一個人收合不會影響其他共用成員。
- 標題文字被改動時以「第幾個標題」對應；對不上就回到預設狀態（有沒有 ` >`）。

### 5.4 待辦勾選
- 預覽中點選勾選框 → `toggleTaskAt(body, lineIndex)` 只改那一行的 `[ ]` 或 `[x]` → 以一般 upsert 寫入（`version + 1`）。
- 連續快速點選以 600ms debounce 合併成一次寫入，減少同步次數與衝突。
- `viewer` 角色的勾選框為 `disabled`。

### 5.5 表格（`v2.66.0`）
- 語法採 GFM 子集：每行去掉縮排後以 `|` 開頭；欄數取各列最多者，不足的列補空格。沒有分隔列時全部當內容列。
- 預覽（非唯讀）在表格右側與下方各渲染一個「+」按鈕（`data-table-add="col|row"`、`data-table-line` = 表格第一行行號）：
  - `addTableColumn(body, line)`：每列補齊欄數後再加一個空白欄，分隔列補 `---`，並統一成 `| a | b |` 格式。
  - `addTableRow(body, line)`：在表格最後加一列同欄數的空白列。
  - 行號對不上表格開頭（內容已變動）時不改內容。寫入方式同一般編輯（800ms 自動儲存）。
- 每個儲存格帶 `data-cell="行號:欄"`；點儲存格 → 切到編輯模式，游標放在該格內容結尾（`tableCellCaret`）。
- 編輯器：表格列行尾按 Enter 自動補一列空白列；在全空的列按 Enter 移除該列、結束表格（同清單延續）。
- 列表摘要與自動標題把表格列轉成「a · b」，略過分隔列。
- 唯讀（viewer）不顯示「+」，點儲存格不會進入編輯。

### 5.6 項目上移／下移（`v2.66.0`）
`moveMemoItem(body, caret, 'up' | 'down')`：
- 游標在清單項目上：和同一層的上一個／下一個項目互換，子項目（縮排更深的行）一起移動；中間碰到空行或更淺的行就不動。
- 編號留在原位，只交換內容：`1. A`、`2. B` 上移 B → `1. B`、`2. A`；`- [x]`／`- [ ]` 跟著內容走。
- 不是清單：表格列和相鄰表格列互換（不跨過分隔列），一般文字整行互換。
- 入口：快捷列 ↑／↓，鍵盤 Alt+↑／↓。

### 5.7 復原／重做（`v2.67.0`）
快捷列、清單延續、表格「+」等功能用程式改寫 textarea，瀏覽器內建的復原會失效，所以由 `shared/memoHistory.ts` 的 `MemoEditHistory` 統一記錄：
- 每次修改「之前」記下 `{ value, selStart, selEnd }`。打字（`beforeinput`）同類且間隔 < 1 秒合併成一步；點擊或方向鍵移動游標、切換編輯／檢視後重新起算。快捷列動作、Enter 延續、表格「+」、勾選待辦、計算機帶入每次各一步。
- 做了新修改就清空重做；最多 100 步；只保留在這次開啟期間（關閉 Memo 即清除），不同步。
- 入口：編輯時快捷列 ↶／↷、Ctrl/⌘+Z、Ctrl/⌘+Shift+Z、Ctrl+Y；瀏覽器的 `historyUndo`／`historyRedo`（右鍵選單、iOS 搖一搖）也改走這份紀錄。檢視模式只要有可以退回的動作，標題列就顯示 ↶。
- 復原後 `taskLines = null`（不再視為只勾選待辦的修改，衝突時改用一般的 memo 衝突選項），照一般修改自動儲存。
- 唯讀（viewer）不顯示也不能使用。

---

## 6. 前端 UI/UX

### 6.1 入口（`featureEntries.ts`）

| 版本 | 入口 |
| :--- | :--- |
| 經典版 | 工具分頁新增子分頁「Memo」（`#subtab-memo`）；明細與編輯流水帳視窗的連結入口（§6.7） |
| 簡潔版 | 「更多」頁的「規劃與工具」群組新增「Memo」列；首頁置頂 memo 卡片與「＋ Memo」（§6.5）；明細與編輯流水帳視窗的連結入口（§6.7） |

### 6.2 列表
- 上方：搜尋框（標題、內文、標籤，沿用 `ledgerSearch.ts` 的正規化方式）、帳本篩選（全部／個人／各共同帳本）、標籤篩選。
- 每則卡片：色條、標題（或內文第一行）、內文前 2 行純文字摘要、更新時間；共用的顯示帳本名稱與「最後由 ○○ 編輯」。
- 左滑或長按：置頂、變更顏色、複製到其他帳本、刪除（軟刪除，有 5 秒「復原」Toast）。

### 6.3 編輯頁
- 開啟時預設是**預覽模式**；右上「編輯」切換為 textarea（新 memo 直接進入編輯模式且自動聚焦）。
- **鍵盤上方快捷列**（`visualViewport` 跟隨鍵盤位置）：`↶`／`↷` 復原與重做（§5.7）、`#`、`##`、`-`、`1.`、`☐`、`🔗` 超連結、`▦` 表格、`―` 分隔線、`🧮` 計算機、`**B**`、`↑`／`↓` 和上下項目互換（§5.6）、縮排、取消縮排。
- **計算機（`v2.67.0`）**：快捷列 🧮 開啟共用的計算機（`calculatorUi.ts` 的 `openCalculatorWith`，自訂帶入目標），按「帶入「Memo」」把結果以千分位格式（`2,400`）插在開啟時的游標位置、或取代開啟時選取的文字；選取的文字是數字（可含千分位、`$`、`NT$`、`元`，`parseMemoNumber`）時可以「載入原值」。開啟前先讓 textarea 失焦，桌機鍵盤只輸入到計算機。帶入可以用 ↶ 退回。
- **清單自動延續**：在 `- xxx`、`1. xxx`、`- [ ] xxx` 行尾按 Enter 自動補上下一個前綴（數字遞增）；在只有前綴的空行按 Enter 會移除前綴並結束清單。
- **自動儲存**：停止輸入 800ms 後寫入 IndexedDB 與同步佇列；離開頁面時立即存。不需要「儲存」按鈕。
- 標題欄位可留空。

### 6.3.2 超連結（`v2.69.0`）
語法沿用 §5.1 的 `[文字](https://…)`，只補輸入方式：
- **選取文字後貼上網址**：`linkOnPaste` 把選取範圍換成 `[選取的文字](網址)`。條件：有選取、不跨行、選取的本身不是網址或連結、貼上的是 `safeMemoUrl` 接受的網址（http／https／mailto）；不符合就照一般貼上。編輯模式的 textarea 與檢視畫面的就地輸入框都支援。
- **快捷列 🔗**（`insertMemoLink`）：有選取文字 → `[文字](https://)` 並選取 `https://`，直接貼上就完成；選取的是網址 → `[連結文字](網址)` 並選取「連結文字」；沒有選取 → 插入範本。
- 都算一步復原（§5.7）。

### 6.3.1 檢視畫面直接編輯（`v2.68.0`）
目標是平常不用進「編輯」也不用懂 Markdown。底層仍存 Markdown，所以同步、衝突合併、XSS 規則都不變。
- 渲染：`renderMemoMarkdown(..., { editableItems: true })`（非唯讀時）。清單項目帶 `data-line`，文字包在 `.md-li-text`；待辦的勾選框（`.md-task-box`）和文字分開，**點勾選框是勾選，點文字是編輯**。表格儲存格沿用 `data-cell`。
- 點項目文字或儲存格 → 就地換成單行 `<input>`（字級 16px，避免 iOS 放大），內容是那一項的 Markdown 原文（不含 `- `、`1. `、`[ ]` 前綴）。用一般 input 是為了中文輸入法穩定（不用 `contenteditable`）。
- 清單：Enter 存檔並在這一項（含子項目）後面新增同層項目（`insertListItemAfter`，編號 +1、待辦未勾選），新項目直接進入輸入；空白項目 Enter → 刪掉並結束；空白項目倒退鍵 → 刪掉並編輯上一項；Esc 取消（新增的空白項目一併刪掉）。
- 表格：Enter 到下一列同一欄、Tab／Shift+Tab 到下一格／上一格（`adjacentTableCell`，略過分隔列）；超出表格就結束。`|` 自動跳脫（`setTableCellText`）。
- 失焦、切換到編輯模式、離開 Memo 時自動存檔。每次寫入是一步復原（§5.7）。
- 從輸入框直接點別的項目時，blur 會先重新渲染畫面，點擊位置用 `elementFromPoint` 找回新畫面上的元素。
- 唯讀（viewer）不渲染 `data-line`，也不能就地編輯。

### 6.4 衝突處理
memo 內文很長，現有「逐欄差異」視窗不好用，memo 衝突時改用專屬選項：
1. **保留兩份**（預設）：自己的版本另存為新 memo「（衝突副本）原標題」，伺服器版本保留不動。
2. 使用伺服器版本（捨棄自己的修改）。
3. 強制覆蓋（需要再確認一次）。

只有勾選待辦造成的衝突（雙方都只改了 `[ ]`／`[x]`）會自動合併：以伺服器版本為底，重新套用自己切換的那幾行。

**實作（`v2.9.0`）**：
- 用戶端在「這次存檔只切換了待辦」時，於 mutation payload 附上 `taskOnlyLines`（切換過的行號；伺服器忽略此欄位）。
- 同步結束後若有帶 `taskOnlyLines` 的 memo 衝突，`SyncEngine.autoMergeMemoTaskConflicts()` 以 `mergeTaskToggles(雲端內文, 本機內文, 行號)` 合併：依待辦文字找回雲端對應的行（同行號優先，否則找唯一同文字的行），設成本機的勾選狀態，其餘欄位一律採用雲端版本，再以雲端版號重新送出。任何一行找不到就保留衝突交給使用者。
- 「保留兩份」＝ `resolveMemoConflictKeepBoth()`：先採用雲端版本，再把本機版本存成新 memo「（衝突副本）標題」（放回原帳本；原帳本已變成僅檢視時改放個人主帳本，連結只在同帳本時保留）。「強制覆蓋」需要再確認一次。

### 6.5 簡潔版首頁的置頂 Memo（`v2.8.0`）
- 位置：首頁本月收支（`#homeStats`）下方、「最近交易」上方，標題「📌 置頂 Memo」，右側「全部 Memo」連到 memo 列表。
- 顯示全部置頂 memo（上限 20 則，依 `updated_at` 新到舊；超過 2 則時左右滑動換頁，詳見 `SDD_home_pinned_memo_carousel.md`），兩欄並排卡片：色條、標題、內文前 3 行摘要（待辦顯示勾選框、清單顯示圓點）、更新時間；共用的另外顯示帳本名稱與最後編輯者（`v2.9.0`）。
- 卡片上的待辦**可以直接勾選**（同 §5.4，`toggleTaskAt`）；點卡片其他地方開啟該 memo。
- 下方「＋ Memo」直接開新 memo 並進入編輯。
- 沒有置頂 memo 時只顯示「＋ Memo」。memo 列表頁有「在首頁顯示置頂 Memo」開關（存在這台裝置的 `localStorage['finance_home_memos']`，預設開），關閉後整塊隱藏。
- 金額遮罩開啟時，卡片摘要模糊處理（§7）。
- 經典版沒有首頁，置頂 memo 排在 memo 列表最上方。

### 6.6 匯出與備份
- JSON 完整備份與還原自動涵蓋（`entityRegistry`）。
- 單篇 memo 提供「複製文字」與「下載 .md」。
- **一鍵複製（`v2.61.0`）**：「複製文字」原本只在 memo 面板的「⋯」選單裡。現在另外提供 📋 按鈕，三個位置都能一鍵複製整則：
  - memo 列表的每一列（右側）；
  - 簡潔版首頁置頂卡片（標題列右側）；
  - memo 面板頂端（📌 左邊）。
- 複製內容由 `shared/memo.ts` 的 `memoCopyText()` 產生，與「⋯ → 複製文字」相同：有標題時為 `# 標題` + 空白行 + 內文，沒有標題時只有內文。面板頂端的 📋 複製的是目前的草稿，包含尚未存檔的修改。
- 列表與首頁卡片上的 📋 不會開啟 memo（`bindCardClicks` 先處理 `data-memo-copy`），「僅檢視」成員也能複製。
- 開啟金額遮罩時，列表與首頁卡片的 📋 隱藏，避免在模糊狀態下把內容貼到別處；面板頂端的 📋 照常可用，因為開啟面板本身就是有意的檢視。
- 剪貼簿寫入用 `helpers.ts` 的 `copyTextToClipboard()`：不支援 Clipboard API 或寫入被拒時，改用隱藏 textarea 搭配 `execCommand('copy')`。兩種方式都失敗時顯示「無法複製，請手動選取文字」。

### 6.7 Memo 連結到流水帳（`v2.8.0`）
用途：把一筆帳放不下的詳細內容（例如 5 萬元電腦的規格、序號、保固、分期、比價紀錄）寫在 memo，兩邊可以互相跳轉。

- **資料方向**：連結存在 memo（`linkedCashflowIds`），一篇 memo 可以連結多筆帳（例如分期的 6 筆共用一篇規格 memo）。流水帳不加欄位，「這筆帳有哪些 memo」由前端從本機快照反查，不增加任何 D1 查詢。
- **明細**：有被連結的帳，名稱後面顯示「📝 memo 標題」標記（多篇時顯示第一篇加「+N」）。
- **點開那筆帳（編輯流水帳視窗）**：下方新增「📝 相關 Memo」區塊，顯示每篇 memo 的標題與前 3 行摘要，按鈕「開啟 Memo」「解除連結」，以及「＋ 連結 Memo」（可選既有 memo 或新增一篇並自動連結，新 memo 標題預設為帳的項目名稱）。
- **Memo 頁**：標題上方顯示連結的帳（日期、類型、金額），點一下開啟那筆帳的編輯視窗。編輯模式下可以「＋ 連結一筆帳」：從最近 3 個月的流水帳中搜尋選取。
- **刪除帳時**：memo 保留，該 id 變成找不到的連結，畫面上直接略過，下次儲存 memo 時自動清掉。
- **伺服器驗證**：只檢查是字串陣列、去重、最多 20 筆；不逐筆查詢流水帳是否存在（避免多花 D1 查詢，失效連結在前端略過即可）。
- **範圍**：`v2.8.0` 只有私人 memo，連結對象是自己的流水帳。`v2.9.0` 共同帳本內的 memo 只能連結同一個共同帳本的流水帳（前端選單只列出同帳本的帳，伺服器在共享寫入時以 `ledger_id` 一致性守衛檢查）。

---

## 7. 安全審查清單

| 威脅 | 對策 |
| :--- | :--- |
| 共用 memo 注入腳本 | §5.2：先跳脫後渲染、連結協定白名單、不支援原始 HTML |
| `viewer` 竄改內容 | 伺服器依 `ledger_members.role` 拒絕寫入；前端停用編輯與勾選 |
| 透過改 `ledgerId` 把私人 memo 洩漏到共同帳本，或反向偷取 | §4 不可跨邊界搬移，伺服器 `prepareUpsert` 比對既有 `ledger_id` |
| 被撤銷的成員繼續讀取 | 原子 `EXISTS (ledger_members … revoked_at IS NULL)` 守衛；客戶端收到撤銷通知後清除快取 |
| 超大內文拖垮同步 | 每篇 20,000 字元上限；每位使用者 memo 上限 500 篇（未刪除） |
| 隱私遮罩 | 開啟金額遮罩（🙈）時，列表摘要與首頁置頂卡片一併模糊，點開才顯示 |

---

## 8. 分步實作計畫與測試

### `v2.8.0` — 私人 memo、首頁置頂、連結流水帳
1. `migrations/0030_memos.sql`、`DB_SCHEMA_VERSION = '0030'`
2. `shared/types.ts`、`shared/memo.ts`（`normalizeMemo`、`memosForCashflow` 反查、摘要）
3. `worker/entityRegistry.ts` 登錄、`worker/sync.ts` 的列轉換與匯出入
4. `web/src/db/localDb.ts` 快照欄位、`syncEngine` 的 `saveMemo` / `deleteMemo` 與套用 delta
5. `shared/memoMarkdown.ts`（渲染、`toggleTaskAt`、清單延續的 `continueListOnEnter`）
6. `web/src/ui/memoUi.ts`（列表、編輯、快捷列、折疊狀態）與兩個版本入口
7. 簡潔版首頁置頂卡片（§6.5）
8. 連結流水帳：明細標記、編輯流水帳視窗的「相關 Memo」、memo 頁的連結列（§6.7）
9. `v2.8.0` 的 memo 一律放在個人主帳本（`ledgerId = 'default'`），畫面不提供選帳本；帳本選擇與共用在 `v2.9.0`

### `v2.9.0` — 共同帳本共用（已實作）
1. `shared/constants.ts` 的 `SHARED_LEDGER_ENTITY_SET` 加入 `memo`；角色守衛沿用（viewer 寫入被拒）。`readSharedLedgersDelta` 在同一個共享 batch 尾端加上每個帳本的 `memos` 查詢（未遷移 0030 時自動略過重試），`updated_by` 寫入並轉成顯示名稱。
2. 連結守衛：主帳本以外（個人其他帳本或共同帳本）的 memo，新增的連結必須是同帳本、未刪除的流水帳（1 次 `COUNT` 查詢）；主帳本的私人 memo 不受限。
3. 用戶端：撤銷成員時清除該帳本的 memo；刪除 memo 時能找回所屬共同帳本。
4. 畫面：新 memo 可選帳本（第一次存檔後不能再換，改用「⋯ → 複製到其他帳本」）、列表依帳本篩選、顯示帳本名稱與「✍️ 最後編輯者」、viewer 唯讀（不能編輯、置頂、勾選、刪除，可以複製到自己的帳本）、連結選單只列同帳本的帳；編輯流水帳視窗只列同帳本或主帳本的 memo。
5. memo 專屬衝突卡片：兩邊前 8 行並排，按鈕「採用雲端最新版／強制覆蓋／保留兩份」；只勾選待辦的衝突自動合併（§6.4）。

### 測試矩陣

| 測試檔 | 內容 |
| :--- | :--- |
| `tests/memo-history.test.ts` | `v2.67.0` 復原／重做的步驟、打字合併、上限與清空重做；`parseMemoNumber` |
| `tests/memo-markdown.test.ts`（`v2.68.0`、`v2.69.0`） | `editableItems` 輸出、清單項目與儲存格的讀寫、新增下一項、下一格；`insertMemoLink`、`linkOnPaste` |
| `tests/memo-markdown.test.ts` | 每個語法的輸出、折疊範圍與預設收合、巢狀清單、`1、` 中文頓號、XSS 案例（§5.2）、`toggleTaskAt` 只改目標行、清單延續；`v2.66.0` 分隔線、表格（加欄／加列、儲存格游標、Enter 延續、摘要）、項目上移／下移 |
| `tests/memos-sync.test.ts` | upsert／delete／樂觀鎖衝突、20KB 上限、連結 id 正規化（去重、最多 20）、未遷移 D1 的 `optionalTable` 行為、匯出入、反查 `memosForCashflow` |
| `tests/shared-memos.test.ts` | 共同帳本 memo 同步與編輯者名稱、editor 可寫、viewer 被拒、連結限同帳本、成員無法碰觸擁有者私人 memo、撤銷後清除快取、`mergeTaskToggles`、兩台裝置的自動合併與「保留兩份」 |
| `tests/feature-entries.test.ts` | 自動檢查兩個版本的入口 |
| `tests/e2e/ui-variants.e2e.mjs` | 兩個版本各開一次 memo、新增、勾選待辦、折疊標題；簡潔版首頁置頂卡片 |

---

## 9. 已確認事項

1. 簡潔版首頁顯示置頂 memo 卡片（全部置頂、上限 20 則，超過 2 則時左右滑動換頁，可在 memo 列表關閉）—— `v2.8.0`／`v2.75.0`（§6.5、`SDD_home_pinned_memo_carousel.md`）
2. memo 上限 500 篇、每篇 20,000 字元足夠。
3. memo 可連結到流水帳，用來記錄詳細內容（規格、保固、分期等）—— `v2.8.0`（§6.7）
