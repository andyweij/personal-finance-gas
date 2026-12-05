/**
 * v2.34.0 (Pkg A)：定存期限——到期日計算、狀態判定、驗證規則。
 */
import { describe, expect, it } from 'vitest';
import {
  daysBetweenYmd,
  formatTimeDepositLabel,
  timeDepositMaturity,
  timeDepositStatus,
} from '../shared/timeDeposit';
import { mergeAssetBankFields, validateAssetInput } from '../shared/validation';

const cash = { itemName: '台幣定存', majorType: '資產', subCategory: '定存/現金', quantityOrAmount: 100000, unitPrice: 1 };

describe('timeDepositMaturity', () => {
  it('adds months and clamps to the end of shorter months', () => {
    expect(timeDepositMaturity('2026-08-31', 6)).toBe('2027-02-28');
    expect(timeDepositMaturity('2027-08-31', 6)).toBe('2028-02-29');
    expect(timeDepositMaturity('2026-01-31', 1)).toBe('2026-02-28');
    expect(timeDepositMaturity('2026-03-15', 3)).toBe('2026-06-15');
  });

  it('crosses years', () => {
    expect(timeDepositMaturity('2026-11-05', 3)).toBe('2027-02-05');
    expect(timeDepositMaturity('2026-12-05', 12)).toBe('2027-12-05');
    expect(timeDepositMaturity('2026-12-05', 120)).toBe('2036-12-05');
  });

  it('counts days between dates', () => {
    expect(daysBetweenYmd('2026-12-05', '2027-02-28')).toBe(85);
    expect(daysBetweenYmd('2026-12-05', '2026-12-04')).toBe(-1);
  });
});

describe('timeDepositStatus', () => {
  const item = { tdStartDate: '2026-06-12', tdTermMonths: 6 }; // matures 2026-12-12

  it('reports active, due soon (within 7 days) and matured (on or after the date)', () => {
    expect(timeDepositStatus(item, '2026-12-04')).toEqual({ maturityDate: '2026-12-12', daysLeft: 8, state: 'active' });
    expect(timeDepositStatus(item, '2026-12-05')?.state).toBe('due_soon');
    expect(timeDepositStatus(item, '2026-12-11')?.state).toBe('due_soon');
    expect(timeDepositStatus(item, '2026-12-12')).toEqual({ maturityDate: '2026-12-12', daysLeft: 0, state: 'matured' });
    expect(timeDepositStatus(item, '2027-01-01')?.state).toBe('matured');
  });

  it('returns null without a complete setting', () => {
    expect(timeDepositStatus({ tdStartDate: null, tdTermMonths: 6 }, '2026-12-05')).toBeNull();
    expect(timeDepositStatus({ tdStartDate: '2026-06-12', tdTermMonths: null }, '2026-12-05')).toBeNull();
    expect(timeDepositStatus({}, '2026-12-05')).toBeNull();
  });

  it('formats the card label', () => {
    expect(formatTimeDepositLabel({ tdStartDate: '2026-08-31', tdTermMonths: 6 }, '2026-12-05'))
      .toBe('6 個月期 · 2027/02/28 到期（剩 85 天）');
    expect(formatTimeDepositLabel(item, '2026-12-12')).toBe('6 個月期 · 2026/12/12 到期（今天到期）');
    expect(formatTimeDepositLabel(item, '2026-12-20')).toBe('6 個月期 · 2026/12/12 到期（已到期）');
  });
});

describe('time deposit validation', () => {
  it('stores both fields for a non-linked cash account', () => {
    const v = validateAssetInput({ ...cash, tdStartDate: '2026-12-05', tdTermMonths: '6' });
    expect(v.tdStartDate).toBe('2026-12-05');
    expect(v.tdTermMonths).toBe(6);
  });

  it('requires both fields together', () => {
    expect(() => validateAssetInput({ ...cash, tdStartDate: '2026-12-05' })).toThrow(/同時/);
    expect(() => validateAssetInput({ ...cash, tdTermMonths: 6 })).toThrow(/同時/);
    const blank = validateAssetInput({ ...cash, tdStartDate: '', tdTermMonths: '' });
    expect(blank.tdStartDate).toBeNull();
    expect(blank.tdTermMonths).toBeNull();
  });

  it('rejects invalid dates and terms', () => {
    expect(() => validateAssetInput({ ...cash, tdStartDate: '2026-02-30', tdTermMonths: 6 })).toThrow();
    expect(() => validateAssetInput({ ...cash, tdStartDate: '2026-12-05', tdTermMonths: 0 })).toThrow(/1～120/);
    expect(() => validateAssetInput({ ...cash, tdStartDate: '2026-12-05', tdTermMonths: 121 })).toThrow(/1～120/);
    expect(() => validateAssetInput({ ...cash, tdStartDate: '2026-12-05', tdTermMonths: 2.5 })).toThrow(/1～120/);
  });

  it('clears time-deposit fields on linked savings, stocks and liabilities', () => {
    const td = { tdStartDate: '2026-12-05', tdTermMonths: 6 };
    const linked = validateAssetInput({ ...cash, subCategory: '活存', isLinkedSavings: true, ...td });
    expect([linked.tdStartDate, linked.tdTermMonths]).toEqual([null, null]);
    const stock = validateAssetInput({ ...cash, subCategory: '台股', ticker: '0050', unitPrice: 180, ...td });
    expect([stock.tdStartDate, stock.tdTermMonths]).toEqual([null, null]);
    const loan = validateAssetInput({ ...cash, majorType: '負債', subCategory: '房貸餘額', ...td });
    expect([loan.tdStartDate, loan.tdTermMonths]).toEqual([null, null]);
  });

  it('keeps existing settings when a save omits the fields, and clears them when the account stops qualifying', () => {
    const existing = { bankCode: '004', bankAccountNo: '123456789012', tdStartDate: '2026-06-12', tdTermMonths: 6 };
    const omitted = { ...cash };
    expect(mergeAssetBankFields(omitted, validateAssetInput(omitted), existing)).toEqual(existing);
    const cleared = { ...cash, tdStartDate: null, tdTermMonths: null };
    expect(mergeAssetBankFields(cleared, validateAssetInput(cleared), existing)).toEqual({
      ...existing, tdStartDate: null, tdTermMonths: null,
    });
    const nowStock = { ...cash, subCategory: '台股', ticker: '0050', unitPrice: 180 };
    expect(mergeAssetBankFields(nowStock, validateAssetInput(nowStock), existing)).toEqual({
      bankCode: null, bankAccountNo: null, tdStartDate: null, tdTermMonths: null,
    });
  });
});
