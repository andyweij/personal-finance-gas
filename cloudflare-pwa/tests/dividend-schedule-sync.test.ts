import { afterEach, describe, expect, it, vi } from 'vitest';
import { readUpcomingExDates, syncDividendSchedule, TWSE_EXRIGHT_URL } from '../worker/dividendSchedule';
import { runScheduledAutomation } from '../worker/automation';
import type { FetchLike } from '../worker/market';
import { createTestD1 } from './helpers/mockD1';

const TODAY = '2026-12-09';
const NOW = '2026-12-08T22:00:00.000Z';
const PROXY = { url: 'https://script.google.com/macros/s/TEST/exec', key: 'k'.repeat(32) };

const twseRow = (Date: string, Code: string, CashDividend: string, Exdividend = '息') => ({ Date, Code, Exdividend, CashDividend });
const tpexRow = (date: string, code: string, cash: string, type = '除息') => ({
  ExRrightsExDividendDate: date, SecuritiesCompanyCode: code, ExRrightsExDividend: type, CashDividend: cash,
});
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

function fetcher(twse: () => Response, tpex: () => Response = () => json([])): FetchLike {
  return async (url) => {
    if (url.startsWith(TWSE_EXRIGHT_URL)) return twse();
    if (url.startsWith(PROXY.url)) {
      expect(new URL(url).searchParams.get('dataset')).toBe('tpex_exright_prepost');
      return tpex();
    }
    throw new Error(`unexpected fetch ${url}`);
  };
}

async function rows(db: D1Database) {
  const res = await db.prepare('SELECT code, ex_date, source, cash_per_share FROM dividend_schedule ORDER BY code, ex_date')
    .all<{ code: string; ex_date: string; source: string; cash_per_share: number | null }>();
  return res.results.map((r) => `${r.code} ${r.ex_date} ${r.source} ${r.cash_per_share}`);
}
const sync = (db: D1Database, f: FetchLike, proxy: typeof PROXY | null = PROXY) =>
  syncDividendSchedule(db, f, TODAY, NOW, { proxy });

afterEach(() => vi.restoreAllMocks());

describe('syncDividendSchedule', () => {
  it('上市與上櫃各自寫入；後來才公告的金額覆蓋先前的 NULL', async () => {
    const db = createTestD1();
    const first = await sync(db, fetcher(() => json([twseRow('1151210', '2330', '')]), () => json([tpexRow('1151229', '6488', '6.00000000')])));
    expect(first).toMatchObject({ twse: 'complete', tpex: 'complete', rows: 2 });
    expect(await rows(db)).toEqual(['2330 2026-12-10 twse null', '6488 2026-12-29 tpex 6']);
    await sync(db, fetcher(() => json([twseRow('1151210', '2330', '7.000001')]), () => json([tpexRow('1151229', '6488', '6')])));
    expect(await rows(db)).toEqual(['2330 2026-12-10 twse 7.000001', '6488 2026-12-29 tpex 6']);
  });

  it('完整清單：改期或撤回的公告被刪除，只動該來源與未來日期', async () => {
    const db = createTestD1();
    await sync(db, fetcher(
      () => json([twseRow('1151210', '2330', '7'), twseRow('1151215', '2317', '5')]),
      () => json([tpexRow('1151229', '6488', '6')])
    ));
    await db.prepare("INSERT INTO dividend_schedule VALUES ('1101', '2026-12-01', 'twse', 1, ?)").bind(NOW).run(); // 已過去
    // 2330 由 12/10 改期為 12/15；2317 被撤回；上櫃來源這次失敗
    const res = await sync(db, fetcher(() => json([twseRow('1151215', '2330', '7')]), () => json({ ok: false, error: 'upstream_error' })));
    expect(res).toMatchObject({ twse: 'complete', tpex: 'fetch_failed' });
    expect(await rows(db)).toEqual(['1101 2026-12-01 twse 1', '2330 2026-12-15 twse 7', '6488 2026-12-29 tpex 6']);
  });

  it('部分錯誤：只 upsert，不刪除既有公告（A 更新、C 新增、B 保留）', async () => {
    const db = createTestD1();
    await sync(db, fetcher(() => json([twseRow('1151210', '2330', '7'), twseRow('1151212', '2317', '5')])), null);
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const res = await sync(db, fetcher(() => json([
      twseRow('1151210', '2330', '8'),   // A：金額更新
      twseRow('badDate', '2317', '5'),   // B：日期欄位格式錯誤
      twseRow('1151214', '2412', '3'),   // C：新公告
      twseRow('1151216', '2882', '2'),
    ])), null);
    expect(res.twse).toBe('partial');
    expect(await rows(db)).toEqual([
      '2317 2026-12-12 twse 5', '2330 2026-12-10 twse 8', '2412 2026-12-14 twse 3', '2882 2026-12-16 twse 2',
    ]);
  });

  it('抓取失敗、轉址、格式改變時保留上次的資料', async () => {
    const db = createTestD1();
    await sync(db, fetcher(() => json([twseRow('1151210', '2330', '7')])), null);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    for (const bad of [
      () => new Response('', { status: 302, headers: { location: '/errors' } }),
      () => new Response('oops', { status: 500 }),
      () => json({ not: 'an array' }),
      () => json([]),
      () => json([twseRow('x', 'y', 'z'), twseRow('x', 'y', 'z')]),
    ]) {
      const res = await sync(db, fetcher(bad), null);
      expect(['fetch_failed', 'format_changed']).toContain(res.twse);
      expect(await rows(db)).toEqual(['2330 2026-12-10 twse 7']);
    }
  });

  it('一個來源失敗不影響另一個；沒有中繼時不抓上櫃；舊版中繼視為不支援', async () => {
    const db = createTestD1();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const failTwse = await sync(db, fetcher(() => new Response('', { status: 503 }), () => json([tpexRow('1151229', '6488', '6')])));
    expect(failTwse).toMatchObject({ twse: 'fetch_failed', tpex: 'complete' });
    expect(await rows(db)).toEqual(['6488 2026-12-29 tpex 6']);

    const calls: string[] = [];
    const noProxy = await sync(db, async (url) => { calls.push(url); return json([twseRow('1151210', '2330', '7')]); }, null);
    expect(noProxy).toMatchObject({ twse: 'complete', tpex: 'skipped' });
    expect(calls).toEqual([TWSE_EXRIGHT_URL]); // 不直接連 TPEx

    const old = await sync(db, fetcher(() => json([twseRow('1151210', '2330', '7')]), () => json({ ok: false, error: 'bad_request' })));
    expect(old.tpex).toBe('unsupported');
    expect(await rows(db)).toContain('6488 2026-12-29 tpex 6'); // 不動既有上櫃資料
  });

  it('清除 30 天前的資料；讀取依代號與日期區間篩選', async () => {
    const db = createTestD1();
    await db.prepare("INSERT INTO dividend_schedule VALUES ('1101', '2026-10-01', 'twse', 1, ?)").bind(NOW).run();
    await db.prepare("INSERT INTO dividend_schedule VALUES ('1102', '2026-11-20', 'twse', 1, ?)").bind(NOW).run();
    await sync(db, fetcher(() => json([twseRow('1151210', '2330', '7'), twseRow('1160110', '2317', '5')])), null);
    expect(await rows(db)).toEqual(['1102 2026-11-20 twse 1', '2317 2027-01-10 twse 5', '2330 2026-12-10 twse 7']);
    expect(await readUpcomingExDates(db, ['2330', '2317', '9999'], TODAY, '2026-12-31')).toEqual([
      { code: '2330', exDate: '2026-12-10', source: 'twse', cashPerShare: 7 },
    ]);
    expect(await readUpcomingExDates(db, [], TODAY, '2026-12-31')).toEqual([]);
  });
});

describe('runScheduledAutomation：dividend-schedule 步驟', () => {
  it('只在 06:00（0 22 * * *）執行，且不超過 D1 預算', async () => {
    const db = createTestD1();
    const f: FetchLike = async (url) => {
      if (url.startsWith(TWSE_EXRIGHT_URL)) return json([twseRow('1151210', '2330', '7')]);
      return new Response('{}', { status: 404 });
    };
    const now = new Date('2026-12-08T22:00:00Z');
    const evening = await runScheduledAutomation(db, '0 15 * * *', now, { fetchImpl: f });
    expect(evening.steps.some((s) => s.step === 'dividend-schedule')).toBe(false);
    const morning = await runScheduledAutomation(db, '0 22 * * *', now, { fetchImpl: f });
    expect(morning.steps.find((s) => s.step === 'dividend-schedule')).toMatchObject({ ok: true, detail: expect.stringContaining('twse complete') });
    expect(morning.d1Queries).toBeLessThanOrEqual(50);
    expect(await rows(db)).toEqual(['2330 2026-12-10 twse 7']);
  });
});
