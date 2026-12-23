# SDD：iOS 啟動圖改成純底色

> **適用範圍**：僅限 `cloudflare-pwa/`（不動根目錄 GAS 專案）
> **基準版本**：`v2.77.0`（`DB_SCHEMA_VERSION = '0043'`）
> **版本號**：Pkg LS3 在 `v2.78.0` 實作
> **涵蓋主題**：
> 1. Pkg LS3：iOS 啟動圖從「開場畫面的完整畫面」改成「開場畫面第一格的純底色」（§2），消除啟動圖接開場動畫時的閃爍
> 2. 啟動圖改用 Node 直接產生的單色 PNG，不再用瀏覽器截圖（§3），移除 `sourceHash` 機制（§3.4）
> **狀態**：規格待審
> **取代**：`docs/SDD_ios_startup_image.md`（Pkg LS2）的 §3.1、§3.2、§3.4、§4.3、§4.4。LS2 的其他部分（§3.3 尺寸表、§4.1 檔案位置、§4.2 `ios-startup.json`、§5 開關與連結插入）照舊，本文件只寫差異
> **前置閱讀**：
> - `docs/SDD_ios_startup_image.md`（Pkg LS2）
> - `web/public/theme-init.js` 的 `launchPalettes` 與 `iosStartupDevices`
> - `web/index.html` 的 `<style id="launchSplashStyle">`（`.launch-splash` 的 `background: var(--launch-bg)`）
>
> **硬性約束**：不需要資料庫遷移、不加第三方套件、不能讓非 iOS 裝置多下載任何檔案、不改開場動畫、經典版與簡潔版都適用

---

## 0. 背景

v2.77.0（Pkg LS2）上線後實機確認：啟動圖是開場畫面**播完時**的完整畫面，但開場動畫是從**透明**開始淡入。網頁第一次繪製時，畫面會從完整畫面跳回幾乎空白，再整段淡入一次，看起來像「閃一下、動畫跑第二次」。

陳平安主題最明顯：除了角色與四把劍，城牆背景圖也從透明淡入並帶縮放（`chen-bg-in`），等於整個畫面消失一次，只剩深色底。

LS2 §3.2 把這個切換列為已接受的取捨，使用者實際看過後決定改掉：保留啟動圖，但內容改成開場動畫**第一格**的樣子，也就是純底色。

## 1. 目標與不做的事

### 1.1 目標

- iPhone 從主畫面開啟 App 時，順序變成「底色 → 開場動畫從底色淡入 → App」，中間沒有閃爍，動畫只播一次。
- 仍然擋掉 iOS 預設的白畫面。深色模式與陳平安主題（#080F17）尤其需要，否則會「白 → 黑」閃一下。
- 啟動圖的顏色與 `theme-init.js` 的 `launchPalettes` 永遠一致，由單元測試保證（§5.1）。

### 1.2 不做的事

- **不改開場動畫**：不在 iOS 上停用或縮短進場動畫（LS2 §3.2 的約束照舊）。
- 不改開關、不改 `localStorage` key、不改 `theme-init.js` 的變體選擇邏輯（LS2 §5）。
- 不在執行期用 canvas 產生啟動圖（`toDataURL` 當 `href`）。這樣可以省掉檔案，但 `theme-init.js` 會在 `<head>` 同步編碼大圖，拖慢第一次繪製，而且 iOS 對 data URL 啟動圖的支援沒有實機資料。維持靜態檔案。
- 不支援 iPad、橫向（同 LS2）。

## 2. 畫面規格

### 2.1 啟動圖的內容

每張啟動圖 = 整張填滿對應變體的 `launchPalettes[pack].bg`（淺色或深色），沒有任何圖案、文字或背景圖：

| 變體 | 顏色 |
| :--- | :--- |
| `classic-light` | `#F8F4E8` |
| `classic-dark` | `#1F1E1C` |
| `pug-light` | `#F8EFE5` |
| `pug-dark` | `#1E1813` |
| `shiba-light` | `#FFF0F3` |
| `shiba-dark` | `#1F1518` |
| `chen` | `#080F17` |

- 上表只是方便審閱，**唯一來源是 `theme-init.js` 的 `launchPalettes`**。產生腳本與測試都從 `theme-init.js` 讀顏色（§3.2），不能在別處另寫一份。
- 陳平安：開場第一格是 `.chen-backdrop-img` 透明、`.chen-scrim` 可見。`.chen-scrim` 的漸層顏色都是 `rgba(8,15,23,…)`，疊在 `#080F17` 上結果仍是 `#080F17`，所以第一格就是純 `#080F17`。之後若改了 `.chen-scrim` 的顏色，要重新確認這一點（§5.1 第 4 點會檢查）。

### 2.2 與開場畫面、App 的銜接

| 開場動畫 | iOS 啟動圖 | 打開時看到 |
| :--- | :--- | :--- |
| 開 | 開 | 底色 → 開場動畫從底色淡入 → App（**無閃爍**） |
| 關 | 開 | 底色 → App |
| 開 | 關 | 白畫面 → 開場動畫 → App（v2.76.0 的行為） |
| 關 | 關 | 白畫面 → App |

- 「開場動畫關、啟動圖開」時，底色接到 App 畫面。App 的背景色和開場底色可能不完全一樣，會有一次顏色切換。這和 LS2 的「完整畫面 → App」相比只是更簡單，可以接受，不另外處理。
- 狀態列：`apple-mobile-web-app-status-bar-style` 維持 `default`，iOS 在啟動圖上方疊狀態列（同 LS2）。

## 3. 產生與存放

### 3.1 檔案格式

- 一律輸出 **PNG**，檔名 `<變體>-<圖片寬>x<圖片高>.png`，例如 `chen-1320x2868.png`，放在 `web/public/ios-startup/`（同 LS2 §4.1）。
- 原因：純色圖用 PNG 最小，而且 Node 內建的 `node:zlib` 就能編碼，不需要瀏覽器或第三方套件。iOS 一定支援 PNG 啟動圖，LS2 §8 第 1 項（JPEG 是否可用）因此不用再確認。
- 編碼方式，讓輸出完全可重現（同樣輸入，位元組完全相同）：
  - PNG 色彩類型 3（索引色），位元深度 8，`PLTE` 只有一個顏色（§2.1 的底色），每個像素都是索引 0；
  - 不寫 `tIME`、`tEXt` 等會變動的區塊，只有 `IHDR`、`PLTE`、`IDAT`、`IEND`；
  - 每列的 filter byte 是 0，用 `zlib.deflateSync(raw, { level: 9 })` 壓縮。
- 預算：單張 ≤ 30 KB，84 張合計 ≤ 1 MB（實際應遠小於此；1320 × 2868 的單色索引 PNG 約 4 KB）。

### 3.2 產生腳本 `scripts/gen-ios-startup-images.mjs`（改寫）

`package.json` 的 `gen:ios-startup` 改成 `node scripts/gen-ios-startup-images.mjs`（不再需要先 `build:web`，也不再用 Playwright）。腳本：

1. 讀 `web/public/ios-startup.json` 的 `variants` 與 `devices`。
2. 取得每個變體的底色：用 `node:vm` 執行 `web/public/theme-init.js`，給它最小的假 `document`／`localStorage`／`matchMedia`（比照 `tests/ios-startup.test.ts` 的 `runThemeInit`）：
   - `localStorage.finance_theme_pack` 設成該變體的主題包，`finance_theme` 設成 `light` 或 `dark`（`chen` 用 `light`）；
   - 執行後讀 `document.documentElement.style` 上的 `--launch-bg`；
   - 讀不到或不是 `#RRGGBB` 就讓腳本失敗。
   - 這段「從 `theme-init.js` 取底色」寫成 `scripts/iosStartupColors.mjs` 的一個函式 `readLaunchBackgrounds(rootDir)`，回傳 `{ [variant]: '#RRGGBB' }`，產生腳本與 §5.1 的測試共用。
3. 依 §3.1 寫出每個變體 × 裝置的 PNG。
4. 刪除 `web/public/ios-startup/` 裡不在這次輸出清單中的檔案（包含 LS2 的 84 張 `.jpg`）。
5. 印出每張大小與合計。

### 3.3 `web/public/ios-startup.json`

- 移除 `sourceHash` 欄位，`version` 改成 `2`。
- `variants`、`devices` 不變。

### 3.4 移除 `sourceHash` 機制

LS2 用 `sourceHash` 偵測「開場畫面改了卻忘記重新產生截圖」。啟動圖改成純色後，唯一會影響它的是底色，§5.1 第 3 點直接比對每張 PNG 的顏色與 `launchPalettes`，比雜湊更精準：開場畫面的圖案、文字、素材改了不必重新產生，只有底色改了才需要。

- 刪除 `scripts/iosStartupHash.mjs`。
- 刪除 `tests/ios-startup.test.ts` 的 #5（`sourceHash`）測試，改成 §5.1 第 3 點。

## 4. 連結插入（`theme-init.js`）

只改副檔名：`href` 從 `'.jpg'` 改成 `'.png'`。其他（`isIos` 判斷、開關、變體選擇、`media`、尺寸陣列）照 LS2 §5.2 不變。

已經加入主畫面的 App：iOS 預期只在加入主畫面時讀取啟動圖（LS2 §8 第 4 項），檔名換了，舊的 `.jpg` 也刪了。使用者要從主畫面刪除金流嶼再重新加入，才會換成純底色。版本說明要寫這點（§6.1）。

### 4.1 重新加入主畫面的步驟（說明文字、版本說明、手動驗收共用）

本 Pkg 會請已安裝的使用者重新加入主畫面，所以所有提到「重新加入」的地方都要包含下面兩個提醒：

1. **刪除前先確認帳目已同步**：離線時記的帳還沒上傳時，刪除主畫面 App 可能會連同本機唯一的紀錄一起刪掉。說法比照 `themeStudioUi.ts` 更換 App 圖示流程既有的提醒（「重新加入前，先確認資料已同步……」）。
2. **在 Safari 設定好、重新載入後再加入**：主畫面 App 和 Safari 的儲存空間是分開的，`theme-init.js` 讀的是**當下環境**的主題與 `finance_ios_startup_image`。只在主畫面 App 裡換主題或關閉啟動圖，Safari 那邊仍是預設值。要在 Safari 開啟網站，選好主題、設定「iOS 啟動圖」開關，**重新載入頁面**（啟動圖連結只在載入時插入），再按「分享 → 加入主畫面」。

完整順序：確認帳目已同步 → 刪除主畫面的金流嶼 → 用 Safari 開啟網站、選主題、設定開關 → 重新載入 → 加入主畫面 → 重新登入。

## 5. 測試

### 5.1 單元測試（`tests/ios-startup.test.ts`）

保留 LS2 §7.1 的 #1、#2、#6、#7。改動：

1. **#3 改寫**：每個變體 × 裝置都有對應的 `web/public/ios-startup/<變體>-<W>x<H>.png`，目錄裡沒有其他檔案（沒有殘留 `.jpg`）。讀 `IHDR` 確認寬高等於 `w × dpr`、`h × dpr`，色彩類型 3、位元深度 8。
2. **#4 改寫**：單張 ≤ 30 KB，合計 ≤ 1 MB。
3. **#5 改寫（取代 `sourceHash`）**：對每張 PNG：
   - `PLTE` 正好一個顏色，等於 `readLaunchBackgrounds()` 給該變體的顏色；
   - 把所有 `IDAT` 合併後 `inflateSync`，長度等於 `(1 + 寬) × 高`，而且每個位元組都是 0（每列 filter 0、每個像素索引 0）；
   - 顏色不符時訊息寫「開場底色已變更，請執行 npm run gen:ios-startup」。
4. **新增**：`web/index.html` 的 `.chen-scrim` 背景只用 `rgba(8,15,23,…)`（解析原始碼，比對所有 `rgba(` 的前三個數字），而且 `.chen-backdrop-img` 的 `chen-bg-in` 動畫是從 `opacity: 0` 開始。任一條件改變時測試失敗，訊息提醒重新確認 §2.1 的陳平安第一格是否仍是純色。
5. **#6 補一點**：每個 `href` 都以 `.png` 結尾，且對應到第 1 點存在的檔案。
6. **新增**：用相同輸入呼叫兩次 PNG 編碼函式，輸出位元組完全相同（確認可重現）。

### 5.2 e2e（`tests/e2e/ui-variants.e2e.mjs`）

LS2 §7.2 的第 2 點改成：符合目前模擬裝置的那一個 `href` 是 `/ios-startup/pug-light-1290x2796.png`，`fetch` 回 200、`content-type` 是 `image/png`。其他照舊。

### 5.3 手動驗收（iPhone 實機，必要）

每一項都照 §4.1 的完整順序重新安裝：確認帳目已同步 → 刪除主畫面的金流嶼 → 在 Safari 選好主題並設定「iOS 啟動圖」開關 → 重新載入 → 加入主畫面。

| 項目 | 預期 |
| :--- | :--- |
| 陳平安主題，開場動畫開 | 深藍黑底色 → 城牆、角色、劍依序淡入 → App；**沒有**「完整畫面消失再出現」 |
| `pug`，淺色 | 米色底 → 巴哥淡入，沒有白閃、沒有閃爍 |
| `pug`，跟隨系統，切成深色後開啟 | 深色底色 → 深色開場動畫（`prefers-color-scheme` 的行為同 LS2 §8 第 2 項） |
| 開場動畫關、啟動圖開 | 底色 → App |
| 在 Safari 關閉「iOS 啟動圖」→ 重新載入 → 加入主畫面 | 白畫面 → 開場動畫（v2.76.0 的行為） |
| 先在 Safari 重新開啟「iOS 啟動圖」並重新載入頁面，接著只在主畫面 App 裡關閉這個開關，Safari 不動，再照 §4.1 重新加入 | 仍顯示底色啟動圖（兩邊的設定彼此獨立；確認說明文字有提醒要在 Safari 設定） |
| 至少兩種尺寸的機型 | 都是滿版底色，沒有白邊 |

## 6. 修改檔案

| 檔案 | 修改 |
| :--- | :--- |
| `scripts/gen-ios-startup-images.mjs` | 依 §3.2 改寫，不再用 Playwright |
| `scripts/iosStartupColors.mjs`（新檔） | `readLaunchBackgrounds(rootDir)`，以及 §3.1 的 PNG 編碼函式（產生腳本與測試共用） |
| `scripts/iosStartupHash.mjs` | 刪除 |
| `web/public/ios-startup/*.jpg`（84 張） | 刪除 |
| `web/public/ios-startup/*.png`（新檔，84 張） | 用腳本產生後提交 |
| `web/public/ios-startup.json` | 移除 `sourceHash`，`version` → `2` |
| `web/public/theme-init.js` | 啟動圖 `href` 副檔名 `.jpg` → `.png` |
| `web/src/ui/themeStudioUi.ts` | 開關說明改成：「只影響 iPhone。開啟時，從主畫面打開 App 會先顯示開場底色，不會閃白畫面。切換或換主題後要重新加入主畫面才會生效：先確認帳目都已同步（還有待同步的帳目時不要刪除 App），刪除主畫面的金流嶼，再用 Safari 開啟網站，選好主題與這個開關、重新載入頁面後，按「分享 → 加入主畫面」。」開關文字不變 |
| `web/src/ui/helpGuideUi.ts` | 開場動畫段落裡 LS2 補的那句改成：「iPhone 從主畫面打開時，會先顯示開場的底色，避免閃白畫面；可在『外觀與個人主題』單獨關閉，切換或換主題後要重新加入主畫面才會更新（先確認帳目已同步；在 Safari 設定好並重新載入後再加入）。」 |
| `tests/ios-startup.test.ts` | §5.1 |
| `tests/e2e/ui-variants.e2e.mjs` | §5.2 |
| `package.json` | `gen:ios-startup` 改成 `node scripts/gen-ios-startup-images.mjs`；版本 → `2.78.0` |
| 版本號（一起改） | `web/src/version.ts` 的 `APP_VERSION` fallback → `'2.78.0'`；`VERSION_HIGHLIGHTS` 最前面新增一筆（§6.1）；`docs/DATABASE_SCHEMA.md` 標頭版本 → `v2.78.0`（`DB_SCHEMA_VERSION` 不變，仍是 `0043`） |

不需要修改：`docs/SDD_ios_startup_image.md`（開頭的「後續」註記已隨本 SDD 加上）、`worker/`、`migrations/`、`web/index.html`、`sw.js`、`vite.config.ts`（`ios-startup/` 與 `ios-startup.json` 的 precache 排除照舊）、manifest、`featureEntries.ts`、`launchSplash.ts`。

### 6.1 版本說明文字（`VERSION_HIGHLIGHTS`）

```
'v2.78.0：iPhone 的啟動圖改成開場畫面的底色（Pkg LS3）。之前啟動圖是開場畫面播完的樣子，接上開場動畫時會閃一下、像動畫播了兩次；現在從底色直接淡入，只播一次，也一樣不會閃白畫面。已經加入主畫面的金流嶼要重新加入才會換成新的啟動圖：先確認帳目都已同步（還有待同步的帳目時不要刪除 App），再刪除主畫面的金流嶼，用 Safari 開啟網站、選好主題，確認「iOS 啟動圖」已開啟，重新載入頁面後，再按「分享 → 加入主畫面」。Android 與電腦不受影響。經典版與簡潔版都適用。不需要資料庫遷移。',
```

## 7. 需要實機確認的 iOS 行為

LS2 §8 第 2～5 項照舊。第 1 項（JPEG 是否可用）因為改用 PNG 而不再需要。
