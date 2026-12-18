/**
 * v2.73.0（Pkg V1）：錄音記帳 —— 把瀏覽器錄到的聲音轉成 16 kHz 單聲道 16-bit PCM 的 WAV。
 * 規格：docs/SDD_ai_voice_entry.md §3.3
 *
 * 各瀏覽器錄出來的格式不同（iOS 是 audio/mp4、Chrome 是 audio/webm），Gemini 的文件也沒列出這兩種，
 * 所以一律在手機上解開再轉成 WAV；Gemini 本來就會降到 16 kHz 單聲道，送高音質沒有好處。
 * 全程只在記憶體中處理，不寫進 IndexedDB 或快取。
 */
import { AI_AUDIO_SAMPLE_RATE } from '../../../shared/aiQuickEntry';

export const VOICE_SAMPLE_RATE = AI_AUDIO_SAMPLE_RATE;
/** 每段 20 ms 判斷有沒有聲音 */
const FRAME_MS = 20;
/** RMS 低於這個值算靜音（-40 dBFS 左右） */
const SILENCE_RMS = 0.01;
/** 去掉頭尾靜音後，前後各保留 0.2 秒 */
const KEEP_MS = 200;
/** 有聲音的時間少於 0.25 秒就當成沒錄到 */
const MIN_VOICED_MS = 250;

function frameRms(samples: Float32Array, start: number, end: number): number {
  let sum = 0;
  for (let i = start; i < end; i++) sum += samples[i] * samples[i];
  return end > start ? Math.sqrt(sum / (end - start)) : 0;
}

/** 純函式：去掉頭尾的靜音，前後各保留 0.2 秒；整段都是靜音時原樣回傳 */
export function trimSilence(samples: Float32Array, sampleRate: number): Float32Array {
  const frame = Math.max(1, Math.round((sampleRate * FRAME_MS) / 1000));
  let first = -1;
  let last = -1;
  for (let start = 0; start < samples.length; start += frame) {
    const end = Math.min(samples.length, start + frame);
    if (frameRms(samples, start, end) >= SILENCE_RMS) {
      if (first < 0) first = start;
      last = end;
    }
  }
  if (first < 0) return samples;
  const keep = Math.round((sampleRate * KEEP_MS) / 1000);
  return samples.subarray(Math.max(0, first - keep), Math.min(samples.length, last + keep));
}

/** 純函式：整段幾乎都沒有聲音（不送出，請使用者再說一次） */
export function isMostlySilent(samples: Float32Array, sampleRate: number = VOICE_SAMPLE_RATE): boolean {
  const frame = Math.max(1, Math.round((sampleRate * FRAME_MS) / 1000));
  let voiced = 0;
  for (let start = 0; start < samples.length; start += frame) {
    if (frameRms(samples, start, Math.min(samples.length, start + frame)) >= SILENCE_RMS) voiced++;
  }
  return voiced * FRAME_MS < MIN_VOICED_MS;
}

/** 純函式：取樣（-1～1，超出的部分截掉）→ 16-bit PCM 單聲道 WAV（44 bytes 檔頭 + 資料） */
export function encodeWavPcm16(samples: Float32Array, sampleRate: number): Uint8Array {
  const dataLen = samples.length * 2;
  const buf = new ArrayBuffer(44 + dataLen);
  const v = new DataView(buf);
  const tag = (o: number, s: string) => {
    for (let i = 0; i < 4; i++) v.setUint8(o + i, s.charCodeAt(i));
  };
  tag(0, 'RIFF');
  v.setUint32(4, 36 + dataLen, true);
  tag(8, 'WAVE');
  tag(12, 'fmt ');
  v.setUint32(16, 16, true); // fmt 區塊長度
  v.setUint16(20, 1, true); // PCM
  v.setUint16(22, 1, true); // 單聲道
  v.setUint32(24, sampleRate, true);
  v.setUint32(28, sampleRate * 2, true); // byte rate
  v.setUint16(32, 2, true); // block align
  v.setUint16(34, 16, true); // bits per sample
  tag(36, 'data');
  v.setUint32(40, dataLen, true);
  for (let i = 0; i < samples.length; i++) {
    const x = Math.max(-1, Math.min(1, samples[i] || 0));
    v.setInt16(44 + i * 2, x < 0 ? Math.round(x * 0x8000) : Math.round(x * 0x7fff), true);
  }
  return new Uint8Array(buf);
}

/** bytes → base64（分段轉換，避免一次展開太多參數） */
export function bytesToBase64(bytes: Uint8Array): string {
  let bin = '';
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    bin += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return btoa(bin);
}

/** 瀏覽器：解開任何格式的錄音，重新取樣成 16 kHz 單聲道 */
export async function decodeToMono16k(blob: Blob): Promise<Float32Array> {
  const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctx) throw new Error('這個瀏覽器無法處理錄音。');
  const ctx = new Ctx();
  try {
    const decoded = await ctx.decodeAudioData(await blob.arrayBuffer());
    const length = Math.max(1, Math.ceil(decoded.duration * VOICE_SAMPLE_RATE));
    // OfflineAudioContext 只有一個聲道時，多聲道的來源會自動混成單聲道
    const offline = new OfflineAudioContext(1, length, VOICE_SAMPLE_RATE);
    const src = offline.createBufferSource();
    src.buffer = decoded;
    src.connect(offline.destination);
    src.start();
    const rendered = await offline.startRendering();
    return rendered.getChannelData(0).slice();
  } finally {
    void ctx.close().catch(() => undefined);
  }
}

/** 錄音 → 可以送出的 WAV（base64）；沒有聲音時回傳 null */
export async function prepareVoiceWav(blob: Blob): Promise<{ data: string; seconds: number } | null> {
  const samples = trimSilence(await decodeToMono16k(blob), VOICE_SAMPLE_RATE);
  if (isMostlySilent(samples, VOICE_SAMPLE_RATE)) return null;
  return { data: bytesToBase64(encodeWavPcm16(samples, VOICE_SAMPLE_RATE)), seconds: samples.length / VOICE_SAMPLE_RATE };
}
