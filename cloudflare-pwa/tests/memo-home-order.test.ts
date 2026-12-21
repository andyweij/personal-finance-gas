/**
 * v2.75.0（Pkg MM1）: 簡潔版首頁置頂 Memo 順序凍結、slot 建置與頁碼定位單元測試。
 * 規格見 docs/SDD_home_pinned_memo_carousel.md §6.1。
 */
import { describe, expect, it } from 'vitest';
import {
  HOME_PINNED_MAX,
  buildHomeMemoSlots,
  orderHomePinnedMemos,
  resolveHomeMemoPage,
} from '../shared/memo';
import type { Memo } from '../shared/types';

function makeMemo(id: string, overrides: Partial<Memo> = {}): Memo {
  return {
    id,
    ledgerId: 'default',
    title: `Memo ${id}`,
    body: '',
    pinned: true,
    color: '',
    tags: [],
    linkedCashflowIds: [],
    sortOrder: 0,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    version: 1,
    deletedAt: null,
    ...overrides,
  };
}

describe('orderHomePinnedMemos', () => {
  it('1. returns pinned live memos sorted by updatedAt desc when previousOrder is empty', () => {
    const memos = [
      makeMemo('a', { updatedAt: '2026-01-01T00:00:00.000Z' }),
      makeMemo('b', { updatedAt: '2026-01-03T00:00:00.000Z' }),
      makeMemo('c', { updatedAt: '2026-01-02T00:00:00.000Z' }),
    ];
    expect(orderHomePinnedMemos(memos, []).map((m) => m.id)).toEqual(['b', 'c', 'a']);
  });

  it('2. excludes unpinned and deleted memos', () => {
    const memos = [
      makeMemo('a', { pinned: true, deletedAt: null }),
      makeMemo('b', { pinned: false, deletedAt: null }),
      makeMemo('c', { pinned: true, deletedAt: '2026-01-02T00:00:00.000Z' }),
    ];
    expect(orderHomePinnedMemos(memos, ['b', 'c', 'a']).map((m) => m.id)).toEqual(['a']);
  });

  it('3. freezes previousOrder even when a later memo gets a newer updatedAt', () => {
    const memos = [
      makeMemo('a', { updatedAt: '2026-01-01T00:00:00.000Z' }),
      makeMemo('b', { updatedAt: '2026-01-02T00:00:00.000Z' }),
      makeMemo('c', { updatedAt: '2026-01-10T00:00:00.000Z' }),
    ];
    expect(orderHomePinnedMemos(memos, ['a', 'b', 'c']).map((m) => m.id)).toEqual(['a', 'b', 'c']);
  });

  it('4. places newly pinned memos at the front sorted by compareMemos', () => {
    const memos = [
      makeMemo('a', { updatedAt: '2026-01-01T00:00:00.000Z' }),
      makeMemo('b', { updatedAt: '2026-01-02T00:00:00.000Z' }),
      makeMemo('c', { updatedAt: '2026-01-03T00:00:00.000Z' }),
      makeMemo('d', { updatedAt: '2026-01-04T00:00:00.000Z' }),
    ];
    expect(orderHomePinnedMemos(memos, ['a', 'b', 'c']).map((m) => m.id)).toEqual(['d', 'a', 'b', 'c']);
  });

  it('5. removes unpinned memo while keeping the rest in order', () => {
    const memos = [
      makeMemo('a', { updatedAt: '2026-01-01T00:00:00.000Z' }),
      makeMemo('b', { pinned: false, updatedAt: '2026-01-05T00:00:00.000Z' }),
      makeMemo('c', { updatedAt: '2026-01-03T00:00:00.000Z' }),
    ];
    expect(orderHomePinnedMemos(memos, ['a', 'b', 'c']).map((m) => m.id)).toEqual(['a', 'c']);
  });

  it('6. ignores non-existent ids in previousOrder without throwing', () => {
    const memos = [makeMemo('a'), makeMemo('b')];
    expect(orderHomePinnedMemos(memos, ['missing-1', 'b', 'missing-2', 'a']).map((m) => m.id)).toEqual(['b', 'a']);
  });

  it('7. returns all 25 pinned memos without truncating', () => {
    const memos = Array.from({ length: 25 }, (_, i) =>
      makeMemo(`m${i + 1}`, { updatedAt: `2026-01-${String(i + 1).padStart(2, '0')}T00:00:00.000Z` })
    );
    expect(orderHomePinnedMemos(memos, [])).toHaveLength(25);
  });

  it('8. keeps full order stable across repeated renders with 25 memos', () => {
    const memos = Array.from({ length: 25 }, (_, i) =>
      makeMemo(`m${i + 1}`, { updatedAt: `2026-01-${String(i + 1).padStart(2, '0')}T00:00:00.000Z` })
    );
    const order1 = orderHomePinnedMemos(memos, []);
    const order2 = orderHomePinnedMemos(memos, order1.map((m) => m.id));
    const order3 = orderHomePinnedMemos(memos, order2.map((m) => m.id));

    expect(order2.map((m) => m.id)).toEqual(order1.map((m) => m.id));
    expect(order3.map((m) => m.id)).toEqual(order1.map((m) => m.id));
    expect(order2.slice(0, HOME_PINNED_MAX).map((m) => m.id)).toEqual(order1.slice(0, HOME_PINNED_MAX).map((m) => m.id));
    expect(order3.slice(0, HOME_PINNED_MAX).map((m) => m.id)).toEqual(order1.slice(0, HOME_PINNED_MAX).map((m) => m.id));
  });
});

describe('buildHomeMemoSlots & resolveHomeMemoPage', () => {
  const makeList = (n: number) => Array.from({ length: n }, (_, i) => makeMemo(`m${i + 1}`));

  it('9. computes slot counts and page counts accurately', () => {
    const slots20 = buildHomeMemoSlots(makeList(20), HOME_PINNED_MAX);
    expect(slots20).toHaveLength(20);
    expect(Math.ceil(slots20.length / 2)).toBe(10);
    expect(slots20.at(-1)?.kind).toBe('memo');

    const slots21 = buildHomeMemoSlots(makeList(21), HOME_PINNED_MAX);
    expect(slots21).toHaveLength(21);
    expect(Math.ceil(slots21.length / 2)).toBe(11);
    expect(slots21.at(-1)).toEqual({ kind: 'more', count: 1 });

    const slots25 = buildHomeMemoSlots(makeList(25), HOME_PINNED_MAX);
    expect(slots25).toHaveLength(21);
    expect(Math.ceil(slots25.length / 2)).toBe(11);
    expect(slots25.at(-1)).toEqual({ kind: 'more', count: 5 });

    expect(Math.ceil(buildHomeMemoSlots(makeList(3), HOME_PINNED_MAX).length / 2)).toBe(2);
    expect(Math.ceil(buildHomeMemoSlots(makeList(5), HOME_PINNED_MAX).length / 2)).toBe(3);
  });

  it('10. stays on page 11 (index 10) when anchor is more and N stays 21', () => {
    const slots = buildHomeMemoSlots(makeList(21), HOME_PINNED_MAX);
    expect(resolveHomeMemoPage(slots, { kind: 'more' }, 10)).toBe(10);
  });

  it('11. clamps to page 10 (index 9) when anchor is more and N drops from 21 to 20', () => {
    const slots = buildHomeMemoSlots(makeList(20), HOME_PINNED_MAX);
    expect(resolveHomeMemoPage(slots, { kind: 'more' }, 10)).toBe(9);
  });

  it('12. falls back to lastPage (clamped) when anchored memo is unpinned', () => {
    const slots = buildHomeMemoSlots(makeList(4), HOME_PINNED_MAX);
    // lastPage 1 is still valid (2 pages: 0, 1)
    expect(resolveHomeMemoPage(slots, { kind: 'memo', id: 'unpinned' }, 1)).toBe(1);
    // lastPage 5 exceeds max page index 1, so clamp to 1
    expect(resolveHomeMemoPage(slots, { kind: 'memo', id: 'unpinned' }, 5)).toBe(1);
  });
});
