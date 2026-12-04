import { describe, expect, it } from 'vitest';
import { computeUtilityBill, type UtilityComputeInput } from '../shared/rentUtility';
import { buildUtilitySheet, utilitySheetText } from '../shared/utilitySheet';

const d: UtilityComputeInput = {
  prevTotal: 59341,
  curTotal: 61261,
  prev6F: 6607,
  cur6F: 7762,
  totalElec: 8214,
  totalWater: 494,
  f6People: 2,
  f5People: 3,
  prevA: 9826,
  curA: 105,
  prevB: 5732,
  curB: 5852,
  prevC: 6295,
  curC: 6374,
};
const r = computeUtilityBill(d);
const rents = { rent6F: 18000, rentA: 9000, rentB: 0, rentC: 0 };

function fmt(v: number): string {
  return v.toLocaleString('zh-TW');
}

describe('utility floor sheets (v2.22.0)', () => {
  it('builds a 6F sheet without any 5F or main-meter numbers', () => {
    const s = buildUtilitySheet('6F', '11509', d, r, rents);
    expect(s.cards).toHaveLength(1);
    expect(s.cards[0].amount).toBe(Math.round(r.f6Total));
    expect(s.cards[0].rent).toEqual({ rent: 18000, total: Math.round(r.f6Total) + 18000 });
    expect(s.fileName).toBe('utility-11509-6F.png');
    const text = utilitySheetText(s);
    expect(text).toContain('6607 → 7762');
    for (const leak of ['5F', 'A 房', 'B 房', 'C 房', '9826', '5732', '6295', String(d.curTotal), fmt(d.totalElec), fmt(r.f5Elec), '9,000']) {
      expect(text).not.toContain(leak);
    }
  });

  it('builds a 5F sheet without any 6F or main-meter numbers', () => {
    const s = buildUtilitySheet('5F', '11509', d, r, rents);
    expect(s.cards.map((c) => c.name)).toEqual(['A 房', 'B 房', 'C 房']);
    expect(s.cards[0].amount).toBe(Math.round(r.aTotal));
    expect(s.cards[0].rent?.total).toBe(Math.round(r.aTotal) + 9000);
    expect(s.cards[1].rent).toBeUndefined();
    expect(s.fileName).toBe('utility-11509-5F.png');
    const text = utilitySheetText(s);
    expect(text).toContain('9826 → 105（279 度）');
    for (const leak of ['6F', '6607', '7762', String(d.curTotal), String(d.prevTotal), fmt(d.totalElec), fmt(r.f6Elec), fmt(Math.round(r.f6Total)), '18,000']) {
      expect(text).not.toContain(leak);
    }
  });

  it('sanitises the period for file names', () => {
    expect(buildUtilitySheet('6F', ' 115/09 ', d, r, rents).fileName).toBe('utility-115-09-6F.png');
    expect(buildUtilitySheet('5F', '', d, r, rents).period).toBe('本期');
    expect(buildUtilitySheet('5F', '本期', d, r, rents).fileName).toBe('utility-5F.png');
  });
});
