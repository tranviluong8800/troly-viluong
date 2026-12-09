import { sendNativeBridgeAction } from './speechNormalizer';

export type VoiceListenState = 'off' | 'waiting_wake' | 'awake_command' | 'paused_tts' | 'permission_denied';

export interface VoiceWakeCallbacks {
  onStateChange: (state: VoiceListenState, statusText: string) => void;
  onInterimTranscript: (text: string) => void;
  onCommittedSentence?: (text: string) => void;
  onWakeDetected: (inlineCommand: string) => void;
  onCommandCaptured: (command: string) => void;
}

const SILENCE_COMMIT_MS = 2500;

export function hasRepeatedWordsBug(text: string): boolean {
  const words = text.trim().toLowerCase().split(/\s+/).filter(Boolean);
  for (let i = 1; i < words.length; i++) {
    if (words[i] === words[i - 1]) return true;
  }
  return false;
}

function cleanAndDedupeSegments(segments: string[]): string {
  let mergedWords: string[] = [];

  for (const seg of segments) {
    const words = seg.trim().split(/\s+/).filter(Boolean);
    if (words.length === 0) continue;

    // Trim suffix-prefix overlap between adjacent final results (Chrome Android continuous bug)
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
      // Collapse accidental immediate duplicate word stutter (e.g. "thời thời" -> "thời")
      if (mergedWords.length > 0 && mergedWords[mergedWords.length - 1].toLowerCase() === w.toLowerCase()) {
        continue;
      }
      mergedWords.push(w);
    }
  }

  // Collapse repeated 2-word / 3-word consecutive phrase loops (e.g. "thời tiết thời tiết")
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

  // Final-only segment storage keyed by result index (NEVER accumulates interimResults!)
  private finalSegments = new Map<number, string>();
  private latestSingleInterim = '';
  private silenceCommitTimer: ReturnType<typeof setTimeout> | null = null;

  private restartTimer: ReturnType<typeof setTimeout> | null = null;
  private awakeTimeoutTimer: ReturnType<typeof setTimeout> | null = null;
  private ttsResumeSafetyTimer: ReturnType<typeof setTimeout> | null = null;
  private callbacks: VoiceWakeCallbacks | null = null;

  // Optional one-shot listener for Self-Test Steps 1 & 2
  private diagnosticCapture: ((rawCombined: string, cleanCommitted: string) => void) | null = null;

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
    return this.isRunning || this.isStarting;
  }

  public getCurrentMode(): 'waiting_wake' | 'awake_command' {
    return this.mode;
  }

  public setDiagnosticListener(fn: ((rawCombined: string, cleanCommitted: string) => void) | null) {
    this.diagnosticCapture = fn;
  }

  public startAlwaysListening(initialMode: 'waiting_wake' | 'awake_command' = 'waiting_wake') {
    this.desiredActive = true;
    this.pausedForTts = false;
    this.mode = initialMode;
    this.resetSpeechBuffer();

    if (initialMode === 'awake_command') {
      this.resetAwakeInactivityTimer();
    }

    if (sendNativeBridgeAction('startListening')) {
      this.emitState(
        initialMode,
        initialMode === 'awake_command'
          ? 'Dạ em nghe — Hãy nói hết câu (chốt sau 2.5 giây ngừng)...'
          : `Đang lắng nghe và ghi nhớ, đợi lệnh ("${this.hotword}")...`,
      );
      return;
    }

    this.ensureSingleRecognitionStarted();
  }

  public triggerAwakeFromTap() {
    this.desiredActive = true;
    this.pausedForTts = false;
    this.mode = 'awake_command';
    this.resetSpeechBuffer();
    this.resetAwakeInactivityTimer();
    if (!this.isRunning && !this.isStarting) {
      this.ensureSingleRecognitionStarted();
    } else {
      this.emitState('awake_command', 'Dạ em nghe — Hãy nói hết câu, em chốt ngay sau 2.5 giây...');
    }
  }

  public stopAll() {
    this.desiredActive = false;
    this.pausedForTts = false;
    this.mode = 'waiting_wake';
    this.diagnosticCapture = null;
    this.resetSpeechBuffer();
    this.clearTimers();
    sendNativeBridgeAction('stopListening');
    this.destroyRecognitionInstance();
    this.emitState('off', 'Micro đang tắt. Bấm "Thử OK Trợ lý" hoặc chạm quả cầu để bật.');
  }

  public pauseForTts(estimatedMs = 9500) {
    if (!this.desiredActive) return;
    this.pausedForTts = true;
    this.resetSpeechBuffer();
    if (this.ttsResumeSafetyTimer) clearTimeout(this.ttsResumeSafetyTimer);
    this.destroyRecognitionInstance();
    this.emitState('paused_tts', 'Đang nói... Sau khi nói xong sẽ tự nghe câu mới');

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
    this.emitState(
      this.mode,
      this.mode === 'awake_command'
        ? 'Dạ em nghe — Hãy nói câu lệnh tiếp theo...'
        : `Đang lắng nghe và ghi nhớ, đợi lệnh ("${this.hotword}")...`,
    );
    this.scheduleRestart(220);
  }

  private resetSpeechBuffer() {
    this.finalSegments.clear();
    this.latestSingleInterim = '';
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
      this.commitBufferedSpeech();
    }, SILENCE_COMMIT_MS);
  }

  private commitBufferedSpeech() {
    const orderedFinals = this.buildOrderedFinalSegments();
    const rawJoined = orderedFinals.join(' ').trim() || this.latestSingleInterim.trim();
    const cleanSentence = orderedFinals.length > 0
      ? cleanAndDedupeSegments(orderedFinals)
      : cleanAndDedupeSegments([this.latestSingleInterim]);

    // Immediately wipe old sentence buffer & clear "Đang nghe" line BEFORE processing!
    this.resetSpeechBuffer();

    // Destroy old SpeechRecognition instance so Chrome clears event.results completely for the next turn
    this.destroyRecognitionInstance();

    if (!cleanSentence) {
      if (this.desiredActive && !this.pausedForTts) {
        this.scheduleRestart(180);
      }
      return;
    }

    // Route to diagnostic listener if active (Self-Test Steps 1 & 2)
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
      const wakeInfo = this.matchWakePhrase(cleanSentence.toLowerCase());
      if (wakeInfo.matched) {
        this.callbacks?.onCommittedSentence?.(cleanSentence);
        if (wakeInfo.remainder) {
          // User spoke hotword + full command in one sentence (e.g. "OK trợ lý, mở bài Không Môn Đăng Hộ Đối")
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
        // Background noise or speech without hotword -> stay quiet in waiting_wake
        this.emitState('waiting_wake', `Đang lắng nghe và ghi nhớ, đợi lệnh ("${this.hotword}")...`);
        if (this.desiredActive && !this.pausedForTts) {
          this.scheduleRestart(600);
        }
      }
      return;
    }

    // Awake mode -> commit exact 1 sentence, show "Anh vừa nói: ...", process & reply immediately
    if (this.awakeTimeoutTimer) clearTimeout(this.awakeTimeoutTimer);
    const wakeCheck = this.matchWakePhrase(cleanSentence.toLowerCase());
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

    // Ensure fresh listener resumes even if command didn't invoke TTS (e.g. direct music playback)
    if (this.desiredActive && !this.pausedForTts) {
      this.scheduleRestart(350);
    }
  }

  private resetAwakeInactivityTimer() {
    if (this.awakeTimeoutTimer) clearTimeout(this.awakeTimeoutTimer);
    this.awakeTimeoutTimer = setTimeout(() => {
      if (this.desiredActive && this.mode === 'awake_command' && !this.pausedForTts) {
        const finals = this.buildOrderedFinalSegments();
        if (finals.length > 0 || this.latestSingleInterim.trim()) {
          this.commitBufferedSpeech();
          return;
        }
        this.mode = 'waiting_wake';
        this.emitState('waiting_wake', `Đang lắng nghe và ghi nhớ, đợi lệnh ("${this.hotword}")...`);
      }
    }, 25000);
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
      if (this.desiredActive && !this.pausedForTts) {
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
      this.emitState(
        'permission_denied',
        'Trình duyệt này chưa hỗ trợ webkitSpeechRecognition (hãy dùng Chrome / Edge hoặc APK).',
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
            ? 'Dạ em nghe — Nói xong ngừng 2.5 giây để em trả lời ngay...'
            : `Đang lắng nghe và ghi nhớ, đợi lệnh ("${this.hotword}")...`,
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
            // ONLY store final results once per index — NEVER accumulate interimResults!
            this.finalSegments.set(i, transcript);
          } else {
            // Replace only (never +=) so interim words never loop or repeat
            currentInterimTail = transcript;
          }
        }

        if (!gotAnySpeech) return;

        this.latestSingleInterim = currentInterimTail;

        // Show clean deduplicated final text (or latest single interim preview if final hasn't fired yet)
        const finals = this.buildOrderedFinalSegments();
        const displayPreview =
          finals.length > 0 ? cleanAndDedupeSegments(finals) : currentInterimTail;

        if (displayPreview) {
          this.callbacks?.onInterimTranscript(displayPreview);
          if (this.mode === 'awake_command') {
            this.resetAwakeInactivityTimer();
          }
          // Commit after 2.5 seconds of silence!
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
          this.emitState(
            'permission_denied',
            'Micro chưa được cấp quyền (not-allowed). Bấm ổ khóa thanh địa chỉ -> Cho phép Micro, rồi bấm lại.',
          );
          return;
        }

        if (this.pausedForTts || !this.desiredActive) return;

        if (err === 'no-speech' || err === 'aborted') {
          this.scheduleRestart(this.mode === 'waiting_wake' ? 1400 : 350);
          return;
        }

        this.emitState(this.mode, `Micro tạm gián đoạn (${err}), tự nghe lại ngay...`);
        this.scheduleRestart(1200);
      };

      rec.onend = () => {
        if (this.recognition !== rec) return;
        this.isStarting = false;
        this.isRunning = false;

        if (!this.desiredActive) {
          this.emitState('off', 'Micro đang tắt.');
          return;
        }

        if (this.pausedForTts) return;

        // If browser ended naturally after user finished speaking, commit final segments cleanly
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
      this.emitState('off', `Không thể bật webkitSpeechRecognition: ${String(e)}`);
      if (this.desiredActive) {
        this.scheduleRestart(900);
      }
    }
  }

  private matchWakePhrase(lowerText: string): { matched: boolean; remainder: string } {
    const normalizedText = lowerText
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
      ]),
    ).filter(Boolean);

    for (const v of variants) {
      const idx = normalizedText.indexOf(v);
      if (idx !== -1) {
        const after = normalizedText.slice(idx + v.length).replace(/^[,\s.!?]+/, '').trim();
        return { matched: true, remainder: after };
      }
    }
    return { matched: false, remainder: '' };
  }

  private emitState(state: VoiceListenState, text: string) {
    this.callbacks?.onStateChange(state, text);
  }
}

export const voiceWakeManager = new VoiceWakeManager();
