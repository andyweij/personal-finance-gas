/**
 * v2.53.0 (Pkg H1): Per-device offline PIN verifier stored only in IndexedDB LocalMeta.
 * Uses a device-generated random 16-byte salt and PBKDF2-SHA256 (default 600,000 iterations),
 * completely independent of the server's PIN salt/hash.
 */

export interface LocalPinVerifier {
  v: 1;
  /** Server's pinId when this verifier was created; mismatch means PIN changed elsewhere. */
  pinId: string;
  /** 16-byte device-local random salt (32 hex chars), also identifies this verifier instance. */
  salt: string;
  /** PBKDF2 iteration count recorded at creation so future tuning stays backward compatible. */
  iterations: number;
  /** 32-byte PBKDF2-SHA256 output (64 hex chars). */
  hash: string;
  /** PIN length so the lock screen only computes PBKDF2 once when the target length is reached. */
  length: 4 | 5 | 6;
  /** Consecutive failed local attempts; reset to 0 on success, deleted at LOCAL_PIN_MAX_FAILS. */
  failCount: number;
}

export const LOCAL_PIN_ITERATIONS = 600_000;
export const LOCAL_PIN_MAX_FAILS = 10;

let defaultIterationsOverride: number | null = null;

/** Internal test hook so lock-screen / integration tests can run fast without waiting 600k iterations. */
export function setLocalPinIterationsForTest(iterations: number | null): void {
  defaultIterationsOverride = iterations;
}

export function getEffectiveLocalPinIterations(): number {
  return defaultIterationsOverride ?? LOCAL_PIN_ITERATIONS;
}

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function fromHex(hex: string): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(new ArrayBuffer(hex.length / 2));
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function constantTimeEqualHex(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

async function deriveLocalPinHash(pin: string, saltHex: string, iterations: number): Promise<string> {
  const keyMaterial = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(pin),
    'PBKDF2',
    false,
    ['deriveBits']
  );
  const bits = await crypto.subtle.deriveBits(
    {
      name: 'PBKDF2',
      salt: fromHex(saltHex),
      iterations,
      hash: 'SHA-256',
    },
    keyMaterial,
    256
  );
  return toHex(new Uint8Array(bits));
}

export async function createLocalPinVerifier(
  pin: string,
  pinId: string,
  iterations = getEffectiveLocalPinIterations()
): Promise<LocalPinVerifier> {
  const cleaned = String(pin || '').trim();
  if (!/^\d{4,6}$/.test(cleaned)) {
    throw new Error('PIN 碼需為 4～6 位純數字。');
  }
  if (!pinId) {
    throw new Error('缺少 pinId，無法建立本機驗證資料。');
  }
  const saltBytes = new Uint8Array(16);
  crypto.getRandomValues(saltBytes);
  const salt = toHex(saltBytes);
  const hash = await deriveLocalPinHash(cleaned, salt, iterations);
  return {
    v: 1,
    pinId,
    salt,
    iterations,
    hash,
    length: cleaned.length as 4 | 5 | 6,
    failCount: 0,
  };
}

export async function checkLocalPin(pin: string, v: LocalPinVerifier | null | undefined): Promise<boolean> {
  if (
    !v ||
    v.v !== 1 ||
    !v.salt ||
    !v.hash ||
    v.salt.length % 2 !== 0 ||
    !Number.isFinite(v.iterations) ||
    v.iterations <= 0
  ) {
    return false;
  }
  const cleaned = String(pin || '').trim();
  if (!cleaned) return false;
  const computed = await deriveLocalPinHash(cleaned, v.salt, v.iterations);
  return constantTimeEqualHex(computed, v.hash);
}
