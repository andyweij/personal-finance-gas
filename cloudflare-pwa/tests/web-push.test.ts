/**
 * v2.13.0：Web Push 傳送（RFC 8291 加密、RFC 8292 VAPID）。
 * 用瀏覽器的角度解密伺服器送出的內容，並對照 RFC 8291 第 5 節的範例。
 */
import { describe, expect, it } from 'vitest';
import {
  base64UrlDecode,
  base64UrlEncode,
  buildVapidAuthorization,
  encryptPushPayload,
  isAllowedPushEndpoint,
  isValidSubscriptionKeys,
  readVapidKeys,
  sendWebPush,
} from '../worker/webPush';

const enc = new TextEncoder();
const dec = new TextDecoder();
type Bytes = Uint8Array<ArrayBuffer>;

async function importPrivate(d: string, publicKey: string, alg: 'ECDH' | 'ECDSA') {
  const pub = base64UrlDecode(publicKey);
  return crypto.subtle.importKey(
    'jwk',
    { kty: 'EC', crv: 'P-256', d, x: base64UrlEncode(pub.slice(1, 33)), y: base64UrlEncode(pub.slice(33)) },
    { name: alg, namedCurve: 'P-256' },
    true,
    alg === 'ECDH' ? ['deriveBits'] : ['sign']
  );
}

async function hkdf(salt: Bytes, ikm: Bytes, info: Bytes, bytes: number) {
  const key = await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, key, bytes * 8));
}

/** what the browser does with a received message (RFC 8291 §3, receiver side) */
async function browserDecrypt(body: Bytes, uaPrivate: CryptoKey, uaPublic: Bytes, auth: Bytes) {
  const salt = body.slice(0, 16);
  const rs = new DataView(body.buffer, body.byteOffset).getUint32(16);
  const idlen = body[20];
  const asPublic = body.slice(21, 21 + idlen);
  const cipher = body.slice(21 + idlen);
  const asKey = await crypto.subtle.importKey('raw', asPublic, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: asKey } as EcdhKeyDeriveParams, uaPrivate, 256));
  const info = new Uint8Array([...enc.encode('WebPush: info\0'), ...uaPublic, ...asPublic]);
  const ikm = await hkdf(auth, shared, info, 32);
  const cek = await hkdf(salt, ikm, enc.encode('Content-Encoding: aes128gcm\0'), 16);
  const nonce = await hkdf(salt, ikm, enc.encode('Content-Encoding: nonce\0'), 12);
  const key = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['decrypt']);
  const plain = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: nonce }, key, cipher));
  let end = plain.length - 1;
  while (end >= 0 && plain[end] === 0) end--; // padding
  expect(plain[end]).toBe(2); // last-record delimiter
  return { rs, idlen, text: dec.decode(plain.slice(0, end)) };
}

async function newBrowserSubscription() {
  const pair = (await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits'])) as CryptoKeyPair;
  const uaPublic = new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey));
  const auth = crypto.getRandomValues(new Uint8Array(16));
  return { pair, uaPublic, auth, p256dh: base64UrlEncode(uaPublic), authText: base64UrlEncode(auth) };
}

async function newVapidKeys() {
  const pair = (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])) as CryptoKeyPair;
  const jwk = await crypto.subtle.exportKey('jwk', pair.privateKey);
  const publicKey = base64UrlEncode(new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey)));
  return { pair, keys: { publicKey, privateKey: String(jwk.d), subject: 'mailto:test@example.invalid' } };
}

describe('payload encryption', () => {
  it('matches the RFC 8291 section 5 example', async () => {
    const asPublic = 'BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8';
    const asPrivate = await importPrivate('yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw', asPublic, 'ECDH');
    const asPublicKey = await crypto.subtle.importKey('raw', base64UrlDecode(asPublic), { name: 'ECDH', namedCurve: 'P-256' }, true, []);
    const body = await encryptPushPayload(
      {
        p256dh: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4',
        auth: 'BTBZMqHH6r4Tts7J_aSIgg',
      },
      enc.encode('When I grow up, I want to be a watermelon'),
      { localKeys: { privateKey: asPrivate, publicKey: asPublicKey }, salt: base64UrlDecode('DGv6ra1nlYgDCS1FRnbzlw') }
    );
    expect(base64UrlEncode(body)).toBe(
      'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN'
    );
  });

  it('can be decrypted by the subscribing browser', async () => {
    const sub = await newBrowserSubscription();
    const message = JSON.stringify({ title: '金流嶼', body: '汪！今天還沒記帳喔' });
    const body = await encryptPushPayload({ p256dh: sub.p256dh, auth: sub.authText }, enc.encode(message));
    const out = await browserDecrypt(body, sub.pair.privateKey, sub.uaPublic, sub.auth);
    expect(out.text).toBe(message);
    expect(out.rs).toBe(4096);
    expect(out.idlen).toBe(65);
  });

  it('validates subscription keys', async () => {
    const sub = await newBrowserSubscription();
    expect(isValidSubscriptionKeys(sub.p256dh, sub.authText)).toBe(true);
    expect(isValidSubscriptionKeys(sub.p256dh.slice(0, 20), sub.authText)).toBe(false);
    expect(isValidSubscriptionKeys(sub.p256dh, 'abc')).toBe(false);
    expect(isAllowedPushEndpoint('https://fcm.googleapis.com/fcm/send/abc')).toBe(true);
    expect(isAllowedPushEndpoint('http://example.com/push')).toBe(false);
    expect(isAllowedPushEndpoint('not a url')).toBe(false);
  });
});

describe('VAPID', () => {
  it('signs a JWT for the push service origin that verifies with the public key', async () => {
    const { pair, keys } = await newVapidKeys();
    const now = Date.UTC(2026, 11, 4, 12, 0, 0);
    const header = await buildVapidAuthorization('https://web.push.apple.com/abc/def', keys, now);
    const m = /^vapid t=([^,]+), k=(.+)$/.exec(header)!;
    expect(m[2]).toBe(keys.publicKey);
    const [h, c, s] = m[1].split('.');
    expect(JSON.parse(dec.decode(base64UrlDecode(h)))).toEqual({ typ: 'JWT', alg: 'ES256' });
    const claims = JSON.parse(dec.decode(base64UrlDecode(c)));
    expect(claims).toEqual({ aud: 'https://web.push.apple.com', exp: now / 1000 + 12 * 3600, sub: keys.subject });
    const ok = await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, pair.publicKey, base64UrlDecode(s), enc.encode(`${h}.${c}`));
    expect(ok).toBe(true);
  });

  it('reads the keys from the environment only when all three are set', () => {
    expect(readVapidKeys({})).toBeNull();
    expect(readVapidKeys({ VAPID_PUBLIC_KEY: 'a', VAPID_PRIVATE_KEY: 'b' })).toBeNull();
    expect(readVapidKeys({ VAPID_PUBLIC_KEY: ' a ', VAPID_PRIVATE_KEY: 'b', VAPID_SUBJECT: 'mailto:x' })).toEqual({
      publicKey: 'a',
      privateKey: 'b',
      subject: 'mailto:x',
    });
  });
});

describe('sendWebPush', () => {
  it('posts an encrypted body with the Web Push headers and reports gone subscriptions', async () => {
    const { keys } = await newVapidKeys();
    const sub = await newBrowserSubscription();
    const calls: Array<{ url: string; init: RequestInit }> = [];
    let status = 201;
    const fakeFetch = (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return new Response('', { status });
    }) as unknown as typeof fetch;
    const subscription = { endpoint: 'https://push.example.test/abc', p256dh: sub.p256dh, auth: sub.authText };

    const ok = await sendWebPush(subscription, { title: 't', body: 'b' }, keys, { ttl: 600, topic: 'daily' }, fakeFetch);
    expect(ok).toEqual({ ok: true, status: 201 });
    const headers = calls[0].init.headers as Record<string, string>;
    expect(headers['Content-Encoding']).toBe('aes128gcm');
    expect(headers.TTL).toBe('600');
    expect(headers.Topic).toBe('daily');
    expect(headers.Authorization).toMatch(/^vapid t=.+, k=/);
    const out = await browserDecrypt(calls[0].init.body as Bytes, sub.pair.privateKey, sub.uaPublic, sub.auth);
    expect(JSON.parse(out.text)).toEqual({ title: 't', body: 'b' });

    status = 410;
    expect(await sendWebPush(subscription, {}, keys, {}, fakeFetch)).toMatchObject({ ok: false, gone: true, status: 410 });
    status = 500;
    expect(await sendWebPush(subscription, {}, keys, {}, fakeFetch)).toMatchObject({ ok: false, gone: false });
  });

  it('uses a redirect mode the Workers runtime accepts and never follows a redirect', async () => {
    const { keys } = await newVapidKeys();
    const sub = await newBrowserSubscription();
    const subscription = { endpoint: 'https://web.push.apple.com/abc', p256dh: sub.p256dh, auth: sub.authText };
    // Cloudflare Workers reject redirect: 'error' with a TypeError before sending; Node's fetch does not, so mimic it.
    let status = 201;
    const workersFetch = (async (_url: string, init: RequestInit) => {
      if (init.redirect !== 'follow' && init.redirect !== 'manual') {
        throw new TypeError('Invalid redirect value, must be one of "follow" or "manual"');
      }
      expect(init.redirect).toBe('manual');
      return new Response('', { status, headers: status === 302 ? { Location: 'https://elsewhere.test/' } : {} });
    }) as unknown as typeof fetch;

    expect(await sendWebPush(subscription, {}, keys, {}, workersFetch)).toEqual({ ok: true, status: 201 });
    status = 302;
    expect(await sendWebPush(subscription, {}, keys, {}, workersFetch)).toMatchObject({ ok: false, gone: false, status: 302 });
  });
});
