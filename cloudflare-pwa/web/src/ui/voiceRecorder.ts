/**
 * v2.73.0（Pkg V1）：錄音記帳 —— 用麥克風錄一段話（最長 20 秒）。
 * 規格：docs/SDD_ai_voice_entry.md §3.2
 *
 * - 不指定 MediaRecorder 的格式，讓瀏覽器用它支援的（iOS 是 audio/mp4、Chrome 是 audio/webm），之後由 voiceWav.ts 轉成 WAV。
 * - 結束或取消時一定關掉麥克風（track.stop()），iOS 的錄音指示才會消失。
 * - iOS 規定 getUserMedia 必須在使用者點擊的當下呼叫，所以 startVoiceRecording 要直接在 click 事件裡呼叫。
 */

export const VOICE_MAX_MS = 20_000;
export const VOICE_MIN_MS = 600;

/** 這個瀏覽器能不能錄音（不能就不顯示 🎤） */
export function canRecordVoice(): boolean {
  return (
    typeof navigator !== 'undefined' &&
    typeof navigator.mediaDevices?.getUserMedia === 'function' &&
    typeof window.MediaRecorder === 'function' &&
    typeof (window.AudioContext || (window as unknown as { webkitAudioContext?: unknown }).webkitAudioContext) === 'function'
  );
}

export interface VoiceRecording {
  /** 結束錄音；錄太短時回傳 null（當成誤觸） */
  stop(): Promise<Blob | null>;
  /** 放棄，不回傳任何東西 */
  cancel(): void;
}

/** 使用者拒絕麥克風權限（畫面要告訴他怎麼打開） */
export class VoicePermissionError extends Error {}

export async function startVoiceRecording(opts: {
  onTick: (elapsedMs: number, level: number) => void;
  onAutoStop: () => void;
}): Promise<VoiceRecording> {
  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true },
    });
  } catch (err) {
    const name = err instanceof DOMException ? err.name : '';
    if (name === 'NotAllowedError' || name === 'SecurityError') {
      throw new VoicePermissionError(
        '沒有麥克風權限。請到 iPhone 的「設定 → Safari（或這個 App）→ 麥克風」允許後再試，或改用鍵盤上的 🎤 聽寫。'
      );
    }
    throw new Error('找不到可以用的麥克風。');
  }

  const chunks: Blob[] = [];
  const recorder = new MediaRecorder(stream);
  recorder.addEventListener('dataavailable', (e) => {
    if (e.data && e.data.size > 0) chunks.push(e.data);
  });

  // 音量（給 ● 閃動用）；拿不到也不影響錄音
  let audioCtx: AudioContext | null = null;
  let analyser: AnalyserNode | null = null;
  try {
    const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (Ctx) {
      audioCtx = new Ctx();
      analyser = audioCtx.createAnalyser();
      analyser.fftSize = 512;
      audioCtx.createMediaStreamSource(stream).connect(analyser);
    }
  } catch {
    analyser = null;
  }
  const levelBuf = analyser ? new Float32Array(analyser.fftSize) : null;
  const level = (): number => {
    if (!analyser || !levelBuf) return 0;
    analyser.getFloatTimeDomainData(levelBuf);
    let sum = 0;
    for (const x of levelBuf) sum += x * x;
    return Math.min(1, Math.sqrt(sum / levelBuf.length) * 8);
  };

  const startedAt = performance.now();
  let finished = false;
  let autoStopped = false;
  const timer = window.setInterval(() => {
    const elapsed = performance.now() - startedAt;
    opts.onTick(Math.min(elapsed, VOICE_MAX_MS), level());
    if (elapsed >= VOICE_MAX_MS && !autoStopped) {
      autoStopped = true;
      opts.onAutoStop();
    }
  }, 100);

  const release = () => {
    window.clearInterval(timer);
    for (const t of stream.getTracks()) t.stop();
    if (audioCtx) void audioCtx.close().catch(() => undefined);
  };

  recorder.start();

  return {
    stop: () =>
      new Promise<Blob | null>((resolve) => {
        if (finished) {
          resolve(null);
          return;
        }
        finished = true;
        const elapsed = performance.now() - startedAt;
        recorder.addEventListener(
          'stop',
          () => {
            release();
            if (elapsed < VOICE_MIN_MS || chunks.length === 0) resolve(null);
            else resolve(new Blob(chunks, { type: recorder.mimeType || chunks[0].type || 'audio/webm' }));
          },
          { once: true }
        );
        if (recorder.state === 'inactive') {
          release();
          resolve(null);
        } else recorder.stop();
      }),
    cancel: () => {
      if (finished) return;
      finished = true;
      try {
        if (recorder.state !== 'inactive') recorder.stop();
      } catch {
        /* ignore */
      }
      chunks.length = 0;
      release();
    },
  };
}
