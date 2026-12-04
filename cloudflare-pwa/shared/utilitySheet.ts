/**
 * v2.22.0: 水電分攤「匯出圖片」的內容。
 * 6F 與 5F 各自一張，彼此不含對方的度數或金額：
 * - 6F 那張只有 6F 電表、6F 電費水費（平均電價本來就寫在 6F 的 LINE 明細裡）。
 * - 5F 那張只有 5F 總用電與 A/B/C 三房，不放總表、總電費或 6F 的任何數字，避免反推出 6F。
 * 這裡只產生文字資料，畫圖交給 web/src/ui/utilitySheetImage.ts。
 */
import type { RentUtilityRents } from './types';
import type { UtilityComputeInput, UtilityComputeResult } from './rentUtility';

export type UtilityFloor = '6F' | '5F';

export interface UtilitySheetRow {
  label: string;
  value: string;
}

export interface UtilitySheetCard {
  name: string;
  /** 應繳水電（整數元） */
  amount: number;
  rows: UtilitySheetRow[];
  /** 有設定房租才有：房租與含房租應匯款 */
  rent?: { rent: number; total: number };
}

export interface UtilitySheet {
  floor: UtilityFloor;
  title: string;
  period: string;
  summary: UtilitySheetRow[];
  cards: UtilitySheetCard[];
  fileName: string;
}

type Rents = Pick<RentUtilityRents, 'rent6F' | 'rentA' | 'rentB' | 'rentC'>;

function n(v: number, digits = 0): string {
  if (!Number.isFinite(v)) return '-';
  return v.toLocaleString('zh-TW', { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

export function sheetMoney(v: number, digits = 0): string {
  return Number.isFinite(v) ? `$${n(v, digits)}` : '-';
}

/** 檔名只用英數：部分瀏覽器遇到中文檔名會改成 "download" */
function sheetFileName(period: string, floor: UtilityFloor): string {
  const p = period.replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 20);
  return p ? `utility-${p}-${floor}.png` : `utility-${floor}.png`;
}

function rentOf(amount: number, rent: number): UtilitySheetCard['rent'] {
  return rent > 0 ? { rent, total: amount + rent } : undefined;
}

export function buildUtilitySheet(
  floor: UtilityFloor,
  period: string,
  d: UtilityComputeInput,
  r: UtilityComputeResult,
  rents: Rents
): UtilitySheet {
  const p = period.trim() || '本期';
  if (floor === '6F') {
    const amount = Math.round(r.f6Total);
    return {
      floor,
      title: '6F 水電費明細',
      period: p,
      summary: [],
      cards: [
        {
          name: '6F',
          amount,
          rows: [
            { label: '電表', value: `${d.prev6F} → ${d.cur6F}` },
            { label: '用電度數', value: `${n(r.f6Kwh)} 度` },
            { label: '平均電價', value: `${n(r.avgRate, 2)} 元/度` },
            { label: '電費', value: sheetMoney(r.f6Elec) },
            { label: '水費', value: sheetMoney(r.f6Water) },
          ],
          rent: rentOf(amount, rents.rent6F),
        },
      ],
      fileName: sheetFileName(period, '6F'),
    };
  }

  const rooms = [
    { name: 'A 房', prev: d.prevA, cur: d.curA, kwh: r.aKwh, priv: r.aPriv, total: r.aTotal, rent: rents.rentA },
    { name: 'B 房', prev: d.prevB, cur: d.curB, kwh: r.bKwh, priv: r.bPriv, total: r.bTotal, rent: rents.rentB },
    { name: 'C 房', prev: d.prevC, cur: d.curC, kwh: r.cKwh, priv: r.cPriv, total: r.cTotal, rent: rents.rentC },
  ];
  return {
    floor,
    title: '5F 水電費明細',
    period: p,
    summary: [
      { label: '5F 總用電', value: `${n(r.f5Kwh)} 度` },
      { label: '5F 電費', value: sheetMoney(r.f5Elec) },
      { label: '平均電價', value: `${n(r.f5Rate, 2)} 元/度` },
      { label: '公用電', value: `${n(r.pubKwh)} 度（每房 ${sheetMoney(r.pubEachElec)}）` },
      { label: '水費', value: `每房 ${sheetMoney(r.waterEach)}` },
    ],
    cards: rooms.map((room) => {
      const amount = Math.round(room.total);
      return {
        name: room.name,
        amount,
        rows: [
          { label: '電表', value: `${room.prev} → ${room.cur}（${n(room.kwh)} 度）` },
          { label: '私人電費', value: sheetMoney(room.priv, 1) },
          { label: '公用電費', value: sheetMoney(r.pubEachElec, 1) },
          { label: '分攤水費', value: sheetMoney(r.waterEach) },
        ],
        rent: rentOf(amount, room.rent),
      };
    }),
    fileName: sheetFileName(period, '5F'),
  };
}

/** 圖片裡出現的所有文字（測試用來確認兩層樓沒有混在一起） */
export function utilitySheetText(s: UtilitySheet): string {
  const parts = [s.title, s.period];
  for (const row of s.summary) parts.push(row.label, row.value);
  for (const c of s.cards) {
    parts.push(c.name, sheetMoney(c.amount));
    for (const row of c.rows) parts.push(row.label, row.value);
    if (c.rent) parts.push(sheetMoney(c.rent.rent), sheetMoney(c.rent.total));
  }
  return parts.join('\n');
}
