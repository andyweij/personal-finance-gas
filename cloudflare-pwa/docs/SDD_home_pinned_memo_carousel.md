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
| ≥ 3 | 兩欄一頁的橫向輪播，共 `ceil(N / 2)` 頁；顯示頁碼圓點；桌機顯示箭頭按鈕 |

- 標題改成：`📌 置頂 Memo` 後面接數量，N ≥ 3 時顯示，例如「📌 置頂 Memo · 5」。N ≤ 2 時不顯示數量。
- 右側「＋ 新增」「全部 Memo」兩個按鈕維持不變。
- 最後一頁只有 1 則時，該則只佔左半欄，右半欄留白（不要拉成滿版，否則滑動時卡片寬度會變，視覺不一致）。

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
    <div class="memo-grid memo-carousel" id="homeMemoScroller"
         role="region" aria-roledescription="carousel" aria-label="置頂 Memo，共 5 則" tabindex="0">
      <div class="memo-card ..." data-memo-open="…" aria-label="第 1 則，共 5 則：採買">…</div>
      …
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
   let homeOrder: string[] = [];        // 首頁顯示期間凍結的 memo id 順序
   let homeAnchorId: string | null = null; // 目前頁面最左邊那張卡片的 memo id
   ```
2. **計算順序**（純函式，放 `shared/memo.ts`，方便單元測試）：
   ```ts
   /**
    * v2.75.0（Pkg MM1）: 首頁置頂 Memo 的顯示順序。
    * - previousOrder 裡還在置頂的 id 維持原本順序；
    * - 新出現的置頂 memo 依 compareMemos 排在最前面；
    * - 已取消置頂或刪除的移除；
    * - 最多 max 則。
    */
   export function orderHomePinnedMemos(memos: readonly Memo[] | undefined, previousOrder: readonly string[], max: number): Memo[]
   ```
   `previousOrder` 為空陣列時，結果等於 `liveMemos(memos).filter((m) => m.pinned).slice(0, max)`（即今天的排序）。
3. **何時清空 `homeOrder`**（恢復成最新的 `updatedAt` 排序、回到第 1 頁）：
   - 使用者從其他分頁切回首頁時。實作：在 `homeTab.ts` 呼叫 `renderHomeMemos(ctx)` 的地方判斷「這次是不是剛進入首頁」，或提供 `resetHomeMemoOrder()` 給切換分頁的邏輯呼叫。切換分頁集中在 `web/src/main.ts` 的 `ctx.navigateToTab = (tab) => { … }`（簡潔版底部導覽列 `#simpleNav [data-simple-tab]` 也呼叫它），在 `target === 'home'` 且 `ctx.state.activeTab !== 'home'` 時呼叫 `resetHomeMemoOrder()`。
   - 切換使用者、登出（`ctx.engine` 換掉時）。可比照 `openMemoSheet` 用 engine 參照判斷：記住 `homeEngine`，不同時清空。
4. **保留捲動位置**：
   - 首次建立時建立 `#homeMemoScroller` 等元素；之後重畫**只替換卡片與圓點**（`scroller.replaceChildren(...)` 或 `scroller.innerHTML = cards`），不要換掉 scroller 本身。
   - N 從 ≤ 2 變成 ≥ 3（或反過來）時，可以整塊重建，此時回到第 1 頁即可。
   - 替換卡片前不需要讀 `scrollLeft`；替換後依 `homeAnchorId` 找到卡片，算出它所在的頁 `floor(index / 2)`，設定 `scroller.scrollLeft = page * scroller.clientWidth`（用 `scrollTo({ left, behavior: 'instant' })`，不要有動畫）。找不到 anchor（已取消置頂）時，停在原本的頁碼，若超過最後一頁就停在最後一頁。
   - `homeAnchorId` 在每次捲動停止時更新（見 §3.4）。

### 3.4 捲動、頁碼與箭頭

- **CSS**（加在 `styles.css` 的 `.memo-grid` 附近）：
  ```css
  .memo-carousel {
    display: grid;
    grid-auto-flow: column;
    grid-auto-columns: calc((100% - 10px) / 2); /* 一頁兩欄，gap 10px 與 .memo-grid 一致 */
    grid-template-columns: none;
    overflow-x: auto;
    overscroll-behavior-x: contain;   /* 滑到底不要觸發瀏覽器上一頁 */
    scroll-snap-type: x mandatory;
    scroll-behavior: smooth;
    scrollbar-width: none;
    -webkit-overflow-scrolling: touch;
  }
  .memo-carousel::-webkit-scrollbar { display: none; }
  .memo-carousel > .memo-card:nth-child(odd) { scroll-snap-align: start; scroll-snap-stop: always; }
  @media (prefers-reduced-motion: reduce) { .memo-carousel { scroll-behavior: auto; } }
  ```
  - 只在奇數張（每頁第一張）設 snap 點，一次滑一頁。
  - 圓點：小圓點、目前頁用 `var(--primary)`，其他用 `var(--fill)`，置中、在卡片下方 6px。
  - 卡片寬度不可因 N 改變，最後一頁單張也維持半欄。
- **目前頁碼**：`page = Math.round(scroller.scrollLeft / scroller.clientWidth)`。
  - 監聽 `scroll`（`{ passive: true }`），用 `requestAnimationFrame` 節流，更新圓點的 `active` 與箭頭的 `disabled`（第一頁停用 ‹、最後一頁停用 ›）。
  - 有 `scrollend` 事件的瀏覽器在 `scrollend` 更新 `homeAnchorId = order[page * 2].id`；沒有的（舊版 Safari）用 `scroll` 後 150ms 沒有新事件視為停止。
- **箭頭按鈕**：
  - 只在 `@media (hover: hover) and (pointer: fine)`（桌機滑鼠）顯示；手機隱藏（`display: none`），手機靠滑動。
  - 點 ‹ / › 時 `scroller.scrollBy({ left: ∓scroller.clientWidth })`。
  - 箭頭放在卡片兩側外緣、垂直置中，半透明圓形，不能蓋住卡片上的 📋 按鈕與待辦勾選框。
- **鍵盤**：scroller `tabindex="0"`，焦點在 scroller 上時 ← / → 換頁（`scrollBy`）。焦點在卡片內部（勾選框、📋）時不攔截方向鍵。
- **點擊與滑動的衝突**：原生捲動會自動取消滑動中的 click，`bindCardClicks` 不需要修改。實作後務必在手機上確認：橫滑時不會誤開 Memo、不會誤勾待辦。
- **直向捲動**：不要在 scroller 上設 `touch-action: pan-x`，要讓使用者在卡片上直向滑動時仍能捲動整頁。

### 3.5 上限

- 新常數 `HOME_PINNED_MAX = 20`（取代 `HOME_MAX = 2`），避免置頂很多時首頁一次產生大量 DOM。
- 置頂超過 20 則時，最後面加一張「還有 N 則置頂 Memo →」的卡片（樣式同 `.memo-card`，`memo-c-none`），點了等同「全部 Memo」按鈕。這張卡片不算在標題的數量裡（標題顯示真實總數）。

### 3.6 其他互動維持不變

- 隱私遮罩（`ctx.state.masked`）：卡片照樣加 `memo-masked`、📋 隱藏，所有頁都一樣。
- 「僅檢視」成員：勾選框 `disabled`，與現在相同。
- 點卡片開啟 Memo、📋 複製、勾選待辦：都沿用 `bindCardClicks`。
- 從 Memo 頁關閉回到首頁時（`onClose` 觸發重畫）也要停在原頁，這是 §3.3 的一般情況，不需特別處理。

## 4. 修改檔案

| 檔案 | 修改 |
| :--- | :--- |
| `shared/memo.ts` | 新增 `orderHomePinnedMemos()`（§3.3） |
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
7. 25 則置頂、`max = 20`：回傳 20 則。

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
5. 取消置頂到剩 2 則：沒有 `#homeMemoDots`，與現有兩欄外觀相同。
6. 原有的首頁 Memo 檢查（勾選、📋、點標題開啟）全部要繼續通過。

### 6.3 手動驗收（手機實機，至少 iOS Safari 與 Android Chrome 各一）

| 項目 | 預期 |
| :--- | :--- |
| 5 則置頂，左右滑 | 一次滑一頁，停在頁的邊界，有原生慣性 |
| 在卡片上直向滑 | 整頁正常上下捲動 |
| 橫滑途中放開在卡片上 | 不會開啟 Memo、不會勾選待辦 |
| 滑到最後一頁再往左滑 | 不會觸發瀏覽器上一頁 |
| 第 3 頁勾選待辦 | 停在第 3 頁 |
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
