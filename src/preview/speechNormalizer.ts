import { getViLuongBridge, isCapacitorNative } from './nativeBridge';

const DIGITS = ['không', 'một', 'hai', 'ba', 'bốn', 'năm', 'sáu', 'bảy', 'tám', 'chín'];
const TTS_MUTED_STORAGE_KEY = 'troly_tts_muted';

declare global {
  interface Window {
    AndroidBridge?: {
      postMessage: (jsonStr: string) => void;
    };
    SpeechRecognition?: any;
    webkitSpeechRecognition?: any;
  }
}

export type TtsEngineState = 'ready' | 'speaking' | 'blocked';

export interface TtsPendingSpeech {
  text: string;
  volume: number;
  rate: number;
  pitch: number;
}

export interface TtsSnapshot {
  state: TtsEngineState;
  statusLabel: string;
  pendingSpeech: TtsPendingSpeech | null;
}

type TtsListener = (snapshot: TtsSnapshot) => void;

class TtsStateBus {
  private snapshot: TtsSnapshot = {
    state: 'ready',
    statusLabel: 'TTS: Sẵn sàng',
    pendingSpeech: null,
  };
  private listeners = new Set<TtsListener>();
  private currentAudio: HTMLAudioElement | null = null;
  private speechSeq = 0;

  public getSnapshot(): TtsSnapshot {
    return this.snapshot;
  }

  public subscribe(listener: TtsListener): () => void {
    this.listeners.add(listener);
    listener(this.snapshot);
    return () => {
      this.listeners.delete(listener);
    };
  }

  public setSnapshot(partial: Partial<TtsSnapshot>) {
    this.snapshot = { ...this.snapshot, ...partial };
    this.listeners.forEach((fn) => fn(this.snapshot));
  }

  public nextSequence(): number {
    this.speechSeq += 1;
    this.stopCurrentAudio();
    return this.speechSeq;
  }

  public getCurrentSeq(): number {
    return this.speechSeq;
  }

  public setAudio(audio: HTMLAudioElement | null) {
    this.currentAudio = audio;
  }

  public stopCurrentAudio() {
    if (this.currentAudio) {
      try {
        this.currentAudio.pause();
        this.currentAudio.src = '';
      } catch {
        // ignore
      }
      this.currentAudio = null;
    }
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      try {
        window.speechSynthesis.cancel();
      } catch {
        // ignore
      }
    }
  }
}

export const ttsBus = new TtsStateBus();

function readInitialTtsMuted(): boolean {
  try {
    return typeof localStorage !== 'undefined' && localStorage.getItem(TTS_MUTED_STORAGE_KEY) === 'true';
  } catch {
    return false;
  }
}

let ttsMutedState = readInitialTtsMuted();
if (ttsMutedState) {
  ttsBus.setSnapshot({ statusLabel: 'TTS: Đã tắt tiếng' });
}

export function getTtsMuted(): boolean {
  return ttsMutedState;
}

export function setTtsMuted(muted: boolean) {
  ttsMutedState = muted;
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(TTS_MUTED_STORAGE_KEY, String(muted));
    }
  } catch {
    // ignore
  }
  if (muted) {
    ttsBus.nextSequence();
    ttsBus.stopCurrentAudio();
    sendNativeBridgeAction('stopSpeaking');
    ttsBus.setSnapshot({
      state: 'ready',
      statusLabel: 'TTS: Đã tắt tiếng',
      pendingSpeech: null,
    });
  } else {
    ttsBus.setSnapshot({
      state: 'ready',
      statusLabel: 'TTS: Sẵn sàng',
      pendingSpeech: null,
    });
  }
  sendNativeBridgeAction('setTtsMuted', { muted });
}

function readThreeDigits(block: number, readZeroHundreds: boolean): string {
  const hundreds = Math.floor(block / 100);
  const tens = Math.floor((block % 100) / 10);
  const ones = block % 10;
  const parts: string[] = [];

  if (hundreds > 0 || readZeroHundreds) {
    parts.push(`${DIGITS[hundreds]} trăm`);
  }
  if (tens > 1) {
    parts.push(`${DIGITS[tens]} mươi`);
    if (ones === 1) parts.push('mốt');
    else if (ones === 4) parts.push('tư');
    else if (ones === 5) parts.push('lăm');
    else if (ones > 0) parts.push(DIGITS[ones]);
  } else if (tens === 1) {
    parts.push('mười');
    if (ones === 5) parts.push('lăm');
    else if (ones > 0) parts.push(DIGITS[ones]);
  } else if (ones > 0) {
    if (hundreds > 0 || readZeroHundreds) parts.push('lẻ');
    parts.push(DIGITS[ones]);
  }
  return parts.join(' ').trim();
}

export function numberToVietnameseWords(n: number): string {
  if (n === 0) return 'không';
  const units = ['', 'nghìn', 'triệu', 'tỷ', 'nghìn tỷ'];
  let num = Math.floor(n);
  let unitIdx = 0;
  const result: string[] = [];

  while (num > 0 && unitIdx < units.length) {
    const block = num % 1000;
    if (block > 0) {
      const words = readThreeDigits(block, num >= 1000);
      const unit = units[unitIdx];
      result.unshift(unit ? `${words} ${unit}` : words);
    }
    num = Math.floor(num / 1000);
    unitIdx++;
  }
  return result.join(' ').replace(/\s+/g, ' ').trim();
}

export function formatPhoneRhythmic(phone: string): string {
  const clean = phone.replace(/\D/g, '');
  if (clean.length === 10) {
    const g1 = clean.slice(0, 3).split('').map((d) => DIGITS[Number(d)]).join(' ');
    const g2 = clean.slice(3, 6).split('').map((d) => DIGITS[Number(d)]).join(' ');
    const g3 = clean.slice(6, 10).split('').map((d) => DIGITS[Number(d)]).join(' ');
    return `${g1}, ${g2}, ${g3}`;
  }
  return clean.split('').map((d) => DIGITS[Number(d)]).join(' ');
}

export function normalizeVietnameseForSpeech(raw: string): string {
  let text = raw
    .replace(/https?:\/\/\S+/g, '')
    .replace(/[*_~`|[\]{}<>\\^#]+/g, ' ')
    .replace(/VNĐ|VND/gi, 'đồng')
    .replace(/đ\b/g, 'đồng')
    .replace(/\+/g, ' cộng ');

  text = text.replace(/(?<!\d)(0\d{9,10})(?!\d)/g, (m) => formatPhoneRhythmic(m));

  text = text.replace(/\b\d{1,3}(?:[.,]\d{3})+\b|\b\d{4,12}\b/g, (m) => {
    const val = Number(m.replace(/[.,]/g, ''));
    return Number.isFinite(val) && val >= 1000 ? numberToVietnameseWords(val) : m;
  });

  return text.replace(/\s+/g, ' ').trim();
}

export function sendNativeBridgeAction(action: string, payload: Record<string, unknown> = {}): boolean {
  if (typeof window !== 'undefined' && window.AndroidBridge) {
    try {
      window.AndroidBridge.postMessage(JSON.stringify({ action, ...payload }));
      return true;
    } catch {
      return false;
    }
  }

  const bridge = getViLuongBridge();
  if (!bridge) {
    return false;
  }

  try {
    switch (action) {
      case 'speak': {
        const volume = typeof payload.volume === 'number' ? payload.volume : 0.9;
        const rate = typeof payload.rate === 'number' ? payload.rate : 1.0;
        const pitch = typeof payload.pitch === 'number' ? payload.pitch : 1.0;
        bridge.updateTtsSettings({ volume, rate, pitch }).catch(() => {});
        bridge
          .speakNative({
            text: String(payload.text || ''),
            normalize: payload.normalize !== false,
            interrupt: payload.interrupt !== false,
          })
          .catch(() => {});
        return true;
      }
      case 'stopSpeaking':
        bridge.stopSpeaking().catch(() => {});
        return true;
      case 'setTtsMuted':
        bridge.setTtsMuted({ muted: Boolean(payload.muted) }).catch(() => {});
        return true;
      case 'updateTtsSettings':
        bridge
          .updateTtsSettings({
            volume: typeof payload.volume === 'number' ? payload.volume : 0.9,
            rate: typeof payload.rate === 'number' ? payload.rate : 1.0,
            pitch: typeof payload.pitch === 'number' ? payload.pitch : 1.0,
          })
          .catch(() => {});
        return true;
      case 'startListening':
        if (payload.mode === 'waiting_wake') {
          bridge.startHotwordService().catch(() => {});
        } else {
          bridge.pauseHotwordForSpeech().catch(() => {});
        }
        return true;
      case 'stopListening':
        bridge.stopHotwordService().catch(() => {});
        return true;
      case 'pauseListening':
        bridge.pauseHotwordForSpeech().catch(() => {});
        return true;
      case 'resumeListening':
        bridge.resumeHotwordAfterSpeech().catch(() => {});
        return true;
      case 'setHotword':
        bridge.setHotword({ hotword: String(payload.phrase || 'OK trợ lý') }).catch(() => {});
        return true;
      case 'setLockscreenEnabled':
        bridge.setLockscreenEnabled({ enabled: Boolean(payload.enabled) }).catch(() => {});
        return true;
      case 'showMusicIsland':
        bridge
          .showMusicIsland({
            title: String(payload.title || 'Đang phát nhạc'),
            playing: Boolean(payload.playing ?? true),
          })
          .catch(() => {});
        return true;
      case 'hideMusicIsland':
        bridge.hideMusicIsland().catch(() => {});
        return true;
      case 'showFloatingBubble':
        bridge
          .showFloatingBubble({
            listening: Boolean(payload.listening ?? true),
            state: typeof payload.state === 'string' ? payload.state : undefined,
            statusText: typeof payload.statusText === 'string' ? payload.statusText : undefined,
          })
          .catch(() => {});
        return true;
      case 'hideFloatingBubble':
        bridge.hideFloatingBubble().catch(() => {});
        return true;
      case 'setBubbleListening':
        bridge.setBubbleListening({ listening: Boolean(payload.listening) }).catch(() => {});
        return true;
      case 'setBubbleEnabled':
        bridge.setBubbleEnabled({ enabled: Boolean(payload.enabled ?? true) }).catch(() => {});
        return true;
      case 'syncAssistantTile':
        bridge.syncAssistantTile({ enabled: Boolean(payload.enabled) }).catch(() => {});
        return true;
      case 'setQuickSettingsTileVisible':
        bridge.setQuickSettingsTileVisible({ visible: Boolean(payload.visible ?? true) }).catch(() => {});
        return true;
      case 'requestAddQuickSettingsTile':
        bridge.requestAddQuickSettingsTile().catch(() => {});
        return true;
      case 'openOverlaySettings':
        bridge.openOverlaySettings().catch(() => {});
        return true;
      case 'openNotificationListener':
      case 'openNotificationListenerSettings':
        bridge.openNotificationListenerSettings().catch(() => {});
        return true;
      case 'openBatteryWhitelist':
        bridge.openBatteryWhitelist().catch(() => {});
        return true;
      case 'requestIgnoreBattery':
        bridge.requestIgnoreBattery().catch(() => {});
        return true;
      case 'openOemAutoStartSettings':
        bridge.openOemAutoStartSettings().catch(() => {});
        return true;
      case 'openOemBatteryOptimizationSettings':
        bridge.openOemBatteryOptimizationSettings().catch(() => {});
        return true;
      case 'openAccessibilitySettings':
        bridge.openAccessibilitySettings().catch(() => {});
        return true;
      case 'openSystemSetting':
        bridge.openSystemSetting({ target: String(payload.target || '') }).catch(() => {});
        return true;
      case 'openAppDetailsSettings':
      case 'openAppSettings':
        bridge.openAppDetailsSettings().catch(() => {});
        return true;
      case 'openExternalUrl':
        bridge.openExternalUrl({ url: String(payload.url || 'https://www.google.com') }).catch(() => {});
        return true;
      case 'launchApp':
        bridge.launchAppByName({ name: String(payload.name || '') }).catch(() => {});
        return true;
      case 'makeCall':
        bridge.makePhoneCall({ phone: String(payload.phone || '') }).catch(() => {});
        return true;
      case 'composeSms':
        bridge
          .composeSms({ phone: String(payload.phone || ''), body: String(payload.body || '') })
          .catch(() => {});
        return true;
      case 'controlWifi':
        bridge.controlWifi({ enable: Boolean(payload.enable ?? true) }).catch(() => {});
        return true;
      case 'controlBluetooth':
        bridge.controlBluetooth({ enable: Boolean(payload.enable ?? true) }).catch(() => {});
        return true;
      case 'setVolumePercent':
        bridge.setSystemVolume({ percent: Number(payload.percent ?? 60) }).catch(() => {});
        return true;
      case 'saveApiKeysConfig':
        bridge
          .saveApiKeysConfig({
            routingMode: String(payload.routingMode || 'priority'),
            slots: Array.isArray(payload.slots) ? payload.slots : [],
          })
          .catch(() => {});
        return true;
      case 'resetApiKeyStatuses':
        bridge.resetApiKeyStatuses().catch(() => {});
        return true;
      case 'setFlashlight':
        bridge.setFlashlight({ enable: Boolean(payload.enable ?? true) }).catch(() => {});
        return true;
      case 'openGoogleMapsNavigation':
        bridge.openGoogleMapsNavigation({ destination: String(payload.destination || '') }).catch(() => {});
        return true;
      case 'saveNotificationSettings':
        bridge
          .saveNotificationSettings({
            enabled: Boolean(payload.enabled ?? true),
            silenceDnd: Boolean(payload.silenceDnd ?? true),
            read24h: Boolean(payload.read24h ?? true),
            selectedHours: Array.isArray(payload.selectedHours) ? (payload.selectedHours as number[]) : [],
            selectedPkgs: Array.isArray(payload.selectedPkgs) ? (payload.selectedPkgs as string[]) : [],
          })
          .catch(() => {});
        return true;
      case 'getInstalledApps':
        bridge
          .getInstalledApps()
          .then((res) => {
            const apps = (res?.apps || []).map((a) => ({
              name: a.appName || a.packageName,
              pkg: a.packageName,
              category: a.category || 'installed',
            }));
            if (typeof window !== 'undefined') {
              window.dispatchEvent(new CustomEvent('nativeInstalledApps', { detail: { apps } }));
            }
          })
          .catch(() => {});
        return true;
      case 'requestAllRuntimePermissions':
        bridge.requestMicPermission().catch(() => {});
        return true;
      default:
        return false;
    }
  } catch {
    return false;
  }
}

export type TingVolumeLevel = 'low' | 'medium' | 'high';

let lastTingTimestamp = 0;

export function playWakeTingSound(enabled: boolean, level: TingVolumeLevel = 'medium', bypassCooldown = false) {
  if (!enabled || typeof window === 'undefined') return;
  const now = Date.now();
  if (!bypassCooldown && now - lastTingTimestamp < 2200) {
    return;
  }
  lastTingTimestamp = now;

  try {
    const AudioCtx =
      window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;

    const ctx = new AudioCtx();
    const gainValue = level === 'low' ? 0.16 : level === 'high' ? 0.85 : 0.45;
    const t0 = ctx.currentTime;

    const masterGain = ctx.createGain();
    masterGain.gain.setValueAtTime(0.001, t0);
    masterGain.gain.exponentialRampToValueAtTime(gainValue, t0 + 0.015);
    masterGain.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.24);
    masterGain.connect(ctx.destination);

    const osc1 = ctx.createOscillator();
    osc1.type = 'sine';
    osc1.frequency.setValueAtTime(880, t0);
    osc1.connect(masterGain);
    osc1.start(t0);
    osc1.stop(t0 + 0.24);

    const osc2 = ctx.createOscillator();
    osc2.type = 'triangle';
    osc2.frequency.setValueAtTime(1320, t0 + 0.04);
    osc2.connect(masterGain);
    osc2.start(t0 + 0.04);
    osc2.stop(t0 + 0.24);

    setTimeout(() => {
      try {
        ctx.close();
      } catch {
        // ignore
      }
    }, 350);
  } catch {
    // ignore Web Audio failure
  }
}

function splitTextForTranslateTts(text: string, maxLen = 175): string[] {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (!clean) return [];
  if (clean.length <= maxLen) return [clean];

  const sentences = clean.split(/(?<=[.!?,;])\s+/);
  const chunks: string[] = [];
  let current = '';

  for (const s of sentences) {
    if (!s) continue;
    if ((current ? `${current} ${s}` : s).length <= maxLen) {
      current = current ? `${current} ${s}` : s;
    } else {
      if (current) chunks.push(current);
      if (s.length <= maxLen) {
        current = s;
      } else {
        const words = s.split(' ');
        let part = '';
        for (const w of words) {
          if ((part ? `${part} ${w}` : w).length <= maxLen) {
            part = part ? `${part} ${w}` : w;
          } else {
            if (part) chunks.push(part);
            part = w;
          }
        }
        current = part;
      }
    }
  }
  if (current) chunks.push(current);
  return chunks;
}

function playSingleAudioUrl(
  url: string,
  volume: number,
  rate: number,
  seq: number,
): Promise<void> {
  return new Promise((resolve, reject) => {
    if (ttsBus.getCurrentSeq() !== seq) {
      resolve();
      return;
    }
    const audio = new Audio(url);
    ttsBus.setAudio(audio);
    audio.volume = Math.min(1, Math.max(0.05, volume));
    audio.playbackRate = Math.min(1.45, Math.max(0.75, rate));

    let settled = false;
    const finish = (err?: Error) => {
      if (settled) return;
      settled = true;
      audio.onended = null;
      audio.onerror = null;
      if (err) reject(err);
      else resolve();
    };

    audio.onended = () => finish();
    audio.onerror = () => finish(new Error('Audio TTS load failed'));

    const p = audio.play();
    if (p && typeof p.then === 'function') {
      p.catch((e) => finish(e instanceof Error ? e : new Error(String(e))));
    }
  });
}

async function tryGoogleTranslateAudioTts(
  text: string,
  volume: number,
  rate: number,
  seq: number,
): Promise<boolean> {
  const chunks = splitTextForTranslateTts(text, 175);
  if (chunks.length === 0) return false;

  for (const chunk of chunks) {
    if (ttsBus.getCurrentSeq() !== seq) return true;
    const proxyUrl = `/api/tts-audio?q=${encodeURIComponent(chunk)}`;
    const directUrl = `https://translate.google.com/translate_tts?ie=UTF-8&tl=vi&client=tw-ob&q=${encodeURIComponent(chunk)}`;

    try {
      await playSingleAudioUrl(proxyUrl, volume, rate, seq);
    } catch {
      try {
        await playSingleAudioUrl(directUrl, volume, rate, seq);
      } catch {
        return false;
      }
    }
  }
  return true;
}

function tryWebSpeechSynthesis(
  content: string,
  volume: number,
  rate: number,
  pitch: number,
  seq: number,
): Promise<'played' | 'unavailable'> {
  return new Promise((resolve) => {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
      resolve('unavailable');
      return;
    }

    let settled = false;
    const done = (result: 'played' | 'unavailable') => {
      if (settled) return;
      settled = true;
      clearTimeout(startGuard);
      clearTimeout(endGuard);
      resolve(result);
    };

    // Guard if Preview/Chrome blocks speechSynthesis silently without firing onstart
    const startGuard = setTimeout(() => {
      try {
        window.speechSynthesis.cancel();
      } catch {
        // ignore
      }
      done('unavailable');
    }, 750);

    const endGuard = setTimeout(() => {
      done('played');
    }, Math.max(4000, content.length * 140));

    try {
      window.speechSynthesis.cancel();
      const voices = window.speechSynthesis.getVoices();
      const viVoice =
        voices.find((v) => v.lang.toLowerCase().startsWith('vi')) ??
        voices.find((v) => v.name.toLowerCase().includes('vietnam'));

      // If browser has populated voice list but zero Vietnamese voice, skip directly to Google Translate Audio TTS
      if (voices.length > 0 && !viVoice) {
        done('unavailable');
        return;
      }

      const utter = new SpeechSynthesisUtterance(content);
      if (viVoice) utter.voice = viVoice;
      utter.lang = 'vi-VN';
      utter.volume = Math.min(1, Math.max(0.05, volume));
      utter.rate = rate;
      utter.pitch = pitch;

      utter.onstart = () => {
        if (ttsBus.getCurrentSeq() !== seq) {
          done('played');
          return;
        }
        clearTimeout(startGuard);
        ttsBus.setSnapshot({
          state: 'speaking',
          statusLabel: 'TTS: Đang nói...',
          pendingSpeech: null,
        });
      };

      utter.onend = () => done('played');
      utter.onerror = () => done('unavailable');

      window.speechSynthesis.speak(utter);
    } catch {
      done('unavailable');
    }
  });
}

export interface SpeakOptions {
  volume?: number;
  rate?: number;
  pitch?: number;
  normalize?: boolean;
  onStatus?: (status: string) => void;
  onBeforeSpeak?: (estimatedDurationMs: number) => void;
  onDone?: () => void;
}

export async function replayBlockedSpeech() {
  const pending = ttsBus.getSnapshot().pendingSpeech;
  if (!pending) return;
  const seq = ttsBus.nextSequence();
  ttsBus.setSnapshot({
    state: 'speaking',
    statusLabel: 'TTS: Đang nói...',
    pendingSpeech: null,
  });

  const playedAudio = await tryGoogleTranslateAudioTts(pending.text, pending.volume, pending.rate, seq);
  if (ttsBus.getCurrentSeq() !== seq) return;

  if (playedAudio) {
    ttsBus.setSnapshot({
      state: 'ready',
      statusLabel: 'TTS: Sẵn sàng',
      pendingSpeech: null,
    });
    return;
  }

  // Last try SpeechSynthesis directly inside user click gesture
  const synthRes = await tryWebSpeechSynthesis(pending.text, pending.volume, pending.rate, pending.pitch, seq);
  if (ttsBus.getCurrentSeq() !== seq) return;

  ttsBus.setSnapshot({
    state: synthRes === 'played' ? 'ready' : 'blocked',
    statusLabel: synthRes === 'played' ? 'TTS: Sẵn sàng' : 'TTS: Bị chặn - đã dùng TTS dự phòng',
    pendingSpeech: synthRes === 'played' ? null : pending,
  });
}

export async function speakBrowserVoice(text: string, options: SpeakOptions = {}) {
  if (ttsMutedState) {
    ttsBus.setSnapshot({
      state: 'ready',
      statusLabel: 'TTS: Đã tắt tiếng',
      pendingSpeech: null,
    });
    options.onStatus?.('TTS: Đã tắt tiếng');
    options.onDone?.();
    return;
  }

  const content = options.normalize === false ? text : normalizeVietnameseForSpeech(text);
  if (!content) {
    options.onDone?.();
    return;
  }

  const volume = options.volume ?? 0.9;
  const rate = options.rate ?? 1.0;
  const pitch = options.pitch ?? 1.0;
  const estimatedMs = Math.max(2400, Math.min(20000, content.length * 85));
  const seq = ttsBus.nextSequence();
  let doneCalled = false;
  const callDoneOnce = () => {
    if (doneCalled) return;
    doneCalled = true;
    options.onDone?.();
  };

  options.onBeforeSpeak?.(estimatedMs);
  ttsBus.setSnapshot({
    state: 'speaking',
    statusLabel: 'TTS: Đang nói...',
    pendingSpeech: null,
  });
  options.onStatus?.('TTS: Đang nói...');

  // 0. Native Android bridge (Capacitor ViLuongBridgePlugin or legacy AndroidBridge)
  if (
    isCapacitorNative() &&
    sendNativeBridgeAction('speak', {
      text: content,
      volume,
      rate,
      pitch,
      normalize: false,
      interrupt: true,
    })
  ) {
    let finished = false;
    let nativeFallbackTimer: ReturnType<typeof setTimeout> | null = null;
    const finishNativeSpeak = () => {
      if (finished) return;
      finished = true;
      if (nativeFallbackTimer) {
        clearTimeout(nativeFallbackTimer);
        nativeFallbackTimer = null;
      }
      if (typeof window !== 'undefined') {
        window.removeEventListener('nativeTtsDone', finishNativeSpeak);
      }
      if (ttsBus.getCurrentSeq() === seq) {
        const nextLabel = ttsMutedState ? 'TTS: Đã tắt tiếng' : 'TTS: Sẵn sàng';
        ttsBus.setSnapshot({ state: 'ready', statusLabel: nextLabel, pendingSpeech: null });
        options.onStatus?.(nextLabel);
      }
      callDoneOnce();
    };
    if (typeof window !== 'undefined') {
      window.addEventListener('nativeTtsDone', finishNativeSpeak, { once: true });
    }
    nativeFallbackTimer = setTimeout(finishNativeSpeak, estimatedMs + 1200);
    return;
  }

  // Layer 1: Browser speechSynthesis (vi-VN)
  const layer1 = await tryWebSpeechSynthesis(content, volume, rate, pitch, seq);
  if (ttsBus.getCurrentSeq() !== seq) {
    callDoneOnce();
    return;
  }

  if (layer1 === 'played') {
    ttsBus.setSnapshot({ state: 'ready', statusLabel: 'TTS: Sẵn sàng', pendingSpeech: null });
    options.onStatus?.('TTS: Sẵn sàng');
    callDoneOnce();
    return;
  }

  // Layer 2: Audio TTS via /api/tts-audio proxy + Google Translate TTS fallback
  const layer2 = await tryGoogleTranslateAudioTts(content, volume, rate, seq);
  if (ttsBus.getCurrentSeq() !== seq) {
    callDoneOnce();
    return;
  }

  if (layer2) {
    ttsBus.setSnapshot({ state: 'ready', statusLabel: 'TTS: Sẵn sàng', pendingSpeech: null });
    options.onStatus?.('TTS: Sẵn sàng');
    callDoneOnce();
    return;
  }

  // Layer 3: Autoplay or SpeechSynthesis blocked -> provide interactive "Bấm để nghe trả lời" button
  ttsBus.setSnapshot({
    state: 'blocked',
    statusLabel: 'TTS: Bị chặn - đã dùng TTS dự phòng',
    pendingSpeech: { text: content, volume, rate, pitch },
  });
  options.onStatus?.('TTS: Bị chặn - đã dùng TTS dự phòng');
  callDoneOnce();
}
