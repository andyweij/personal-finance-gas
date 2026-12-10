/**
 * v2.59.0 (Pkg F §5.5): 保單繳費日推算、確定性保費 id、驗證、app_settings 同步，以及 Worker + D1 的 SL-5 帳本邊界。
 */
import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { CASHFLOW_TYPES, DEFAULT_LEDGER_ID } from '../shared/constants';
import { addMonthsYmdClamped } from '../shared/dates';
import {
  INSURANCE_POLICIES_MAX,
  annualPremiumCalendar,
  buildRecordedPremiumIndex,
  insurancePremiumRecordId,
  isInsurancePremiumRecordId,
  ledgerHash8,
  listPremiumDueDates,
  looksPaidUp,
  nextPremiumDue,
  normalizeInsurancePolicies,
  parseInsurancePremiumRecordId,
  premiumPeriodKey,
  premiumSummary,
  validateInsurancePoliciesInput,
  validateInsurancePolicyInput,
} from '../shared/insurance';
import type { CashFlowLog, InsurancePolicy, SyncMutation } from '../shared/types';
import { createSharedLedgerInvite, joinSharedLedgerByCode } from '../worker/sharedLedgers';
import { exportFullSnapshot, importFullSnapshot, processSyncRequest } from '../worker/sync';
import { LocalFinanceDB } from '../web/src/db/localDb';
import { SyncEngine } from '../web/src/sync/syncEngine';
import { createTestD1 } from './helpers/mockD1';

const POLICY_UUID = '6f1c2b3a-1111-4222-8333-944455556666';
const LEDGER_UUID = '0d9e8f7a-aaaa-4bbb-8ccc-dddddddddddd';

function policy(overrides: Partial<InsurancePolicy> = {}): InsurancePolicy {
  return {
    id: POLICY_UUID,
    name: '終身醫療',
    insurer: '某某人壽',
    policyType: 'medical',
    insured: '自己',
    premium: 12000,
    currency: 'TWD',
    cycle: 'annual',
    firstDueDate: '2026-03-15',
    payYears: 20,
    maturityDate: null,
    status: 'active',
    linkedAssetId: null,
    linkedSinkingId: null,
    linkedRecurringId: null,
    linkedAccountId: null,
    ledgerId: 'default',
    note: '',
    remindDaysBefore: 14,
    ...overrides,
  };
}

describe('Pkg F §5.1～5.2 繳費日推算', () => {
  it('月繳從 1/31 起算：小月取月底，之後仍回到 31 日（不逐月累積誤差）', () => {
    const p = policy({ cycle: 'monthly', firstDueDate: '2027-01-31', payYears: null });
    expect(listPremiumDueDates(p, '2027-01-01', '2027-05-31')).toEqual([
      '2027-01-31', '2027-02-28', '2027-03-31', '2027-04-30', '2027-05-31',
    ]);
    // 閏年 2028：2/29
    expect(listPremiumDueDates(policy({ cycle: 'monthly', firstDueDate: '2028-01-31', payYears: null }), '2028-02-01', '2028-02-29'))
      .toEqual(['2028-02-29']);
  });

  it('年繳從 2/29 起算：平年取 2/28，閏年回到 2/29', () => {
    const p = policy({ cycle: 'annual', firstDueDate: '2024-02-29', payYears: null });
    expect(listPremiumDueDates(p, '2024-01-01', '2028-12-31')).toEqual([
      '2024-02-29', '2025-02-28', '2026-02-28', '2027-02-28', '2028-02-29',
    ]);
    expect(addMonthsYmdClamped('2024-02-29', 12)).toBe('2025-02-28');
  });

  it('半年繳與季繳依週期推算', () => {
    expect(listPremiumDueDates(policy({ cycle: 'semiannual', firstDueDate: '2026-08-31', payYears: null }), '2026-01-01', '2027-12-31'))
      .toEqual(['2026-08-31', '2027-02-28', '2027-08-31']);
    expect(listPremiumDueDates(policy({ cycle: 'quarterly', firstDueDate: '2026-11-30', payYears: null }), '2026-11-01', '2027-08-31'))
      .toEqual(['2026-11-30', '2027-02-28', '2027-05-30', '2027-08-30']);
  });

  it('繳費年期與滿期日取較早者', () => {
    // 20 年期年繳 → 20 期；滿期日 2030-03-15 → 2026～2029 共 4 期（滿期日當天不再繳）
    const p = policy({ payYears: 20, maturityDate: '2030-03-15' });
    expect(premiumSummary(p, '2026-01-01').totalPeriods).toBe(4);
    expect(listPremiumDueDates(p, '2026-01-01', '2035-12-31')).toEqual(['2026-03-15', '2027-03-15', '2028-03-15', '2029-03-15']);
    // 繳費年期較早：2 年期、滿期日很遠
    const q = policy({ payYears: 2, maturityDate: '2060-01-01' });
    expect(listPremiumDueDates(q, '2026-01-01', '2035-12-31')).toEqual(['2026-03-15', '2027-03-15']);
    expect(premiumSummary(q, '2027-03-15')).toEqual({ paidPeriods: 2, totalPeriods: 2, paidUpDate: '2027-03-15', allPeriodsDue: true });
    expect(looksPaidUp(q, '2027-03-16')).toBe(true);
    expect(looksPaidUp(q, '2027-03-14')).toBe(false);
  });

  it('躉繳只有一期；終身繳（無年期、無滿期）總期數為 null', () => {
    const single = policy({ cycle: 'single', firstDueDate: '2026-05-01', payYears: null });
    expect(listPremiumDueDates(single, '2020-01-01', '2099-12-31')).toEqual(['2026-05-01']);
    expect(premiumSummary(single, '2030-01-01').totalPeriods).toBe(1);
    const lifelong = policy({ payYears: null, maturityDate: null });
    expect(premiumSummary(lifelong, '2030-03-15')).toMatchObject({ paidPeriods: 5, totalPeriods: null, paidUpDate: null });
  });

  it('paid_up、lapsed、terminated 不產生未來繳費', () => {
    for (const status of ['paid_up', 'lapsed', 'terminated'] as const) {
      const p = policy({ status });
      expect(listPremiumDueDates(p, '2026-01-01', '2030-12-31')).toEqual([]);
      expect(nextPremiumDue(p, '2026-01-01')).toBeNull();
      expect(annualPremiumCalendar([p], 2027, null).every((m) => m.items.length === 0)).toBe(true);
    }
  });

  it('nextPremiumDue 含今天；年度日曆以匯率換算外幣', () => {
    const p = policy();
    expect(nextPremiumDue(p, '2027-03-15')).toEqual({ date: '2027-03-15', amountTwd: 12000 });
    expect(nextPremiumDue(p, '2027-03-16')?.date).toBe('2028-03-15');

    const usd = policy({ id: 'usd-policy', currency: 'USD', premium: 1000, cycle: 'semiannual', firstDueDate: '2027-01-10', payYears: null });
    const cal = annualPremiumCalendar([p, usd], 2027, { usdTwdRate: 32, fxRates: { USD: 32 } });
    expect(cal).toHaveLength(12);
    expect(cal[0].items).toEqual([{ policyId: 'usd-policy', amountTwd: 32000, date: '2027-01-10' }]);
    expect(cal[2].items).toEqual([{ policyId: POLICY_UUID, amountTwd: 12000, date: '2027-03-15' }]);
    expect(cal[6].items).toEqual([{ policyId: 'usd-policy', amountTwd: 32000, date: '2027-07-10' }]);
    expect(cal.filter((m) => m.items.length === 0)).toHaveLength(9);
  });
});

describe('Pkg F §5.3 insurancePremiumRecordId 與 ledgerHash8', () => {
  it('ledgerHash8 是 FNV-1a 32 位元、8 碼小寫十六進位，相同輸入結果穩定', () => {
    expect(ledgerHash8('')).toBe('811c9dc5');
    expect(ledgerHash8('a')).toBe('e40c292c');
    expect(ledgerHash8('foobar')).toBe('bf9cf968');
    expect(ledgerHash8(DEFAULT_LEDGER_ID)).toBe(ledgerHash8('default'));
    expect(ledgerHash8(LEDGER_UUID)).toMatch(/^[0-9a-f]{8}$/);
    expect(ledgerHash8(LEDGER_UUID)).not.toBe(ledgerHash8(DEFAULT_LEDGER_ID));
  });

  it('長度一律 ≤ 64（UUID 帳本、default 帳本），且可解析往返', () => {
    for (const ledger of [LEDGER_UUID, DEFAULT_LEDGER_ID]) {
      const id = insurancePremiumRecordId(ledger, POLICY_UUID, '2027-03-15');
      expect(id.length).toBeLessThanOrEqual(64);
      expect(id).toBe(`ins-${ledgerHash8(ledger)}-${POLICY_UUID}-20270315`);
      expect(parseInsurancePremiumRecordId(id)).toEqual({ ledgerHash: ledgerHash8(ledger), policyId: POLICY_UUID, dueYmd: '2027-03-15' });
      expect(isInsurancePremiumRecordId(id)).toBe(true);
    }
    expect(insurancePremiumRecordId(LEDGER_UUID, POLICY_UUID, '2027-03-15')).toHaveLength(58);
  });

  it('保單 id 不符合 1～36 字元格式時拒絕，而不是截斷', () => {
    expect(() => insurancePremiumRecordId('default', 'x'.repeat(37), '2027-03-15')).toThrow(/保單 ID/);
    expect(() => insurancePremiumRecordId('default', 'bad_id', '2027-03-15')).toThrow(/保單 ID/);
    expect(() => insurancePremiumRecordId('default', '', '2027-03-15')).toThrow(/保單 ID/);
    expect(() => insurancePremiumRecordId('default', POLICY_UUID, '2027-02-30')).toThrow(/繳費日/);
    expect(parseInsurancePremiumRecordId('einv-default-AB12345678')).toBeNull();
    expect(isInsurancePremiumRecordId(`ins-00000000-${'x'.repeat(60)}-20270315`)).toBe(false);
  });

  it('buildRecordedPremiumIndex 依保單與原定繳費日索引所有可見帳本的未刪除紀錄', () => {
    const log = (id: string, deletedAt: string | null = null) => ({ id, deletedAt, ledgerId: 'x' }) as unknown as CashFlowLog;
    const idx = buildRecordedPremiumIndex([
      log(insurancePremiumRecordId(LEDGER_UUID, POLICY_UUID, '2027-03-15')),
      log(insurancePremiumRecordId('default', POLICY_UUID, '2028-03-15'), '2028-04-01T00:00:00Z'),
      log('random-uuid'),
    ]);
    expect([...idx.keys()]).toEqual([premiumPeriodKey(POLICY_UUID, '2027-03-15')]);
  });
});

describe('Pkg F §5.1 驗證', () => {
  it(`上限 ${INSURANCE_POLICIES_MAX} 張；讀取時多的丟棄`, () => {
    const many = Array.from({ length: INSURANCE_POLICIES_MAX + 1 }, (_, i) => policy({ id: `p-${i}` }));
    expect(() => validateInsurancePoliciesInput(many)).toThrow(/最多 50 張/);
    expect(validateInsurancePoliciesInput(many.slice(0, 50))).toHaveLength(50);
    expect(normalizeInsurancePolicies(many)).toHaveLength(50);
  });

  it('保單號碼只接受後 4 碼（存成 ****1234）', () => {
    expect(validateInsurancePolicyInput(policy({ policyNoMasked: '1234' })).policyNoMasked).toBe('****1234');
    expect(validateInsurancePolicyInput(policy({ policyNoMasked: '****ab12' })).policyNoMasked).toBe('****AB12');
    expect(() => validateInsurancePolicyInput(policy({ policyNoMasked: 'A123456789' }))).toThrow(/後 4 碼/);
    expect(() => validateInsurancePolicyInput(policy({ policyNoMasked: '123' }))).toThrow(/後 4 碼/);
    // 讀取時遇到完整號碼一律丟掉，不保留
    expect(normalizeInsurancePolicies([policy({ policyNoMasked: 'A123456789' })])[0].policyNoMasked).toBeUndefined();
  });

  it('幣別必須在啟用清單內；同一張保單沿用原幣別時例外', () => {
    const jpy = policy({ currency: 'JPY', premium: 50000 });
    expect(() => validateInsurancePoliciesInput([jpy], { enabledCurrencies: ['TWD', 'USD'] })).toThrow(/JPY 尚未啟用/);
    expect(validateInsurancePoliciesInput([jpy], { enabledCurrencies: ['TWD', 'USD', 'JPY'] })[0].currency).toBe('JPY');
    expect(validateInsurancePoliciesInput([jpy], { enabledCurrencies: ['TWD', 'USD'], existing: [jpy] })[0].currency).toBe('JPY');
    expect(() => validateInsurancePolicyInput(policy({ currency: 'XYZ' }))).toThrow(/不支援的幣別/);
  });

  it('連結的 id 不存在時清空而非拒絕', () => {
    const [p] = validateInsurancePoliciesInput(
      [policy({ linkedAssetId: 'gone', linkedSinkingId: 'sink-1', linkedRecurringId: 'gone', linkedAccountId: 'bank' })],
      { knownIds: { assets: ['ins-asset'], sinking: ['sink-1'], recurring: [], accounts: ['bank'] } }
    );
    expect(p).toMatchObject({ linkedAssetId: null, linkedSinkingId: 'sink-1', linkedRecurringId: null, linkedAccountId: 'bank' });
  });

  it('其他欄位：id 格式、重複 id、保費、日期、年期、提醒天數', () => {
    expect(() => validateInsurancePolicyInput(policy({ id: 'x'.repeat(37) }))).toThrow(/保單 ID/);
    expect(() => validateInsurancePoliciesInput([policy(), policy()])).toThrow(/重複/);
    expect(() => validateInsurancePolicyInput(policy({ premium: 0 }))).toThrow(/保費/);
    expect(() => validateInsurancePolicyInput(policy({ firstDueDate: '2026-13-01' }))).toThrow(/繳費日/);
    expect(() => validateInsurancePolicyInput(policy({ maturityDate: '2020-01-01' }))).toThrow(/滿期日/);
    expect(() => validateInsurancePolicyInput(policy({ payYears: 0 }))).toThrow(/繳費年期/);
    expect(() => validateInsurancePolicyInput(policy({ remindDaysBefore: 61 }))).toThrow(/提醒天數/);
    expect(validateInsurancePolicyInput(policy({ remindDaysBefore: undefined })).remindDaysBefore).toBe(14);
    expect(validateInsurancePolicyInput(policy({ note: 'x'.repeat(800) })).note).toHaveLength(500);
    // 讀取容錯：壞資料丟棄、不拋錯
    expect(normalizeInsurancePolicies('not json')).toEqual([]);
    expect(normalizeInsurancePolicies(JSON.stringify([policy(), { id: 'bad id' }, null]))).toHaveLength(1);
  });
});

describe('Pkg F insurance_policies_json 同步與備份', () => {
  const UID = 'user-ins-1';

  it('同步 round-trip、舊版客戶端不覆蓋、幣別未啟用時拒絕、JSON 備份 merge/replace', async () => {
    const db = createTestD1();
    const initial = await exportFullSnapshot(db, UID);
    expect(initial.settings.insurancePolicies).toEqual([]);
    const saved = [policy({ policyNoMasked: '****1234' })];

    const settingsMutation = (id: string, baseVersion: number | undefined, payload: Record<string, unknown>): SyncMutation => ({
      mutationId: id, entity: 'settings', op: 'upsert', recordId: '1', clientTimestamp: '2026-12-10T10:00:00Z', baseVersion, payload,
    });
    const r1 = await processSyncRequest(db, UID, { clientEpoch: 1, mutations: [settingsMutation('m1', initial.settings.version, { ...initial.settings, insurancePolicies: saved })] });
    expect(r1.ackedMutationIds).toContain('m1');
    const afterSave = await exportFullSnapshot(db, UID);
    expect(afterSave.settings.insurancePolicies).toEqual(saved);

    // 舊版客戶端不送 insurancePolicies → 保留伺服器上的值
    const { insurancePolicies: _omit, ...legacy } = afterSave.settings;
    const r2 = await processSyncRequest(db, UID, { clientEpoch: 1, mutations: [settingsMutation('m2', afterSave.settings.version, { ...legacy, monthlyDailyBudget: 41_000 })] });
    expect(r2.ackedMutationIds).toContain('m2');
    const afterLegacy = await exportFullSnapshot(db, UID);
    expect(afterLegacy.settings.insurancePolicies).toEqual(saved);

    // 幣別未啟用 → 整筆設定被拒絕（不寫入）
    const r3 = await processSyncRequest(db, UID, {
      clientEpoch: 1,
      mutations: [settingsMutation('m3', afterLegacy.settings.version, { ...afterLegacy.settings, insurancePolicies: [...saved, policy({ id: 'jpy', currency: 'JPY' })] })],
    });
    expect(r3.ackedMutationIds).not.toContain('m3');
    expect(r3.rejected[0].reason).toContain('JPY');

    await importFullSnapshot(db, UID, { settings: { ...afterLegacy.settings, insurancePolicies: undefined } }, 'merge');
    expect((await exportFullSnapshot(db, UID)).settings.insurancePolicies).toEqual(saved);
    await importFullSnapshot(db, UID, { settings: { ...afterLegacy.settings, insurancePolicies: [] } }, 'replace');
    expect((await exportFullSnapshot(db, UID)).settings.insurancePolicies).toEqual([]);
  });

  it('未套用 0040 的資料庫：寫入保單時提示升級，未帶保單仍可更新其他設定', async () => {
    const db = createTestD1({ stopBefore: '0040' });
    const initial = await exportFullSnapshot(db, UID);
    const rFail = await processSyncRequest(db, UID, {
      clientEpoch: 1,
      mutations: [{
        mutationId: 'm-unmigrated', entity: 'settings', op: 'upsert', recordId: '1', clientTimestamp: '2026-12-10T10:00:00Z',
        baseVersion: initial.settings.version, payload: { ...initial.settings, taxProfile: {}, insurancePolicies: [policy()] },
      }],
    });
    expect(rFail.rejected[0]?.reason).toContain('保單');
    const rOk = await processSyncRequest(db, UID, {
      clientEpoch: 1,
      mutations: [{
        mutationId: 'm-ok', entity: 'settings', op: 'upsert', recordId: '1', clientTimestamp: '2026-12-10T10:01:00Z',
        baseVersion: initial.settings.version, payload: { ...initial.settings, taxProfile: {}, insurancePolicies: [], monthlyDailyBudget: 47_000 },
      }],
    });
    expect(rOk.ackedMutationIds).toContain('m-ok');
  });

  it('SyncEngine：saveInsurancePolicies 同步到另一台裝置；addCashFlow 的 ins- id 原樣寫入，不合格即拒絕', async () => {
    const db = createTestD1();
    const fetchImpl = (async (_i: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body || '{}'));
      return new Response(JSON.stringify(await processSyncRequest(db, UID, body)), { status: 200 });
    }) as typeof fetch;
    const engineA = new SyncEngine(new LocalFinanceDB(`ins-a-${crypto.randomUUID()}`), { isOnline: () => true, fetchImpl });
    await engineA.init();
    expect((await engineA.syncNow(true)).ok).toBe(true);

    const saved = await engineA.saveInsurancePolicies([policy({ linkedAccountId: 'no-such-account' })]);
    expect(saved[0].linkedAccountId).toBeNull();

    const payload = {
      date: '2027-03-15', type: CASHFLOW_TYPES.TAX_LARGE, category: '保費', itemName: '終身醫療 保費',
      amount: 12000, currency: 'TWD', note: '', ledgerId: DEFAULT_LEDGER_ID,
    };
    const id = insurancePremiumRecordId(DEFAULT_LEDGER_ID, POLICY_UUID, '2027-03-15');
    await expect(engineA.addCashFlow(payload, { id: 'random-123' })).rejects.toThrow(/ID 格式無效/);
    await expect(engineA.addCashFlow(payload, { id: `ins-00000000-${'a'.repeat(50)}-20270315` })).rejects.toThrow(/ID 格式無效/);
    // id 的帳本雜湊與實際寫入的帳本不符 → 拒絕（不可把其他帳本的 id 寫進這個帳本）
    await expect(engineA.addCashFlow(payload, { id: insurancePremiumRecordId(LEDGER_UUID, POLICY_UUID, '2027-03-15') }))
      .rejects.toThrow(/帳本不符/);
    const created = await engineA.addCashFlow(payload, { id });
    expect(created.id).toBe(id);
    await expect(engineA.addCashFlow(payload, { id })).rejects.toThrow(/已經記錄過/);
    // 一般記帳仍是隨機 UUID
    expect((await engineA.addCashFlow(payload)).id).not.toMatch(/^ins-/);
    expect((await engineA.syncNow(true)).ok).toBe(true);

    const row = await db.prepare('SELECT id, ledger_id FROM cashflow_logs WHERE user_id = ? AND id = ?').bind(UID, id).first();
    expect(row).toEqual({ id, ledger_id: DEFAULT_LEDGER_ID });

    const engineB = new SyncEngine(new LocalFinanceDB(`ins-b-${crypto.randomUUID()}`), { isOnline: () => true, fetchImpl });
    await engineB.init();
    expect((await engineB.syncNow(true)).ok).toBe(true);
    expect(engineB.getSnapshot().settings.insurancePolicies).toEqual(saved);
  });
});

async function seedUser(db: D1Database, id: string): Promise<void> {
  const now = '2026-01-01T00:00:00.000Z';
  await db.prepare(
    `INSERT OR IGNORE INTO users (id, username, display_name, role, password_hash, password_salt, created_at, updated_at)
     VALUES (?, ?, ?, 'member', 'hash', 'salt', ?, ?)`
  ).bind(id, id, id, now, now).run();
}

describe('Pkg F Worker + D1：保費確定性 id 與 SL-5 帳本邊界（比照前置文件 §5.8）', () => {
  async function setup() {
    const db = createTestD1();
    await seedUser(db, 'owner1');
    await seedUser(db, 'viewer1');
    const init = await processSyncRequest(db, 'owner1', { mutations: [] });
    const epoch = init.dataEpoch!;
    const created = await processSyncRequest(db, 'owner1', {
      clientEpoch: epoch,
      mutations: [{
        mutationId: 'led-a', entity: 'ledger', op: 'upsert', recordId: 'led-shared-a', baseVersion: null, isNewRecord: true,
        clientTimestamp: '2026-12-01T00:00:00Z', payload: { name: '家庭帳本', includeInNetWorth: true, note: '' },
      }],
    });
    expect(created.ackedMutationIds).toEqual(['led-a']);
    const inv = await createSharedLedgerInvite(db, 'owner1', 'led-shared-a', { role: 'viewer', expiresInDays: 7, note: '' });
    await joinSharedLedgerByCode(db, 'viewer1', inv.code);
    return { db, epoch };
  }

  const premium = (ledgerId: string) => ({
    date: '2027-03-15', type: CASHFLOW_TYPES.TAX_LARGE, category: '保費', itemName: '終身醫療 保費',
    amount: 12000, currency: 'TWD', source: '手機記帳', note: '', ledgerId,
  });
  const shared = (ledgerId: string) => (ledgerId === DEFAULT_LEDGER_ID ? {} : { sharedLedgerId: ledgerId });

  async function add(db: D1Database, epoch: number, mutationId: string, recordId: string, ledgerId: string) {
    return processSyncRequest(db, 'owner1', {
      clientEpoch: epoch,
      mutations: [{
        mutationId, entity: 'cashflow', op: 'upsert', recordId, baseVersion: null, isNewRecord: true,
        clientTimestamp: '2027-03-15T01:00:00Z', payload: premium(ledgerId), ...shared(ledgerId),
      }],
    });
  }
  async function del(db: D1Database, epoch: number, mutationId: string, recordId: string, ledgerId: string, baseVersion = 1) {
    const res = await processSyncRequest(db, 'owner1', {
      clientEpoch: epoch,
      mutations: [{ mutationId, entity: 'cashflow', op: 'delete', recordId, baseVersion, clientTimestamp: '2027-03-15T02:00:00Z', ...shared(ledgerId) }],
    });
    expect(res.ackedMutationIds).toContain(mutationId);
  }
  const rowOf = (db: D1Database, id: string) =>
    db.prepare('SELECT ledger_id, deleted_at FROM cashflow_logs WHERE user_id = ? AND id = ?').bind('owner1', id)
      .first<{ ledger_id: string; deleted_at: string | null }>();

  it('① 共同帳本 → 刪除 → 改記個人帳本：新增成功，共同帳本的 tombstone 維持刪除', async () => {
    const { db, epoch } = await setup();
    const idShared = insurancePremiumRecordId('led-shared-a', POLICY_UUID, '2027-03-15');
    const idPersonal = insurancePremiumRecordId(DEFAULT_LEDGER_ID, POLICY_UUID, '2027-03-15');
    expect(idShared).not.toBe(idPersonal);
    expect((await add(db, epoch, 'a1', idShared, 'led-shared-a')).rejected).toHaveLength(0);
    await del(db, epoch, 'd1', idShared, 'led-shared-a');
    const res = await add(db, epoch, 'a2', idPersonal, DEFAULT_LEDGER_ID);
    expect(res.ackedMutationIds).toContain('a2');
    expect(res.rejected).toHaveLength(0);
    expect((await rowOf(db, idShared))?.deleted_at).not.toBeNull();
    expect(await rowOf(db, idPersonal)).toEqual({ ledger_id: DEFAULT_LEDGER_ID, deleted_at: null });
  });

  it('② 反向：個人帳本 → 刪除 → 改記共同帳本', async () => {
    const { db, epoch } = await setup();
    const idPersonal = insurancePremiumRecordId(DEFAULT_LEDGER_ID, POLICY_UUID, '2027-03-15');
    const idShared = insurancePremiumRecordId('led-shared-a', POLICY_UUID, '2027-03-15');
    expect((await add(db, epoch, 'a1', idPersonal, DEFAULT_LEDGER_ID)).rejected).toHaveLength(0);
    await del(db, epoch, 'd1', idPersonal, DEFAULT_LEDGER_ID);
    const res = await add(db, epoch, 'a2', idShared, 'led-shared-a');
    expect(res.ackedMutationIds).toContain('a2');
    expect(res.rejected).toHaveLength(0);
    expect((await rowOf(db, idPersonal))?.deleted_at).not.toBeNull();
    expect(await rowOf(db, idShared)).toEqual({ ledger_id: 'led-shared-a', deleted_at: null });
  });

  it('③ 同一帳本刪除後重新記錄：同一個 id 復活', async () => {
    const { db, epoch } = await setup();
    const idShared = insurancePremiumRecordId('led-shared-a', POLICY_UUID, '2027-03-15');
    await add(db, epoch, 'a1', idShared, 'led-shared-a');
    await del(db, epoch, 'd1', idShared, 'led-shared-a');
    const res = await add(db, epoch, 'a2', idShared, 'led-shared-a');
    expect(res.ackedMutationIds).toContain('a2');
    expect(res.rejected).toHaveLength(0);
    expect(await rowOf(db, idShared)).toEqual({ ledger_id: 'led-shared-a', deleted_at: null });
  });

  it('④ 對照組：不含帳本的 id 從共同帳本復活到個人帳本會被 SL-5 拒絕', async () => {
    const { db, epoch } = await setup();
    const legacyId = `ins-${POLICY_UUID}-20270315`;
    await add(db, epoch, 'a1', legacyId, 'led-shared-a');
    await del(db, epoch, 'd1', legacyId, 'led-shared-a');
    const res = await add(db, epoch, 'a2', legacyId, DEFAULT_LEDGER_ID);
    expect(res.ackedMutationIds).not.toContain('a2');
    expect(res.rejected).toHaveLength(1);
    expect((await rowOf(db, legacyId))).toMatchObject({ ledger_id: 'led-shared-a' });
    expect((await rowOf(db, legacyId))?.deleted_at).not.toBeNull();
  });
});
