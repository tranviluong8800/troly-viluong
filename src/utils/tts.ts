import { Capacitor } from '@capacitor/core';
import { Directory, Filesystem } from '@capacitor/filesystem';
import { AppSettings, Order, VoicePersonaId } from '../types/app';
import { setGlobalSelfAudioState } from './assistantEngine';
import {
  isNativeAndroid,
  nativeSetJsTtsSpeaking,
  nativeSpeakNativeTts,
  nativeStopNotificationSpeechOnly,
  nativeUpdateFloatingBubbleState,
} from './capacitorBridge';
import { audioTaskManager } from '../services/audioTaskManager';

export interface VoicePersonaProfile {
  id: VoicePersonaId;
  name: string;
  regionLabel: string;
  description: string;
  pitch: number;
  rate: number;
  langPreference: string[];
  fileName: string;
}

export interface VoiceRuntimeState {
  audioUnlocked: boolean;
  isSpeaking: boolean;
  speechBlocked: boolean;
  pendingBlockedText?: string;
  lastError?: string;
}

let runtimeState: VoiceRuntimeState = {
  audioUnlocked: true,
  isSpeaking: false,
  speechBlocked: false,
  pendingBlockedText: undefined,
};
const runtimeListeners = new Set<(s: VoiceRuntimeState) => void>();

function updateRuntimeState(patch: Partial<VoiceRuntimeState>) {
  runtimeState = { ...runtimeState, ...patch };
  runtimeListeners.forEach((cb) => cb(runtimeState));
}

export function getVoiceRuntimeState(): VoiceRuntimeState {
  return runtimeState;
}

export function subscribeVoiceRuntime(cb: (s: VoiceRuntimeState) => void): () => void {
  runtimeListeners.add(cb);
  cb(runtimeState);
  return () => {
    runtimeListeners.delete(cb);
  };
}

export function initVoiceUnlockListeners(): void {
  if (typeof window === 'undefined') return;
  const unlock = () => {
    updateRuntimeState({ audioUnlocked: true, speechBlocked: false });
  };
  window.addEventListener('pointerdown', unlock, { once: true, passive: true });
  window.addEventListener('keydown', unlock, { once: true, passive: true });
}

export function unlockAudioForSpeech(opts?: {
  speakPending?: boolean;
  speakTestPhrase?: boolean;
  volume?: number;
  persona?: VoicePersonaId;
}): void {
  const pending = runtimeState.pendingBlockedText;
  updateRuntimeState({
    audioUnlocked: true,
    speechBlocked: false,
    pendingBlockedText: undefined,
  });
  if (opts?.speakPending && pending) {
    speakVietnamese(pending, {
      volume: opts.volume ?? 100,
      persona: opts.persona || 'gentle_girl',
      enabled: true,
      interrupt: true,
    });
  } else if (opts?.speakTestPhrase) {
    speakVietnamese(VOICE_PREVIEW_SENTENCE, {
      volume: opts.volume ?? 100,
      persona: opts.persona || 'gentle_girl',
      enabled: true,
      interrupt: true,
    });
  }
}

export const VOICE_PREVIEW_SENTENCE =
  'Xin chào, tôi là trợ lý Vĩ Lương AI Business, rất hân hạnh được đồng hành cùng anh.';

export const VOICE_PERSONAS: VoicePersonaProfile[] = [
  {
    id: 'gentle_girl',
    name: 'Nữ miền Nam nhẹ nhàng',
    regionLabel: 'Mặc định · Dễ nghe',
    description: 'Giọng nữ ấm áp, tốc độ vừa phải, phù hợp đọc đơn hàng & thông báo.',
    pitch: 1.12,
    rate: 1.0,
    langPreference: ['vi-VN', 'vi_VN'],
    fileName: 'voice_gentle_girl.mp3',
  },
  {
    id: 'northern_standard',
    name: 'Nữ miền Bắc chuẩn',
    regionLabel: 'Thanh lịch · Rõ chữ',
    description: 'Phát âm tròn vành rõ chữ, hợp thông báo giao dịch ngân hàng.',
    pitch: 1.02,
    rate: 1.02,
    langPreference: ['vi-VN', 'vi_VN'],
    fileName: 'voice_northern_standard.mp3',
  },
  {
    id: 'deep_male',
    name: 'Nam trầm ấm',
    regionLabel: 'Chuyên nghiệp',
    description: 'Giọng nam trầm ổn, phù hợp đọc hợp đồng và phiếu giao máy.',
    pitch: 0.78,
    rate: 0.96,
    langPreference: ['vi-VN', 'vi_VN'],
    fileName: 'voice_deep_male.mp3',
  },
  {
    id: 'stephen_chow',
    name: 'Hài hước (Châu Tinh Trì)',
    regionLabel: 'Năng lượng · Vui nhộn',
    description: 'Nhịp nhanh, nhấn nhá sinh động tạo cảm hứng làm việc vui vẻ.',
    pitch: 1.24,
    rate: 1.12,
    langPreference: ['vi-VN', 'vi_VN'],
    fileName: 'voice_stephen_chow.mp3',
  },
  {
    id: 'kid_cheerful',
    name: 'Em bé dễ thương',
    regionLabel: 'Cao · Hồn nhiên',
    description: 'Giọng cao vui tươi, thân thiện khi nhắc việc nhẹ nhàng.',
    pitch: 1.48,
    rate: 1.06,
    langPreference: ['vi-VN', 'vi_VN'],
    fileName: 'voice_kid_cheerful.mp3',
  },
];

const WEB_VOICE_CACHE_NAME = 'vl-voice-personas-v1';
const WEB_DOWNLOADED_KEY = 'vl_downloaded_voices_web_v1';
let activeAudioEl: HTMLAudioElement | null = null;

function pickVietnameseVoice(): SpeechSynthesisVoice | null {
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) return null;
  const voices = window.speechSynthesis.getVoices();
  if (!voices.length) return null;
  return (
    voices.find((v) => v.lang.toLowerCase().includes('vi') && v.localService) ||
    voices.find((v) => v.lang.toLowerCase().includes('vi')) ||
    null
  );
}

let activeSpeechChannel: 'assistant' | 'notification' | null = null;
let activeNativeBubbleSessionId: number | null = null;

export function setActiveNativeBubbleSession(sessionId: number | null): void {
  activeNativeBubbleSessionId = sessionId && sessionId > 0 ? sessionId : null;
}

export function getActiveNativeBubbleSession(): number | null {
  return activeNativeBubbleSessionId;
}

function markJsTtsState(
  speaking: boolean,
  channel: 'assistant' | 'notification' = 'assistant',
  snippet = ''
) {
  updateRuntimeState({ isSpeaking: speaking });
  if (speaking) {
    if (activeSpeechChannel && activeSpeechChannel !== channel) {
      if (activeSpeechChannel === 'notification') {
        audioTaskManager.endNotificationSpeech();
      } else {
        audioTaskManager.endAssistantSpeech();
      }
    }
    activeSpeechChannel = channel;
    if (channel === 'notification') {
      audioTaskManager.beginNotificationSpeech();
    } else {
      audioTaskManager.beginAssistantSpeech();
    }
  } else {
    const endingChannel = activeSpeechChannel || channel;
    activeSpeechChannel = null;
    if (endingChannel === 'notification') {
      audioTaskManager.endNotificationSpeech();
    } else {
      audioTaskManager.endAssistantSpeech();
    }
  }
  setGlobalSelfAudioState({ isSpeakingOutput: speaking });
  if (isNativeAndroid()) {
    nativeSetJsTtsSpeaking(speaking);
    if (channel === 'assistant' && activeNativeBubbleSessionId) {
      const sid = activeNativeBubbleSessionId;
      if (speaking) {
        nativeUpdateFloatingBubbleState('speaking', snippet.slice(0, 78), sid);
      } else {
        activeNativeBubbleSessionId = null;
        nativeUpdateFloatingBubbleState('idle', '', sid);
      }
    }
  }
}

const TTS_RATE_STORAGE_KEY = 'vl_tts_rate_cfg_v1';
let globalSpeechRate = 1.0;
let globalShareRateWithNotifications = true;

function loadPersistedTtsRateConfig(): void {
  if (typeof localStorage === 'undefined') return;
  try {
    const raw = localStorage.getItem(TTS_RATE_STORAGE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw) as { rate?: number; share?: boolean };
    if (typeof parsed.rate === 'number' && Number.isFinite(parsed.rate)) {
      globalSpeechRate = Math.max(0.6, Math.min(1.6, Number(parsed.rate.toFixed(2))));
    }
    if (typeof parsed.share === 'boolean') {
      globalShareRateWithNotifications = parsed.share;
    }
  } catch {
    // Ignore storage read errors
  }
}
loadPersistedTtsRateConfig();

export function setGlobalTtsSpeechRateConfig(
  rate: number,
  shareWithNotifications = true
): { rate: number; shareWithNotifications: boolean } {
  const clamped = Math.max(0.6, Math.min(1.6, Number((rate || 1.0).toFixed(2))));
  globalSpeechRate = clamped;
  globalShareRateWithNotifications = Boolean(shareWithNotifications);
  if (typeof localStorage !== 'undefined') {
    try {
      localStorage.setItem(
        TTS_RATE_STORAGE_KEY,
        JSON.stringify({ rate: clamped, share: globalShareRateWithNotifications })
      );
    } catch {
      // Ignore quota errors
    }
  }
  return { rate: globalSpeechRate, shareWithNotifications: globalShareRateWithNotifications };
}

export function getGlobalTtsSpeechRateConfig(): {
  rate: number;
  shareWithNotifications: boolean;
} {
  return { rate: globalSpeechRate, shareWithNotifications: globalShareRateWithNotifications };
}

/**
 * Splits arbitrarily long Vietnamese text into ordered chunks along sentence,
 * clause, or word boundaries without dropping or truncating any content.
 */
export function splitTextIntoSpeechChunks(rawText: string, maxLen = 240): string[] {
  const normalized = String(rawText || '')
    .replace(/\r\n/g, '\n')
    .replace(/[ \t]+/g, ' ')
    .trim();
  if (!normalized) return [];
  const cap = Math.max(60, maxLen);
  if (normalized.length <= cap) return [normalized];

  const chunks: string[] = [];
  let cursor = 0;
  const total = normalized.length;
  while (cursor < total) {
    while (cursor < total && /\s/.test(normalized[cursor])) {
      cursor++;
    }
    if (cursor >= total) break;
    if (total - cursor <= cap) {
      const tail = normalized.slice(cursor).trim();
      if (tail) chunks.push(tail);
      break;
    }
    const end = cursor + cap;
    const minPreferred = cursor + Math.floor(cap / 3);
    let splitAt = -1;

    for (let i = end; i >= minPreferred; i--) {
      const ch = normalized[i - 1];
      if (ch === '\n' || ch === '.' || ch === '!' || ch === '?' || ch === '…' || ch === ';') {
        splitAt = i;
        break;
      }
    }
    if (splitAt === -1) {
      for (let i = end; i >= minPreferred; i--) {
        const ch = normalized[i - 1];
        if (ch === ',' || ch === ':') {
          splitAt = i;
          break;
        }
      }
    }
    if (splitAt === -1) {
      for (let i = end; i > cursor; i--) {
        if (/\s/.test(normalized[i - 1])) {
          splitAt = i;
          break;
        }
      }
    }
    if (splitAt === -1 || splitAt <= cursor) {
      splitAt = end;
    }
    const piece = normalized.slice(cursor, splitAt).trim();
    if (piece) chunks.push(piece);
    cursor = splitAt;
  }
  return chunks;
}

interface QueuedWebSpeechTask {
  chunks: string[];
  chunkIndex: number;
  fullText: string;
  volume: number;
  pitch: number;
  rate: number;
  channel: 'assistant' | 'notification';
  onStart?: () => void;
  onEnd?: () => void;
  started: boolean;
}

let activeSpeechRunId = 0;
let activeWebTask: QueuedWebSpeechTask | null = null;
const pendingWebSpeechQueue: QueuedWebSpeechTask[] = [];
let webFallbackTimer: number | null = null;

function clearWebFallbackTimer(): void {
  if (webFallbackTimer !== null && typeof window !== 'undefined') {
    window.clearTimeout(webFallbackTimer);
    webFallbackTimer = null;
  }
}

export function stopAllSpeech(): void {
  activeSpeechRunId++;
  activeWebTask = null;
  pendingWebSpeechQueue.length = 0;
  clearWebFallbackTimer();
  if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
    try {
      window.speechSynthesis.cancel();
    } catch {
      // Ignore
    }
  }
  if (activeAudioEl) {
    try {
      activeAudioEl.pause();
      activeAudioEl.currentTime = 0;
    } catch {
      // Ignore
    }
    activeAudioEl = null;
  }
  markJsTtsState(false, activeSpeechChannel || 'assistant');
}

audioTaskManager.registerStopNotificationTtsHook(() => {
  if (activeSpeechChannel === 'notification') {
    stopAllSpeech();
  }
  void nativeStopNotificationSpeechOnly();
});

function pumpWebSpeechQueue(runId: number): void {
  if (runId !== activeSpeechRunId) return;
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;

  if (!activeWebTask) {
    const nextTask = pendingWebSpeechQueue.shift() || null;
    if (!nextTask) {
      markJsTtsState(false, activeSpeechChannel || 'assistant');
      return;
    }
    activeWebTask = nextTask;
  }

  const task = activeWebTask;
  const chunkText = task.chunks[task.chunkIndex];
  if (!chunkText) {
    const finished = task;
    activeWebTask = null;
    finished.onEnd?.();
    pumpWebSpeechQueue(runId);
    return;
  }

  try {
    const utterance = new SpeechSynthesisUtterance(chunkText);
    utterance.lang = 'vi-VN';
    utterance.volume = task.volume;
    utterance.pitch = task.pitch;
    utterance.rate = task.rate;

    const viVoice = pickVietnameseVoice();
    if (viVoice) {
      utterance.voice = viVoice;
    }

    let didStart = false;
    let delegatedToNative = false;
    markJsTtsState(true, task.channel, chunkText);

    utterance.onstart = () => {
      if (runId !== activeSpeechRunId) return;
      didStart = true;
      clearWebFallbackTimer();
      if (!task.started) {
        task.started = true;
        task.onStart?.();
      }
      markJsTtsState(true, task.channel, chunkText);
    };

    utterance.onend = () => {
      if (runId !== activeSpeechRunId) return;
      clearWebFallbackTimer();
      if (delegatedToNative) return;
      task.chunkIndex++;
      if (task.chunkIndex < task.chunks.length) {
        pumpWebSpeechQueue(runId);
      } else {
        activeWebTask = null;
        if (pendingWebSpeechQueue.length === 0) {
          markJsTtsState(false, task.channel);
        }
        task.onEnd?.();
        pumpWebSpeechQueue(runId);
      }
    };

    utterance.onerror = () => {
      if (runId !== activeSpeechRunId) return;
      clearWebFallbackTimer();
      if (isNativeAndroid() && !delegatedToNative) {
        delegatedToNative = true;
        const remaining = task.chunks.slice(task.chunkIndex).join(' ');
        activeWebTask = null;
        markJsTtsState(false, task.channel);
        void nativeSpeakNativeTts(remaining || task.fullText, false);
        task.onEnd?.();
        pumpWebSpeechQueue(runId);
        return;
      }
      activeWebTask = null;
      if (pendingWebSpeechQueue.length === 0) {
        markJsTtsState(false, task.channel);
      }
      task.onEnd?.();
      pumpWebSpeechQueue(runId);
    };

    window.speechSynthesis.speak(utterance);

    if (isNativeAndroid() && task.chunkIndex === 0) {
      clearWebFallbackTimer();
      webFallbackTimer = window.setTimeout(() => {
        if (
          runId === activeSpeechRunId &&
          !didStart &&
          !window.speechSynthesis.speaking &&
          !delegatedToNative
        ) {
          delegatedToNative = true;
          const remaining = task.chunks.slice(task.chunkIndex).join(' ');
          activeWebTask = null;
          markJsTtsState(false, task.channel);
          void nativeSpeakNativeTts(remaining || task.fullText, false);
          task.onEnd?.();
        }
      }, 480);
    }
  } catch {
    if (runId !== activeSpeechRunId) return;
    const remaining = task.chunks.slice(task.chunkIndex).join(' ');
    activeWebTask = null;
    markJsTtsState(false, task.channel);
    if (isNativeAndroid()) {
      void nativeSpeakNativeTts(remaining || task.fullText, false);
    }
    task.onEnd?.();
    pumpWebSpeechQueue(runId);
  }
}

export function speakVietnamese(
  text: string,
  options?: {
    volume?: number;
    persona?: VoicePersonaId;
    rate?: number;
    enabled?: boolean;
    interrupt?: boolean;
    channel?: 'assistant' | 'notification';
    onStart?: () => void;
    onEnd?: () => void;
  }
) {
  if (options?.enabled === false) return;
  const cleanText = (text || '').trim();
  if (!cleanText) return;
  const channel: 'assistant' | 'notification' = options?.channel || 'assistant';

  const profile =
    VOICE_PERSONAS.find((p) => p.id === (options?.persona || 'gentle_girl')) ||
    VOICE_PERSONAS[0];
  const volume = Math.min(1, Math.max(0.05, (options?.volume ?? 90) / 100));
  const personaFactor =
    profile.id === 'stephen_chow' ? 1.06 : profile.id === 'kid_cheerful' ? 1.03 : 1.0;
  const userRate =
    typeof options?.rate === 'number' && Number.isFinite(options.rate)
      ? Math.max(0.6, Math.min(1.6, options.rate))
      : channel === 'notification' && !globalShareRateWithNotifications
        ? 1.0
        : globalSpeechRate;
  const effectiveRate = Math.max(0.6, Math.min(1.8, Number((userRate * personaFactor).toFixed(2))));

  const shouldInterrupt = options?.interrupt !== false;
  if (shouldInterrupt) {
    stopAllSpeech();
  }

  // On Android when WebView is hidden/backgrounded (or active floating bubble session), route directly to
  // unified native Android TextToSpeech (which also chunks sequentially with zero truncation).
  const preferNativeBackgroundTts =
    isNativeAndroid() &&
    ((typeof document !== 'undefined' && document.hidden) ||
      (channel === 'assistant' && activeNativeBubbleSessionId !== null));

  if (typeof window === 'undefined' || !('speechSynthesis' in window) || preferNativeBackgroundTts) {
    if (isNativeAndroid()) {
      const sid = channel === 'assistant' ? activeNativeBubbleSessionId : null;
      if (sid) {
        nativeUpdateFloatingBubbleState('speaking', cleanText.slice(0, 78), sid);
        activeNativeBubbleSessionId = null;
      }
      void nativeSpeakNativeTts(cleanText, shouldInterrupt);
      options?.onStart?.();
    }
    return;
  }

  const chunks = splitTextIntoSpeechChunks(cleanText, 240);
  if (chunks.length === 0) return;

  pendingWebSpeechQueue.push({
    chunks,
    chunkIndex: 0,
    fullText: cleanText,
    volume,
    pitch: profile.pitch,
    rate: effectiveRate,
    channel,
    onStart: options?.onStart,
    onEnd: options?.onEnd,
    started: false,
  });

  if (!activeWebTask) {
    if (shouldInterrupt) {
      try {
        window.speechSynthesis.cancel();
      } catch {
        // Ignore
      }
    }
    pumpWebSpeechQueue(activeSpeechRunId);
  }
}

export function playAudioFileUrl(
  url: string,
  options?: { volume?: number; onEnd?: () => void }
): Promise<boolean> {
  return new Promise((resolve) => {
    stopAllSpeech();
    try {
      const audio = new Audio(url);
      audio.volume = Math.min(1, Math.max(0.1, (options?.volume ?? 90) / 100));
      activeAudioEl = audio;
      markJsTtsState(true);
      audio.onended = () => {
        activeAudioEl = null;
        markJsTtsState(false);
        options?.onEnd?.();
      };
      audio.onerror = () => {
        activeAudioEl = null;
        markJsTtsState(false);
        options?.onEnd?.();
        resolve(false);
      };
      audio
        .play()
        .then(() => resolve(true))
        .catch(() => {
          markJsTtsState(false);
          resolve(false);
        });
    } catch {
      markJsTtsState(false);
      resolve(false);
    }
  });
}

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary);
}

function getPersonaCacheKey(persona: VoicePersonaId): string {
  return `/_voice_cache/${persona}.mp3`;
}

export async function verifyDownloadedVoicePersonas(): Promise<VoicePersonaId[]> {
  const verified: VoicePersonaId[] = [];
  if (isNativeAndroid()) {
    if (!Capacitor.isPluginAvailable('Filesystem')) {
      return verified;
    }
    for (const p of VOICE_PERSONAS) {
      try {
        const stat = await Filesystem.stat({
          path: p.fileName,
          directory: Directory.Data,
        });
        if (stat && Number(stat.size || 0) > 100) {
          verified.push(p.id);
        }
      } catch {
        // File not downloaded yet
      }
    }
    return verified;
  }

  try {
    if ('caches' in window) {
      const cache = await caches.open(WEB_VOICE_CACHE_NAME);
      for (const p of VOICE_PERSONAS) {
        const match = await cache.match(getPersonaCacheKey(p.id));
        if (match) {
          verified.push(p.id);
        }
      }
      return verified;
    }
  } catch {
    // Fallback below
  }

  try {
    const raw = localStorage.getItem(WEB_DOWNLOADED_KEY);
    return raw ? (JSON.parse(raw) as VoicePersonaId[]) : [];
  } catch {
    return [];
  }
}

async function fetchVoiceSampleBuffer(persona: VoicePersonaId): Promise<ArrayBuffer> {
  const ttsUrl = `/api/tts?text=${encodeURIComponent(VOICE_PREVIEW_SENTENCE)}&persona=${encodeURIComponent(persona)}`;
  try {
    const resp = await fetch(ttsUrl);
    if (resp.ok) {
      const buf = await resp.arrayBuffer();
      if (buf.byteLength > 200) return buf;
    }
  } catch {
    // Fallback to bundled sample asset
  }

  const fallbackResp = await fetch('/assets/voice-test.mp3');
  if (!fallbackResp.ok) {
    throw new Error('Không tải được file âm thanh mẫu từ máy chủ.');
  }
  const buf = await fallbackResp.arrayBuffer();
  if (buf.byteLength < 100) {
    throw new Error('File âm thanh tải về bị rỗng.');
  }
  return buf;
}

export async function downloadAndPlayVoicePersona(
  persona: VoicePersonaId,
  volume = 90
): Promise<{ ok: boolean; error?: string }> {
  const profile = VOICE_PERSONAS.find((p) => p.id === persona) || VOICE_PERSONAS[0];
  try {
    const buf = await fetchVoiceSampleBuffer(persona);

    if (isNativeAndroid()) {
      if (!Capacitor.isPluginAvailable('Filesystem')) {
        const blobUrl = URL.createObjectURL(new Blob([buf], { type: 'audio/mpeg' }));
        const played = await playAudioFileUrl(blobUrl, {
          volume,
          onEnd: () => URL.revokeObjectURL(blobUrl),
        });
        if (!played) {
          speakVietnamese(VOICE_PREVIEW_SENTENCE, { volume, persona, enabled: true });
        }
        return { ok: false, error: 'Plugin Filesystem chưa sẵn sàng trên thiết bị Android.' };
      }
      const base64 = arrayBufferToBase64(buf);
      await Filesystem.writeFile({
        path: profile.fileName,
        data: base64,
        directory: Directory.Data,
        recursive: true,
      });
      // Verify file genuinely exists on disk before marking Downloaded
      const stat = await Filesystem.stat({
        path: profile.fileName,
        directory: Directory.Data,
      });
      if (!stat || Number(stat.size || 0) < 100) {
        return { ok: false, error: 'Lưu file giọng nói vào bộ nhớ máy thất bại.' };
      }
      const uriRes = await Filesystem.getUri({
        path: profile.fileName,
        directory: Directory.Data,
      });
      const blobUrl = URL.createObjectURL(new Blob([buf], { type: 'audio/mpeg' }));
      const played = await playAudioFileUrl(blobUrl, {
        volume,
        onEnd: () => URL.revokeObjectURL(blobUrl),
      });
      if (!played && uriRes?.uri) {
        speakVietnamese(VOICE_PREVIEW_SENTENCE, { volume, persona, enabled: true });
      }
      return { ok: true };
    }

    // Web browser: store in Cache API + verify, then play via Audio
    if ('caches' in window) {
      const cache = await caches.open(WEB_VOICE_CACHE_NAME);
      await cache.put(
        getPersonaCacheKey(persona),
        new Response(buf, { headers: { 'Content-Type': 'audio/mpeg' } })
      );
      const verified = await cache.match(getPersonaCacheKey(persona));
      if (!verified) {
        return { ok: false, error: 'Không xác minh được file âm thanh trong bộ nhớ đệm.' };
      }
    }
    const prevRaw = localStorage.getItem(WEB_DOWNLOADED_KEY);
    const prev = prevRaw ? (JSON.parse(prevRaw) as VoicePersonaId[]) : [];
    localStorage.setItem(
      WEB_DOWNLOADED_KEY,
      JSON.stringify(Array.from(new Set([...prev, persona])))
    );

    const blobUrl = URL.createObjectURL(new Blob([buf], { type: 'audio/mpeg' }));
    const played = await playAudioFileUrl(blobUrl, {
      volume,
      onEnd: () => URL.revokeObjectURL(blobUrl),
    });
    if (!played) {
      speakVietnamese(VOICE_PREVIEW_SENTENCE, { volume, persona, enabled: true });
    }
    return { ok: true };
  } catch (err: unknown) {
    return {
      ok: false,
      error:
        err instanceof Error ? err.message : 'Tải giọng nói thất bại, vui lòng kiểm tra mạng.',
    };
  }
}

export async function previewVoicePersona(
  persona: VoicePersonaId,
  volume = 90
): Promise<void> {
  const profile = VOICE_PERSONAS.find((p) => p.id === persona) || VOICE_PERSONAS[0];
  if (isNativeAndroid()) {
    if (Capacitor.isPluginAvailable('Filesystem')) {
      try {
        const readRes = await Filesystem.readFile({
          path: profile.fileName,
          directory: Directory.Data,
        });
        if (readRes?.data && typeof readRes.data === 'string') {
          const audioUrl = `data:audio/mpeg;base64,${readRes.data}`;
          const played = await playAudioFileUrl(audioUrl, { volume });
          if (played) return;
        }
      } catch {
        // Not downloaded offline yet -> fall back to live Vietnamese TTS
      }
    }
  } else if ('caches' in window) {
    try {
      const cache = await caches.open(WEB_VOICE_CACHE_NAME);
      const match = await cache.match(getPersonaCacheKey(persona));
      if (match) {
        const blob = await match.blob();
        const blobUrl = URL.createObjectURL(blob);
        const played = await playAudioFileUrl(blobUrl, {
          volume,
          onEnd: () => URL.revokeObjectURL(blobUrl),
        });
        if (played) return;
      }
    } catch {
      // Fallback to TTS below
    }
  }

  speakVietnamese(VOICE_PREVIEW_SENTENCE, {
    volume,
    persona,
    enabled: true,
    interrupt: true,
  });
}

export function playTingChime(enabled = true) {
  if (!enabled || typeof window === 'undefined') return;
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(1046.5, ctx.currentTime);
    osc.frequency.exponentialRampToValueAtTime(1567.98, ctx.currentTime + 0.08);
    gain.gain.setValueAtTime(0.001, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.24, ctx.currentTime + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.35);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.36);
    setTimeout(() => {
      void ctx.close();
    }, 500);
  } catch {
    // Ignore audio context restriction before user gesture
  }
}

export function formatVNMoneySpeech(amount: number): string {
  const n = Math.round(Math.max(0, Number(amount) || 0));
  if (n === 0) return '0 đồng';
  if (n >= 1_000_000) {
    const millions = Math.floor(n / 1_000_000);
    const remainderThousands = Math.round((n % 1_000_000) / 1000);
    if (remainderThousands > 0) {
      return `${millions} triệu ${remainderThousands} nghìn`;
    }
    return `${millions} triệu đồng`;
  }
  if (n >= 1000) {
    return `${Math.round(n / 1000)} nghìn`;
  }
  return `${n} đồng`;
}

export function formatDateVietnameseSpeech(dateStr: string): string {
  if (!dateStr) return 'hôm nay';
  const parsed = new Date(dateStr);
  if (Number.isNaN(parsed.getTime())) return dateStr;
  return `ngày ${parsed.getDate()} tháng ${parsed.getMonth() + 1} năm ${parsed.getFullYear()}`;
}

export function buildOrderReadBackSegments(order: Order): string[] {
  const segments: string[] = [
    `Khách hàng ${order.customerName}`,
    `Sản phẩm ${order.productName}`,
    `Tổng tiền ${formatVNMoneySpeech(order.totalPrice)}`,
  ];
  if (order.depositAmount > 0) {
    segments.push(
      `Đã cọc ${formatVNMoneySpeech(order.depositAmount)} bằng ${
        order.depositMethod === 'transfer' ? order.bankName || 'chuyển khoản' : 'tiền mặt'
      }`
    );
  }
  if (order.shippingFee > 0) {
    segments.push(`Phí vận chuyển ${formatVNMoneySpeech(order.shippingFee)}`);
  }
  segments.push(
    order.remainingAmount > 0
      ? `Còn lại cần thu ${formatVNMoneySpeech(order.remainingAmount)}`
      : 'Đã thanh toán đủ'
  );
  if (order.deliveryDate) {
    segments.push(`Ngày giao dự kiến ${formatDateVietnameseSpeech(order.deliveryDate)}`);
  }
  return segments;
}

export type ActionTtsType = 'save' | 'delete' | 'update';

export interface ActionTtsEventDetail {
  action: ActionTtsType;
  entity?: string;
  label?: string;
  message?: string;
  onEnd?: () => void;
}

const ACTION_TTS_EVENT_NAME = 'vl-action-tts';

export function dispatchActionTtsEvent(
  action: ActionTtsType,
  detail: Omit<ActionTtsEventDetail, 'action'> = {}
): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(
    new CustomEvent<ActionTtsEventDetail>(ACTION_TTS_EVENT_NAME, {
      detail: { action, ...detail },
    })
  );
}

export function initGlobalActionTtsListener(getSettings: () => AppSettings): () => void {
  if (typeof window === 'undefined') return () => {};
  const handler = (ev: Event) => {
    const customEv = ev as CustomEvent<ActionTtsEventDetail>;
    const detail = customEv.detail;
    if (!detail) return;
    const settings = getSettings();
    if (!settings.assistantEnabled || settings.actionVoiceFeedback === false) {
      detail.onEnd?.();
      return;
    }

    const fallbackVerb =
      detail.action === 'save'
        ? 'Đã lưu'
        : detail.action === 'delete'
          ? 'Đã xóa'
          : 'Đã cập nhật';
    const text =
      detail.message ||
      [fallbackVerb, detail.entity, detail.label].filter(Boolean).join(' ');

    speakVietnamese(text, {
      volume: settings.assistantVolume,
      persona: settings.voicePersona,
      enabled: settings.assistantEnabled,
      interrupt: true,
      onEnd: detail.onEnd,
    });
  };

  window.addEventListener(ACTION_TTS_EVENT_NAME, handler as EventListener);
  return () => {
    window.removeEventListener(ACTION_TTS_EVENT_NAME, handler as EventListener);
  };
}
