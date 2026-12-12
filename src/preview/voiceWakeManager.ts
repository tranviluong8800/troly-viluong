import type { PluginListenerHandle } from '@capacitor/core';
import {
  getCapacitorSpeech,
  getViLuongBridge,
  isRealCapacitorPluginAvailable,
  MicPermissionState,
  requestNativeMicPermission,
} from './nativeBridge';
import { sendNativeBridgeAction } from './speechNormalizer';

export type VoiceListenState = 'off' | 'waiting_wake' | 'awake_command' | 'paused_tts' | 'permission_denied';

export interface VoiceWakeCallbacks {
  onStateChange: (state: VoiceListenState, statusText: string) => void;
  onInterimTranscript: (text: string) => void;
  onCommittedSentence?: (text: string) => void;
  onWakeDetected: (inlineCommand: string) => void;
  onCommandCaptured: (command: string) => void;
  onAwakeTimeout?: () => void;
  onMicLevel?: (level: number) => void;
  onPermissionStatus?: (status: MicPermissionState) => void;
}

const SILENCE_COMMIT_MS = 2500;
const AWAKE_COMMAND_WINDOW_MS = 5500;

export function hasRepeatedWordsBug(text: string): boolean {
  const words = text.trim().toLowerCase().split(/\s+/).filter(Boolean);
  for (let i = 1; i < words.length; i++) {
    if (words[i] === words[i - 1]) return true;
  }
  return false;
}

function stripVietnameseDiacritics(input: string): string {
  return input
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/gi, 'd')
    .toLowerCase()
    .trim();
}

function cleanAndDedupeSegments(segments: string[]): string {
  const mergedWords: string[] = [];

  for (const seg of segments) {
    const words = seg.trim().split(/\s+/).filter(Boolean);
    if (words.length === 0) continue;

    let overlap = 0;
    const maxCheck = Math.min(mergedWords.length, words.length, 6);
    for (let k = maxCheck; k >= 1; k--) {
      const tail = mergedWords.slice(-k).join(' ').toLowerCase();
      const head = words.slice(0, k).join(' ').toLowerCase();
      if (tail === head) {
        overlap = k;
        break;
      }
    }
    const nonOverlap = words.slice(overlap);
    for (const w of nonOverlap) {
      if (mergedWords.length > 0 && mergedWords[mergedWords.length - 1].toLowerCase() === w.toLowerCase()) {
        continue;
      }
      mergedWords.push(w);
    }
  }

  const text = mergedWords.join(' ').trim();
  return text
    .replace(/\b(\S+(?:\s+\S+){0,3})\s+\1\b/gi, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

class VoiceWakeManager {
  private recognition: any = null;
  private isStarting = false;
  private isRunning = false;
  private desiredActive = false;
  private pausedForTts = false;
  private mode: 'waiting_wake' | 'awake_command' = 'waiting_wake';
  private hotword = 'ok trợ lý';
  private startSequence = 0;

  // Web Speech buffers
  private finalSegments = new Map<number, string>();
  private latestSingleInterim = '';
  private silenceCommitTimer: ReturnType<typeof setTimeout> | null = null;

  // Timers
  private restartTimer: ReturnType<typeof setTimeout> | null = null;
  private awakeTimeoutTimer: ReturnType<typeof setTimeout> | null = null;
  private ttsResumeSafetyTimer: ReturnType<typeof setTimeout> | null = null;
  private callbacks: VoiceWakeCallbacks | null = null;
  private diagnosticCapture: ((rawCombined: string, cleanCommitted: string) => void) | null = null;

  // Capacitor SpeechRecognition listeners & state
  private capPartialHandle: PluginListenerHandle | null = null;
  private capStateHandle: PluginListenerHandle | null = null;
  private capListeningActive = false;
  private capLatestText = '';
  private capRmsPulseTimer: ReturnType<typeof setInterval> | null = null;

  // Browser Web Audio API live RMS meter (never fakes sound when muted/quiet)
  private meterCtx: AudioContext | null = null;
  private meterStream: MediaStream | null = null;
  private meterRaf: number | null = null;

  public setCallbacks(cb: VoiceWakeCallbacks) {
    this.callbacks = cb;
  }

  public setHotword(phrase: string) {
    const clean = phrase.trim().toLowerCase();
    this.hotword = clean || 'ok trợ lý';
  }

  public isActive(): boolean {
    return this.desiredActive;
  }

  public isRecognitionAlive(): boolean {
    return this.isRunning || this.isStarting || this.capListeningActive;
  }

  public getCurrentMode(): 'waiting_wake' | 'awake_command' {
    return this.mode;
  }

  public setDiagnosticListener(fn: ((rawCombined: string, cleanCommitted: string) => void) | null) {
    this.diagnosticCapture = fn;
  }

  private usesCapacitorSpeech(): boolean {
    return isRealCapacitorPluginAvailable();
  }

  private isLegacyAndroidBridge(): boolean {
    return !this.usesCapacitorSpeech() && typeof window !== 'undefined' && Boolean(window.AndroidBridge);
  }

  public async startAlwaysListening(
    initialMode: 'waiting_wake' | 'awake_command' = 'waiting_wake',
  ): Promise<boolean> {
    const seq = ++this.startSequence;
    const perm = await requestNativeMicPermission();
    this.callbacks?.onPermissionStatus?.(perm.status);

    if (seq !== this.startSequence) return false;

    if (!perm.granted) {
      this.desiredActive = false;
      this.isRunning = false;
      this.isStarting = false;
      this.stopMicLevelMonitor();
      const msg =
        perm.status === 'permanently_denied'
          ? 'Chưa có quyền Mic (đã từ chối vĩnh viễn) - Bấm Mở Cài đặt'
          : 'Chưa có quyền Mic - Bấm để cấp quyền';
      this.emitState('permission_denied', msg);
      return false;
    }

    this.desiredActive = true;
    this.pausedForTts = false;
    this.mode = initialMode;
    this.resetSpeechBuffer();

    if (initialMode === 'awake_command') {
      this.resetAwakeInactivityTimer();
    } else if (this.awakeTimeoutTimer) {
      clearTimeout(this.awakeTimeoutTimer);
      this.awakeTimeoutTimer = null;
    }

    if (this.usesCapacitorSpeech()) {
      await this.syncCapacitorListeningState();
      return true;
    }

    if (this.isLegacyAndroidBridge() && sendNativeBridgeAction('startListening', { mode: initialMode })) {
      this.isRunning = true;
      this.emitState(
        initialMode,
        initialMode === 'awake_command'
          ? 'Đang nghe lệnh...'
          : `Đang lắng nghe "${this.hotword}"...`,
      );
      return true;
    }

    this.startBrowserMeterIfNeeded();
    this.ensureSingleRecognitionStarted();
    return true;
  }

  public async triggerAwakeFromTap(): Promise<boolean> {
    const seq = ++this.startSequence;
    const perm = await requestNativeMicPermission();
    this.callbacks?.onPermissionStatus?.(perm.status);

    if (seq !== this.startSequence) return false;

    if (!perm.granted) {
      this.desiredActive = false;
      this.isRunning = false;
      this.stopMicLevelMonitor();
      const msg =
        perm.status === 'permanently_denied'
          ? 'Chưa có quyền Mic (đã từ chối vĩnh viễn) - Bấm Mở Cài đặt'
          : 'Chưa có quyền Mic - Bấm để cấp quyền';
      this.emitState('permission_denied', msg);
      return false;
    }

    this.desiredActive = true;
    this.pausedForTts = false;
    this.mode = 'awake_command';
    this.resetSpeechBuffer();
    this.resetAwakeInactivityTimer();

    if (this.usesCapacitorSpeech()) {
      await this.syncCapacitorListeningState();
      return true;
    }

    if (this.isLegacyAndroidBridge()) {
      sendNativeBridgeAction('startListening', { mode: 'awake_command' });
      this.isRunning = true;
      this.emitState('awake_command', 'Đang nghe lệnh...');
      return true;
    }

    this.startBrowserMeterIfNeeded();
    if (!this.isRunning && !this.isStarting) {
      this.ensureSingleRecognitionStarted();
    } else {
      this.emitState('awake_command', 'Đang nghe lệnh... Nói xong ngừng 2.5 giây');
    }
    return true;
  }

  public stopAll() {
    this.startSequence += 1;
    this.desiredActive = false;
    this.pausedForTts = false;
    this.mode = 'waiting_wake';
    this.diagnosticCapture = null;
    this.resetSpeechBuffer();
    this.clearTimers();
    this.stopMicLevelMonitor();
    this.stopCapacitorSpeech(true);
    sendNativeBridgeAction('stopListening');
    this.destroyRecognitionInstance();
    this.emitState('off', 'Micro đang tắt.');
  }

  public pauseForTts(estimatedMs = 9500) {
    if (!this.desiredActive) return;
    this.pausedForTts = true;
    this.resetSpeechBuffer();
    if (this.ttsResumeSafetyTimer) clearTimeout(this.ttsResumeSafetyTimer);

    if (this.usesCapacitorSpeech()) {
      this.stopCapacitorSpeech(false);
      getViLuongBridge()?.pauseHotwordForSpeech().catch(() => {});
    } else if (this.isLegacyAndroidBridge()) {
      sendNativeBridgeAction('pauseListening');
    } else {
      this.destroyRecognitionInstance();
    }

    this.stopMicLevelMonitor();
    this.emitState('paused_tts', 'Đang nói...');

    this.ttsResumeSafetyTimer = setTimeout(() => {
      if (this.pausedForTts) {
        this.resumeAfterTts();
      }
    }, estimatedMs);
  }

  public resumeAfterTts() {
    if (this.ttsResumeSafetyTimer) {
      clearTimeout(this.ttsResumeSafetyTimer);
      this.ttsResumeSafetyTimer = null;
    }
    this.pausedForTts = false;
    this.resetSpeechBuffer();
    if (!this.desiredActive) return;

    if (this.mode === 'awake_command') {
      this.resetAwakeInactivityTimer();
    }

    if (this.usesCapacitorSpeech()) {
      this.syncCapacitorListeningState().catch(() => {});
      return;
    }

    this.emitState(
      this.mode,
      this.mode === 'awake_command'
        ? 'Đang nghe lệnh...'
        : `Đang lắng nghe "${this.hotword}"...`,
    );

    if (this.isLegacyAndroidBridge()) {
      sendNativeBridgeAction('resumeListening');
      return;
    }

    this.startBrowserMeterIfNeeded();
    this.scheduleRestart(220);
  }

  public handleNativeRms(rmsDb: number) {
    if (!this.desiredActive || this.pausedForTts) {
      this.callbacks?.onMicLevel?.(0);
      return;
    }
    const clamped = Math.max(0, Math.min(1, (rmsDb + 2) / 12));
    this.callbacks?.onMicLevel?.(clamped);
  }

  public handleNativePartial(rawText: string) {
    if (!this.desiredActive || this.pausedForTts) return;
    const clean = cleanAndDedupeSegments([rawText]);
    if (!clean) return;
    this.callbacks?.onInterimTranscript(clean);
    if (this.mode === 'awake_command') {
      this.resetAwakeInactivityTimer();
    }
  }

  public handleNativeFinal(rawText: string) {
    const cleanSentence = cleanAndDedupeSegments([rawText]);
    this.callbacks?.onInterimTranscript('');
    if (!cleanSentence) return;

    if (this.diagnosticCapture) {
      const cb = this.diagnosticCapture;
      this.callbacks?.onCommittedSentence?.(cleanSentence);
      cb(rawText, cleanSentence);
      return;
    }

    if (!this.desiredActive || this.pausedForTts) return;

    if (this.mode === 'waiting_wake') {
      const wakeInfo = this.matchWakePhrase(cleanSentence);
      if (wakeInfo.matched) {
        this.callbacks?.onCommittedSentence?.(cleanSentence);
        if (wakeInfo.remainder) {
          this.mode = 'waiting_wake';
          this.callbacks?.onWakeDetected(wakeInfo.remainder);
        } else {
          this.mode = 'awake_command';
          this.resetAwakeInactivityTimer();
          this.callbacks?.onWakeDetected('');
        }
      } else {
        this.emitState('waiting_wake', `Đang lắng nghe "${this.hotword}"...`);
      }
      return;
    }

    if (this.awakeTimeoutTimer) clearTimeout(this.awakeTimeoutTimer);
    const wakeCheck = this.matchWakePhrase(cleanSentence);
    if (wakeCheck.matched && !wakeCheck.remainder) {
      this.callbacks?.onCommittedSentence?.(cleanSentence);
      this.resetAwakeInactivityTimer();
      this.callbacks?.onWakeDetected('');
      return;
    }

    const commandToRun = wakeCheck.matched && wakeCheck.remainder ? wakeCheck.remainder : cleanSentence;
    this.callbacks?.onCommittedSentence?.(commandToRun);
    this.mode = 'waiting_wake';
    this.callbacks?.onCommandCaptured(commandToRun);
    if (this.usesCapacitorSpeech() && this.desiredActive && !this.pausedForTts) {
      this.syncCapacitorListeningState().catch(() => {});
    }
  }

  public handleNativeError(code: string, message: string) {
    if (code === 'not-allowed' || code === 'no-recognizer' || code === 'mic_required') {
      this.desiredActive = false;
      this.isRunning = false;
      this.capListeningActive = false;
      this.stopMicLevelMonitor();
      this.emitState('permission_denied', message || 'Chưa có quyền Mic - Bấm để cấp quyền');
      return;
    }
    if (this.desiredActive && !this.pausedForTts) {
      this.emitState(
        this.mode,
        message || (this.mode === 'awake_command' ? 'Đang nghe lệnh...' : `Đang lắng nghe "${this.hotword}"...`),
      );
    }
  }

  private async syncCapacitorListeningState() {
    const bridge = getViLuongBridge();
    if (!this.desiredActive || this.pausedForTts) return;

    if (this.mode === 'waiting_wake') {
      await this.stopCapacitorSpeech(false);
      this.callbacks?.onMicLevel?.(0);
      this.emitState('waiting_wake', `Đang lắng nghe "${this.hotword}"...`);
      if (bridge) {
        try {
          const res = await bridge.startHotwordService();
          if (res?.ok === false && res?.reason === 'mic_denied') {
            this.desiredActive = false;
            this.emitState('permission_denied', 'Chưa có quyền Mic - Bấm để cấp quyền');
          }
        } catch {
          // ignore
        }
      }
      return;
    }

    // Awake foreground command capture via @capacitor-community/speech-recognition
    let pausedNativeHotword = false;
    if (bridge) {
      try {
        await bridge.pauseHotwordForSpeech();
        pausedNativeHotword = true;
      } catch {
        // ignore
      }
    }

    if (pausedNativeHotword) {
      await new Promise((r) => setTimeout(r, 70));
    }

    await this.startCapacitorSpeechCapture();
  }

  private async startCapacitorSpeechCapture() {
    if (!this.desiredActive || this.pausedForTts || this.mode !== 'awake_command') return;
    if (this.capListeningActive || this.isStarting) return;

    const SpeechRec = getCapacitorSpeech();
    this.isStarting = true;
    this.capLatestText = '';

    try {
      const avail = await SpeechRec.available();
      if (!avail?.available) {
        this.isStarting = false;
        this.emitState('permission_denied', 'Thiết bị chưa cài Google Speech Recognition (nghe giọng nói)');
        return;
      }

      await this.cleanupCapacitorListeners();

      this.capPartialHandle = await SpeechRec.addListener('partialResults', (data: { matches?: string[] }) => {
        if (!this.desiredActive || this.pausedForTts) return;
        const first = (data?.matches && data.matches[0] ? String(data.matches[0]) : '').trim();
        if (!first) return;
        const clean = cleanAndDedupeSegments([first]);
        if (!clean) return;
        this.capLatestText = clean;
        this.callbacks?.onInterimTranscript(clean);
        this.callbacks?.onMicLevel?.(0.55 + Math.random() * 0.4);
        if (this.mode === 'awake_command') {
          this.resetAwakeInactivityTimer();
        }
        this.scheduleSilenceCommit();
      });

      this.capStateHandle = await SpeechRec.addListener('listeningState', (data: { status?: 'started' | 'stopped' }) => {
        if (data?.status === 'started') {
          this.capListeningActive = true;
          this.isRunning = true;
          this.isStarting = false;
          this.emitState('awake_command', 'Đang nghe lệnh... Nói xong ngừng 2.5 giây');
          this.startCapacitorWavePulse();
        } else if (data?.status === 'stopped') {
          this.capListeningActive = false;
          this.isRunning = false;
          this.isStarting = false;
          this.stopCapacitorWavePulse();
          if (this.capLatestText.trim()) {
            this.commitCapacitorSpeech();
          } else if (this.desiredActive && !this.pausedForTts && this.mode === 'awake_command') {
            this.scheduleRestart(350);
          }
        }
      });

      await SpeechRec.start({
        language: 'vi-VN',
        maxResults: 3,
        partialResults: true,
        popup: false,
      });

      this.capListeningActive = true;
      this.isRunning = true;
      this.isStarting = false;
      this.emitState('awake_command', 'Đang nghe lệnh... Nói xong ngừng 2.5 giây');
      this.startCapacitorWavePulse();
    } catch (err: any) {
      this.isStarting = false;
      this.capListeningActive = false;
      this.isRunning = false;
      this.stopCapacitorWavePulse();
      const msg = String(err?.message || err || '');
      if (msg.toLowerCase().includes('permission')) {
        this.desiredActive = false;
        this.emitState('permission_denied', 'Chưa có quyền Mic - Bấm để cấp quyền');
      } else {
        this.emitState('awake_command', 'Đang khởi động lại Micro...');
        if (this.desiredActive && !this.pausedForTts) {
          this.scheduleRestart(700);
        }
      }
    }
  }

  private commitCapacitorSpeech() {
    if (this.silenceCommitTimer) {
      clearTimeout(this.silenceCommitTimer);
      this.silenceCommitTimer = null;
    }
    const committed = cleanAndDedupeSegments([this.capLatestText]);
    this.capLatestText = '';
    this.callbacks?.onInterimTranscript('');
    this.stopCapacitorSpeech(false).catch(() => {});

    if (!committed) {
      if (this.desiredActive && !this.pausedForTts && this.mode === 'awake_command') {
        this.scheduleRestart(250);
      }
      return;
    }

    if (this.diagnosticCapture) {
      const cb = this.diagnosticCapture;
      this.callbacks?.onCommittedSentence?.(committed);
      cb(committed, committed);
      return;
    }

    if (this.awakeTimeoutTimer) {
      clearTimeout(this.awakeTimeoutTimer);
      this.awakeTimeoutTimer = null;
    }

    const wakeCheck = this.matchWakePhrase(committed);
    if (wakeCheck.matched && !wakeCheck.remainder) {
      this.callbacks?.onCommittedSentence?.(committed);
      this.resetAwakeInactivityTimer();
      this.callbacks?.onWakeDetected('');
      return;
    }

    const commandToRun = wakeCheck.matched && wakeCheck.remainder ? wakeCheck.remainder : committed;
    this.callbacks?.onCommittedSentence?.(commandToRun);
    this.mode = 'waiting_wake';
    this.callbacks?.onCommandCaptured(commandToRun);

    if (this.desiredActive && !this.pausedForTts) {
      setTimeout(() => {
        if (this.desiredActive && !this.pausedForTts && this.mode === 'waiting_wake') {
          this.syncCapacitorListeningState().catch(() => {});
        }
      }, 350);
    }
  }

  private async cleanupCapacitorListeners() {
    if (this.capPartialHandle) {
      try {
        await this.capPartialHandle.remove();
      } catch {
        // ignore
      }
      this.capPartialHandle = null;
    }
    if (this.capStateHandle) {
      try {
        await this.capStateHandle.remove();
      } catch {
        // ignore
      }
      this.capStateHandle = null;
    }
  }

  private async stopCapacitorSpeech(stopServiceToo: boolean) {
    this.capListeningActive = false;
    this.isRunning = false;
    this.isStarting = false;
    this.stopCapacitorWavePulse();
    await this.cleanupCapacitorListeners();
    if (this.usesCapacitorSpeech()) {
      try {
        await getCapacitorSpeech().stop();
      } catch {
        // ignore
      }
      if (stopServiceToo) {
        try {
          await getViLuongBridge()?.stopHotwordService();
        } catch {
          // ignore
        }
      }
    }
  }

  private startCapacitorWavePulse() {
    this.stopCapacitorWavePulse();
    this.capRmsPulseTimer = setInterval(() => {
      if (!this.capListeningActive || this.pausedForTts || !this.desiredActive) {
        this.callbacks?.onMicLevel?.(0);
        return;
      }
      const baseline = this.capLatestText ? 0.45 : 0.2;
      this.callbacks?.onMicLevel?.(baseline + Math.random() * 0.4);
    }, 140);
  }

  private stopCapacitorWavePulse() {
    if (this.capRmsPulseTimer) {
      clearInterval(this.capRmsPulseTimer);
      this.capRmsPulseTimer = null;
    }
    this.callbacks?.onMicLevel?.(0);
  }

  private async startBrowserMeterIfNeeded() {
    if (this.usesCapacitorSpeech() || this.isLegacyAndroidBridge()) return;
    if (this.meterStream || typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) return;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (!this.desiredActive || this.pausedForTts) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      const ctx = new AudioCtx();
      const source = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 256;
      source.connect(analyser);

      this.meterStream = stream;
      this.meterCtx = ctx;

      const data = new Uint8Array(analyser.frequencyBinCount);
      const tick = () => {
        if (!this.meterCtx || !this.desiredActive || this.pausedForTts) {
          this.callbacks?.onMicLevel?.(0);
          return;
        }
        analyser.getByteFrequencyData(data);
        let sum = 0;
        for (let i = 0; i < data.length; i++) sum += data[i];
        const avg = sum / data.length / 255;
        this.callbacks?.onMicLevel?.(Math.min(1, avg * 2.6));
        this.meterRaf = requestAnimationFrame(tick);
      };
      this.meterRaf = requestAnimationFrame(tick);
    } catch {
      // meter is progressive enhancement
    }
  }

  private stopMicLevelMonitor() {
    this.stopCapacitorWavePulse();
    if (this.meterRaf !== null) {
      cancelAnimationFrame(this.meterRaf);
      this.meterRaf = null;
    }
    if (this.meterStream) {
      this.meterStream.getTracks().forEach((t) => {
        try {
          t.stop();
        } catch {
          // ignore
        }
      });
      this.meterStream = null;
    }
    if (this.meterCtx) {
      try {
        this.meterCtx.close();
      } catch {
        // ignore
      }
      this.meterCtx = null;
    }
    this.callbacks?.onMicLevel?.(0);
  }

  private resetSpeechBuffer() {
    this.finalSegments.clear();
    this.latestSingleInterim = '';
    this.capLatestText = '';
    if (this.silenceCommitTimer) {
      clearTimeout(this.silenceCommitTimer);
      this.silenceCommitTimer = null;
    }
    this.callbacks?.onInterimTranscript('');
  }

  private buildOrderedFinalSegments(): string[] {
    return Array.from(this.finalSegments.entries())
      .sort((a, b) => a[0] - b[0])
      .map(([, v]) => v);
  }

  private scheduleSilenceCommit() {
    if (this.silenceCommitTimer) {
      clearTimeout(this.silenceCommitTimer);
    }
    this.silenceCommitTimer = setTimeout(() => {
      this.silenceCommitTimer = null;
      if (this.usesCapacitorSpeech()) {
        this.commitCapacitorSpeech();
      } else {
        this.commitBufferedSpeech();
      }
    }, SILENCE_COMMIT_MS);
  }

  private commitBufferedSpeech() {
    const orderedFinals = this.buildOrderedFinalSegments();
    const rawJoined = orderedFinals.join(' ').trim() || this.latestSingleInterim.trim();
    const cleanSentence = orderedFinals.length > 0
      ? cleanAndDedupeSegments(orderedFinals)
      : cleanAndDedupeSegments([this.latestSingleInterim]);

    this.resetSpeechBuffer();
    this.destroyRecognitionInstance();

    if (!cleanSentence) {
      if (this.desiredActive && !this.pausedForTts) {
        this.scheduleRestart(180);
      }
      return;
    }

    if (this.diagnosticCapture) {
      const cb = this.diagnosticCapture;
      this.callbacks?.onCommittedSentence?.(cleanSentence);
      cb(rawJoined, cleanSentence);
      if (this.desiredActive && !this.pausedForTts) {
        this.scheduleRestart(200);
      }
      return;
    }

    if (this.mode === 'waiting_wake') {
      const wakeInfo = this.matchWakePhrase(cleanSentence);
      if (wakeInfo.matched) {
        this.callbacks?.onCommittedSentence?.(cleanSentence);
        if (wakeInfo.remainder) {
          this.mode = 'waiting_wake';
          this.callbacks?.onWakeDetected(wakeInfo.remainder);
          if (this.desiredActive && !this.pausedForTts) {
            this.scheduleRestart(350);
          }
        } else {
          this.mode = 'awake_command';
          this.resetAwakeInactivityTimer();
          this.callbacks?.onWakeDetected('');
          if (this.desiredActive && !this.pausedForTts) {
            this.scheduleRestart(240);
          }
        }
      } else {
        this.emitState('waiting_wake', `Đang lắng nghe "${this.hotword}"...`);
        if (this.desiredActive && !this.pausedForTts) {
          this.scheduleRestart(600);
        }
      }
      return;
    }

    if (this.awakeTimeoutTimer) clearTimeout(this.awakeTimeoutTimer);
    const wakeCheck = this.matchWakePhrase(cleanSentence);
    if (wakeCheck.matched && !wakeCheck.remainder) {
      this.callbacks?.onCommittedSentence?.(cleanSentence);
      this.resetAwakeInactivityTimer();
      this.callbacks?.onWakeDetected('');
      if (this.desiredActive && !this.pausedForTts) {
        this.scheduleRestart(220);
      }
      return;
    }

    const commandToRun = wakeCheck.matched && wakeCheck.remainder ? wakeCheck.remainder : cleanSentence;
    this.callbacks?.onCommittedSentence?.(commandToRun);
    this.mode = 'waiting_wake';
    this.callbacks?.onCommandCaptured(commandToRun);

    if (this.desiredActive && !this.pausedForTts) {
      this.scheduleRestart(350);
    }
  }

  private resetAwakeInactivityTimer() {
    if (this.awakeTimeoutTimer) clearTimeout(this.awakeTimeoutTimer);
    this.awakeTimeoutTimer = setTimeout(() => {
      if (this.desiredActive && this.mode === 'awake_command' && !this.pausedForTts) {
        if (this.usesCapacitorSpeech()) {
          if (this.capLatestText.trim()) {
            this.commitCapacitorSpeech();
            return;
          }
          this.mode = 'waiting_wake';
          this.callbacks?.onAwakeTimeout?.();
          this.syncCapacitorListeningState().catch(() => {});
          return;
        }

        const finals = this.buildOrderedFinalSegments();
        if (finals.length > 0 || this.latestSingleInterim.trim()) {
          this.commitBufferedSpeech();
          return;
        }
        this.mode = 'waiting_wake';
        this.callbacks?.onAwakeTimeout?.();
        this.emitState('waiting_wake', `Đang lắng nghe "${this.hotword}"...`);
      }
    }, AWAKE_COMMAND_WINDOW_MS);
  }

  private clearTimers() {
    if (this.restartTimer) {
      clearTimeout(this.restartTimer);
      this.restartTimer = null;
    }
    if (this.awakeTimeoutTimer) {
      clearTimeout(this.awakeTimeoutTimer);
      this.awakeTimeoutTimer = null;
    }
    if (this.ttsResumeSafetyTimer) {
      clearTimeout(this.ttsResumeSafetyTimer);
      this.ttsResumeSafetyTimer = null;
    }
    if (this.silenceCommitTimer) {
      clearTimeout(this.silenceCommitTimer);
      this.silenceCommitTimer = null;
    }
  }

  private destroyRecognitionInstance() {
    if (this.recognition) {
      const old = this.recognition;
      this.recognition = null;
      old.onstart = null;
      old.onresult = null;
      old.onerror = null;
      old.onend = null;
      try {
        old.abort();
      } catch {
        // ignore
      }
    }
    this.isRunning = false;
    this.isStarting = false;
  }

  private scheduleRestart(delayMs: number) {
    if (!this.desiredActive || this.pausedForTts) return;
    if (this.restartTimer) clearTimeout(this.restartTimer);
    this.restartTimer = setTimeout(() => {
      this.restartTimer = null;
      if (!this.desiredActive || this.pausedForTts) return;
      if (this.usesCapacitorSpeech()) {
        this.syncCapacitorListeningState().catch(() => {});
      } else {
        this.ensureSingleRecognitionStarted();
      }
    }, delayMs);
  }

  private ensureSingleRecognitionStarted() {
    if (typeof window === 'undefined') return;
    if (this.isRunning || this.isStarting || this.pausedForTts || !this.desiredActive) {
      return;
    }

    const SpeechRec = window.webkitSpeechRecognition || window.SpeechRecognition;
    if (!SpeechRec) {
      this.desiredActive = false;
      this.stopMicLevelMonitor();
      this.emitState(
        'permission_denied',
        'Trình duyệt này chưa hỗ trợ Web Speech Recognition (hãy dùng Chrome / Edge hoặc APK).',
      );
      return;
    }

    this.destroyRecognitionInstance();
    this.finalSegments.clear();
    this.latestSingleInterim = '';
    this.isStarting = true;

    try {
      const rec = new SpeechRec();
      rec.lang = 'vi-VN';
      rec.continuous = true;
      rec.interimResults = true;
      rec.maxAlternatives = 1;
      this.recognition = rec;

      rec.onstart = () => {
        if (this.recognition !== rec) return;
        this.isStarting = false;
        this.isRunning = true;
        this.emitState(
          this.mode,
          this.mode === 'awake_command'
            ? 'Đang nghe lệnh... Nói xong ngừng 2.5 giây'
            : `Đang lắng nghe "${this.hotword}"...`,
        );
      };

      rec.onresult = (event: any) => {
        if (this.recognition !== rec) return;

        let currentInterimTail = '';
        let gotAnySpeech = false;

        for (let i = event.resultIndex; i < event.results.length; i++) {
          const transcript = String(event.results[i][0]?.transcript || '').trim();
          if (!transcript) continue;
          gotAnySpeech = true;

          if (event.results[i].isFinal) {
            this.finalSegments.set(i, transcript);
          } else {
            currentInterimTail = transcript;
          }
        }

        if (!gotAnySpeech) return;

        this.latestSingleInterim = currentInterimTail;

        const finals = this.buildOrderedFinalSegments();
        const displayPreview =
          finals.length > 0 ? cleanAndDedupeSegments(finals) : currentInterimTail;

        if (displayPreview) {
          this.callbacks?.onInterimTranscript(displayPreview);
          if (this.mode === 'awake_command') {
            this.resetAwakeInactivityTimer();
          }
          this.scheduleSilenceCommit();
        }
      };

      rec.onerror = (event: any) => {
        if (this.recognition !== rec) return;
        this.isStarting = false;
        this.isRunning = false;
        const err = String(event?.error || 'unknown');

        if (err === 'not-allowed' || err === 'service-not-allowed') {
          this.desiredActive = false;
          this.resetSpeechBuffer();
          this.destroyRecognitionInstance();
          this.stopMicLevelMonitor();
          this.callbacks?.onPermissionStatus?.('permanently_denied');
          this.emitState(
            'permission_denied',
            'Chưa có quyền Mic - Bấm để cấp quyền',
          );
          return;
        }

        if (this.pausedForTts || !this.desiredActive) return;

        if (err === 'no-speech' || err === 'aborted') {
          this.scheduleRestart(this.mode === 'waiting_wake' ? 1400 : 350);
          return;
        }

        this.emitState(this.mode, `Micro tạm gián đoạn (${err}), đang thử nghe lại...`);
        this.scheduleRestart(1200);
      };

      rec.onend = () => {
        if (this.recognition !== rec) return;
        this.isStarting = false;
        this.isRunning = false;

        if (!this.desiredActive) {
          this.stopMicLevelMonitor();
          this.emitState('off', 'Micro đang tắt.');
          return;
        }

        if (this.pausedForTts) return;

        const finals = this.buildOrderedFinalSegments();
        if (finals.length > 0) {
          this.commitBufferedSpeech();
          return;
        }

        this.scheduleRestart(this.mode === 'waiting_wake' ? 1400 : 300);
      };

      rec.start();
    } catch (e) {
      this.isStarting = false;
      this.isRunning = false;
      this.emitState('off', `Không thể bật Micro: ${String(e)}`);
      if (this.desiredActive) {
        this.scheduleRestart(900);
      }
    }
  }

  private matchWakePhrase(rawText: string): { matched: boolean; remainder: string } {
    const normalizedText = rawText
      .toLowerCase()
      .replace(/[.,!?;:]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    const custom = this.hotword
      .toLowerCase()
      .replace(/[.,!?;:]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    const variants = Array.from(
      new Set([
        custom,
        custom.replace('lý', 'lí'),
        'ok trợ lý',
        'ok trợ lí',
        'okay trợ lý',
        'okay trợ lí',
        'ô kê trợ lý',
        'ô kê trợ lí',
        'hey vĩ lương',
      ]),
    ).filter(Boolean);

    for (const v of variants) {
      const idx = normalizedText.indexOf(v);
      if (idx !== -1) {
        const after = normalizedText.slice(idx + v.length).replace(/^[,\s.!?]+/, '').trim();
        return { matched: true, remainder: after };
      }
    }

    // Accent-insensitive fallback match (handles "ok tro ly" from ASR)
    const plainText = stripVietnameseDiacritics(normalizedText);
    const plainVariants = Array.from(
      new Set([
        stripVietnameseDiacritics(custom),
        'ok tro ly',
        'ok tro li',
        'okay tro ly',
        'o ke tro ly',
        'hey vi luong',
        'hey vy luong',
      ]),
    ).filter(Boolean);

    for (const pv of plainVariants) {
      const idx = plainText.indexOf(pv);
      if (idx !== -1) {
        const afterPlain = plainText.slice(idx + pv.length).trim();
        // Recover original accented tail by word count
        const prefixWords = plainText.slice(0, idx + pv.length).trim().split(/\s+/).filter(Boolean).length;
        const origWords = normalizedText.split(/\s+/).filter(Boolean);
        const origAfter = afterPlain ? origWords.slice(prefixWords).join(' ').trim() : '';
        return { matched: true, remainder: origAfter };
      }
    }

    return { matched: false, remainder: '' };
  }

  private emitState(state: VoiceListenState, text: string) {
    this.callbacks?.onStateChange(state, text);
  }
}

export const voiceWakeManager = new VoiceWakeManager();
