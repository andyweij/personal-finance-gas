#!/usr/bin/env node
// v2.13.0: prints a fresh VAPID key pair for Web Push (P-256, base64url).
// Usage: npm run push:keys, then store them as Worker secrets:
//   wrangler secret put VAPID_PUBLIC_KEY
//   wrangler secret put VAPID_PRIVATE_KEY
//   wrangler secret put VAPID_SUBJECT   (e.g. mailto:you@example.com)
import { webcrypto } from 'node:crypto';

const b64url = (buf) => Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const pair = await webcrypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
const pub = await webcrypto.subtle.exportKey('raw', pair.publicKey);
const jwk = await webcrypto.subtle.exportKey('jwk', pair.privateKey);
console.log(`VAPID_PUBLIC_KEY=${b64url(pub)}`);
console.log(`VAPID_PRIVATE_KEY=${jwk.d}`);
console.log('\n請用 wrangler secret put 存入這兩把金鑰，以及 VAPID_SUBJECT（例如 mailto:you@example.com）。私鑰不要放進 git。');
