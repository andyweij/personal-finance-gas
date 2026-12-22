/**
 * v2.13.0: Web Push sender for Cloudflare Workers, using only WebCrypto (no Node crypto, no dependency).
 *
 * - Payload encryption: RFC 8291 (Message Encryption for Web Push) with the aes128gcm content coding of RFC 8188,
 *   one record.
 * - Authentication: VAPID (RFC 8292), an ES256 JWT signed with the server's P-256 key.
 *
 * Keys come from Worker secrets:
 *   VAPID_PUBLIC_KEY  — uncompressed P-256 public key (65 bytes), base64url
 *   VAPID_PRIVATE_KEY — private scalar d (32 bytes), base64url
 *   VAPID_SUBJECT     — contact for the push services, e.g. "mailto:you@example.com" or "https://your.domain"
 * `npm run push:keys` prints a fresh pair.
 */

export interface PushSubscriptionKeys {
  endpoint: string;
  /** browser's P-256 public key (65 bytes uncompressed), base64url */
  p256dh: string;
  /** 16-byte auth secret, base64url */
  auth: string;
}

export interface VapidKeys {
  publicKey: string;
  privateKey: string;
  subject: string;
}

export interface PushMessageOptions {
  /** seconds the push service keeps the message while the device is offline */
  ttl?: number;
  urgency?: 'very-low' | 'low' | 'normal' | 'high';
  /** replaces an undelivered message with the same topic (max 32 base64url chars) */
  topic?: string;
}

export type PushSendResult =
  | { ok: true; status: number }
  /** gone: the subscription no longer exists (404 / 410) and should be deleted */
  | { ok: false; status: number; gone: boolean; detail: string };

const enc = new TextEncoder();
/** bytes backed by a plain ArrayBuffer (what WebCrypto and fetch accept) */
type Bytes = Uint8Array<ArrayBuffer>;

export function base64UrlEncode(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function base64UrlDecode(text: string): Bytes {
  const b64 = text.replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function concat(...parts: Uint8Array[]): Bytes {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.length;
  }
  return out;
}

/** HKDF-SHA-256 (extract + expand) */
async function hkdf(salt: Bytes, ikm: Bytes, info: Bytes, bytes: number): Promise<Bytes> {
  const key = await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, key, bytes * 8);
  return new Uint8Array(bits);
}

/** Checks a subscription's keys before it is stored. */
export function isValidSubscriptionKeys(p256dh: string, auth: string): boolean {
  try {
    const pub = base64UrlDecode(p256dh);
    const secret = base64UrlDecode(auth);
    return pub.length === 65 && pub[0] === 0x04 && secret.length === 16;
  } catch {
    return false;
  }
}

/**
 * RFC 8291 / 8188: encrypt `payload` for one subscription. Returns the request body
 * (salt ‖ record size ‖ key id length ‖ server public key ‖ ciphertext).
 * `localKeys` / `salt` are only passed by tests.
 */
export async function encryptPushPayload(
  sub: Pick<PushSubscriptionKeys, 'p256dh' | 'auth'>,
  payload: Uint8Array,
  testing: { localKeys?: CryptoKeyPair; salt?: Bytes } = {}
): Promise<Bytes> {
  const uaPublic = base64UrlDecode(sub.p256dh);
  const authSecret = base64UrlDecode(sub.auth);
  if (uaPublic.length !== 65 || authSecret.length !== 16) throw new Error('invalid subscription keys');

  const local =
    testing.localKeys ??
    ((await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits'])) as CryptoKeyPair);
  const asPublic = new Uint8Array(await crypto.subtle.exportKey('raw', local.publicKey));
  const uaKey = await crypto.subtle.importKey('raw', uaPublic, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const shared = new Uint8Array(
    await crypto.subtle.deriveBits({ name: 'ECDH', public: uaKey } as EcdhKeyDeriveParams, local.privateKey, 256)
  );

  // IKM = HKDF(auth_secret, ecdh_secret, "WebPush: info" ‖ 0x00 ‖ ua_public ‖ as_public, 32)
  const ikm = await hkdf(authSecret, shared, concat(enc.encode('WebPush: info\0'), uaPublic, asPublic), 32);
  const salt = testing.salt ?? crypto.getRandomValues(new Uint8Array(16));
  const cek = await hkdf(salt, ikm, enc.encode('Content-Encoding: aes128gcm\0'), 16);
  const nonce = await hkdf(salt, ikm, enc.encode('Content-Encoding: nonce\0'), 12);

  // single record: payload ‖ 0x02 (last-record delimiter)
  const plain = concat(payload, new Uint8Array([2]));
  const aesKey = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['encrypt']);
  const cipher = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, aesKey, plain));

  const recordSize = 4096;
  const header = new Uint8Array(16 + 4 + 1 + asPublic.length);
  header.set(salt, 0);
  new DataView(header.buffer).setUint32(16, recordSize);
  header[20] = asPublic.length;
  header.set(asPublic, 21);
  return concat(header, cipher);
}

async function importVapidPrivateKey(keys: VapidKeys): Promise<CryptoKey> {
  const pub = base64UrlDecode(keys.publicKey);
  if (pub.length !== 65 || pub[0] !== 0x04) throw new Error('VAPID_PUBLIC_KEY must be an uncompressed P-256 key');
  const jwk: JsonWebKey = {
    kty: 'EC',
    crv: 'P-256',
    d: keys.privateKey,
    x: base64UrlEncode(pub.slice(1, 33)),
    y: base64UrlEncode(pub.slice(33, 65)),
    ext: false,
  };
  return crypto.subtle.importKey('jwk', jwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
}

/** RFC 8292: `Authorization: vapid t=<jwt>, k=<public key>` for the push service that owns `endpoint` */
export async function buildVapidAuthorization(endpoint: string, keys: VapidKeys, now = Date.now()): Promise<string> {
  const audience = new URL(endpoint).origin;
  const header = base64UrlEncode(enc.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const claims = base64UrlEncode(
    enc.encode(JSON.stringify({ aud: audience, exp: Math.floor(now / 1000) + 12 * 60 * 60, sub: keys.subject }))
  );
  const unsigned = `${header}.${claims}`;
  const key = await importVapidPrivateKey(keys);
  // WebCrypto returns the raw r ‖ s form that JWS ES256 uses
  const sig = new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, enc.encode(unsigned)));
  return `vapid t=${unsigned}.${base64UrlEncode(sig)}, k=${keys.publicKey}`;
}

/** Only https endpoints are accepted (every browser push service uses https). */
export function isAllowedPushEndpoint(endpoint: string): boolean {
  try {
    const url = new URL(endpoint);
    return url.protocol === 'https:' && endpoint.length <= 1024;
  } catch {
    return false;
  }
}

export async function sendWebPush(
  sub: PushSubscriptionKeys,
  payload: unknown,
  keys: VapidKeys,
  options: PushMessageOptions = {},
  fetchImpl: typeof fetch = fetch
): Promise<PushSendResult> {
  if (!isAllowedPushEndpoint(sub.endpoint)) return { ok: false, status: 0, gone: true, detail: 'invalid endpoint' };
  const body = await encryptPushPayload(sub, enc.encode(JSON.stringify(payload)));
  const headers: Record<string, string> = {
    'Content-Type': 'application/octet-stream',
    'Content-Encoding': 'aes128gcm',
    TTL: String(Math.max(0, Math.floor(options.ttl ?? 6 * 60 * 60))),
    Urgency: options.urgency ?? 'normal',
    Authorization: await buildVapidAuthorization(sub.endpoint, keys),
  };
  if (options.topic) headers.Topic = options.topic;
  try {
    const res = await fetchImpl(sub.endpoint, {
      method: 'POST',
      // Cloudflare Workers' fetch only accepts 'follow' or 'manual'; 'error' throws before the request is sent.
      // With 'manual' a 3xx falls through to the non-2xx branch below, so redirects are still never followed.
      redirect: 'manual',
      headers,
      body,
      signal: AbortSignal.timeout(10_000),
    });
    if (res.status >= 200 && res.status < 300) return { ok: true, status: res.status };
    const detail = (await res.text().catch(() => '')).slice(0, 200);
    return { ok: false, status: res.status, gone: res.status === 404 || res.status === 410, detail };
  } catch (err) {
    return { ok: false, status: 0, gone: false, detail: err instanceof Error ? err.message : String(err) };
  }
}

export function readVapidKeys(env: {
  VAPID_PUBLIC_KEY?: string;
  VAPID_PRIVATE_KEY?: string;
  VAPID_SUBJECT?: string;
}): VapidKeys | null {
  const publicKey = String(env.VAPID_PUBLIC_KEY || '').trim();
  const privateKey = String(env.VAPID_PRIVATE_KEY || '').trim();
  const subject = String(env.VAPID_SUBJECT || '').trim();
  if (!publicKey || !privateKey || !subject) return null;
  return { publicKey, privateKey, subject };
}
