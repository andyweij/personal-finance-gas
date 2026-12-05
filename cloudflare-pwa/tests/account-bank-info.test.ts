/**
 * v2.34.0 (Pkg A)：帳戶的銀行代碼與帳號——正規化、驗證、顯示、同步、舊 schema 相容與隱私。
 */
import { describe, expect, it } from 'vitest';
import { buildAffordabilityAdviceRequest, computeAffordability, sanitizeAffordabilityAdviceRequest, affordabilityPrompt } from '../shared/aiAffordability';
import { TW_BANK_CODES, bankCopyText, bankName, formatBankLabel, groupBankAccountNo, maskBankAccountNo } from '../shared/bankCodes';
import type { AssetItem, SyncMutation } from '../shared/types';
import { normalizeBankAccountNo, normalizeBankCode, validateAssetInput } from '../shared/validation';
import { exportFullSnapshot, importFullSnapshot, processSyncRequest } from '../worker/sync';
import { createDefaultLedger, createEmptySnapshot } from '../web/src/db/localDb';
import { parseBankCodeInput } from '../web/src/ui/bankAccountUi';
import { createTestD1 } from './helpers/mockD1';

const ACCOUNT_NO = '1234567890125678';
const savings = { itemName: '中信活存', majorType: '資產', subCategory: '活存', isLinkedSavings: true, quantityOrAmount: 1000 };

describe('normalization and validation', () => {
  it('normalizes bank codes and account numbers', () => {
    expect(normalizeBankCode(' 822 ')).toBe('822');
    expect(normalizeBankCode('')).toBeNull();
    expect(normalizeBankCode(null)).toBeNull();
    expect(() => normalizeBankCode('82')).toThrow(/3 碼/);
    expect(() => normalizeBankCode('8222')).toThrow(/3 碼/);
    expect(() => normalizeBankCode('abc')).toThrow(/3 碼/);
    expect(normalizeBankAccountNo('1234-5678 9012')).toBe('123456789012');
    expect(normalizeBankAccountNo('gb29 nwbk 6016 1331 9268 19')).toBe('GB29NWBK60161331926819');
    expect(normalizeBankAccountNo('  ')).toBeNull();
    expect(() => normalizeBankAccountNo('123')).toThrow(/4～34/);
    expect(() => normalizeBankAccountNo('1'.repeat(35))).toThrow(/4～34/);
    expect(() => normalizeBankAccountNo('1234/5678')).toThrow(/4～34/);
  });

  it('accepts code-only and account-only entries on cash accounts', () => {
    expect(validateAssetInput({ ...savings, bankCode: '822' })).toMatchObject({ bankCode: '822', bankAccountNo: null });
    expect(validateAssetInput({ ...savings, bankAccountNo: '1234-5678' })).toMatchObject({ bankCode: null, bankAccountNo: '12345678' });
    const td = validateAssetInput({ itemName: '定存', subCategory: '定存/現金', quantityOrAmount: 1, bankCode: '004', bankAccountNo: ACCOUNT_NO });
    expect(td).toMatchObject({ bankCode: '004', bankAccountNo: ACCOUNT_NO });
  });

  it('clears bank fields on credit cards, stocks, watchlist and liabilities (even if invalid)', () => {
    const bank = { bankCode: 'bad', bankAccountNo: '!' };
    expect(validateAssetInput({ itemName: '卡', isCreditCard: true, quantityOrAmount: 0, ...bank })).toMatchObject({ bankCode: null, bankAccountNo: null });
    expect(validateAssetInput({ itemName: '0050', subCategory: '台股', ticker: '0050', unitPrice: 180, quantityOrAmount: 1, ...bank }))
      .toMatchObject({ bankCode: null, bankAccountNo: null });
    expect(validateAssetInput({ itemName: 'VOO', isWatchlist: true, ticker: 'VOO', quantityOrAmount: 0, ...bank }))
      .toMatchObject({ bankCode: null, bankAccountNo: null });
    expect(validateAssetInput({ itemName: '房貸', majorType: '負債', subCategory: '房貸餘額', quantityOrAmount: 1, ...bank }))
      .toMatchObject({ bankCode: null, bankAccountNo: null });
  });
});

describe('display helpers', () => {
  it('looks up bank names and keeps the list unique', () => {
    expect(bankName('822')).toBe('中國信託');
    expect(bankName('004')).toBe('臺灣銀行');
    expect(bankName('700')).toBe('中華郵政');
    expect(bankName('999')).toBeNull();
    expect(bankName(null)).toBeNull();
    expect(new Set(TW_BANK_CODES.map((b) => b.code)).size).toBe(TW_BANK_CODES.length);
    expect(TW_BANK_CODES.every((b) => /^\d{3}$/.test(b.code))).toBe(true);
  });

  it('masks, groups and copies', () => {
    const item = { bankCode: '822', bankAccountNo: ACCOUNT_NO };
    expect(formatBankLabel(item)).toBe('822 中國信託 · ****5678');
    expect(formatBankLabel(item, { revealFull: true })).toBe('822 中國信託 · 1234 5678 9012 5678');
    expect(formatBankLabel({ bankCode: '999', bankAccountNo: null })).toBe('999');
    expect(formatBankLabel({})).toBe('');
    expect(maskBankAccountNo('12345')).toBe('****2345');
    expect(groupBankAccountNo('123456789')).toBe('1234 5678 9');
    expect(bankCopyText(item)).toBe(`822${ACCOUNT_NO}`);
  });

  it('parses the bank picker input', () => {
    expect(parseBankCodeInput('822 中國信託')).toBe('822');
    expect(parseBankCodeInput(' 123 ')).toBe('123');
    expect(parseBankCodeInput('')).toBe('');
    expect(parseBankCodeInput('中國信託')).toBe('中國信託');
  });
});

describe('privacy', () => {
  it('keeps account numbers out of AI requests', () => {
    const stamp = '2026-11-01T00:00:00Z';
    const bank: AssetItem = {
      id: 'a', itemName: '測試活存', updateMode: '手動快照', majorType: '資產', subCategory: '活存', liquidity: '高流動',
      ticker: '', quantityOrAmount: 12000, currency: 'TWD', unitPrice: 1, note: '', isLinkedSavings: true,
      bankCode: '822', bankAccountNo: ACCOUNT_NO, createdAt: stamp, updatedAt: stamp,
    };
    const snapshot = createEmptySnapshot();
    snapshot.settings.monthlyDailyBudget = 10000;
    snapshot.assetItems = [bank];
    const result = computeAffordability(snapshot, createDefaultLedger(), '2026-12-01', { amount: 3600, currency: 'TWD', terms: [1, 3] });
    const req = sanitizeAffordabilityAdviceRequest(buildAffordabilityAdviceRequest(result, '日用品', 'gentle', 'pug'));
    const sent = JSON.stringify(req) + affordabilityPrompt(req);
    expect(sent).not.toContain(ACCOUNT_NO);
    expect(sent).not.toContain('5678');
  });
});

describe('sync and backups', () => {
  const upsert = (payload: Record<string, unknown>, baseVersion: number | null = null, id = 'acc-1'): SyncMutation => ({
    mutationId: `m-${Math.random()}`, entity: 'asset', op: 'upsert', recordId: id,
    clientTimestamp: '2026-12-05T10:00:00.000Z', baseVersion, payload,
  });
  const cashPayload = {
    updateMode: '手動快照', majorType: '資產', subCategory: '定存/現金', liquidity: '高流動', itemName: '台銀定存',
    quantityOrAmount: 300000, currency: 'TWD', unitPrice: 1, note: '',
  };

  it('round-trips all four fields and keeps them when a later save omits them', async () => {
    const db = createTestD1();
    const r1 = await processSyncRequest(db, 'owner', {
      mutations: [upsert({ ...cashPayload, bankCode: '004', bankAccountNo: '1234-5678-9012', tdStartDate: '2026-12-05', tdTermMonths: 6 })],
    });
    expect(r1.rejected || []).toEqual([]);
    expect(r1.delta.assetItems.find((a) => a.id === 'acc-1')).toMatchObject({
      bankCode: '004', bankAccountNo: '123456789012', tdStartDate: '2026-12-05', tdTermMonths: 6,
    });
    const r2 = await processSyncRequest(db, 'owner', { mutations: [upsert({ ...cashPayload, quantityOrAmount: 1 }, 1)] });
    expect(r2.delta.assetItems.find((a) => a.id === 'acc-1')).toMatchObject({
      quantityOrAmount: 1, bankCode: '004', bankAccountNo: '123456789012', tdStartDate: '2026-12-05', tdTermMonths: 6,
    });
    const r3 = await processSyncRequest(db, 'owner', {
      mutations: [upsert({ ...cashPayload, tdStartDate: null, tdTermMonths: null, bankAccountNo: null }, 2)],
    });
    expect(r3.delta.assetItems.find((a) => a.id === 'acc-1')).toMatchObject({
      bankCode: '004', bankAccountNo: null, tdStartDate: null, tdTermMonths: null,
    });

    const snap = await exportFullSnapshot(db, 'owner');
    const db2 = createTestD1();
    await importFullSnapshot(db2, 'owner', {
      ...snap,
      assetItems: snap.assetItems.map((a) => ({ ...a, bankAccountNo: ACCOUNT_NO, tdStartDate: '2026-12-05', tdTermMonths: 3 })),
    }, 'replace');
    expect((await exportFullSnapshot(db2, 'owner')).assetItems.find((a) => a.id === 'acc-1')).toMatchObject({
      bankCode: '004', bankAccountNo: ACCOUNT_NO, tdStartDate: '2026-12-05', tdTermMonths: 3,
    });
  });

  it('rejects an invalid account number from a client', async () => {
    const db = createTestD1();
    const res = await processSyncRequest(db, 'owner', { mutations: [upsert({ ...cashPayload, bankAccountNo: '12' })] });
    expect(res.rejected).toHaveLength(1);
  });

  it('before migration 0035: plain saves and backup imports still work; bank values are rejected on sync', async () => {
    const db = createTestD1({ stopBefore: '0035' });
    const plain = await processSyncRequest(db, 'owner', { mutations: [upsert(cashPayload)] });
    expect(plain.rejected || []).toEqual([]);
    const edit = await processSyncRequest(db, 'owner', { mutations: [upsert({ ...cashPayload, quantityOrAmount: 5 }, 1)] });
    expect(edit.rejected || []).toEqual([]);
    const withBank = await processSyncRequest(db, 'owner', { mutations: [upsert({ ...cashPayload, bankCode: '004' }, null, 'acc-2')] });
    expect(withBank.rejected?.[0]?.reason).toMatch(/0035/);

    const snap = await exportFullSnapshot(db, 'owner');
    await importFullSnapshot(db, 'owner', {
      ...snap,
      assetItems: snap.assetItems.map((a) => ({ ...a, bankCode: '004', bankAccountNo: ACCOUNT_NO, tdStartDate: '2026-12-05', tdTermMonths: 6 })),
    }, 'replace');
    const after = (await exportFullSnapshot(db, 'owner')).assetItems.find((a) => a.id === 'acc-1');
    expect(after).toMatchObject({ quantityOrAmount: 5, bankCode: null, bankAccountNo: null, tdStartDate: null });
  });
});
