/**
 * v2.8.0: Memo 快速筆記的共用邏輯（伺服器與前端共用，純函式）。
 * 規格見 docs/SDD_memos.md。
 */
import type { Memo, MemoColor } from './types';
import { MEMO_HR_RE, splitTableRow } from './memoMarkdown';

export const MEMO_TITLE_MAX = 80;
export const MEMO_BODY_MAX = 20_000;
export const MEMO_TAG_MAX_LEN = 20;
export const MEMO_TAGS_MAX = 10;
export const MEMO_LINKS_MAX = 20;
export const MEMO_MAX_PER_USER = 500;
export const MEMO_COLORS: readonly MemoColor[] = ['', 'yellow', 'green', 'blue', 'pink', 'gray'];

export interface MemoInput {
  ledgerId: string;
  title: string;
  body: string;
  pinned: boolean;
  color: MemoColor;
  tags: string[];
  linkedCashflowIds: string[];
  sortOrder: number;
}

function parseMaybeJson(v: unknown): unknown {
  if (typeof v !== 'string') return v;
  try {
    return JSON.parse(v);
  } catch {
    return [];
  }
}

export function normalizeMemoColor(v: unknown): MemoColor {
  return MEMO_COLORS.includes(v as MemoColor) ? (v as MemoColor) : '';
}

export function normalizeMemoTags(v: unknown): string[] {
  const arr = parseMaybeJson(v);
  if (!Array.isArray(arr)) return [];
  const out: string[] = [];
  for (const t of arr) {
    if (typeof t !== 'string') continue;
    const tag = t.trim().replace(/^#/, '').slice(0, MEMO_TAG_MAX_LEN);
    if (tag && !out.includes(tag)) out.push(tag);
    if (out.length >= MEMO_TAGS_MAX) break;
  }
  return out;
}

export function normalizeMemoLinks(v: unknown): string[] {
  const arr = parseMaybeJson(v);
  if (!Array.isArray(arr)) return [];
  const out: string[] = [];
  for (const id of arr) {
    if (typeof id !== 'string') continue;
    const s = id.trim().slice(0, 128);
    if (s && !out.includes(s)) out.push(s);
    if (out.length >= MEMO_LINKS_MAX) break;
  }
  return out;
}

/** 驗證並整理 memo 輸入；內文超過上限時丟出錯誤（不截斷，避免默默丟失內容） */
export function validateMemoInput(p: Record<string, unknown>): MemoInput {
  const body = typeof p.body === 'string' ? p.body.replace(/\r\n?/g, '\n') : '';
  if (body.length > MEMO_BODY_MAX) {
    throw new Error(`Memo 內文最多 ${MEMO_BODY_MAX.toLocaleString('en-US')} 字，目前 ${body.length.toLocaleString('en-US')} 字。`);
  }
  const title = typeof p.title === 'string' ? p.title.replace(/[\r\n]+/g, ' ').trim().slice(0, MEMO_TITLE_MAX) : '';
  const ledgerId = typeof p.ledgerId === 'string' && p.ledgerId.trim() ? p.ledgerId.trim() : 'default';
  const sortOrder = Number(p.sortOrder);
  return {
    ledgerId,
    title,
    body,
    pinned: p.pinned === true || p.pinned === 1,
    color: normalizeMemoColor(p.color),
    tags: normalizeMemoTags(p.tags),
    linkedCashflowIds: normalizeMemoLinks(p.linkedCashflowIds),
    sortOrder: Number.isFinite(sortOrder) ? Math.round(sortOrder) : 0,
  };
}

/** 列表排序：置頂在前，其餘依更新時間新到舊 */
export function compareMemos(a: Memo, b: Memo): number {
  if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
  return String(b.updatedAt).localeCompare(String(a.updatedAt)) || a.id.localeCompare(b.id);
}

export function liveMemos(memos: readonly Memo[] | undefined): Memo[] {
  return (memos || []).filter((m) => !m.deletedAt).sort(compareMemos);
}

/** 某筆流水帳被哪些 memo 連結（前端反查，不需要伺服器查詢） */
export function memosForCashflow(memos: readonly Memo[] | undefined, cashflowId: string): Memo[] {
  return liveMemos(memos).filter((m) => m.linkedCashflowIds.includes(cashflowId));
}

/** 流水帳 id → 連結它的 memo（給明細列表一次建好，避免每列都掃一次） */
export function buildCashflowMemoIndex(memos: readonly Memo[] | undefined): Map<string, Memo[]> {
  const index = new Map<string, Memo[]>();
  for (const m of liveMemos(memos)) {
    for (const id of m.linkedCashflowIds) {
      const list = index.get(id);
      if (list) list.push(m);
      else index.set(id, [m]);
    }
  }
  return index;
}

/** 去掉 Markdown 記號的一行文字 */
export function stripMemoInline(line: string): string {
  if (MEMO_HR_RE.test(line)) return '';
  // v2.66.0: 表格列只留儲存格文字；分隔列（| --- |）變成空字串
  if (/^\s*\|/.test(line)) {
    const cells = splitTableRow(line).filter((c) => c && !/^:?-+:?$/.test(c));
    return cells.map((c) => stripMemoInline(c.replace(/\\\|/g, '|'))).filter(Boolean).join(' · ');
  }
  return line
    .replace(/^\s*#{1,6}\s+/, '')
    .replace(/\s+>\s*$/, '')
    .replace(/^\s*>\s?/, '')
    .replace(/^\s*(?:[-*]\s+\[[ xX]\]\s+|[-*]\s+|\d+[.、]\s*)/, '')
    .replace(/\*\*(.+?)\*\*/g, '$1')
    .replace(/~~(.+?)~~/g, '$1')
    .replace(/\*(.+?)\*/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .trim();
}

/** 「複製文字」與 📋 快速複製用的純文字：有標題時以 `# 標題` 開頭，空白行後接內文 */
export function memoCopyText(memo: Pick<Memo, 'title' | 'body'>): string {
  const title = memo.title.trim();
  return title ? `# ${title}\n\n${memo.body}` : memo.body;
}

/** 沒有標題時，用內文第一行有字的內容當標題 */
export function memoDisplayTitle(memo: Pick<Memo, 'title' | 'body'>): string {
  if (memo.title.trim()) return memo.title.trim();
  for (const line of memo.body.split('\n')) {
    const t = stripMemoInline(line);
    if (t) return t.slice(0, MEMO_TITLE_MAX);
  }
  return '未命名 Memo';
}

export type MemoPreviewLine =
  | { kind: 'task'; text: string; done: boolean; lineIndex: number }
  | { kind: 'bullet'; text: string }
  | { kind: 'text'; text: string };

/**
 * 卡片摘要：內文前幾行（略過與標題相同的第一行、空行、分隔線）。
 * 待辦保留勾選狀態與行號，讓首頁卡片可以直接勾選。
 */
export function memoPreviewLines(memo: Pick<Memo, 'title' | 'body'>, max = 3): MemoPreviewLine[] {
  const out: MemoPreviewLine[] = [];
  const title = memoDisplayTitle(memo);
  let skippedTitle = memo.title.trim() !== '';
  const lines = memo.body.split('\n');
  for (let i = 0; i < lines.length && out.length < max; i++) {
    const raw = lines[i];
    if (!raw.trim() || MEMO_HR_RE.test(raw)) continue;
    const task = raw.match(/^\s*[-*]\s+\[([ xX])\]\s+(.*)$/);
    if (task) {
      out.push({ kind: 'task', text: stripMemoInline(task[2]), done: task[1] !== ' ', lineIndex: i });
      continue;
    }
    const text = stripMemoInline(raw);
    if (!text) continue;
    if (!skippedTitle && text === title) {
      skippedTitle = true;
      continue;
    }
    skippedTitle = true;
    out.push(/^\s*(?:[-*]\s+|\d+[.、]\s*)/.test(raw) ? { kind: 'bullet', text } : { kind: 'text', text });
  }
  return out;
}

/** v2.67.0: 把選取的文字當成數字（可以有千分位、$、NT$、元）；不是數字時回傳 null */
export function parseMemoNumber(text: string): number | null {
  const t = text.trim().replace(/^(?:NT\$|\$)/i, '').replace(/元$/, '').replace(/,/g, '').trim();
  if (!/^-?\d+(?:\.\d+)?$/.test(t)) return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
}
