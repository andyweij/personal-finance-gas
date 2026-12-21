# SDD：簡潔版首頁的置頂 Memo 可以左右滑動看全部

> **適用範圍**：僅限 `cloudflare-pwa/`（不動根目錄 GAS 專案）
> **基準版本**：`v2.74.0`（`DB_SCHEMA_VERSION = '0043'`）
> **版本號**：Pkg MM1 在 `v2.75.0` 實作
> **涵蓋主題**：Pkg MM1：首頁「📌 置頂 Memo」從「最多 2 則」改成「全部置頂都看得到」，用左右滑動換頁
> **狀態**：規格已定案，待實作。§7 的事項已依建議定案
> **前置閱讀**：
> - `docs/SDD_memos.md` §6.5（首頁置頂 Memo 的原始規格，本文件取代其中「最多 2 則」的規定）、§6.6（📋 一鍵複製）
> - `web/src/ui/memoWidgets.ts` 的 `renderHomeMemos()`（目前的實作）
>
> **硬性約束**：不需要資料庫遷移、不改同步與伺服器、不加第三方套件、100% 離線可用、不影響經典版

---

## 0. 背景與問題

目前 `renderHomeMemos()` 的做法：

```ts
const HOME_MAX = 2;
const pinned = liveMemos(memos).filter((m) => m.pinned).slice(0, HOME_MAX);
```

`liveMemos()` 依 `compareMemos` 排序：置頂在前，其餘依 `updatedAt` 新到舊。所以首頁只顯示「最近更新的 2 則置頂 Memo」。

問題：

1. 置頂第 3 則以上時，較久沒改的置頂 Memo 在首頁完全看不到，也沒有任何提示說「還有更多」，置頂失去意義。
2. 在首頁勾選某則的待辦會更新它的 `updatedAt`，那一則會排到最前面，另一則可能因此被擠出首頁。

## 1. 目標與不做的事

### 1.1 目標

- 首頁顯示**所有**置頂 Memo（上限見 §3.5）。
- 一次仍顯示 2 則（維持現在兩欄卡片的外觀與高度），超過 2 則時**左右滑動**換頁。
- 標題顯示置頂數量，並用頁碼圓點提示還有其他頁。
- 在任一頁勾選待辦、複製、開啟 Memo 之後，畫面**停在原本那一頁**，卡片不會突然跳動或換位置。
- 桌機（滑鼠）也能換頁：有左右箭頭按鈕，也可以用觸控板橫向捲動。

### 1.2 不做的事

- 不讓使用者自訂置頂 Memo 的順序（需要排序 UI 與同步 `sortOrder`，另開 Pkg）。
- 不改經典版：經典版沒有首頁，置頂 Memo 仍排在 Memo 列表最上方。
- 不改「在簡潔版首頁顯示置頂 Memo」開關（`localStorage['finance_home_memos']`）的行為。
- 不新增 `featureEntries.ts` 項目：這是既有「Memo 快速筆記」入口的強化，不是新功能入口。

## 2. 方案比較與決策

### 2.1 滑動的實作方式

| 比較面向 | **方案 A：原生橫向捲動＋CSS `scroll-snap`（採用）** | 方案 B：自己寫 pointer 手勢＋`transform` 位移 |
| :--- | :--- | :--- |
| 手感 | 系統原生慣性與回彈，iOS／Android 都自然 | 要自己調慣性、閾值，容易卡頓 |
| 與直向捲動的衝突 | 瀏覽器自動判斷方向 | 要自己判斷水平／垂直 |
| 與點擊、勾選的衝突 | 滑動時瀏覽器自動取消 click | 要自己擋掉「拖完放開」誤觸 click |
| 桌機 | 觸控板橫向捲動直接可用；另加箭頭按鈕 | 要另外處理滑鼠拖曳 |
| 程式量 | 少（CSS 為主，JS 只算目前頁碼） | 多 |

**結論**：採用方案 A。

### 2.2 置頂 Memo 在首頁的排序

| 比較面向 | 方案 A：維持 `updatedAt` 新到舊，每次重畫都重排 | **方案 B：維持 `updatedAt` 新到舊，但首頁顯示期間凍結順序（採用）** |
| :--- | :--- | :--- |
| 勾選第 2 頁的待辦 | 那一則跳到第 1 頁，使用者眼前的卡片被換掉 | 卡片留在原位 |
| 新置頂一則 | 排在最前面 | 排在最前面（新出現的 id 放最前） |
| 取消置頂、刪除 | 消失 | 消失，其他卡片往前補 |
| 何時恢復成最新順序 | — | 離開首頁再回來（切分頁）、或重新開啟 App |

**結論**：採用方案 B。細節見 §3.3。

## 3. 規格

### 3.1 顯示規則

| 置頂數量 N | 顯示 |
| :--- | :--- |
| 0（或首頁顯示開關關閉） | 整塊隱藏（`block.hidden = true`），與現在相同 |
| 1 | 單欄滿版卡片（現有 `.memo-grid.single`），沒有圓點與箭頭 |
| 2 | 兩欄卡片，沒有圓點與箭頭（與現在外觀完全相同） |
| ≥ 3 | 兩欄一頁的橫向輪播；顯示頁碼圓點；桌機顯示箭頭按鈕 |

- **頁數依實際渲染的卡片數（slot）計算**：`slots = min(N, 20) + (N > 20 ? 1 : 0)`（多出的 1 是 §3.5 的「還有 N 則」卡片），頁數 `= ceil(slots / 2)`。例：N = 5 → 3 頁；N = 20 → 10 頁；N = 21、25 → 11 頁（第 11 頁只有「還有 N 則」卡片）。
- 標題改成：`📌 置頂 Memo` 後面接數量，N ≥ 3 時顯示，例如「📌 置頂 Memo · 5」。數量一律是**置頂總數 N**（不是渲染張數），N ≤ 2 時不顯示數量。
- 右側「＋ 新增」「全部 Memo」兩個按鈕維持不變。
- 最後一頁只有 1 張時，該張只佔左半欄，右半欄留白（不要拉成滿版，否則滑動時卡片寬度會變，視覺不一致）。由 §3.4 的頁容器兩欄 Grid 自然達成。

### 3.2 版面（DOM 結構）

```html
<div class="home-memos" id="homeMemoBlock">
  <div class="section-heading">
    <span>📌 置頂 Memo<span class="home-memo-count"> · 5</span></span>
    <span class="home-memo-actions">
      <button type="button" class="link-btn" id="homeMemoAddBtn">＋ 新增</button>
      <button type="button" class="link-btn" id="homeMemoAllBtn">全部 Memo</button>
    </span>
  </div>

  <!-- N ≥ 3 時才加 carousel 相關 class 與屬性 -->
  <div class="memo-carousel-wrap">
    <button type="button" class="memo-carousel-arrow prev" id="homeMemoPrev" aria-label="上一頁置頂 Memo">‹</button>
    <div class="memo-carousel" id="homeMemoScroller"
         role="region" aria-roledescription="carousel" aria-label="置頂 Memo，共 5 則" tabindex="0">
      <!-- 每頁一個寬 100% 的頁容器，snap 點設在頁容器上；頁內兩欄 Grid -->
      <div class="memo-carousel-page" data-page="0">
        <div class="memo-card ..." data-memo-open="…" aria-label="第 1 則，共 5 則：採買">…</div>
        <div class="memo-card ..." data-memo-open="…" aria-label="第 2 則，共 5 則：…">…</div>
      </div>
      <div class="memo-carousel-page" data-page="1">…</div>
      <div class="memo-carousel-page" data-page="2">
        <div class="memo-card ..." data-memo-open="…">…</div>   <!-- 末頁單張自然靠左 -->
      </div>
      <!-- N > 20 時，最後一張是「更多」卡片（§3.5），沒有 data-memo-open -->
      <!-- <div class="memo-card memo-c-none memo-more-card" data-home-more="1" role="button" tabindex="0">還有 5 則置頂 Memo →</div> -->
    </div>
    <button type="button" class="memo-carousel-arrow next" id="homeMemoNext" aria-label="下一頁置頂 Memo">›</button>
  </div>
  <div class="memo-carousel-dots" id="homeMemoDots" aria-hidden="true">
    <span class="dot active"></span><span class="dot"></span><span class="dot"></span>
  </div>
</div>
```

- 卡片本身的內容（色條、標題、📋、前 3 行摘要、meta）**完全沿用**現在的 template，不要改。
- `bindCardClicks(block, ctx)` 綁在 `#homeMemoBlock` 上（事件委派），所以重畫卡片不需要重綁。
- 圓點只是視覺提示，設 `aria-hidden="true"`；螢幕閱讀器靠 `aria-label` 的「第 n 則，共 N 則」。

### 3.3 重畫時保留位置與順序（重要）

目前 `renderHomeMemos()` 每次都用 `block.innerHTML = …` 整塊重建，捲動容器被換掉，`scrollLeft` 會歸零。勾選一個待辦就觸發重畫，所以若照舊寫法，使用者在第 3 頁勾選後會被彈回第 1 頁。必須改成：

1. **模組層級狀態**（放在 `memoWidgets.ts`）：
   ```ts
   /** 首頁顯示期間凍結的「全部」置頂 memo id 順序（不截斷到 20，見下方說明） */
   let homeOrder: string[] = [];
   /** 目前頁面最左邊那張卡片：一則 memo，或「更多」卡片 */
   type HomeAnchor = { kind: 'memo'; id: string } | { kind: 'more' };
   let homeAnchor: HomeAnchor | null = null;
   /** 最後一次停下來的頁碼；anchor 找不到時的退路 */
   let homePage = 0;
   ```
2. **計算順序**（純函式，放 `shared/memo.ts`，方便單元測試）：
   ```ts
   /**
    * v2.75.0（Pkg MM1）: 首頁置頂 Memo 的完整顯示順序（不截斷）。
    * - previousOrder 裡還在置頂的 id 維持原本順序；
    * - 新出現的置頂 memo 依 compareMemos 排在最前面；
    * - 已取消置頂或刪除的移除。
    */
   export function orderHomePinnedMemos(memos: readonly Memo[] | undefined, previousOrder: readonly string[]): Memo[]
   ```
   - `previousOrder` 為空陣列時，結果等於 `liveMemos(memos).filter((m) => m.pinned)`（即今天的排序）。
   - **函式回傳完整順序，`homeOrder` 也存完整順序**；只在渲染時取前 `HOME_PINNED_MAX` 則。不可把截斷後的 20 筆存回 `homeOrder`：否則置頂 25 則時，第 21～25 則每次重畫都會被當成「新置頂」移到最前面，資料沒變順序卻一直變。
   - 渲染用的 slot 清單：
     ```ts
     type HomeSlot = { kind: 'memo'; memo: Memo } | { kind: 'more'; count: number };
     const ordered = orderHomePinnedMemos(memos, homeOrder);
     homeOrder = ordered.map((m) => m.id);
     const slots: HomeSlot[] = ordered.slice(0, HOME_PINNED_MAX).map((memo) => ({ kind: 'memo', memo }));
     if (ordered.length > HOME_PINNED_MAX) slots.push({ kind: 'more', count: ordered.length - HOME_PINNED_MAX });
     const pageCount = Math.ceil(slots.length / 2);
     ```
3. **何時清空 `homeOrder`**（恢復成最新的 `updatedAt` 排序、回到第 1 頁；`resetHomeMemoOrder()` 同時把 `homeOrder = []`、`homeAnchor = null`、`homePage = 0`）：
   - 使用者從其他分頁切回首頁時。實作：在 `homeTab.ts` 呼叫 `renderHomeMemos(ctx)` 的地方判斷「這次是不是剛進入首頁」，或提供 `resetHomeMemoOrder()` 給切換分頁的邏輯呼叫。切換分頁集中在 `web/src/main.ts` 的 `ctx.navigateToTab = (tab) => { … }`（簡潔版底部導覽列 `#simpleNav [data-simple-tab]` 也呼叫它），在 `target === 'home'` 且 `ctx.state.activeTab !== 'home'` 時呼叫 `resetHomeMemoOrder()`。
   - 切換使用者、登出（`ctx.engine` 換掉時）。可比照 `openMemoSheet` 用 engine 參照判斷：記住 `homeEngine`，不同時清空。
4. **保留捲動位置**：
   - 首次建立時建立 `#homeMemoScroller` 等元素；之後重畫**只替換頁容器與圓點**（`scroller.replaceChildren(...)`），不要換掉 scroller 本身。
   - N 從 ≤ 2 變成 ≥ 3（或反過來）時，可以整塊重建，此時回到第 1 頁即可。
   - 替換後決定要停的頁 `target`：
     1. `homeAnchor.kind === 'memo'` 且該 id 還在 `slots` 裡 → `target = floor(slotIndex / 2)`；
     2. `homeAnchor.kind === 'more'` 且 `slots` 最後一張還是「更多」卡片 → `target = floor((slots.length - 1) / 2)`；
     3. 其他（anchor 的 memo 已取消置頂、或「更多」卡片已消失）→ `target = homePage`；
     4. 最後 `target = clamp(target, 0, pageCount - 1)`。
   - 設定 `scroller.scrollTo({ left: target * scroller.clientWidth, behavior: 'instant' })`（不要有動畫），並更新 `homePage = target`、`homeAnchor = slots[target * 2]` 對應的 anchor。
   - 例：置頂 21 則、停在第 11 頁（只有「更多」卡片），此時另一台裝置同步進來但資料沒變 → 規則 2，仍停在第 11 頁；若取消置頂一則剩 20 則 → 「更多」卡片消失，規則 3 的 `homePage = 10` 被規則 4 夾到 9，即回到第 10 頁。
   - `homeAnchor`、`homePage` 在每次捲動停止時更新（見 §3.4）。

### 3.4 捲動、頁碼與箭頭

- **CSS**（加在 `styles.css` 的 `.memo-grid` 附近）：
  ```css
  .memo-carousel {
    display: flex;
    gap: 0;                           /* 頁與頁之間不留間距，第 k 頁剛好在 k × clientWidth */
    overflow-x: auto;
    overscroll-behavior-x: contain;   /* 滑到底不要觸發瀏覽器上一頁 */
    scroll-snap-type: x mandatory;
    scroll-behavior: smooth;
    scrollbar-width: none;
    -webkit-overflow-scrolling: touch;
  }
  .memo-carousel::-webkit-scrollbar { display: none; }
  .memo-carousel-page {
    flex: 0 0 100%;                   /* 每頁剛好一個容器寬 */
    min-width: 0;
    display: grid;
    grid-template-columns: 1fr 1fr;   /* 頁內兩欄，gap 10px 與 .memo-grid 一致；末頁單張自然靠左 */
    gap: 10px;
    align-items: stretch;
    scroll-snap-align: start;         /* snap 點設在頁容器上，不設在卡片上 */
    scroll-snap-stop: always;
  }
  @media (prefers-reduced-motion: reduce) { .memo-carousel { scroll-behavior: auto; } }
  ```
  - 為什麼不用「卡片直接排在 scroller 裡＋`grid-auto-columns: calc((100% - 10px) / 2)`」：卡片之間的 10px gap 會讓兩張卡的距離變成 `clientWidth + 10px`（容器 350px 時是 360px），第 k 頁不在 `k × clientWidth`；奇數張時末頁又少了右側空欄，瀏覽器捲不到最後一張的左緣（實測 3 則第 2 頁停在 180px、5 則第 3 頁停在 540px，預期是 350px、700px）。改用寬 100%、頁間無間距的頁容器後，第 k 頁的 `offsetLeft` 一定等於 `k × clientWidth`，末頁只有一張也撐滿 100% 寬，可以捲到。
  - 圓點：小圓點、目前頁用 `var(--primary)`，其他用 `var(--fill)`，置中、在卡片下方 6px。
  - 卡片寬度不可因 N 改變，最後一頁單張也維持半欄。
- **目前頁碼**：`page = clamp(Math.round(scroller.scrollLeft / scroller.clientWidth), 0, pageCount - 1)`。
  - 監聽 `scroll`（`{ passive: true }`），用 `requestAnimationFrame` 節流，更新圓點的 `active` 與箭頭的 `disabled`（第一頁停用 ‹、最後一頁停用 ›）。
  - 捲動停止時更新 `homePage = page`，`homeAnchor` 取該頁第一個 slot：`slots[page * 2]` 是 memo 就存 `{ kind: 'memo', id }`，是「更多」卡片就存 `{ kind: 'more' }`。**不要用 memo 陣列 `order[page * 2].id`**：第 11 頁只有「更多」卡片，memo 陣列在那個位置沒有元素（或是一則不在畫面上的第 21 則）。
  - 有 `scrollend` 事件的瀏覽器用 `scrollend` 判斷停止；沒有的（舊版 Safari）用 `scroll` 後 150ms 沒有新事件視為停止。
- **旋轉螢幕、視窗改變寬度**：`clientWidth` 變了，原本的 `scrollLeft` 不再對齊頁邊界。用 `ResizeObserver` 觀察 scroller，寬度改變時 `scrollTo({ left: homePage * clientWidth, behavior: 'instant' })`，頁碼不變。
- **箭頭按鈕**：
  - 只在 `@media (hover: hover) and (pointer: fine)`（桌機滑鼠）顯示；手機隱藏（`display: none`），手機靠滑動。
  - 點 ‹ / › 時 `scroller.scrollBy({ left: ∓scroller.clientWidth })`。
  - 箭頭放在卡片兩側外緣、垂直置中，半透明圓形，不能蓋住卡片上的 📋 按鈕與待辦勾選框。
- **鍵盤**：scroller `tabindex="0"`，焦點在 scroller 上時 ← / → 換頁（`scrollBy`）。焦點在卡片內部（勾選框、📋）時不攔截方向鍵。
- **點擊與滑動的衝突**：原生捲動會自動取消滑動中的 click，`bindCardClicks` 不需要修改。實作後務必在手機上確認：橫滑時不會誤開 Memo、不會誤勾待辦。
- **直向捲動**：不要在 scroller 上設 `touch-action: pan-x`，要讓使用者在卡片上直向滑動時仍能捲動整頁。

### 3.5 上限

- 新常數 `HOME_PINNED_MAX = 20`（取代 `HOME_MAX = 2`），避免置頂很多時首頁一次產生大量 DOM。
- 置頂超過 20 則時，最後面加一張「還有 N 則置頂 Memo →」的卡片（`class="memo-card memo-c-none memo-more-card"`、`data-home-more="1"`、`role="button" tabindex="0"`，**沒有** `data-memo-open`），點了或按 Enter／空白鍵等同「全部 Memo」按鈕。在 `renderHomeMemos` 綁定的 click 處理中與 `#homeMemoAllBtn` 一起判斷 `[data-home-more]`。
- 這張卡片佔一個 slot，參與頁數計算（§3.1）與定位（§3.3 的 `{ kind: 'more' }` anchor），但不算在標題的數量裡（標題顯示置頂總數 N）。
- e2e 計算 Memo 卡片數時用 `.memo-card[data-memo-open]`，不會算到這張。

### 3.6 其他互動維持不變

- 隱私遮罩（`ctx.state.masked`）：卡片照樣加 `memo-masked`、📋 隱藏，所有頁都一樣。
- 「僅檢視」成員：勾選框 `disabled`，與現在相同。
- 點卡片開啟 Memo、📋 複製、勾選待辦：都沿用 `bindCardClicks`。
- 從 Memo 頁關閉回到首頁時（`onClose` 觸發重畫）也要停在原頁，這是 §3.3 的一般情況，不需特別處理。

## 4. 修改檔案

| 檔案 | 修改 |
| :--- | :--- |
| `shared/memo.ts` | 新增 `orderHomePinnedMemos()`（回傳完整順序）、`buildHomeMemoSlots()`、`resolveHomeMemoPage()`（§3.3、§6.1） |
| `web/src/ui/memoWidgets.ts` | `HOME_MAX` → `HOME_PINNED_MAX = 20`；`renderHomeMemos()` 改用 `orderHomePinnedMemos`、輪播 DOM、保留位置、圓點、箭頭、鍵盤；新增 `resetHomeMemoOrder()` 並 export |
| `web/src/main.ts`（`ctx.navigateToTab`） | 切到首頁時呼叫 `resetHomeMemoOrder()` |
| `web/src/styles.css` | `.memo-carousel`、`.memo-carousel-wrap`、`.memo-carousel-arrow`、`.memo-carousel-dots`、`.home-memo-count` |
| `web/src/ui/helpGuideUi.ts` | Memo 說明中「按 📌 置頂的 Memo 會顯示在簡潔版首頁」後面補上「置頂超過 2 則時，在首頁左右滑動可以看到全部」 |
| `docs/SDD_memos.md` | §6.5「顯示最多 **2 則**」改成「顯示全部置頂（上限 20 則），超過 2 則時左右滑動換頁，詳見 `SDD_home_pinned_memo_carousel.md`」；§9 第 1 點同步修改 |
| `tests/memo-home-order.test.ts`（新檔） | §6.1 單元測試 |
| `tests/e2e/ui-variants.e2e.mjs` | §6.2 e2e |
| 版本號（一起改） | `package.json` `version` → `2.75.0`；`web/src/version.ts` 的 `APP_VERSION` fallback → `'2.75.0'`；`VERSION_HIGHLIGHTS` 最前面新增一筆（§5）；`docs/DATABASE_SCHEMA.md` 標頭版本 → `v2.75.0`（`DB_SCHEMA_VERSION` 不變，仍是 `0043`） |

不需要修改：`worker/`、`migrations/`、`syncEngine.ts`、`localDb.ts`、`featureEntries.ts`、`memoUi.ts`。

## 5. 版本說明文字（`VERSION_HIGHLIGHTS`）

```
'v2.75.0：簡潔版首頁的置頂 Memo 可以左右滑動看全部（Pkg MM1）。以前首頁只顯示最近更新的 2 則置頂 Memo，現在所有置頂的 Memo 都會出現（最多 20 則），一頁兩則，往左或往右滑換頁，下方圓點顯示目前在第幾頁，標題旁顯示置頂數量；電腦上可以按兩側的箭頭換頁。在第 2 頁以後勾選待辦或開啟 Memo，回來時會停在原本那一頁，卡片不會跳動。不需要資料庫遷移。',
```

## 6. 測試

### 6.1 單元測試（`tests/memo-home-order.test.ts`）

用 `shared/memo.ts` 的 `orderHomePinnedMemos`，自己建 `Memo` 物件（可參考 `tests/memos-sync.test.ts` 的建構方式）：

1. `previousOrder = []`：只回傳 `pinned` 且未刪除的，依 `updatedAt` 新到舊。
2. 未置頂、`deletedAt` 有值的 memo 不會出現。
3. `previousOrder = ['a','b','c']`，其中 `c` 的 `updatedAt` 變成最新：順序仍是 `a, b, c`。
4. 新置頂 `d`：結果是 `d, a, b, c`。
5. `b` 取消置頂：結果是 `a, c`。
6. `previousOrder` 裡有不存在的 id：忽略，不丟錯。
7. 25 則置頂：回傳全部 25 則（函式不截斷）。
8. **25 則置頂、資料不變、連續重畫**：模擬 `renderHomeMemos` 的流程，`order1 = orderHomePinnedMemos(memos, [])`，`order2 = orderHomePinnedMemos(memos, order1.map(id))`，`order3` 同理；三次的 id 與順序完全相同，且取前 20 筆的結果也完全相同（防止第 21～25 則被當成新置頂移到最前面）。

slot 與頁碼的計算也抽成純函式（建議放在 `shared/memo.ts`，例如 `buildHomeMemoSlots(ordered, max)` 與 `resolveHomeMemoPage(slots, anchor, lastPage)`），一起測：

9. 頁數：N = 20 → 10 頁；N = 21 → 11 頁（第 11 頁只有「更多」卡片，`count = 1`）；N = 25 → 11 頁（`count = 5`）；N = 3 → 2 頁；N = 5 → 3 頁。
10. anchor 是「更多」、資料不變重畫（N = 21）→ 第 11 頁（index 10）。
11. anchor 是「更多」、取消置頂一則剩 20 則、`lastPage = 10` → 第 10 頁（index 9）。
12. anchor 是 memo `x`，`x` 已取消置頂 → 退回 `lastPage`，超過最後一頁時夾到最後一頁。

### 6.2 e2e（`tests/e2e/ui-variants.e2e.mjs`，簡潔版 Memo 區段之後）

在現有「memo: pinned card on home」檢查之後新增（以 page.evaluate 直接呼叫 engine 建立 memo 亦可，參考檔案中其他用 snapshot 的寫法）：

1. 建立到共 5 則置頂 Memo，回首頁：
   - `#homeMemoBlock .memo-card[data-memo-open]` 有 5 張。
   - `#homeMemoDots .dot` 有 3 個，第 1 個是 `active`。
   - 標題含「· 5」。
2. 把 `#homeMemoScroller` 捲到第 2 頁（`scrollTo({ left: clientWidth })` 後等 400ms）：第 2 個圓點 `active`。
3. 在第 2 頁的卡片上勾選一個待辦（第 2 頁要有一則含 `- [ ]` 的 Memo），等重畫：
   - 該勾選框 `checked`；
   - `#homeMemoScroller.scrollLeft` 仍約等於 `clientWidth`（容許 ±2px）；
   - 第 2 頁兩張卡片的 `data-memo-open` 與勾選前相同（順序沒被打亂）。
4. 切到其他分頁再回首頁：`scrollLeft === 0`，且剛勾選的那則排在第 1 張（恢復 `updatedAt` 排序）。
5. **末頁位置**（容器寬度用實際的 `clientWidth`，容許 ±2px）：
   - 5 則：捲到第 3 頁後 `scrollLeft ≈ 2 × clientWidth`，第 3 頁那張卡片的 `getBoundingClientRect().left` 約等於 scroller 的左緣，右半欄留白；第 3 個圓點 `active`。
   - 取消置頂到剩 3 則：捲到第 2 頁後 `scrollLeft ≈ clientWidth`，第 2 頁單張卡片靠左。
6. **改變寬度（模擬旋轉螢幕）**：停在第 2 頁時 `page.setViewportSize` 改成橫向寬度，等 300ms：`scrollLeft ≈ 1 × 新的 clientWidth`，第 2 個圓點仍是 `active`；再改回直向一樣。
7. **超過 20 則**（用 `page.evaluate` 透過 engine 批次建立）：
   - 21 則：圓點 11 個、`.memo-card[data-memo-open]` 20 張、`[data-home-more]` 1 張、標題含「· 21」。捲到第 11 頁，觸發一次重畫（例如勾選後再取消一個不在畫面上的待辦、或呼叫同步）：仍停在第 11 頁。點「更多」卡片：切到 Memo 列表。
   - 回首頁捲到第 11 頁，取消置頂一則到剩 20 則：沒有 `[data-home-more]`、圓點 10 個、停在第 10 頁。
8. 取消置頂到剩 2 則：沒有 `#homeMemoDots`，與現有兩欄外觀相同。
9. 原有的首頁 Memo 檢查（勾選、📋、點標題開啟）全部要繼續通過。

### 6.3 手動驗收（手機實機，至少 iOS Safari 與 Android Chrome 各一）

| 項目 | 預期 |
| :--- | :--- |
| 5 則置頂，左右滑 | 一次滑一頁，停在頁的邊界，有原生慣性 |
| 在卡片上直向滑 | 整頁正常上下捲動 |
| 橫滑途中放開在卡片上 | 不會開啟 Memo、不會勾選待辦 |
| 滑到最後一頁再往左滑 | 不會觸發瀏覽器上一頁 |
| 第 3 頁勾選待辦 | 停在第 3 頁 |
| 停在第 2 頁時旋轉螢幕（直→橫→直） | 一直停在第 2 頁，卡片對齊頁邊界 |
| 置頂 3 則、5 則時滑到最後一頁 | 最後一張靠左、右半欄留白，能完整滑到 |
| 開啟第 2 頁的 Memo 再關閉 | 停在第 2 頁 |
| 開啟金額遮罩 | 所有頁的卡片都模糊、📋 隱藏 |
| 桌機 Chrome | 箭頭可換頁，第一頁 ‹ 停用、最後一頁 › 停用；觸控板橫滑可用 |
| 系統開啟「減少動態效果」 | 換頁沒有平滑動畫 |
| 深色模式、自訂桌布 | 圓點、箭頭看得清楚 |

### 6.4 必跑指令（在 `cloudflare-pwa/` 下）

```bash
npm run typecheck
```

```bash
npm test
```

```bash
LANG=C.UTF-8 LC_ALL=C.UTF-8 npm run test:e2e:ui
```

## 7. 已確認事項（依建議定案）

1. **一頁顯示 2 則，不露出下一頁的半張卡片**：維持整頁 2 則＋頁碼圓點，跟現在外觀一致。上線後若發現使用者不知道可以滑，再另開版本改成露出約 12%（本期不做）。
2. **不記住上次看到第幾頁**：每次進首頁、重開 App 都從第 1 頁開始，順序是最新更新的在前（§3.3）。不寫入 `localStorage`。
3. **不加自動輪播**：只有使用者自己滑動或按箭頭才換頁。
4. **本期不做自訂置頂順序**：未來若要做，可用既有的 `memos.sort_order` 欄位（已同步，目前未使用），把 `orderHomePinnedMemos` 改成先依 `sortOrder` 再依 `updatedAt`，不需要遷移。
