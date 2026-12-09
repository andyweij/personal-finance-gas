/**
 * v2.53.0 (Pkg H1): Shared non-reversible PIN version identifier.
 * Derived from `pin_salt` only (never includes `pin_hash`), so it can detect whether
 * a PIN changed without exposing any offline-guessable verifier.
 * Used by both Cloudflare Worker and PWA client (for legacy salt -> pinId upgrade).
 */

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export async function computePinId(pinSalt: string): Promise<string> {
  const data = new TextEncoder().encode(`pin-id:${pinSalt}`);
  const digest = await crypto.subtle.digest('SHA-256', data);
  return toHex(new Uint8Array(digest)).slice(0, 16);
}

/** Minimum client version that supports server PIN verification (Pkg H1). */
export const PIN_VERIFIER_MIN_CLIENT_VERSION = '2.53.0';

/**
 * Numeric semver comparison (`major.minor.patch`).
 * Returns true iff `version` is a valid semver >= `minVersion`.
 */
export function isClientVersionAtLeast(
  version: string | null | undefined,
  minVersion = PIN_VERIFIER_MIN_CLIENT_VERSION
): boolean {
  const parse = (raw: string | null | undefined): [number, number, number] | null => {
    const m = String(raw || '').trim().match(/^(\d+)\.(\d+)\.(\d+)/);
    if (!m) return null;
    return [Number(m[1]), Number(m[2]), Number(m[3])];
  };
  const v = parse(version);
  const min = parse(minVersion);
  if (!v || !min) return false;
  for (let i = 0; i < 3; i++) {
    if (v[i] !== min[i]) return v[i] > min[i];
  }
  return true;
}
