# SDD：iOS 啟動圖（用開場畫面的完整畫面產生）

> **適用範圍**：僅限 `cloudflare-pwa/`（不動根目錄 GAS 專案）
> **基準版本**：`v2.76.0`（`DB_SCHEMA_VERSION = '0043'`）
> **版本號**：Pkg LS2 在 `v2.77.0` 實作
> **涵蓋主題**：
> 1. Pkg LS2：iPhone 從主畫面開啟 App 時，系統先顯示一張啟動圖。啟動圖是各主題開場畫面的**完整畫面**（§3），用現有開場素材產生（§4）
> 2. 「外觀與個人主題」新增「iOS 啟動圖」開關，與「開場動畫」開關各自獨立（§5）
> **狀態**：規格待審。§8 列出要在實機確認的 iOS 行為
> **後續**：v2.78.0（Pkg LS3）把啟動圖改成純底色，本文件 §3.1、§3.2、§3.4、§4.3、§4.4 已由 `docs/SDD_ios_startup_solid.md` 取代；其他章節照舊
> **前置閱讀**：
> - `docs/SDD_launch_splash.md`（Pkg LS1：開場畫面的播放機制、§4.4 Android 底色、§8 第 3 項）
> - `web/index.html` 的 `#launchSplash` 與 `<style id="launchSplashStyle">`
> - `web/public/theme-init.js`（`launchPalettes`、`icons` 表、App 圖示連結的改寫方式）
> - `vite.config.ts` 的 `sw-precache` 排除規則
>
> **硬性約束**：不需要資料庫遷移、不加第三方套件（產生圖片用的 Playwright 只在開發機執行，不進 `dependencies`）、不能讓非 iOS 裝置多下載任何檔案、不能拖慢 App 可以操作的時間、經典版與簡潔版都適用

---

## 0. 背景

iOS 不會自動產生 PWA 的啟動畫面。沒有設定 `apple-touch-startup-image` 時，從主畫面點開 App，會先看到一段白色或空白，網頁畫出來後才接到開場畫面（Pkg LS1）。

設定之後，iOS 會在這段時間顯示我們提供的**靜態圖片**。Pkg LS1 §8 第 3 項把這件事延到「動畫內容決定後」。現在四套主題的開場畫面已經定案（v2.76.0），本 Pkg 用它們的完整畫面產生啟動圖。

## 1. 目標與不做的事

### 1.1 目標

- iPhone 從主畫面開啟 App 時，第一眼看到的是目前主題的開場畫面（完整畫面），不是白畫面。
- 啟動圖依「加入主畫面當時」的主題包（`classic`、`pug`、`shiba`、`chen`）與淺色／深色選擇。
- 使用者可以在「外觀與個人主題」單獨關閉 iOS 啟動圖，不影響開場動畫；反之亦然。
- 非 iOS 裝置（Android、桌機）不插入任何啟動圖連結、不下載任何啟動圖。

### 1.2 不做的事

- **不改開場動畫**：使用者已確認啟動圖之後開場動畫照常播放。開場動畫一開始圖案是透明的，所以 iOS 上會看到「完整畫面 → 圖案消失 → 再淡入」的切換，這是已接受的取捨（§3.2）。
- 不支援 iPad、橫向（manifest 是 `"orientation": "portrait"`，本期只做 iPhone 直向）。iPad 維持現狀（先閃底色）。
- 不在 build 或 CI 時產生圖片（字型與環境差異會讓圖片每次不同），改成在開發機用腳本產生並提交（§4）。
- 不做依 App 圖示切換（iOS 啟動圖跟著開場畫面，開場畫面跟著主題包）。

## 2. 名詞

| 名詞 | 意思 |
| :--- | :--- |
| 啟動圖 | `<link rel="apple-touch-startup-image">` 指向的圖片，iOS 在網頁畫出來前顯示 |
| 開場畫面 | Pkg LS1 的 `#launchSplash`，網頁畫出來後顯示，會播動畫再淡出 |
| 完整畫面 | 開場畫面在「減少動態效果」下的樣子：所有圖案都在最終位置、不透明 |
| 變體 | 一組「主題包 × 淺色／深色」：`classic-light`、`classic-dark`、`pug-light`、`pug-dark`、`shiba-light`、`shiba-dark`、`chen`（陳平安的開場畫面淺色、深色相同，只有一個變體），共 7 個 |

## 3. 畫面規格

### 3.1 啟動圖的內容

- 每張啟動圖 = 對應變體的開場畫面，在該 iPhone 的 CSS 尺寸與像素密度下的**完整畫面**截圖（含背景色、陳平安的城牆背景、角色、文字）。
- 不另外設計構圖：開場畫面改了，啟動圖就要重新產生（§4.4 的檢查會擋住忘記重新產生的情況）。
- 啟動圖不含狀態列。`apple-mobile-web-app-status-bar-style` 維持 `default`，iOS 會在啟動圖上方疊狀態列。

### 3.2 與開場畫面的銜接（已接受的切換）

iOS 顯示啟動圖 → 網頁第一次繪製時開場畫面出現 → 開場畫面的圖案從透明開始淡入（Pkg LS1 的 `backwards` 動畫）。因此第一次繪製時，畫面會從「完整畫面」變成「只剩背景色或陳平安的背景圖」，接著圖案再淡入。

- 背景色完全相同（啟動圖就是用開場畫面截的），所以不會閃白，只有圖案會消失再出現。
- 使用者已選擇這個做法（照常播開場動畫）。**不要**為了避免這個切換而在 iOS 上停用進場動畫。
- 關閉「開場動畫」時，啟動圖之後直接接到 App 畫面。

### 3.3 支援的 iPhone 尺寸

只列 iOS 16 以上可以「加入主畫面」的 iPhone。實作前請用 Apple 官方規格（Human Interface Guidelines 的 Layout → Specifications）再核對一次，尤其是 2025 年以後的機型。

| CSS 尺寸（寬 × 高） | DPR | 圖片像素 | 機型 |
| :--- | :--- | :--- | :--- |
| 375 × 667 | 2 | 750 × 1334 | iPhone 8、SE（第 2、3 代） |
| 414 × 736 | 3 | 1242 × 2208 | iPhone 8 Plus |
| 375 × 812 | 3 | 1125 × 2436 | iPhone X、XS、11 Pro、12 mini、13 mini |
| 414 × 896 | 2 | 828 × 1792 | iPhone XR、11 |
| 414 × 896 | 3 | 1242 × 2688 | iPhone XS Max、11 Pro Max |
| 390 × 844 | 3 | 1170 × 2532 | iPhone 12、12 Pro、13、13 Pro、14、16e |
| 428 × 926 | 3 | 1284 × 2778 | iPhone 12 Pro Max、13 Pro Max、14 Plus |
| 393 × 852 | 3 | 1179 × 2556 | iPhone 14 Pro、15、15 Pro、16 |
| 430 × 932 | 3 | 1290 × 2796 | iPhone 14 Pro Max、15 Plus、15 Pro Max、16 Plus |
| 402 × 874 | 3 | 1206 × 2622 | iPhone 16 Pro、17、17 Pro |
| 440 × 956 | 3 | 1320 × 2868 | iPhone 16 Pro Max、17 Pro Max |
| 420 × 912 | 3 | 1260 × 2736 | iPhone Air |

12 種尺寸 × 7 個變體 = 84 張圖。尺寸表只定義一次，放在 `web/public/ios-startup.json`（§4.2），`theme-init.js`、產生腳本與測試都讀同一份。

### 3.4 檔案格式與大小

用 Chromium 實測 430 × 932 @3（1290 × 2796）的完整畫面：

| 變體 | PNG | JPEG（quality 82） |
| :--- | :--- | :--- |
| `classic-light` | 105 KB | — |
| `pug-light` | 242 KB | 54 KB |
| `shiba-dark` | 224 KB | — |
| `chen` | 3,656 KB | 196 KB |

- 一律輸出 **JPEG**（quality 82，不要漸進式），檔名副檔名 `.jpg`。陳平安是照片類背景，PNG 太大；其他變體用 JPEG 也明顯較小，色塊沒有可見的壓縮痕跡。
- iOS 是否接受 JPEG 啟動圖需要實機確認（§8 第 1 項）。如果不接受，改成 PNG，並用 8-bit 調色盤壓縮（陳平安除外）。這時陳平安改成縮小背景圖的解析度再截圖，單張上限 800 KB。
- 預算：84 張合計 ≤ 12 MB，單張 ≤ 400 KB。§7.1 會檢查。

## 4. 產生與存放

### 4.1 檔案位置

- 圖片放在 `web/public/ios-startup/`，檔名 `<變體>-<圖片寬>x<圖片高>.jpg`，例如 `pug-light-1290x2796.jpg`、`chen-1320x2868.jpg`。
- `vite.config.ts` 的 `sw-precache` 排除 `ios-startup/`（比照 `icons/app/`）。iOS 只在需要時直接向網路要圖，不能讓每個使用者的 Service Worker 預先下載 12 MB。

### 4.2 尺寸表 `web/public/ios-startup.json`

```json
{
  "version": 1,
  "sourceHash": "<§4.4 的雜湊>",
  "variants": ["classic-light", "classic-dark", "pug-light", "pug-dark", "shiba-light", "shiba-dark", "chen"],
  "devices": [
    { "w": 375, "h": 667, "dpr": 2 },
    { "w": 414, "h": 736, "dpr": 3 }
  ]
}
```

- `devices` 依 §3.3 的順序列出 12 筆。
- `theme-init.js` 不能 `fetch` 這個檔（同步執行、不能等網路），所以 `theme-init.js` 內**另外寫一份相同的尺寸陣列**；§7.1 會檢查兩邊一致。JSON 是給產生腳本與測試用的唯一來源。
- `ios-startup.json` 也要排除在 precache 之外（只有開發與測試用到）。

### 4.3 產生腳本 `scripts/gen-ios-startup-images.mjs`

`package.json` 新增 `"gen:ios-startup": "npm run build:web && node scripts/gen-ios-startup-images.mjs"`。腳本：

1. 以 `dist/web` 起一個本機靜態伺服器（比照 `tests/e2e/*.e2e.mjs` 的寫法，`/api/*` 回 503）。
2. 對每個變體、每個裝置尺寸，開一個新的 browser context：
   - `viewport: { width: w, height: h }`、`deviceScaleFactor: dpr`、`reducedMotion: 'reduce'`、`colorScheme` 依變體（`chen` 用 `light`）、`serviceWorkers: 'block'`；
   - `addInitScript` 寫入 `localStorage.finance_theme_pack`，並移除 `finance_launch_splash`（確保開場畫面開啟）；
   - 擋掉主程式 JS（`**/assets/*.js` 回 404），避免開場畫面被淡出；只保留 `theme-init.js`。
3. 載入後加一段樣式：`.launch-splash { animation: none !important; } body > :not(#launchSplash) { display: none !important; }`。
4. 等待：`document.fonts.ready`，以及 `#launchSplash` 內目前主題的所有 `<img>` 都 `complete && naturalWidth > 0`。圖片載入失敗就讓腳本失敗，不要輸出缺圖的啟動圖。
5. `page.screenshot({ type: 'jpeg', quality: 82 })` 存到 §4.1 的路徑。
6. 最後寫入 `ios-startup.json` 的 `sourceHash`（§4.4），並印出每張大小與合計。

**字型**：開場文字用 `"Noto Serif TC", "Songti TC", Georgia, serif`。iOS 上實際是宋體（Songti TC）。腳本開始時用 `document.fonts.check('25px "Noto Serif TC"') || document.fonts.check('25px "Songti TC"')` 檢查，兩者都沒有就失敗並提示「請在已安裝 Noto Serif TC 的環境（或 macOS）執行」，避免產生出 fallback 字型的啟動圖。

腳本用 `require('playwright')`，與 e2e 相同，不加入 `dependencies`。

### 4.4 忘記重新產生的檢查（`sourceHash`）

`sourceHash` 是下列內容的 SHA-256（前 16 碼）：

- `web/index.html` 中 `<style id="launchSplashStyle">…</style>` 與 `<div id="launchSplash"…>…</div>`（到 `#themeBgLayer` 之前）的原始文字；
- `web/public/theme-init.js` 中 `launchPalettes` 物件的原始文字；
- `web/public/splash/**` 所有檔案的內容（依路徑排序）；
- `ios-startup.json` 的 `devices` 陣列。

計算方式寫成 `scripts/iosStartupHash.mjs` 的一個函式，產生腳本與 §7.1 的測試共用。開場畫面或素材改了卻沒重新產生，單元測試就會失敗，訊息提示執行 `npm run gen:ios-startup`。

## 5. 開關與連結插入

### 5.1 開關「iOS 啟動圖」

- 在 `themeStudioUi.ts` 的「開啟 App 時播放開場動畫」開關下方，加第二個開關「iPhone 主畫面 App 開啟時顯示啟動圖」，樣式沿用 `label.theme-switch`，預設**開啟**。
- 存在這台裝置的 `localStorage['finance_ios_startup_image']`：關閉存 `'0'`，開啟移除 key（比照 `finance_launch_splash`）。
- 開關下方說明：「只影響 iPhone。切換後要先從主畫面刪除金流嶼，再重新加入主畫面才會生效；換主題後想讓啟動圖跟著換，也要重新加入。」
- 只在 iOS 上顯示這個開關（判斷方式同 §5.2 的 `isIos`）；其他裝置不顯示，避免誤會。
- 兩個開關互相獨立：
  - 開場動畫開、啟動圖開：完整畫面 → 開場動畫 → App（§3.2）；
  - 開場動畫關、啟動圖開：完整畫面 → App；
  - 開場動畫開、啟動圖關：底色閃一下 → 開場動畫 → App（v2.76.0 的行為）；
  - 都關：底色閃一下 → App。

### 5.2 `theme-init.js` 插入連結

在 `theme-init.js` 既有的 App 圖示處理之後：

1. `isIos`：`typeof navigator.standalone === 'boolean'`（只有 iOS／iPadOS Safari 有這個屬性），或 UA 含 `iPhone`。不是 iOS 就直接結束，不插入任何連結。
2. 讀 `finance_ios_startup_image`，是 `'0'` 就結束。
3. 決定變體：
   - `pack === 'chen'` → `chen`；
   - 使用者固定淺色或深色（`fixed`）→ `<pack>-light` 或 `<pack>-dark` 一個；
   - 跟隨系統 → `<pack>-light` 與 `<pack>-dark` 兩個，分別加上 `(prefers-color-scheme: light)`／`(prefers-color-scheme: dark)`。
4. 對每個裝置尺寸、每個選到的變體，用 `document.createElement('link')` 建立：
   ```html
   <link rel="apple-touch-startup-image"
         media="screen and (device-width: 430px) and (device-height: 932px) and (-webkit-device-pixel-ratio: 3) and (orientation: portrait) and (prefers-color-scheme: dark)"
         href="/ios-startup/pug-dark-1290x2796.jpg">
   ```
   `appendChild` 到 `document.head`。不用 inline 屬性，CSP 不受影響。
5. 整段用 `try/catch` 包住，失敗時什麼都不做。

iOS 根據 `media` 只下載符合目前裝置的那一張，不會把 84 張都下載下來（§8 第 3 項實機確認）。

## 6. 修改檔案

| 檔案 | 修改 |
| :--- | :--- |
| `scripts/gen-ios-startup-images.mjs`（新檔） | §4.3 產生腳本 |
| `scripts/iosStartupHash.mjs`（新檔） | §4.4 `sourceHash` 計算 |
| `web/public/ios-startup.json`（新檔） | §4.2 尺寸表與 `sourceHash` |
| `web/public/ios-startup/*.jpg`（新檔，84 張） | 用腳本產生後提交 |
| `web/public/theme-init.js` | §5.2 插入 `apple-touch-startup-image` 連結；尺寸陣列與 JSON 一致 |
| `vite.config.ts` | `sw-precache` 排除 `ios-startup/` 與 `ios-startup.json` |
| `web/src/ui/themeStudioUi.ts` | §5.1 第二個開關與說明，只在 iOS 顯示 |
| `web/src/ui/launchSplash.ts` 或新的 `web/src/ui/iosStartupLogic.ts` | `isIosStartupImageEnabled()`／`setIosStartupImageEnabled()`，比照開場動畫開關的 helper |
| `web/src/ui/helpGuideUi.ts` | 開場動畫段落補一句：「iPhone 會先顯示一張開場畫面的靜態圖，可在『外觀與個人主題』單獨關閉；切換或換主題後要重新加入主畫面才會更新。」 |
| `package.json` | `gen:ios-startup` 指令；版本 → `2.77.0` |
| `docs/SDD_launch_splash.md` | §8 第 3 項改成「已在 Pkg LS2 實作，見 `SDD_ios_startup_image.md`」 |
| 版本號（一起改） | `web/src/version.ts` 的 `APP_VERSION` fallback → `'2.77.0'`；`VERSION_HIGHLIGHTS` 最前面新增一筆（§6.1）；`docs/DATABASE_SCHEMA.md` 標頭版本 → `v2.77.0`（`DB_SCHEMA_VERSION` 不變，仍是 `0043`） |

不需要修改：`worker/`、`migrations/`、`sw.js`（不預先快取，執行期照一般資產處理即可）、manifest、`featureEntries.ts`（不是新入口）。

### 6.1 版本說明文字（`VERSION_HIGHLIGHTS`）

```
'v2.77.0：iPhone 從主畫面開啟 App 時，不再先閃白畫面，改成先顯示目前主題的開場畫面（Pkg LS2），接著照常播放開場動畫。啟動圖依「加入主畫面」當時的主題與淺色／深色決定；換主題後想讓它跟著換，需要從主畫面刪除金流嶼再重新加入。可在「外觀與個人主題」單獨關閉，不影響開場動畫。Android 與電腦不受影響，也不會多下載任何檔案。經典版與簡潔版都適用。不需要資料庫遷移。',
```

## 7. 測試

### 7.1 單元測試（`tests/ios-startup.test.ts`）

1. `ios-startup.json` 的 `devices` 正好是 §3.3 的 12 筆，`variants` 正好是 7 個。
2. `theme-init.js` 內的尺寸陣列與 `ios-startup.json` 的 `devices` 相同（解析原始碼比對）。
3. 每個變體 × 裝置都有對應的 `web/public/ios-startup/<變體>-<W>x<H>.jpg`，沒有多餘的檔案；讀 JPEG 的 SOF 標記確認寬高等於 `w × dpr`、`h × dpr`。
4. 單張 ≤ 400 KB，合計 ≤ 12 MB。
5. `scripts/iosStartupHash.mjs` 算出的雜湊等於 `ios-startup.json` 的 `sourceHash`；不相等時訊息寫「開場畫面或素材已變更，請執行 npm run gen:ios-startup」。
6. 以 `tests/theme-pack.test.ts` 的假 `document` 執行 `theme-init.js`：
   - 非 iOS（沒有 `navigator.standalone`）→ 不建立任何 `apple-touch-startup-image`；
   - iOS、`finance_ios_startup_image = '0'` → 不建立；
   - iOS、`pug`、跟隨系統 → 24 個連結（12 × 淺色／深色），`media` 含對應的 `prefers-color-scheme`；
   - iOS、`pug`、固定深色 → 12 個連結，全是 `pug-dark`，`media` 不含 `prefers-color-scheme`；
   - iOS、`chen` → 12 個連結，全是 `chen`；
   - 每個 `href` 都對應到第 3 點存在的檔案。
7. `vite.config.ts` 的排除規則：建置後 `dist/web/sw.js` 的 precache 清單不含任何 `/ios-startup/` 路徑與 `ios-startup.json`（可放在既有的 precache 測試）。

### 7.2 e2e（`tests/e2e/ui-variants.e2e.mjs`）

1. 一般 Chromium（非 iOS）載入：`document.querySelectorAll('link[rel="apple-touch-startup-image"]').length === 0`，而且網路紀錄中沒有任何 `/ios-startup/` 請求。
2. 模擬 iPhone：`addInitScript` 定義 `navigator.standalone = false`，viewport 430 × 932、`deviceScaleFactor: 3`，主題 `pug`：
   - 有 24 個連結；
   - 用 `matchMedia(link.media).matches` 找出符合目前模擬裝置的連結，淺色時正好一個，`href` 是 `/ios-startup/pug-light-1290x2796.jpg`；
   - 對該 `href` `fetch` 回 200、`content-type` 是 `image/jpeg`；
   - 頁面本身沒有主動下載任何 `/ios-startup/` 圖片（連結插入不會觸發 Chromium 下載）。
3. 模擬 iPhone，在「外觀與個人主題」關閉「iOS 啟動圖」，重新載入後沒有任何 `apple-touch-startup-image` 連結；開場動畫開關不受影響（`#launchSplash` 仍出現）。
4. 非 iOS 時「外觀與個人主題」看不到「iOS 啟動圖」開關；模擬 iPhone 時看得到。

### 7.3 手動驗收（iPhone 實機，必要）

| 項目 | 預期 |
| :--- | :--- |
| 淺色模式、`pug` 主題加入主畫面後開啟 | 先看到巴哥的完整開場畫面，沒有白閃；接著圖案消失再淡入（§3.2，已接受） |
| 同上，系統切成深色後開啟 | 啟動圖變成深色版（若 iOS 不支援 `prefers-color-scheme`，見 §8 第 2 項） |
| 陳平安主題 | 啟動圖是城牆夜景，與開場畫面的背景位置一致，沒有跳動 |
| 開場畫面與啟動圖的文字 | 「金流嶼」與副標位置一致；字型應同為宋體 |
| 關閉「iOS 啟動圖」→ 刪除捷徑 → 重新加入 | 回到 v2.76.0 的行為（先閃底色） |
| 換主題但不重新加入 | 啟動圖仍是舊主題（已知限制，說明文字有寫） |
| 飛航模式下開啟 | 啟動圖照常出現 |
| 至少兩種尺寸的機型（例如 SE 與 Pro Max） | 都有啟動圖，沒有被拉伸或裁切 |

## 8. 需要實機確認的 iOS 行為

以下是 iOS 對 `apple-touch-startup-image` 的已知行為，但 Apple 沒有正式文件，實作時要在實機確認，結果寫回本節：

1. **JPEG 是否可用**：大多數資料指出 PNG 與 JPEG 都可以。若 JPEG 無效，依 §3.4 改用 PNG。
2. **`prefers-color-scheme` 是否生效**：iOS 13 以後的 Safari 應該支援在啟動圖的 `media` 中判斷深淺色。若不生效，改成只插入「加入主畫面當時」的深淺色那一組（等同 `fixed` 的處理），並在說明文字加上「切換深淺色後要重新加入」。
3. **只下載符合的那一張**：確認 iOS 不會把所有連結的圖片都下載下來（可用 Safari 網頁檢閱器看網路紀錄）。
4. **讀取時機**：預期 iOS 只在「加入主畫面」時讀取並快取啟動圖（與 `apple-touch-icon` 相同），所以 §5.1 的說明要求重新加入。若實機發現每次開啟都會重新讀取 `<head>` 的連結，就把說明改成「下次開啟 App 時生效」。
5. **快取與更新**：App 更新版本、圖片內容改變後，已加入主畫面的 App 是否會自動換新圖。預期不會（要重新加入），結果寫進說明。
