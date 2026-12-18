# SDD：桌布上的文字看得清楚、鎖屏與主畫面的遮罩和模糊分開調

> **適用範圍**：僅限 `cloudflare-pwa/`（不動根目錄 GAS 專案）
> **基準版本**：`v2.73.0`（`DB_SCHEMA_VERSION = '0043'`）
> **版本號**：Pkg W1、W2 一起在 `v2.74.0` 實作。
> **涵蓋主題**：
> 1. Pkg W1：「背景遮罩濃度」「背景模糊」拆成鎖屏、主畫面各一組
> 2. Pkg W2：直接壓在主畫面桌布上的文字自動加光暈、換成看得清楚的顏色；另提供「桌布上的文字：自動／淺色／深色」設定
>
> **狀態**：Pkg W1、W2 已實作（`v2.74.0`）。§7 未決事項已依建議定案
> **前置閱讀**：
> - `docs/SDD_personal_themes_stickers.md` §5（Phase 2 桌布設計，本文件延伸它）
> - `web/src/ui/themeMediaPrefs.ts`（`WallpaperConfig`、`applyWallpaperAdjustments`）
> - `web/src/ui/themeMedia.ts` 的 `applyThemeMedia`
> - `web/src/ui/themeStudioUi.ts`（「自訂鎖屏與背景桌布」區塊）
> - `web/src/styles.css` 的「Device appearance」段（`--wallpaper-dim`、`--wallpaper-blur`、`data-has-app-wallpaper`）

---

## 0. 背景與問題

使用者換了主畫面桌布（例如灰階山水圖）之後，有兩個問題：

**問題 1：直接壓在桌布上的字看不清楚。**
卡片裡的字有半透明白底（`--wallpaper-card`）墊著，沒有問題。但有些字沒有卡片墊底，直接疊在桌布上，例如「更多」頁的分組標題「帳本與系統設定」、收合列「年度與進階工具」和它後面的提示「回顧圖卡、目標、報稅…」。
- 這些字用主題的次要文字色 `--text-secondary`／`--text-muted`，例如水墨主題是 `#4F645D`。
- 桌布是中間灰階時，前景和背景亮度接近，幾乎沒有對比。
- 主題色是照「沒有桌布」的背景設計的，不知道使用者會放什麼圖。

**問題 2：遮罩和模糊不能分開調。**
「密碼區透明度」只影響鎖屏，但「背景遮罩濃度」和「背景模糊」是同一個值，同時套用在鎖屏和主畫面（CSS 變數 `--wallpaper-dim`、`--wallpaper-blur` 共用）。
- 常見的需求是：鎖屏想看清楚照片（模糊低），主畫面想讓卡片好讀（模糊高、遮罩濃）。
- 即使主畫面「共用鎖屏桌布」，兩邊也常想要不同的遮罩和模糊。

## 1. 目標與不做的事

**目標**
- 換了主畫面桌布之後，不用調任何設定，桌布上的字也看得清楚，這是預設行為。
- 自動判斷不對時，可以手動指定淺色或深色字。
- 鎖屏和主畫面各自有遮罩濃度、模糊兩個滑桿。
- 從舊版升級的使用者看起來和升級前一樣，兩組都沿用原本的值。

**不做的事**
- **不提供任意調色盤。** 自由選色很容易選到和桌布撞色的顏色，反而更難讀。「淺色／深色」兩種，加上光暈，已經能涵蓋亮和暗的桌布。
- **不改卡片裡的字。** 卡片有自己的底色，維持主題色。
- **不改鎖屏的文字。** 鎖屏的標題、提示已經有 `--lock-text-halo` 光暈，也有可調透明度的密碼區墊底。
- 不動主題包本身的色票，也不動漲跌紅綠（`--pos`／`--neg` 等）。

## 2. 硬性準則

1. **純本機外觀設定**：沿用 `finance_wallpaper_cfg`（`localStorage`），不寫 D1、不需要 migration、不影響同步。和現有桌布設定一樣，登出不清除。
2. **向下相容**（`npm run rollback` 後舊版 App 讀同一份設定）：
   - 新欄位只新增，不改舊欄位名稱。
   - 存檔時舊欄位 `dimPct`／`blurPx` 繼續寫，寫入的值是鎖屏那組，讓舊版讀到合理的值。
3. **效能**：自動判斷字色只在桌布載入或更換時算一次，把圖縮到很小再取樣，不在捲動或每一幀計算。
4. **兩個 UI 版本一致**：設定入口在同一個「外觀與個人主題」頁，經典版與簡潔版共用。桌布上的文字涵蓋兩個版本的所有分頁。

## 3. Pkg W1：遮罩和模糊拆成兩組

### 3.1 設定結構

`WallpaperConfig` 新增四個欄位：

```ts
interface WallpaperConfig {
  lockEnabled: boolean;
  appEnabled: boolean;
  sameAsLock: boolean;
  /** 舊欄位：保留讀寫，值等於鎖屏那組（給舊版 App 用） */
  dimPct: number;
  blurPx: number;
  lockPanelTransparency: number;
  /** 新增：鎖屏 */
  lockDimPct: number;   // 0..75
  lockBlurPx: number;   // 0..12
  /** 新增：主畫面 */
  appDimPct: number;    // 0..75
  appBlurPx: number;    // 0..12
}
```

**讀取規則（`readWallpaperConfig`）**
- 有新欄位就用新欄位，並夾在範圍內。
- 沒有新欄位（舊版存的設定）時，四個新欄位都用舊的 `dimPct`／`blurPx`，所以升級後畫面不變。
- 預設值：遮罩 35%、模糊 2px，兩組相同，和現在一樣。

**寫入規則**
- 所有欄位都寫。
- `dimPct = lockDimPct`、`blurPx = lockBlurPx`。

### 3.2 CSS 變數

`applyWallpaperAdjustments` 改成設定四個變數：

| 變數 | 用在 |
| :--- | :--- |
| `--lock-wallpaper-dim`、`--lock-wallpaper-blur` | `.lock-screen::before`、`.theme-lock-preview::before`（主題頁的鎖屏預覽） |
| `--app-wallpaper-dim`、`--app-wallpaper-blur` | `.theme-bg-layer::before` |

- 舊的 `--wallpaper-dim`／`--wallpaper-blur` 不再使用，從 `styles.css` 移除，`applyWallpaperAdjustments` 也不再設定。
- 原本三個 `::before` 共用的 `filter: blur(var(--wallpaper-blur))` 規則拆成鎖屏、主畫面兩條。

### 3.3 設定畫面

「自訂鎖屏與背景桌布」區塊的滑桿分成兩小組，各自加小標題：

```
鎖屏
  密碼區透明度   ───●───  75%
  遮罩濃度       ──●────  35%
  模糊           ●──────  2 px
主畫面
  遮罩濃度       ──●────  35%
  模糊           ●──────  2 px
  桌布上的文字   (自動) 淺色  深色      ← Pkg W2
```

- 沒有開啟「套用到鎖屏」時，鎖屏那組仍可調，但旁邊顯示「未套用」。主畫面那組也一樣。這樣先調好再開啟也可以。
- 拖動滑桿時即時預覽，和現在一樣：鎖屏那組反映在主題頁的鎖屏預覽卡，主畫面那組反映在整個 App 背景。
- 滑桿的 `aria-label` 寫成「鎖屏遮罩濃度」「主畫面模糊」等完整名稱，讀螢幕軟體才分得出來。

## 4. Pkg W2：桌布上的文字看得清楚

### 4.1 哪些字算「壓在桌布上」

沒有卡片、面板或其他不透明底色墊著，背景直接是 `#themeBgLayer` 的文字。目前已知的有：

| 位置 | class |
| :--- | :--- |
| 「更多」頁分組標題、收合列 | `.more-group-title`、`.more-fold-hint`、`.more-fold-summary::after`（›） |
| 🔍 找功能結果的分組標題 | `.more-group-title`（`featureFinderUi.ts`） |
| 簡潔版頁面大標題 | `.simple-page-title` |
| 各分頁卡片外的區塊標題 | `.section-heading`、`.asset-section-heading` 及其說明（卡片外的那些） |

上表不保證完整，所以**實作第一步要先做 e2e 盤點（§4.5）**：找出所有「背景是桌布」的可見文字，把清單補齊，之後也靠這個檢查防止新增的畫面漏掉。

> **實作註記（v2.74.0）**：e2e 盤點後，實際處理分成兩類，範圍限定在 `.tab-view` 裡、而且不在 `.card`／`.list-group` 裡的元素（對話框不受影響）：
> - **純文字**改用桌布字色並加光暈：`.simple-page-title`、`.more-group-title`、`.more-fold-hint`、收合列的 ›、`.section-heading`（含裡面的說明與合計；按鈕除外）、`.list-empty`、現金分配頁底的 `.cs-footer > .muted`。
> - **半透明的按鈕與分段切換**（底色是 12% 的 `--fill`／`--primary-soft`／`--danger-soft`，字壓在桌布上一樣看不清楚）：原本的色調底下墊一層 `--wallpaper-card`，看起來和卡片上的按鈕一樣。包括 `.seg-bar`、`.mini-seg`、`.btn-outline`、`.btn-tinted`、`.btn-danger`、`.section-sort-btn`；`.link-btn`（例如首頁「全部明細」）另外加成膠囊形狀。
> - 次要字色在灰階桌布上對比不夠，所以 `--wallpaper-ink-secondary` 改用和 `--wallpaper-ink` 相同的實色，不再用半透明。
> - e2e 另外檢查「卡片或對話框裡的字沒有被誤改成白字」。

### 4.2 字色怎麼決定

新增設定欄位：

```ts
interface WallpaperConfig {
  // …
  /** 主畫面桌布上的文字：auto（依桌布亮度自動）／light（淺色字）／dark（深色字） */
  appInk: 'auto' | 'light' | 'dark';   // 預設 'auto'
}
```

實際套用時在 `<html>` 加 `data-wallpaper-ink="light" | "dark"`，只在 `data-has-app-wallpaper="true"` 時才加。

**`auto` 的判斷方式**
1. 主畫面桌布載入後（`applyThemeMedia` 解碼完成時），把圖畫到 32×32 的 canvas。
2. 算每個像素的相對亮度（sRGB → 線性 → `0.2126R + 0.7152G + 0.0722B`），取平均得到 `L`。
3. 套上遮罩：遮罩是黑色、不透明度 `d = appDimPct / 100`，所以實際亮度 `L' = L × (1 − d)`。
4. 選對比較高的那一邊：
   - 白字對比 = `1.05 / (L' + 0.05)`；
   - 深色字（`#1C1C1E`，亮度約 0.012）對比 = `(L' + 0.05) / 0.062`；
   - 哪個大就用哪個。分界大約在 `L' ≈ 0.2`（兩邊對比相等的點）。
5. 拖動「主畫面遮罩濃度」時，用已經算好的 `L` 重算 `L'`，不用重讀圖片，所以遮罩調濃，字會自動從深色切成淺色。

`L` 存在記憶體即可。只有冷啟動時，桌布解碼完成前那一下沒有 `data-wallpaper-ink`。這時字維持主題色但已經有光暈（§4.3），不會完全看不到。

**`light`／`dark`**：直接用指定的那一種，不取樣。

### 4.3 樣式

```css
:root[data-has-app-wallpaper="true"] {
  --wallpaper-ink: var(--text);
  --wallpaper-ink-secondary: var(--text-secondary);
  --wallpaper-ink-halo: 0 0 6px rgb(var(--wallpaper-card-rgb) / 0.9), 0 1px 2px rgb(var(--wallpaper-card-rgb) / 0.9);
}
:root[data-has-app-wallpaper="true"][data-wallpaper-ink="light"] {
  --wallpaper-ink: #FFFFFF;
  --wallpaper-ink-secondary: #FFFFFF;   /* 實作註記：灰階桌布上半透明對比不夠，改用實色 */
  --wallpaper-ink-halo: 0 0 6px rgb(0 0 0 / 0.55), 0 1px 2px rgb(0 0 0 / 0.6);
}
:root[data-has-app-wallpaper="true"][data-wallpaper-ink="dark"] {
  --wallpaper-ink: #1C1C1E;
  --wallpaper-ink-secondary: #1C1C1E;
  --wallpaper-ink-halo: 0 0 6px rgb(255 255 255 / 0.7), 0 1px 2px rgb(255 255 255 / 0.8);
}
/* §4.1 清單上的字 */
:root[data-has-app-wallpaper="true"] :is(.more-group-title, .simple-page-title, …) {
  color: var(--wallpaper-ink-secondary);   /* 大標題用 --wallpaper-ink */
  text-shadow: var(--wallpaper-ink-halo);
}
```

- **光暈一律加**，包括尚未決定字色時。桌布有亮有暗、局部變化很大時，平均亮度不準，光暈可以補局部的對比。
- 次要提示（`.more-fold-hint`）的字比較小，改用 `--wallpaper-ink-secondary`，不再用更淡的 `--text-muted`。
- 和淺／深色模式無關：字色只看桌布。深色模式配亮桌布一樣會用深色字。

### 4.4 設定畫面

放在 §3.3「主畫面」那組最後：

- 三個選項按鈕「自動／淺色／深色」，用和其他主題選項相同的膠囊按鈕樣式。
- 選「自動」時，旁邊小字顯示目前判斷的結果，例如「目前：淺色字」，讓使用者知道自動選了什麼。
- 沒有主畫面桌布時，這一列隱藏。

### 4.5 盤點與防漏（e2e）

`tests/e2e/ui-variants.e2e.mjs` 新增 `checkWallpaperReadability(page, variant)`：

1. 用 `page.evaluate` 寫入一張純灰（`#808080`）的主畫面桌布和設定 `appEnabled: true, appDimPct: 0, appInk: 'auto'`，觸發套用。純灰是現在最難讀的情況。
2. 依序切到每個主要分頁，以及簡潔版的「更多」頁。
3. 找出畫面上所有可見、有文字的元素，往上找祖先：直到 `body` 都沒有不透明背景（`background-color` alpha 為 0、沒有 `background-image`、沒有 `backdrop-filter`）的，就是「壓在桌布上」。
4. 檢查這些元素：
   - 計算出的 `color` 和灰底（含遮罩）的對比 ≥ 4；
   - `text-shadow` 不是 `none`。

   說明：中灰（亮度約 0.22）剛好在分界附近，任何單一字色最多只能做到約 4.3 的對比，達不到一般的 4.5。所以這裡要求 ≥ 4，剩下的對比靠光暈補足。改成深灰或淺灰時，對比都會高很多。
5. 失敗時把 selector 和文字印出來，方便補 §4.1 清單。
6. 再切成「淺色」「深色」各檢查一次，確認 `data-wallpaper-ink` 有跟著變。

單元測試（`tests/theme-media.test.ts` 擴充）：
- 新舊設定讀寫：舊設定只有 `dimPct`／`blurPx` 時四個新欄位都沿用；寫入時舊欄位等於鎖屏那組；超出範圍會被夾住。
- `appInk` 不合法時退回 `auto`。
- 字色判斷函式（抽到 `themeMediaPrefs.ts`，純函式）：
  - 白圖 → 深色字；黑圖 → 淺色字；
  - 中灰圖（亮度略高於分界）加 0% 遮罩 → 深色字，加 30% 以上遮罩 → 淺色字；
  - 邊界值穩定。
- `applyWallpaperAdjustments` 設出四個 CSS 變數，且不再設舊變數。

## 5. 修改檔案

| 檔案 | Pkg | 內容 |
| :--- | :--- | :--- |
| `web/src/ui/themeMediaPrefs.ts` | W1、W2 | 新欄位讀寫與相容；四個 CSS 變數；`pickWallpaperInk(luminance, dimPct)` 純函式 |
| `web/src/ui/themeMedia.ts` | W2 | 主畫面桌布解碼後取樣亮度，設 `data-wallpaper-ink` |
| `web/src/ui/themeStudioUi.ts` | W1、W2 | 滑桿分組、未套用提示、「桌布上的文字」選項與目前判斷結果 |
| `web/src/styles.css` | W1、W2 | 拆開鎖屏與主畫面的 `::before` 規則；`--wallpaper-ink*` 變數與 §4.1 清單的樣式 |
| `web/src/ui/helpGuideUi.ts` | — | （實作註記：使用說明目前沒有外觀段落，這次不改；設定畫面本身有分組小標題與「目前：淺色字」提示） |
| `tests/theme-media.test.ts` | W1、W2 | §4.5 單元測試 |
| `tests/e2e/ui-variants.e2e.mjs` | W2 | `checkWallpaperReadability`，兩個版本都跑 |
| 版本相關檔案 | — | 依 CLAUDE.md 的發版慣例；不需要 DB migration |

`featureEntries.ts` 不用新增入口：這是既有「外觀與個人主題」頁裡的設定，入口不變。

## 6. 驗收

- 從舊版升級：鎖屏與主畫面的遮罩、模糊和升級前一樣，畫面沒有任何變化，只差字變得清楚。
- 鎖屏模糊調成 0、主畫面調成 10，兩邊各自生效，主題頁的鎖屏預覽只跟著鎖屏那組變。
- 換成灰階山水桌布：「更多」頁的「帳本與系統設定」「年度與進階工具」與提示字都清楚可讀。
- 換成很亮的桌布（例如白色雪景）與很暗的桌布（夜景）：自動分別選深色字、淺色字。
- 選「淺色」「深色」會蓋過自動判斷；切回「自動」恢復判斷結果。
- 清除主畫面桌布後，所有字恢復主題原本的顏色，沒有殘留光暈。
- 在 iPhone 上捲動長清單不掉幀，因為光暈只加在少數標題上，不加在列表每一列。

## 7. 未決事項（已依建議定案）

1. **自動判斷取整張圖平均，還是只取上半部？** 定案：先取整張，靠光暈補局部差異，實機試過再決定。
2. **鎖屏的字要不要也套用 W2？** 定案：先不做，鎖屏已有光暈與密碼區墊底。
3. **「主畫面共用鎖屏桌布」時，要不要提供「遮罩和模糊也一起共用」的勾選？** 定案：不提供，兩組直接分開；需要一樣的話調成相同的數字即可。
