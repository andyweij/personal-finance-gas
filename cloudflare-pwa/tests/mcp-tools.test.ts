/** Pkg N (docs/SDD_mcp_server.md §9): paging, isolation, privacy, read-only access and query cost of the MCP tools. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MAX_OUTPUT_CHARS } from '../worker/mcp/paging';
import { JOINED_LEDGER_WARNING, McpToolError } from '../worker/mcp/data';
import { MCP_TOOLS } from '../worker/mcp/tools';
import { insert, readAllPages, runTool, seedAccount, seedRandomAccount, toolContext, TS } from './helpers/mcpFixture';
import { createCountingD1, createTestD1 } from './helpers/mockD1';

const TODAY = '2026-11-30';
let db: D1Database;
beforeEach(() => {
  db = createTestD1();
});

const ARGS: Record<string, Record<string, unknown>> = {
  get_spending_breakdown: { from_month: '2026-06', to_month: '2026-11' },
  get_upcoming_payments: { days: 90 },
  get_cashflow_summary: { days: 90 },
  search_transactions: { query: 'a 餐飲', from: '2026-01-01', to: '2026-11-30', ledger: 'default' },
};
const argsFor = (name: string) => ARGS[name] ?? {};
const runAll = async (ctx: ReturnType<typeof toolContext>, extra: Record<string, Record<string, unknown>> = {}) => {
  const out: Record<string, any> = {};
  for (const t of MCP_TOOLS) out[t.name] = await runTool(ctx, t.name, { ...argsFor(t.name), ...extra[t.name] });
  return out;
};

describe('paging', () => {
  /** Every list has ties on purpose: same date, amount, id, or creation time. */
  async function seedTies() {
    const w = await seedAccount(db, 'u');
    await w.account('acc', '主要活存', { is_default_savings: 1 });
    // Closes on the 30th, due on the 31st: in November the unpaid bill and the next estimate fall on the same day
    await w.card('card', '信用卡', { credit_billing_day: 30, credit_due_day: 31 });
    for (const d of ['2026-09-10', '2026-10-10', '2026-10-31', '2026-11-05']) await w.log(`c-${d}`, d, 1000, { linked_account_id: 'card' });
    for (const id of ['same', 'x1', 'x2', 'x3']) {
      await w.row('recurring_items', { id, item_name: `訂閱 ${id}`, category: '影音', type: '訂閱扣款', amount: 300, cycle: '月繳', post_day: 5, status: '啟用' });
    }
    await w.row('installment_plans', {
      id: 'same', ledger_id: 'default', item_name: '分期', total_amount: 3600, total_installments: 12, posted_installments: 2,
      start_ym: '2026-10', post_day: 5, status: 'active',
    });
    for (let i = 0; i < 7; i++) {
      await w.log(`tie${i}`, '2026-11-20', 100, { created_at: TS });
      await w.stock(`s${i}`, `股票${i}`, { sort_order: i % 2 });
    }
    return w;
  }

  it.each([1, 2, 3])('limit=%i returns every item exactly once, in the same order as one page', async (limit) => {
    await seedTies();
    const ctx = toolContext(db, 'u', TODAY);
    for (const name of ['get_upcoming_payments', 'search_transactions', 'get_portfolio']) {
      const args = name === 'get_upcoming_payments' ? { days: 90 } : {};
      const whole = await runTool(ctx, name, { ...args, limit: 100 });
      const pages = await readAllPages(ctx, name, { ...args, limit });
      expect(whole.page.has_more).toBe(false);
      expect(whole.items.length).toBeGreaterThan(6);
      expect(pages.flatMap((p) => p.items), name).toEqual(whole.items);
      for (const p of pages) {
        expect(p.page.total_count).toBe(whole.items.length);
        for (const key of Object.keys(whole).filter((k) => k.startsWith('total_'))) expect(p[key]).toBe(whole[key]);
        expect(p.page.returned_count).toBeLessThanOrEqual(limit);
      }
    }
    const first = await runTool(ctx, 'get_upcoming_payments', { days: 90, limit: 1 });
    expect(first.accounts).toHaveLength(1);
    expect(await runTool(ctx, 'get_upcoming_payments', { days: 90, limit: 1, cursor: first.page.next_cursor })).not.toHaveProperty('accounts');
  });

  it('the tie data really contains the cases that need each part of the sort key', async () => {
    await seedTies();
    const { items } = await runTool(toolContext(db, 'u', TODAY), 'get_upcoming_payments', { days: 90, limit: 100 });
    const sameDay = items.filter((i: any) => i.date === '2026-12-05').map((i: any) => i.kind);
    expect(sameDay.filter((k: string) => k === 'recurring_item')).toHaveLength(4);
    expect(sameDay).toContain('installment_plan');
    const bills = items.filter((i: any) => i.kind === 'credit_card_due');
    const days = bills.map((b: any) => b.date);
    expect(new Set(days).size, JSON.stringify(bills)).toBeLessThan(days.length);
  });

  it('refuses a cursor after the data, the query or the day changed, and a damaged one', async () => {
    const w = await seedTies();
    const ctx = toolContext(db, 'u', TODAY);
    for (const name of ['get_upcoming_payments', 'search_transactions', 'get_portfolio']) {
      const { page } = await runTool(ctx, name, { limit: 1 });
      const next = (over = {}, c = ctx) => runTool(c, name, { limit: 1, cursor: page.next_cursor, ...over });
      await expect(next()).resolves.toBeTruthy();
      await expect(next({}, toolContext(db, 'u', '2026-12-01'))).rejects.toThrow('跨日');
      for (const cursor of ['x', '%%%', btoa('null'), btoa('{}'), btoa(JSON.stringify({ v: 1, q: '', d: TODAY, s: 1, k: [1] }))]) {
        await expect(next({ cursor })).rejects.toThrow('cursor 格式不正確');
      }
      if (name === 'get_upcoming_payments') {
        await expect(next({ days: 31 })).rejects.toThrow('查詢條件與 cursor 不符');
        await expect(next({}, toolContext(db, 'u', TODAY, ['forecast:read']))).rejects.toThrow('查詢條件與 cursor 不符');
      }
      if (name === 'search_transactions') await expect(next({ query: '午餐' })).rejects.toThrow('查詢條件與 cursor 不符');
      await w.log(`new-${name}`, '2026-11-30', 5);
      await db.prepare("UPDATE user_sync_state SET change_seq = change_seq + 1 WHERE user_id = 'u'").run();
      await expect(next()).rejects.toThrow('資料已變更');
    }
  });

  it('long text gives shorter pages, never a cut-off list', async () => {
    const w = await seedAccount(db, 'u');
    for (let i = 0; i < 60; i++) await w.log(`l${String(i).padStart(2, '0')}`, '2026-11-20', 1, { item_name: '長'.repeat(900) });
    const pages = await readAllPages(toolContext(db, 'u', TODAY), 'search_transactions', { limit: 100 });
    expect(pages.length).toBeGreaterThan(2);
    expect(pages.flatMap((p) => p.items)).toHaveLength(60);
    for (const p of pages) expect(JSON.stringify(p).length).toBeLessThanOrEqual(MAX_OUTPUT_CHARS);
    expect(pages[0].page).toMatchObject({ has_more: true, total_count: 60 });
  });

  it('refuses to page through items it cannot tell apart', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { assertUniqueKeys } = await import('../worker/mcp/paging');
    expect(() => assertUniqueKeys('t', [['a', 1], ['a', 1]])).toThrow(McpToolError);
    expect(error.mock.calls[0]).toEqual(['[mcp] duplicate sort keys:', 't', 1]);
    error.mockRestore();
  });
});

describe('arguments', () => {
  it('ledgers: id or name; unknown or ambiguous names list the candidates', async () => {
    const w = await seedAccount(db, 'u');
    await w.ledger('L2', '旅遊');
    await w.ledger('L3', '旅遊');
    await w.ledger('L4', '舊帳本', { deleted_at: TS });
    const ctx = toolContext(db, 'u', TODAY);
    for (const name of ['get_budget_status', 'get_cashflow_summary', 'get_upcoming_payments', 'search_transactions']) {
      await expect(runTool(ctx, name, { ledger: 'L2' })).resolves.toBeTruthy();
      await expect(runTool(ctx, name, { ledger: '個人主帳本' })).resolves.toBeTruthy();
      await expect(runTool(ctx, name, { ledger: '旅遊' })).rejects.toThrow(/L2.*L3/);
      await expect(runTool(ctx, name, { ledger: '舊帳本' })).rejects.toThrow('找不到帳本');
    }
  });

  it('search range: last 3 months by default, at most 24 months, swapped when reversed', async () => {
    await seedAccount(db, 'u');
    const ctx = toolContext(db, 'u', '2026-12-14');
    const range = async (args: object) => {
      const r = await runTool(ctx, 'search_transactions', args as Record<string, unknown>);
      return [r.from, r.to];
    };
    expect(await range({})).toEqual(['2026-10-01', '2026-12-31']);
    expect(await range({ from: '2026-11-10' })).toEqual(['2026-11-10', '2026-12-31']);
    expect(await range({ from: '2020-02-10' })).toEqual(['2020-02-10', '2022-01-31']);
    expect(await range({ from: '2027-03-05' })).toEqual(['2027-03-05', '2027-03-31']);
    expect(await range({ to: '2025-02-10' })).toEqual(['2024-12-01', '2025-02-10']);
    expect(await range({ from: '2026-05-02', to: '2026-01-01' })).toEqual(['2026-01-01', '2026-05-02']);
    expect(await range({ from: '2024-12-14', to: '2026-12-14' })).toEqual(['2024-12-14', '2026-12-14']);
    await expect(range({ from: '2024-12-13', to: '2026-12-14' })).rejects.toThrow('24 個月');
    await expect(runTool(ctx, 'get_spending_breakdown', { from_month: '2025-01', to_month: '2026-12' })).resolves.toBeTruthy();
    await expect(runTool(ctx, 'get_spending_breakdown', { from_month: '2024-12', to_month: '2026-12' })).rejects.toThrow('24 個月');
    await expect(runTool(ctx, 'get_spending_breakdown', { from_month: '2026-12', to_month: '2026-11' })).rejects.toThrow('不可晚於');
  });

  it('rejects impossible dates, unknown arguments and too many keywords', async () => {
    await seedAccount(db, 'u');
    const ctx = toolContext(db, 'u', TODAY);
    for (const args of [{ from: '2026-02-30' }, { from: '2026-1-1' }, { month: '2026-01' }, { limit: 101 }, { types: ['x'] }]) {
      await expect(runTool(ctx, 'search_transactions', args)).rejects.toThrow();
    }
    await expect(runTool(ctx, 'search_transactions', { query: 'a b c d e f g h i j k' })).rejects.toThrow('10 個詞');
  });

  it('a ledger without a budget reports null, not 0', async () => {
    const w = await seedAccount(db, 'u');
    await w.ledger('L2', '旅遊');
    expect(await runTool(toolContext(db, 'u', TODAY), 'get_budget_status', { ledger: 'L2' })).toMatchObject({ budget: null, remaining: null, spent: 0 });
  });
});

describe('isolation and privacy', () => {
  it('two users with the same ledger ids and names never see each other', async () => {
    for (const u of ['u', 'v']) {
      const w = await seedAccount(db, u);
      await w.ledger('L2', '旅遊');
      await w.account('acc', `${u}-帳戶`);
      await w.stock('stk', `${u}-股票`);
      await w.log('l1', '2026-11-20', 100, { item_name: `${u}-a 午餐`, linked_account_id: 'acc' });
      await w.row('recurring_items', { id: 'r', item_name: `${u}-訂閱`, category: 'x', type: '訂閱扣款', amount: 1, cycle: '月繳', post_day: 5, status: '啟用' });
    }
    const out = JSON.stringify(await runAll(toolContext(db, 'u', TODAY)));
    for (const name of ['u-帳戶', 'u-股票', 'u-a 午餐', 'u-訂閱']) expect(out).toContain(name);
    expect(out).not.toContain('v-');
    expect((await runTool(toolContext(db, 'u', TODAY), 'search_transactions', { query: 'v-' })).page.total_count).toBe(0);
  });

  it('fields that must never be returned are absent from every tool', async () => {
    const S = 'SECRET';
    const policy = {
      id: `${S}-pid`, name: '壽險', insurer: `${S}-insurer`, policyType: 'life', insured: `${S}-insured`, policyNoMasked: `${S}1`, premium: 900,
      currency: 'TWD', cycle: 'monthly', firstDueDate: '2025-01-12', payYears: 20, status: 'active', ledgerId: 'default', note: `${S}-note`,
    };
    const w = await seedAccount(db, 'u', { insurance_policies_json: JSON.stringify([policy]) });
    await w.account('acc', '活存', { bank_code: `${S}-bank`, bank_account_no: `${S}-no`, note: `${S}-n`, card_perks_json: JSON.stringify({ note: S }) });
    await w.card('card', '卡', { credit_limit: 987654321, note: `${S}-n` });
    await w.stock('stk', '股票', { note: `${S}-n` });
    await w.stock('watch', `${S}-watchlist`, { is_watchlist: 1 });
    await w.ledger('L2', '旅遊', { note: `${S}-n` });
    await w.row('memos', { id: 'm', title: `${S}-memo`, body: `${S}-memo` });
    await w.log('l1', '2026-11-20', 100, { note: `${S}-n`, item_name: 'a 午餐', linked_account_id: 'acc', updated_by: `${S}-other` });
    await w.row('recurring_items', {
      id: 'r', item_name: '訂閱', category: 'x', type: '訂閱扣款', amount: 1, cycle: '月繳', post_day: 5, status: '啟用', note: `${S}-n`, updated_by: `${S}-other`,
    });
    const out = await runAll(toolContext(db, 'u', TODAY));
    expect(out.get_upcoming_payments.items.map((i: any) => i.title)).toContain('壽險');
    expect(JSON.stringify(out)).not.toContain(S);
    expect(JSON.stringify(out)).not.toContain('987654321');
  });

  it('summary:read reveals no single entry, account, policy, holding or plan', async () => {
    const S = 'SECRET';
    const w = await seedAccount(db, 'u', {
      category_budgets_json: JSON.stringify({ 餐飲: 100 }),
      insurance_policies_json: JSON.stringify([{
        id: 'p', name: `${S}-保單`, insurer: 'x', policyType: 'life', insured: 'x', premium: 900, currency: 'TWD', cycle: 'monthly',
        firstDueDate: '2025-01-12', payYears: 20, status: 'active', ledgerId: 'default',
      }]),
    });
    await w.account('acc', `${S}-帳戶`);
    await w.card('card', `${S}-卡`);
    await w.stock('stk', `${S}-股票`, { ticker: `${S}1` });
    await w.log('l1', '2026-11-20', 100, { item_name: `${S}-項目`, linked_account_id: 'card' });
    await w.log('l2', '2026-11-21', 100, { item_name: `${S}-稅`, type: '稅金與大額' });
    await w.row('recurring_items', { id: 'r', item_name: `${S}-訂閱`, category: 'x', type: '訂閱扣款', amount: 1, cycle: '月繳', post_day: 5, status: '啟用' });
    await w.row('installment_plans', { id: 'i', ledger_id: 'default', item_name: `${S}-分期`, total_amount: 12, total_installments: 12, start_ym: '2026-11', status: 'active' });
    await w.row('sinking_fund_items', { id: 's', item_name: `${S}-攤提`, category: 'x', total_amount: 12, months: 12, status: '啟用', start_ym: '2026-01' });
    const ctx = toolContext(db, 'u', TODAY, ['summary:read']);
    for (const tool of MCP_TOOLS.filter((t) => t.scope === 'summary:read')) {
      for (const extra of tool.name === 'get_spending_breakdown' ? [{ group_by: 'category' }, { group_by: 'type' }, { group_by: 'month' }] : [{}]) {
        expect(JSON.stringify(await runTool(ctx, tool.name, { ...argsFor(tool.name), ...extra })), tool.name).not.toContain(S);
      }
    }
    expect(MCP_TOOLS.filter((t) => t.scope === 'summary:read')).toHaveLength(4);
  });

  it('notes neither appear nor influence anything unless include_notes is set', async () => {
    const w = await seedAccount(db, 'u');
    await w.log('l1', '2026-11-20', 100, { note: '只在備註 É' });
    const ctx = toolContext(db, 'u', TODAY);
    for (const query of ['只在備註', 'é']) {
      expect(await runTool(ctx, 'search_transactions', { query })).toMatchObject({ total_expense: 0, page: { total_count: 0 } });
      const found = await runTool(ctx, 'search_transactions', { query, include_notes: true });
      expect(found.items[0].note).toBe('只在備註 É');
    }
    const before = await runTool(ctx, 'search_transactions');
    await db.prepare("UPDATE cashflow_logs SET note = 'changed'").run();
    expect(await runTool(ctx, 'search_transactions')).toEqual(before);
  });

  it('without portfolio:read the forecast hides holdings and says so', async () => {
    const w = await seedAccount(db, 'u');
    await w.stock('stk', '台積');
    await w.row('stock_transactions', { id: 't', asset_id: 'stk', date: '2025-12-10', tx_type: 'cash_dividend', shares: 0, total_amount: 500 });
    const hidden = await runTool(toolContext(db, 'u', TODAY, ['forecast:read']), 'get_upcoming_payments');
    expect(JSON.stringify(hidden)).not.toContain('台積');
    expect(hidden.warnings.join()).toContain('股利');
    const shown = await runTool(toolContext(db, 'u', TODAY), 'get_upcoming_payments');
    expect(shown.items).toMatchObject([{ kind: 'dividend_estimate', title: '台積 股利（預估）' }]);
  });

  it("another person's shared ledger is left out, with a warning while the membership is active", async () => {
    await seedAccount(db, 'u');
    const owner = await seedAccount(db, 'host');
    await owner.ledger('shared', '家庭');
    await owner.log('x', '2026-11-20', 777, { ledger_id: 'shared', item_name: 'a 餐飲-host' });
    const member = (user: string, role: string) =>
      insert(db, 'ledger_members', { ledger_id: 'shared', owner_user_id: 'host', member_user_id: user, role, include_in_net_worth: 1, joined_at: TS, updated_at: TS });
    await member('host', 'owner');
    await member('u', 'editor');
    const out = await runAll(toolContext(db, 'u', TODAY));
    for (const [name, result] of Object.entries(out)) expect(result.warnings, name).toContain(JOINED_LEDGER_WARNING);
    expect(JSON.stringify(out)).not.toMatch(/777|家庭|host/);
    const mine = await runAll(toolContext(db, 'host', TODAY));
    expect(mine.search_transactions.warnings).toEqual([]);
    await db.prepare("UPDATE ledger_members SET revoked_at = ? WHERE member_user_id = 'u'").bind(TS).run();
    expect((await runTool(toolContext(db, 'u', TODAY), 'get_portfolio')).warnings).toEqual([]);
  });

  it('an account that never synced gets an explanation and no rows are created', async () => {
    const ctx = toolContext(db, 'nobody', TODAY);
    for (const t of MCP_TOOLS) await expect(tryRun(ctx, t.name)).rejects.toThrow('還沒有資料');
    expect((await db.prepare("SELECT COUNT(*) AS n FROM app_settings").first<{ n: number }>())!.n).toBe(0);
  });
  const tryRun = (ctx: ReturnType<typeof toolContext>, name: string) => {
    const { ledger: _ledger, ...args } = argsFor(name);
    return runTool(ctx, name, args);
  };
});

describe('read-only and query cost', () => {
  it('no tool changes any table', async () => {
    await seedRandomAccount(db, 'u', TODAY, 7);
    const tables = (await db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all<{ name: string }>()).results;
    const dump = async () => JSON.stringify(await Promise.all(tables.map(async (t) => (await db.prepare(`SELECT * FROM ${t.name}`).all()).results)));
    const before = await dump();
    await runAll(toolContext(db, 'u', TODAY));
    expect(await dump()).toBe(before);
  });

  it('every statement is a plain read without a correlated subquery, in at most 2 D1 queries per call', async () => {
    await seedRandomAccount(db, 'u', TODAY, 8);
    const seen = new Set<string>();
    const recording = new Proxy(db, {
      get: (t, prop) => (prop === 'prepare' ? (sql: string) => (seen.add(sql), t.prepare(sql)) : Reflect.get(t, prop)),
    });
    for (const t of MCP_TOOLS) {
      const counting = createCountingD1(recording);
      const ctx = toolContext(counting.db, 'u', TODAY);
      await runTool(ctx, t.name, argsFor(t.name));
      expect(counting.count(), t.name).toBeLessThanOrEqual(2);
      expect(ctx.stats.rowsRead, t.name).toBeGreaterThan(0);
    }
    await runTool(toolContext(recording, 'u', TODAY), 'search_transactions', { query: 'é 咖啡 餐飲', include_notes: true });
    await runTool(toolContext(recording, 'u', TODAY), 'search_transactions', { query: '咖啡 餐飲', include_notes: true, types: ['日常花費'] });
    expect(seen.size).toBeGreaterThan(15);
    for (const sql of seen) {
      expect(sql).toMatch(/^SELECT /);
      expect(sql).not.toMatch(/SELECT \*/);
      const placeholders = Math.max(0, ...[...sql.matchAll(/\?(\d+)/g)].map((m) => Number(m[1])));
      const plan = await db.prepare(`EXPLAIN QUERY PLAN ${sql}`).bind(...Array(placeholders).fill('')).all<{ detail: string }>();
      expect(plan.results.length).toBeGreaterThan(0);
      expect(plan.results.map((r) => r.detail).join('\n')).not.toContain('CORRELATED');
    }
  });
});
