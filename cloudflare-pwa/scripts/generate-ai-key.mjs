#!/usr/bin/env node
// v2.15.0: prints a random 32-byte key (base64url) for AI_KEY_ENCRYPTION_KEY, which encrypts each account's
// Gemini API key in D1. Usage: npm run ai:keys, then: wrangler secret put AI_KEY_ENCRYPTION_KEY
// Keep it: if it is lost or changed, everyone has to enter their Gemini key again.
import { webcrypto } from 'node:crypto';

const bytes = webcrypto.getRandomValues(new Uint8Array(32));
const b64url = Buffer.from(bytes).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
console.log(`AI_KEY_ENCRYPTION_KEY=${b64url}`);
console.log('\n請用 wrangler secret put AI_KEY_ENCRYPTION_KEY 存入（或在 Cloudflare 後台新增為「秘密」）。不要放進 git；遺失或更換後，每個人都要重新輸入 Gemini 金鑰。');
