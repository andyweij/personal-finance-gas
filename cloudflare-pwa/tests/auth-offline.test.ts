import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import {
  base64UrlEncode,
  verifyOfflineWebAuthnAssertion,
  type CachedPasskey,
} from '../web/src/auth/offlineWebAuthn';

function buildMinimalCoseEs256Key(xBytes: Uint8Array, yBytes: Uint8Array): Uint8Array {
  // Minimal CBOR map { 1: 2, 3: -7, -1: 1, -2: bstr(32), -3: bstr(32) }
  const out: number[] = [
    0xa5, // map(5)
    0x01, 0x02, // 1: 2 (EC2)
    0x03, 0x26, // 3: -7 (ES256)
    0x20, 0x01, // -1: 1 (P-256)
    0x21, 0x58, 0x20, // -2: bstr(32)
    ...xBytes,
    0x22, 0x58, 0x20, // -3: bstr(32)
    ...yBytes,
  ];
  return new Uint8Array(out);
}

function rawP256SigToDer(raw: Uint8Array): Uint8Array {
  const encodeInt = (bytes: Uint8Array): number[] => {
    let i = 0;
    while (i < bytes.length - 1 && bytes[i] === 0) i++;
    const slice = Array.from(bytes.slice(i));
    if (slice[0] & 0x80) slice.unshift(0x00);
    return [0x02, slice.length, ...slice];
  };
  const r = encodeInt(raw.slice(0, 32));
  const s = encodeInt(raw.slice(32, 64));
  return new Uint8Array([0x30, r.length + s.length, ...r, ...s]);
}

async function createSignedAssertion(opts: {
  rpId: string;
  origin: string;
  challenge: string;
  flags: number;
  credentialId: string;
}) {
  const keyPair = await crypto.subtle.generateKey(
    { name: 'ECDSA', namedCurve: 'P-256' },
    true,
    ['sign', 'verify']
  );
  const jwk = await crypto.subtle.exportKey('jwk', keyPair.publicKey);
  const b64uToBytes = (s: string) => {
    const padded = s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (s.length % 4)) % 4);
    return Uint8Array.from(atob(padded), (c) => c.charCodeAt(0));
  };
  const coseKey = buildMinimalCoseEs256Key(b64uToBytes(jwk.x!), b64uToBytes(jwk.y!));

  const clientData = JSON.stringify({
    type: 'webauthn.get',
    challenge: opts.challenge,
    origin: opts.origin,
  });
  const clientDataBytes = new TextEncoder().encode(clientData);
  const clientDataHash = new Uint8Array(await crypto.subtle.digest('SHA-256', clientDataBytes));

  const rpIdHash = new Uint8Array(
    await crypto.subtle.digest('SHA-256', new TextEncoder().encode(opts.rpId))
  );
  const authData = new Uint8Array(37);
  authData.set(rpIdHash, 0);
  authData[32] = opts.flags;

  const signedPayload = new Uint8Array(authData.length + clientDataHash.length);
  signedPayload.set(authData, 0);
  signedPayload.set(clientDataHash, authData.length);

  const rawSig = new Uint8Array(
    await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, keyPair.privateKey, signedPayload)
  );
  const derSig = rawP256SigToDer(rawSig);

  const cachedPasskey: CachedPasskey = {
    id: opts.credentialId,
    publicKey: base64UrlEncode(coseKey),
    transports: ['internal'],
  };

  return {
    cachedPasskey,
    assertion: {
      id: opts.credentialId,
      clientDataJSON: clientDataBytes,
      authenticatorData: authData,
      signature: derSig,
    },
  };
}

describe('Offline WebAuthn Face ID / Passkey assertion verification', () => {
  const rpId = 'personal-finance-pwa.example.workers.dev';
  const origin = `https://${rpId}`;

  it('verifies a valid ES256 Face ID assertion cryptographically offline', async () => {
    const challenge = base64UrlEncode(crypto.getRandomValues(new Uint8Array(32)));
    const { cachedPasskey, assertion } = await createSignedAssertion({
      rpId,
      origin,
      challenge,
      flags: 0x05, // UP (0x01) + UV (0x04)
      credentialId: 'cred-ios-faceid-1',
    });

    const ok = await verifyOfflineWebAuthnAssertion({
      assertion,
      expectedChallenge: challenge,
      expectedOrigin: origin,
      expectedRpId: rpId,
      cachedPasskeys: [cachedPasskey],
    });
    expect(ok).toBe(true);
  });

  it('M11: fails closed when the cached passkey has no public key or a key type that cannot be verified', async () => {
    const challenge = base64UrlEncode(crypto.getRandomValues(new Uint8Array(32)));
    const { cachedPasskey, assertion } = await createSignedAssertion({
      rpId,
      origin,
      challenge,
      flags: 0x05,
      credentialId: 'cred-ios-faceid-1',
    });
    const verify = (pk: CachedPasskey) =>
      verifyOfflineWebAuthnAssertion({
        assertion,
        expectedChallenge: challenge,
        expectedOrigin: origin,
        expectedRpId: rpId,
        cachedPasskeys: [pk],
      });

    // Missing public key: flags and rpId alone must not unlock
    expect(await verify({ ...cachedPasskey, publicKey: '' })).toBe(false);
    // RS256 COSE key (kty=3, alg=-257): not verifiable offline → rejected instead of skipped
    const rsaCose = new Uint8Array([0xa2, 0x01, 0x03, 0x03, 0x39, 0x01, 0x00]);
    expect(await verify({ ...cachedPasskey, publicKey: base64UrlEncode(rsaCose) })).toBe(false);
    // The genuine ES256 key still works
    expect(await verify(cachedPasskey)).toBe(true);
  });

  it('rejects assertion if User Verified (Face ID / UV bit) flag is missing', async () => {
    const challenge = base64UrlEncode(crypto.getRandomValues(new Uint8Array(32)));
    const { cachedPasskey, assertion } = await createSignedAssertion({
      rpId,
      origin,
      challenge,
      flags: 0x01, // UP only, missing UV (0x04)
      credentialId: 'cred-ios-faceid-1',
    });

    const ok = await verifyOfflineWebAuthnAssertion({
      assertion,
      expectedChallenge: challenge,
      expectedOrigin: origin,
      expectedRpId: rpId,
      cachedPasskeys: [cachedPasskey],
    });
    expect(ok).toBe(false);
  });

  it('rejects assertion with mismatched challenge, wrong origin, or tampered signature', async () => {
    const challenge = base64UrlEncode(crypto.getRandomValues(new Uint8Array(32)));
    const { cachedPasskey, assertion } = await createSignedAssertion({
      rpId,
      origin,
      challenge,
      flags: 0x05,
      credentialId: 'cred-ios-faceid-1',
    });

    // Wrong challenge
    expect(
      await verifyOfflineWebAuthnAssertion({
        assertion,
        expectedChallenge: 'different-challenge',
        expectedOrigin: origin,
        expectedRpId: rpId,
        cachedPasskeys: [cachedPasskey],
      })
    ).toBe(false);

    // Wrong origin
    expect(
      await verifyOfflineWebAuthnAssertion({
        assertion,
        expectedChallenge: challenge,
        expectedOrigin: 'https://evil.example.com',
        expectedRpId: rpId,
        cachedPasskeys: [cachedPasskey],
      })
    ).toBe(false);

    // Tampered signature byte
    const tamperedSig = new Uint8Array(assertion.signature);
    tamperedSig[tamperedSig.length - 1] ^= 0xff;
    expect(
      await verifyOfflineWebAuthnAssertion({
        assertion: { ...assertion, signature: tamperedSig },
        expectedChallenge: challenge,
        expectedOrigin: origin,
        expectedRpId: rpId,
        cachedPasskeys: [cachedPasskey],
      })
    ).toBe(false);
  });
});

describe('Offline & Online PIN Lock Screen (Pkg H1)', () => {
  function setupMockLockDom() {
    const elements: Record<string, Record<string, unknown>> = {};
    const makeEl = (id: string) => {
      const classes = new Set<string>();
      const node: Record<string, unknown> = {
        id,
        textContent: '',
        innerHTML: '',
        style: {} as Record<string, string>,
        dataset: {} as Record<string, string>,
        children: [] as unknown[],
        className: '',
        offsetWidth: 0,
        appendChild(child: unknown) {
          (node.children as unknown[]).push(child);
          return child;
        },
        replaceChildren() {
          (node.children as unknown[]).length = 0;
        },
        classList: {
          add: (c: string) => classes.add(c),
          remove: (c: string) => classes.delete(c),
          contains: (c: string) => classes.has(c),
          toggle: (c: string, force?: boolean) => {
            if (force === undefined) {
              if (classes.has(c)) classes.delete(c);
              else classes.add(c);
            } else if (force) classes.add(c);
            else classes.delete(c);
          },
        },
      };
      elements[id] = node;
      return node;
    };

    for (const id of [
      'lockScreen',
      'pinDots',
      'pinError',
      'lockFaceIdBtn',
      'pinPad',
      'lockUsePasswordBtn',
      'lockSub',
      'lockNowBtn',
      'securityBtn',
      'maskEyeSvg',
      'maskBtn',
    ]) {
      makeEl(id);
    }

    const prevDoc = (globalThis as Record<string, unknown>).document;
    (globalThis as Record<string, unknown>).document = {
      getElementById: (id: string) => elements[id] || null,
      createElement: () => ({ className: '' }),
    };

    return {
      elements,
      isOpen: () => (elements.lockScreen.classList as { contains: (c: string) => boolean }).contains('open'),
      restore: () => {
        (globalThis as Record<string, unknown>).document = prevDoc;
      },
    };
  }

  async function makeLockCtx(opts: {
    pinEnabled: boolean;
    pinId?: string | null;
    pin?: string;
    offlinePinEnabled?: boolean;
    currentUser?: { id: string; username: string; displayName: string; role: 'admin' | 'member'; showUtilityTab: boolean } | null;
    biometricLockEnabled?: boolean;
    passkeys?: Array<{ id: string; publicKey: string; transports: string[] }>;
  }) {
    const { LocalFinanceDB } = await import('../web/src/db/localDb');
    const { SyncEngine } = await import('../web/src/sync/syncEngine');
    const { createLocalPinVerifier } = await import('../web/src/auth/pinLocal');
    const { applyAuthMetaToState } = await import('../web/src/ui/state');

    const db = new LocalFinanceDB(`auth-offline-pin-${crypto.randomUUID()}`);
    const engine = new SyncEngine(db, {
      fetchImpl: (async () => new Response('{}', { status: 503 })) as typeof fetch,
      isOnline: () => false,
      requestLock: async (_n, fn) => fn(),
    });
    await engine.init();

    const pinId = opts.pinId ?? 'pin-id-012345678';
    const verifier = opts.pin ? await createLocalPinVerifier(opts.pin, pinId, 500) : null;
    await engine.applyServerPinState({
      pinEnabled: opts.pinEnabled,
      pinId: opts.pinEnabled ? pinId : null,
      pinRev: 1,
      source: 'pin_config',
      newVerifier: verifier,
      now: Date.now(),
    });
    if (opts.offlinePinEnabled === false) {
      await engine.setOfflinePinEnabled(false);
    }
    if (opts.biometricLockEnabled || (opts.passkeys && opts.passkeys.length > 0)) {
      await engine.updateLocalBiometricCache(Boolean(opts.biometricLockEnabled), opts.passkeys || []);
    }

    let syncCalls = 0;
    const state = {
      masked: false,
      idleMinutes: 5,
      lastActivityAt: 0,
      pinEnabled: false,
      pinId: null as string | null,
      hasLocalPin: false,
      offlinePinEnabled: true,
      biometricLockEnabled: false,
      passkeys: [] as Array<{ id: string; publicKey: string; transports: string[] }>,
      passkeyCount: 0,
      authenticated: true,
      initialized: true,
      currentUser: opts.currentUser ?? {
        id: 'u1',
        username: 'alice',
        displayName: 'Alice',
        role: 'admin' as const,
        showUtilityTab: true,
      },
    };
    applyAuthMetaToState(state as never, engine.getMeta());

    const ctx = {
      state,
      engine,
      renderAll: () => {},
      scheduleSync: () => {
        syncCalls += 1;
      },
      switchAccountDb: async () => {},
      applyUtilityTabVisibility: () => {},
      applyPnlColorScheme: () => {},
      navigateToTab: () => {},
      setUiVariant: () => {},
      openQuickAdd: () => {},
    } as never;

    return {
      ctx,
      db,
      engine,
      getSyncCalls: () => syncCalls,
      cleanup: () => {
        engine.destroy();
        db.close();
      },
    };
  }

  it('auto-unlocks at pinLocal.length (4-digit and 6-digit) with only ONE PBKDF2 check', async () => {
    const { vi } = await import('vitest');
    const { setLocalPinIterationsForTest } = await import('../web/src/auth/pinLocal');
    const { openLockScreen, resetPinSessionStateForTest, triggerPinKey } = await import('../web/src/ui/securityUi');

    setLocalPinIterationsForTest(500);
    resetPinSessionStateForTest();
    vi.stubGlobal('navigator', { onLine: false });
    const deriveSpy = vi.spyOn(crypto.subtle, 'deriveBits');
    const dom = setupMockLockDom();

    const h4 = await makeLockCtx({ pinEnabled: true, pin: '2580' });
    const h6 = await makeLockCtx({ pinEnabled: true, pin: '135790' });
    try {
      // 1. 4-digit PIN unlocks at 4th digit with exactly 1 PBKDF2 call
      deriveSpy.mockClear();
      openLockScreen(h4.ctx);
      expect(dom.isOpen()).toBe(true);
      for (const d of ['2', '5', '8', '0']) {
        await triggerPinKey(h4.ctx, d);
      }
      expect(dom.isOpen()).toBe(false);
      expect(h4.getSyncCalls()).toBe(1);
      expect(deriveSpy).toHaveBeenCalledTimes(1);

      // 2. 6-digit PIN does NOT compute at digits 4 & 5, and unlocks on digit 6 with exactly 1 PBKDF2 call
      deriveSpy.mockClear();
      openLockScreen(h6.ctx);
      for (const d of ['1', '3', '5', '7']) {
        await triggerPinKey(h6.ctx, d);
      }
      expect(dom.isOpen()).toBe(true);
      expect(deriveSpy).toHaveBeenCalledTimes(0);

      await triggerPinKey(h6.ctx, '9');
      expect(dom.isOpen()).toBe(true);
      expect(deriveSpy).toHaveBeenCalledTimes(0);

      await triggerPinKey(h6.ctx, '0');
      expect(dom.isOpen()).toBe(false);
      expect(h6.getSyncCalls()).toBe(1);
      expect(deriveSpy).toHaveBeenCalledTimes(1);
    } finally {
      deriveSpy.mockRestore();
      setLocalPinIterationsForTest(null);
      vi.unstubAllGlobals();
      dom.restore();
      h4.cleanup();
      h6.cleanup();
    }
  });

  it('deletes pinLocal after 10 wrong local attempts and refuses offline unlock even with correct PIN afterward', async () => {
    const { vi } = await import('vitest');
    const { setLocalPinIterationsForTest } = await import('../web/src/auth/pinLocal');
    const { openLockScreen, resetPinSessionStateForTest, triggerPinKey } = await import('../web/src/ui/securityUi');

    setLocalPinIterationsForTest(500);
    resetPinSessionStateForTest();
    vi.stubGlobal('navigator', { onLine: false });
    const dom = setupMockLockDom();
    const h = await makeLockCtx({ pinEnabled: true, pin: '2580' });

    try {
      openLockScreen(h.ctx);
      for (let attempt = 0; attempt < 10; attempt++) {
        // Bypass localStorage backoff between attempts to test the 10-attempt IndexedDB verifier limit
        try {
          localStorage.removeItem('pf_pin_attempts');
        } catch {
          // ignore
        }
        for (const d of ['9', '9', '9', '9']) {
          await triggerPinKey(h.ctx, d);
        }
      }
      expect(h.engine.getMeta().pinLocal).toBeNull();
      expect(dom.isOpen()).toBe(true);
      expect(dom.elements.pinError.textContent).toContain('請連線後再輸入 PIN');

      // Entering the real PIN while offline must NOT unlock or accept digits
      try {
        localStorage.removeItem('pf_pin_attempts');
      } catch {
        // ignore
      }
      for (const d of ['2', '5', '8', '0']) {
        await triggerPinKey(h.ctx, d);
      }
      expect(dom.isOpen()).toBe(true);
      expect(h.getSyncCalls()).toBe(0);
      expect(dom.elements.lockSub.textContent).toContain('需要連線');
      expect((dom.elements.lockUsePasswordBtn.style as Record<string, string>).display).toBe('inline-flex');
    } finally {
      setLocalPinIterationsForTest(null);
      vi.unstubAllGlobals();
      dom.restore();
      h.cleanup();
    }
  });

  it('handles online /api/auth/pin/verify: 200 creates pinLocal, 429 shows wait time, 409 does not count as failure, close/switch discards response', async () => {
    const { vi } = await import('vitest');
    const { setLocalPinIterationsForTest } = await import('../web/src/auth/pinLocal');
    const { closeLockScreen, openLockScreen, resetPinSessionStateForTest, triggerPinKey } = await import(
      '../web/src/ui/securityUi'
    );

    setLocalPinIterationsForTest(500);
    resetPinSessionStateForTest();
    vi.stubGlobal('navigator', { onLine: true });
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    const dom = setupMockLockDom();
    const h = await makeLockCtx({ pinEnabled: true, pinId: 'srv-pin-id-00001' });

    try {
      // 1. 409 ACCOUNT_MISMATCH -> does NOT count as PIN failure, does NOT unlock
      fetchSpy.mockResolvedValueOnce(
        new Response(JSON.stringify({ error: '目前瀏覽器登入帳號已變更', code: 'ACCOUNT_MISMATCH' }), { status: 409 })
      );
      openLockScreen(h.ctx);
      fetchSpy.mockClear();
      fetchSpy.mockResolvedValueOnce(
        new Response(JSON.stringify({ error: '目前瀏覽器登入帳號已變更', code: 'ACCOUNT_MISMATCH' }), { status: 409 })
      );
      for (const d of ['2', '5', '8', '0']) await triggerPinKey(h.ctx, d);
      await triggerPinKey(h.ctx, 'ok');
      expect(dom.isOpen()).toBe(true);
      expect(fetchSpy).toHaveBeenCalledWith(
        '/api/auth/pin/verify',
        expect.objectContaining({
          headers: expect.objectContaining({ 'x-expected-user': 'u1' }),
        })
      );
      expect(dom.elements.pinError.textContent).toContain('帳號已變更');

      // 2. 429 RATE_LIMITED -> shows wait time in minutes
      fetchSpy.mockResolvedValueOnce(
        new Response(JSON.stringify({ error: '嘗試次數過多', code: 'RATE_LIMITED', retryAfterSec: 600 }), {
          status: 429,
        })
      );
      for (const d of ['2', '5', '8', '0']) await triggerPinKey(h.ctx, d);
      await triggerPinKey(h.ctx, 'ok');
      expect(dom.isOpen()).toBe(true);
      expect(dom.elements.pinError.textContent).toContain('10 分鐘');

      // 3. Closing lock screen before response arrives -> response discarded, pinLocal NOT created
      let resolvePending!: (r: Response) => void;
      fetchSpy.mockImplementationOnce(() => new Promise<Response>((r) => (resolvePending = r)));
      for (const d of ['2', '5', '8', '0']) await triggerPinKey(h.ctx, d);
      const pendingVerify = triggerPinKey(h.ctx, 'ok');
      closeLockScreen(h.ctx);
      resolvePending(
        new Response(JSON.stringify({ ok: true, userId: 'u1', pinId: 'srv-pin-id-00001', pinRev: 1 }), { status: 200 })
      );
      await pendingVerify;
      expect(h.engine.getMeta().pinLocal).toBeNull();

      // 4. 200 OK -> creates pinLocal and unlocks
      fetchSpy.mockResolvedValueOnce(
        new Response(JSON.stringify({ ok: true, userId: 'u1', pinId: 'srv-pin-id-00001', pinRev: 1 }), { status: 200 })
      );
      openLockScreen(h.ctx);
      for (const d of ['2', '5', '8', '0']) await triggerPinKey(h.ctx, d);
      await triggerPinKey(h.ctx, 'ok');
      expect(dom.isOpen()).toBe(false);
      expect(h.engine.getMeta().pinLocal?.pinId).toBe('srv-pin-id-00001');
      expect(h.getSyncCalls()).toBe(1);
    } finally {
      setLocalPinIterationsForTest(null);
      vi.unstubAllGlobals();
      dom.restore();
      h.cleanup();
    }
  });
});


