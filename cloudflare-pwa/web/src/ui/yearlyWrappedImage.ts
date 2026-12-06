/**
 * v2.43.0: 年度財務回顧長圖（Yearly Wrapped）Canvas 匯出與分享彈窗（按需載入）。
 * 輸出 540×960 (@2x = 1080×1920, 9:16) 淺色／深色故事長圖，預設隱藏所有絕對金額。
 */
import { buildYearlyWrapped, type YearlyWrapped } from '../../../shared/yearlyWrapped';
import { todayInTimeZone } from '../../../shared/dates';
import { fmtMoney, openModal, showToast } from './helpers';
import { canShareFile, downloadBlob } from './imageExport';
import { getActiveLedgers, resolveActiveLedger } from './ledgerUi';
import { DEFAULT_PET_SKIN, petSpriteUrl, readPetSkin } from './petLogic';
import type { UiContext } from './state';

const WIDTH = 540;
const HEIGHT = 960;
const EXPORT_SCALE = 2;
const FONT = '"PingFang TC", "Noto Sans TC", "Microsoft JhengHei", "Noto Sans CJK TC", system-ui, sans-serif';

const palettes = {
  light: {
    background: '#f4f4e8', panel: '#fffdf5', ink: '#153b33', muted: '#47665d', accent: '#176c57',
    tint: '#dcecdf', rest: '#d4dfd2', alert: '#9a452c', bars: ['#26765e', '#468775', '#548d9f', '#b57732', '#9e6b54'],
  },
  dark: {
    background: '#112a28', panel: '#1c3a36', ink: '#f3f6e8', muted: '#b7d0c5', accent: '#a4e6c7',
    tint: '#294e45', rest: '#44635a', alert: '#ffb599', bars: ['#79caa8', '#6cb2a8', '#86bacf', '#efbb73', '#d49a7f'],
  },
};
type WrappedTheme = keyof typeof palettes;

function text(
  g: CanvasRenderingContext2D,
  value: string,
  x: number,
  y: number,
  size: number,
  color: string,
  bold = false,
  maxWidth?: number
): void {
  g.font = `${bold ? 700 : 400} ${size}px ${FONT}`;
  g.fillStyle = color;
  g.fillText(value, x, y, maxWidth);
}

function panel(g: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, fill: string, radius = 20): void {
  g.beginPath();
  g.roundRect(x, y, w, h, radius);
  g.fillStyle = fill;
  g.fill();
}

function pct(value: number): string {
  return value.toLocaleString('zh-TW', { maximumFractionDigits: 1 }) + '%';
}

function drawYearlyCard(
  canvas: HTMLCanvasElement,
  data: YearlyWrapped,
  theme: WrappedTheme,
  hideAmounts: boolean,
  pet: HTMLImageElement | null
): void {
  canvas.width = WIDTH * EXPORT_SCALE;
  canvas.height = HEIGHT * EXPORT_SCALE;
  const g = canvas.getContext('2d');
  if (!g) throw new Error('無法建立圖片畫布。');
  g.scale(EXPORT_SCALE, EXPORT_SCALE);
  const c = palettes[theme];
  g.fillStyle = c.background;
  g.fillRect(0, 0, WIDTH, HEIGHT);
  g.textBaseline = 'middle';

  // Header
  panel(g, 32, 26, 97, 30, c.tint, 15);
  text(g, '金流嶼', 51, 42, 16, c.accent, true);
  text(g, `${data.year} 年度回顧`, 32, 92, 42, c.ink, true);
  text(g, 'YEARLY FINANCIAL WRAPPED', 34, 130, 13, c.muted, true);

  // Panel 1: 儲蓄率 + 淨資產成長
  panel(g, 32, 156, 476, 178, c.panel);
  text(g, '年度真實儲蓄率', 54, 186, 14, c.muted, true);
  text(g, data.savingsRate === null ? '—' : pct(data.savingsRate), 54, 226, 40, c.ink, true, 220);
  if (data.savingsRateDelta !== null && data.savingsRateDelta !== 0) {
    const sign = data.savingsRateDelta > 0 ? '↑' : '↓';
    text(g, `${sign} ${Math.abs(data.savingsRateDelta).toFixed(1)}% 較去年`, 290, 226, 15, c.accent, true, 195);
  }
  g.fillStyle = c.tint;
  g.fillRect(54, 258, 432, 1);

  text(g, '淨資產年度成長', 54, 282, 13, c.muted);
  const nwVal =
    data.netWorthDeltaTwd === null
      ? '—'
      : hideAmounts
        ? data.netWorthGrowthPct !== null
          ? `${data.netWorthGrowthPct >= 0 ? '+' : ''}${pct(data.netWorthGrowthPct)}`
          : data.netWorthDeltaTwd >= 0
            ? '正成長'
            : '略減'
        : `${data.netWorthDeltaTwd >= 0 ? '+' : ''}${fmtMoney(data.netWorthDeltaTwd, false)}`;
  text(g, nwVal, 54, 309, 20, data.netWorthDeltaTwd !== null && data.netWorthDeltaTwd < 0 ? c.alert : c.ink, true, 210);

  text(g, '🌱 無消費總天數', 290, 282, 13, c.muted);
  text(g, `${data.noSpendDays} 天${data.trackedDays > 0 ? ` / ${data.trackedDays} 天` : ''}`, 290, 309, 19, c.ink, true, 195);

  // Panel 2: 被動股息 & 投資強制儲蓄
  panel(g, 32, 350, 476, 108, c.panel);
  text(g, '年度現金股息', 54, 378, 13, c.muted, true);
  const divMain = hideAmounts
    ? data.dividendCoveredDays !== null
      ? `覆蓋 ${data.dividendCoveredDays} 天消費`
      : data.annualDividendTwd > 0
        ? '已入帳股息'
        : '尚無紀錄'
    : fmtMoney(data.annualDividendTwd, false);
  text(g, divMain, 54, 412, 22, c.accent, true, 225);
  if (!hideAmounts && data.dividendCoveredDays !== null) {
    text(g, `相當於 ${data.dividendCoveredDays} 天消費`, 54, 438, 12, c.muted, false, 225);
  }

  text(g, '年度收支概覽', 290, 378, 13, c.muted, true);
  if (hideAmounts) {
    text(g, data.totalInvestment > 0 ? '持續投資累積中' : '穩健記錄每筆收支', 290, 412, 16, c.ink, true, 195);
  } else {
    text(g, `收入 ${fmtMoney(data.totalIncome, false)}`, 290, 405, 14, c.ink, true, 195);
    text(g, `消費 ${fmtMoney(data.totalConsumption, false)}`, 290, 429, 14, c.muted, false, 195);
  }

  // Panel 3: Top 5 消費分類
  panel(g, 32, 474, 476, 206, c.panel);
  text(g, '年度前 5 大消費分類', 54, 502, 16, c.ink, true);
  if (!data.topCategories.length) {
    text(g, '本年度尚無消費分類紀錄', 54, 560, 15, c.muted);
  } else {
    data.topCategories.slice(0, 5).forEach((cat, i) => {
      const y = 536 + i * 28;
      text(g, `${i + 1}. ${cat.category}`, 54, y, 14, c.ink, true, 150);
      // bar
      const barX = 212;
      const barW = 165;
      panel(g, barX, y - 5, barW, 10, c.tint, 5);
      panel(g, barX, y - 5, Math.max(8, (barW * Math.min(100, cat.percent)) / 100), 10, c.bars[i % c.bars.length], 5);
      const rightTxt = hideAmounts ? pct(cat.percent) : `${fmtMoney(cat.amountTwd, false, '')} (${pct(cat.percent)})`;
      text(g, rightTxt, 388, y, 13, c.muted, true, 105);
    });
  }

  // Panel 4: 最常出現品項 Top 3 + 年度最大 #專案
  panel(g, 32, 696, 476, 120, c.panel);
  text(g, '年度最常記品項 Top 3', 54, 722, 14, c.muted, true);
  if (!data.topItems.length) {
    text(g, '尚無消費紀錄', 54, 756, 14, c.muted);
  } else {
    data.topItems.forEach((it, idx) => {
      const y = 749 + idx * 22;
      text(g, `${idx + 1}. ${it.itemName} · ${it.count} 次`, 54, y, 14, c.ink, idx === 0, 225);
    });
  }
  text(g, '年度最大 #專案', 298, 722, 14, c.muted, true);
  if (data.topProject) {
    text(g, `#${data.topProject.tag}`, 298, 754, 18, c.accent, true, 190);
    const sub = hideAmounts
      ? `共 ${data.topProject.txCount} 筆紀錄`
      : `${fmtMoney(data.topProject.netSpentTwd, false)} · ${data.topProject.txCount} 筆`;
    text(g, sub, 298, 782, 13, c.muted, false, 190);
  } else {
    text(g, '尚無 #專案標籤', 298, 756, 14, c.muted);
  }

  // Panel 5: 夥伴年度評語
  panel(g, 32, 832, 476, 102, c.panel);
  if (pet) {
    const scale = Math.min(82 / pet.naturalWidth, 82 / pet.naturalHeight);
    const w = pet.naturalWidth * scale;
    const h = pet.naturalHeight * scale;
    g.drawImage(pet, 82 - w / 2, 922 - h, w, h);
  } else {
    text(g, '金流嶼夥伴', 48, 882, 15, c.accent, true);
  }
  text(g, data.remark, 136, 882, 15, c.ink, true, 352);
}

function loadImage(src: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const image = new Image();
    const finish = (res: HTMLImageElement | null) => {
      window.clearTimeout(timer);
      image.onload = null;
      image.onerror = null;
      resolve(res);
    };
    const timer = window.setTimeout(() => finish(null), 2500);
    image.onload = () => finish(image);
    image.onerror = () => finish(null);
    image.src = src;
  });
}

async function loadCompanion(pose: YearlyWrapped['companionPose'], skin: string): Promise<HTMLImageElement | null> {
  const pet = await loadImage(petSpriteUrl(pose, skin as ReturnType<typeof readPetSkin>));
  if (pet || skin === DEFAULT_PET_SKIN) return pet;
  return loadImage(petSpriteUrl(pose, DEFAULT_PET_SKIN));
}

export function openYearlyWrapped(ctx: UiContext, scope = resolveActiveLedger(ctx).id): void {
  const today = todayInTimeZone();
  let year = ctx.state.selectedYear || Number(today.slice(0, 4));
  const skin = readPetSkin(localStorage);

  const body = openModal(`${year} 年度財務回顧長圖`);
  const wrap = document.createElement('div');
  wrap.className = 'monthly-wrapped';

  const controls = document.createElement('div');
  controls.className = 'monthly-wrapped-controls';

  const yearPrev = document.createElement('button');
  yearPrev.type = 'button';
  yearPrev.className = 'btn btn-outline btn-sm';
  yearPrev.textContent = '‹';
  const yearLabel = document.createElement('span');
  yearLabel.className = 'tnum';
  yearLabel.style.fontWeight = '700';
  yearLabel.textContent = `${year} 年`;
  const yearNext = document.createElement('button');
  yearNext.type = 'button';
  yearNext.className = 'btn btn-outline btn-sm';
  yearNext.textContent = '›';

  const theme = document.createElement('select');
  theme.add(new Option('淺色', 'light'));
  theme.add(new Option('深色', 'dark'));

  const privacyLabel = document.createElement('label');
  const privacy = document.createElement('input');
  privacy.type = 'checkbox';
  privacy.checked = true;
  privacyLabel.appendChild(privacy);
  privacyLabel.appendChild(document.createTextNode('隱藏絕對金額'));

  controls.appendChild(yearPrev);
  controls.appendChild(yearLabel);
  controls.appendChild(yearNext);
  controls.appendChild(theme);
  controls.appendChild(privacyLabel);

  const canvas = document.createElement('canvas');
  canvas.setAttribute('role', 'img');
  canvas.setAttribute('aria-label', '年度財務回顧長圖');
  canvas.hidden = true;

  const status = document.createElement('p');
  status.className = 'muted';
  status.setAttribute('role', 'status');
  status.textContent = '正在產生年度回顧長圖…';

  const actions = document.createElement('div');
  actions.className = 'monthly-wrapped-controls';
  const share = document.createElement('button');
  share.type = 'button';
  share.className = 'btn btn-primary';
  share.textContent = '分享圖片';
  share.hidden = true;
  const download = document.createElement('button');
  download.type = 'button';
  download.className = 'btn btn-outline';
  download.textContent = '下載 PNG';
  download.disabled = true;
  actions.appendChild(share);
  actions.appendChild(download);

  wrap.appendChild(controls);
  wrap.appendChild(status);
  wrap.appendChild(canvas);
  wrap.appendChild(actions);
  body.appendChild(wrap);

  let latestBlob: Blob | null = null;
  let renderSeq = 0;

  const render = async () => {
    const seq = ++renderSeq;
    yearLabel.textContent = `${year} 年`;
    download.disabled = true;
    share.disabled = true;
    const data = buildYearlyWrapped(ctx.engine.getSnapshot(), getActiveLedgers(ctx), scope, year, today, skin);
    const [, pet] = await Promise.all([document.fonts.ready, loadCompanion(data.companionPose, skin)]);
    if (seq !== renderSeq || !canvas.isConnected) return;
    try {
      drawYearlyCard(canvas, data, theme.value as WrappedTheme, privacy.checked, pet);
      canvas.hidden = false;
      status.textContent = '';
      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
      if (seq !== renderSeq || !canvas.isConnected) return;
      latestBlob = blob;
      download.disabled = !blob;
      if (blob) {
        const file = new File([blob], `jinliuyu-${year}-wrapped.png`, { type: 'image/png' });
        share.hidden = !canShareFile(file);
        share.disabled = false;
      }
    } catch {
      status.textContent = '圖片繪製失敗，請稍後再試。';
    }
  };

  yearPrev.addEventListener('click', () => {
    year -= 1;
    void render();
  });
  yearNext.addEventListener('click', () => {
    year += 1;
    void render();
  });
  theme.addEventListener('change', () => void render());
  privacy.addEventListener('change', () => void render());

  download.addEventListener('click', () => {
    if (!latestBlob) return;
    downloadBlob(latestBlob, `jinliuyu-${year}-wrapped.png`);
    showToast('已下載年度回顧長圖', 'success');
  });
  share.addEventListener('click', async () => {
    if (!latestBlob) return;
    const file = new File([latestBlob], `jinliuyu-${year}-wrapped.png`, { type: 'image/png' });
    try {
      await navigator.share({ files: [file], title: `${year} 金流嶼年度財務回顧` });
    } catch {
      // user cancelled
    }
  });

  void render();
}
