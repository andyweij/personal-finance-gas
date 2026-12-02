import { describe, expect, it } from 'vitest';
import {
  computeCashSplit,
  formatCashSplitText,
  normalizeCashSplitState,
  removeCashSplitPerson,
  type CashSplitState,
} from '../shared/cashSplit';

function makeState(partial: Partial<CashSplitState> = {}): CashSplitState {
  return {
    version: 1,
    total: 0,
    persons: ['A', 'B', 'C', 'D'].map((n) => ({ id: n, name: n, included: true })),
    items: [],
    ...partial,
  };
}

const payout = (r: ReturnType<typeof computeCashSplit>) => Object.fromEntries(r.persons.map((p) => [p.personId, p.payout]));

describe('現金分配計算機', () => {
  it('沒有項目時主金額直接平分', () => {
    const r = computeCashSplit(makeState({ total: 10000 }));
    expect(payout(r)).toEqual({ A: 2500, B: 2500, C: 2500, D: 2500 });
    expect(r.payoutSum).toBe(10000);
  });

  it('項目只由勾選的人分擔', () => {
    const r = computeCashSplit(
      makeState({
        total: 10000,
        items: [
          { id: 'i1', name: '清潔費', amount: 400, bearerIds: ['A', 'B'], enabled: true },
          { id: 'i2', name: '油錢', amount: 300, bearerIds: ['C'], enabled: true },
          { id: 'i3', name: '餐費', amount: 800, bearerIds: ['A', 'B', 'C', 'D'], enabled: true },
        ],
      })
    );
    expect(payout(r)).toEqual({ A: 2100, B: 2100, C: 2000, D: 2300 });
    expect(r.appliedItemsTotal).toBe(1500);
    expect(r.payoutSum).toBe(8500);
  });

  it('未參與的人不分錢也不分擔，項目改由其餘勾選者分擔', () => {
    const s = makeState({
      total: 9000,
      items: [{ id: 'i1', name: '雜支', amount: 600, bearerIds: ['A', 'D'], enabled: true }],
    });
    s.persons[3].included = false; // D
    const r = computeCashSplit(s);
    expect(r.participantCount).toBe(3);
    expect(payout(r)).toEqual({ A: 2400, B: 3000, C: 3000 });
  });

  it('停用的項目不扣除；沒有分擔者的項目列為未指定且不扣除', () => {
    const r = computeCashSplit(
      makeState({
        total: 4000,
        items: [
          { id: 'i1', name: '停用', amount: 999, bearerIds: ['A'], enabled: false },
          { id: 'i2', name: '沒人分', amount: 200, bearerIds: [], enabled: true },
        ],
      })
    );
    expect(payout(r)).toEqual({ A: 1000, B: 1000, C: 1000, D: 1000 });
    expect(r.unassignedItems).toEqual([{ itemId: 'i2', itemName: '沒人分', amount: 200 }]);
  });

  it('除不盡時用最大餘數法分配尾差，合計剛好等於主金額扣掉費用', () => {
    const s = makeState({
      total: 10000,
      persons: ['A', 'B', 'C'].map((n) => ({ id: n, name: n, included: true })),
      items: [{ id: 'i1', name: '費用', amount: 100, bearerIds: ['A', 'B', 'C'], enabled: true }],
    });
    const r = computeCashSplit(s);
    expect(r.payoutSum).toBe(9900);
    expect(r.persons.map((p) => p.payout).sort()).toEqual([3300, 3300, 3300]);

    const r2 = computeCashSplit({ ...s, total: 10001, items: [] });
    expect(r2.payoutSum).toBe(10001);
    expect(r2.persons.map((p) => p.payout)).toEqual([3334, 3334, 3333]);
    expect(r2.persons.filter((p) => p.adjustment !== 0)).toHaveLength(1);
  });

  it('扣除超過可分得金額時為負數（代表要補錢）', () => {
    const r = computeCashSplit(
      makeState({
        total: 1000,
        items: [{ id: 'i1', name: '大額', amount: 600, bearerIds: ['A'], enabled: true }],
      })
    );
    expect(payout(r).A).toBe(-350);
    expect(r.payoutSum).toBe(400);
  });

  it('沒有參與者時不會出錯', () => {
    const s = makeState({ total: 1000 });
    s.persons.forEach((p) => (p.included = false));
    const r = computeCashSplit(s);
    expect(r.participantCount).toBe(0);
    expect(r.persons).toEqual([]);
  });

  it('刪除人員會一併移出分擔名單', () => {
    const s = removeCashSplitPerson(
      makeState({ items: [{ id: 'i1', name: 'x', amount: 1, bearerIds: ['A', 'B'], enabled: true }] }),
      'A'
    );
    expect(s.persons.map((p) => p.id)).toEqual(['B', 'C', 'D']);
    expect(s.items[0].bearerIds).toEqual(['B']);
  });

  it('壞掉的儲存資料會被整理成合法狀態', () => {
    expect(normalizeCashSplitState(null).persons).toEqual([]);
    const s = normalizeCashSplitState({
      total: '1500',
      persons: [{ id: 'A', name: ' 小明 ' }, { id: 'A', name: '重複' }, { name: '沒 id' }, 'x'],
      items: [{ id: 'i1', name: '費用', amount: 'abc', bearerIds: ['A', 'ghost', 'A'] }],
    });
    expect(s.total).toBe(1500);
    expect(s.persons).toEqual([{ id: 'A', name: '小明', included: true }]);
    expect(s.items[0]).toEqual({ id: 'i1', name: '費用', amount: 0, bearerIds: ['A'], enabled: true });
  });

  it('結算文字包含每人實得與扣除明細', () => {
    const txt = formatCashSplitText(
      computeCashSplit(
        makeState({ total: 10000, items: [{ id: 'i1', name: '清潔費', amount: 400, bearerIds: ['A', 'B'], enabled: true }] })
      )
    );
    expect(txt).toContain('▸ A：2,300 元');
    expect(txt).toContain('− 清潔費 200');
    expect(txt).toContain('合計發出：9,600 元');
  });
});
