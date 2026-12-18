// v2.73.0（Pkg V1）：錄音記帳 —— WAV 轉換、靜音判斷、請求驗證、提示與 AI 聽到的內容（docs/SDD_ai_voice_entry.md §6）
import { describe, expect, it } from 'vitest';
import {
  AI_AUDIO_MAX_BASE64,
  AI_HEARD_MAX,
  VOICE_RULES,
  buildQuickEntrySystemPrompt,
  parseGeminiHeard,
  sanitizeAudio,
  sanitizeQuickEntryRequest,
} from '../shared/aiQuickEntry';
import { bytesToBase64, encodeWavPcm16, isMostlySilent, trimSilence } from '../web/src/ui/voiceWav';

const RATE = 16_000;
const context = { today: '2026-12-03', categoriesByType: {}, accounts: [] };

const tone = (seconds: number, amp = 0.3) => new Float32Array(Math.round(seconds * RATE)).map((_, i) => Math.sin(i / 6) * amp);
const wavB64 = (samples: Float32Array, rate = RATE) => bytesToBase64(encodeWavPcm16(samples, rate));

/** 改 WAV 檔頭的一個欄位（測試偽造的檔案） */
function patched(samples: Float32Array, edit: (v: DataView) => void): string {
  const bytes = encodeWavPcm16(samples, RATE);
  edit(new DataView(bytes.buffer));
  return bytesToBase64(bytes);
}

describe('encodeWavPcm16', () => {
  it('writes a 16 kHz mono 16-bit PCM header and clips samples to -1…1', () => {
    const bytes = encodeWavPcm16(new Float32Array([0, 1, -1, 2, -2, 0.5]), RATE);
    const v = new DataView(bytes.buffer);
    const tag = (o: number) => String.fromCharCode(...bytes.subarray(o, o + 4));
    expect(bytes.length).toBe(44 + 12);
    expect([tag(0), tag(8), tag(12), tag(36)]).toEqual(['RIFF', 'WAVE', 'fmt ', 'data']);
    expect(v.getUint32(4, true)).toBe(bytes.length - 8);
    expect([v.getUint16(20, true), v.getUint16(22, true), v.getUint32(24, true), v.getUint16(34, true)]).toEqual([1, 1, RATE, 16]);
    expect(v.getUint32(40, true)).toBe(12);
    const pcm = [0, 1, 2, 3, 4, 5].map((i) => v.getInt16(44 + i * 2, true));
    expect(pcm).toEqual([0, 32767, -32768, 32767, -32768, 16384]);
  });
});

describe('trimSilence / isMostlySilent', () => {
  it('drops silence at both ends but keeps 0.2 s around the voice', () => {
    const s = new Float32Array(RATE * 3);
    s.set(tone(1), RATE); // 1～2 秒有聲音
    const out = trimSilence(s, RATE);
    expect(out.length / RATE).toBeCloseTo(1.4, 1);
    expect(isMostlySilent(out)).toBe(false);
  });

  it('treats near-silence and a tiny blip as nothing recorded', () => {
    expect(isMostlySilent(new Float32Array(RATE * 2))).toBe(true);
    expect(isMostlySilent(tone(2, 0.002))).toBe(true);
    const blip = new Float32Array(RATE * 2);
    blip.set(tone(0.1), RATE);
    expect(isMostlySilent(blip)).toBe(true);
    expect(trimSilence(new Float32Array(100), RATE).length).toBe(100);
  });
});

describe('sanitizeAudio', () => {
  it('accepts the WAV the browser makes, with or without text', () => {
    const data = wavB64(tone(1));
    expect(sanitizeAudio({ mimeType: 'audio/wav', data })).toEqual({ mimeType: 'audio/wav', data });
    const req = sanitizeQuickEntryRequest({ text: '', audio: { mimeType: 'audio/wav', data }, context });
    expect(req.audio?.data).toBe(data);
    expect(req.image).toBeUndefined();
    expect(sanitizeAudio(undefined)).toBeUndefined();
  });

  it('checks the whole header, not just the first bytes (WebP also starts with RIFF)', () => {
    const s = tone(1);
    const bad = [
      patched(s, (v) => v.setUint8(8, 'X'.charCodeAt(0))), // WAVE → XAVE（像 WebP）
      patched(s, (v) => v.setUint16(22, 2, true)), // 立體聲
      patched(s, (v) => v.setUint32(24, 44_100, true)), // 44.1 kHz
      patched(s, (v) => v.setUint16(20, 3, true)), // float，不是 PCM
      patched(s, (v) => v.setUint32(40, 999, true)), // data 長度不符
    ];
    for (const data of bad) expect(() => sanitizeAudio({ mimeType: 'audio/wav', data })).toThrow('錄音格式不對');
    expect(() => sanitizeAudio({ mimeType: 'audio/mp4', data: wavB64(s) })).toThrow('錄音格式不對');
    expect(() => sanitizeAudio({ mimeType: 'audio/wav', data: 'UklGR<script>' + 'A'.repeat(80) })).toThrow('錄音格式不對');
  });

  it('refuses recordings that are too long or too big', () => {
    expect(() => sanitizeAudio({ mimeType: 'audio/wav', data: wavB64(new Float32Array(RATE * 22)) })).toThrow('太長');
    expect(() => sanitizeAudio({ mimeType: 'audio/wav', data: 'A'.repeat(AI_AUDIO_MAX_BASE64 + 4) })).toThrow('太長');
    // 20 秒（上限）可以
    expect(sanitizeAudio({ mimeType: 'audio/wav', data: wavB64(new Float32Array(RATE * 20)) })).toBeTruthy();
  });

  it('does not take a photo and a recording at once', () => {
    expect(() =>
      sanitizeQuickEntryRequest({
        text: '',
        image: { mimeType: 'image/jpeg', data: '/9j/' + 'A'.repeat(60) },
        audio: { mimeType: 'audio/wav', data: wavB64(tone(1)) },
        context,
      })
    ).toThrow('一次只能附一張照片或一段錄音');
  });
});

describe('prompt and heard', () => {
  it('adds the voice rules only when a recording is attached', () => {
    expect(buildQuickEntrySystemPrompt(context, { hasAudio: true })).toContain(VOICE_RULES);
    expect(buildQuickEntrySystemPrompt(context)).not.toContain(VOICE_RULES);
    expect(buildQuickEntrySystemPrompt(context, { hasImage: true })).not.toContain(VOICE_RULES);
  });

  it('cleans and trims what the model heard', () => {
    expect(parseGeminiHeard(JSON.stringify({ entries: [], heard: '  今天\n早餐 紅茶30 ' }))).toBe('今天 早餐 紅茶30');
    expect(parseGeminiHeard(JSON.stringify({ entries: [], heard: '說'.repeat(100) }))?.length).toBe(AI_HEARD_MAX);
    expect(parseGeminiHeard(JSON.stringify({ entries: [], heard: '   ' }))).toBeUndefined();
    expect(parseGeminiHeard(JSON.stringify({ entries: [] }))).toBeUndefined();
    expect(parseGeminiHeard('not json')).toBeUndefined();
  });
});
