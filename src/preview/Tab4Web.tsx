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
  UserCheck,
  X,
  Youtube,
} from 'lucide-react';
import { FISHING_SPOTS, GlassTheme } from './types';
import { GlassCard, Icon3D } from './LiquidBubble3D';
import {
  isNativeWebSessionAvailable,
  nativeWebGoBack,
  nativeWebGoForward,
  nativeWebReload,
  openNativeWebUrl,
  setNativeWebBounds,
  setNativeWebVisible,
  WEB_QUICK_LOGIN_SITES,
} from './webSessionBridge';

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
  sourceType: 'youtube';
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
  stopMusicOnly: () => void;
  stopMovieOnly: () => void;
  stopAllMedia: () => void;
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
    isTabActive?: boolean;
    isSwiping?: boolean;
    isDeviceLocked?: boolean;
    homeAddress?: string;
    homeCoords?: { lat: number; lon: number } | null;
    isRescanningHome?: boolean;
    onRescanHomeAddress?: () => void;
    onToggleFullWeb?: (full: boolean) => void;
    onChangeMusicVolume?: (pct: number) => void;
    onOpenMusic?: (songName: string, isMovie?: boolean) => void;
    onRequestToggleMusic?: () => void;
    onStartMapsNavigation?: (destination: string) => void;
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
    isTabActive = true,
    isSwiping = false,
    isDeviceLocked = false,
    homeAddress = '',
    homeCoords = null,
    isRescanningHome = false,
    onRescanHomeAddress,
    onToggleFullWeb,
    onChangeMusicVolume,
    onOpenMusic,
    onRequestToggleMusic,
    onStartMapsNavigation,
    onChangeMode,
    onReturnToTab3,
    onTelemetryChange,
  },
  ref,
) {
  const [urlInput, setUrlInput] = useState(url);
  const [reloadTick, setReloadTick] = useState(0);
  const [commerceChannel, setCommerceChannel] = useState<'Shopee' | 'Lazada' | 'TikTok Shop'>('Shopee');
  const isNativeWeb = isNativeWebSessionAvailable();
  const nativeViewportRef = useRef<HTMLDivElement | null>(null);
  const urlInputRef = useRef<HTMLInputElement | null>(null);
  const lastDispatchedNativeUrlRef = useRef('');

  // Full-track YouTube IFrame Player + dedicated Music <audio> + Movie <video> (zero 29s preview fallback)
  const [userPaused, setUserPaused] = useState(false);
  const [assistantPaused, setAssistantPaused] = useState(false);
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(334);
  const [directMovieUrl, setDirectMovieUrl] = useState('');
  const [directMusicUrl, setDirectMusicUrl] = useState('');
  const [isMutedAutoplay, setIsMutedAutoplay] = useState(false);
  const [autoplayBlocked, setAutoplayBlocked] = useState(false);

  const ytMountRef = useRef<HTMLDivElement | null>(null);
  const ytPlayerRef = useRef<any>(null);
  const musicAudioRef = useRef<HTMLAudioElement | null>(null);
  const movieVideoRef = useRef<HTMLVideoElement | null>(null);
  const activeKindRef = useRef<'music' | 'video'>('music');

  const userPausedRef = useRef(userPaused);
  const assistantPausedRef = useRef(assistantPaused);
  const isMutedAutoplayRef = useRef(isMutedAutoplay);
  const autoplayCheckTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const savedTimeRef = useRef(initialSeekSeconds > 0 ? initialSeekSeconds : 0);
  const ytConfirmedPlayingRef = useRef(false);
  const micGuardUntilRef = useRef(0);
  const pauseLockUntilRef = useRef(0);
  const volumePctRef = useRef(musicVolumePercent);
  const appliedInitialSeekRef = useRef(false);
  const playerInstanceIdRef = useRef(`player-main-${Math.random().toString(36).slice(2, 6)}`);

  userPausedRef.current = userPaused;
  assistantPausedRef.current = assistantPaused;
  isMutedAutoplayRef.current = isMutedAutoplay;
  volumePctRef.current = musicVolumePercent;

  const isMovieMode = mode === 'video' || mode === 'youtube';
  const isMusicMode = mode === 'music';
  const isMediaMode = isMovieMode || isMusicMode;

  useEffect(() => {
    setUrlInput(url);
  }, [url]);

  // Listen for live URL updates from persistent Android WebView so address bar reflects logins/navigation
  useEffect(() => {
    if (!isNativeWeb) return;
    const onNative = (ev: Event) => {
      const detail = (ev as CustomEvent)?.detail;
      if (detail?.type !== 'web_nav_state') return;
      const nextUrl = String(detail?.payload?.url || '');
      if (nextUrl.startsWith('http') && document.activeElement !== urlInputRef.current) {
        setUrlInput(nextUrl);
      }
    };
    window.addEventListener('nativeEvent', onNative as EventListener);
    return () => window.removeEventListener('nativeEvent', onNative as EventListener);
  }, [isNativeWeb]);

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
      sourceType: 'youtube',
    });
  }, [isPlaying, userPaused, assistantPaused, currentTime, duration, youtubeTitle, youtubeVideoId, query]);

  // Apply volume immediately (15% ducking vs 100% normal) across YouTube, Music <audio>, & Movie <video>
  const applyVolume = (pct: number) => {
    const clamped = Math.max(0, Math.min(100, pct));
    try {
      if (ytPlayerRef.current && typeof ytPlayerRef.current.setVolume === 'function') {
        ytPlayerRef.current.setVolume(clamped);
      }
    } catch {
      // ignore
    }
    if (musicAudioRef.current) {
      musicAudioRef.current.volume = clamped / 100;
    }
    if (movieVideoRef.current) {
      movieVideoRef.current.volume = clamped / 100;
    }
  };

  useEffect(() => {
    applyVolume(musicVolumePercent);
  }, [musicVolumePercent]);

  const clearAutoplayTimer = () => {
    if (autoplayCheckTimerRef.current) {
      clearTimeout(autoplayCheckTimerRef.current);
      autoplayCheckTimerRef.current = null;
    }
  };

  // Strict mutual-exclusion helpers: Music vs Movie NEVER play together!
  const stopMusicPlayerNow = () => {
    clearAutoplayTimer();
    if (musicAudioRef.current) {
      try {
        musicAudioRef.current.pause();
        musicAudioRef.current.currentTime = 0;
      } catch {
        // ignore
      }
    }
    if (activeKindRef.current === 'music' && ytPlayerRef.current) {
      try {
        ytPlayerRef.current.stopVideo?.();
        ytPlayerRef.current.pauseVideo?.();
      } catch {
        // ignore
      }
    }
  };

  const stopMoviePlayerNow = () => {
    clearAutoplayTimer();
    if (movieVideoRef.current) {
      try {
        movieVideoRef.current.pause();
        movieVideoRef.current.currentTime = 0;
      } catch {
        // ignore
      }
    }
    if (activeKindRef.current === 'video' && ytPlayerRef.current) {
      try {
        ytPlayerRef.current.stopVideo?.();
        ytPlayerRef.current.pauseVideo?.();
      } catch {
        // ignore
      }
    }
  };

  const stopAllMediaNow = () => {
    clearAutoplayTimer();
    pauseLockUntilRef.current = Date.now() + 4500;
    setUserPaused(true);
    userPausedRef.current = true;
    setAssistantPaused(false);
    assistantPausedRef.current = false;
    setIsPlaying(false);
    stopMusicPlayerNow();
    stopMoviePlayerNow();
    try {
      ytPlayerRef.current?.stopVideo?.();
      ytPlayerRef.current?.pauseVideo?.();
    } catch {
      // ignore
    }
  };

  const getActivePlayerId = (): string => {
    if (isMovieMode && directMovieUrl && movieVideoRef.current) {
      return `${playerInstanceIdRef.current}:movie_video_element`;
    }
    if (isMusicMode && directMusicUrl && musicAudioRef.current) {
      return `${playerInstanceIdRef.current}:music_audio_element`;
    }
    return ytPlayerRef.current
      ? `${playerInstanceIdRef.current}:${isMovieMode ? 'movie' : 'music'}_yt_${youtubeVideoId}`
      : `${playerInstanceIdRef.current}:yt_unmounted`;
  };

  const unMuteAndPlayFullYouTube = () => {
    clearAutoplayTimer();
    pauseLockUntilRef.current = 0;
    setUserPaused(false);
    userPausedRef.current = false;
    setAssistantPaused(false);
    assistantPausedRef.current = false;
    setIsMutedAutoplay(false);
    isMutedAutoplayRef.current = false;
    setAutoplayBlocked(false);

    if (isMusicMode && directMusicUrl && musicAudioRef.current) {
      try {
        musicAudioRef.current.muted = false;
        musicAudioRef.current.volume = volumePctRef.current / 100;
        void musicAudioRef.current.play();
        setIsPlaying(true);
      } catch {
        // ignore
      }
      return;
    }

    if (isMovieMode && directMovieUrl && movieVideoRef.current) {
      try {
        movieVideoRef.current.muted = false;
        movieVideoRef.current.volume = volumePctRef.current / 100;
        void movieVideoRef.current.play();
        setIsPlaying(true);
      } catch {
        // ignore
      }
      return;
    }

    const p = ytPlayerRef.current;
    if (p) {
      try {
        p.unMute?.();
        p.setVolume?.(volumePctRef.current);
        p.playVideo?.();
        setIsPlaying(true);
      } catch {
        // ignore
      }
    }
  };

  const pauseUnified = (byAssistant = false): PlayerCommandResult => {
    const activeTitle = youtubeTitle || query || 'Không Môn Đăng Hộ Đối';
    const playerId = getActivePlayerId();

    if (!byAssistant) {
      pauseLockUntilRef.current = Date.now() + 2000;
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

    if (musicAudioRef.current && directMusicUrl) {
      try {
        savedTimeRef.current = musicAudioRef.current.currentTime || savedTimeRef.current;
        setCurrentTime(savedTimeRef.current);
        musicAudioRef.current.pause();
        stoppedSomething = true;
      } catch {
        // ignore
      }
    }

    if (movieVideoRef.current && directMovieUrl) {
      try {
        savedTimeRef.current = movieVideoRef.current.currentTime || savedTimeRef.current;
        setCurrentTime(savedTimeRef.current);
        movieVideoRef.current.pause();
        stoppedSomething = true;
      } catch {
        // ignore
      }
    }

    const p = ytPlayerRef.current;
    if (p && !directMusicUrl && !directMovieUrl) {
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
      setIsMutedAutoplay(false);
      isMutedAutoplayRef.current = false;
      setAutoplayBlocked(false);
    }

    if (isMusicMode && directMusicUrl && musicAudioRef.current) {
      try {
        musicAudioRef.current.volume = volumePctRef.current / 100;
        void musicAudioRef.current.play();
        setIsPlaying(true);
        return { ok: true, playerId, currentTime: savedTimeRef.current, title: activeTitle };
      } catch (err) {
        return { ok: false, playerId, currentTime: savedTimeRef.current, title: activeTitle, reason: String(err) };
      }
    }

    if (isMovieMode && directMovieUrl && movieVideoRef.current) {
      try {
        movieVideoRef.current.volume = volumePctRef.current / 100;
        void movieVideoRef.current.play();
        setIsPlaying(true);
        return { ok: true, playerId, currentTime: savedTimeRef.current, title: activeTitle };
      } catch (err) {
        return { ok: false, playerId, currentTime: savedTimeRef.current, title: activeTitle, reason: String(err) };
      }
    }

    const p = ytPlayerRef.current;
    if (p && typeof p.playVideo === 'function') {
      try {
        if (!fromAssistantResume && typeof p.unMute === 'function') {
          p.unMute();
        }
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

    try {
      if (isMusicMode && directMusicUrl && musicAudioRef.current) {
        musicAudioRef.current.currentTime = safeSec;
      } else if (isMovieMode && directMovieUrl && movieVideoRef.current) {
        movieVideoRef.current.currentTime = safeSec;
      } else if (ytPlayerRef.current && typeof ytPlayerRef.current.seekTo === 'function') {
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
    stopMusicOnly: () => {
      stopMusicPlayerNow();
    },
    stopMovieOnly: () => {
      stopMoviePlayerNow();
    },
    stopAllMedia: () => {
      stopAllMediaNow();
    },
    setVolumePercent: applyVolume,
    seekTo: seekUnified,
    getPlayerId: getActivePlayerId,
  }));

  // Initialize / Switch Full-Track YouTube IFrame Player API, Music (<audio>), or Movie (<video>)
  useEffect(() => {
    if (!isMediaMode) return;
    let cancelled = false;

    clearAutoplayTimer();

    // Enforce strict mutual exclusion BEFORE loading the new media kind
    if (isMovieMode) {
      stopMusicPlayerNow();
      activeKindRef.current = 'video';
    } else {
      stopMoviePlayerNow();
      activeKindRef.current = 'music';
    }

    ytConfirmedPlayingRef.current = false;
    pauseLockUntilRef.current = 0;
    setUserPaused(false);
    userPausedRef.current = false;
    setAssistantPaused(false);
    assistantPausedRef.current = false;
    setIsMutedAutoplay(false);
    isMutedAutoplayRef.current = false;
    setAutoplayBlocked(false);

    const hasDirectMovie = isMovieMode && /\.(mp4|webm|m3u8)(\?|$)/i.test(url);
    const hasDirectMusic = isMusicMode && /\.(mp3|m4a|aac|ogg|wav|flac)(\?|$)/i.test(url);
    setDirectMovieUrl(hasDirectMovie ? url : '');
    setDirectMusicUrl(hasDirectMusic ? url : '');

    if (!appliedInitialSeekRef.current && initialSeekSeconds > 1 && playTriggerTick === 0) {
      savedTimeRef.current = initialSeekSeconds;
      setCurrentTime(initialSeekSeconds);
    } else {
      savedTimeRef.current = 0;
      setCurrentTime(0);
    }
    setIsPlaying(false);

    if (musicAudioRef.current) {
      musicAudioRef.current.pause();
      musicAudioRef.current.currentTime = 0;
    }
    if (movieVideoRef.current) {
      movieVideoRef.current.pause();
      movieVideoRef.current.currentTime = 0;
    }

    // If playing a direct full audio/video stream element, skip initializing YouTube IFrame Player
    if (hasDirectMovie || hasDirectMusic) {
      try {
        ytPlayerRef.current?.stopVideo?.();
        ytPlayerRef.current?.pauseVideo?.();
      } catch {
        // ignore
      }
      return;
    }

    const scheduleAutoplayRecovery = (playerInstance: any) => {
      if (autoplayCheckTimerRef.current) {
        clearTimeout(autoplayCheckTimerRef.current);
      }
      autoplayCheckTimerRef.current = setTimeout(() => {
        if (cancelled || userPausedRef.current || assistantPausedRef.current) return;
        try {
          const st = playerInstance?.getPlayerState?.();
          if (st !== 1 && st !== 3) {
            playerInstance?.mute?.();
            setIsMutedAutoplay(true);
            isMutedAutoplayRef.current = true;
            playerInstance?.playVideo?.();
          }
        } catch {
          // ignore
        }

        autoplayCheckTimerRef.current = setTimeout(() => {
          if (cancelled || userPausedRef.current || assistantPausedRef.current) return;
          try {
            const st = playerInstance?.getPlayerState?.();
            if (st !== 1) {
              setAutoplayBlocked(true);
            }
          } catch {
            setAutoplayBlocked(true);
          }
        }, 1400);
      }, 1200);
    };

    loadYouTubeIframeApi().then((YT) => {
      if (cancelled || !ytMountRef.current) return;

      // Reuse existing SINGLE YT.Player instance if already created!
      if (ytPlayerRef.current && typeof ytPlayerRef.current.loadVideoById === 'function' && reloadTick === 0) {
        try {
          ytPlayerRef.current.unMute?.();
          ytPlayerRef.current.setVolume?.(volumePctRef.current);
          ytPlayerRef.current.loadVideoById(youtubeVideoId);
          ytPlayerRef.current.playVideo?.();
          setIsPlaying(true);
          scheduleAutoplayRecovery(ytPlayerRef.current);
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
          controls: 1,
          rel: 0,
          enablejsapi: 1,
          origin: window.location.origin,
        },
        events: {
          onReady: (ev: any) => {
            if (cancelled) return;
            try {
              ev.target.unMute?.();
              ev.target.setVolume?.(volumePctRef.current);
              const d = ev.target.getDuration?.();
              if (typeof d === 'number' && d > 0) setDuration(d);
              if (!appliedInitialSeekRef.current && savedTimeRef.current > 1 && typeof ev.target.seekTo === 'function') {
                appliedInitialSeekRef.current = true;
                ev.target.seekTo(savedTimeRef.current, true);
              }
              if (!userPausedRef.current && !assistantPausedRef.current) {
                ev.target.playVideo?.();
                scheduleAutoplayRecovery(ev.target);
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
              // If user JUST issued pause within last 1.5s, enforce pause immediately so YT lag never resumes it!
              if (userPausedRef.current && Date.now() < pauseLockUntilRef.current) {
                try {
                  ev.target.pauseVideo?.();
                } catch {
                  // ignore
                }
                setIsPlaying(false);
                return;
              }
              if (autoplayCheckTimerRef.current) {
                clearTimeout(autoplayCheckTimerRef.current);
                autoplayCheckTimerRef.current = null;
              }
              ytConfirmedPlayingRef.current = true;
              const currentlyMuted = Boolean(ev.target.isMuted?.()) || isMutedAutoplayRef.current;
              setIsMutedAutoplay(currentlyMuted);
              setAutoplayBlocked(false);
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
              setIsPlaying(false);
              setAutoplayBlocked(true);
            }
          },
        },
      });
    });

    return () => {
      cancelled = true;
      clearAutoplayTimer();
    };
  }, [youtubeVideoId, playTriggerTick, reloadTick, isMediaMode, isMovieMode, url]);

  // Real-time progress polling on the SINGLE YT.Player instance (updates mm:ss + seekbar)
  useEffect(() => {
    if (!isMediaMode) return;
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
  }, [isMediaMode]);

  const lat = homeCoords?.lat ?? 10.765;
  const lon = homeCoords?.lon ?? 106.604;
  const areaLabel = homeAddress || 'Vị trí hiện tại';
  const osmBbox = `${(lon - 0.04).toFixed(3)},${(lat - 0.04).toFixed(3)},${(lon + 0.04).toFixed(3)},${(lat + 0.04).toFixed(3)}`;

  const sources: { id: WebMode; label: string; url: string; videoId?: string; title?: string; icon: React.ReactNode }[] = [
    { id: 'google', label: 'Google', url: 'https://www.google.com/webhp?igu=1', icon: <Globe className="w-3.5 h-3.5" /> },
    { id: 'map', label: 'Google Map', url: `https://maps.google.com/maps?q=${encodeURIComponent(homeAddress || `${lat},${lon}`)}&hl=vi&z=14&output=embed`, icon: <MapPin className="w-3.5 h-3.5" /> },
    { id: 'youtube', label: 'YouTube', url: 'https://www.youtube.com/watch?v=SPn106LGnjU', videoId: 'SPn106LGnjU', title: 'Anh Nhớ Em - Tuấn Hưng', icon: <Youtube className="w-3.5 h-3.5" /> },
    { id: 'music', label: 'Nhạc', url: 'https://www.youtube.com/watch?v=UVLCI5e4a_E', videoId: 'UVLCI5e4a_E', title: 'Không Môn Đăng Hộ Đối - Nguyễn Vĩ | Thái Học', icon: <Music className="w-3.5 h-3.5" /> },
    { id: 'video', label: 'Video', url: 'https://www.youtube.com/watch?v=lsQEf6W4B1w', videoId: 'lsQEf6W4B1w', title: 'Tây Du Ký 1986 - Tập 1', icon: <Film className="w-3.5 h-3.5" /> },
    { id: 'commerce', label: 'Sàn TMĐT', url: 'https://shopee.vn/search?keyword=s%E1%BB%AFa+t%E1%BA%AFm+lifebuoy', icon: <ShoppingBag className="w-3.5 h-3.5" /> },
    { id: 'weather', label: 'Thời tiết', url: `https://embed.windy.com/embed2.html?lat=${lat}&lon=${lon}&detailLat=${lat}&detailLon=${lon}&zoom=11&level=surface&overlay=rain&product=ecmwf&menu=&message=true&marker=true`, icon: <CloudSun className="w-3.5 h-3.5" /> },
    { id: 'osm_offline', label: 'Bản đồ OSM', url: `https://www.openstreetmap.org/export/embed.html?bbox=${osmBbox}&layer=mapnik`, icon: <MapPin className="w-3.5 h-3.5" /> },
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
        : isNativeWeb
          ? `https://www.tiktok.com/search?q=${encodeURIComponent(query || 'sữa tắm Lifebuoy')}`
          : `https://www.google.com/search?igu=1&q=${encodeURIComponent('site:tiktok.com shop ' + (query || 'sữa tắm Lifebuoy'))}`;

  const activeGoogleMapUrl =
    url.includes('output=embed')
      ? url
      : `https://maps.google.com/maps?q=${encodeURIComponent(query || homeAddress || `${lat},${lon}`)}&hl=vi&z=14&output=embed`;

  const nativeTargetUrl = (() => {
    if (mode === 'map') {
      if (url.startsWith('http') && !url.includes('output=embed')) return url;
      return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(query || homeAddress || `${lat},${lon}`)}`;
    }
    if (mode === 'osm_offline') {
      return `https://www.openstreetmap.org/#map=13/${lat}/${lon}`;
    }
    if (mode === 'commerce') {
      return commerceUrl;
    }
    if (mode === 'weather') {
      return `https://embed.windy.com/embed2.html?lat=${lat}&lon=${lon}&detailLat=${lat}&detailLon=${lon}&zoom=11&level=surface&overlay=rain&product=ecmwf&menu=&message=true&marker=true`;
    }
    if (url === 'https://www.google.com/webhp?igu=1' || !url.startsWith('http')) {
      return 'https://www.google.com/';
    }
    if (url.startsWith('https://www.google.com/search?igu=1')) {
      return url.replace('igu=1&', '').replace('?igu=1&', '?').replace('?igu=1', '');
    }
    return url;
  })();

  const shouldShowNativeWeb = isNativeWeb && !isMediaMode && isTabActive && !isSwiping && !isDeviceLocked;

  // Load real URL into the single persistent native Android WebView when browsing non-media modes
  useEffect(() => {
    if (!isNativeWeb || isMediaMode) return;
    if (!nativeTargetUrl.startsWith('http')) return;
    if (lastDispatchedNativeUrlRef.current !== nativeTargetUrl) {
      lastDispatchedNativeUrlRef.current = nativeTargetUrl;
      void openNativeWebUrl(nativeTargetUrl);
    }
  }, [isNativeWeb, isMediaMode, nativeTargetUrl]);

  // Keep single persistent native Android WebView aligned exactly inside Tab 4 viewport (and hidden across swipes/other tabs)
  useEffect(() => {
    if (!isNativeWeb) return;
    if (!shouldShowNativeWeb) {
      void setNativeWebVisible(false);
      return;
    }

    let rafId = 0;
    const timers: ReturnType<typeof setTimeout>[] = [];

    const syncBounds = () => {
      const el = nativeViewportRef.current;
      if (!el) {
        void setNativeWebVisible(false);
        return;
      }
      const rect = el.getBoundingClientRect();
      // Wait until the 280ms horizontal slide transition settles inside the screen before showing overlay
      if (rect.left < -16 || rect.right > window.innerWidth + 16 || rect.width < 40) {
        void setNativeWebVisible(false);
        return;
      }
      const bottomSafeLimit = window.innerHeight - (isFullWeb ? 88 : 94);
      const topClamped = Math.max(0, rect.top);
      const bottomClamped = Math.min(rect.bottom, bottomSafeLimit);
      const visibleHeight = Math.max(0, bottomClamped - topClamped);
      if (visibleHeight < 32) {
        void setNativeWebVisible(false);
        return;
      }
      void setNativeWebBounds({
        left: Math.max(0, rect.left),
        top: topClamped,
        width: rect.width,
        height: visibleHeight,
        viewportWidth: window.innerWidth,
        viewportHeight: window.innerHeight,
        visible: true,
      });
    };

    const scheduleSync = () => {
      if (rafId) cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(syncBounds);
    };

    scheduleSync();
    [120, 295, 420].forEach((ms) => {
      timers.push(setTimeout(scheduleSync, ms));
    });

    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined' && nativeViewportRef.current) {
      ro = new ResizeObserver(scheduleSync);
      ro.observe(nativeViewportRef.current);
    }
    window.addEventListener('resize', scheduleSync);
    document.addEventListener('scroll', scheduleSync, { capture: true, passive: true });

    return () => {
      if (rafId) cancelAnimationFrame(rafId);
      timers.forEach((t) => clearTimeout(t));
      ro?.disconnect();
      window.removeEventListener('resize', scheduleSync);
      document.removeEventListener('scroll', scheduleSync, true);
      void setNativeWebVisible(false);
    };
  }, [isNativeWeb, shouldShowNativeWeb, mode, isFullWeb, reloadTick, url]);

  const handleBackNav = async () => {
    if (isNativeWeb && !isMediaMode) {
      const went = await nativeWebGoBack();
      if (went) return;
    }
    onChangeMode('google', isNativeWeb ? 'https://www.google.com/' : 'https://www.google.com/webhp?igu=1');
  };

  const handleForwardNav = () => {
    if (isNativeWeb && !isMediaMode) {
      void nativeWebGoForward();
      return;
    }
    setReloadTick((t) => t + 1);
  };

  const handleReloadNav = () => {
    if (isNativeWeb && !isMediaMode) {
      void nativeWebReload();
    }
    setReloadTick((t) => t + 1);
  };

  const displayTitle = youtubeTitle || query || 'Không Môn Đăng Hộ Đối';
  const currentlyActivePlaying = isPlaying && !userPaused && !assistantPaused;

  return (
    <div className={isFullWeb ? 'flex-1 min-h-0 h-full flex flex-col' : 'space-y-3 pb-28'}>

      {isFullWeb ? (
        /* Clear top bar in Full Web Mode lowered safely below status bar icons */
        <div className="w-full min-h-[50px] pt-2 pb-2 px-2.5 bg-slate-950/95 border-b border-white/25 text-white flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => void handleBackNav()}
            className="rounded-xl px-2.5 py-1.5 text-xs font-extrabold bg-white/20 hover:bg-white/30 text-white inline-flex items-center gap-1 cursor-pointer shrink-0 border border-white/25"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            Quay lại
          </button>
          <form onSubmit={handleGo} className="flex-1 min-w-0">
            <input
              ref={urlInputRef}
              type="text"
              value={urlInput}
              onChange={(e) => setUrlInput(e.target.value)}
              className="w-full rounded-xl px-2.5 py-1.5 text-[11px] font-mono bg-white/15 border border-white/30 text-white focus:outline-none truncate"
            />
          </form>
          <button
            type="button"
            onClick={() => onToggleFullWeb?.(false)}
            className="rounded-xl px-3 py-1.5 text-xs font-extrabold bg-rose-600 hover:bg-rose-500 text-white border border-rose-200/80 shadow-md inline-flex items-center gap-1 cursor-pointer shrink-0"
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
              onClick={() => void handleBackNav()}
              className="p-1.5 rounded-lg bg-white/15 hover:bg-white/25 cursor-pointer"
              aria-label="Quay lại"
            >
              <ArrowLeft className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={handleForwardNav}
              className="p-1.5 rounded-lg bg-white/15 hover:bg-white/25 cursor-pointer"
              aria-label="Đi tiếp"
            >
              <ArrowRight className="w-4 h-4" />
            </button>
            <form onSubmit={handleGo} className="flex-1 min-w-0">
              <input
                ref={urlInputRef}
                type="text"
                value={urlInput}
                onChange={(e) => setUrlInput(e.target.value)}
                className="w-full rounded-xl px-3 py-1.5 text-xs font-mono bg-white/15 border border-white/30 focus:outline-none"
              />
            </form>
            <button
              type="button"
              onClick={handleReloadNav}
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

          {/* One-tap Account Login Shortcuts (persisted in shared CookieManager) */}
          <div className="flex items-center gap-1.5 overflow-x-auto pt-0.5 border-t border-white/15">
            <span className="text-[10px] font-bold opacity-85 inline-flex items-center gap-1 shrink-0">
              <UserCheck className="w-3 h-3 text-emerald-300" />
              Đăng nhập:
            </span>
            {WEB_QUICK_LOGIN_SITES.map((site) => (
              <button
                key={site.id}
                type="button"
                onClick={() => {
                  lastDispatchedNativeUrlRef.current = '';
                  onChangeMode('google', site.url);
                }}
                className="rounded-lg px-2 py-1 text-[10px] font-bold bg-white/15 hover:bg-white/25 text-white whitespace-nowrap shrink-0 cursor-pointer"
              >
                {site.label}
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
                <div className="flex items-center gap-1.5">
                  <span
                    className={`rounded-md px-1.5 py-0.5 text-[10px] font-extrabold text-white shrink-0 ${
                      isMovieMode ? 'bg-indigo-600' : 'bg-emerald-600'
                    }`}
                  >
                    {isMovieMode ? '🎬 Trình Xem Phim' : '🎵 Trình Phát Nhạc'}
                  </span>
                  <h3 className="text-xs font-bold truncate">{displayTitle}</h3>
                </div>
                <p
                  className={`text-[11px] font-bold mt-0.5 ${
                    currentlyActivePlaying ? 'text-emerald-300' : 'text-amber-300'
                  }`}
                >
                  {currentlyActivePlaying
                    ? `Đang phát: ${displayTitle} - ${formatMmSs(currentTime)} / ${formatMmSs(duration)}`
                    : `⏸ Đã dừng: ${displayTitle} - ở ${formatMmSs(currentTime)} / ${formatMmSs(duration)}`}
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
                    {isMovieMode ? 'Dừng phim' : 'Dừng nhạc'}
                  </>
                ) : (
                  <>
                    <Play className="w-3.5 h-3.5" />
                    Phát tiếp
                  </>
                )}
              </button>
            </div>

            {/* Real Interactive Seek Bar + Direct YouTube Volume Control */}
            <div className="rounded-xl p-2.5 bg-black/25 border border-white/15 space-y-2">
              <div className="space-y-1">
                <input
                  type="range"
                  aria-label="Thanh tua media"
                  min={0}
                  max={Math.max(1, Math.floor(duration))}
                  value={Math.min(Math.floor(duration), Math.floor(currentTime))}
                  onChange={(e) => seekUnified(Number(e.target.value))}
                  className="w-full accent-sky-400 cursor-pointer h-1.5"
                />
                <div className="flex items-center justify-between text-[10px] font-mono opacity-90">
                  <span>{formatMmSs(currentTime)}</span>
                  <span>YouTube trọn bài</span>
                  <span>{formatMmSs(duration)}</span>
                </div>
              </div>

              <div className="flex items-center gap-2">
                <span className="text-[10px] font-mono opacity-90 shrink-0">
                  Âm lượng: {musicVolumePercent}%
                </span>
                <input
                  type="range"
                  aria-label="Âm lượng trình phát YouTube"
                  min={0}
                  max={100}
                  value={musicVolumePercent}
                  onChange={(e) => {
                    const nextVol = Number(e.target.value);
                    applyVolume(nextVol);
                    onChangeMusicVolume?.(nextVol);
                    if (isMutedAutoplayRef.current && nextVol > 0) {
                      unMuteAndPlayFullYouTube();
                    }
                  }}
                  className="flex-1 accent-emerald-400 cursor-pointer h-1.5"
                />
              </div>
            </div>

            {duckStatusText && (
              <div className="rounded-xl px-3 py-1.5 text-[11px] font-bold bg-sky-950/70 border border-sky-300/40 text-sky-100">
                {duckStatusText}
              </div>
            )}

            {(isMutedAutoplay || autoplayBlocked) && (
              <button
                type="button"
                onClick={unMuteAndPlayFullYouTube}
                className="w-full lg-btn-3d rounded-2xl px-4 py-2.5 text-xs font-extrabold text-white bg-gradient-to-r from-rose-600 via-red-600 to-orange-500 border border-white/30 shadow-lg flex items-center justify-center gap-2 cursor-pointer"
              >
                <Youtube className="w-4 h-4 shrink-0" />
                {isMutedAutoplay
                  ? '🔊 Đang tự phát không tiếng — Chạm để bật âm thanh YouTube trọn bài'
                  : '▶ Phát trực tiếp YouTube đầy đủ (không cắt 29s)'}
              </button>
            )}

            {/* Dedicated Separate Music (<audio> / Music YT) OR Movie (<video> / Movie YT) Player Viewports */}
            {isMusicMode ? (
              <div className="rounded-2xl p-2 bg-emerald-950/35 border border-emerald-400/30 space-y-2">
                {directMusicUrl ? (
                  <div className="w-full rounded-xl p-3 bg-black/50 border border-emerald-400/25 space-y-2">
                    <div className="flex items-center gap-2.5">
                      <img
                        src={`https://i.ytimg.com/vi/${youtubeVideoId}/hqdefault.jpg`}
                        alt={displayTitle}
                        className={`w-12 h-12 rounded-xl object-cover border border-white/30 ${currentlyActivePlaying ? 'animate-pulse' : ''}`}
                      />
                      <div className="min-w-0">
                        <div className="text-xs font-extrabold text-emerald-200 truncate">{displayTitle}</div>
                        <div className="text-[11px] text-white/75">Trình Phát Nhạc riêng biệt (&lt;audio&gt;)</div>
                      </div>
                    </div>
                    <audio
                      ref={musicAudioRef}
                      src={directMusicUrl}
                      controls
                      autoPlay
                      className="w-full h-10"
                      onPlay={() => {
                        stopMoviePlayerNow();
                        setUserPaused(false);
                        userPausedRef.current = false;
                        setIsPlaying(true);
                      }}
                      onPause={() => {
                        setIsPlaying(false);
                      }}
                      onTimeUpdate={(e) => {
                        const el = e.currentTarget;
                        savedTimeRef.current = el.currentTime || 0;
                        setCurrentTime(el.currentTime || 0);
                        if (Number.isFinite(el.duration) && el.duration > 0) {
                          setDuration(el.duration);
                        }
                      }}
                    />
                  </div>
                ) : (
                  <div
                    onPointerDownCapture={() => {
                      if (isMutedAutoplayRef.current || autoplayBlocked) {
                        unMuteAndPlayFullYouTube();
                      }
                    }}
                    className="w-full aspect-video rounded-xl overflow-hidden bg-black border border-emerald-400/30"
                  >
                    <div ref={ytMountRef} className="w-full h-full" />
                  </div>
                )}
                <div className="flex items-center justify-between gap-2 text-[11px] opacity-90">
                  <span>Trình Phát Nhạc riêng (YouTube trọn bài · tự tắt phim khi phát nhạc)</span>
                  <button
                    type="button"
                    onClick={unMuteAndPlayFullYouTube}
                    className="rounded-lg px-2 py-1 text-[10px] font-bold bg-emerald-600/85 hover:bg-emerald-500 text-white shrink-0 cursor-pointer"
                  >
                    Phát trọn bài Nhạc
                  </button>
                </div>
              </div>
            ) : (
              <div className="rounded-2xl p-2 bg-indigo-950/35 border border-indigo-400/30 space-y-2">
                {directMovieUrl ? (
                  <div className="w-full aspect-video rounded-xl overflow-hidden bg-black border border-indigo-400/30">
                    <video
                      ref={movieVideoRef}
                      src={directMovieUrl}
                      controls
                      autoPlay
                      playsInline
                      className="w-full h-full object-contain"
                      onPlay={() => {
                        stopMusicPlayerNow();
                        setUserPaused(false);
                        userPausedRef.current = false;
                        setIsPlaying(true);
                      }}
                      onPause={() => {
                        setIsPlaying(false);
                      }}
                      onTimeUpdate={(e) => {
                        const el = e.currentTarget;
                        savedTimeRef.current = el.currentTime || 0;
                        setCurrentTime(el.currentTime || 0);
                        if (Number.isFinite(el.duration) && el.duration > 0) {
                          setDuration(el.duration);
                        }
                      }}
                    />
                  </div>
                ) : (
                  <div
                    onPointerDownCapture={() => {
                      if (isMutedAutoplayRef.current || autoplayBlocked) {
                        unMuteAndPlayFullYouTube();
                      }
                    }}
                    className="w-full aspect-video rounded-xl overflow-hidden bg-black border border-indigo-400/30"
                  >
                    <div ref={ytMountRef} className="w-full h-full" />
                  </div>
                )}
                <div className="flex items-center justify-between gap-2 text-[11px] opacity-90">
                  <span>Trình Xem Phim riêng (Màn ảnh rộng · tự tắt nhạc khi mở phim)</span>
                  <button
                    type="button"
                    onClick={unMuteAndPlayFullYouTube}
                    className="rounded-lg px-2 py-1 text-[10px] font-bold bg-indigo-600/85 hover:bg-indigo-500 text-white shrink-0 cursor-pointer"
                  >
                    Phát trọn bộ Phim
                  </button>
                </div>
              </div>
            )}
          </div>
        )}

        {(mode === 'map' || mode === 'osm_offline') && (
          <div className="space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <Icon3D size={32} gradient="linear-gradient(135deg, #34d399, #059669)">
                  <MapPin className="w-4 h-4" />
                </Icon3D>
                <div className="min-w-0">
                  <h3 className="text-xs font-bold truncate">
                    {mode === 'osm_offline' ? 'OpenStreetMap GPS' : query ? `Google Map — ${query}` : 'Google Map — Vị trí của bạn'}
                  </h3>
                  <p className="text-[11px] truncate" style={{ color: theme.textSecondary }}>
                    📍 {areaLabel} (GPS tự động lưu)
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                {onRescanHomeAddress && (
                  <button
                    type="button"
                    onClick={onRescanHomeAddress}
                    disabled={isRescanningHome}
                    className="lg-btn-3d rounded-xl px-2 py-1 text-[11px] font-bold text-white bg-white/20 cursor-pointer disabled:opacity-60"
                    title="Quét lại địa chỉ nhà GPS"
                  >
                    {isRescanningHome ? 'Đang quét...' : 'Định vị lại'}
                  </button>
                )}
                {onStartMapsNavigation ? (
                  <button
                    type="button"
                    onClick={() => onStartMapsNavigation(query || homeAddress || `${lat},${lon}`)}
                    className="lg-btn-3d rounded-xl px-2.5 py-1 text-[11px] font-bold text-white bg-gradient-to-br from-emerald-500 to-teal-700 cursor-pointer"
                  >
                    Dẫn đường Maps
                  </button>
                ) : (
                  <a
                    href={`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(query || homeAddress || `${lat},${lon}`)}`}
                    target="_blank"
                    rel="noreferrer"
                    className="lg-btn-3d rounded-xl px-2.5 py-1 text-[11px] font-bold text-white bg-gradient-to-br from-emerald-500 to-teal-700"
                  >
                    Mở app Map
                  </a>
                )}
              </div>
            </div>

            {isNativeWeb ? (
              <div
                ref={nativeViewportRef}
                className="w-full h-[54vh] min-h-[360px] rounded-2xl overflow-hidden border border-white/25 bg-white flex items-center justify-center text-slate-600 text-xs"
              >
                Đang tải bản đồ trong WebView lưu phiên...
              </div>
            ) : (
              <div className="w-full h-60 rounded-2xl overflow-hidden border border-white/25 bg-slate-900">
                <iframe
                  key={`map-${mode}-${query}-${lat}-${lon}-${reloadTick}`}
                  src={
                    mode === 'osm_offline'
                      ? `https://www.openstreetmap.org/export/embed.html?bbox=${osmBbox}&layer=mapnik`
                      : activeGoogleMapUrl
                  }
                  title="Bản đồ thực tế"
                  className="w-full h-full border-0"
                  loading="lazy"
                />
              </div>
            )}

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
                            : isNativeWeb
                              ? `https://www.tiktok.com/search?q=${encodeURIComponent(query || 'sữa tắm Lifebuoy')}`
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

            {!isFullWeb && !isNativeWeb && (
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

            {isNativeWeb ? (
              <div
                ref={nativeViewportRef}
                className={
                  isFullWeb
                    ? 'flex-1 min-h-0 w-full rounded-none border-0 bg-white flex items-center justify-center text-slate-600 text-xs'
                    : 'w-full h-[54vh] min-h-[380px] rounded-2xl overflow-hidden border border-white/25 bg-white flex items-center justify-center text-slate-600 text-xs'
                }
              >
                Đang mở trực tiếp {commerceChannel} trong WebView (giữ đăng nhập)...
              </div>
            ) : (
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
            )}
          </div>
        )}

        {mode === 'weather' && (
          <div className={isFullWeb ? 'flex-1 min-h-0 flex flex-col w-full' : 'space-y-2'}>
            {!isFullWeb && <h3 className="text-xs font-bold">Radar Thời tiết Realtime · {areaLabel}</h3>}
            {isNativeWeb ? (
              <div
                ref={nativeViewportRef}
                className={
                  isFullWeb
                    ? 'flex-1 min-h-0 w-full rounded-none border-0 bg-slate-900'
                    : 'w-full h-[54vh] min-h-[380px] rounded-2xl overflow-hidden border border-white/25 bg-slate-900'
                }
              />
            ) : (
              <div className={isFullWeb ? 'flex-1 min-h-0 w-full rounded-none border-0' : 'w-full h-72 rounded-2xl overflow-hidden border border-white/25'}>
                <iframe
                  key={`weather-${lat}-${lon}-${reloadTick}`}
                  src={`https://embed.windy.com/embed2.html?lat=${lat}&lon=${lon}&detailLat=${lat}&detailLon=${lon}&zoom=11&level=surface&overlay=rain&product=ecmwf&menu=&message=true&marker=true`}
                  title="Windy Radar Thời Tiết"
                  className="w-full h-full border-0"
                />
              </div>
            )}
          </div>
        )}

        {mode === 'google' && (
          <div className={isFullWeb ? 'flex-1 min-h-0 flex flex-col w-full' : 'space-y-2'}>
            {!isFullWeb && (
              <div className="flex items-center justify-between text-xs">
                <span className="font-bold">
                  {isNativeWeb ? 'Trình duyệt WebView (tự lưu đăng nhập 24/7)' : 'Trình duyệt Tab 4'}
                </span>
                <a href={nativeTargetUrl} target="_blank" rel="noreferrer" className="underline text-sky-200">
                  Mở tab ngoài
                </a>
              </div>
            )}
            {isNativeWeb ? (
              <div
                ref={nativeViewportRef}
                className={
                  isFullWeb
                    ? 'flex-1 min-h-0 w-full rounded-none border-0 bg-white flex items-center justify-center text-slate-600 text-xs'
                    : 'w-full h-[54vh] min-h-[380px] rounded-2xl overflow-hidden border border-white/25 bg-white flex items-center justify-center text-slate-600 text-xs'
                }
              >
                Đang hiển thị trình duyệt lưu phiên đăng nhập...
              </div>
            ) : (
              <div className={isFullWeb ? 'flex-1 min-h-0 w-full rounded-none border-0 bg-white' : 'w-full h-72 rounded-2xl overflow-hidden border border-white/25 bg-white'}>
                <iframe
                  key={`web-${url}-${reloadTick}`}
                  src={url.startsWith('http') ? url : 'https://www.google.com/webhp?igu=1'}
                  title="Tab 4 Web Browser"
                  className="w-full h-full border-0"
                />
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
});
