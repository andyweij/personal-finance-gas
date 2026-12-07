# SDD：金流嶼個人化主題與 LINE 風下排貼圖系統（`v2.45.0` ～ `v2.46.0`）

> **適用範圍**：僅限 `cloudflare-pwa/`（不動根目錄 GAS 專案）
> **基準版本**：`v2.43.1`（`DB_SCHEMA_VERSION = '0036'`；`v2.44.0` 預留給台股即時報價 GAS 轉接 PR）
> **核心目標**：讓使用者像 LINE 主題一樣自訂「整體色票與背景紋理」、「離線鎖屏守護造型與密碼點」、「下排導覽列角色貼圖 Icon」，並可進一步從手機相簿自選鎖屏／背景桌布與自訂上傳下排貼圖。

---

## 1. 範圍切分建議（兩階段交付）

為兼顧「快速上線體驗」與「相簿自訂素材的效能／容錯品質」，建議將本需求拆分為兩個獨立且可分別發版的階段：

| 階段 | 目標版本 | 範圍摘要 | 資料庫遷移 | 預期複雜度 |
| --- | --- | --- | --- | --- |
| **Phase 1（必做核心）** | `v2.45.0` | **內建 4 套完整主題包**（經典、小平安・暖奶咖、栗栗・櫻柴日和、陳平安・劍來水墨）＋ **鎖屏造型與密碼點** ＋ **下排雙狀態貼圖 Icon（支援經典／簡潔雙導覽列）** ＋ **貼圖包獨立混搭** | **無**（`+0` D1 查詢） | 中 |
| **Phase 2（進階自訂）** | `v2.46.0` | **手機相簿自選鎖屏／背景桌布**（遮罩與模糊滑桿、毛玻璃對比自動保護）＋ **自訂上傳下排各分頁貼圖 Icon**（透明去背保留、單格／全部重設、本機 JSON 匯出匯入） | **無**（純本機、獨立外觀 IndexedDB `finance-appearance`，不動帳本資料庫） | 中 |

> **審核決策點**：
> 1. **交付節奏**：先上 Phase 1（`v2.45.0`）或 Phase 1 ＋ Phase 2 一次實作？
> 2. **鎖屏頭像素材**：陳平安鎖屏頭像採用去背圓章版 `web/public/pet/chen/lock-avatar.webp` 搭配雙飛劍動畫；小平安／栗栗鎖屏頭像採向量 SVG 或沿用既有 `web/public/pet/` WebP 夥伴圖檔？

---

## 2. 硬性架構準則（不變量）

1. **零雲端成本與零資料庫遷移**：
   - 與既有的淺／深色設定（`web/src/ui/themeLogic.ts`）、夥伴設定（`web/src/ui/petLogic.ts`）與介面版本（`web/src/ui/uiVariant.ts`）完全一致，主題包、貼圖混搭、桌布與自訂貼圖**皆為「單機個人外觀設定」**。
   - 輕量文字設定存於 `localStorage`（支援首繪前同步套用，零閃爍）；自訂圖片 `Blob` 存於**獨立的外觀專用 IndexedDB 資料庫 `finance-appearance`**（`web/src/ui/themeMedia.ts` 自行管理，**不使用** `web/src/db/localDb.ts` 的帳本資料庫），**完全不寫入 D1、不需要 R2、不影響既有同步協議**。
   - **為何不放進帳本 `kv` store**：帳本資料庫依使用者分庫（`LocalFinanceDB.dbNameForUser()` → `personal-finance-pwa-db:<userId>`），且登出時 `SyncEngine.wipeLocalData()` 會 `deleteDatabase()` 整庫刪除；而外觀設定存在全裝置共用的 `localStorage`。兩者生命週期不一致，會造成「登出或切換帳號後設定仍標示有自訂桌布／貼圖，但 `Blob` 已消失」的狀態錯亂，也會讓外觀素材與財務快照混在同一個清除流程中。
   - **生命週期約定**：外觀設定與素材屬「裝置層級」，與 `finance_theme`、`finance_pnl_scheme` 相同，**登出與切換帳號皆保留**；僅在使用者於外觀設定頁按「清除自訂桌布／貼圖」或「全部還原預設」時刪除。（若日後需要「登出一併清除外觀」，於登出流程額外呼叫 `themeMedia.clearAll()` 即可，不影響帳本刪除邏輯。）
2. **CSP 完全合規**：
   - 既有 `web/public/_headers` 已允許 `img-src 'self' data: blob:;`、`style-src 'self' 'unsafe-inline';`、`script-src 'self';`。
   - 首繪前防閃爍邏輯仍放在獨立腳本 `web/public/theme-init.js`，不加入任何 inline `<script>`。
3. **與既有語意配色正交（互不覆蓋）**：
   - **淺／深色模式**（`data-theme="light" | "dark"` 或系統 `prefers-color-scheme`）
   - **台股／美股漲跌配色**（`data-pnl-scheme="intl" | "tw" | "tw_stocks"`，另同步 `.pnl-scheme-*` class）
   - **個人主題包**（新增 `data-theme-pack="classic" | "pug" | "shiba" | "chen"`）
   - 三者獨立正交：主題包只覆寫背景、表面、邊框、文字、主色（`--bg`、`--surface`、`--surface-alt`、`--border`、`--text`、`--text-secondary`、`--primary`、`--primary-soft`、`--glass`、`--lock-glass`），**絕不覆寫** `--pos` / `--neg` / `--stock-pos` / `--stock-neg` / `--danger`，確保財報與持股紅綠語意 100% 準確。
4. **雙導覽列版本完全對齊（Classic & Simple UI Parity）**：
   - 經典版 `#bottomNav`（5 格：`log`、`overview`、`assets`、`stocks`、`tools`）與簡潔版 `#simpleNav`（5 格：`home`、`log`、`add` 中央大按鈕、`stocks`、`assets`）皆使用同一套貼圖解析器，且不得破壞既有的「按住左右滑動高亮膠囊」（`web/src/ui/tabBarScrub.ts`）手勢與點擊熱區。
5. **按需載入靜態資源（零浪費流量）**：
   - 沿用 `v2.38.0` 夥伴資源策略：陳平安鎖屏頭像圖檔（`web/public/pet/chen/lock-avatar.webp`，約 `13 KB`）僅在使用者選擇「陳平安」主題包時才載入，未選用者不會多下載任何圖檔。
   - 內建下排貼圖採輕量 inline SVG（每組 8 顆總計 `< 3.5 KB`），設定面板透過 `deferredUi.ts` 按需載入，不膨脹首屏 JS。
6. **離線優先與降級容錯**：
   - 離線開啟鎖屏時，內建主題與 IndexedDB 自訂桌布／貼圖皆可正常顯示；若瀏覽器清除 IndexedDB 或 `Blob` 損壞，自動靜默退回目前主題包的內建背景／貼圖，絕不出現破圖或阻擋 PIN／Face ID 解鎖。

---

## 3. 系統架構與資料流

```mermaid
flowchart LR
    subgraph Storage["本機儲存層（零 D1／零 R2）"]
      LS["localStorage<br/>finance_theme (light/dark/system)<br/>finance_theme_pack (classic/pug/shiba/chen)<br/>finance_sticker_pack (follow/classic/pug/shiba/chen)<br/>finance_wallpaper_cfg (JSON: mode/dim/blur)"]
      IDB["IndexedDB finance-appearance（獨立庫，登出不清除）<br/>store: media<br/>theme_wallpaper_lock (Blob)<br/>theme_wallpaper_app (Blob)<br/>theme_custom_sticker_&lt;slotKey&gt; (Blob)"]
    end

    subgraph Boot["啟動與套用流程"]
      Init["web/public/theme-init.js<br/>首繪前同步套用 data-theme & data-theme-pack"]
      Engine["web/src/ui/themePackLogic.ts<br/>applyThemePack / applyWallpaper / applyNavStickers"]
    end

    subgraph Surfaces["受影響畫面"]
      Lock["#lockScreen<br/>守護角色頭像＋飛劍動畫＋造型密碼點＋桌布"]
      Nav["#bottomNav & #simpleNav<br/>8 個貼圖槽位（分頁雙狀態＋中央記一筆單狀態）"]
      AppBg["App 背景層 (#themeBgLayer)<br/>主題漸層紋理或自訂相簿桌布＋毛玻璃卡片"]
      Studio["設定 → 外觀與個人主題<br/>預覽卡片、主題切換、貼圖混搭、桌布／貼圖上傳"]
    end

    LS --> Init --> Engine
    IDB --> Engine
    Studio --> LS
    Studio --> IDB
    Engine --> Lock
    Engine --> Nav
    Engine --> AppBg
```

---

## 4. Phase 1 詳細設計（`v2.45.0`：內建 4 套完整主題包＋下排貼圖）

### 4.1 內建 4 套主題包規格

| Pack ID | 名稱 | 淺色／深色主色 | 鎖屏守護造型 | 密碼點造型 | 下排貼圖主題 |
| --- | --- | --- | --- | --- | --- |
| `classic` | 🌊 金流嶼經典 | `#4E8FE6` / `#5DA0F2` | 預設安全盾鎖徽章 | 經典圓點 | 預設極簡線條 Icon |
| `pug` | 🐾 小平安・暖奶咖 | `#C87A41` / `#E89B61` | 巴哥「小平安」頭像（輸錯時委屈垂嘴） | 肉球印（`paw`） | 狗窩、帳本、肉球＋、飼料碗、存錢筒、餅圖、工具袋（＋明細用骨頭清單） |
| `shiba` | 🌸 栗栗・櫻柴日和 | `#E05A7A` / `#F47B98` | 櫻柴「栗栗」頭像（輸錯時皺眉） | 櫻花瓣（`sakura`） | 鳥居、繪馬、櫻花＋、達摩、御守、和扇、束口袋（＋明細用籤詩） |
| `chen` | ⚔️ 陳平安・劍來水墨 | `#1F6E5C` / `#5CC8AC` | **陳平安圓章頭像（`web/public/pet/chen/lock-avatar.webp`）＋「初一、十五」雙飛劍懸浮護陣 SVG 動畫**（輸錯時飛劍與劍氣環轉警戒紅） | 方孔銅錢（`coin`） | 泥瓶巷草堂、竹簡、養劍葫＋飛劍、銅錢、錦囊、水墨山水、符籙（＋明細用卷軸） |

### 4.2 CSS Token 分層設計（`web/src/styles.css`）

- 在 `:root` 既有的淺／深色定義下方，新增 3 組非經典主題包的覆寫區塊（`classic` 即預設 `:root`，零額外規則）：
  - `:root[data-theme-pack="pug"]`（淺色）與 `@media (prefers-color-scheme: dark) { :root[data-theme-pack="pug"]:not([data-theme="light"]) { ... } }` ＋ `:root[data-theme-pack="pug"][data-theme="dark"]`
  - `shiba`、`chen` 同理。
- 新增 3 個主題專用背景紋理變數（`--theme-bg-gradient`、`--theme-bg-pattern`、`--theme-bg-pattern-size`）與固定底層 `<div id="themeBgLayer" class="theme-bg-layer" aria-hidden="true"></div>`，確保 iOS Safari 捲動彈性區域（rubber-banding）與固定背景皆無破版或掉幀。
- **選擇器權重與順序**：主題包淺色區塊 `:root[data-theme-pack="x"]`（0,2,0）與既有 `:root[data-theme="dark"]`（0,2,0）同權重，因此**每個非經典主題包必須同時提供淺色、系統深色、強制深色三個區塊**，且三個區塊覆寫的 token 清單完全一致，否則強制深色時會被主題包淺色值蓋掉（由 `tests/theme-pack.test.ts` 解析 CSS 驗證）。
- **反閃爍啟動**（`web/public/theme-init.js`）：
  - **順序修正**：現行腳本在 `theme` 為 `system`（預設值）時會在第 13 行直接 `return`。擴充時必須**先**讀取 `finance_theme_pack` 並 `setAttribute('data-theme-pack', pack)`，**再**處理 `data-theme`，否則預設「跟隨系統」的使用者首繪會閃一下經典色。
  - **`theme-color` 雙 meta**：`index.html` 有兩個帶 `media` 的 `<meta name="theme-color">`（淺／深各一）。依 `THEME_PACK_BAR_COLORS[pack] = { light, dark }`：
    - `system`：**兩個 meta 分別寫入 `light` 與 `dark` 值**，保留 `media` 屬性，讓系統切換深淺時仍即時正確（不可只算一個 effectiveMode 顏色）；
    - `light` / `dark`：兩個 meta 都寫入同一個值（與現行行為一致）。
  - **`themeLogic.ts` 一併改造**：`main.ts` 啟動與 `storage` 事件會呼叫 `applyTheme()`（`web/src/ui/themeLogic.ts`），它目前把 meta 重設為固定的 `#F2F2F7` / `#000000`，會蓋掉主題包色。改為 `applyTheme(doc, theme, pack)`，由 `themePackLogic.ts` 提供的 `barColorsFor(pack)` 決定顏色；切換主題包或深淺模式時皆呼叫同一函式。`THEME_BAR_COLORS` 保留為 `classic` 的值，`tests/theme.test.ts` 同步擴充。

### 4.3 鎖屏改造（`web/index.html` & `web/src/ui/securityUi.ts`）

- `#lockScreen` 內的 `.lock-badge` 加上 `id="lockGuardianSlot"`：
  - `classic` 時渲染既有 24×24 鎖頭徽章；
  - `pug` / `shiba` / `chen` 時渲染守護角色元件（`chen` 使用 `<img src="/pet/chen/lock-avatar.webp" alt="陳平安">` 搭配絕對定位之雙飛劍 SVG 動畫，且支援 `prefers-reduced-motion: reduce` 自動關閉浮動動畫）。
- `#lockTitle` / `#lockSub`：依主題包提供個性化標題與副標（如「泥瓶巷草堂・劍陣護院」），但**保留既有認證方式提示**（例如僅啟用 Face ID、未設 PIN 時，副標仍清楚告知可點擊 Face ID 解鎖）。
- `renderPinDots()`：
  - `classic` 維持既有 `<span class="pin-dot">`，不破壞現有鎖屏單元測試；
  - `pug` / `shiba` / `chen` 渲染對應 SVG 密碼點（`paw` / `sakura` / `coin`），填入時呈現實心＋微彈放大。
  - **輸錯回饋（全部新增，現有程式碼中尚無對應實作）**：新增 `@keyframes pinShake` 與 `.pin-dots.pin-shake` class（可參考既有 `.modal-sheet.shake` / `modalShake` 寫法），以及守護角色的 `data-guardian-state="error"` 狀態（1.2 秒後復原）；`classic` 也一併套用搖動，`prefers-reduced-motion` 時改為僅變色不位移。
- **解鎖安全不變量**：鎖屏視覺改造純屬展示層，絕不改動 PIN PBKDF2 雜湊驗證、WebAuthn Passkey 驗證、錯誤退避鎖定計時或離線驗證流程。

### 4.4 下排導覽列貼圖槽位與混搭（`web/src/ui/navStickerLogic.ts`）

- **貼圖槽位（SlotKey）共 8 個**，以「導覽列＋分頁」命名而非直接沿用 TabKey：
  - 經典版 `#bottomNav`（`data-tab`）：`log`（記帳，筆）、`overview`、`assets`、`stocks`、`tools`
  - 簡潔版 `#simpleNav`（`data-simple-tab`）：`home`、`list`（`data-simple-tab="log"`，**明細**，清單）、`add`（`#simpleAddBtn`）、`stocks`、`assets`
  - **為何拆出 `list`**：兩個導覽列的 `log` 語意不同（經典「記帳」vs 簡潔「明細」），共用同一格貼圖會讓圖示與文字對不上；`stocks`、`assets` 語意相同，兩列共用同一槽位。
- 每個 `.nav-btn` 內將原有 `<svg>` 替換為具識別屬性的圖示容器（`<span class="nav-icon-slot" data-sticker-slot="home" aria-hidden="true">`），文字 `<span>` 維持不變（保留無障礙與螢幕閱讀器語意）。
- **`#simpleAddBtn` 特例**：它不是分頁（無 `.nav-btn` class、無 `.active`、無文字 `<span>`，僅有 `aria-label="記一筆"`），因此**只有單一狀態**：永遠顯示彩色／填色貼圖，不參與選中彈跳與 `tabBarScrub.ts` 高亮膠囊，`aria-label` 保持不變。
- **雙狀態貼圖體驗（LINE 風核心，僅 `.nav-btn` 分頁）**：
  - 未選中：線框／半透明柔色（`opacity: 0.62`）；
  - 選中（`.active`）：填入主題色／彩色貼圖＋柔和底膠囊＋ `stickerPop`（`0.28s` 彈性微跳動畫，`prefers-reduced-motion` 時關閉）。
- **混搭模式**：使用者可選擇「跟隨目前主題包」（預設），或單獨指定下排貼圖包（例如「劍來水墨背景＋小平安肉球下排貼圖」）。

---

## 5. Phase 2 詳細設計（`v2.46.0`：相簿自選桌布＋自訂貼圖上傳）

### 5.1 資料模型與本機壓縮儲存

- **`localStorage` 設定鍵**：
  - `finance_wallpaper_cfg`：
    ```ts
    export interface WallpaperConfig {
      lockEnabled: boolean;      // 鎖屏是否套用自訂桌布
      appEnabled: boolean;       // App 主畫面是否套用自訂桌布
      sameAsLock: boolean;       // App 主畫面共用鎖屏桌布（簡化操作）
      dimPct: number;            // 遮罩濃度 10..75（預設 35）
      blurPx: number;            // 背景模糊 0..12（預設 2）
    }
    ```
  - `finance_custom_sticker_slots`：紀錄哪些 SlotKey 設有自訂貼圖（`string[]`，方便首繪時無需開啟 IndexedDB 即可判斷是否要等待載入）。此清單僅為提示：實際以 IndexedDB 內是否有對應 `Blob` 為準，不一致時自動修正清單。
- **獨立 IndexedDB `finance-appearance`（`version = 1`，單一 objectStore `media`，out-of-line key）**：與帳本資料庫完全分離，**不需升版帳本 `DB_VERSION`、不受登出 `wipeLocalData()` 影響**；開啟失敗（私密瀏覽、配額不足）時視同無自訂素材，一律退回內建主題。鍵值：
  - `theme_wallpaper_lock`: `Blob`（`image/webp`，iOS 退回 `image/jpeg`）
  - `theme_wallpaper_app`: `Blob`（`image/webp`，iOS 退回 `image/jpeg`）
  - `theme_custom_sticker_<slotKey>`: `Blob`（`image/webp`，iOS 退回 `image/png`；透明通道保留）

### 5.2 前端 Canvas 安全壓縮管線（`web/src/ui/themeMedia.ts`）

為避免手機原圖（動輒 4～12 MB HEIC/JPEG）造成記憶體暴增或 iOS Safari 寫入失敗，所有上傳檔案一律經本機 Canvas 轉檔壓縮後才寫入 IndexedDB：

| 素材類型 | 最大尺寸 | 輸出格式 | 品質／目標體積 | 透明通道 | 檔案上限與防呆 |
| --- | --- | --- | --- | --- | --- |
| 鎖屏／背景桌布 | 長邊 `<= 1440px`（等比縮放） | `image/webp`（不支援時退回 `image/jpeg`，見下方型別檢查） | `q = 0.80`，目標 `< 250 KB` | 不需 | 單檔輸入限制 `<= 15 MB`，解析失敗提示友善錯誤 |
| 下排自訂貼圖 | `128 × 128px`（置中 `contain` 保留完整圖形） | `image/webp`（不支援時退回 `image/png`） | `q = 0.86`，目標 `< 20 KB`（PNG 退回時目標 `< 30 KB`） | **完整保留 Alpha** | 支援透明 PNG／WebP／照片；非正方形自動置中補透明邊 |

- **輸出型別檢查（iOS Safari 必要）**：iOS／macOS Safari 的 `canvas.toBlob(cb, 'image/webp', q)` **不會報錯，而是靜默回傳 `image/png`**。因此不得以「有沒有拋錯」判斷是否支援，必須檢查回傳 `blob.type`：
  - 桌布：`blob.type !== 'image/webp'` 時改以 `toBlob(cb, 'image/jpeg', 0.82)` 重新輸出（避免存入數 MB 的 PNG）；
  - 貼圖：接受 `image/png` 退回（需保留透明）；
  - 輸出後仍超過上限（桌布 `> 600 KB`、貼圖 `> 60 KB`）時逐步降低品質／尺寸重試，最多 3 次，仍失敗則提示使用者換圖。
- **HEIC 輸入**：iOS 以 `<input type="file" accept="image/*">` 從相簿選取時系統會自動轉為 JPEG；其他瀏覽器若收到無法解碼的 HEIC（`createImageBitmap` / `<img>` 解碼失敗），顯示「此格式無法讀取，請改選 JPEG／PNG」友善錯誤。

### 5.3 桌布可讀性保護與效能控制

- 當 `appEnabled` 或 `lockEnabled` 啟用且成功載入自訂桌布時，於 `<html>` 加上 `data-has-app-wallpaper="true"` / `data-has-lock-wallpaper="true"`：
  - App 卡片（`--surface`）自動切換為高可讀毛玻璃底色（淺色 `rgba(255,255,255,0.88)`、深色 `rgba(24,24,28,0.86)` 搭配 `backdrop-filter: blur(12px)`），確保金額、圖表與表格文字永遠清晰不糊字。
  - 提供「遮罩濃度（10%～75%）」與「背景模糊（0～12px）」即時滑桿，滑動時即時預覽。
  - **效能控制**：`backdrop-filter` 僅套用於畫面上數量有限的容器（頂部列、底部導覽列、分頁主卡片／區塊群組），**長清單內的逐列項目（如明細列、持股列）改用不透明度較高的純色底，不加 `backdrop-filter`**，避免 iOS 捲動長清單掉幀；背景模糊（`blurPx`）在 `#themeBgLayer` 上以 `filter: blur()` 一次性處理，而非每張卡片各自模糊。
- **記憶體釋放**：所有由 `Blob` 產生的 `URL.createObjectURL(blob)` 集中由 `themeMedia.ts` 管理，每次更換或清除桌布／貼圖時立即呼叫 `URL.revokeObjectURL(...)`，防止記憶體洩漏。
- **跨裝置備份（選用加值）**：於外觀設定頁提供「匯出個人貼圖包（`.json`）」與「匯入貼圖包」，只匯出體積輕量的 8 格自訂貼圖（8 × 20 KB ≈ 160 KB，Base64 膨脹約 4/3 後約 `215 KB`；若含 PNG 退回貼圖最多約 `320 KB`）與主題偏好；匯入時限制檔案 `<= 512 KB`，換手機時可一鍵還原，且完全不經過雲端伺服器。

---

## 6. 設定頁 UI 入口設計

入口維持在既有「設定 → 外觀」區塊（簡潔版由「更多 → 設定」、經典版由頂部安全設定或工具頁進入，不額外增加頂部按鈕）：

1. **外觀模式**（既有）：跟隨系統 ／ 淺色 ／ 深色
2. **個人主題包（Phase 1）**：2×2 視覺色卡網格（🌊 經典、🐾 小平安、🌸 栗栗、⚔️ 陳平安），點選即時切換整站與預覽縮圖，並附「預覽鎖屏效果」按鈕（不鎖定帳號、僅預覽 3 秒或點擊關閉）。
3. **下排貼圖混搭（Phase 1）**：下拉／晶片選擇「跟隨主題包」或單獨切換其他貼圖組。
4. **自訂鎖屏與背景桌布（Phase 2）**：相簿上傳按鈕、套用範圍（僅鎖屏 ／ 鎖屏＋主畫面）、遮罩與模糊滑桿、清除桌布按鈕。
5. **自訂下排貼圖（Phase 2）**：預設列出**目前使用中導覽列**的 5 格縮圖槽位（經典或簡潔），並可展開「另一種導覽列」查看其餘槽位（共 8 格），點任一格即可從相簿換圖，旁邊附單格清除與「全部還原預設」。

---

## 7. 檔案變更清單

| 檔案路徑 | 階段 | 變更內容 |
| --- | --- | --- |
| `web/public/pet/chen/lock-avatar.webp` | Phase 1 | 新增去背優化後的陳平安圓章頭像（`240×240` WebP，`~13 KB`） |
| `web/public/theme-init.js` | Phase 1 | 在 `system` 提前 `return` 之前先套用 `data-theme-pack`；依主題包更新淺／深兩個 `theme-color` meta |
| `web/src/ui/themeLogic.ts` | Phase 1 | `applyTheme()` 改為接受主題包，`theme-color` 由 `barColorsFor(pack)` 決定，不再固定重設為經典色 |
| `web/src/ui/themePackLogic.ts` | Phase 1 | 新增主題包註冊表、`localStorage` 讀寫、DOM 套用與色彩 bar 同步 |
| `web/src/ui/navStickerLogic.ts` | Phase 1 | 新增 4 組內建雙狀態 SVG 貼圖定義、經典／簡潔雙導覽列渲染與混搭邏輯 |
| `web/src/ui/securityUi.ts` | Phase 1 | 鎖屏守護角色插畫（含陳平安頭像＋飛劍）、造型密碼點與新增的輸錯搖動／角色錯誤狀態 |
| `web/src/styles.css` | Phase 1 & 2 | 主題包淺／深色 Token、紋理背景層、飛劍與貼圖彈跳動畫、桌布毛玻璃保護 |
| `web/index.html` | Phase 1 | 新增 `#themeBgLayer`、`#lockGuardianSlot` 與導覽列 `.nav-icon-slot` |
| `web/src/ui/themeMedia.ts` | Phase 2 | Canvas 壓縮轉檔、獨立 `finance-appearance` IndexedDB 讀寫、ObjectURL 生命週期與 JSON 匯出匯入 |
| `web/src/ui/themeStudioUi.ts` | Phase 1 & 2 | 設定頁內「個人主題與貼圖設定面板」（透過 `deferredUi.ts` 按需載入） |
| `web/src/version.ts` & `package.json` | Phase 1 & 2 | 依階段更新版本號（`v2.45.0`、`v2.46.0`）與更新紀錄 |

---

## 8. 測試與驗收策略

1. **單元測試（Vitest）**：
   - `tests/theme-pack.test.ts`：驗證 `themePackLogic.ts` 與 `web/public/theme-init.js` 的儲存鍵、合法主題清單與 `theme-color` 色碼完全一致；驗證 `data-theme-pack` 與 `data-theme`、`data-pnl-scheme` 互不干擾；驗證 `theme-init.js` 在 `system` 模式下仍會套用主題包並寫入淺／深兩個 meta；驗證 `applyTheme()` 不會把主題包色重設為經典色；解析 `styles.css` 確認每個主題包三個區塊覆寫的 token 一致且不含 `--pos` / `--neg` / `--stock-*` / `--danger`。
   - `tests/nav-stickers.test.ts`：驗證 4 套貼圖包在經典版 5 格與簡潔版 5 格（含中央 `#simpleAddBtn` 單狀態、簡潔版明細使用 `list` 槽位）皆能正確渲染、選中切換與混搭覆寫，且 `#simpleAddBtn` 的 `aria-label` 不變。
   - `tests/theme-media.test.ts`（Phase 2）：驗證尺寸縮放演算法、ObjectURL 釋放、IndexedDB 缺失降級、JSON 匯入格式驗證（防畸形檔案）、`toBlob` 輸出型別檢查與退回；並驗證 `wipeLocalData()`（登出）後外觀素材仍保留、`finance_custom_sticker_slots` 與實際 `Blob` 不一致時以實際 `Blob` 為準並自動修正清單。
2. **既有回歸驗證**：
   - `npm run typecheck`、`npm test`、`npm run build:web` 全數通過。
   - 特別確認既有 `tests/theme.test.ts`、`tests/feature-entries.test.ts` 與鎖屏相關測試零破壞。
3. **手動／視覺檢查清單**：
   - 4 套主題包 × 淺色／深色 × 經典／簡潔導覽列，確認無字體對比不足、無按鈕擠壓。
   - 鎖屏切換至陳平安主題：確認圓章頭像無白邊、雙飛劍動畫流暢、輸錯密碼轉紅並搖動、未影響 PIN 與 Face ID 解鎖。
   - 開啟系統「減少動態效果（Reduced Motion）」時，飛劍浮動與貼圖彈跳動畫自動停用。
   - （Phase 2）設定自訂桌布後，於低階 iPhone 捲動明細與持股長清單，確認無明顯掉幀。
   - （Phase 2）設定自訂桌布與貼圖後登出再登入（含切換帳號），確認外觀素材仍保留。
   - 系統深淺切換（設定為「跟隨系統」）時，狀態列 `theme-color` 隨主題包正確變色。
   - （Phase 2）上傳大張直式／橫式照片設為桌布並重新整理（含離線模式），確認載入流暢、卡片文字清晰、清除後完整還原。
