import React, { useEffect, useImperativeHandle, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  CloudSun,
  ExternalLink,
  Film,
  Globe,
  MapPin,
  Maximize2,
  Mic,
  Music,
  Pause,
  Play,
  RotateCw,
  ShoppingBag,
  X,
  Youtube,
} from 'lucide-react';
import { FISHING_SPOTS, GlassTheme } from './types';
import { GlassCard, Icon3D } from './LiquidBubble3D';

export type WebMode =
  | 'google'
  | 'map'
  | 'youtube'
  | 'music'
  | 'video'
  | 'commerce'
  | 'weather'
  | 'osm_offline';

export interface MusicPlaybackTelemetry {
  isPlaying: boolean;
  userPaused: boolean;
  currentTime: number;
  duration: number;
  title: string;
  videoId: string;
  sourceType: 'youtube' | 'audio_fallback';
  fallbackUrl: string;
}

export interface PlayerCommandResult {
  ok: boolean;
  playerId: string;
  currentTime: number;
  title: string;
  reason?: string;
}

export interface UnifiedPlayerHandle {
  togglePlayPause: () => PlayerCommandResult;
  pauseByUser: () => PlayerCommandResult;
  resumeByUser: () => PlayerCommandResult;
  pauseForAssistant: () => void;
  resumeAfterAssistant: () => void;
  setVolumePercent: (pct: number) => void;
  seekTo: (seconds: number) => void;
  getPlayerId: () => string;
}

declare global {
  interface Window {
    YT?: any;
    onYouTubeIframeAPIReady?: () => void;
  }
}

let ytApiLoadPromise: Promise<any> | null = null;
function loadYouTubeIframeApi(): Promise<any> {
  if (typeof window === 'undefined') return Promise.reject(new Error('No window'));
  if (window.YT && window.YT.Player) return Promise.resolve(window.YT);
  if (ytApiLoadPromise) return ytApiLoadPromise;

  ytApiLoadPromise = new Promise((resolve) => {
    const existing = window.onYouTubeIframeAPIReady;
    window.onYouTubeIframeAPIReady = () => {
      existing?.();
      resolve(window.YT);
    };
    if (!document.getElementById('yt-iframe-api-script')) {
      const tag = document.createElement('script');
      tag.id = 'yt-iframe-api-script';
      tag.src = 'https://www.youtube.com/iframe_api';
      tag.async = true;
      document.head.appendChild(tag);
    }
    // Safety poll in case API was already loaded asynchronously
    const poll = setInterval(() => {
      if (window.YT && window.YT.Player) {
        clearInterval(poll);
        resolve(window.YT);
      }
    }, 150);
  });
  return ytApiLoadPromise;
}

export function formatMmSs(sec: number): string {
  const safe = Math.max(0, Math.floor(sec));
  const m = Math.floor(safe / 60);
  const s = safe % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export const Tab4Web = React.forwardRef<
  UnifiedPlayerHandle,
  {
    theme: GlassTheme;
    mode: WebMode;
    url: string;
    query: string;
    youtubeVideoId: string;
    youtubeTitle: string;
    playTriggerTick: number;
    musicVolumePercent: number;
    duckStatusText: string;
    micRestartSignal: number;
    initialSeekSeconds?: number;
    isFullWeb?: boolean;
    onToggleFullWeb?: (full: boolean) => void;
    onOpenMusic?: (songName: string, isMovie?: boolean) => void;
    onRequestToggleMusic?: () => void;
    onChangeMode: (nextMode: WebMode, nextUrl: string, videoId?: string, title?: string) => void;
    onReturnToTab3: () => void;
    onTelemetryChange?: (telemetry: MusicPlaybackTelemetry) => void;
  }
>(function Tab4Web(
  {
    theme,
    mode,
    url,
    query,
    youtubeVideoId,
    youtubeTitle,
    playTriggerTick,
    musicVolumePercent,
    duckStatusText,
    micRestartSignal,
    initialSeekSeconds = 0,
    isFullWeb = false,
    onToggleFullWeb,
    onOpenMusic,
    onRequestToggleMusic,
    onChangeMode,
    onReturnToTab3,
    onTelemetryChange,
  },
  ref,
) {
  const [urlInput, setUrlInput] = useState(url);
  const [reloadTick, setReloadTick] = useState(0);
  const [commerceChannel, setCommerceChannel] = useState<'Shopee' | 'Lazada' | 'TikTok Shop'>('Shopee');

  // Single Unified Player State (YouTube YT.Player OR <audio> fallback — never both at once)
  const [userPaused, setUserPaused] = useState(false);
  const [assistantPaused, setAssistantPaused] = useState(false);
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(334); // updates to exact duration once YT/Audio loads
  const [sourceType, setSourceType] = useState<'youtube' | 'audio_fallback'>('youtube');
  const [fallbackAudioUrl, setFallbackAudioUrl] = useState('');
  const [fallbackNotice, setFallbackNotice] = useState('');

  const ytMountRef = useRef<HTMLDivElement | null>(null);
  const ytPlayerRef = useRef<any>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);

  const userPausedRef = useRef(userPaused);
  const assistantPausedRef = useRef(assistantPaused);
  const sourceTypeRef = useRef(sourceType);
  const savedTimeRef = useRef(initialSeekSeconds > 0 ? initialSeekSeconds : 0);
  const ytConfirmedPlayingRef = useRef(false);
  const micGuardUntilRef = useRef(0);
  const pauseLockUntilRef = useRef(0);
  const volumePctRef = useRef(musicVolumePercent);
  const appliedInitialSeekRef = useRef(false);
  const playerInstanceIdRef = useRef(`player-main-${Math.random().toString(36).slice(2, 6)}`);

  userPausedRef.current = userPaused;
  assistantPausedRef.current = assistantPaused;
  sourceTypeRef.current = sourceType;
  volumePctRef.current = musicVolumePercent;

  const isMediaMode = mode === 'video' || mode === 'music' || mode === 'youtube';

  useEffect(() => {
    setUrlInput(url);
  }, [url]);

  // Brief guard window when Mic transitions so browser focus loss doesn't permanently pause music
  useEffect(() => {
    if (micRestartSignal > 0) {
      micGuardUntilRef.current = Date.now() + 1800;
    }
  }, [micRestartSignal]);

  // Emit telemetry to App.tsx (Dynamic Island, Mini Player, Self-Test Step 4)
  useEffect(() => {
    onTelemetryChange?.({
      isPlaying,
      userPaused: userPaused || assistantPaused,
      currentTime,
      duration,
      title: youtubeTitle || query || 'Không Môn Đăng Hộ Đối',
      videoId: youtubeVideoId,
      sourceType,
      fallbackUrl: fallbackAudioUrl,
    });
  }, [isPlaying, userPaused, assistantPaused, currentTime, duration, youtubeTitle, youtubeVideoId, query, sourceType, fallbackAudioUrl]);

  // Apply volume immediately (15% ducking vs 100% normal) to whichever single player is active
  const applyVolume = (pct: number) => {
    const clamped = Math.max(0, Math.min(100, pct));
    try {
      if (ytPlayerRef.current && typeof ytPlayerRef.current.setVolume === 'function') {
        ytPlayerRef.current.setVolume(clamped);
      }
    } catch {
      // ignore
    }
    if (audioRef.current) {
      audioRef.current.volume = clamped / 100;
    }
  };

  useEffect(() => {
    applyVolume(musicVolumePercent);
  }, [musicVolumePercent]);

  const getActivePlayerId = (): string => {
    if (sourceTypeRef.current === 'audio_fallback') {
      return audioRef.current ? `${playerInstanceIdRef.current}:audio_fallback` : `${playerInstanceIdRef.current}:audio_null`;
    }
    return ytPlayerRef.current ? `${playerInstanceIdRef.current}:yt_${youtubeVideoId}` : `${playerInstanceIdRef.current}:yt_unmounted`;
  };

  const pauseUnified = (byAssistant = false): PlayerCommandResult => {
    const activeTitle = youtubeTitle || query || 'Không Môn Đăng Hộ Đối';
    const playerId = getActivePlayerId();

    // Lock pause for 1.1s so late YouTube buffering/onStateChange(PLAYING) cannot undo pause!
    if (!byAssistant) {
      pauseLockUntilRef.current = Date.now() + 1100;
      setUserPaused(true);
      userPausedRef.current = true;
      setAssistantPaused(false);
      assistantPausedRef.current = false;
    } else {
      setAssistantPaused(true);
      assistantPausedRef.current = true;
    }
    setIsPlaying(false);

    let stoppedSomething = false;

    // Defensively pause HTML <audio> if present
    if (audioRef.current) {
      try {
        if (!audioRef.current.paused) {
          savedTimeRef.current = audioRef.current.currentTime || savedTimeRef.current;
          setCurrentTime(savedTimeRef.current);
          audioRef.current.pause();
        }
        if (sourceTypeRef.current === 'audio_fallback' && fallbackAudioUrl) {
          stoppedSomething = true;
        }
      } catch {
        // ignore
      }
    }

    // Pause YouTube YT.Player instance if present
    const p = ytPlayerRef.current;
    if (p) {
      try {
        if (typeof p.getCurrentTime === 'function') {
          const t = p.getCurrentTime();
          if (typeof t === 'number' && Number.isFinite(t) && t > 0) {
            savedTimeRef.current = t;
            setCurrentTime(t);
          }
        }
        if (typeof p.pauseVideo === 'function') {
          p.pauseVideo();
          stoppedSomething = true;
        } else {
          return {
            ok: false,
            playerId,
            currentTime: savedTimeRef.current,
            title: activeTitle,
            reason: 'YT.Player thiếu hàm pauseVideo()',
          };
        }
      } catch (err) {
        return {
          ok: false,
          playerId,
          currentTime: savedTimeRef.current,
          title: activeTitle,
          reason: String(err),
        };
      }
    }

    if (!stoppedSomething) {
      return {
        ok: false,
        playerId,
        currentTime: savedTimeRef.current,
        title: activeTitle,
        reason: 'Chưa có Player đang hoạt động để dừng',
      };
    }

    return {
      ok: true,
      playerId,
      currentTime: savedTimeRef.current,
      title: activeTitle,
    };
  };

  const playUnified = (fromAssistantResume = false): PlayerCommandResult => {
    const activeTitle = youtubeTitle || query || 'Không Môn Đăng Hộ Đối';
    const playerId = getActivePlayerId();

    if (fromAssistantResume) {
      setAssistantPaused(false);
      assistantPausedRef.current = false;
      if (userPausedRef.current) {
        return {
          ok: false,
          playerId,
          currentTime: savedTimeRef.current,
          title: activeTitle,
          reason: 'Người dùng đã dừng thủ công',
        };
      }
    } else {
      pauseLockUntilRef.current = 0;
      setUserPaused(false);
      userPausedRef.current = false;
      setAssistantPaused(false);
      assistantPausedRef.current = false;
    }

    if (sourceTypeRef.current === 'audio_fallback' && audioRef.current) {
      if (savedTimeRef.current > 0 && Math.abs((audioRef.current.currentTime || 0) - savedTimeRef.current) > 1.5) {
        audioRef.current.currentTime = savedTimeRef.current;
      }
      audioRef.current.volume = volumePctRef.current / 100;
      audioRef.current.play().then(() => setIsPlaying(true)).catch(() => setIsPlaying(false));
      return {
        ok: true,
        playerId,
        currentTime: savedTimeRef.current,
        title: activeTitle,
      };
    }

    const p = ytPlayerRef.current;
    if (p && typeof p.playVideo === 'function') {
      try {
        if (typeof p.setVolume === 'function') p.setVolume(volumePctRef.current);
        if (typeof p.getCurrentTime === 'function' && savedTimeRef.current > 1) {
          const cur = p.getCurrentTime() || 0;
          if (cur < 1) {
            p.seekTo(savedTimeRef.current, true);
          }
        }
        p.playVideo();
        setIsPlaying(true);
        return {
          ok: true,
          playerId,
          currentTime: savedTimeRef.current,
          title: activeTitle,
        };
      } catch (err) {
        return {
          ok: false,
          playerId,
          currentTime: savedTimeRef.current,
          title: activeTitle,
          reason: String(err),
        };
      }
    }

    return {
      ok: false,
      playerId,
      currentTime: savedTimeRef.current,
      title: activeTitle,
      reason: 'Player chưa sẵn sàng để phát tiếp',
    };
  };

  const togglePlayPauseUnified = (): PlayerCommandResult => {
    if (isPlaying && !userPausedRef.current && !assistantPausedRef.current) {
      return pauseUnified(false);
    }
    return playUnified(false);
  };

  const seekUnified = (targetSec: number) => {
    const safeSec = Math.max(0, Math.min(duration, targetSec));
    savedTimeRef.current = safeSec;
    setCurrentTime(safeSec);

    if (sourceTypeRef.current === 'audio_fallback' && audioRef.current) {
      audioRef.current.currentTime = safeSec;
      return;
    }
    try {
      if (ytPlayerRef.current && typeof ytPlayerRef.current.seekTo === 'function') {
        ytPlayerRef.current.seekTo(safeSec, true);
      }
    } catch {
      // ignore
    }
  };

  useImperativeHandle(ref, () => ({
    togglePlayPause: togglePlayPauseUnified,
    pauseByUser: () => pauseUnified(false),
    resumeByUser: () => playUnified(false),
    pauseForAssistant: () => {
      pauseUnified(true);
    },
    resumeAfterAssistant: () => {
      playUnified(true);
    },
    setVolumePercent: applyVolume,
    seekTo: seekUnified,
    getPlayerId: getActivePlayerId,
  }));

  // Initialize / Switch ONE single YT.Player instance cleanly
  useEffect(() => {
    if (!isMediaMode) return;
    let cancelled = false;

    ytConfirmedPlayingRef.current = false;
    setUserPaused(false);
    userPausedRef.current = false;
    setAssistantPaused(false);
    assistantPausedRef.current = false;
    setSourceType('youtube');
    sourceTypeRef.current = 'youtube';
    setFallbackAudioUrl('');
    setFallbackNotice('');
    if (!appliedInitialSeekRef.current && initialSeekSeconds > 1 && playTriggerTick === 0) {
      savedTimeRef.current = initialSeekSeconds;
      setCurrentTime(initialSeekSeconds);
    } else {
      savedTimeRef.current = 0;
      setCurrentTime(0);
    }
    setIsPlaying(false);

    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current.currentTime = 0;
    }

    const activateFallbackAudio = async () => {
      if (cancelled || userPausedRef.current || ytConfirmedPlayingRef.current) return;
      try {
        const res = await fetch(
          `/api/audio-fallback?q=${encodeURIComponent(youtubeTitle || query || 'Anh Nhớ Em Tuấn Hưng')}`,
        );
        if (res.ok && !cancelled && !userPausedRef.current && !ytConfirmedPlayingRef.current) {
          const data = (await res.json()) as { audioUrl?: string };
          if (data.audioUrl) {
            try {
              ytPlayerRef.current?.stopVideo?.();
            } catch {
              // ignore
            }
            setFallbackAudioUrl(data.audioUrl);
            setSourceType('audio_fallback');
            sourceTypeRef.current = 'audio_fallback';
            setFallbackNotice('YouTube chặn autoplay → Đã chuyển sang thẻ <audio> dự phòng (chạy chung 1 nút điều khiển)');
          }
        }
      } catch {
        // ignore
      }
    };

    const guardTimer = setTimeout(activateFallbackAudio, 4800);

    loadYouTubeIframeApi().then((YT) => {
      if (cancelled || !ytMountRef.current) return;

      // Reuse existing SINGLE YT.Player instance if already created!
      if (ytPlayerRef.current && typeof ytPlayerRef.current.loadVideoById === 'function' && reloadTick === 0) {
        try {
          ytPlayerRef.current.setVolume(volumePctRef.current);
          ytPlayerRef.current.loadVideoById(youtubeVideoId);
          setIsPlaying(true);
          return;
        } catch {
          // Recreate below if stale
        }
      }

      if (ytPlayerRef.current && typeof ytPlayerRef.current.destroy === 'function') {
        try {
          ytPlayerRef.current.destroy();
        } catch {
          // ignore
        }
        ytPlayerRef.current = null;
      }

      ytMountRef.current.innerHTML = '';
      const playerHost = document.createElement('div');
      playerHost.className = 'w-full h-full';
      ytMountRef.current.appendChild(playerHost);

      ytPlayerRef.current = new YT.Player(playerHost, {
        width: '100%',
        height: '100%',
        videoId: youtubeVideoId,
        playerVars: {
          autoplay: 1,
          playsinline: 1,
          rel: 0,
          controls: 1,
          enablejsapi: 1,
          origin: window.location.origin.startsWith('http') ? window.location.origin : undefined,
        },
        events: {
          onReady: (ev: any) => {
            if (cancelled) return;
            try {
              ev.target.setVolume(volumePctRef.current);
              const d = ev.target.getDuration?.();
              if (typeof d === 'number' && d > 0) setDuration(d);
              if (!appliedInitialSeekRef.current && savedTimeRef.current > 1 && typeof ev.target.seekTo === 'function') {
                appliedInitialSeekRef.current = true;
                ev.target.seekTo(savedTimeRef.current, true);
              }
              if (!userPausedRef.current && !assistantPausedRef.current) {
                ev.target.playVideo();
              }
            } catch {
              // ignore
            }
          },
          onStateChange: (ev: any) => {
            if (cancelled) return;
            const st = ev.data;
            // 1 = PLAYING, 2 = PAUSED, 0 = ENDED
            if (st === 1) {
              // If user JUST issued pause within last 1.1s, enforce pause immediately so YT lag never resumes it!
              if (userPausedRef.current && Date.now() < pauseLockUntilRef.current) {
                try {
                  ev.target.pauseVideo?.();
                } catch {
                  // ignore
                }
                setIsPlaying(false);
                return;
              }
              ytConfirmedPlayingRef.current = true;
              if (audioRef.current && !audioRef.current.paused) {
                audioRef.current.pause();
              }
              setSourceType('youtube');
              sourceTypeRef.current = 'youtube';
              setUserPaused(false);
              userPausedRef.current = false;
              setIsPlaying(true);
              const d = ev.target.getDuration?.();
              if (typeof d === 'number' && d > 0) setDuration(d);
            } else if (st === 2) {
              const t = ev.target.getCurrentTime?.();
              if (typeof t === 'number' && Number.isFinite(t)) {
                savedTimeRef.current = t;
                setCurrentTime(t);
              }
              // Only auto-resume if Mic restart momentarily stole focus right now
              if (!userPausedRef.current && !assistantPausedRef.current && Date.now() < micGuardUntilRef.current) {
                setTimeout(() => {
                  if (!userPausedRef.current && !assistantPausedRef.current) {
                    ev.target.playVideo?.();
                  }
                }, 220);
              } else {
                setUserPaused(true);
                userPausedRef.current = true;
                setIsPlaying(false);
              }
            } else if (st === 0) {
              setIsPlaying(false);
            }
          },
          onError: () => {
            if (!cancelled) {
              activateFallbackAudio();
            }
          },
        },
      });
    });

    return () => {
      cancelled = true;
      clearTimeout(guardTimer);
    };
  }, [youtubeVideoId, playTriggerTick, reloadTick, isMediaMode]);

  // Auto-play fallback <audio> when activated
  useEffect(() => {
    if (sourceType !== 'audio_fallback' || !fallbackAudioUrl || !audioRef.current) return;
    const el = audioRef.current;
    el.volume = volumePctRef.current / 100;
    if (!userPausedRef.current && !assistantPausedRef.current) {
      el.play().then(() => setIsPlaying(true)).catch(() => setIsPlaying(false));
    }
  }, [sourceType, fallbackAudioUrl]);

  // Real-time progress polling on the SINGLE YT.Player instance (updates mm:ss + seekbar)
  useEffect(() => {
    if (!isMediaMode || sourceType !== 'youtube') return;
    const iv = setInterval(() => {
      try {
        const p = ytPlayerRef.current;
        if (p && typeof p.getCurrentTime === 'function') {
          const st = p.getPlayerState?.();
          const t = p.getCurrentTime();
          const d = p.getDuration?.();
          if (typeof d === 'number' && d > 0) setDuration(d);
          if (typeof t === 'number' && Number.isFinite(t) && (st === 1 || st === 2)) {
            savedTimeRef.current = t;
            setCurrentTime(t);
          }
        }
      } catch {
        // ignore
      }
    }, 450);
    return () => clearInterval(iv);
  }, [isMediaMode, sourceType]);

  const sources: { id: WebMode; label: string; url: string; videoId?: string; title?: string; icon: React.ReactNode }[] = [
    { id: 'google', label: 'Google', url: 'https://www.google.com/webhp?igu=1', icon: <Globe className="w-3.5 h-3.5" /> },
    { id: 'map', label: 'Google Map', url: 'https://maps.google.com/maps?q=h%E1%BB%93+c%C3%A2u+c%C3%A1+B%C3%ACnh+T%C3%A2n+TP.HCM&hl=vi&z=13&output=embed', icon: <MapPin className="w-3.5 h-3.5" /> },
    { id: 'youtube', label: 'YouTube', url: 'https://www.youtube.com/watch?v=SPn106LGnjU', videoId: 'SPn106LGnjU', title: 'Anh Nhớ Em - Tuấn Hưng', icon: <Youtube className="w-3.5 h-3.5" /> },
    { id: 'music', label: 'Nhạc', url: 'https://www.youtube.com/watch?v=UVLCI5e4a_E', videoId: 'UVLCI5e4a_E', title: 'Không Môn Đăng Hộ Đối - Nguyễn Vĩ | Thái Học', icon: <Music className="w-3.5 h-3.5" /> },
    { id: 'video', label: 'Video', url: 'https://www.youtube.com/watch?v=lsQEf6W4B1w', videoId: 'lsQEf6W4B1w', title: 'Tây Du Ký 1986 - Tập 1', icon: <Film className="w-3.5 h-3.5" /> },
    { id: 'commerce', label: 'Sàn TMĐT', url: 'https://shopee.vn/search?keyword=s%E1%BB%AFa+t%E1%BA%AFm+lifebuoy', icon: <ShoppingBag className="w-3.5 h-3.5" /> },
    { id: 'weather', label: 'Thời tiết', url: 'https://embed.windy.com/embed2.html?lat=10.765&lon=106.604&detailLat=10.765&detailLon=106.604&zoom=11&level=surface&overlay=rain&product=ecmwf&menu=&message=true&marker=true', icon: <CloudSun className="w-3.5 h-3.5" /> },
    { id: 'osm_offline', label: 'OSM Sài Gòn', url: 'https://www.openstreetmap.org/export/embed.html?bbox=106.56,10.72,106.66,10.82&layer=mapnik', icon: <MapPin className="w-3.5 h-3.5" /> },
  ];

  const handleGo = async (e: React.FormEvent) => {
    e.preventDefault();
    const raw = urlInput.trim();
    if (!raw) return;

    const lower = raw.toLowerCase();
    if (lower.includes('map') || lower.includes('câu cá')) {
      onChangeMode('map', `https://maps.google.com/maps?q=${encodeURIComponent(raw)}&hl=vi&z=13&output=embed`);
      return;
    }
    if (lower.includes('shopee') || lower.includes('lazada') || lower.includes('lifebuoy')) {
      onChangeMode('commerce', `https://shopee.vn/search?keyword=${encodeURIComponent(raw)}`);
      return;
    }

    if (!raw.startsWith('http://') && !raw.startsWith('https://')) {
      if (onOpenMusic) {
        onOpenMusic(raw, lower.includes('phim') || lower.includes('tây du ký'));
        return;
      }
      try {
        const res = await fetch(`/api/youtube-search?q=${encodeURIComponent(raw)}`);
        if (res.ok) {
          const data = (await res.json()) as { videoId?: string; title?: string };
          if (data.videoId) {
            onChangeMode('music', `https://www.youtube.com/watch?v=${data.videoId}`, data.videoId, data.title || raw);
            return;
          }
        }
      } catch {
        // Fallback to Google search embed
      }
      onChangeMode('google', `https://www.google.com/search?igu=1&q=${encodeURIComponent(raw)}`);
    } else {
      onChangeMode('google', raw);
    }
  };

  const commerceUrl =
    commerceChannel === 'Shopee'
      ? `https://shopee.vn/search?keyword=${encodeURIComponent(query || 'sữa tắm Lifebuoy')}`
      : commerceChannel === 'Lazada'
        ? `https://www.lazada.vn/catalog/?q=${encodeURIComponent(query || 'sữa tắm Lifebuoy')}`
        : `https://www.google.com/search?igu=1&q=${encodeURIComponent('site:tiktok.com shop ' + (query || 'sữa tắm Lifebuoy'))}`;

  const activeGoogleMapUrl =
    url.includes('output=embed')
      ? url
      : `https://maps.google.com/maps?q=${encodeURIComponent(query || 'hồ câu cá Bình Tân TP.HCM')}&hl=vi&z=13&output=embed`;

  const displayTitle = youtubeTitle || query || 'Không Môn Đăng Hộ Đối';
  const currentlyActivePlaying = isPlaying && !userPaused && !assistantPaused;

  return (
    <div className={isFullWeb ? 'flex-1 min-h-0 h-full flex flex-col' : 'space-y-3 pb-28'}>
      {/* Fallback <audio> Element (only used if YouTube autoplay is blocked) */}
      <audio
        ref={audioRef}
        src={fallbackAudioUrl || undefined}
        loop
        onTimeUpdate={(e) => {
          const el = e.currentTarget;
          savedTimeRef.current = el.currentTime || 0;
          setCurrentTime(el.currentTime || 0);
          if (Number.isFinite(el.duration) && el.duration > 0) {
            setDuration(el.duration);
          }
        }}
        onPlay={() => {
          setUserPaused(false);
          userPausedRef.current = false;
          setIsPlaying(true);
        }}
        onPause={() => {
          setIsPlaying(false);
        }}
      />

      {isFullWeb ? (
        /* Slim 1-row top bar in Full Web Mode: [⬅ Quay lại] [Thanh địa chỉ] [✕ Thoát Full] */
        <div className="w-full h-10 px-2 bg-slate-950/90 border-b border-white/20 text-white flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={() => {
              if (mode !== 'google') {
                onChangeMode('google', 'https://www.google.com/webhp?igu=1');
              } else {
                onToggleFullWeb?.(false);
              }
            }}
            className="rounded-lg px-2 py-1 text-[11px] font-bold bg-white/15 hover:bg-white/25 inline-flex items-center gap-1 cursor-pointer shrink-0"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            Quay lại
          </button>
          <form onSubmit={handleGo} className="flex-1 min-w-0">
            <input
              type="text"
              value={urlInput}
              onChange={(e) => setUrlInput(e.target.value)}
              className="w-full rounded-lg px-2.5 py-1 text-[11px] font-mono bg-white/15 border border-white/25 text-white focus:outline-none truncate"
            />
          </form>
          <button
            type="button"
            onClick={() => onToggleFullWeb?.(false)}
            className="rounded-lg px-2 py-1 text-[11px] font-bold bg-rose-500/80 hover:bg-rose-500 text-white inline-flex items-center gap-1 cursor-pointer shrink-0"
          >
            <X className="w-3.5 h-3.5" />
            Thoát Full
          </button>
        </div>
      ) : (
        /* Chrome-like Address Bar & Quick Source Switcher */
        <GlassCard theme={theme} className="p-3 space-y-2.5">
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => onChangeMode('google', 'https://www.google.com/webhp?igu=1')}
              className="p-1.5 rounded-lg bg-white/15 hover:bg-white/25 cursor-pointer"
              aria-label="Quay lại"
            >
              <ArrowLeft className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => setReloadTick((t) => t + 1)}
              className="p-1.5 rounded-lg bg-white/15 hover:bg-white/25 cursor-pointer"
              aria-label="Đi tiếp"
            >
              <ArrowRight className="w-4 h-4" />
            </button>
            <form onSubmit={handleGo} className="flex-1 min-w-0">
              <input
                type="text"
                value={urlInput}
                onChange={(e) => setUrlInput(e.target.value)}
                className="w-full rounded-xl px-3 py-1.5 text-xs font-mono bg-white/15 border border-white/30 focus:outline-none"
              />
            </form>
            <button
              type="button"
              onClick={() => setReloadTick((t) => t + 1)}
              className="p-1.5 rounded-lg bg-white/15 hover:bg-white/25 cursor-pointer"
              aria-label="Tải lại"
            >
              <RotateCw className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => onToggleFullWeb?.(true)}
              className="lg-btn-3d rounded-xl px-2 py-1.5 text-[11px] font-bold text-white bg-gradient-to-br from-sky-500 to-indigo-600 inline-flex items-center gap-1 cursor-pointer shrink-0"
              title="Xem Web toàn màn hình"
            >
              <Maximize2 className="w-3.5 h-3.5" />
              Xem Full
            </button>
            <a
              href={
                isMediaMode
                  ? `https://www.youtube.com/watch?v=${youtubeVideoId}`
                  : mode === 'commerce'
                    ? commerceUrl
                    : url
              }
              target="_blank"
              rel="noreferrer"
              title="Mở bằng app ngoài / YouTube"
              className="p-1.5 rounded-lg bg-sky-500/30 hover:bg-sky-500/50 text-white"
            >
              <ExternalLink className="w-4 h-4" />
            </a>
            <button
              type="button"
              onClick={onReturnToTab3}
              className="lg-btn-3d rounded-xl px-2.5 py-1.5 text-[11px] font-bold text-white bg-gradient-to-br from-pink-500 to-rose-600 inline-flex items-center gap-1 cursor-pointer shrink-0"
            >
              <Mic className="w-3.5 h-3.5" />
              OK Trợ lý
            </button>
          </div>

          <div className="flex gap-1.5 overflow-x-auto pb-1">
            {sources.map((src) => (
              <button
                key={src.id}
                type="button"
                onClick={() => {
                  if ((src.id === 'music' || src.id === 'video' || src.id === 'youtube') && src.title && onOpenMusic) {
                    onOpenMusic(src.title, src.id === 'video');
                    return;
                  }
                  onChangeMode(src.id, src.url, src.videoId, src.title);
                }}
                style={{
                  background:
                    mode === src.id
                      ? theme.accentGradient
                      : 'linear-gradient(135deg, rgba(148,163,184,0.35), rgba(71,85,105,0.45))',
                }}
                className="lg-btn-3d rounded-xl px-2.5 py-1.5 text-[11px] font-semibold text-white inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
              >
                {src.icon}
                {src.label}
              </button>
            ))}
          </div>
        </GlassCard>
      )}

      {/* REAL Embedded Tab 4 Viewport */}
      <div
        className={
          isFullWeb
            ? 'flex-1 min-h-0 flex flex-col w-full rounded-none border-0 bg-slate-950/20 overflow-y-auto'
            : `${theme.isLight ? 'lg-glass-light' : 'lg-glass'} rounded-3xl p-3 space-y-3`
        }
        style={isFullWeb ? undefined : { background: theme.cardBg }}
      >
        {isMediaMode && (
          <div className="space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <div className="min-w-0">
                <h3 className="text-xs font-bold truncate">{displayTitle}</h3>
                <p
                  className={`text-[11px] font-bold ${
                    currentlyActivePlaying ? 'text-emerald-300' : 'text-amber-300'
                  }`}
                >
                  {currentlyActivePlaying
                    ? `Đang phát: ${displayTitle} - ${formatMmSs(currentTime)} / ${formatMmSs(duration)}`
                    : `⏸ Đã dừng nhạc: ${displayTitle} - ở ${formatMmSs(currentTime)} / ${formatMmSs(duration)}`}
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  if (onRequestToggleMusic) {
                    onRequestToggleMusic();
                  } else {
                    togglePlayPauseUnified();
                  }
                }}
                className={`lg-btn-3d rounded-xl px-3.5 py-1.5 text-xs font-bold text-white inline-flex items-center gap-1.5 cursor-pointer shrink-0 ${
                  currentlyActivePlaying
                    ? 'bg-gradient-to-br from-amber-500 to-orange-600'
                    : 'bg-gradient-to-br from-emerald-500 to-green-600'
                }`}
              >
                {currentlyActivePlaying ? (
                  <>
                    <Pause className="w-3.5 h-3.5" />
                    Dừng nhạc
                  </>
                ) : (
                  <>
                    <Play className="w-3.5 h-3.5" />
                    Phát tiếp
                  </>
                )}
              </button>
            </div>

            {/* Real Interactive Seek Bar + Live Volume Indicator */}
            <div className="rounded-xl p-2 bg-black/25 border border-white/15 space-y-1">
              <input
                type="range"
                aria-label="Thanh tua nhạc"
                min={0}
                max={Math.max(1, Math.floor(duration))}
                value={Math.min(Math.floor(duration), Math.floor(currentTime))}
                onChange={(e) => seekUnified(Number(e.target.value))}
                className="w-full accent-sky-400 cursor-pointer h-1.5"
              />
              <div className="flex items-center justify-between text-[10px] font-mono opacity-90">
                <span>{formatMmSs(currentTime)}</span>
                <span>Âm lượng nhạc: {musicVolumePercent}%</span>
                <span>{formatMmSs(duration)}</span>
              </div>
            </div>

            {duckStatusText && (
              <div className="rounded-xl px-3 py-1.5 text-[11px] font-bold bg-sky-950/70 border border-sky-300/40 text-sky-100">
                {duckStatusText}
              </div>
            )}

            {fallbackNotice && (
              <div className="rounded-xl p-2 text-[11px] bg-emerald-950/60 border border-emerald-400/40 text-emerald-200 flex items-center justify-between gap-2">
                <span>{fallbackNotice}</span>
                <a
                  href={`https://www.youtube.com/watch?v=${youtubeVideoId}`}
                  target="_blank"
                  rel="noreferrer"
                  className="underline font-bold shrink-0"
                >
                  Link YouTube
                </a>
              </div>
            )}

            {/* Single Unified YT.Player Mount Point */}
            <div className="w-full aspect-video rounded-2xl overflow-hidden bg-black border border-white/25">
              <div ref={ytMountRef} className="w-full h-full" />
            </div>

            <div className="flex items-center justify-between text-[11px] opacity-90">
              <span>Chung 1 Player duy nhất · Chuyển Tab vẫn phát</span>
              <a
                href={`https://www.youtube.com/watch?v=${youtubeVideoId}`}
                target="_blank"
                rel="noreferrer"
                className="underline text-sky-200 font-semibold"
              >
                Mở app YouTube
              </a>
            </div>
          </div>
        )}

        {(mode === 'map' || mode === 'osm_offline') && (
          <div className="space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Icon3D size={32} gradient="linear-gradient(135deg, #34d399, #059669)">
                  <MapPin className="w-4 h-4" />
                </Icon3D>
                <div>
                  <h3 className="text-xs font-bold">
                    {mode === 'osm_offline' ? 'OpenStreetMap Sài Gòn' : 'Google Map — Địa điểm câu cá gần đây'}
                  </h3>
                  <p className="text-[11px]" style={{ color: theme.textSecondary }}>
                    Bình Tân · TP. Hồ Chí Minh
                  </p>
                </div>
              </div>
              <a
                href="https://www.google.com/maps/search/hồ+câu+cá+Bình+Tân+TP.HCM"
                target="_blank"
                rel="noreferrer"
                className="lg-btn-3d rounded-xl px-2.5 py-1 text-[11px] font-bold text-white bg-gradient-to-br from-emerald-500 to-teal-700"
              >
                Mở app Map
              </a>
            </div>

            <div className="w-full h-60 rounded-2xl overflow-hidden border border-white/25 bg-slate-900">
              <iframe
                key={`map-${mode}-${reloadTick}`}
                src={
                  mode === 'osm_offline'
                    ? 'https://www.openstreetmap.org/export/embed.html?bbox=106.56,10.72,106.66,10.82&layer=mapnik'
                    : activeGoogleMapUrl
                }
                title="Bản đồ thực tế"
                className="w-full h-full border-0"
                loading="lazy"
              />
            </div>

            <div className="space-y-1.5">
              {FISHING_SPOTS.map((spot) => (
                <div key={spot.name} className="flex items-start justify-between gap-2 rounded-xl p-2 bg-white/10 text-xs">
                  <div>
                    <div className="font-bold">{spot.name}</div>
                    <div className="text-[11px] opacity-85">{spot.note}</div>
                  </div>
                  <span className="font-mono font-bold shrink-0">{spot.dist}</span>
                </div>
              ))}
            </div>
          </div>
        )}

        {mode === 'commerce' && (
          <div className={isFullWeb ? 'flex-1 min-h-0 flex flex-col w-full' : 'space-y-2.5'}>
            <div className={isFullWeb ? 'px-2.5 py-1.5 bg-slate-900/80 border-b border-white/15 flex items-center justify-between gap-2 flex-wrap shrink-0' : 'flex items-center justify-between gap-2 flex-wrap'}>
              <h3 className="text-xs font-bold truncate">Tìm nơi bán: {query || 'Sữa tắm Lifebuoy'}</h3>
              <div className="flex items-center gap-1">
                {(['Shopee', 'Lazada', 'TikTok Shop'] as const).map((st) => (
                  <button
                    key={st}
                    type="button"
                    onClick={() => {
                      setCommerceChannel(st);
                      const targetUrl =
                        st === 'Shopee'
                          ? `https://shopee.vn/search?keyword=${encodeURIComponent(query || 'sữa tắm Lifebuoy')}`
                          : st === 'Lazada'
                            ? `https://www.lazada.vn/catalog/?q=${encodeURIComponent(query || 'sữa tắm Lifebuoy')}`
                            : `https://www.google.com/search?igu=1&q=${encodeURIComponent('site:tiktok.com shop ' + (query || 'sữa tắm Lifebuoy'))}`;
                      setUrlInput(targetUrl);
                    }}
                    className={`rounded-lg px-2 py-1 text-[11px] font-bold cursor-pointer ${
                      commerceChannel === st ? 'bg-orange-500 text-white' : 'bg-white/15'
                    }`}
                  >
                    {st}
                  </button>
                ))}
                {isFullWeb && (
                  <a
                    href={commerceUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="rounded-lg px-2 py-1 text-[11px] font-bold text-white bg-gradient-to-br from-orange-500 to-red-600 inline-flex items-center gap-1"
                  >
                    <ExternalLink className="w-3 h-3" />
                    Mở {commerceChannel}
                  </a>
                )}
              </div>
            </div>

            {!isFullWeb && (
              <div className="rounded-xl p-2.5 bg-white/10 border border-white/20 flex items-center justify-between gap-2 text-xs">
                <span>
                  Mở trực tiếp <strong>{commerceChannel}</strong> (Shopee/Lazada chặn nhúng iframe trên trình duyệt PC,
                  nhưng mở trực tiếp trên WebView APK Android):
                </span>
                <a
                  href={commerceUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="lg-btn-3d rounded-xl px-3 py-1.5 text-[11px] font-bold text-white bg-gradient-to-br from-orange-500 to-red-600 shrink-0 inline-flex items-center gap-1"
                >
                  <ExternalLink className="w-3.5 h-3.5" />
                  Mở {commerceChannel}
                </a>
              </div>
            )}

            <div className={isFullWeb ? 'flex-1 min-h-0 w-full rounded-none border-0 bg-white overflow-y-auto' : 'w-full h-64 rounded-2xl overflow-hidden border border-white/25 bg-white'}>
              <iframe
                key={`shop-${commerceChannel}-${query}-${reloadTick}`}
                src={`https://www.google.com/search?igu=1&q=${encodeURIComponent(
                  `${commerceChannel} ${query || 'sữa tắm Lifebuoy'}`,
                )}`}
                title={`Tìm kiếm ${commerceChannel}`}
                className={isFullWeb ? 'w-full h-full border-0 min-h-[540px]' : 'w-full h-full border-0'}
              />
            </div>
          </div>
        )}

        {mode === 'weather' && (
          <div className={isFullWeb ? 'flex-1 min-h-0 flex flex-col w-full' : 'space-y-2'}>
            {!isFullWeb && <h3 className="text-xs font-bold">Radar Thời tiết Realtime Bình Tân</h3>}
            <div className={isFullWeb ? 'flex-1 min-h-0 w-full rounded-none border-0' : 'w-full h-72 rounded-2xl overflow-hidden border border-white/25'}>
              <iframe
                key={`weather-${reloadTick}`}
                src="https://embed.windy.com/embed2.html?lat=10.765&lon=106.604&detailLat=10.765&detailLon=106.604&zoom=11&level=surface&overlay=rain&product=ecmwf&menu=&message=true&marker=true"
                title="Windy Radar Thời Tiết"
                className="w-full h-full border-0"
              />
            </div>
          </div>
        )}

        {mode === 'google' && (
          <div className={isFullWeb ? 'flex-1 min-h-0 flex flex-col w-full' : 'space-y-2'}>
            {!isFullWeb && (
              <div className="flex items-center justify-between text-xs">
                <span className="font-bold">Trình duyệt Tab 4</span>
                <a href={url} target="_blank" rel="noreferrer" className="underline text-sky-200">
                  Mở tab ngoài
                </a>
              </div>
            )}
            <div className={isFullWeb ? 'flex-1 min-h-0 w-full rounded-none border-0 bg-white' : 'w-full h-72 rounded-2xl overflow-hidden border border-white/25 bg-white'}>
              <iframe
                key={`web-${url}-${reloadTick}`}
                src={url.startsWith('http') ? url : 'https://www.google.com/webhp?igu=1'}
                title="Tab 4 Web Browser"
                className="w-full h-full border-0"
              />
            </div>
          </div>
        )}
      </div>
    </div>
  );
});
