# SDD：開啟 App 的開場動畫（只定義播放機制，不定義動畫內容）

> **適用範圍**：僅限 `cloudflare-pwa/`（不動根目錄 GAS 專案）
> **基準版本**：`v2.75.0`（`DB_SCHEMA_VERSION = '0043'`）
> **版本號**：Pkg LS1 在 `v2.76.0` 實作
> **涵蓋主題**：
> 1. Pkg LS1：冷啟動時顯示一層開場畫面，播放動畫後淡出，接到主畫面、鎖定畫面或登入畫面
> 2. 「外觀與個人主題」新增「開場動畫」開關（§3.8）
> 3. 各 manifest 的 `background_color` 改成對應 App 圖示的主題底色，讓 Android 系統啟動畫面接近開場畫面（§4.4）
> **狀態**：規格待審；§8 的事項都已確認。**動畫的內容（畫面、角色、動作、配色、素材）刻意不在本文件定義**，由使用者另外決定；本文件只規定動畫要放在哪裡、什麼時候播、播多久、怎麼結束，以及動畫素材必須遵守的限制（§5）
> **前置閱讀**：
> - `web/index.html`（開頭的 `theme-init.js` 與 `#loadingBar`、`#authScreen`、`#lockScreen`）
> - `web/public/theme-init.js`（第一次繪製前套用淺色／深色、主題配色與 App 圖示）
> - `web/src/main.ts` 的 `bootstrap()`（`initCurrentEngine()` → `ctx.renderAll()` → 決定是否 `openLockScreen`）
> - `web/public/_headers`（CSP）、`vite.config.ts` 的 `sw-precache`
>
> **硬性約束**：不需要資料庫遷移、不加第三方套件、100% 離線可用、不能拖慢 App 可以操作的時間、經典版與簡潔版都適用

---

## 0. 背景

PWA 從主畫面點開時，系統會先顯示自己的啟動畫面：Android 由 manifest 的 `name`、圖示與 `background_color` 自動產生；iOS 需要 `apple-touch-startup-image`（本專案目前沒有設定，所以 iOS 先閃白或閃底色）。系統啟動畫面只能是靜態的。

系統畫面結束、網頁開始繪製之後，到 `bootstrap()` 開好 IndexedDB、畫完第一個分頁之前，目前使用者看到的是尚未填資料的版面。本 Pkg 在這段時間放一層「開場畫面」，播放一段動畫，App 準備好後淡出，讓開啟 App 的感覺接近原生 App。

## 1. 目標與不做的事

### 1.1 目標

- 每次**冷啟動**（App 被關閉、從多工畫面滑掉、被系統回收後再打開）都播放一次開場動畫。
- 從背景切回 App（App 沒有被關閉）**不**播放。
- 動畫最長不超過固定上限；App 準備好且動畫已達最短時間就結束，不讓使用者為了看動畫而等。
- 點一下開場畫面，或按 Enter／Space／Esc，可以立即跳過。
- 系統開啟「減少動態效果」時，不播放動畫，只做短暫淡出。
- 開場畫面出現後最多 `MAX_MS`（含淡出）就一定不再擋住操作；這個上限由 CSS 單獨保證，JS 載入很慢、失敗或 `bootstrap()` 卡住時也一樣（§3.4）。
- 結束後接到正確的畫面：主畫面、鎖定畫面或登入畫面，中間不閃爍。
- 提供一個固定的「動畫插槽」與素材規範（§5），之後換動畫內容只要改插槽，不用動播放機制。

### 1.2 不做的事

- **不定義動畫內容**：本期實作時，插槽內先放「App 圖示＋名稱，靜態置中」的佔位內容（§4.3），只用來驗證機制。正式動畫內容由使用者決定後另行提供。
- 不設定 iOS `apple-touch-startup-image`：需要配合動畫第一格的畫面才能做到無縫接軌，等動畫內容決定後再評估（§8 未決事項 3）。
- 不做「短時間內重開不重播」：使用者已選擇每次冷啟動都播（§2.2）。

## 2. 方案比較與決策

### 2.1 開場畫面放在哪裡

| 比較面向 | **方案 A：`index.html` 裡的靜態 HTML＋CSS（採用）** | 方案 B：等主程式（`main.ts`）載入後再用 JS 建立 |
| :--- | :--- | :--- |
| 出現時間 | 第一次繪製就出現，跟系統啟動畫面無縫接上 | 要等 JS 下載、解析、執行，中間會先看到空白版面 |
| JS 失敗時 | 靠 CSS 上限自己消失（§3.4） | 不會出現，也不會卡住 |
| CSP | `style-src 'unsafe-inline'` 允許 inline style；**不能用 inline script**（`script-src 'self'`） | 沒有限制 |

**結論**：採用方案 A。開場畫面的 HTML 與 CSS 直接寫在 `index.html`；結束的時間點由主程式通知。

### 2.2 什麼時候播

| 情況 | 播不播 | 原因 |
| :--- | :--- | :--- |
| 第一次打開 | 播 | 冷啟動 |
| 從多工畫面滑掉後再打開 | 播 | 冷啟動 |
| 被系統回收後再打開 | 播 | 冷啟動（使用者分不出來，但這是可接受的，使用者已選擇此行為） |
| 從背景切回（Home 鍵、切 App） | 不播 | 頁面沒有重新載入，開場畫面早已移除 |
| 從 bfcache 還原（`pageshow` 的 `persisted === true`） | 不播 | 同上，開場畫面已移除 |
| 使用者在 App 內重新整理、或更新版本後重新載入 | 播 | 冷啟動 |

開場畫面只存在於剛載入的頁面裡，結束後從 DOM 移除。所以「冷啟動才播」不需要另外記錄任何狀態。

## 3. 播放機制

### 3.1 時間參數（集中在 `web/src/ui/launchSplash.ts`）

```ts
/** 動畫至少播這麼久（毫秒），避免一閃即逝；App 比這更早準備好時，等到這個時間才開始淡出 */
export const LAUNCH_SPLASH_MIN_MS = 600;
/** 開場畫面最多擋住操作這麼久（毫秒）：到這個時間點一定已經淡出完畢、不再攔截點擊（含淡出時間） */
export const LAUNCH_SPLASH_MAX_MS = 1600;
/** 淡出時間（毫秒） */
export const LAUNCH_SPLASH_FADE_MS = 220;
/** 最晚開始淡出的時間點（毫秒）＝ MAX_MS − FADE_MS */
export const LAUNCH_SPLASH_LATEST_FADE_START_MS = LAUNCH_SPLASH_MAX_MS - LAUNCH_SPLASH_FADE_MS; // 1380
/** §3.4 CSS 上限動畫的名稱（§3.3 的 animationend 用來辨識） */
export const LAUNCH_SPLASH_CAP_ANIMATION = 'launch-splash-cap';
```

- 這些數字是**機制的上下限**，不是動畫的長度。動畫內容的實際長度由使用者決定，依正式動畫調整（§8 第 4 項）。
- 改數值時，§3.4 的 CSS 數值要一起改，兩邊要一致（測試會檢查，§7.1）。

**計時起點與兩個時間點（規格、版本說明、驗收一律用這個定義）**：

- **計時起點**：開場畫面第一次出現在畫面上。CSS 動畫的時間軸從這一刻開始；JS 端用 `performance.now()`（從頁面開始載入算起，一定不晚於開場畫面出現），所以 JS 判斷的時間點只會比 CSS 早，不會晚。
- **開始淡出**：最早在 `MIN_MS`，最晚在 `LATEST_FADE_START_MS`（1380ms）。
- **不再擋住操作**：淡出結束的那一刻，開場畫面 `visibility: hidden`、`pointer-events: none`。**最晚在 `MAX_MS`（1600ms）**，而且這個上限由 CSS 單獨保證（§3.4），不管 JS 有沒有載入、`bootstrap()` 有沒有卡住。

### 3.2 結束條件

開場畫面在下列**任一**條件成立時開始淡出：

1. **App 準備好**，而且已經過了 `MIN_MS`。
2. 已經到了 `LATEST_FADE_START_MS`（不管 App 有沒有準備好）。這一條由 CSS 執行（§3.4），JS 不需要另設計時器。
3. 使用者點一下開場畫面，或按 Enter／Space／Esc（§3.6）。
4. 需要使用者處理的系統提示出現（§3.5）。

「App 準備好」的定義：`bootstrap()` 執行完 `initCurrentEngine()`、第一次 `ctx.renderAll()`，以及冷啟動上鎖判斷（`openLockScreen` 或 `canSkipColdStartLock`）之後。也就是目前 `main.ts` 中

```ts
  if (!inviteParam && !resetParam && isAnyLockEnabled(ctx)) {
    ...
      openLockScreen(ctx, '');
    ...
  }
```

這段的**正後方**呼叫 `markLaunchReady()`。此時背後要顯示的畫面（主畫面或鎖定畫面）已經畫好，淡出時不會露出半成品。

登入畫面（`openAuthScreen`）是在 `bootstrap()` 後段依網路檢查結果開啟的，可能晚於 `MAX_MS`。開場畫面不需要等它：淡出後會先看到本機資料畫好的主畫面，登入畫面再照現有流程打開。

### 3.3 模組 `web/src/ui/launchSplash.ts`

```ts
/** 主程式在 App 準備好時呼叫（§3.2 條件 1） */
export function markLaunchReady(): void;
/** 立即開始淡出（§3.2 條件 3、4）；重複呼叫無害 */
export function dismissLaunchSplash(reason: 'skip' | 'prompt'): void;
/** bootstrap() 一開始呼叫：綁定跳過（§3.6）與清理監聽器（見下）；已超過 MAX_MS 時直接移除 */
export function initLaunchSplash(): void;
```

- 找不到 `#launchSplash`（已移除，或在測試環境）時，三個函式都直接返回。
- `initLaunchSplash()` 執行時若 `performance.now() >= MAX_MS`（JS 載入很慢，CSS 已經讓開場畫面消失），直接從 DOM 移除 `#launchSplash`、移除 `data-launching`，不綁任何監聽器。
- 淡出：加上 `.launch-splash--leaving`。這個 class 會**停用 §3.4 的 CSS 上限動畫**（`animation: none`）並改用 `opacity` 轉場 `FADE_MS`，同時 `pointer-events: none`。`transitionend`（只認 `event.target === #launchSplash` 且 `propertyName === 'opacity'`）或 `FADE_MS` 計時器到期時（取先到者）呼叫 `cleanupLaunchSplash()`。
- **清理函式 `cleanupLaunchSplash()`**（模組內部，可以重複呼叫，第二次起直接返回）：
  1. 從 DOM 移除整個 `#launchSplash`；
  2. `document.documentElement` 移除 `data-launching`；
  3. 清掉所有計時器（等待 `MIN_MS` 的計時器、`FADE_MS` 計時器、下面的備援計時器）；
  4. 解除所有監聽器：`#launchSplash` 的 `pointerdown`、`animationend`、`transitionend`，以及 `document` 捕獲階段的 `keydown`（§3.6）。
  - 例外：跳過時註冊的一次性 `click` 吞噬器（§3.6）**不由清理函式解除**，它在吃掉一次 `click` 或 500ms 後自己解除；否則淡出只要 220ms，清理後同一次點擊的 `click` 仍可能穿透。
- **CSS 上限結束時也要清理**：`bootstrap()` 卡在某個 `await` 時，App 不會呼叫 `markLaunchReady()`，也就不會有 JS 淡出與 `transitionend`。CSS 上限動畫結束後開場畫面雖然看不到、也不攔截滑鼠，但仍在 DOM 裡，§3.6 的鍵盤監聽器仍會攔截 Enter／Space／Esc，已聚焦的底層按鈕收不到操作。所以：
  - `initLaunchSplash()` 在 `#launchSplash` **本身**綁 `animationend`，只在 `event.target === #launchSplash` 且 `event.animationName === LAUNCH_SPLASH_CAP_ANIMATION`（`'launch-splash-cap'`）時呼叫 `cleanupLaunchSplash()`。插槽內的動畫結束事件會冒泡上來，靠這兩個條件排除，不能提早清理。
  - 備援：`initLaunchSplash()` 另設一個計時器，在 `MAX_MS + 500 - performance.now()` 毫秒後呼叫 `cleanupLaunchSplash()`。用於瀏覽器沒有執行或沒有送出 CSS 動畫事件的情況（例如頁面一開始就在背景）。`await` 卡住不影響計時器，計時器照樣會執行。多留 500ms 是因為 `performance.now()` 從頁面開始載入算起，比 CSS 時間軸早；開場畫面較晚畫出時，太緊的備援計時器會在淡出途中直接移除開場畫面。
  - 加上 `.launch-splash--leaving` 時 CSS 上限動畫被 `animation: none` 取消，只會觸發 `animationcancel`（不處理），不會誤觸發上面的 `animationend`。
- 計算「何時可以開始淡出」的邏輯抽成純函式，方便單元測試：
  ```ts
  /** 回傳還要等幾毫秒才能開始淡出；0 表示現在就可以；null 表示還沒準備好，交給 CSS 上限處理 */
  export function launchSplashDelay(now: number, readyAt: number | null, opts?: { min?: number; latest?: number }): number | null;
  ```
  - `readyAt === null`（還沒準備好）→ `null`
  - `readyAt !== null` → `max(0, min(LATEST_FADE_START_MS, max(MIN_MS, readyAt)) - now)`
- 移除 `#launchSplash` 的路徑（`initLaunchSplash()` 直接移除、§3.8 關閉時移除、淡出結束、CSS 上限結束）一律呼叫 `cleanupLaunchSplash()`，不另外寫一份移除邏輯。

### 3.4 CSS 上限（不依賴 JS）

開場畫面「最多擋住操作 `MAX_MS`」由 CSS 單獨保證。主程式載入很慢、回傳 404、或 `bootstrap()` 卡在某個 `await` 時，開場畫面都會照時間消失：

```css
.launch-splash {
  /* LATEST_FADE_START_MS 開始、FADE_MS 內淡出；結束時不再顯示也不攔截點擊 */
  animation: launch-splash-cap 220ms ease 1380ms forwards;
}
@keyframes launch-splash-cap {
  to { opacity: 0; visibility: hidden; pointer-events: none; }
}
.launch-splash--leaving {
  animation: none;
  opacity: 0;
  transition: opacity 220ms ease;
  pointer-events: none;
}
```

- `220ms`、`1380ms` 必須分別等於 `LAUNCH_SPLASH_FADE_MS`、`LAUNCH_SPLASH_LATEST_FADE_START_MS`；動畫名稱 `launch-splash-cap` 必須等於 `LAUNCH_SPLASH_CAP_ANIMATION`。
- 這個動畫只負責「看不到、不攔截滑鼠」；結束後的 DOM 移除與鍵盤監聽解除由 §3.3 的 `animationend` 清理負責。
- `animation-fill-mode` 只用 `forwards`（不用 `both`），延遲期間不影響 `opacity`，JS 加上 `.launch-splash--leaving` 時才能正常轉場。
- 取代先前的「4 秒保險機制」：CSS 上限就是保險機制，不再另外設定更長的時間。
- 已在 Chromium 以最小重現確認：不加任何 JS 時，1000ms 點擊被攔截；淡出開始後（約 1500ms）點擊已能到達底下的按鈕；1650ms 時 `visibility: hidden`。加上 `.launch-splash--leaving` 時，即使同時有 `body.app-concealed`（已排除 `#launchSplash`），也能從 `opacity: 1` 正常轉場到 0。

### 3.5 需要使用者處理的提示

`initCurrentEngine()` 可能停在需要使用者操作的提示（`DB_UPGRADE_BANNER_ID`、`DB_OPEN_BLOCKED_ID`、`DB_OPEN_ERROR_ID`，見 `concealAppWhileOverlayOpen`），此時不會走到 `markLaunchReady()`。

- 這些提示的 `z-index` 是 `10000`、`10001`，開場畫面用 `9500`（§4.2），提示本來就會蓋在開場畫面上面，使用者看得到也點得到。
- 另外在顯示這些提示的地方呼叫 `dismissLaunchSplash('prompt')`，讓開場畫面立即淡出。
- 更新提示 `#swUpdateBanner`（`z-index: 9000`）在開場畫面下面，開場結束後才看得到，這是可接受的。

### 3.6 跳過

**點擊**：

- 在 `#launchSplash` 上綁 `pointerdown`（不是 `click`，反應更快），呼叫 `dismissLaunchSplash('skip')`，並 `preventDefault()`。
- 淡出期間開場畫面是 `pointer-events: none`（§3.4），所以同一次點擊的 `click` 可能落到底下的元素。為了不穿透：跳過時在 `document` 的**捕獲階段**註冊一次性的 `click` 監聽器，呼叫 `preventDefault()` 與 `stopPropagation()` 吃掉這一次 `click`；500ms 內沒有 `click` 就自動解除。

**鍵盤**：

- 開場期間焦點在 `<body>`，綁在 `#launchSplash` 上的 `keydown` 收不到事件。改成在 `initLaunchSplash()` 時於 `document` 的**捕獲階段**註冊 `keydown`。
- 只處理 Enter、Space、Esc：呼叫 `dismissLaunchSplash('skip')`，並 `preventDefault()`、`stopPropagation()`，避免觸發底層的快捷鍵。其他按鍵不處理、照常傳遞。
- 事件目標在資料庫提示（`#dbUpgradeBanner`、`#dbOpenBlockedNotice`、`#dbOpenError`）裡時不攔截。
- 開場畫面移除時一併解除這個監聽器（由 §3.3 的 `cleanupLaunchSplash()` 統一處理，包含 CSS 上限自己結束的情況）。

**其他**：

- 跳過只是提早淡出，不會讓 App 更早準備好；如果背後還是半成品，使用者會看到半成品，這是使用者自己的選擇。

### 3.7 減少動態效果

- `@media (prefers-reduced-motion: reduce)` 時，插槽內的 CSS 動畫與轉場一律停用（`animation: none`、`transition: none`），開場畫面仍然存在，只做淡出。這條規則寫在 §4.2 的基本 CSS 裡，不依賴動畫內容自己處理。
- CSS 規則**停不了**動態圖片（APNG、動態 WebP、GIF）與 SVG SMIL（`<animate>` 等）。所以 §5 規定：
  - 動態圖片必須同時提供靜態版本，用 `<picture>` 在減少動態效果時改載靜態版：
    ```html
    <picture>
      <source media="(prefers-reduced-motion: reduce)" srcset="/launch/still.png" />
      <img src="/launch/anim.webp" alt="" />
    </picture>
    ```
  - 禁止使用 SVG SMIL；SVG 動畫一律用 CSS `@keyframes`，才會被上面的規則停住。

### 3.8 開關設定（「外觀與個人主題」）

- 在 `web/src/ui/themeStudioUi.ts` 的「外觀與個人主題」區塊加一個開關「開啟 App 時播放開場動畫」，樣式沿用現有的 `label.theme-switch`，預設**開啟**。
- 設定存在這台裝置的 `localStorage['finance_launch_splash']`：關閉時存 `'0'`，開啟時移除這個 key（比照 `finance_home_memos` 的寫法）。不需要同步到其他裝置。
- **在第一次繪製前生效**：`theme-init.js` 執行時 `<body>` 還沒解析，不能直接移除 `#launchSplash`。改成讀取設定，關閉時在 `<html>` 加上 `data-launch-splash="off"`；§4.2 的 inline CSS 加上
  ```css
  :root[data-launch-splash="off"] .launch-splash { display: none; }
  ```
  `initLaunchSplash()` 看到這個屬性時直接移除 `#launchSplash` 與 `data-launching`，不設計時器。
- 關閉時仍保留系統的啟動畫面（那是作業系統的，App 無法關掉）。
- 切換開關不需要重新載入；下次冷啟動才生效。開關旁加一行說明：「下次開啟 App 時生效」。
- 這個開關在既有的「外觀與個人主題」畫面裡，不是新功能入口，所以不新增 `featureEntries.ts` 項目；但要更新說明（§6）。

## 4. 畫面規格

### 4.1 HTML（`web/index.html`）

放在 `<body>` 的**最前面**（在 `#themeBgLayer` 之前），讓它是第一個被畫出來的元素：

```html
<div id="launchSplash" class="launch-splash" aria-hidden="true">
  <!-- 動畫插槽：只換這個 div 裡面的內容（§5）；播放機制與外框不要改 -->
  <div class="launch-splash-stage" id="launchSplashStage">
    …佔位內容（§4.3）…
  </div>
</div>
```

- `<body>` 裡**不新增任何 `<script>`**。同步的外部 script 會在快取未命中時擋住後面 HTML 的解析，開場畫面淡出後可能露出空白，關閉開場動畫也躲不掉。開場圖示改由既有的 `theme-init.js` 處理（§4.3）。

- `aria-hidden="true"`：開場畫面只是裝飾，螢幕閱讀器直接讀背後的畫面。
- `theme-init.js` 最後加一行 `root.setAttribute('data-launching', '')`，`launchSplash.ts` 移除開場畫面時一起移除。用途：開場期間需要暫停的其他動畫（例如寵物登場）可以用 `:root[data-launching]` 選擇器延後，不用改 JS。本期只加屬性，不強制其他元件使用。
- 鎖定畫面或登入畫面打開時，現有機制會把其他元素藏起來，開場畫面也會被藏掉，要兩處都排除：
  - `main.ts` 的 `concealAppWhileOverlayOpen()`：`keepVisible` 加入 `'launchSplash'`，避免被設成 `inert`（`inert` 會擋掉點擊跳過）。
  - `styles.css` 的 `body.app-concealed > :not(#authScreen):not(#lockScreen)…` 選擇器加上 `:not(#launchSplash)`。否則冷啟動需要 PIN 時，`openLockScreen` 一加上 `app-concealed`，開場畫面就立刻變成 `visibility: hidden`，直接露出鎖定畫面。
  - `body.app-backgrounded` 的選擇器**不要**排除開場畫面：App 進入背景時照樣全部隱藏（多工畫面截圖的隱私保護），開場畫面本身沒有財務資料，被藏起來也無妨。
  - 開場畫面是不透明的全螢幕底色，蓋在主畫面上時不會露出任何金額；淡出時背後若是鎖定畫面，主畫面已被 `app-concealed` 藏起，也不會閃出財務資料。

### 4.2 基本 CSS（寫在 `index.html` 的 inline `<style>`，不放 `styles.css`）

開場畫面必須在主 CSS 下載前就能顯示，所以基本樣式寫在 `<head>` 的 inline `<style>`（CSP 允許）。

```css
.launch-splash {
  position: fixed; inset: 0; z-index: 9500;
  display: flex; align-items: center; justify-content: center;
  background: var(--launch-bg, #F2F2F7);
  opacity: 1;
  /* §3.4 CSS 上限 */
  animation: launch-splash-cap 220ms ease 1380ms forwards;
}
@keyframes launch-splash-cap { to { opacity: 0; visibility: hidden; pointer-events: none; } }
.launch-splash--leaving { animation: none; opacity: 0; transition: opacity 220ms ease; pointer-events: none; }
.launch-splash-stage { position: relative; display: flex; flex-direction: column; align-items: center; }
@media (prefers-reduced-motion: reduce) {
  .launch-splash-stage, .launch-splash-stage * { animation: none !important; transition: none !important; }
}
```

**背景色 `--launch-bg`**：要跟系統啟動畫面的底色一致，才能無縫接上。

- 由 `theme-init.js` 依目前的主題配色（`data-theme-pack`）和淺色／深色設定 `--launch-bg`，直接沿用它已經有的 `colors` 表（`classic`、`pug`、`shiba`、`chen` 的 light／dark）。開場畫面的底色因此一定跟著主題配色與深淺色走。
- Android 系統啟動畫面的底色由 manifest 決定，處理方式見 §4.4。

### 4.3 佔位內容（本期實作）

正式動畫內容未定，本期先放下列**靜態**內容，只用來驗證播放機制：

- App 目前使用的圖示，96×96，圓角：`<img id="launchSplashIcon" alt="" width="96" height="96" />`。**HTML 裡不寫 `src`**，避免先載入、先畫出預設圖示（見下方「圖示的套用時機」）。
- 下方「金流嶼」文字，`font-size: 20px; font-weight: 700`。
- 不加任何動畫。

**圖示的套用時機**：`theme-init.js` 在 `<head>` 執行時 `<body>` 還沒解析（§3.8），拿不到 `<img>`，不能直接設 `src`。做法是由 `theme-init.js` 先註冊一次性的 `MutationObserver`，等圖示節點建立後再設定，**不新增任何網路請求或同步 script**：

1. `theme-init.js` 依已經算好的 `icon`（沿用 `icons` 對照表）決定路徑 `iconSrc = icons[icon].dir + '/icon-192.png'`（`classic` 時是 `/icons/icon-192.png`）。
2. 開場畫面沒有被 §3.8 關閉時，`theme-init.js` 對 `document.documentElement` 註冊 `MutationObserver`（`childList: true, subtree: true`）。callback 用 `document.getElementById('launchSplashIcon')` 找圖示節點，找到時：
   - **先**解除觀察（`disconnect()`）；
   - **再**用 `addEventListener('error', …, { once: true })` 綁好替代機制：載入失敗時把 `src` 換成 `/icons/icon-192.png`（已經是預設圖示時不再換，避免無限重試）；
   - **最後**設定 `img.src = iconSrc`。先綁事件再設 `src`，快取未命中時的 `error` 一定接得到，不必等 `launchSplash.ts` 載入。
3. 保險：`DOMContentLoaded` 時無論如何 `disconnect()`，避免頁面沒有 `#launchSplashIcon`（例如測試頁）時一直觀察。
4. 這段整個用 `try/catch` 包住，失敗時什麼都不做（開場畫面只是少了圖示，不影響播放與 CSS 上限）。

`MutationObserver` 的 callback 在解析器插入節點的那個工作結束時（microtask）執行，早於下一次繪製，所以圖示節點第一次被畫出來時已經有使用者選的 `src`。已在 Chromium 以最小重現確認：`<body>` 後面有一個延遲 1.5 秒的同步 script 時，`src` 在約 46ms 設定，第一個 `requestAnimationFrame` 讀到的已經是選的圖示；選的圖示回傳 404 時改顯示預設圖示；整個過程沒有額外的 script 請求。

結果：快取命中時，第一格就是使用者選的圖示，不會先閃出預設圖示；沒有快取時，改顯示預設圖示，而不是破圖；圖示載入快慢都不會擋住 HTML 解析與 App 初始化。

**非預設圖示的離線可用性**：`vite.config.ts` 的 `sw-precache` 刻意排除 `icons/app/`（v2.48.0：選了才下載），而一般資產的執行期快取（`CACHE_VERSION`）在 App 更新時會被清掉。所以不能假設非預設圖示一定離線可用。處理方式：

1. **持久快取**：`sw.js` 比照現有的 `handleOptionalGuardian`，把 `/icons/app/<id>/icon-192.png` 改由一個跨版本保留的快取（例如 `OPTIONAL_ICON_CACHE`，`activate` 時只刪舊的同前綴快取，與 `OPTIONAL_GUARDIAN_PREFIX` 相同做法）處理：有快取就用快取，沒有才連網並存起來。
2. **選圖示時先存好**：在「外觀與個人主題」選擇非預設 App 圖示時，主動 `fetch` 一次 `/icons/app/<id>/icon-192.png`，讓 SW 存進持久快取；`bootstrap()` 時若目前圖示不是預設、且有網路，也背景 `fetch` 一次（已快取時不會連網）。
3. **快取未命中時改用預設圖示**：由上方 `theme-init.js` 綁的 `error` 監聽器處理，換成已 precache 的 `/icons/icon-192.png`（用 `addEventListener` 綁定，不能用 inline `onerror`，CSP 不允許）。

佔位內容只能用 HTML、inline style 與上述圖檔；不能在 `<body>` 裡加 `<script>`。

> **實作補充（`theme.zip`）**：正式開場內容已改為依主題包（`data-theme-pack`：`classic`、`pug`、`shiba`、`chen`）切換，圖片仍維持不寫死 `src`，由 `theme-init.js` 一次性 `MutationObserver` 在每次 DOM 變動時綁定未處理的圖片（`data-splash-bound`），直到 `#launchSplash` 後方的元素（`#themeBgLayer`）出現才 `disconnect()`，避免 HTML 分段到達時漏設 `src`。

### 4.4 Android 系統啟動畫面的底色（manifest `background_color`）

目前 7 個 manifest 的 `background_color` 改成對應開場畫面 `launchPalettes` 的淺色／預設底色（兩邊必須一致，由 §7.1 #8 驗證）：

| manifest | 對應 App 圖示 | `background_color` |
| :--- | :--- | :--- |
| `manifest.webmanifest` | `classic` | `#F8F4E8` |
| `manifest-pug.webmanifest`、`manifest-pug-paint.webmanifest` | `pug`、`pug-paint` | `#F8EFE5` |
| `manifest-shiba.webmanifest`、`manifest-shiba-paint.webmanifest` | `shiba`、`shiba-paint` | `#FFF0F3` |
| `manifest-chen.webmanifest`、`manifest-chen-paint.webmanifest` | `chen`、`chen-paint` | `#080F17`（城頭夜景為深色底） |

**限制（要寫進說明，避免使用者以為是 bug）**：

- manifest 是靜態檔，只能放一個顏色，無法分淺色／深色。深色模式下，Android 系統啟動畫面仍是淺色，接著開場畫面是深色，會看到一次底色變化。
- Android 系統畫面跟的是**安裝時選的 App 圖示**對應的 manifest，不是目前的主題配色。之後改主題配色不會改變系統畫面；改 App 圖示也要重新加到主畫面才會換（這跟現在換圖示的行為相同）。
- 已安裝的 App 要等 Chrome 自動檢查 manifest 更新後才會換成新底色（通常是下次開啟後的一段時間內，不是立即）。
- iOS 不使用 `background_color`，不受影響（iOS 的部分見 §8 未決事項 3）。
- `theme_color` 不改。

## 5. 動畫插槽的規範（給日後的動畫內容）

**本節不規定動畫長什麼樣子**，只規定任何放進 `#launchSplashStage` 的動畫都必須遵守的限制，避免換動畫時破壞播放機制或開啟速度。全螢幕背景層（如 `chen` 主題的 `.chen-backdrop-wrap`）屬於例外，可置於 `#launchSplash` 內、`#launchSplashStage` 之外，以便鋪滿視窗且不干擾置中舞台排版；同樣須遵守本節的 CSP、體積、離線與減少動態效果規範。

| 項目 | 規範 |
| :--- | :--- |
| 技術 | HTML＋CSS（含 `@keyframes`）、inline SVG、圖片（WebP／APNG／SVG 檔）。**不能用 inline script 或 inline 事件屬性**（CSP）；需要 JS 控制的動畫要放進 `launchSplash.ts`，並且在 JS 失敗時仍有合理的靜態畫面。**禁止 SVG SMIL**（`<animate>`、`<animateTransform>`、`<set>` 等），SVG 動畫一律用 CSS |
| 長度 | 動畫一出現就要有畫面，重點在 `LAUNCH_SPLASH_LATEST_FADE_START_MS`（1380ms）前播完（之後一定開始淡出）；動畫可能在任何時間點被淡出（App 準備好、跳過），被中斷時不能看起來像壞掉 |
| 檔案大小 | 插槽用到的所有外部檔案合計建議 ≤ 100KB；inline SVG／CSS 建議 ≤ 15KB（會跟著 `index.html` 每次載入） |
| 離線 | 外部檔案必須放在 `web/public/` 下、且不在 `sw-precache` 的排除規則內（例如不能放在 `icons/app/`、`pet/<skin>/`），才會自動加入 precache；不能引用外部網址。依主題或圖示切換的素材比照 §4.3 的持久快取與預設替代做法 |
| 第一格 | 動畫的第一格必須在檔案還沒載完時也能顯示（例如 inline SVG 或純 CSS 圖形），不能先出現破圖或空白 |
| 主題 | 必須在淺色／深色、四種主題配色下都看得清楚；顏色請用 §4.2 的 `--launch-bg` 搭配主題變數，或在 `theme-init.js` 另外設定的 `--launch-*` 變數 |
| App 圖示 | 若動畫使用 App 圖示，必須依使用者選的圖示切換：比照 §4.3，HTML 不寫預設 `src`，由 `theme-init.js` 的 `MutationObserver` 設定並保留載入失敗時改用預設圖示的機制；不能為此在 `<body>` 加同步 script |
| 減少動態效果 | §3.7 已強制停用插槽內的 CSS 動畫；動畫內容必須確保「停在初始狀態」時仍是一張完整、好看的畫面（例如把最終狀態寫成預設樣式）。**動態圖片（APNG、動態 WebP、GIF）必須另外提供靜態版本**，用 `<picture>` 的 `media="(prefers-reduced-motion: reduce)"` 在減少動態效果時改載靜態版（§3.7）；靜態版同樣要放在 `web/public/` 並列入預快取 |
| 效能 | 只用 `transform`、`opacity`、`filter` 做動畫；不要動 `width`／`height`／`top`／`left` 等會觸發重排的屬性；不使用大型 `box-shadow`／`backdrop-filter` 動畫 |
| 無障礙 | 不能有閃爍頻率高於每秒 3 次的效果；不能有文字是唯一的資訊來源（開場畫面整個 `aria-hidden`） |

## 6. 修改檔案

| 檔案 | 修改 |
| :--- | :--- |
| `web/index.html` | `<head>` 加入 §4.2 inline `<style>`；`<body>` 最前面加入 §4.1 的 `#launchSplash`、§4.3 佔位內容（圖示 `<img>` 不寫 `src`）；`<body>` 不新增任何 `<script>` |
| `web/public/theme-init.js` | 設定 `--launch-bg`（沿用 `colors` 表，依主題配色與淺色／深色）；加上 `data-launching` 屬性；讀取 `finance_launch_splash`，關閉時加上 `data-launch-splash="off"`（§3.8）；註冊一次性 `MutationObserver`，等 `#launchSplashIcon` 出現後先綁 `error` 替代機制再設 `src`（§4.3） |
| `web/src/ui/themeStudioUi.ts` | 「外觀與個人主題」加入「開啟 App 時播放開場動畫」開關與「下次開啟 App 時生效」說明（§3.8）；選擇非預設 App 圖示時主動 `fetch` 一次 `/icons/app/<id>/icon-192.png`（§4.3） |
| `web/src/styles.css` | `body.app-concealed > …` 選擇器加上 `:not(#launchSplash)`；`body.app-backgrounded` 不變（§4.1） |
| `web/public/sw.js` | `/icons/app/<id>/icon-192.png` 改用跨版本保留的持久快取，比照 `handleOptionalGuardian`（§4.3） |
| `web/public/manifest*.webmanifest`（6 個非 classic 的） | `background_color` 改成 §4.4 的顏色 |
| `web/src/ui/launchSplash.ts`（新檔） | §3.1 常數與 `LAUNCH_SPLASH_CAP_ANIMATION`、§3.3 的 `initLaunchSplash`／`markLaunchReady`／`dismissLaunchSplash`／`launchSplashDelay`，以及內部的 `cleanupLaunchSplash`（含 `animationend` 與備援計時器） |
| `web/src/main.ts` | `bootstrap()` 開頭呼叫 `initLaunchSplash()`；冷啟動上鎖判斷之後呼叫 `markLaunchReady()`（§3.2）；`concealAppWhileOverlayOpen` 的 `keepVisible` 加入 `'launchSplash'`（§4.1）；目前圖示不是預設且有網路時，背景 `fetch` 一次該圖示（§4.3） |
| `web/src/ui/dbUpgradeUi.ts` | `showDbClosedByUpgradeBanner()`、`setDbOpenBlockedNotice(true)`、`promptDbOpenFailure()` 顯示提示時呼叫 `dismissLaunchSplash('prompt')`（§3.5） |
| `tests/launch-splash.test.ts`（新檔） | §7.1 |
| `tests/e2e/pwa-offline.e2e.mjs`、`tests/e2e/ui-variants.e2e.mjs` | §7.2：開頁後等開場畫面移除再操作；新增開場畫面的檢查 |
| `web/src/ui/helpGuideUi.ts` | 在外觀／個人主題相關段落補上：「開啟 App 時會播放開場動畫，點一下可以跳過；可在『外觀與個人主題』關閉。Android 開啟時最先出現的底色跟安裝時選的 App 圖示有關，深色模式下會先看到淺色再轉深色」 |
| 版本號（一起改） | `package.json` `version` → `2.76.0`；`web/src/version.ts` 的 `APP_VERSION` fallback → `'2.76.0'`；`VERSION_HIGHLIGHTS` 最前面新增一筆（§6.1）；`docs/DATABASE_SCHEMA.md` 標頭版本 → `v2.76.0`（`DB_SCHEMA_VERSION` 不變，仍是 `0043`） |

不需要修改：`worker/`、`migrations/`、`syncEngine.ts`、`localDb.ts`、`featureEntries.ts`（沒有新入口，也沒有設定項）、`vite.config.ts`（`web/public/` 下的新檔案會自動 precache；`icons/app/` 維持排除，改用 §4.3 的持久快取）。

### 6.1 版本說明文字（`VERSION_HIGHLIGHTS`）

動畫內容尚未決定，先用中性的描述；放入正式動畫時再改寫：

```
'v2.76.0：新增開啟 App 的開場畫面（Pkg LS1）。從主畫面打開 App、或把 App 滑掉後再打開時，會先顯示開場畫面，App 準備好後自動淡出，接到主畫面或鎖定畫面；開場畫面出現後最多 1.6 秒（含淡出）就一定讓開、不再擋住操作，點一下或按 Enter／空白鍵／Esc 可以立即跳過。從背景切回 App 時不會出現；系統開啟「減少動態效果」時只淡出、不播動畫；不想看可以在「外觀與個人主題」關閉。Android 開啟 App 時最先出現的底色改成跟 App 圖示的主題一致。經典版與簡潔版都適用。不需要資料庫遷移。',
```

## 7. 測試

### 7.1 單元測試（`tests/launch-splash.test.ts`）

`launchSplashDelay`（純函式）：

1. 還沒準備好（`readyAt = null`）→ `null`（交給 CSS 上限）。
2. `readyAt = 200`、`now = 200` → `MIN_MS - 200`（等到最短時間）。
3. `readyAt = 900`、`now = 900` → `0`（超過最短時間，立即開始淡出）。
4. `readyAt = 3000`（比 `LATEST_FADE_START_MS` 晚）、`now = 3000` → `0`。
5. `readyAt = 1000`、`now = 1000`，`opts.latest = 800` → `0`（不會晚於最晚開始淡出的時間點）。

常數一致性：

6. 讀取 `web/index.html` 原始碼，確認 inline `<style>` 裡 `launch-splash-cap` 動畫的延遲等於 `LAUNCH_SPLASH_LATEST_FADE_START_MS`、時間等於 `LAUNCH_SPLASH_FADE_MS`，`.launch-splash--leaving` 的 `transition` 時間等於 `LAUNCH_SPLASH_FADE_MS`，且 `.launch-splash--leaving` 有 `animation: none`；`@keyframes` 名稱等於 `LAUNCH_SPLASH_CAP_ANIMATION`。
7. `LAUNCH_SPLASH_MIN_MS < LAUNCH_SPLASH_LATEST_FADE_START_MS`，且 `LAUNCH_SPLASH_LATEST_FADE_START_MS + LAUNCH_SPLASH_FADE_MS === LAUNCH_SPLASH_MAX_MS`。
8. 每個 `manifest*.webmanifest` 的 `background_color` 等於 `theme-init.js` 的 `colors` 表裡、該 manifest 對應圖示所屬主題的 light 顏色（§4.4）。
9. `#launchSplash` 是 `<body>` 的第一個元素子節點，且有 `aria-hidden="true"`；`#launchSplashIcon` 沒有 `src` 屬性；`index.html` 的 `<script>` 與現在相同（`<head>` 的 `theme-init.js`、`<body>` 既有的 `/src/main.ts` 模組腳本），沒有新增會阻塞解析的同步腳本（不帶 `type="module"`、`defer`、`async` 的 `<script src>`）；`index.html` 裡沒有 inline `<script>` 與 inline 事件屬性（`on*=`）（CSP）。
12. 讀取 `web/public/theme-init.js`：有 `MutationObserver`，callback 內 `disconnect` 與 `addEventListener('error'` 都出現在設定 `src` 之前；替代圖示是 `/icons/icon-192.png`；有 `DOMContentLoaded` 時 `disconnect` 的保險。
10. 讀取 `web/src/styles.css`，`body.app-concealed > …` 選擇器含 `:not(#launchSplash)`，`body.app-backgrounded > …` 選擇器**不含**（§4.1）。
11. 插槽內容（`#launchSplashStage` 的 HTML）沒有 SVG SMIL 元素（`<animate`、`<animateTransform`、`<animateMotion`、`<set`）；每個 `<img>` 若指向 `.apng`／`.gif`／`.webp` 動態圖，必須包在有 `media="(prefers-reduced-motion: reduce)"` `<source>` 的 `<picture>` 裡（§3.7、§5）。

DOM 行為（淡出、移除、重複呼叫、找不到元素時不丟錯）：專案目前沒有 `happy-dom`／`jsdom`，**不要為此新增套件**，改由 §7.2 的 e2e 涵蓋。

### 7.2 e2e

**既有測試的調整**：開場畫面 `z-index: 9500` 會擋住點擊。`ui-variants.e2e.mjs` 與 `pwa-offline.e2e.mjs` 每次 `page.goto` 或 `page.reload` 之後，加一個共用的等待：

```js
await page.waitForFunction(() => !document.getElementById('launchSplash'), null, { timeout: 5000 });
```

不要用「在測試環境關掉開場畫面」的方式，否則 e2e 測不到開場畫面擋住操作的問題。

**新增檢查**（簡潔版與經典版各一次）：

1. 開頁後立刻檢查：`#launchSplash` 存在、在畫面最上層（`document.elementFromPoint(中心點)` 是開場畫面或其子元素）。
2. 開頁後 `MAX_MS + 200ms` 內 `#launchSplash` 被移除，且 `data-launching` 屬性被移除。
3. 點擊跳過：開頁後立刻 `page.mouse.click(中心點)`，300ms 內開始淡出（有 `.launch-splash--leaving` 或已移除），而且這一下沒有觸發底下元素：在中心點底下放一個測試用按鈕（或用剛好在中心的既有按鈕），記錄它的 `click` 次數，必須是 0。
4. 鍵盤跳過：開頁後立刻分別按 Enter、Space、Esc（各重新載入一次），300ms 內開始淡出；同時在 `document` 冒泡階段記錄 `keydown`，這三個鍵都不能傳到底層（記錄為 0）。按其他鍵（例如 `a`）不會跳過。
5. 從背景切回不重播：`page.evaluate` 觸發 `visibilitychange`（hidden → visible）與 `pageshow`（`persisted: true`），`#launchSplash` 仍然不存在。
6. 減少動態效果：`page.emulateMedia({ reducedMotion: 'reduce' })` 後重新載入，`#launchSplashStage` 內所有元素的 `getComputedStyle().animationName` 都是 `none`；且插槽內每個 `<img>` 的 `currentSrc` 都是靜態版本（不是動態圖），沒有 SVG SMIL 元素。開場畫面仍會在 `MAX_MS + 200ms` 內移除。
7. **需要 PIN 的冷啟動**：設定 PIN 後重新載入。開場畫面淡出前，`#launchSplash` 的 `visibility` 一直是 `visible`、`elementFromPoint(中心點)` 一直是開場畫面（不會被 `app-concealed` 提前藏掉）；移除後 `#lockScreen.open` 已存在，且主畫面元素（例如 `#tab-home`）的 `visibility` 是 `hidden`（不閃出財務資料）。
8. **仍在解鎖寬限期內的冷啟動**：設定 PIN、解鎖並操作後重新載入（`canSkipColdStartLock` 成立）。開場畫面正常淡出，接著直接是主畫面，沒有鎖定畫面。
9. **主程式延遲 3 秒**：用 `page.route` 讓主程式 JS 延遲 3 秒才回應，重新載入。從開場畫面出現算起 `MAX_MS`（＋100ms 容許）時，`#launchSplash` 的 `visibility === 'hidden'`，而且 `page.mouse.click` 底層的測試按鈕會收到 `click`（不再攔截點擊）；主程式載入後 `initLaunchSplash()` 直接移除開場畫面。
10. **主程式回傳 404**：同上，但主程式 JS 回傳 404；`MAX_MS`（＋100ms）時同樣不再攔截點擊。
11. 主題：分別在深色模式、`pug` 主題配色下載入，`#launchSplash` 的背景色等於 `theme-init.js` `colors` 表中對應的顏色。
12. **非預設圖示離線與首幀**：選 `pug` App 圖示後，用 `page.route` 讓 `/icons/app/pug/icon-192.png` 失敗（模擬尚未快取＋離線），切成離線後重新載入：佔位圖示的 `<img>` 最後 `naturalWidth > 0` 且 `currentSrc` 結尾是 `/icons/icon-192.png`（換成預設圖示）。另一個情境：先在線上選 `pug` 圖示（觸發持久快取），再切成離線重新載入，佔位圖示是 `pug` 的圖。快取命中時不能先閃出預設圖示：用 `page.addInitScript` 在 `document` 上掛 `MutationObserver`（`subtree`、`attributeFilter: ['src']`），記錄 `#launchSplashIcon` 每一次的 `src`，整個開場期間只能出現 `/icons/app/pug/icon-192.png`，不能出現 `/icons/icon-192.png`。
13. 開關：在「外觀與個人主題」關閉開場動畫，`localStorage['finance_launch_splash'] === '0'`；重新載入後第一次繪製就看不到開場畫面（`#launchSplash` 已移除，或 `getComputedStyle().display === 'none'`），且頁面可以立即點擊；再打開開關、重新載入，開場畫面恢復。
14. **JS 已初始化但 App 遲遲未就緒**：用 `page.addInitScript` 讓 `bootstrap()` 停在 `initLaunchSplash()` 之後的 `await`（例如包裝 `indexedDB.open`，回傳一個永遠不觸發 `success`／`error` 的 request），重新載入。在頁面上放一個測試用按鈕並 `focus()`，記錄它的 `click` 次數：
    - 從開場畫面出現算起 `MAX_MS + 200ms` 時：`#launchSplash` 已從 DOM 移除（`animationend` 清理，早於備援計時器），`data-launching` 已移除；
    - 按 Enter，測試按鈕的 `click` 次數變成 1；再按 Space，變成 2（鍵盤監聽已解除，不再攔截）；
    - 在 `document` 冒泡階段記錄 `keydown`，Enter、Esc 都收得到。
15. 插槽內的動畫結束不會提早清理：在 `#launchSplashStage` 裡放一個 100ms 就結束的測試動畫，重新載入後 300ms 時 `#launchSplash` 仍存在，鍵盤跳過仍有效。
16. **圖示資源很慢或失敗時不擋住主畫面**：用 `page.route` 讓 `/icons/app/pug/icon-192.png` 分別「延遲 3 秒才回應」與「直接失敗」，選 `pug` 圖示後重新載入，開場動畫**開啟**與**關閉**（§3.8）各跑一次：
    - 圖示回應前，主畫面 DOM 已建立（例如 `#tab-home` 已存在），`DOMContentLoaded` 已觸發；
    - App 初始化不必等圖示：開場動畫開啟時，`markLaunchReady()` 照常執行，開場畫面在 `MAX_MS + 200ms` 內移除；關閉時頁面可以立即點擊；
    - 只在開場動畫**開啟**時檢查圖示：開場畫面可能在圖示回應前就被移除，所以要用 `page.addInitScript` 在 `#launchSplashIcon` 出現時就保留它的參照，並記錄 `load`／`error` 事件與每次的 `src`，事後用保留的參照與紀錄判斷，不能事後再用 `getElementById` 查詢。延遲情境下最後載入的是 `pug` 的圖，失敗情境下最後載入的是預設圖示；
    - 開場動畫**關閉**時只驗證主畫面能正常操作，不要求開場圖示載入。

### 7.3 手動驗收（手機實機，至少 iOS Safari 與 Android Chrome 各一，都要「加到主畫面」後測）

| 項目 | 預期 |
| :--- | :--- |
| 從主畫面點開 | 系統啟動畫面後接開場畫面，沒有白閃（Android）；iOS 允許先有一次底色閃爍（§1.2） |
| 從多工畫面滑掉後再點開 | 再播一次 |
| 按 Home 鍵後切回 | 不播 |
| 有設定 PIN／Face ID | 淡出後直接是鎖定畫面；Face ID 提示不會被開場畫面蓋住 |
| 開場時點一下 | 立即淡出，沒有誤觸底下按鈕 |
| 飛航模式下點開 | 正常播放並結束 |
| 深色模式、四種主題配色、各種 App 圖示 | 開場畫面底色與圖示都正確 |
| Android 用 `pug` 圖示安裝後開啟（淺色模式、`pug` 主題配色） | 系統啟動畫面是 `#F8EFE5`，接開場畫面沒有底色變化（manifest 更新可能要等 Chrome 自動檢查後才生效） |
| 「外觀與個人主題」關閉開場動畫後重開 | 不出現開場畫面，只剩系統啟動畫面 |
| 系統開啟「減少動態效果」 | 不播動畫，只淡出 |
| 網路很慢的第一次安裝後開啟 | 開場畫面出現後 1.6 秒內一定淡出完畢，可以點到底下的按鈕 |
| 有設定 PIN 的冷啟動 | 開場畫面完整播放、淡出後才看到鎖定畫面，不會一開始就直接看到鎖定畫面，也不會閃出金額 |
| 選了非預設 App 圖示後，更新 App 版本，再用飛航模式冷啟動 | 開場畫面顯示選的圖示（持久快取）；若真的沒快取到，顯示預設圖示而不是破圖 |
| 接實體鍵盤（iPad／電腦）開啟 | Enter、空白鍵、Esc 都能跳過，不會同時觸發 App 內的快捷鍵 |

### 7.4 必跑指令（在 `cloudflare-pwa/` 下）

```bash
npm run typecheck
```

```bash
npm test
```

```bash
LANG=C.UTF-8 LC_ALL=C.UTF-8 npm run test:e2e:pwa
```

```bash
LANG=C.UTF-8 LC_ALL=C.UTF-8 npm run test:e2e:ui
```

## 8. 已確認事項

1. **開場動畫開關**：要做（已確認）。規格見 §3.8。
2. **Android 系統啟動畫面的底色跟著主題**：要做（已確認）。因 manifest 只能放一個顏色、且跟安裝時的 App 圖示綁定，做法是讓各圖示的 manifest 使用對應主題的淺色底色，限制見 §4.4。
3. **iOS 啟動圖（`apple-touch-startup-image`）**：本期不做，等動畫內容決定後再做（已確認）。iOS 不會自動產生啟動畫面；沒有設定時，從主畫面點開 App 會先閃一下白色或空白，再出現網頁。設定後，iOS 會在這段時間顯示我們提供的一張**靜態圖片**（不能動）。限制是每種 iPhone／iPad 螢幕尺寸與直橫方向都要各給一張圖（約 20～30 張），而且一樣不能分主題、只能用一套。動畫內容決定後，用動畫的第一格產生這組圖片，另開 Pkg；在那之前，iOS 開啟時仍會先閃一下底色（§1.2、§7.3）。
4. **`MIN_MS`／`MAX_MS` 的數值**：依正式動畫調整（已確認）。目前的 600ms／1600ms（最晚 1380ms 開始淡出）只給佔位內容用；放入正式動畫時，依動畫實際長度修改 §3.1，並同步 §3.4／§4.2 的 CSS 數值、§6.1 版本說明與 §7.3 驗收中的「1.6 秒」。
