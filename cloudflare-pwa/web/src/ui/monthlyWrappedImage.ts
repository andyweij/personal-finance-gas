import { buildMonthlyWrapped, type MonthlyWrapped } from '../../../shared/monthlyWrapped';
import { todayInTimeZone } from '../../../shared/dates';
import { fmtMoney, openModal, showToast } from './helpers';
import { canShareFile, downloadBlob } from './imageExport';
import { getActiveLedgers, resolveActiveLedger } from './ledgerUi';
import { getSelectedYearMonth } from './logTab';
import { DEFAULT_PET_SKIN, petSpriteUrl, readPetSkin } from './petLogic';
import type { UiContext } from './state';

const WIDTH = 540;
const HEIGHT = 720;
const EXPORT_SCALE = 2;
const FONT = '"PingFang TC", "Noto Sans TC", "Microsoft JhengHei", "Noto Sans CJK TC", system-ui, sans-serif';
const palettes = {
  light: {
    background: '#f4f4e8', panel: '#fffdf5', ink: '#153b33', muted: '#47665d', accent: '#176c57',
    tint: '#dcecdf', rest: '#d4dfd2', alert: '#9a452c', rings: ['#26765e', '#548d9f', '#b57732'],
  },
  dark: {
    background: '#112a28', panel: '#1c3a36', ink: '#f3f6e8', muted: '#b7d0c5', accent: '#a4e6c7',
    tint: '#294e45', rest: '#44635a', alert: '#ffb599', rings: ['#79caa8', '#86bacf', '#efbb73'],
  },
};
type WrappedTheme = keyof typeof palettes;

function text(g: CanvasRenderingContext2D, value: string, x: number, y: number, size: number, color: string,
  bold = false, maxWidth?: number): void {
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

function drawCard(canvas: HTMLCanvasElement, data: MonthlyWrapped, theme: WrappedTheme, hideAmounts: boolean,
  pet: HTMLImageElement | null): void {
  canvas.width = WIDTH * EXPORT_SCALE;
  canvas.height = HEIGHT * EXPORT_SCALE;
  const g = canvas.getContext('2d');
  if (!g) throw new Error('無法建立圖片畫布。');
  g.scale(EXPORT_SCALE, EXPORT_SCALE);
  const c = palettes[theme];
  g.fillStyle = c.background;
  g.fillRect(0, 0, WIDTH, HEIGHT);
  g.textBaseline = 'middle';

  panel(g, 32, 28, 97, 30, c.tint, 15);
  text(g, '金流嶼', 51, 44, 16, c.accent, true);
  const [year, month] = data.yearMonth.split('-');
  text(g, `${year} 年 ${Number(month)} 月`, 32, 104, 47, c.ink, true);
  text(g, '月度財務回顧', 34, 150, 19, c.muted, true);

  panel(g, 32, 181, 476, 188, c.panel);
  text(g, '真實儲蓄率', 54, 213, 15, c.muted, true);
  const rate = data.savingsRate === null ? '—' : pct(data.savingsRate);
  text(g, rate, 54, 259, 46, c.ink, true, 245);
  if (data.savingsTrend !== null && data.savingsTrend !== 0) {
    text(g, data.savingsTrend > 0 ? '↑ 較上月' : '↓ 較上月', 306, 258, 17, c.accent, true);
  }
  g.fillStyle = c.tint;
  g.fillRect(54, 296, 432, 1);
  const budgetStatus = data.budget ? (data.budget.status === 'over' ? '已超支' : '預算內') : '未設定';
  text(g, '預算達成', 54, 318, 13, c.muted);
  text(g, data.budget ? `${budgetStatus} · ${pct(data.budget.percent)}` : budgetStatus, 54, 346, 20,
    data.budget?.status === 'over' ? c.alert : c.ink, true, 215);
  text(g, '🌱 無消費天數', 306, 318, 13, c.muted);
  text(g, `${data.noSpendDays} 天`, 306, 346, 21, c.ink, true);

  panel(g, 32, 387, 476, 177, c.panel);
  text(g, '消費結構', 54, 417, 17, c.ink, true);
  const drawRing = (start: number, end: number, color: string) => {
    g.beginPath();
    g.lineWidth = 13;
    g.strokeStyle = color;
    g.arc(103, 492, 39, start, end);
    g.stroke();
  };
  const start = -Math.PI / 2;
  drawRing(start, start + Math.PI * 2, c.rest);
  let angle = start;
  for (const [i, category] of data.categories.entries()) {
    const end = Math.min(start + Math.PI * 2, angle + Math.PI * 2 * category.percent / 100);
    if (end > angle) drawRing(angle, end, c.rings[i]);
    angle = end;
    const y = 459 + i * 32;
    panel(g, 167, y - 5, 10, 10, c.rings[i], 5);
    text(g, category.category, 187, y, 16, c.ink, true, 207);
    g.textAlign = 'right';
    text(g, pct(category.percent), 484, y, 16, c.muted, true);
    g.textAlign = 'left';
  }
  if (!data.categories.length) text(g, '本月沒有消費紀錄', 167, 492, 16, c.muted);

  panel(g, 32, 582, 476, 106, c.tint);
  if (pet) {
    const scale = Math.min(88 / pet.naturalWidth, 88 / pet.naturalHeight);
    const width = pet.naturalWidth * scale;
    const height = pet.naturalHeight * scale;
    g.drawImage(pet, 82 - width / 2, 672 - height, width, height);
  } else {
    text(g, '小狗夥伴', 47, 635, 16, c.accent, true);
  }
  text(g, data.remark, 137, hideAmounts ? 639 : 622, 16, c.ink, true, 351);
  if (!hideAmounts) {
    const amounts = `收入 ${fmtMoney(data.income, false)}　消費 ${fmtMoney(data.consumption, false)}`;
    text(g, amounts, 137, 653, 14, c.muted, false, 351);
  }
}

function loadImage(src: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const image = new Image();
    const finish = (result: HTMLImageElement | null) => {
      window.clearTimeout(timer);
      image.onload = null;
      image.onerror = null;
      resolve(result);
    };
    const timer = window.setTimeout(() => finish(null), 2500);
    image.onload = () => finish(image);
    image.onerror = () => finish(null);
    image.src = src;
  });
}

async function loadCompanion(pose: MonthlyWrapped['companionPose']): Promise<HTMLImageElement | null> {
  const skin = readPetSkin(localStorage);
  const pet = await loadImage(petSpriteUrl(pose, skin));
  if (pet || skin === DEFAULT_PET_SKIN) return pet;
  return loadImage(petSpriteUrl(pose, DEFAULT_PET_SKIN));
}

function action(label: string, style: string): HTMLButtonElement {
  const button = document.createElement('button');
  button.className = `btn ${style}`;
  button.type = 'button';
  button.textContent = label;
  button.disabled = true;
  return button;
}

export function openMonthlyWrapped(ctx: UiContext, scope = resolveActiveLedger(ctx).id): void {
  const yearMonth = getSelectedYearMonth(ctx.state.selectedYear, ctx.state.selectedMonth);
  const title = `${yearMonth} 月度回顧卡`;
  const body = openModal(title);
  const data = buildMonthlyWrapped(ctx.engine.getSnapshot(), getActiveLedgers(ctx), scope, yearMonth, todayInTimeZone());
  const wrap = document.createElement('div');
  wrap.className = 'monthly-wrapped';
  const controls = document.createElement('div');
  controls.className = 'monthly-wrapped-controls';
  const themeField = document.createElement('label');
  themeField.textContent = '底圖';
  const theme = document.createElement('select');
  theme.add(new Option('淺色', 'light'));
  theme.add(new Option('深色', 'dark'));
  themeField.appendChild(theme);
  const privacyField = document.createElement('label');
  const privacy = document.createElement('input');
  privacy.type = 'checkbox';
  privacy.checked = true;
  privacyField.appendChild(privacy);
  privacyField.appendChild(document.createTextNode('隱藏絕對金額'));
  controls.appendChild(themeField);
  controls.appendChild(privacyField);

  const canvas = document.createElement('canvas');
  canvas.setAttribute('role', 'img');
  canvas.setAttribute('aria-label', title);
  canvas.hidden = true;
  const status = document.createElement('p');
  status.className = 'muted';
  status.setAttribute('role', 'status');
  const share = action('分享圖片', 'btn-primary');
  share.hidden = true;
  const download = action('下載 PNG', 'btn-outline');
  const actions = document.createElement('div');
  actions.className = 'monthly-wrapped-controls';
  actions.appendChild(share);
  actions.appendChild(download);
  wrap.appendChild(controls);
  wrap.appendChild(status);
  wrap.appendChild(canvas);
  wrap.appendChild(actions);
  body.appendChild(wrap);

  const companion = Promise.all([document.fonts.ready, loadCompanion(data.companionPose)]).then(([, image]) => image);
  let generation = 0;
  let file: File | null = null;
  const render = async () => {
    const request = ++generation;
    file = null;
    share.disabled = download.disabled = true;
    canvas.hidden = true;
    status.hidden = false;
    status.textContent = '正在產生回顧卡…';
    try {
      const pet = await companion;
      if (request !== generation || !wrap.isConnected) return;
      drawCard(canvas, data, theme.value as WrappedTheme, privacy.checked, pet);
      const blob = await new Promise<Blob>((resolve, reject) => {
        canvas.toBlob((result) => result ? resolve(result) : reject(new Error('產生圖片失敗。')), 'image/png');
      });
      if (request !== generation || !wrap.isConnected) return;
      file = new File([blob], `金流嶼-${yearMonth}-月度回顧.png`, { type: 'image/png' });
      status.hidden = true;
      canvas.hidden = false;
      share.hidden = !canShareFile(file);
      share.disabled = download.disabled = false;
    } catch (error) {
      if (request === generation) status.textContent = error instanceof Error ? error.message : '產生圖片失敗。';
    }
  };
  theme.addEventListener('change', () => void render());
  privacy.addEventListener('change', () => void render());
  download.addEventListener('click', () => {
    if (file) downloadBlob(file, file.name);
  });
  share.addEventListener('click', async () => {
    if (!file) return;
    try {
      await navigator.share({ files: [file], title });
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') return;
      showToast('分享失敗，可使用「下載 PNG」。', 'error');
    }
  });
  void render();
}
