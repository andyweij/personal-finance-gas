/**
 * v2.16.0: 拍照記帳 —— 在手機上先把照片縮小、轉成 JPEG，再交給 AI。
 *
 * 收據的字很小，長邊保留 1600px；檔案太大時再縮小重試。用 <img> 解碼（相機照片的方向會自動轉正，
 * iPhone 的 HEIC 也能讀），畫到 canvas 後輸出 JPEG。照片只在記帳當下送出，不會存進帳本或伺服器。
 */
import { AI_IMAGE_MAX_BASE64, type AiQuickEntryImage } from '../../../shared/aiQuickEntry';

const ATTEMPTS: Array<{ edge: number; quality: number }> = [
  { edge: 1600, quality: 0.82 },
  { edge: 1280, quality: 0.75 },
  { edge: 1024, quality: 0.7 },
];

export interface PreparedImage extends AiQuickEntryImage {
  /** data: URL of the shrunk JPEG, for the thumbnail */
  previewUrl: string;
}

function loadImage(file: Blob): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('這張圖片無法讀取，請換一張（支援一般相片格式）。'));
    };
    img.src = url;
  });
}

export async function prepareReceiptImage(file: Blob): Promise<PreparedImage> {
  if (file.type && !file.type.startsWith('image/')) throw new Error('請選擇圖片檔。');
  const img = await loadImage(file);
  const w0 = img.naturalWidth;
  const h0 = img.naturalHeight;
  if (!w0 || !h0) throw new Error('這張圖片無法讀取，請換一張。');
  for (const { edge, quality } of ATTEMPTS) {
    const scale = Math.min(1, edge / Math.max(w0, h0));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(w0 * scale));
    canvas.height = Math.max(1, Math.round(h0 * scale));
    const g = canvas.getContext('2d');
    if (!g) throw new Error('這台裝置無法處理照片。');
    g.fillStyle = '#fff'; // transparent PNG screenshots → white, not black
    g.fillRect(0, 0, canvas.width, canvas.height);
    g.drawImage(img, 0, 0, canvas.width, canvas.height);
    const url = canvas.toDataURL('image/jpeg', quality);
    const data = url.slice(url.indexOf(',') + 1);
    if (data.length <= AI_IMAGE_MAX_BASE64) return { mimeType: 'image/jpeg', data, previewUrl: url };
  }
  throw new Error('照片太大了，請裁切後再試。');
}
