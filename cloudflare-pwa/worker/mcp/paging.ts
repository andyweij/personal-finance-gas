/**
 * Pkg N (docs/SDD_mcp_server.md §6.2): paging shared by the list tools. A result is never cut off silently — every
 * page says how many items exist and how to get the rest.
 */
import { sha256Hex } from '../auth';
import { McpToolError, type McpToolContext } from './data';

/** Below Claude Code's default limit of 25,000 tokens per tool result */
export const MAX_OUTPUT_CHARS = 20_000;
export const DEFAULT_PAGE_SIZE = 50;
export const MAX_PAGE_SIZE = 100;

/** Values of the last item returned, in sort order. Together they identify exactly one item. */
export type SortKey = Array<string | number>;

interface Cursor {
  v: 1;
  /** Hash of the query; a cursor only continues the query that produced it */
  q: string;
  /** "Today" of the first page */
  d: string;
  /** user_sync_state.change_seq of the first page */
  s: number;
  k: SortKey;
}

export interface PageInfo {
  total_count: number;
  returned_count: number;
  has_more: boolean;
  next_cursor: string | null;
}

export async function hashQuery(tool: string, query: Record<string, unknown>): Promise<string> {
  const entries = Object.entries(query).filter(([, v]) => v !== undefined).sort(([a], [b]) => (a < b ? -1 : 1));
  return (await sha256Hex(JSON.stringify([tool, entries]))).slice(0, 16);
}

function encodeCursor(cursor: Cursor): string {
  const bytes = new TextEncoder().encode(JSON.stringify(cursor));
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

const BAD_CURSOR = 'cursor 格式不正確。請不要帶 cursor，從第一頁重新查詢。';

/** Checks everything that can be checked before the data is read. `keyTypes` describes the tool's sort key. */
export function decodeCursor(
  raw: string | undefined,
  expected: { ctx: McpToolContext; queryHash: string; keyTypes: Array<'string' | 'number'> }
): Cursor | null {
  if (raw === undefined) return null;
  let cursor: Cursor;
  try {
    const binary = atob(raw.replace(/-/g, '+').replace(/_/g, '/'));
    cursor = JSON.parse(new TextDecoder().decode(Uint8Array.from(binary, (ch) => ch.charCodeAt(0)))) as Cursor;
  } catch {
    throw new McpToolError(BAD_CURSOR);
  }
  const { keyTypes } = expected;
  if (
    !cursor || cursor.v !== 1 || typeof cursor.s !== 'number' || !Array.isArray(cursor.k) ||
    cursor.k.length !== keyTypes.length || cursor.k.some((value, i) => typeof value !== keyTypes[i])
  ) {
    throw new McpToolError(BAD_CURSOR);
  }
  if (cursor.q !== expected.queryHash) {
    throw new McpToolError('查詢條件與 cursor 不符。換頁時條件必須相同；要改條件請不要帶 cursor，從第一頁重新查詢。');
  }
  if (cursor.d !== expected.ctx.today) {
    throw new McpToolError('換頁期間已跨日，結果可能不同。請不要帶 cursor，從第一頁重新查詢。');
  }
  return cursor;
}

/** The change counter is read together with the data, so it can only be compared afterwards. */
export function assertUnchanged(cursor: Cursor | null, changeSeq: number): void {
  if (cursor && cursor.s !== changeSeq) {
    throw new McpToolError('換頁期間資料已變更。請不要帶 cursor，從第一頁重新查詢。');
  }
}

/** Two items with the same key could be skipped between pages, so refuse instead of returning an incomplete list. */
export function assertUniqueKeys(tool: string, keys: SortKey[]): void {
  const duplicates = keys.length - new Set(keys.map((k) => JSON.stringify(k))).size;
  if (duplicates === 0) return;
  console.error('[mcp] duplicate sort keys:', tool, duplicates);
  throw new McpToolError('暫時無法完整列出結果，請改用其他條件查詢。');
}

export function compareKeys(a: SortKey, b: SortKey): number {
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1;
  }
  return 0;
}

/**
 * Builds one page, with fewer items when the text would be too long.
 *
 * @param candidates items after the cursor; one more than `limit` is enough to know whether there are more
 * @param build assembles the complete output for a page
 */
export function buildPage<T, O extends object>(opts: {
  ctx: McpToolContext;
  queryHash: string;
  changeSeq: number;
  candidates: T[];
  limit: number;
  totalCount: number;
  keyOf: (item: T) => SortKey;
  build: (items: T[], page: PageInfo) => O;
}): O {
  const { candidates } = opts;
  let count = Math.min(opts.limit, candidates.length);
  for (;;) {
    const items = candidates.slice(0, count);
    const hasMore = candidates.length > count;
    const output = opts.build(items, {
      total_count: opts.totalCount,
      returned_count: count,
      has_more: hasMore,
      next_cursor: hasMore
        ? encodeCursor({ v: 1, q: opts.queryHash, d: opts.ctx.today, s: opts.changeSeq, k: opts.keyOf(items[count - 1]) })
        : null,
    });
    const length = JSON.stringify(output).length;
    if (length <= MAX_OUTPUT_CHARS) return output;
    if (count <= 1) throw new McpToolError('單筆資料過長，無法回傳。請縮小查詢範圍。');
    count = Math.max(1, Math.min(count - 1, Math.floor((count * MAX_OUTPUT_CHARS) / length)));
  }
}
