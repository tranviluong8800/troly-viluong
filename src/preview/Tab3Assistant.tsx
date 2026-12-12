import React, { useEffect, useRef, useState } from 'react';
import {
  CheckCircle2,
  Loader2,
  Mic,
  MicOff,
  Music,
  Pause,
  Play,
  SearchCheck,
  Send,
  SkipForward,
  Volume2,
  VolumeX,
  Wifi,
  WifiOff,
  X,
  XCircle,
} from 'lucide-react';
import { GlassTheme } from './types';
import { GlassCard, Icon3D, Toggle3D } from './LiquidBubble3D';
import { VoiceListenState } from './voiceWakeManager';
import { replayBlockedSpeech, ttsBus, TtsSnapshot } from './speechNormalizer';
import { formatMmSs, MusicPlaybackTelemetry } from './Tab4Web';
import { MicPermissionState } from './nativeBridge';

export interface ChatBubble {
  id: string;
  isUser: boolean;
  text: string;
  source: string;
}

export type SelfTestStepStatus = 'idle' | 'running' | 'pass' | 'fail';

export interface SelfTestState {
  visible: boolean;
  isRunning: boolean;
  promptHint: string;
  canSkipStep: boolean;
  step1: { status: SelfTestStepStatus; text: string };
  step2: { status: SelfTestStepStatus; text: string };
  step3: { status: SelfTestStepStatus; text: string };
  step4: { status: SelfTestStepStatus; text: string };
}

export function Tab3Assistant({
  theme,
  voiceState,
  alwaysListenEnabled,
  onToggleAlwaysListen,
  micPermissionState,
  micLevel,
  isAiThinking,
  ttsMuted,
  onToggleTtsMuted,
  hotword,
  interimTranscript,
  lastCommittedSpeech,
  networkToast,
  messages,
  onSendCommand,
  musicTelemetry,
  hasActiveMedia,
  musicDuckStatus,
  onToggleMusicPlayPause,
  selfTest,
  onStartSelfTest,
  onSkipSelfTestStep,
  onCloseSelfTest,
  isKeyboardOpen,
}: {
  theme: GlassTheme;
  voiceState: VoiceListenState;
  alwaysListenEnabled: boolean;
  onToggleAlwaysListen: (enabled: boolean) => void;
  micPermissionState: MicPermissionState;
  micLevel: number;
  isAiThinking: boolean;
  ttsMuted: boolean;
  onToggleTtsMuted: (muted: boolean) => void;
  hotword: string;
  interimTranscript: string;
  lastCommittedSpeech: string;
  networkToast: { message: string; online: boolean } | null;
  messages: ChatBubble[];
  onSendCommand: (cmd: string) => void;
  musicTelemetry: MusicPlaybackTelemetry;
  hasActiveMedia: boolean;
  musicDuckStatus: string;
  onToggleMusicPlayPause: () => void;
  selfTest: SelfTestState;
  onStartSelfTest: () => void;
  onSkipSelfTestStep: () => void;
  onCloseSelfTest: () => void;
  isKeyboardOpen: boolean;
}) {
  const [input, setInput] = useState('');
  const [ttsSnapshot, setTtsSnapshot] = useState<TtsSnapshot>(() => ttsBus.getSnapshot());
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    return ttsBus.subscribe(setTtsSnapshot);
  }, []);

  const quickCommands = [
    'OK trợ lý',
    'Mở Zalo',
    'Bật đèn pin',
    'Hướng dẫn đến Bến Thành',
    'Mở bài hát Anh Nhớ Em',
    'Dừng nhạc',
    'Hôm nay thời tiết thế nào',
  ];

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!input.trim()) return;
    onSendCommand(input.trim());
    setInput('');
  };

  const micGranted = micPermissionState === 'granted';
  const effectiveSwitchOn = micGranted && alwaysListenEnabled && voiceState !== 'permission_denied';
  const isActivelyCapturing =
    micGranted && (voiceState === 'awake_command' || voiceState === 'waiting_wake');

  const switchRowText = !micGranted || voiceState === 'permission_denied'
    ? `Micro đang tắt (${hotword})`
    : !effectiveSwitchOn
      ? `Micro đang tắt (${hotword})`
      : voiceState === 'awake_command'
        ? 'Đang nghe lệnh... (ngừng 2.5s để trả lời)'
        : `Đang lắng nghe "${hotword}"...`;

  const waveBars = [0.42, 0.72, 0.96, 0.65, 1.0, 0.76, 0.48];

  const renderStepBadge = (st: SelfTestStepStatus) => {
    if (st === 'running') return <Loader2 className="w-4 h-4 animate-spin text-amber-300 shrink-0" />;
    if (st === 'pass') return <CheckCircle2 className="w-4 h-4 text-emerald-300 shrink-0" />;
    if (st === 'fail') return <XCircle className="w-4 h-4 text-rose-300 shrink-0" />;
    return <span className="w-3.5 h-3.5 rounded-full border border-white/40 inline-block shrink-0" />;
  };

  return (
    <div className="h-full flex flex-col overflow-hidden">
      {/* Upper Scrollable Area */}
      <div className="flex-1 min-h-0 overflow-y-auto px-3.5 pt-2 pb-2 space-y-2.5">
        {/* 3-second Translucent Liquid Glass Network Toast */}
        {networkToast && (
          <div className="pointer-events-none sticky top-1 z-30 flex justify-center">
            <div
              className={`lg-glass rounded-full px-3.5 py-1.5 text-xs font-bold inline-flex items-center gap-2 shadow-xl backdrop-blur-xl transition-all duration-300 ${
                networkToast.online
                  ? 'bg-emerald-500/35 border-emerald-200/70 text-white'
                  : 'bg-amber-500/45 border-amber-200/75 text-white'
              }`}
            >
              {networkToast.online ? <Wifi className="w-3.5 h-3.5" /> : <WifiOff className="w-3.5 h-3.5" />}
              <span>{networkToast.message}</span>
            </div>
          </div>
        )}

        {/* Top Self-Test Button */}
        <div className="flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={onStartSelfTest}
            disabled={selfTest.isRunning}
            className="lg-btn-3d w-full rounded-2xl px-4 py-2.5 text-xs font-extrabold text-white bg-gradient-to-r from-indigo-500 via-sky-500 to-emerald-500 inline-flex items-center justify-center gap-2 cursor-pointer disabled:opacity-70"
          >
            <SearchCheck className="w-4 h-4" />
            {selfTest.isRunning ? 'Đang tự kiểm tra trợ lý (4 bước)...' : '🔍 Tự kiểm tra trợ lý'}
          </button>
        </div>

        {/* 4-Step Real Self-Test Results Card */}
        {selfTest.visible && (
          <GlassCard theme={theme} className="p-3 space-y-2 border-sky-300/60">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-xs font-extrabold">Kết quả tự kiểm tra 4 bước</h3>
              {selfTest.isRunning && selfTest.canSkipStep ? (
                <button
                  type="button"
                  onClick={onSkipSelfTestStep}
                  className="rounded-lg px-2 py-1 text-[10px] font-bold bg-white/20 hover:bg-white/30 inline-flex items-center gap-1 cursor-pointer"
                >
                  <SkipForward className="w-3 h-3" />
                  Chuyển bước tiếp
                </button>
              ) : !selfTest.isRunning ? (
                <button
                  type="button"
                  onClick={onCloseSelfTest}
                  aria-label="Đóng kết quả tự kiểm tra"
                  className="w-6 h-6 rounded-full bg-white/15 hover:bg-white/25 inline-flex items-center justify-center cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              ) : null}
            </div>

            {selfTest.promptHint && (
              <div className="rounded-xl px-2.5 py-1.5 text-[11px] font-bold bg-amber-500/25 border border-amber-300/40 text-amber-100">
                {selfTest.promptHint}
              </div>
            )}

            <div className="space-y-1.5 text-xs">
              <div className="flex items-center gap-2 rounded-xl px-2.5 py-1.5 bg-black/25">
                {renderStepBadge(selfTest.step1.status)}
                <span className="font-semibold">{selfTest.step1.text}</span>
              </div>
              <div className="flex items-center gap-2 rounded-xl px-2.5 py-1.5 bg-black/25">
                {renderStepBadge(selfTest.step2.status)}
                <span className="font-semibold">{selfTest.step2.text}</span>
              </div>
              <div className="flex items-center gap-2 rounded-xl px-2.5 py-1.5 bg-black/25">
                {renderStepBadge(selfTest.step3.status)}
                <span className="font-semibold">{selfTest.step3.text}</span>
              </div>
              <div className="flex items-center gap-2 rounded-xl px-2.5 py-1.5 bg-black/25">
                {renderStepBadge(selfTest.step4.status)}
                <span className="font-semibold">{selfTest.step4.text}</span>
              </div>
            </div>
          </GlassCard>
        )}

        {/* Dual-Stream Now Playing Bar */}
        {hasActiveMedia && (
          <GlassCard theme={theme} className="p-2.5 flex items-center justify-between gap-2 border-emerald-300/50">
            <div className="flex items-center gap-2 min-w-0">
              <Icon3D size={30} gradient="linear-gradient(135deg, #10b981, #059669)">
                <Music className="w-3.5 h-3.5" />
              </Icon3D>
              <div className="min-w-0">
                <div className="text-[11px] font-bold text-emerald-200 truncate">
                  {musicTelemetry.isPlaying && !musicTelemetry.userPaused
                    ? `Đang phát: ${musicTelemetry.title}`
                    : `⏸ Đã dừng nhạc: ${musicTelemetry.title} - ở ${formatMmSs(musicTelemetry.currentTime)}`}
                </div>
                <div className="text-[10px] font-mono opacity-90">
                  {formatMmSs(musicTelemetry.currentTime)} / {formatMmSs(musicTelemetry.duration)} · YouTube
                </div>
              </div>
            </div>
            <button
              type="button"
              onClick={onToggleMusicPlayPause}
              className={`lg-btn-3d rounded-xl px-2.5 py-1.5 text-[11px] font-bold text-white inline-flex items-center gap-1 cursor-pointer shrink-0 ${
                musicTelemetry.isPlaying && !musicTelemetry.userPaused
                  ? 'bg-gradient-to-br from-amber-500 to-orange-600'
                  : 'bg-gradient-to-br from-emerald-500 to-green-700'
              }`}
            >
              {musicTelemetry.isPlaying && !musicTelemetry.userPaused ? (
                <>
                  <Pause className="w-3 h-3" />
                  Dừng nhạc
                </>
              ) : (
                <>
                  <Play className="w-3 h-3" />
                  Phát tiếp
                </>
              )}
            </button>
          </GlassCard>
        )}

        {musicDuckStatus && (
          <div className="rounded-2xl px-3.5 py-2 text-xs font-bold text-center bg-sky-950/75 border border-sky-300/45 text-sky-100 shadow-lg">
            {musicDuckStatus}
          </div>
        )}

        {/* Always-Listening Voice Assistant Switch (No stuck error boxes) */}
        <GlassCard theme={theme} className="p-3 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              {isActivelyCapturing ? (
                <span className="relative flex h-3 w-3 shrink-0">
                  <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-rose-400 opacity-85" />
                  <span className="relative inline-flex rounded-full h-3 w-3 bg-rose-500" />
                </span>
              ) : micGranted ? (
                <Mic className="w-4 h-4 shrink-0 text-sky-300" />
              ) : (
                <MicOff className="w-4 h-4 shrink-0 text-slate-300" />
              )}
              <span className="text-xs font-bold leading-snug truncate">{switchRowText}</span>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => onToggleTtsMuted(!ttsMuted)}
                className={`inline-flex items-center justify-center w-8 h-8 rounded-full border cursor-pointer transition-colors ${
                  ttsMuted
                    ? 'bg-slate-800/85 border-slate-400/40 text-slate-300'
                    : 'bg-black/30 border-white/25 text-sky-200 hover:bg-white/15'
                }`}
                title={ttsMuted ? 'Bấm để bật loa đọc TTS' : 'Bấm để tắt tiếng đọc TTS'}
              >
                {ttsMuted ? <VolumeX className="w-3.5 h-3.5 text-rose-300" /> : <Volume2 className="w-3.5 h-3.5" />}
              </button>
              <Toggle3D
                checked={effectiveSwitchOn}
                onChange={onToggleAlwaysListen}
                accentGradient={theme.accentGradient}
              />
            </div>
          </div>

          {isActivelyCapturing && (
            <div className="flex items-center justify-between gap-2 pt-0.5">
              <div className="flex items-center gap-1 h-5 px-2.5 py-0.5 rounded-full bg-black/30 border border-rose-400/35">
                {waveBars.map((scale, idx) => {
                  const dynamic =
                    voiceState === 'awake_command'
                      ? Math.max(22, Math.min(100, Math.round((0.18 + micLevel * scale) * 100)))
                      : Math.max(18, Math.min(60, Math.round((0.12 + micLevel * scale * 0.5) * 100)));
                  return (
                    <span
                      key={idx}
                      style={{ height: `${dynamic}%` }}
                      className={`w-1 rounded-full transition-all duration-100 ${
                        voiceState === 'awake_command' ? 'bg-rose-400' : 'bg-sky-300/80'
                      }`}
                    />
                  );
                })}
              </div>
              {isAiThinking && (
                <span className="inline-flex items-center gap-1 text-[11px] font-bold text-sky-200">
                  <Loader2 className="w-3 h-3 animate-spin" />
                  Đang nghĩ...
                </span>
              )}
            </div>
          )}
        </GlassCard>

        {!ttsMuted && ttsSnapshot.state === 'blocked' && ttsSnapshot.pendingSpeech && (
          <div className="flex justify-center">
            <button
              type="button"
              onClick={() => replayBlockedSpeech()}
              className="lg-btn-3d rounded-2xl px-4 py-1.5 text-xs font-bold text-white bg-gradient-to-r from-amber-500 to-rose-600 inline-flex items-center gap-2 cursor-pointer animate-pulse"
            >
              <Volume2 className="w-4 h-4" />
              Bấm để nghe trả lời
            </button>
          </div>
        )}

        {interimTranscript && (
          <div className="rounded-2xl px-3 py-1.5 text-xs font-semibold bg-white/20 border border-white/40 text-center">
            Đang nghe: “{interimTranscript}”
          </div>
        )}

        {!interimTranscript && lastCommittedSpeech && (
          <div className="rounded-2xl px-3 py-1.5 text-xs font-bold bg-emerald-500/25 border border-emerald-300/45 text-emerald-100 text-center">
            Anh vừa nói: “{lastCommittedSpeech}”
          </div>
        )}

        {/* Quick Command Chips */}
        <div className="flex gap-2 overflow-x-auto pb-0.5">
          {quickCommands.map((cmd) => (
            <button
              key={cmd}
              type="button"
              onClick={() => onSendCommand(cmd)}
              style={{ background: theme.accentGradient }}
              className="lg-btn-3d rounded-2xl px-3 py-1.5 text-xs font-semibold text-white whitespace-nowrap shrink-0 cursor-pointer"
            >
              {cmd}
            </button>
          ))}
        </div>

        {/* Conversation Feed */}
        <div className="space-y-2.5">
          {messages.map((m) => (
            <div key={m.id} className={`flex ${m.isUser ? 'justify-end' : 'justify-start'}`}>
              <GlassCard
                theme={theme}
                className={`max-w-[88%] p-2.5 rounded-2xl ${m.isUser ? 'border-sky-300/60' : ''}`}
              >
                <p className="text-xs leading-relaxed whitespace-pre-line">{m.text}</p>
                <div className="text-[10px] mt-1 font-semibold opacity-75">{m.source}</div>
              </GlassCard>
            </div>
          ))}
        </div>
      </div>

      {/* Docked Non-Overlapping Input Bar (always sits cleanly above Bottom Nav or flush above Keyboard) */}
      <div className={`shrink-0 px-3.5 pt-1.5 transition-all duration-150 ${isKeyboardOpen ? 'pb-2' : 'pb-[106px]'}`}>
        <form
          onSubmit={handleSubmit}
          className="w-full rounded-2xl p-1.5 bg-gradient-to-r from-white via-amber-50 to-yellow-50 border-2 border-amber-300 shadow-[0_12px_28px_rgba(2,18,44,0.45)] flex items-center gap-2"
        >
          <input
            ref={inputRef}
            type="text"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder="Nói hoặc gõ lệnh (vd: Mở Zalo, Bật đèn pin...)"
            className="flex-1 bg-transparent px-2.5 py-2 text-xs font-semibold text-slate-900 placeholder:text-slate-500 focus:outline-none min-w-0"
          />
          <button
            type="submit"
            className="lg-btn-3d rounded-xl px-3.5 py-2 text-xs font-extrabold text-white bg-gradient-to-br from-sky-600 to-blue-700 inline-flex items-center gap-1 cursor-pointer shrink-0"
          >
            <Send className="w-3.5 h-3.5" />
            Gửi
          </button>
        </form>
      </div>
    </div>
  );
}
