/**
 * v2.13.0：推播通知 —— 共用規則、API、每小時排程（每日記帳提醒、預算提醒）。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CASHFLOW_TYPES } from '../shared/constants';
import { todayInTimeZone } from '../shared/dates';
import {
  DEFAULT_PUSH_PREFS,
  budgetAlertLevel,
  budgetAlertPayload,
  collectBillAlerts,
  collectExDividendAlerts,
  collectInsurancePremiumAlerts,
  collectTimeDepositAlerts,
  isBillAlertHour,
  readBillAlertHistory,
  recordBillAlert,
  dailyReminderPayload,
  hourInTimeZone,
  normalizePushPrefs,
  shouldSendBudgetAlert,
  startOfLocalDayUtc,
} from '../shared/pushNotifications';
import { createApp } from '../worker/index';
import { runPushNotifications, upsertPushSubscription } from '../worker/push';
import { base64UrlEncode } from '../worker/webPush';
import type { WorkerEnv } from '../worker/types';
import type { UpcomingObligation } from '../shared/cashflowForecast';
import { createCountingD1, createTestD1 } from './helpers/mockD1';
import { insurancePremiumRecordId, premiumPeriodKey } from '../shared/insurance';
import { processSyncRequest } from '../worker/sync';
import type { InsurancePolicy } from '../shared/types';

const BASE = 'https://finance.example.com';
const TZ = 'Asia/Taipei';
/** 2026-12-04 21:00 in Taipei */
const AT_21 = new Date('2026-12-04T13:00:00Z');

async function makeVapid() {
  const pair = (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])) as CryptoKeyPair;
  const jwk = await crypto.subtle.exportKey('jwk', pair.privateKey);
  return {
    VAPID_PUBLIC_KEY: base64UrlEncode(new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey))),
    VAPID_PRIVATE_KEY: String(jwk.d),
    VAPID_SUBJECT: 'mailto:test@example.invalid',
  };
}

async function makeSubscription(endpoint: string) {
  const pair = (await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits'])) as CryptoKeyPair;
  return {
    endpoint,
    keys: {
      p256dh: base64UrlEncode(new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey))),
      auth: base64UrlEncode(crypto.getRandomValues(new Uint8Array(16))),
    },
  };
}

function fakePushService(status = 201) {
  const calls: string[] = [];
  const impl = (async (url: string) => {
    calls.push(String(url));
    return new Response('', { status: typeof status === 'number' ? status : 201 });
  }) as unknown as typeof fetch;
  return { calls, impl };
}

describe('collectExDividendAlerts（Pkg J2）', () => {
  const holding = { code: '2330', name: '台積電', shares: 1500, exDate: '2026-12-10', cashPerShare: 7 as number | null };
  it('只在除息日前一天產生；鎖定畫面只放名稱與代號，不放持股數或金額', () => {
    const [alert] = collectExDividendAlerts([holding], '2026-12-09');
    expect(alert.key).toBe('exd:2330:2026-12-10');
    expect(alert.payload).toMatchObject({ title: '除息提醒', body: '「台積電」（2330）明天除息' });
    expect(alert.payload.body).not.toMatch(/股[^利]|元|1,500|7/);
    expect(collectExDividendAlerts([{ ...holding, cashPerShare: null }], '2026-12-09')[0].payload.body)
      .toBe('「台積電」（2330）明天除息');
    // 名稱含數字時改用通用稱呼，避免名稱本身帶出金額
    expect(collectExDividendAlerts([{ ...holding, name: '存股 10 萬' }], '2026-12-09')[0].payload.body)
      .toBe('你持有的股票（2330）明天除息');
    expect(collectExDividendAlerts([holding], '2026-12-08')).toEqual([]);
    expect(collectExDividendAlerts([holding], '2026-12-10')).toEqual([]);
    expect(collectExDividendAlerts([{ ...holding, shares: 0 }], '2026-12-09')).toEqual([]);
  });
  it('去重鍵 exd 會保留在送出紀錄中', () => {
    expect(readBillAlertHistory('{"exd:2330:2026-12-10":"2026-12-09"}', '2026-12-09').size).toBe(1);
  });
});

describe('collectInsurancePremiumAlerts（Pkg F）', () => {
  const pol = (overrides: Partial<InsurancePolicy> = {}): InsurancePolicy => ({
    id: 'pol-1', name: 'OO 終身醫療', insurer: '某某人壽', policyType: 'medical', insured: '自己', policyNoMasked: '****1234',
    premium: 12345, currency: 'TWD', cycle: 'annual', firstDueDate: '2026-12-18', payYears: 20, maturityDate: null,
    status: 'active', ledgerId: 'default', note: '', remindDaysBefore: 14, ...overrides,
  });

  it('繳費日前 remindDaysBefore 天與前 1 天各一次，其他天不送', () => {
    expect(collectInsurancePremiumAlerts([pol()], '2026-12-04').map((a) => a.key)).toEqual(['ins:pol-1:2026-12-18:-14']);
    expect(collectInsurancePremiumAlerts([pol()], '2026-12-17').map((a) => a.key)).toEqual(['ins:pol-1:2026-12-18:-1']);
    for (const day of ['2026-12-03', '2026-12-05', '2026-12-16', '2026-12-18']) {
      expect(collectInsurancePremiumAlerts([pol()], day)).toEqual([]);
    }
    expect(collectInsurancePremiumAlerts([pol({ remindDaysBefore: 3 })], '2026-12-15').map((a) => a.key)).toEqual(['ins:pol-1:2026-12-18:-3']);
    // 0 = 不提醒；只有 1 天時只送一次
    expect(collectInsurancePremiumAlerts([pol({ remindDaysBefore: 0 })], '2026-12-17')).toEqual([]);
    expect(collectInsurancePremiumAlerts([pol({ remindDaysBefore: 1 })], '2026-12-17')).toHaveLength(1);
    // 非繳費中、已記錄的這期都不提醒
    expect(collectInsurancePremiumAlerts([pol({ status: 'paid_up' })], '2026-12-04')).toEqual([]);
    expect(collectInsurancePremiumAlerts([pol()], '2026-12-04', new Set([premiumPeriodKey('pol-1', '2026-12-18')]))).toEqual([]);
  });

  it('文字不含金額、百分比或保單號碼；名稱含數字時改用通稱', () => {
    const [alert] = collectInsurancePremiumAlerts([pol()], '2026-12-15'.replace('15', '04'));
    expect(alert.payload).toMatchObject({ title: '保費提醒', body: '「OO 終身醫療」將於 14 天後繳費', tag: 'ins:pol-1:2026-12-18:-14' });
    const [tomorrow] = collectInsurancePremiumAlerts([pol()], '2026-12-17');
    expect(tomorrow.payload.body).toBe('「OO 終身醫療」明天繳費，記得確認扣款帳戶喔');
    for (const a of [alert, tomorrow]) expect(JSON.stringify(a.payload)).not.toMatch(/12,?345|NT|\$|%|1234/);
    const [numeric] = collectInsurancePremiumAlerts([pol({ name: '保費 12345 元' })], '2026-12-04');
    expect(numeric.payload.body).toBe('你的保單將於 14 天後繳費');
  });

  it('去重鍵 ins 會保留在送出紀錄中', () => {
    const history = readBillAlertHistory(JSON.stringify({ 'ins:pol-1:2026-12-18:-14': '2026-12-04', 'bogus:x': '2026-12-04' }), '2026-12-05');
    expect([...history.keys()]).toEqual(['ins:pol-1:2026-12-18:-14']);
  });
});

describe('push rules', () => {
  it('normalizes preferences', () => {
    expect(normalizePushPrefs(undefined)).toEqual(DEFAULT_PUSH_PREFS);
    expect(normalizePushPrefs({ dailyReminder: false, reminderHour: 7, budgetAlert: false })).toEqual({
      dailyReminder: false,
      reminderHour: 7,
      budgetAlert: false,
      billAlert: true,
    });
    expect(normalizePushPrefs({ billAlert: false }).billAlert).toBe(false);
    expect(normalizePushPrefs({ reminderHour: 24 }).reminderHour).toBe(21);
    expect(normalizePushPrefs({ reminderHour: 8.5 }).reminderHour).toBe(21);
    expect(normalizePushPrefs({ dailyReminder: 'yes' }).dailyReminder).toBe(true);
  });

  it('alerts at 80% and when over budget, once per level per month', () => {
    expect(budgetAlertLevel(null)).toBe(0);
    expect(budgetAlertLevel(79.9)).toBe(0);
    expect(budgetAlertLevel(80)).toBe(80);
    expect(budgetAlertLevel(100)).toBe(80);
    expect(budgetAlertLevel(100.1)).toBe(100);
    expect(shouldSendBudgetAlert(80, '2026-12', { month: null, level: 0 })).toBe(true);
    expect(shouldSendBudgetAlert(80, '2026-12', { month: '2026-12', level: 80 })).toBe(false);
    expect(shouldSendBudgetAlert(100, '2026-12', { month: '2026-12', level: 80 })).toBe(true);
    expect(shouldSendBudgetAlert(80, '2026-12', { month: '2026-12', level: 100 })).toBe(false);
    expect(shouldSendBudgetAlert(80, '2027-01', { month: '2026-12', level: 100 })).toBe(true);
    expect(shouldSendBudgetAlert(0, '2026-12', { month: null, level: 0 })).toBe(false);
  });

  it('never puts amounts on the lock screen', () => {
    for (let d = 1; d <= 31; d++) {
      expect(dailyReminderPayload(`2026-12-${String(d).padStart(2, '0')}`).body).not.toMatch(/\d/);
    }
    for (const level of [80, 100] as const) {
      expect(budgetAlertPayload(level, 12).body.replace('12 月', '')).not.toMatch(/\d/);
    }
  });

  it('only builds due-window alerts and excludes amounts even from user-entered names', () => {
    const obligation: UpcomingObligation = {
      sourceId: 'card', sourceKind: 'credit_card_due', title: '玉山卡 $1234 10%', date: '2026-12-07',
      direction: 'out', currency: 'TWD', amountNative: 1234, twdAmount: 1234, accountId: null, isEstimate: false,
    };
    const alerts = collectBillAlerts([
      obligation,
      { ...obligation, sourceId: 'estimate', isEstimate: true },
      { ...obligation, sourceId: 'sink', sourceKind: 'sinking_due', date: '2026-12-04', title: '保費' },
      { ...obligation, sourceId: 'year', sourceKind: 'recurring', date: '2026-12-11', title: '訂閱' },
      { ...obligation, sourceId: 'yesterday', date: '2026-12-03' },
    ], '2026-12-04');
    expect(alerts.map((a) => a.key)).toEqual(['cc:card:2026-12-07:-3', 'sink:sink:2026-12', 'rec:year:2026-12-11:-7']);
    expect(alerts[0].payload.body).toContain('3 天後');
    expect(alerts.map((a) => a.payload.body).join(' ')).not.toMatch(/1234|10%|\$/);
    expect(collectBillAlerts([obligation], '2026-12-07')[0].key).toBe('cc:card:2026-12-07:0');
    // A statement that closes 3 days or less before its due date gets the advance reminder once it appears.
    const short = collectBillAlerts([obligation], '2026-12-05');
    expect(short.map((a) => a.key)).toEqual(['cc:card:2026-12-07:-3']);
    expect(short[0].payload.body).toContain('2 天後');
    expect(collectBillAlerts([obligation], '2026-12-03')).toEqual([]);
    expect([8, 9, 10, 11, 12].filter(isBillAlertHour)).toEqual([9, 10, 11]);
  });

  it('prunes old history and caps bytes while retaining current dedup keys', () => {
    const today = '2026-12-04';
    const history = readBillAlertHistory(JSON.stringify({
      'cc:a:2026-10-10:0': '2026-10-10', 'sink:stay:2026-12': '2026-12-01', 'bad-key': today,
    }), today);
    expect([...history.keys()]).toEqual(['sink:stay:2026-12']);
    for (let index = 0; index < 40; index++) {
      history.set(`cc:${'卡'.repeat(25)}${index}:2026-11-20:0`, '2026-11-20');
    }
    const next = recordBillAlert(history, 'cc:new:2026-12-04:0', today)!;
    expect(new TextEncoder().encode(JSON.stringify(Object.fromEntries(next))).length).toBeLessThan(2048);
    expect(next.get('sink:stay:2026-12')).toBe('2026-12-01');
    expect(next.get('cc:new:2026-12-04:0')).toBe(today);
  });

  it('works out the local hour and the start of the local day', () => {
    expect(hourInTimeZone(AT_21, TZ)).toBe(21);
    expect(hourInTimeZone(new Date('2026-12-04T16:30:00Z'), TZ)).toBe(0);
    expect(startOfLocalDayUtc(AT_21, TZ).toISOString()).toBe('2026-12-03T16:00:00.000Z');
  });
});

describe('push API and hourly run', () => {
  const app = createApp();
  let db: D1Database;
  let env: WorkerEnv;
  let cookie = '';

  async function call(method: string, path: string, body?: unknown) {
    return app.request(
      BASE + path,
      {
        method,
        headers: { 'content-type': 'application/json', cookie, origin: BASE },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      },
      env
    );
  }

  async function userId(): Promise<string> {
    const row = await db.prepare('SELECT id FROM users LIMIT 1').first<{ id: string }>();
    return row!.id;
  }

  async function addLog(opts: { date: string; createdAt: string; amount: number; type?: string; source?: string }) {
    const uid = await userId();
    await db
      .prepare(
        `INSERT INTO cashflow_logs (user_id, id, date, year_month, type, category, item_name, amount, currency, fx_rate, twd_amount, source, note, ledger_id, created_at, updated_at, version)
         VALUES (?, ?, ?, ?, ?, '餐飲', 'test', ?, 'TWD', 1, ?, ?, '', 'default', ?, ?, 1)`
      )
      .bind(uid, crypto.randomUUID(), opts.date, opts.date.slice(0, 7), opts.type ?? CASHFLOW_TYPES.DAILY_EXPENSE, opts.amount, opts.amount, opts.source ?? '手機記帳', opts.createdAt, opts.createdAt)
      .run();
  }

  beforeEach(async () => {
    db = createTestD1();
    env = { DB: db, SETUP_SECRET: 'test-bootstrap-secret-123', APP_TIMEZONE: TZ, ...(await makeVapid()) };
    const res = await app.request(
      BASE + '/api/auth/setup',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ setupSecret: 'test-bootstrap-secret-123', password: 'StrongPassword!2026' }),
      },
      env
    );
    expect(res.status).toBe(200);
    cookie = `pf_session=${/pf_session=([^;]+)/.exec(res.headers.get('set-cookie') || '')![1]}`;
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('reports whether push is configured', async () => {
    const on = await (await call('GET', '/api/push/config')).json();
    expect(on).toEqual({ available: true, publicKey: env.VAPID_PUBLIC_KEY });
    env = { ...env, VAPID_PRIVATE_KEY: undefined };
    const off = await (await call('GET', '/api/push/config')).json();
    expect(off).toEqual({ available: false, publicKey: null });
    expect((await call('POST', '/api/push/subscription', { subscription: {} })).status).toBe(503);
  });

  it('requires sign-in', async () => {
    cookie = '';
    expect((await call('GET', '/api/push/config')).status).toBe(401);
  });

  it('Pkg J2: GET /api/dividend-schedule 只回傳自己持有的台股，需要登入', async () => {
    const owner = await userId();
    for (const [id, ticker, sub] of [['a', '2330', '台股'], ['b', '6488.TWO', '台股'], ['c', 'VOO', '美股/ETF']]) {
      await db.prepare(`INSERT INTO asset_items (user_id, id, major_type, sub_category, item_name, ticker, quantity_or_amount, unit_price,
        currency, created_at, updated_at) VALUES (?, ?, '資產', ?, ?, ?, 100, 1, ?, ?, ?)`)
        .bind(owner, id, sub, ticker, ticker, sub === '台股' ? 'TWD' : 'USD', stamp, stamp).run();
    }
    for (const [code, date, source] of [['2330', '2099-01-01', 'twse'], ['6488', '2099-01-02', 'tpex'], ['1101', '2099-01-02', 'twse']]) {
      await db.prepare('INSERT INTO dividend_schedule VALUES (?, ?, ?, 1.5, ?)').bind(code, date, source, stamp).run();
    }
    // 和路由一樣用 APP_TIMEZONE 的今天：用 UTC 日期的話，UTC 16 點後（台北已是隔天）會落在範圍外
    const today = todayInTimeZone(TZ);
    await db.prepare("INSERT INTO dividend_schedule VALUES ('2330', ?, 'twse', 2, ?)").bind(today, stamp).run();
    const body = await (await call('GET', '/api/dividend-schedule')).json() as { items: Array<{ code: string }>; tpexDataPresent: boolean; holdsTaiwanStocks: boolean };
    expect(body.items.map((i) => i.code)).toEqual(['2330']); // 2099 年的不在 30 天內、1101 未持有
    expect(body).toMatchObject({ tpexDataPresent: true, holdsTaiwanStocks: true });
    // 其他分頁切換帳號時（x-expected-user 不符）回 409，不回傳這個帳號的持股
    const mismatch = await app.request(`${BASE}/api/dividend-schedule`, { headers: { cookie, 'x-expected-user': 'someone-else' } }, env);
    expect(mismatch.status).toBe(409);
    expect((await app.request(`${BASE}/api/dividend-schedule`, { headers: { cookie, 'x-expected-user': owner } }, env)).status).toBe(200);
    cookie = '';
    expect((await call('GET', '/api/dividend-schedule')).status).toBe(401);
  });

  it('subscribes, reads, updates, tests and unsubscribes a device', async () => {
    const sub = await makeSubscription('https://push.example.test/device-1');
    expect((await call('POST', '/api/push/subscription', { subscription: { endpoint: 'http://x', keys: sub.keys } })).status).toBe(400);
    expect((await call('POST', '/api/push/subscription', { subscription: { endpoint: sub.endpoint, keys: { p256dh: 'x', auth: 'y' } } })).status).toBe(400);

    const saved = await call('POST', '/api/push/subscription', { subscription: sub, prefs: { reminderHour: 20 } });
    expect(saved.status).toBe(200);
    expect(((await saved.json()) as { prefs: unknown }).prefs).toEqual({ dailyReminder: true, reminderHour: 20, budgetAlert: true, billAlert: true });

    const status = await (await call('POST', '/api/push/subscription/status', { endpoint: sub.endpoint })).json();
    expect(status).toEqual({ subscribed: true, prefs: { dailyReminder: true, reminderHour: 20, budgetAlert: true, billAlert: true } });

    const upd = await call('PUT', '/api/push/subscription/prefs', { endpoint: sub.endpoint, prefs: { dailyReminder: false, reminderHour: 9, budgetAlert: true, billAlert: false } });
    expect(upd.status).toBe(200);
    expect((await call('PUT', '/api/push/subscription/prefs', { endpoint: 'https://push.example.test/other', prefs: {} })).status).toBe(404);

    const expected = { dailyReminder: false, reminderHour: 9, budgetAlert: true, billAlert: false };
    expect(await upd.json()).toEqual({ ok: true, prefs: expected });
    expect(await (await call('POST', '/api/push/subscription', { subscription: sub })).json())
      .toEqual({ ok: true, prefs: expected });
    // An old client does not send billAlert and should keep the device's existing preference.
    expect(await (await call('PUT', '/api/push/subscription/prefs', {
      endpoint: sub.endpoint, prefs: { dailyReminder: false, reminderHour: 10, budgetAlert: true },
    })).json()).toEqual({ ok: true, prefs: { ...expected, reminderHour: 10 } });

    const service = fakePushService(201);
    vi.stubGlobal('fetch', service.impl);
    expect((await call('POST', '/api/push/test', { endpoint: sub.endpoint })).status).toBe(200);
    expect(service.calls).toEqual([sub.endpoint]);

    // Rejected test push: the toast shows the push service's status and reason, the log never holds the endpoint token.
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.stubGlobal('fetch', (async () => new Response(JSON.stringify({ reason: 'BadJwtToken' }), { status: 403 })) as unknown as typeof fetch);
    const rejected = await call('POST', '/api/push/test', { endpoint: sub.endpoint });
    expect(rejected.status).toBe(502);
    expect(await rejected.json()).toEqual({
      error: '推播服務沒有接受這則通知（403 BadJwtToken），請關閉後重新開啟通知再試一次。',
      pushStatus: 403,
    });
    expect(warn).toHaveBeenCalledTimes(1);
    const logged = JSON.stringify(warn.mock.calls[0]);
    expect(logged).toContain('push.example.test');
    expect(logged).toContain('BadJwtToken');
    expect(logged).not.toContain('device-1');
    // A non-JSON body shows the status code only.
    vi.stubGlobal('fetch', (async () => new Response('<html>oops</html>', { status: 500 })) as unknown as typeof fetch);
    expect(((await (await call('POST', '/api/push/test', { endpoint: sub.endpoint })).json()) as { error: string }).error)
      .toBe('推播服務沒有接受這則通知（500），請關閉後重新開啟通知再試一次。');
    warn.mockRestore();
    vi.stubGlobal('fetch', service.impl);

    expect((await call('POST', '/api/push/unsubscribe', { endpoint: sub.endpoint })).status).toBe(200);
    const after = await (await call('POST', '/api/push/subscription/status', { endpoint: sub.endpoint })).json();
    expect(after).toEqual({ subscribed: false, prefs: null });
  });

  it('sends the daily reminder once at the chosen hour, only when nothing was logged today', async () => {
    const sub = await makeSubscription('https://push.example.test/daily');
    await call('POST', '/api/push/subscription', { subscription: sub, prefs: { reminderHour: 21, budgetAlert: false } });
    const keys = { publicKey: env.VAPID_PUBLIC_KEY!, privateKey: env.VAPID_PRIVATE_KEY!, subject: env.VAPID_SUBJECT! };

    // 20:00 — not the chosen hour
    let service = fakePushService();
    let res = await runPushNotifications(db, keys, new Date('2026-12-04T12:00:00Z'), { fetchImpl: service.impl, timeZone: TZ });
    expect(service.calls).toHaveLength(0);

    // an automatic posting today does not count as logging
    await addLog({ date: '2026-12-04', createdAt: '2026-12-04T00:00:05Z', amount: 100, source: '自動入帳' });
    res = await runPushNotifications(db, keys, AT_21, { fetchImpl: service.impl, timeZone: TZ });
    expect(res.dailySent).toBe(1);
    expect(service.calls).toEqual([sub.endpoint]);

    // same day again: already handled
    service = fakePushService();
    res = await runPushNotifications(db, keys, new Date('2026-12-04T13:20:00Z'), { fetchImpl: service.impl, timeZone: TZ });
    expect(service.calls).toHaveLength(0);

    // next day, something logged (entered today for an earlier date) → skipped
    await addLog({ date: '2026-12-01', createdAt: '2026-12-05T02:00:00Z', amount: 100 });
    res = await runPushNotifications(db, keys, new Date('2026-12-05T13:00:00Z'), { fetchImpl: service.impl, timeZone: TZ });
    expect(res.dailySkipped).toBe(1);
    expect(service.calls).toHaveLength(0);
  });

  it('sends budget alerts at 80% and over 100%, once each, during the day only', async () => {
    const sub = await makeSubscription('https://push.example.test/budget');
    await call('POST', '/api/push/subscription', { subscription: sub, prefs: { dailyReminder: false } });
    const keys = { publicKey: env.VAPID_PUBLIC_KEY!, privateKey: env.VAPID_PRIVATE_KEY!, subject: env.VAPID_SUBJECT! };
    const noon = new Date('2026-12-04T04:00:00Z');
    const service = fakePushService();

    await addLog({ date: '2026-12-02', createdAt: '2026-12-02T03:00:00Z', amount: 30000 }); // 66.7% of 45,000
    let res = await runPushNotifications(db, keys, noon, { fetchImpl: service.impl, timeZone: TZ });
    expect(res.budgetSent).toBe(0);

    await addLog({ date: '2026-12-03', createdAt: '2026-12-03T03:00:00Z', amount: 7000 }); // 82%
    // 23:00 — quiet hours, nothing yet
    res = await runPushNotifications(db, keys, new Date('2026-12-04T15:00:00Z'), { fetchImpl: service.impl, timeZone: TZ });
    expect(res.budgetSent).toBe(0);
    res = await runPushNotifications(db, keys, noon, { fetchImpl: service.impl, timeZone: TZ });
    expect(res.budgetSent).toBe(1);
    res = await runPushNotifications(db, keys, new Date('2026-12-04T05:00:00Z'), { fetchImpl: service.impl, timeZone: TZ });
    expect(res.budgetSent).toBe(0); // already told about 80%

    await addLog({ date: '2026-12-04', createdAt: '2026-12-04T05:30:00Z', amount: 9000 }); // 102%
    res = await runPushNotifications(db, keys, new Date('2026-12-04T06:00:00Z'), { fetchImpl: service.impl, timeZone: TZ });
    expect(res.budgetSent).toBe(1);
    const row = await db.prepare('SELECT budget_month, budget_level FROM push_subscriptions').first();
    expect(row).toEqual({ budget_month: '2026-12', budget_level: 100 });
    expect(service.calls).toHaveLength(2);
  });

  it('drops a subscription the push service says is gone, and skips deactivated accounts', async () => {
    const keys = { publicKey: env.VAPID_PUBLIC_KEY!, privateKey: env.VAPID_PRIVATE_KEY!, subject: env.VAPID_SUBJECT! };
    const a = await makeSubscription('https://push.example.test/gone');
    await call('POST', '/api/push/subscription', { subscription: a, prefs: { reminderHour: 21 } });
    const gone = fakePushService(410);
    let res = await runPushNotifications(db, keys, AT_21, { fetchImpl: gone.impl, timeZone: TZ });
    expect(res.failed).toBe(1);
    expect(await db.prepare('SELECT COUNT(*) AS n FROM push_subscriptions').first()).toEqual({ n: 0 });

    const b = await makeSubscription('https://push.example.test/inactive');
    await call('POST', '/api/push/subscription', { subscription: b, prefs: { reminderHour: 21 } });
    await db.prepare('UPDATE users SET is_active = 0').run();
    const service = fakePushService();
    res = await runPushNotifications(db, keys, new Date('2026-12-05T13:00:00Z'), { fetchImpl: service.impl, timeZone: TZ });
    expect(res.subscriptions).toBe(0);
    expect(service.calls).toHaveLength(0);
  });

  const stamp = '2026-11-01T00:00:00Z';
  const morning = (day: number, hour = 9) =>
    new Date(`2026-12-${String(day).padStart(2, '0')}T${String(hour - 8).padStart(2, '0')}:00:00Z`);
  const pushKeys = () => ({ publicKey: env.VAPID_PUBLIC_KEY!, privateKey: env.VAPID_PRIVATE_KEY!, subject: env.VAPID_SUBJECT! });

  async function addUser(id: string) {
    await db.prepare("INSERT INTO users (id, username, password_hash, password_salt, created_at, updated_at) VALUES (?, ?, '', '', ?, ?)")
      .bind(id, id, stamp, stamp).run();
  }

  async function addCard(id: string, owner: string, amount: number, ledgerId = 'default') {
    await db.prepare(`INSERT INTO asset_items (user_id, id, major_type, sub_category, item_name, quantity_or_amount,
      is_credit_card, credit_billing_day, credit_due_day, ledger_id, created_at, updated_at)
      VALUES (?, ?, '負債', '信用卡', '玉山卡', ?, 1, 20, 7, ?, ?, ?)`)
      .bind(owner, id, amount, ledgerId, stamp, stamp).run();
  }

  it('alerts only the data owner for unpaid shared-ledger cards at three days and on the due date', async () => {
    const owner = await userId();
    await addUser('other');
    await addCard('shared-card', owner, 25000, 'shared');
    await addCard('paid-card', owner, 25000, 'shared');
    await db.prepare(`INSERT INTO savings_adjustments (user_id, id, account_id, date, amount, twd_amount, created_at, updated_at)
      VALUES (?, 'payment', 'paid-card', '2026-12-03', -25000, -25000, ?, ?)`).bind(owner, stamp, stamp).run();
    await db.prepare(`INSERT INTO ledger_members (ledger_id, owner_user_id, member_user_id, role, joined_at, updated_at)
      VALUES ('shared', ?, 'other', 'editor', ?, ?)`).bind(owner, stamp, stamp).run();
    const ownerDevice = await makeSubscription('https://push.example.test/owner-device');
    const memberDevice = await makeSubscription('https://push.example.test/member-device');
    const offDevice = await makeSubscription('https://push.example.test/off-device');
    const prefs = { ...DEFAULT_PUSH_PREFS, dailyReminder: false, budgetAlert: false };
    await upsertPushSubscription(db, owner, { ...ownerDevice.keys, endpoint: ownerDevice.endpoint }, prefs, '');
    await upsertPushSubscription(db, 'other', { ...memberDevice.keys, endpoint: memberDevice.endpoint }, prefs, '');
    await upsertPushSubscription(db, owner, { ...offDevice.keys, endpoint: offDevice.endpoint }, { ...prefs, billAlert: false }, '');
    const service = fakePushService();
    const options = { fetchImpl: service.impl, timeZone: TZ };
    expect((await runPushNotifications(db, pushKeys(), morning(4, 8), options)).billSent).toBe(0);
    expect((await runPushNotifications(db, pushKeys(), morning(4, 12), options)).billSent).toBe(0);
    expect((await runPushNotifications(db, pushKeys(), morning(4), options)).billSent).toBe(1);
    expect((await runPushNotifications(db, pushKeys(), morning(4, 10), options)).billSent).toBe(0);
    expect((await runPushNotifications(db, pushKeys(), morning(5), options)).billSent).toBe(0);
    expect((await runPushNotifications(db, pushKeys(), morning(7), options)).billSent).toBe(1);
    expect(service.calls).toEqual([ownerDevice.endpoint, ownerDevice.endpoint]);
    const row = await db.prepare('SELECT sent_alerts_json FROM push_subscriptions WHERE endpoint = ?')
      .bind(ownerDevice.endpoint).first<{ sent_alerts_json: string }>();
    expect(JSON.parse(row!.sent_alerts_json)).toEqual({
      'cc:shared-card:2026-12-07:-3': '2026-12-04', 'cc:shared-card:2026-12-07:0': '2026-12-07',
    });
  });

  it('alerts for unpaid current-month sinking funds and yearly renewals already posted to a card', async () => {
    const owner = await userId();
    await addCard('card', owner, 0);
    for (const [id, ym] of [['due', '2026-11'], ['paid', '2026-11'], ['old', '2026-10']]) {
      await db.prepare(`INSERT INTO sinking_fund_items (user_id, id, item_name, category, total_amount, months, start_ym, created_at, updated_at)
        VALUES (?, ?, ?, '保費', 5000, 2, ?, ?, ?)`).bind(owner, id, id, ym, stamp, stamp).run();
    }
    await db.prepare(`INSERT INTO recurring_items (user_id, id, item_name, category, type, amount, cycle, billing_spec, post_day, linked_account_id, created_at, updated_at)
      VALUES (?, 'yearly', '續訂', '影音', '訂閱扣款', 900, '年繳', '12', 11, 'card', ?, ?)`).bind(owner, stamp, stamp).run();
    await db.prepare(`INSERT INTO cashflow_logs (user_id, id, date, year_month, type, category, item_name, amount, twd_amount,
      source, linked_account_id, recurring_dedup_key, sinking_item_id, created_at, updated_at) VALUES
      (?, 'posted', '2026-12-11', '2026-12', '訂閱扣款', '影音', '續訂', 900, 900, '自動入帳', 'card', 'rec:yearly:2026-12', NULL, ?, ?),
      (?, 'paid', '2026-12-02', '2026-12', '稅金與大額', '保費', 'paid', 5000, 5000, '手機記帳', NULL, NULL, 'paid', ?, ?)`)
      .bind(owner, stamp, stamp, owner, stamp, stamp).run();
    const sub = await makeSubscription('https://push.example.test/due-items');
    await call('POST', '/api/push/subscription', { subscription: sub, prefs: { dailyReminder: false, budgetAlert: false } });
    const service = fakePushService();
    const options = { fetchImpl: service.impl, timeZone: TZ };
    expect((await runPushNotifications(db, pushKeys(), morning(4), options)).billSent).toBe(2);
    expect((await runPushNotifications(db, pushKeys(), morning(4, 10), options)).billSent).toBe(0);
    expect((await runPushNotifications(db, pushKeys(), morning(5), options)).billSent).toBe(0);
    const row = await db.prepare('SELECT sent_alerts_json FROM push_subscriptions').first<{ sent_alerts_json: string }>();
    expect(JSON.parse(row!.sent_alerts_json)).toEqual({
      'sink:due:2026-12': '2026-12-04', 'rec:yearly:2026-12-11:-7': '2026-12-04',
    });
  });

  it('Pkg J2: 除息前一天推播一次，只通知持有的股票，且不增加每位使用者的 D1 查詢', async () => {
    const owner = await userId();
    const addStock = (id: string, ticker: string, name: string, shares: number, extra = '') =>
      db.prepare(`INSERT INTO asset_items (user_id, id, major_type, sub_category, item_name, ticker, quantity_or_amount, unit_price,
        currency, is_watchlist, created_at, updated_at) VALUES (?, ?, '資產', '台股', ?, ?, ?, 100, 'TWD', ?, ?, ?)`)
        .bind(owner, id, name, ticker, shares, extra ? 1 : 0, stamp, stamp).run();
    await addStock('s1', '2330', '台積電', 1000);
    await addStock('s2', '2317.TW', '鴻海', 500);
    await addStock('s3', '2412', '中華電', 200, 'watch');   // 觀察清單不通知
    await db.prepare(`INSERT INTO stock_transactions (user_id, id, asset_id, date, tx_type, shares, total_amount, fee, note, created_at, updated_at)
      VALUES (?, 'b1', 's1', '2026-12-01', 'buy', 500, 0, 0, '', ?, ?)`).bind(owner, stamp, stamp).run();
    for (const [code, date, cash] of [['2330', '2026-12-10', 7], ['2317', '2026-12-10', null], ['2412', '2026-12-10', 3], ['1101', '2026-12-10', 1], ['2330', '2026-12-11', 7]] as const) {
      await db.prepare("INSERT INTO dividend_schedule VALUES (?, ?, 'twse', ?, ?)").bind(code, date, cash, stamp).run();
    }
    const sub = await makeSubscription('https://push.example.test/exd');
    await call('POST', '/api/push/subscription', { subscription: sub, prefs: { dailyReminder: false, budgetAlert: false } });
    const service = fakePushService();
    const options = { fetchImpl: service.impl, timeZone: TZ };

    expect((await runPushNotifications(db, pushKeys(), morning(8), options)).billSent).toBe(0);
    const first = await runPushNotifications(db, pushKeys(), morning(9), options);
    expect(first.billSent).toBe(2); // 2330 與 2317；觀察清單與未持有的不通知
    expect((await runPushNotifications(db, pushKeys(), morning(9, 10), options)).billSent).toBe(0); // 同一檔只推一次
    const row = await db.prepare('SELECT sent_alerts_json FROM push_subscriptions').first<{ sent_alerts_json: string }>();
    expect(JSON.parse(row!.sent_alerts_json)).toEqual({ 'exd:2330:2026-12-10': '2026-12-09', 'exd:2317:2026-12-10': '2026-12-09' });
    expect(service.calls.filter((url) => url === sub.endpoint)).toHaveLength(2);
    // 沒有明天除息的公告時，不讀持股（查詢數與沒有這個功能時相同）
    const idle = await runPushNotifications(db, pushKeys(), morning(20), options);
    expect(idle.billSent).toBe(0);
    expect(idle.d1Queries).toBeLessThanOrEqual(3);
  });

  it('Pkg F: 保費提醒在前 14 天與前 1 天各送一次、去重、bill_alert 關閉時不送，且 +0 D1 查詢', async () => {
    const owner = await userId();
    await processSyncRequest(db, owner, { mutations: [] });
    const pol = (id: string, name: string) => ({
      id, name, insurer: '', policyType: 'medical', insured: '自己', premium: 8800, currency: 'TWD', cycle: 'annual',
      firstDueDate: '2025-12-18', payYears: null, maturityDate: null, status: 'active', ledgerId: 'default', note: '', remindDaysBefore: 14,
    });
    await db.prepare('UPDATE app_settings SET insurance_policies_json = ? WHERE user_id = ?')
      .bind(JSON.stringify([pol('pol-a', '終身醫療'), pol('pol-b', '意外險')]), owner).run();
    // pol-b 這期已記錄 → 不提醒
    await db.prepare(`INSERT INTO cashflow_logs (user_id, id, date, year_month, type, category, item_name, amount, twd_amount, source, ledger_id, created_at, updated_at)
      VALUES (?, ?, '2026-12-01', '2026-12', '稅金與大額', '保費', '意外險', 8800, 8800, '手機記帳', 'default', ?, ?)`)
      .bind(owner, insurancePremiumRecordId('default', 'pol-b', '2026-12-18'), stamp, stamp).run();
    const on = await makeSubscription('https://push.example.test/ins-on');
    const off = await makeSubscription('https://push.example.test/ins-off');
    const prefs = { ...DEFAULT_PUSH_PREFS, dailyReminder: false, budgetAlert: false };
    await upsertPushSubscription(db, owner, { ...on.keys, endpoint: on.endpoint }, prefs, '');
    await upsertPushSubscription(db, owner, { ...off.keys, endpoint: off.endpoint }, { ...prefs, billAlert: false }, '');
    const service = fakePushService();
    const options = { fetchImpl: service.impl, timeZone: TZ };
    const first = await runPushNotifications(db, pushKeys(), morning(4), options);
    expect(first.billSent).toBe(1);
    expect((await runPushNotifications(db, pushKeys(), morning(4, 10), options)).billSent).toBe(0);
    expect((await runPushNotifications(db, pushKeys(), morning(5), options)).billSent).toBe(0);
    expect((await runPushNotifications(db, pushKeys(), morning(17), options)).billSent).toBe(1);
    expect(service.calls).toEqual([on.endpoint, on.endpoint]);
    const row = await db.prepare('SELECT sent_alerts_json FROM push_subscriptions WHERE endpoint = ?')
      .bind(on.endpoint).first<{ sent_alerts_json: string }>();
    expect(JSON.parse(row!.sent_alerts_json)).toEqual({
      'ins:pol-a:2026-12-18:-14': '2026-12-04', 'ins:pol-a:2026-12-18:-1': '2026-12-17',
    });
    // 沒有要送的提醒時：查詢數與沒有保單時相同（訂閱清單 + 每位使用者一個 batch）
    const idle = await runPushNotifications(db, pushKeys(), morning(20), options);
    expect(idle.billSent).toBe(0);
    expect(idle.d1Queries).toBeLessThanOrEqual(3);
  });

  it('Pkg J2: 尚未套用 0041（沒有 dividend_schedule 表）時，其他帳單提醒照常運作', async () => {
    await db.prepare('DROP TABLE dividend_schedule').run();
    const owner = await userId();
    await db.prepare(`INSERT INTO asset_items (user_id, id, major_type, sub_category, item_name, quantity_or_amount, unit_price,
      td_start_date, td_term_months, created_at, updated_at)
      VALUES (?, 'td', '資產', '定存/現金', '台銀定存', 300000, 1, '2026-06-11', 6, ?, ?)`).bind(owner, stamp, stamp).run();
    const sub = await makeSubscription('https://push.example.test/old-schema');
    await call('POST', '/api/push/subscription', { subscription: sub, prefs: { dailyReminder: false, budgetAlert: false } });
    const service = fakePushService();
    expect((await runPushNotifications(db, pushKeys(), morning(4), { fetchImpl: service.impl, timeZone: TZ })).billSent).toBe(1);
  });

  it('v2.34.0: alerts a time deposit 7 days before and on its maturity date, without account numbers', async () => {
    const owner = await userId();
    await db.prepare(`INSERT INTO asset_items (user_id, id, major_type, sub_category, item_name, quantity_or_amount, unit_price,
      bank_code, bank_account_no, td_start_date, td_term_months, created_at, updated_at)
      VALUES (?, 'td', '資產', '定存/現金', '台銀定存', 300000, 1, '004', '123456789012', '2026-06-11', 6, ?, ?)`)
      .bind(owner, stamp, stamp).run();
    const sub = await makeSubscription('https://push.example.test/td');
    await call('POST', '/api/push/subscription', { subscription: sub, prefs: { dailyReminder: false, budgetAlert: false } });
    const service = fakePushService();
    const options = { fetchImpl: service.impl, timeZone: TZ };
    expect((await runPushNotifications(db, pushKeys(), morning(3), options)).billSent).toBe(0);
    expect((await runPushNotifications(db, pushKeys(), morning(4), options)).billSent).toBe(1);
    expect((await runPushNotifications(db, pushKeys(), morning(4, 10), options)).billSent).toBe(0);
    expect((await runPushNotifications(db, pushKeys(), morning(11), options)).billSent).toBe(1);
    const row = await db.prepare('SELECT sent_alerts_json FROM push_subscriptions').first<{ sent_alerts_json: string }>();
    expect(JSON.parse(row!.sent_alerts_json)).toEqual({
      'td:td:2026-12-11:-7': '2026-12-04', 'td:td:2026-12-11:0': '2026-12-11',
    });
  });

  it('v2.34.0: time-deposit alert text keeps names with digits off the lock screen', () => {
    const base = { deletedAt: null, isWatchlist: false, tdStartDate: '2026-06-11', tdTermMonths: 6 };
    const [early] = collectTimeDepositAlerts([{ ...base, id: 'a', itemName: '台銀定存' }], '2026-12-04');
    expect(early.key).toBe('td:a:2026-12-11:-7');
    expect(early.payload.body).toBe('定存「台銀定存」將在 7 天後到期，記得安排續存或轉出');
    const [due] = collectTimeDepositAlerts([{ ...base, id: 'b', itemName: '帳號 1234 定存30萬' }], '2026-12-11');
    expect(due.payload.body).toBe('定存你的定存今天到期，記得安排續存或轉出');
    expect(due.payload.body).not.toMatch(/\d/);
    expect(collectTimeDepositAlerts([{ ...base, id: 'c', itemName: 'x' }], '2026-12-05')).toEqual([]);
    expect(collectTimeDepositAlerts([{ ...base, id: 'd', itemName: 'x', deletedAt: stamp }], '2026-12-04')).toEqual([]);
    expect(collectTimeDepositAlerts([{ ...base, id: 'e', itemName: 'x', tdTermMonths: null }], '2026-12-04')).toEqual([]);
    expect([...readBillAlertHistory(JSON.stringify({ 'td:a:2026-12-11:-7': '2026-12-04' }), '2026-12-05').keys()])
      .toEqual(['td:a:2026-12-11:-7']);
  });

  it('retries a failed bill alert in Taipei hours and remembers only the successful send', async () => {
    const owner = await userId();
    await addCard('bill', owner, 12000);
    const sub = await makeSubscription('https://push.example.test/retry');
    await call('POST', '/api/push/subscription', { subscription: sub, prefs: { dailyReminder: false, budgetAlert: false } });
    const failure = fakePushService(503);
    const success = fakePushService(201);
    expect((await runPushNotifications(db, pushKeys(), morning(4, 9),
      { fetchImpl: failure.impl, timeZone: 'UTC' }))).toMatchObject({ billSent: 0, failed: 1 });
    expect(await db.prepare('SELECT failure_count, sent_alerts_json FROM push_subscriptions').first())
      .toEqual({ failure_count: 1, sent_alerts_json: '{}' });
    expect((await runPushNotifications(db, pushKeys(), morning(4, 10),
      { fetchImpl: success.impl, timeZone: 'UTC' }))).toMatchObject({ billSent: 1, failed: 0 });
    expect(await db.prepare('SELECT failure_count FROM push_subscriptions').first()).toEqual({ failure_count: 0 });
    expect((await runPushNotifications(db, pushKeys(), morning(4, 11),
      { fetchImpl: success.impl, timeZone: 'UTC' })).billSent).toBe(0);
    expect(success.calls).toEqual([sub.endpoint]);
  });

  it('shares the D1 and subrequest budgets across 20 users with 2 devices and catches up next hour', async () => {
    const subscription = await makeSubscription('https://push.example.test/seed');
    for (let index = 0; index < 20; index++) {
      const id = `user-${String(index).padStart(2, '0')}`;
      await addUser(id);
      await addCard('bill', id, 1000);
      await db.prepare(`INSERT INTO cashflow_logs (user_id, id, date, year_month, type, category, item_name,
        amount, twd_amount, source, created_at, updated_at)
        VALUES (?, 'budget', '2026-12-02', '2026-12', '日常花費', '餐飲', 'test', 39000, 39000, '手機記帳', ?, ?)`)
        .bind(id, stamp, stamp).run();
      for (let device = 0; device < 2; device++) {
        await upsertPushSubscription(db, id, { ...subscription.keys, endpoint: `https://push.example.test/${id}-${device}` },
          { ...DEFAULT_PUSH_PREFS, dailyReminder: false }, '');
      }
    }
    const service = fakePushService();
    const counter = createCountingD1(db);
    const options = { fetchImpl: service.impl, timeZone: TZ, d1QueryBudget: 999, subrequestBudget: 999 };
    const first = await runPushNotifications(counter.db, pushKeys(), morning(4), options);
    expect(first.stoppedEarly).toBe(true);
    expect(first.d1Queries).toBe(counter.count());
    expect(first.d1Queries).toBeLessThanOrEqual(50);
    expect(service.calls.length).toBeLessThanOrEqual(50);
    counter.reset();
    const second = await runPushNotifications(counter.db, pushKeys(), morning(4, 10), options);
    expect(second.stoppedEarly).toBe(false);
    expect(second.d1Queries).toBe(counter.count());
    expect(second.d1Queries).toBeLessThanOrEqual(50);
    expect(first.billSent + second.billSent).toBe(40);
    expect(first.budgetSent + second.budgetSent).toBe(40);
    expect(service.calls).toHaveLength(80);
    expect(new Set(service.calls).size).toBe(40);
    expect((await runPushNotifications(db, pushKeys(), morning(4, 11), options)).billSent).toBe(0);
    expect(service.calls).toHaveLength(80);
  });

  it('continues existing reminders during rollout before migration 0034', async () => {
    db = createTestD1({ stopBefore: '0034' });
    await addUser('previous');
    const sub = await makeSubscription('https://push.example.test/previous');
    await db.prepare(`INSERT INTO push_subscriptions (endpoint, user_id, p256dh, auth, reminder_hour, created_at, updated_at)
      VALUES (?, 'previous', ?, ?, 9, ?, ?)`).bind(sub.endpoint, sub.keys.p256dh, sub.keys.auth, stamp, stamp).run();
    const service = fakePushService();
    const summary = await runPushNotifications(db, pushKeys(), morning(4), { fetchImpl: service.impl, timeZone: TZ });
    expect(summary.dailySent).toBe(1);
    expect(summary.billSent).toBe(0);
    await expect(upsertPushSubscription(db, 'previous', { ...sub.keys, endpoint: sub.endpoint }, DEFAULT_PUSH_PREFS, ''))
      .rejects.toThrow(/bill_alert/);
  });

  it('answers 503 with a clear message before migration 0032', async () => {
    db = createTestD1({ stopBefore: '0032' });
    env = { ...env, DB: db };
    const res = await app.request(
      BASE + '/api/auth/setup',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ setupSecret: 'test-bootstrap-secret-123', password: 'StrongPassword!2026' }),
      },
      env
    );
    cookie = `pf_session=${/pf_session=([^;]+)/.exec(res.headers.get('set-cookie') || '')![1]}`;
    const sub = await makeSubscription('https://push.example.test/old-db');
    const out = await call('POST', '/api/push/subscription', { subscription: sub });
    expect(out.status).toBe(503);
    expect(((await out.json()) as { error: string }).error).toContain('0032');
  });
});
