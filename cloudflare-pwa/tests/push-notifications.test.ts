/**
 * v2.13.0：推播通知 —— 共用規則、API、每小時排程（每日記帳提醒、預算提醒）。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CASHFLOW_TYPES } from '../shared/constants';
import {
  DEFAULT_PUSH_PREFS,
  budgetAlertLevel,
  budgetAlertPayload,
  dailyReminderPayload,
  hourInTimeZone,
  normalizePushPrefs,
  shouldSendBudgetAlert,
  startOfLocalDayUtc,
} from '../shared/pushNotifications';
import { createApp } from '../worker/index';
import { runPushNotifications } from '../worker/push';
import { base64UrlEncode } from '../worker/webPush';
import type { WorkerEnv } from '../worker/types';
import { createTestD1 } from './helpers/mockD1';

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

describe('push rules', () => {
  it('normalizes preferences', () => {
    expect(normalizePushPrefs(undefined)).toEqual(DEFAULT_PUSH_PREFS);
    expect(normalizePushPrefs({ dailyReminder: false, reminderHour: 7, budgetAlert: false })).toEqual({
      dailyReminder: false,
      reminderHour: 7,
      budgetAlert: false,
    });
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

  it('subscribes, reads, updates, tests and unsubscribes a device', async () => {
    const sub = await makeSubscription('https://push.example.test/device-1');
    expect((await call('POST', '/api/push/subscription', { subscription: { endpoint: 'http://x', keys: sub.keys } })).status).toBe(400);
    expect((await call('POST', '/api/push/subscription', { subscription: { endpoint: sub.endpoint, keys: { p256dh: 'x', auth: 'y' } } })).status).toBe(400);

    const saved = await call('POST', '/api/push/subscription', { subscription: sub, prefs: { reminderHour: 20 } });
    expect(saved.status).toBe(200);
    expect(((await saved.json()) as { prefs: unknown }).prefs).toEqual({ dailyReminder: true, reminderHour: 20, budgetAlert: true });

    const status = await (await call('POST', '/api/push/subscription/status', { endpoint: sub.endpoint })).json();
    expect(status).toEqual({ subscribed: true, prefs: { dailyReminder: true, reminderHour: 20, budgetAlert: true } });

    const upd = await call('PUT', '/api/push/subscription/prefs', { endpoint: sub.endpoint, prefs: { dailyReminder: false, reminderHour: 9, budgetAlert: true } });
    expect(upd.status).toBe(200);
    expect((await call('PUT', '/api/push/subscription/prefs', { endpoint: 'https://push.example.test/other', prefs: {} })).status).toBe(404);

    const service = fakePushService(201);
    vi.stubGlobal('fetch', service.impl);
    expect((await call('POST', '/api/push/test', { endpoint: sub.endpoint })).status).toBe(200);
    expect(service.calls).toEqual([sub.endpoint]);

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
