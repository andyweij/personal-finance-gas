/**
 * v2.22.0: 把 6F／5F 的水電明細畫成一張 PNG，方便直接傳給該樓層的房客。
 * 每張只畫 buildUtilitySheet() 給的那一層樓，不會混到另一層。
 * 用 canvas 直接畫（不靠截圖套件），數字一律是真實金額：圖片是要給房客看的，跟畫面上的「隱藏金額」無關。
 */
import { sheetMoney, type UtilitySheet } from '../../../shared/utilitySheet';
import { closeModal, openModal, showToast } from './helpers';

const W = 720;
const PAD = 36;
const FONT = '"PingFang TC","Noto Sans TC","Microsoft JhengHei","Heiti TC","WenQuanYi Zen Hei",system-ui,sans-serif';
const COLOR = {
  page: '#f1f5f9',
  card: '#ffffff',
  border: '#e2e8f0',
  text: '#0f172a',
  muted: '#64748b',
  soft: '#f8fafc',
};
const ACCENT: Record<UtilitySheet['floor'], { main: string; tint: string }> = {
  '6F': { main: '#16a34a', tint: '#ecfdf5' },
  '5F': { main: '#2563eb', tint: '#eff6ff' },
};

const HEADER_H = 128;
const SUMMARY_ROW = 40;
const CARD_HEAD = 76;
const CARD_ROW = 36;
const RENT_H = 58;
const GAP = 18;
const FOOTER_H = 52;

function summaryHeight(s: UtilitySheet): number {
  return s.summary.length ? s.summary.length * SUMMARY_ROW + 28 + GAP : 0;
}

function cardHeight(c: UtilitySheet['cards'][number]): number {
  return CARD_HEAD + c.rows.length * CARD_ROW + 18 + (c.rent ? RENT_H + 8 : 0);
}

export function utilitySheetHeight(s: UtilitySheet): number {
  return PAD + HEADER_H + GAP + summaryHeight(s) + s.cards.reduce((h, c) => h + cardHeight(c) + GAP, 0) + FOOTER_H;
}

function roundRect(g: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number, fill: string, stroke?: string): void {
  g.beginPath();
  g.moveTo(x + r, y);
  g.arcTo(x + w, y, x + w, y + h, r);
  g.arcTo(x + w, y + h, x, y + h, r);
  g.arcTo(x, y + h, x, y, r);
  g.arcTo(x, y, x + w, y, r);
  g.closePath();
  g.fillStyle = fill;
  g.fill();
  if (stroke) {
    g.strokeStyle = stroke;
    g.lineWidth = 1.5;
    g.stroke();
  }
}

function text(g: CanvasRenderingContext2D, s: string, x: number, y: number, size: number, color: string, opts: { bold?: boolean; align?: CanvasTextAlign; maxWidth?: number } = {}): void {
  g.font = `${opts.bold ? '700' : '400'} ${size}px ${FONT}`;
  g.fillStyle = color;
  g.textAlign = opts.align ?? 'left';
  g.textBaseline = 'middle';
  if (opts.maxWidth) g.fillText(s, x, y, opts.maxWidth);
  else g.fillText(s, x, y);
}

function todayLabel(): string {
  const d = new Date();
  return `${d.getFullYear()}/${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')}`;
}

export function drawUtilitySheet(canvas: HTMLCanvasElement, s: UtilitySheet, scale = 2): void {
  const H = utilitySheetHeight(s);
  canvas.width = W * scale;
  canvas.height = H * scale;
  const g = canvas.getContext('2d');
  if (!g) throw new Error('瀏覽器不支援產生圖片');
  g.scale(scale, scale);
  const accent = ACCENT[s.floor];
  const inner = W - PAD * 2;

  g.fillStyle = COLOR.page;
  g.fillRect(0, 0, W, H);

  // 標題
  let y = PAD;
  roundRect(g, PAD, y, inner, HEADER_H, 22, accent.main);
  text(g, s.title, PAD + 28, y + 48, 34, '#ffffff', { bold: true, maxWidth: inner - 56 });
  text(g, `${s.period} 期`, PAD + 28, y + 94, 22, 'rgba(255,255,255,0.88)', { maxWidth: inner - 56 });
  y += HEADER_H + GAP;

  // 5F 整層摘要
  if (s.summary.length) {
    const h = summaryHeight(s) - GAP;
    roundRect(g, PAD, y, inner, h, 18, COLOR.card, COLOR.border);
    let ry = y + 14 + SUMMARY_ROW / 2;
    for (const row of s.summary) {
      text(g, row.label, PAD + 24, ry, 21, COLOR.muted);
      text(g, row.value, W - PAD - 24, ry, 21, COLOR.text, { bold: true, align: 'right', maxWidth: inner - 200 });
      ry += SUMMARY_ROW;
    }
    y += h + GAP;
  }

  // 各房／整層卡片
  for (const c of s.cards) {
    const h = cardHeight(c);
    roundRect(g, PAD, y, inner, h, 18, COLOR.card, COLOR.border);
    roundRect(g, PAD, y, 8, h, 4, accent.main);
    text(g, c.name, PAD + 28, y + CARD_HEAD / 2 + 4, 28, COLOR.text, { bold: true });
    text(g, '應繳水電', W - PAD - 210, y + CARD_HEAD / 2 + 6, 18, COLOR.muted, { align: 'right' });
    text(g, sheetMoney(c.amount), W - PAD - 24, y + CARD_HEAD / 2 + 4, 38, accent.main, { bold: true, align: 'right' });
    g.fillStyle = COLOR.border;
    g.fillRect(PAD + 24, y + CARD_HEAD, inner - 48, 1);
    let ry = y + CARD_HEAD + 8 + CARD_ROW / 2;
    for (const row of c.rows) {
      text(g, row.label, PAD + 28, ry, 20, COLOR.muted);
      text(g, row.value, W - PAD - 24, ry, 20, COLOR.text, { align: 'right', maxWidth: inner - 180 });
      ry += CARD_ROW;
    }
    if (c.rent) {
      const top = y + CARD_HEAD + 8 + c.rows.length * CARD_ROW + 10;
      roundRect(g, PAD + 20, top, inner - 40, RENT_H, 12, accent.tint);
      text(g, `含房租 ${sheetMoney(c.rent.rent)}，共應匯款`, PAD + 38, top + RENT_H / 2, 20, COLOR.text);
      text(g, sheetMoney(c.rent.total), W - PAD - 38, top + RENT_H / 2, 26, accent.main, { bold: true, align: 'right' });
    }
    y += h + GAP;
  }

  text(g, `產生日期 ${todayLabel()}`, W / 2, y + FOOTER_H / 2 - 10, 16, COLOR.muted, { align: 'center' });
}

export function utilitySheetBlob(s: UtilitySheet): Promise<Blob> {
  const canvas = document.createElement('canvas');
  drawUtilitySheet(canvas, s);
  return new Promise((resolve, reject) => {
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('產生圖片失敗'))), 'image/png');
  });
}

function downloadBlob(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

function canShareFile(file: File): boolean {
  try {
    return typeof navigator.share === 'function' && typeof navigator.canShare === 'function' && navigator.canShare({ files: [file] });
  } catch {
    return false;
  }
}

/** 預覽圖片，提供「分享」（手機可直接選 LINE）與「下載」 */
export async function openUtilitySheetPreview(s: UtilitySheet): Promise<void> {
  let blob: Blob;
  try {
    blob = await utilitySheetBlob(s);
  } catch (err) {
    showToast(err instanceof Error ? err.message : '產生圖片失敗', 'error');
    return;
  }
  const file = new File([blob], s.fileName, { type: 'image/png' });
  const url = URL.createObjectURL(blob);

  const body = openModal(`🖼️ ${s.floor} 明細圖片`);
  const wrap = document.createElement('div');
  wrap.className = 'ut-sheet-preview';
  wrap.dataset.floor = s.floor;

  const note = document.createElement('p');
  note.className = 'ut-sheet-note';
  note.textContent =
    s.floor === '6F'
      ? '這張只有 6F 的度數與金額，不含 5F。'
      : '這張只有 5F（A／B／C 房）的度數與金額，不含 6F 與總表。';

  const img = document.createElement('img');
  img.className = 'ut-sheet-img';
  img.alt = `${s.period} 期 ${s.title}`;
  img.src = url;

  const actions = document.createElement('div');
  actions.className = 'ut-sheet-actions';
  if (canShareFile(file)) {
    const share = document.createElement('button');
    share.type = 'button';
    share.className = 'btn btn-primary';
    share.id = 'utSheetShareBtn';
    share.textContent = '📤 分享（LINE…）';
    share.addEventListener('click', async () => {
      try {
        await navigator.share({ files: [file], title: `${s.period} 期 ${s.title}` });
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        showToast('分享失敗，改用下載吧', 'error');
      }
    });
    actions.appendChild(share);
  }
  const dl = document.createElement('button');
  dl.type = 'button';
  dl.className = 'btn btn-outline';
  dl.id = 'utSheetDownloadBtn';
  dl.textContent = '⬇️ 下載圖片';
  dl.addEventListener('click', () => {
    downloadBlob(blob, s.fileName);
    showToast(`已下載 ${s.fileName}`, 'success');
  });
  actions.appendChild(dl);

  const close = document.createElement('button');
  close.type = 'button';
  close.className = 'btn btn-outline';
  close.textContent = '關閉';
  close.addEventListener('click', () => closeModal());
  actions.appendChild(close);

  wrap.appendChild(note);
  wrap.appendChild(img);
  wrap.appendChild(actions);
  body.appendChild(wrap);
  window.setTimeout(() => URL.revokeObjectURL(url), 120_000);
}
