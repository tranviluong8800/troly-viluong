import React from 'react';
import { Mic, MicOff } from 'lucide-react';
import { GlassTheme } from './types';

export function GlassCard({
  theme,
  children,
  className = '',
}: {
  theme: GlassTheme;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <div
      style={{ background: theme.cardBg, color: theme.textPrimary }}
      className={`${theme.isLight ? 'lg-glass-light' : 'lg-glass'} rounded-3xl p-4 ${className}`}
    >
      {children}
    </div>
  );
}

export function Icon3D({
  gradient,
  children,
  size = 40,
}: {
  gradient: string;
  children: React.ReactNode;
  size?: number;
}) {
  return (
    <div
      style={{ width: size, height: size, background: gradient }}
      className="lg-icon-3d rounded-full flex items-center justify-center text-white shrink-0"
    >
      {children}
    </div>
  );
}

export function Toggle3D({
  checked,
  onChange,
  accentGradient,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  accentGradient: string;
}) {
  return (
    <button
      type="button"
      aria-pressed={checked}
      onClick={() => onChange(!checked)}
      style={{
        background: checked ? accentGradient : 'linear-gradient(135deg, rgba(148,163,184,0.45), rgba(71,85,105,0.65))',
      }}
      className="relative w-14 h-8 rounded-full p-1 border border-white/60 shadow-lg transition-all duration-200 cursor-pointer shrink-0"
    >
      <span
        className={`block w-6 h-6 rounded-full bg-gradient-to-br from-white to-slate-200 shadow-md transition-transform duration-200 ${
          checked ? 'translate-x-6' : 'translate-x-0'
        }`}
      />
    </button>
  );
}

const AURA_RING_COLORS = [
  'rgba(56, 189, 248, 0.85)',
  'rgba(129, 140, 248, 0.85)',
  'rgba(244, 114, 182, 0.85)',
  'rgba(52, 211, 153, 0.85)',
  'rgba(251, 191, 36, 0.85)',
];

const MUSIC_NOTES = [
  { glyph: '♪', color: '#38bdf8', delay: '0s' },
  { glyph: '♫', color: '#f472b6', delay: '0.6s' },
  { glyph: '♬', color: '#34d399', delay: '1.2s' },
  { glyph: '♩', color: '#fbbf24', delay: '1.8s' },
];

export type OrbVisualMode = 'off' | 'waiting' | 'listening' | 'speaking';

export function LiquidBubble3D({
  listening,
  visualMode,
  wakePulseTick = 0,
  onClick,
  size = 112,
  compact = false,
}: {
  listening: boolean;
  visualMode?: OrbVisualMode;
  wakePulseTick?: number;
  onClick: () => void;
  size?: number;
  compact?: boolean;
}) {
  const [shaking, setShaking] = React.useState(false);

  React.useEffect(() => {
    if (wakePulseTick <= 0) return;
    setShaking(true);
    const t = setTimeout(() => setShaking(false), 650);
    return () => clearTimeout(t);
  }, [wakePulseTick]);

  const effectiveMode: OrbVisualMode = visualMode ?? (listening ? 'listening' : 'off');
  const isLitBlue = effectiveMode === 'waiting' || effectiveMode === 'listening' || effectiveMode === 'speaking';
  const showSoundWaves = effectiveMode === 'listening' || effectiveMode === 'speaking';
  const isSpeakingPulse = effectiveMode === 'speaking';

  return (
    <div
      className="relative flex items-center justify-center select-none pointer-events-none"
      style={{ width: size * (compact ? 1.55 : 2.0), height: size * (compact ? 1.4 : 1.55) }}
    >
      {/* Multi-color aura rings expanding from small to large when hearing command or speaking */}
      {showSoundWaves &&
        AURA_RING_COLORS.map((color, idx) => (
          <span
            key={color}
            style={{
              width: size,
              height: size,
              borderColor: color,
              boxShadow: `0 0 18px ${color}`,
              animationDelay: `${idx * 0.44}s`,
            }}
            className="animate-aura-ring absolute rounded-full border-2 pointer-events-none"
          />
        ))}

      {/* Subtle steady blue outer halo when waiting for "OK trợ lý" */}
      {effectiveMode === 'waiting' && (
        <span
          style={{
            width: size + 12,
            height: size + 12,
            boxShadow: '0 0 22px rgba(56, 189, 248, 0.7)',
          }}
          className="absolute rounded-full border-2 border-sky-300/75 animate-pulse pointer-events-none"
        />
      )}

      {/* Musical/soundwave notes orbiting left -> right when listening or speaking */}
      {showSoundWaves &&
        MUSIC_NOTES.map((note, idx) => (
          <span
            key={`${note.glyph}-${idx}`}
            style={{
              color: note.color,
              animationDelay: note.delay,
              textShadow: '0 2px 8px rgba(0,0,0,0.45)',
            }}
            className={`animate-note-ltr absolute z-20 font-bold pointer-events-none ${
              compact ? 'text-lg' : 'text-2xl'
            }`}
          >
            {note.glyph}
          </span>
        ))}

      {/* 3D Liquid Glass Core Sphere */}
      <button
        type="button"
        onClick={onClick}
        style={{
          width: size,
          height: size,
          background:
            effectiveMode === 'listening' || effectiveMode === 'speaking'
              ? 'radial-gradient(circle at 32% 28%, #e0f2fe 0%, #38bdf8 36%, #6366f1 74%, #0f172a 100%)'
              : effectiveMode === 'waiting'
                ? 'radial-gradient(circle at 32% 28%, #e0f7ff 0%, #38bdf8 38%, #0284c7 75%, #1e3a8a 100%)'
                : 'radial-gradient(circle at 32% 28%, #cbd5e1 0%, #64748b 45%, #334155 82%, #0f172a 100%)',
          boxShadow:
            effectiveMode === 'listening' || effectiveMode === 'speaking'
              ? '0 14px 32px rgba(99, 102, 241, 0.72), inset 0 4px 10px rgba(255,255,255,0.88)'
              : effectiveMode === 'waiting'
                ? '0 12px 28px rgba(56, 189, 248, 0.65), inset 0 4px 10px rgba(255,255,255,0.85)'
                : '0 8px 18px rgba(15, 23, 42, 0.45), inset 0 3px 6px rgba(255,255,255,0.55)',
        }}
        className={`pointer-events-auto relative z-10 rounded-full border-2 flex items-center justify-center cursor-pointer transition-all duration-150 active:scale-95 ${
          shaking ? 'animate-orb-shake' : 'animate-orb-float'
        } ${isSpeakingPulse ? 'animate-pulse' : ''} ${
          isLitBlue ? 'border-white opacity-100' : 'border-white/55 opacity-80'
        }`}
        aria-label={isLitBlue ? 'Đang nghe trợ lý' : 'Bấm để nói với Trợ Lý 3D'}
      >
        <span
          className="absolute top-2 left-1/4 w-1/2 h-1/4 rounded-full bg-white/45 pointer-events-none"
          style={{ filter: 'blur(1px)' }}
        />
        {isLitBlue ? (
          <Mic className="text-white drop-shadow" style={{ width: size * 0.42, height: size * 0.42 }} />
        ) : (
          <MicOff className="text-white/90 drop-shadow" style={{ width: size * 0.38, height: size * 0.38 }} />
        )}
      </button>
    </div>
  );
}
