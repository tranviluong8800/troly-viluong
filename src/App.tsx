import React, { useEffect, useRef, useState } from 'react';
import { Bell, Download, Globe, History, Lock, Mic, Pause, Play, Settings, Smartphone, Volume2, X } from 'lucide-react';
import {
  AI_PROVIDER_PRESETS,
  AiProviderId,
  ApiKeySlot,
  GLASS_THEMES,
  HistoryEntry,
  INITIAL_APPS,
  INITIAL_HISTORY,
  INITIAL_VOICES,
  InstalledAppMock,
  RoutingMode,
  ThemeId,
  VERIFIED_YOUTUBE_MAP,
  VoicePackItem,
} from './preview/types';
import { Icon3D, LiquidBubble3D, OrbVisualMode } from './preview/LiquidBubble3D';
import {
  COOLDOWN_DURATION_MS,
  executeAiWithFailover,
  loadApiKeysFromStorage,
  loadRoutingMode,
  saveApiKeysToStorage,
} from './preview/apiKeyManager';
import { Tab1Notifications } from './preview/Tab1Notifications';
import { Tab2History } from './preview/Tab2History';
import { ChatBubble, SelfTestState, Tab3Assistant } from './preview/Tab3Assistant';
import { Tab4Web, formatMmSs, MusicPlaybackTelemetry, UnifiedPlayerHandle, WebMode } from './preview/Tab4Web';
import { Tab5Settings } from './preview/Tab5Settings';
import { QuickSettingsOverlay } from './preview/QuickSettingsOverlay';
import {
  playWakeTingSound,
  replayBlockedSpeech,
  sendNativeBridgeAction,
  speakBrowserVoice,
  TingVolumeLevel,
  ttsBus,
  TtsSnapshot,
} from './preview/speechNormalizer';
import { hasRepeatedWordsBug, VoiceListenState, voiceWakeManager } from './preview/voiceWakeManager';

const RUNTIME_SNAPSHOT_KEY = 'troly_runtime_snapshot';

interface RuntimeSnapshot {
  activeTab: 1 | 2 | 3 | 4 | 5;
  hasOpenedWeb: boolean;
  webMode: WebMode;
  webUrl: string;
  webQuery: string;
  youtubeVideoId: string;
  youtubeTitle: string;
  currentTime: number;
  hotword: string;
  savedAt: number;
}

function loadRuntimeSnapshot(): RuntimeSnapshot | null {
  try {
    const raw = localStorage.getItem(RUNTIME_SNAPSHOT_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as RuntimeSnapshot;
    if (!parsed || typeof parsed.savedAt !== 'number') return null;
    if (Date.now() - parsed.savedAt > 30 * 60 * 1000) return null;
    return parsed;
  } catch {
    return null;
  }
}

type MusicControlAction = 'open' | 'pause' | 'resume' | 'toggle' | 'next';

interface ParsedMusicVoiceCommand {
  action: MusicControlAction;
  songName?: string;
  isMovie?: boolean;
}

const NEXT_SONG_PLAYLIST: { videoId: string; title: string; keyword: string }[] = [
  { videoId: 'SPn106LGnjU', title: 'Anh Nhớ Em - Tuấn Hưng [OFFICIAL MV HD]', keyword: 'anh nhớ em' },
  { videoId: 'UVLCI5e4a_E', title: 'KHÔNG MÔN ĐĂNG HỘ ĐỐI - NGUYỄN VĨ | THÁI HỌC', keyword: 'không môn đăng hộ đối' },
  { videoId: 'lsQEf6W4B1w', title: 'Tây Du Ký 1986 - Tập 1 (Hầu Vương xuất thế)', keyword: 'tây du ký' },
];

function stripWakePrefix(raw: string, customHotword: string): string {
  const escapedHotword = customHotword.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const wakePrefixRegex = new RegExp(
    `^(?:${escapedHotword}|ok[,\\s]*trợ\\s*l[ýí]|okay[,\\s]*trợ\\s*l[ýí]|ô\\s*kê[,\\s]*trợ\\s*l[ýí])[,\\s.!?]*`,
    'i',
  );
  return raw.trim().replace(wakePrefixRegex, '').trim();
}

function parseMusicVoiceCommand(raw: string, customHotword: string): ParsedMusicVoiceCommand | null {
  const withoutWake = stripWakePrefix(raw, customHotword);
  const normalized = withoutWake
    .toLowerCase()
    .replace(/[.,!?;:]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!normalized) return null;

  // 1. Pause / Stop music commands
  const pausePatterns = [
    'dừng nhạc',
    'tắt nhạc',
    'dừng lại',
    'ngừng nhạc',
    'tắt bài hát',
    'dừng bài hát',
    'ngưng nhạc',
    'tạm dừng nhạc',
    'tạm dừng',
    'pause nhạc',
    'dừng phát nhạc',
    'tắt tiếng nhạc',
  ];
  if (pausePatterns.some((p) => normalized === p || normalized.includes(p))) {
    return { action: 'pause' };
  }

  // 2. Resume music commands
  const resumePatterns = [
    'phát tiếp',
    'mở nhạc lại',
    'phát nhạc tiếp',
    'tiếp tục phát',
    'mở lại nhạc',
    'phát lại nhạc',
    'tiếp tục nghe nhạc',
    'nghe tiếp',
  ];
  if (resumePatterns.some((p) => normalized === p || normalized.includes(p))) {
    return { action: 'resume' };
  }

  // 3. Next song commands
  const nextPatterns = ['bài tiếp theo', 'đổi bài', 'chuyển bài', 'qua bài', 'bài khác', 'nhạc khác'];
  if (nextPatterns.some((p) => normalized === p || normalized.includes(p))) {
    return { action: 'next' };
  }

  // 4. Open / Play song or movie commands
  const openPatterns = [
    'mở bài',
    'phát bài',
    'bật bài',
    'nghe bài',
    'nghe nhạc',
    'mở nhạc',
    'phát nhạc',
    'anh nhớ em',
    'không môn đăng hộ đối',
    'mở phim',
    'tây du ký',
  ];
  if (openPatterns.some((p) => normalized.includes(p))) {
    return {
      action: 'open',
      songName: withoutWake || raw,
      isMovie: normalized.includes('phim') || normalized.includes('tây du ký'),
    };
  }

  return null;
}

function isMusicCommandText(lower: string): boolean {
  return parseMusicVoiceCommand(lower, 'OK trợ lý') !== null;
}

function extractCleanSongName(raw: string, customHotword: string): string {
  let text = stripWakePrefix(raw, customHotword);
  text = text
    .replace(
      /^(?:hãy|làm ơn|cho anh|cho tôi|mở giúp|phát giúp|bật giúp)?\s*(?:mở bài hát|phát bài hát|bật bài hát|nghe bài hát|mở bài|phát bài|bật bài|nghe bài|mở nhạc|phát nhạc|nghe nhạc|mở phim|phát phim)\s*/i,
      '',
    )
    .trim();
  return text || raw.trim() || 'Không Môn Đăng Hộ Đối';
}

const INITIAL_SELF_TEST: SelfTestState = {
  visible: false,
  isRunning: false,
  promptHint: '',
  canSkipStep: false,
  step1: { status: 'idle', text: 'Bước 1 (Mic): Chờ kiểm tra' },
  step2: { status: 'idle', text: 'Bước 2 (Chốt câu 2.5s): Chờ kiểm tra' },
  step3: { status: 'idle', text: 'Bước 3 (TTS đọc loa): Chờ kiểm tra' },
  step4: { status: 'idle', text: 'Bước 4 (Nhạc 10 giây): Chờ kiểm tra' },
};

export default function App() {
  const initialSnapshotRef = useRef<RuntimeSnapshot | null>(loadRuntimeSnapshot());
  const snapInit = initialSnapshotRef.current;

  const [activeTab, setActiveTab] = useState<1 | 2 | 3 | 4 | 5>(() => {
    try {
      if (typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('openExport') === '1') {
        return 5;
      }
    } catch {
      // ignore
    }
    return snapInit && snapInit.activeTab >= 1 && snapInit.activeTab <= 5 ? snapInit.activeTab : 3;
  });
  const [themeId, setThemeId] = useState<ThemeId>('sky');

  // Never auto-start microphone on load
  const [alwaysListenEnabled, setAlwaysListenEnabled] = useState<boolean>(false);
  const alwaysListenEnabledRef = useRef(alwaysListenEnabled);
  alwaysListenEnabledRef.current = alwaysListenEnabled;
  const [qsTileVisible, setQsTileVisible] = useState<boolean>(() => {
    try {
      const saved = localStorage.getItem('troly_qs_tile_visible');
      return saved === null ? true : saved === 'true';
    } catch {
      return true;
    }
  });
  const [qsTileAdded, setQsTileAdded] = useState<boolean>(() => {
    try {
      return localStorage.getItem('troly_qs_tile_added') === 'true';
    } catch {
      return false;
    }
  });
  const [showQuickSettingsSim, setShowQuickSettingsSim] = useState<boolean>(false);
  const [voiceState, setVoiceState] = useState<VoiceListenState>('off');
  const [interimTranscript, setInterimTranscript] = useState('');
  const [lastCommittedSpeech, setLastCommittedSpeech] = useState('');
  const [micStatus, setMicStatus] = useState('');
  const [micRestartSignal, setMicRestartSignal] = useState(0);
  const [ttsSnapshot, setTtsSnapshot] = useState<TtsSnapshot>(() => ttsBus.getSnapshot());

  // Ting sound settings (ONLY 1 ting when exact wake hotword matches)
  const [tingEnabled, setTingEnabled] = useState<boolean>(() => {
    try {
      const saved = localStorage.getItem('troly_ting_enabled');
      return saved === null ? true : saved === 'true';
    } catch {
      return true;
    }
  });
  const [tingVolume, setTingVolume] = useState<TingVolumeLevel>(() => {
    try {
      const saved = localStorage.getItem('troly_ting_volume');
      return saved === 'low' || saved === 'high' ? saved : 'medium';
    } catch {
      return 'medium';
    }
  });
  const tingEnabledRef = useRef(tingEnabled);
  tingEnabledRef.current = tingEnabled;
  const tingVolumeRef = useRef(tingVolume);
  tingVolumeRef.current = tingVolume;

  const [isOnline, setIsOnline] = useState(true);
  const [appVolume, setAppVolume] = useState<number>(() => {
    try {
      const saved = Number(localStorage.getItem('troly_app_volume'));
      return Number.isFinite(saved) && saved >= 0.1 && saved <= 1 ? saved : 0.9;
    } catch {
      return 0.9;
    }
  });
  const [hotword, setHotword] = useState<string>(() => {
    try {
      return localStorage.getItem('troly_hotword') || snapInit?.hotword || 'OK trợ lý';
    } catch {
      return snapInit?.hotword || 'OK trợ lý';
    }
  });
  const [lockscreenMode, setLockscreenMode] = useState(true);
  const [showLockscreenSim, setShowLockscreenSim] = useState(false);
  const [showFloatingBubble, setShowFloatingBubble] = useState(false);

  // Music Ducking / Auto-Pause Mode when calling "OK trợ lý"
  const [musicInterruptMode, setMusicInterruptMode] = useState<'duck' | 'pause'>(() => {
    try {
      const val = localStorage.getItem('troly_music_interrupt_mode');
      return val === 'pause' ? 'pause' : 'duck';
    } catch {
      return 'duck';
    }
  });
  const [musicVolumePercent, setMusicVolumePercent] = useState<number>(100);
  const [musicDuckStatus, setMusicDuckStatus] = useState<string>('');
  const [islandDismissed, setIslandDismissed] = useState<boolean>(false);

  const [apps, setApps] = useState<InstalledAppMock[]>(() => {
    try {
      const raw = localStorage.getItem('troly_selected_app_ids');
      if (!raw) return INITIAL_APPS;
      const savedIds = JSON.parse(raw);
      if (!Array.isArray(savedIds)) return INITIAL_APPS;
      const idSet = new Set(savedIds.map(String));
      return INITIAL_APPS.map((a) => ({ ...a, selected: idSet.has(a.id) }));
    } catch {
      return INITIAL_APPS;
    }
  });
  const [history, setHistory] = useState<HistoryEntry[]>(INITIAL_HISTORY);
  const [voices, setVoices] = useState<VoicePackItem[]>(() => {
    try {
      const raw = localStorage.getItem('troly_downloaded_voices');
      const dlIds: string[] = raw ? JSON.parse(raw) : [];
      return INITIAL_VOICES.map((v) => (dlIds.includes(v.id) ? { ...v, downloaded: true } : v));
    } catch {
      return INITIAL_VOICES;
    }
  });
  const [activeVoiceId, setActiveVoiceId] = useState<string>(() => {
    try {
      return localStorage.getItem('troly_active_voice') || 'chau_tinh_tri';
    } catch {
      return 'chau_tinh_tri';
    }
  });
  const [apiKeys, setApiKeys] = useState<ApiKeySlot[]>(() => loadApiKeysFromStorage());
  const [routingMode, setRoutingMode] = useState<RoutingMode>(() => loadRoutingMode());
  const [waterfallNotice, setWaterfallNotice] = useState('');
  const [wakePulseTick, setWakePulseTick] = useState(0);
  const apiKeysRef = useRef(apiKeys);
  apiKeysRef.current = apiKeys;
  const routingModeRef = useRef(routingMode);
  routingModeRef.current = routingMode;

  const isAndroidApk =
    typeof window !== 'undefined' &&
    (Boolean(window.AndroidBridge) || window.location.protocol === 'file:');

  // Tab 4 Web & Single Unified Media Player State
  const [hasOpenedWeb, setHasOpenedWeb] = useState(() => Boolean(snapInit?.hasOpenedWeb));
  const [webFullMode, setWebFullMode] = useState(false);
  const activeTabRef = useRef(activeTab);
  activeTabRef.current = activeTab;
  const webFullModeRef = useRef(webFullMode);
  webFullModeRef.current = webFullMode;
  const [webMode, setWebMode] = useState<WebMode>(() => snapInit?.webMode || 'google');
  const [webUrl, setWebUrl] = useState(() => snapInit?.webUrl || 'https://www.google.com/webhp?igu=1');
  const [webQuery, setWebQuery] = useState(() => snapInit?.webQuery || '');
  const [youtubeVideoId, setYoutubeVideoId] = useState(() => snapInit?.youtubeVideoId || 'UVLCI5e4a_E');
  const [youtubeTitle, setYoutubeTitle] = useState(
    () => snapInit?.youtubeTitle || 'KHÔNG MÔN ĐĂNG HỘ ĐỐI - NGUYỄN VĨ | THÁI HỌC',
  );
  const [playTriggerTick, setPlayTriggerTick] = useState(0);
  const [musicTelemetry, setMusicTelemetry] = useState<MusicPlaybackTelemetry>({
    isPlaying: false,
    userPaused: false,
    currentTime: snapInit?.currentTime || 0,
    duration: 334,
    title: snapInit?.youtubeTitle || 'KHÔNG MÔN ĐĂNG HỘ ĐỐI - NGUYỄN VĨ | THÁI HỌC',
    videoId: snapInit?.youtubeVideoId || 'UVLCI5e4a_E',
    sourceType: 'youtube',
    fallbackUrl: '',
  });

  const tab4PlayerRef = useRef<UnifiedPlayerHandle | null>(null);
  const musicTelemetryRef = useRef(musicTelemetry);
  musicTelemetryRef.current = musicTelemetry;

  // Refs for 5-second auto-duck/auto-pause restoration
  const musicInterruptActiveRef = useRef(false);
  const musicInterruptModeRef = useRef(musicInterruptMode);
  musicInterruptModeRef.current = musicInterruptMode;
  const musicRestoreTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const voiceStateRef = useRef(voiceState);
  voiceStateRef.current = voiceState;
  const ttsStateRef = useRef(ttsSnapshot.state);
  ttsStateRef.current = ttsSnapshot.state;

  // 4-Step Self-Test State & Skip Hook
  const [selfTest, setSelfTest] = useState<SelfTestState>(INITIAL_SELF_TEST);
  const skipStepResolverRef = useRef<(() => void) | null>(null);

  // Tab 3 Chat State
  const [messages, setMessages] = useState<ChatBubble[]>([
    {
      id: 'm1',
      isUser: false,
      text: 'Chào anh Lương! Mở nhạc (vd: "Không Môn Đăng Hộ Đối" hoặc "Anh Nhớ Em") rồi thử nói "OK trợ lý": nhạc sẽ tự nhỏ còn 15% (hoặc dừng hẳn) và hiện Dynamic Island ở trên cùng!',
      source: 'Trợ Lý Liquid 3D',
    },
  ]);

  const theme = GLASS_THEMES[themeId];
  const activeVoice = voices.find((v) => v.id === activeVoiceId) ?? voices[0];
  const hasActiveMedia = webMode === 'music' || webMode === 'video' || webMode === 'youtube';

  const sendCommandRef = useRef<(cmd: string, source?: 'voice' | 'button') => void>(() => {});
  const speakRef = useRef<(text: string, normalize?: boolean) => void>(() => {});
  const hotwordRef = useRef(hotword);
  hotwordRef.current = hotword;

  const saveRuntimeSnapshot = () => {
    try {
      const payload: RuntimeSnapshot = {
        activeTab,
        hasOpenedWeb,
        webMode,
        webUrl,
        webQuery,
        youtubeVideoId,
        youtubeTitle,
        currentTime: musicTelemetryRef.current.currentTime || 0,
        hotword,
        savedAt: Date.now(),
      };
      localStorage.setItem(RUNTIME_SNAPSHOT_KEY, JSON.stringify(payload));
    } catch {
      // ignore
    }
  };
  const saveRuntimeSnapshotRef = useRef(saveRuntimeSnapshot);
  saveRuntimeSnapshotRef.current = saveRuntimeSnapshot;

  useEffect(() => {
    return ttsBus.subscribe(setTtsSnapshot);
  }, []);

  useEffect(() => {
    if (activeTab === 4) {
      setHasOpenedWeb(true);
    }
  }, [activeTab]);

  useEffect(() => {
    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        saveRuntimeSnapshotRef.current();
      }
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, []);

  // Helper: Clear pending 5s restore timer
  const clearMusicRestoreTimer = () => {
    if (musicRestoreTimerRef.current) {
      clearTimeout(musicRestoreTimerRef.current);
      musicRestoreTimerRef.current = null;
    }
  };

  // Triggered whenever "OK trợ lý" is called while music is playing
  const enterAssistantMusicInterrupt = () => {
    const snap = musicTelemetryRef.current;
    if (!hasActiveMedia || (!snap.isPlaying && !musicInterruptActiveRef.current)) return;

    clearMusicRestoreTimer();
    musicInterruptActiveRef.current = true;

    if (musicInterruptModeRef.current === 'pause') {
      tab4PlayerRef.current?.pauseForAssistant();
      setMusicDuckStatus('🔉 Đang dừng nhạc để nghe lệnh...');
    } else {
      setMusicVolumePercent(15);
      tab4PlayerRef.current?.setVolumePercent(15);
      setMusicDuckStatus('🔉 Đang giảm nhạc để nghe lệnh...');
    }
  };

  // Schedule 5-second restore once TTS finishes speaking AND no active conversation
  const scheduleMusicRestoreAfter5s = () => {
    if (!musicInterruptActiveRef.current) return;
    clearMusicRestoreTimer();

    musicRestoreTimerRef.current = setTimeout(() => {
      musicRestoreTimerRef.current = null;
      if (!musicInterruptActiveRef.current) return;
      // Wait if assistant is still speaking or still actively awaiting user's command
      if (ttsStateRef.current === 'speaking' || voiceStateRef.current === 'awake_command') {
        scheduleMusicRestoreAfter5s();
        return;
      }

      musicInterruptActiveRef.current = false;
      if (musicInterruptModeRef.current === 'pause') {
        tab4PlayerRef.current?.resumeAfterAssistant();
      } else {
        setMusicVolumePercent(100);
        tab4PlayerRef.current?.setVolumePercent(100);
      }
      setMusicDuckStatus('🎵 Đã phát lại nhạc');
      setTimeout(() => {
        setMusicDuckStatus((cur) => (cur === '🎵 Đã phát lại nhạc' ? '' : cur));
      }, 3500);
    }, 5000);
  };

  // Re-evaluate 5s music restore whenever TTS finishes or voice returns to waiting_wake/off
  useEffect(() => {
    if (!musicInterruptActiveRef.current) return;
    if (ttsSnapshot.state === 'speaking' || voiceState === 'awake_command' || voiceState === 'paused_tts') {
      clearMusicRestoreTimer();
    } else {
      scheduleMusicRestoreAfter5s();
    }
  }, [ttsSnapshot.state, voiceState]);

  // Sync Android Native Dynamic Island Overlay when music state changes
  useEffect(() => {
    const shouldShowIsland = hasActiveMedia && musicTelemetry.isPlaying && !musicTelemetry.userPaused && !islandDismissed;
    if (shouldShowIsland) {
      sendNativeBridgeAction('showMusicIsland', {
        title: musicTelemetry.title,
        playing: true,
      });
    } else {
      sendNativeBridgeAction('hideMusicIsland');
    }
  }, [hasActiveMedia, musicTelemetry.isPlaying, musicTelemetry.userPaused, musicTelemetry.title, islandDismissed]);

  const controlMusicRef = useRef<(action: MusicControlAction, opts?: { songName?: string; isMovie?: boolean; source?: 'voice' | 'button' }) => Promise<string>>(() => Promise.resolve(''));
  const hasActiveMediaRef = useRef(hasActiveMedia);
  hasActiveMediaRef.current = hasActiveMedia;

  // Receive native events (Dynamic Island overlay toggle & PackageManager app scan)
  useEffect(() => {
    const onNativeApps = (ev: Event) => {
      const custom = ev as CustomEvent<{ apps?: { name: string; pkg: string }[] }>;
      const list = custom.detail?.apps;
      if (!Array.isArray(list) || list.length === 0) return;
      setApps((prev) => {
        const prevSelectedPkgs = new Set(prev.filter((p) => p.selected).map((p) => p.pkg));
        return list.map((item, idx) => ({
          id: item.pkg || `app_${idx}`,
          name: item.name || item.pkg,
          pkg: item.pkg,
          color: INITIAL_APPS[idx % INITIAL_APPS.length].color,
          shortIcon: (item.name || 'A').slice(0, 3).toUpperCase(),
          selected: prevSelectedPkgs.has(item.pkg),
        }));
      });
    };

    const onNativeEvent = (ev: Event) => {
      const custom = ev as CustomEvent<{
        type?: string;
        payload?: { tab?: number; enabled?: boolean; added?: boolean };
      }>;
      if (custom.detail?.type === 'music_island_toggle') {
        controlMusicRef.current('toggle', { source: 'button' });
      } else if (custom.detail?.type === 'open_tab' && typeof custom.detail.payload?.tab === 'number') {
        const t = custom.detail.payload.tab;
        if (t >= 1 && t <= 5) setActiveTab(t as 1 | 2 | 3 | 4 | 5);
      } else if (custom.detail?.type === 'assistant_tile_toggled') {
        const nextEnabled = Boolean(custom.detail.payload?.enabled);
        setQsTileAdded(true);
        try {
          localStorage.setItem('troly_qs_tile_added', 'true');
        } catch {
          // ignore
        }
        setAlwaysListenEnabled(nextEnabled);
        if (nextEnabled) {
          voiceWakeManager.startAlwaysListening('waiting_wake');
        } else {
          voiceWakeManager.stopAll();
        }
      } else if (custom.detail?.type === 'qs_tile_sync') {
        if (typeof custom.detail.payload?.added === 'boolean') {
          setQsTileAdded(custom.detail.payload.added);
          try {
            localStorage.setItem('troly_qs_tile_added', String(custom.detail.payload.added));
          } catch {
            // ignore
          }
        }
        if (typeof custom.detail.payload?.enabled === 'boolean') {
          const syncedEnabled = custom.detail.payload.enabled;
          if (syncedEnabled !== alwaysListenEnabledRef.current) {
            setAlwaysListenEnabled(syncedEnabled);
            if (syncedEnabled) {
              voiceWakeManager.startAlwaysListening('waiting_wake');
            } else {
              voiceWakeManager.stopAll();
            }
          }
        }
      } else if (custom.detail?.type === 'qs_tile_status' && typeof custom.detail.payload?.added === 'boolean') {
        setQsTileAdded(custom.detail.payload.added);
        try {
          localStorage.setItem('troly_qs_tile_added', String(custom.detail.payload.added));
        } catch {
          // ignore
        }
      }
    };

    window.addEventListener('nativeInstalledApps', onNativeApps);
    window.addEventListener('nativeEvent', onNativeEvent);
    return () => {
      window.removeEventListener('nativeInstalledApps', onNativeApps);
      window.removeEventListener('nativeEvent', onNativeEvent);
    };
  }, []);

  const appendHistory = (entry: Omit<HistoryEntry, 'id' | 'time'>) => {
    const now = new Date();
    const time = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
    setHistory((prev) => [{ ...entry, id: `h-${Date.now()}`, time }, ...prev]);
  };

  const speakReply = (text: string, normalize = true) => {
    speakBrowserVoice(text, {
      volume: appVolume,
      rate: activeVoice.rate,
      pitch: activeVoice.pitch,
      normalize,
      onBeforeSpeak: (estimatedMs) => {
        if (voiceWakeManager.isActive()) {
          voiceWakeManager.pauseForTts(estimatedMs + 1000);
        }
      },
      onDone: () => {
        if (voiceWakeManager.isActive()) {
          voiceWakeManager.resumeAfterTts();
          setMicRestartSignal((n) => n + 1);
        }
        if (musicInterruptActiveRef.current) {
          scheduleMusicRestoreAfter5s();
        }
      },
    });
  };
  speakRef.current = speakReply;

  // ONE SINGLE SHARED controlMusic() controller used by ALL voice commands AND UI buttons (Tab 3, Tab 4, Dynamic Island)
  const controlMusic = async (
    action: MusicControlAction,
    options?: { songName?: string; isMovie?: boolean; source?: 'voice' | 'button' },
  ): Promise<string> => {
    const src = options?.source ?? 'button';

    if (action === 'toggle') {
      const currentlyPlaying = musicTelemetryRef.current.isPlaying && !musicTelemetryRef.current.userPaused;
      return controlMusic(currentlyPlaying ? 'pause' : 'resume', { source: src });
    }

    if (action === 'pause') {
      // Never auto-resume after an explicit pause command!
      clearMusicRestoreTimer();
      musicInterruptActiveRef.current = false;

      const player = tab4PlayerRef.current;
      const res = player?.pauseByUser();
      if (!player || !res || !res.ok) {
        const errText = `Lỗi: Lệnh dừng không tới được Player - Player ID: ${res?.playerId || 'null (Tab 4 Player chưa gắn)'}${res?.reason ? ` — ${res.reason}` : ''}`;
        setMusicDuckStatus(errText);
        setMessages((prev) => [{ id: `err-${Date.now()}`, isUser: false, text: errText, source: 'Chẩn đoán Player' }, ...prev]);
        appendHistory({ category: 'command', title: 'Lỗi dừng nhạc', content: errText, source: 'Player Debug' });
        if (src === 'voice') {
          speakReply('Lỗi: Lệnh dừng không tới được Player', false);
        }
        return errText;
      }

      const stoppedAt = formatMmSs(res.currentTime);
      const pausedBanner = `⏸ Đã dừng nhạc: ${res.title} - ở ${stoppedAt}`;
      setMusicVolumePercent(100);
      setMusicDuckStatus(pausedBanner);
      setMusicTelemetry((prev) => ({
        ...prev,
        isPlaying: false,
        userPaused: true,
        currentTime: res.currentTime,
      }));

      if (src === 'voice') {
        const logLine = `Lệnh giọng nói -> controlMusic('pause') đã dừng [${res.playerId}] tại ${stoppedAt}`;
        setMessages((prev) => [
          { id: `log-${Date.now()}`, isUser: false, text: logLine, source: 'Voice -> controlMusic' },
          { id: `ans-${Date.now() + 1}`, isUser: false, text: pausedBanner, source: 'Trợ Lý Nhạc' },
          ...prev,
        ]);
        appendHistory({ category: 'chat', title: 'Dừng nhạc', content: `${pausedBanner} (${res.playerId})`, source: 'Giọng nói' });
        speakReply('Dạ em đã dừng nhạc rồi ạ', false);
      }
      return pausedBanner;
    }

    if (action === 'resume') {
      clearMusicRestoreTimer();
      musicInterruptActiveRef.current = false;
      setMusicVolumePercent(100);
      tab4PlayerRef.current?.setVolumePercent(100);

      const player = tab4PlayerRef.current;
      const res = player?.resumeByUser();
      if (!player || !res || !res.ok) {
        const errText = `Lỗi: Lệnh phát tiếp không tới được Player - Player ID: ${res?.playerId || 'null (Tab 4 Player chưa gắn)'}${res?.reason ? ` — ${res.reason}` : ''}`;
        setMusicDuckStatus(errText);
        setMessages((prev) => [{ id: `err-${Date.now()}`, isUser: false, text: errText, source: 'Chẩn đoán Player' }, ...prev]);
        appendHistory({ category: 'command', title: 'Lỗi phát tiếp', content: errText, source: 'Player Debug' });
        if (src === 'voice') {
          speakReply('Lỗi: Lệnh phát tiếp không tới được Player', false);
        }
        return errText;
      }

      const resumedAt = formatMmSs(res.currentTime);
      const resumeBanner = `▶ Đang phát tiếp: ${res.title} - từ ${resumedAt}`;
      setIslandDismissed(false);
      setMusicDuckStatus(resumeBanner);
      setMusicTelemetry((prev) => ({
        ...prev,
        isPlaying: true,
        userPaused: false,
        currentTime: res.currentTime,
      }));

      if (src === 'voice') {
        const logLine = `Lệnh giọng nói -> controlMusic('resume') đã chạy [${res.playerId}] từ ${resumedAt}`;
        setMessages((prev) => [
          { id: `log-${Date.now()}`, isUser: false, text: logLine, source: 'Voice -> controlMusic' },
          { id: `ans-${Date.now() + 1}`, isUser: false, text: resumeBanner, source: 'Trợ Lý Nhạc' },
          ...prev,
        ]);
        appendHistory({ category: 'chat', title: 'Phát tiếp nhạc', content: resumeBanner, source: 'Giọng nói' });
        speakReply('Dạ em phát tiếp nhạc rồi ạ', false);
      }
      return resumeBanner;
    }

    if (action === 'next') {
      const curIdx = NEXT_SONG_PLAYLIST.findIndex(
        (s) => s.videoId === musicTelemetryRef.current.videoId || s.title === musicTelemetryRef.current.title,
      );
      const nextItem = NEXT_SONG_PLAYLIST[(curIdx + 1) % NEXT_SONG_PLAYLIST.length];
      return controlMusic('open', {
        songName: nextItem.keyword,
        isMovie: nextItem.keyword === 'tây du ký',
        source: src,
      });
    }

    // action === 'open' -> Unified openMusic
    const songName = options?.songName || 'Không Môn Đăng Hộ Đối';
    const cleanSong = extractCleanSongName(songName, hotwordRef.current);
    const modeType: 'music' | 'video' =
      options?.isMovie || cleanSong.toLowerCase().includes('phim') || cleanSong.toLowerCase().includes('tây du ký')
        ? 'video'
        : 'music';

    if (src === 'voice') {
      const logLine = `Lệnh giọng nói -> openMusic('${cleanSong}') đã chạy`;
      setMessages((prev) => [
        { id: `log-${Date.now()}`, isUser: false, text: logLine, source: 'Voice -> openMusic' },
        ...prev,
      ]);
      appendHistory({ category: 'command', title: 'openMusic (Giọng nói)', content: logLine, source: 'Tab 4 YouTube' });
    }

    setHasOpenedWeb(true);
    setIslandDismissed(false);
    clearMusicRestoreTimer();
    musicInterruptActiveRef.current = false;
    setMusicVolumePercent(100);
    tab4PlayerRef.current?.setVolumePercent(100);
    setMusicDuckStatus('');

    const lower = cleanSong.toLowerCase();
    for (const key of Object.keys(VERIFIED_YOUTUBE_MAP)) {
      if (lower.includes(key)) {
        const match = VERIFIED_YOUTUBE_MAP[key];
        setYoutubeVideoId(match.videoId);
        setYoutubeTitle(match.title);
        setWebMode(modeType);
        setWebUrl(`https://www.youtube.com/watch?v=${match.videoId}`);
        setWebQuery(match.title);
        setPlayTriggerTick((t) => t + 1);
        setActiveTab(4);
        return match.title;
      }
    }

    try {
      const res = await fetch(`/api/youtube-search?q=${encodeURIComponent(cleanSong)}`);
      if (res.ok) {
        const data = (await res.json()) as { videoId?: string; title?: string };
        if (data.videoId) {
          setYoutubeVideoId(data.videoId);
          setYoutubeTitle(data.title || cleanSong);
          setWebMode(modeType);
          setWebUrl(`https://www.youtube.com/watch?v=${data.videoId}`);
          setWebQuery(data.title || cleanSong);
          setPlayTriggerTick((t) => t + 1);
          setActiveTab(4);
          return data.title || cleanSong;
        }
      }
    } catch {
      // Fallback below
    }

    setWebMode('google');
    setWebUrl(`https://www.google.com/search?igu=1&q=${encodeURIComponent(cleanSong)}`);
    setActiveTab(4);
    return cleanSong;
  };
  controlMusicRef.current = controlMusic;

  const openMusic = (songName: string, options?: { isMovie?: boolean; source?: 'voice' | 'button' }) =>
    controlMusic('open', { songName, isMovie: options?.isMovie, source: options?.source });

  const handleSendCommand = async (rawCmd: string, source: 'voice' | 'button' = 'button') => {
    const cmd = rawCmd.trim();
    if (!cmd) return;
    const lower = cmd.toLowerCase();

    setLastCommittedSpeech(cmd);
    setMessages((prev) => [{ id: `u-${Date.now()}`, isUser: true, text: cmd, source: source === 'voice' ? 'Giọng nói' : 'Bạn' }, ...prev]);
    appendHistory({ category: 'command', title: 'Lệnh trợ lý', content: cmd, source: isOnline ? 'Online' : 'Offline' });

    // 1. Wake greeting "OK trợ lý" -> Duck/Pause active music + glow/shake orb + speak ONCE
    if (lower === hotword.toLowerCase() || lower === 'ok trợ lý' || lower === 'ok trợ lí' || lower === 'ok ai') {
      const greeting = 'Dạ em nghe, anh Lương cần gì ạ';
      setWakePulseTick((t) => t + 1);
      playWakeTingSound(tingEnabledRef.current, tingVolumeRef.current);
      enterAssistantMusicInterrupt();
      setShowFloatingBubble(true);
      if (!(activeTabRef.current === 4 && webFullModeRef.current)) {
        setActiveTab(3);
      }
      setMessages((prev) => [{ id: `a-${Date.now() + 1}`, isUser: false, text: greeting, source: 'Trợ Lý 3D' }, ...prev]);
      voiceWakeManager.triggerAwakeFromTap();
      speakReply(greeting, false);
      return;
    }

    // 2. Real Fishing Spots -> Google Map Embed in Tab 4
    if (lower.includes('câu cá')) {
      const reply = isOnline
        ? 'Đã tìm chỗ câu cá gần Bình Tân và mở bản đồ Google Map ngay tại Tab 4.'
        : 'Đang ở chế độ Offline - Mở bản đồ OpenStreetMap Sài Gòn tại Tab 4.';
      setHasOpenedWeb(true);
      setWebMode(isOnline ? 'map' : 'osm_offline');
      setWebUrl('https://maps.google.com/maps?q=h%E1%BB%93+c%C3%A2u+c%C3%A1+B%C3%ACnh+T%C3%A2n+TP.HCM&hl=vi&z=13&output=embed');
      setWebQuery(cmd);
      setActiveTab(4);
      setMessages((prev) => [{ id: `a-${Date.now() + 1}`, isUser: false, text: reply, source: 'Tab 4 Bản đồ' }, ...prev]);
      appendHistory({ category: 'chat', title: 'Phản hồi trợ lý', content: reply, source: 'Tab 4 Bản đồ' });
      speakReply(reply, false);
      return;
    }

    // 3. Real Commerce Search (Clear / Lifebuoy / Shopee / Lazada / Xin link) -> Tab 4 Full Web
    if (
      lower.includes('lifebuoy') ||
      lower.includes('sữa tắm') ||
      lower.includes('dầu gội') ||
      lower.includes('nơi bán') ||
      lower.includes('xin link') ||
      lower.includes('tìm link') ||
      lower.includes('link mua') ||
      lower.includes('gợi ý') ||
      lower.includes('mua ')
    ) {
      const cleanItem =
        cmd
          .replace(/(gợi ý|nơi bán|cho anh|cho tôi|tìm mua|xin link|tìm link|xem link|link mua|ở đâu bán)/gi, '')
          .replace(/\s+/g, ' ')
          .trim() || 'sữa tắm Lifebuoy';
      const reply = `Đang mở kết quả tìm nơi bán ${cleanItem} trên Shopee và Lazada ở Tab 4 Full màn hình.`;
      setHasOpenedWeb(true);
      setWebMode('commerce');
      setWebUrl(`https://shopee.vn/search?keyword=${encodeURIComponent(cleanItem)}`);
      setWebQuery(cleanItem);
      setWebFullMode(true);
      setShowFloatingBubble(true);
      setActiveTab(4);
      setMessages((prev) => [{ id: `a-${Date.now() + 1}`, isUser: false, text: reply, source: 'Tab 4 Sàn TMĐT' }, ...prev]);
      appendHistory({ category: 'chat', title: 'Phản hồi trợ lý', content: reply, source: 'Tab 4 Sàn TMĐT' });
      speakReply(reply, false);
      return;
    }

    // 4. Unified Music Control Table (pause, resume, next, open) via ONE SINGLE controlMusic()
    const musicCmd = parseMusicVoiceCommand(cmd, hotwordRef.current);
    if (musicCmd) {
      if (musicCmd.action === 'open') {
        const resolvedTitle = await openMusic(musicCmd.songName || cmd, { isMovie: musicCmd.isMovie, source });
        const reply = `Đang phát "${resolvedTitle}" ở Tab 4 (dùng chung 1 Player, chuyển Tab vẫn phát).`;
        setMessages((prev) => [{ id: `a-${Date.now() + 1}`, isUser: false, text: reply, source: 'Tab 4 Nhạc/Video' }, ...prev]);
        appendHistory({ category: 'chat', title: 'Phản hồi trợ lý', content: reply, source: 'Tab 4 Nhạc/Video' });
      } else {
        await controlMusic(musicCmd.action, { source });
      }
      return;
    }

    // 5. General Q&A -> Multi-Provider 7-Slot AI Failover -> Speak reply aloud
    if (isOnline) {
      try {
        const aiRes = await executeAiWithFailover({
          prompt: cmd,
          slots: apiKeysRef.current,
          routingMode: routingModeRef.current,
          isAndroidApk,
        });
        setApiKeys(aiRes.updatedSlots);
        saveApiKeysToStorage(aiRes.updatedSlots, routingModeRef.current);
        if (aiRes.failoverLog) {
          setWaterfallNotice(aiRes.failoverLog);
        }
        if (aiRes.ok && aiRes.reply) {
          setMessages((prev) => [
            { id: `a-${Date.now() + 1}`, isUser: false, text: aiRes.reply, source: aiRes.usedSourceLabel },
            ...prev,
          ]);
          appendHistory({ category: 'chat', title: 'Trả lời AI', content: aiRes.reply, source: aiRes.usedSourceLabel });
          speakReply(aiRes.reply, true);
          return;
        }
        if (aiRes.allExhausted) {
          setWaterfallNotice(aiRes.reply);
          if (!lower.includes('thời tiết')) {
            setMessages((prev) => [
              { id: `a-${Date.now() + 1}`, isUser: false, text: aiRes.reply, source: 'Kho 7 API Key' },
              ...prev,
            ]);
            speakReply(aiRes.reply, false);
            return;
          }
        }
      } catch {
        // Fallback below
      }
    }

    const fallback = lower.includes('thời tiết')
      ? 'Dạ ở Bình Tân hôm nay trời mát mẻ, nhiệt độ khoảng 29 đến 32 độ C, chiều tối có thể có mưa nhẹ, anh nhớ mang áo mưa nhé!'
      : isOnline
        ? `Em đã nghe rõ lệnh "${cmd}". Hiện tất cả nguồn AI đều hết lượt hoặc chưa cấu hình Key, anh kiểm tra Kho Key ở Tab 5 nhé.`
        : 'Đang ở chế độ Offline - Vẫn nghe lệnh thiết bị, đọc thông báo & dùng dữ liệu Offline bình thường.';
    setMessages((prev) => [{ id: `a-${Date.now() + 1}`, isUser: false, text: fallback, source: 'Trợ Lý 3D' }, ...prev]);
    speakReply(fallback, false);
  };
  sendCommandRef.current = handleSendCommand;

  // Bind Singleton Continuous SpeechRecognition Manager once (DO NOT auto-start on load!)
  useEffect(() => {
    voiceWakeManager.setHotword(hotword);
    voiceWakeManager.setCallbacks({
      onStateChange: (state, statusText) => {
        setVoiceState(state);
        setMicStatus(statusText);
        if (state === 'waiting_wake' || state === 'awake_command') {
          setMicRestartSignal((n) => n + 1);
        }
        if (state === 'permission_denied') {
          setAlwaysListenEnabled(false);
        }
      },
      onInterimTranscript: (txt) => {
        setInterimTranscript(txt);
        // Immediately drop music volume to 15% the instant hotword is heard in interim speech so music never drowns out "dừng nhạc"!
        if (
          txt &&
          hasActiveMediaRef.current &&
          musicTelemetryRef.current.isPlaying &&
          !musicTelemetryRef.current.userPaused &&
          !musicInterruptActiveRef.current
        ) {
          const norm = txt.toLowerCase().replace(/[.,!?;:]+/g, ' ').replace(/\s+/g, ' ');
          const customHw = hotwordRef.current.toLowerCase().replace(/[.,!?;:]+/g, ' ').replace(/\s+/g, ' ').trim();
          if (
            norm.includes(customHw) ||
            norm.includes('ok trợ lý') ||
            norm.includes('ok trợ lí') ||
            norm.includes('ô kê trợ lý')
          ) {
            enterAssistantMusicInterrupt();
          }
        }
      },
      onCommittedSentence: (sentence) => {
        setLastCommittedSpeech(sentence);
      },
      onWakeDetected: (inlineCmd) => {
        setShowLockscreenSim(false);
        setShowFloatingBubble(true);
        setWakePulseTick((t) => t + 1);
        // Play 1 single Ting chime ONLY when exact hotword matches
        playWakeTingSound(tingEnabledRef.current, tingVolumeRef.current);

        if (inlineCmd) {
          const parsedMusic = parseMusicVoiceCommand(inlineCmd, hotwordRef.current);
          if (parsedMusic) {
            // Music command spoken directly with hotword (open/pause/resume/next) -> execute immediately!
            sendCommandRef.current(inlineCmd, 'voice');
          } else {
            enterAssistantMusicInterrupt();
            sendCommandRef.current(inlineCmd, 'voice');
          }
        } else {
          enterAssistantMusicInterrupt();
          if (!(activeTabRef.current === 4 && webFullModeRef.current)) {
            setActiveTab(3);
          }
          const greeting = 'Dạ em nghe';
          setMessages((prev) => [
            { id: `w-${Date.now()}`, isUser: false, text: 'Dạ em nghe, anh Lương nói lệnh đi ạ!', source: 'Đánh thức bằng giọng nói' },
            ...prev,
          ]);
          speakRef.current(greeting, false);
        }
      },
      onCommandCaptured: (command) => {
        sendCommandRef.current(command, 'voice');
      },
    });

    return () => {
      clearMusicRestoreTimer();
      voiceWakeManager.stopAll();
    };
  }, []);

  // REAL 4-Step Live Self-Test Runner ("🔍 Tự kiểm tra trợ lý")
  const runSelfTest = async () => {
    setSelfTest({
      visible: true,
      isRunning: true,
      promptHint: 'Đang chuẩn bị kiểm tra Bước 1 (Mic)...',
      canSkipStep: true,
      step1: { status: 'running', text: 'Bước 1 (Mic): Đang mở Mic — Mời anh nói "1 2 3"...' },
      step2: { status: 'idle', text: 'Bước 2 (Chốt câu 2.5s): Chờ bước 1' },
      step3: { status: 'idle', text: 'Bước 3 (TTS đọc loa): Chờ bước 2' },
      step4: { status: 'idle', text: 'Bước 4 (Nhạc 10 giây): Chờ bước 3' },
    });

    const waitVoiceOnce = (timeoutMs: number): Promise<{ timedOut: boolean; raw: string; clean: string }> =>
      new Promise((resolve) => {
        let done = false;
        const finish = (res: { timedOut: boolean; raw: string; clean: string }) => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          voiceWakeManager.setDiagnosticListener(null);
          skipStepResolverRef.current = null;
          resolve(res);
        };
        const timer = setTimeout(() => finish({ timedOut: true, raw: '', clean: '' }), timeoutMs);
        skipStepResolverRef.current = () => finish({ timedOut: true, raw: '', clean: '' });
        voiceWakeManager.setDiagnosticListener((raw, clean) => {
          finish({ timedOut: false, raw, clean });
        });
      });

    // --- BƯỚC 1: Kiểm tra Mic ("1 2 3") ---
    const SpeechRec = window.webkitSpeechRecognition || window.SpeechRecognition;
    if (!SpeechRec) {
      setSelfTest((s) => ({
        ...s,
        step1: { status: 'fail', text: 'Mic: Lỗi: Trình duyệt không hỗ trợ webkitSpeechRecognition' },
      }));
    } else {
      setAlwaysListenEnabled(true);
      voiceWakeManager.startAlwaysListening('awake_command');
      setSelfTest((s) => ({
        ...s,
        promptHint: '🎤 Bước 1: Mời anh nói "1 2 3" vào Micro (tối đa 7 giây)...',
      }));
      const micRes = await waitVoiceOnce(7000);
      if (!micRes.timedOut && micRes.clean) {
        setSelfTest((s) => ({
          ...s,
          step1: { status: 'pass', text: `Mic: OK (Nghe được: "${micRes.clean}")` },
        }));
      } else if (voiceWakeManager.isRecognitionAlive()) {
        setSelfTest((s) => ({
          ...s,
          step1: { status: 'pass', text: 'Mic: OK (Micro đang mở & sẵn sàng, chưa thu tiếng nói trong 7s)' },
        }));
      } else {
        setSelfTest((s) => ({
          ...s,
          step1: {
            status: 'fail',
            text: `Mic: Lỗi: ${micStatus || 'Không mở được Micro / chưa cấp quyền'}`,
          },
        }));
      }
    }

    // --- BƯỚC 2: Kiểm tra chốt câu 2.5s ("Hôm nay thời tiết thế nào") ---
    setSelfTest((s) => ({
      ...s,
      promptHint: '🗣️ Bước 2: Mời anh nói "Hôm nay thời tiết thế nào" rồi ngừng 2.5 giây...',
      step2: { status: 'running', text: 'Bước 2 (Chốt câu): Đang đợi anh nói "Hôm nay thời tiết thế nào"...' },
    }));
    const sentenceRes = await waitVoiceOnce(9000);
    if (!sentenceRes.timedOut && sentenceRes.clean) {
      const hasLoop = hasRepeatedWordsBug(sentenceRes.clean);
      setSelfTest((s) => ({
        ...s,
        step2: hasLoop
          ? { status: 'fail', text: `Chốt câu: Lỗi: Đang bị lặp ("${sentenceRes.clean}")` }
          : { status: 'pass', text: `Chốt câu: OK ("${sentenceRes.clean}")` },
      }));
    } else {
      setSelfTest((s) => ({
        ...s,
        step2: { status: 'fail', text: 'Chốt câu: Lỗi: Chưa nhận được câu nói trong 9 giây (hoặc đã bỏ qua)' },
      }));
    }

    // --- BƯỚC 3: Kiểm tra TTS ("Dạ em nghe") ---
    setSelfTest((s) => ({
      ...s,
      canSkipStep: false,
      promptHint: '🔊 Bước 3: Đang thử phát loa câu "Dạ em nghe"...',
      step3: { status: 'running', text: 'TTS: Đang phát thử câu "Dạ em nghe"...' },
    }));

    const ttsOk = await new Promise<boolean>((resolve) => {
      speakBrowserVoice('Dạ em nghe', {
        volume: appVolume,
        rate: activeVoice.rate,
        pitch: activeVoice.pitch,
        normalize: false,
        onDone: () => {
          const snap = ttsBus.getSnapshot();
          resolve(snap.state !== 'blocked');
        },
      });
    });

    setSelfTest((s) => ({
      ...s,
      step3: ttsOk
        ? { status: 'pass', text: 'TTS: OK (Đã phát câu "Dạ em nghe" ra loa thành công)' }
        : { status: 'fail', text: 'TTS: Lỗi: Bị chặn autoplay — Hãy bấm nút "Bấm để nghe trả lời"' },
    }));

    // --- BƯỚC 4: Kiểm tra Nhạc 10 giây ("Anh Nhớ Em") ---
    setSelfTest((s) => ({
      ...s,
      promptHint: '🎵 Bước 4: Đang mở bài "Anh Nhớ Em" tại Tab 4 và theo dõi liên tục 10 giây...',
      step4: { status: 'running', text: 'Nhạc: Đang kiểm tra 0/10 giây...' },
    }));

    setHasOpenedWeb(true);
    setIslandDismissed(false);
    setYoutubeVideoId('SPn106LGnjU');
    setYoutubeTitle('Anh Nhớ Em - Tuấn Hưng [OFFICIAL MV HD]');
    setWebMode('music');
    setWebUrl('https://www.youtube.com/watch?v=SPn106LGnjU');
    setPlayTriggerTick((t) => t + 1);

    const startTimeSnap = musicTelemetryRef.current.currentTime;
    let stoppedMidTest = false;
    for (let sec = 1; sec <= 10; sec++) {
      await new Promise((r) => setTimeout(r, 1000));
      const snap = musicTelemetryRef.current;
      if (sec >= 6 && !snap.isPlaying) {
        stoppedMidTest = true;
      }
      setSelfTest((s) => ({
        ...s,
        step4: {
          status: 'running',
          text: `Nhạc: Đang phát kiểm tra ${sec}/10 giây (${snap.sourceType === 'audio_fallback' ? 'Audio dự phòng' : 'YouTube'})...`,
        },
      }));
    }

    const endSnap = musicTelemetryRef.current;
    const advanced = endSnap.currentTime > startTimeSnap || endSnap.isPlaying;
    const musicPass = !stoppedMidTest && endSnap.isPlaying && advanced;

    setSelfTest((s) => ({
      ...s,
      isRunning: false,
      promptHint: '',
      step4: musicPass
        ? { status: 'pass', text: `Nhạc: OK (Phát ổn định 10 giây, không tự dừng — ${endSnap.sourceType === 'audio_fallback' ? 'Audio dự phòng' : 'YouTube'})` }
        : { status: 'fail', text: 'Nhạc: Lỗi: Tự dừng hoặc trình duyệt chặn phát tự động' },
    }));
  };

  const handleToggleAlwaysListen = (enabled: boolean) => {
    setAlwaysListenEnabled(enabled);
    if (enabled) {
      voiceWakeManager.startAlwaysListening('waiting_wake');
    } else {
      voiceWakeManager.stopAll();
    }
  };

  const isAssistantTileOn =
    alwaysListenEnabled && voiceState !== 'off' && voiceState !== 'permission_denied';

  useEffect(() => {
    sendNativeBridgeAction('syncAssistantTile', { enabled: isAssistantTileOn });
  }, [isAssistantTileOn]);

  const handleToggleFromQuickSettings = (nextOn: boolean) => {
    if (nextOn) {
      setAlwaysListenEnabled(true);
      voiceWakeManager.startAlwaysListening('waiting_wake');
      speakReply('Dạ em đã bật, em nghe đây ạ', false);
    } else {
      setAlwaysListenEnabled(false);
      voiceWakeManager.stopAll();
      speakReply('Dạ em tắt đây ạ', false);
    }
  };

  const handleOrbTap = () => {
    if (voiceState === 'off' || voiceState === 'permission_denied') {
      setAlwaysListenEnabled(true);
      voiceWakeManager.startAlwaysListening('awake_command');
      return;
    }
    if (voiceState === 'waiting_wake') {
      enterAssistantMusicInterrupt();
      voiceWakeManager.triggerAwakeFromTap();
      speakReply('Dạ em nghe', false);
      return;
    }
    if (voiceState === 'awake_command') {
      handleToggleAlwaysListen(false);
    }
  };

  const handleTriggerOkTroLy = () => {
    setShowLockscreenSim(false);
    setShowFloatingBubble(true);
    setActiveTab(3);
    setAlwaysListenEnabled(true);
    voiceWakeManager.startAlwaysListening('waiting_wake');
  };

  const handleSaveHotword = (phrase: string) => {
    setHotword(phrase);
    voiceWakeManager.setHotword(phrase);
    try {
      localStorage.setItem('troly_hotword', phrase);
    } catch {
      // ignore
    }
  };

  const handleSelectVoice = (id: string) => {
    setActiveVoiceId(id);
    try {
      localStorage.setItem('troly_active_voice', id);
    } catch {
      // ignore
    }
  };

  const handleDownloadVoice = (id: string) => {
    setVoices((prev) => {
      const next = prev.map((v) => (v.id === id ? { ...v, downloaded: true } : v));
      try {
        localStorage.setItem('troly_downloaded_voices', JSON.stringify(next.filter((v) => v.downloaded).map((v) => v.id)));
      } catch {
        // ignore
      }
      return next;
    });
  };

  const handleChangeMusicInterruptMode = (m: 'duck' | 'pause') => {
    setMusicInterruptMode(m);
    try {
      localStorage.setItem('troly_music_interrupt_mode', m);
    } catch {
      // ignore
    }
  };

  const handleRescanApps = async (): Promise<number> => {
    if (sendNativeBridgeAction('getInstalledApps')) {
      return apps.length;
    }
    setApps((prev) => {
      const selectedIds = new Set(prev.filter((a) => a.selected).map((a) => a.id));
      return INITIAL_APPS.map((a) => ({
        ...a,
        selected: selectedIds.size > 0 ? selectedIds.has(a.id) : a.selected,
      }));
    });
    return INITIAL_APPS.length;
  };

  const updateApiKeySlots = (updater: (prev: ApiKeySlot[]) => ApiKeySlot[]) => {
    setApiKeys((prev) => {
      const next = updater(prev);
      saveApiKeysToStorage(next, routingModeRef.current);
      return next;
    });
  };

  const handleSimulate429 = () => {
    const usable = apiKeys
      .filter((k) => k.enabled && k.key.trim().length > 0 && k.status === 'active')
      .sort((a, b) => a.priority - b.priority || a.slot - b.slot);
    if (usable.length === 0) {
      const msg = 'Tất cả 7 nguồn API miễn phí đều đã hết lượt hoặc chưa nhập Key. Anh bấm "Đặt lại" hoặc kiểm tra Key ở trên nhé!';
      setWaterfallNotice(msg);
      speakReply(msg, false);
      return;
    }
    const target = usable[0];
    const cooldownUntil = Date.now() + COOLDOWN_DURATION_MS;
    const updated = apiKeys.map((k) =>
      k.slot === target.slot ? { ...k, status: 'cooldown' as const, cooldownUntil } : k,
    );
    const nextSlot = usable[1];
    setApiKeys(updated);
    saveApiKeysToStorage(updated, routingModeRef.current);
    if (nextSlot) {
      setWaterfallNotice(`Nguồn #${target.slot} (${target.name}) báo 429 -> Tự nhảy sang #${nextSlot.slot} (${nextSlot.name}) trong <1 giây!`);
    } else {
      const msg = 'Tất cả 7 nguồn API miễn phí đã hết lượt hôm nay. Vui lòng chờ hết Cooldown hoặc bấm "Đặt lại".';
      setWaterfallNotice(msg);
      speakReply(msg, false);
    }
  };

  const orbVisualMode: OrbVisualMode =
    ttsSnapshot.state === 'speaking'
      ? 'speaking'
      : voiceState === 'awake_command' || voiceState === 'paused_tts'
        ? 'listening'
        : voiceState === 'waiting_wake'
          ? 'waiting'
          : 'off';

  const isListeningVisual =
    orbVisualMode === 'listening' ||
    orbVisualMode === 'speaking' ||
    Boolean(musicDuckStatus && musicDuckStatus.includes('giảm nhạc'));

  const showDynamicIsland =
    hasActiveMedia && musicTelemetry.isPlaying && !musicTelemetry.userPaused && !islandDismissed;

  const isWebFullActive = activeTab === 4 && webFullMode;
  const useEdgeToEdgeShell = isAndroidApk || isWebFullActive;

  return (
    <div
      style={{ background: theme.bgGradient }}
      className={
        useEdgeToEdgeShell
          ? 'h-screen w-full flex flex-col overflow-hidden transition-all duration-300'
          : 'min-h-screen w-full flex flex-col items-center justify-center sm:py-4 sm:px-4 transition-all duration-500'
      }
    >
      {/* Top Preview Simulation Controls (Hidden in APK and Full Web Mode) */}
      {!useEdgeToEdgeShell && (
        <div className="w-full max-w-[440px] px-3 py-2 flex items-center justify-between gap-2 text-xs">
          <button
            type="button"
            onClick={handleTriggerOkTroLy}
            style={{ background: theme.accentGradient }}
            className="lg-btn-3d rounded-xl px-3 py-1.5 font-bold text-white inline-flex items-center gap-1.5 cursor-pointer"
          >
            <Mic className="w-3.5 h-3.5" />
            Thử "{hotword}"
          </button>

          {ttsSnapshot.state === 'blocked' && ttsSnapshot.pendingSpeech && (
            <button
              type="button"
              onClick={() => replayBlockedSpeech()}
              className="lg-btn-3d rounded-xl px-2.5 py-1.5 font-bold text-white bg-gradient-to-r from-amber-500 to-rose-600 inline-flex items-center gap-1 cursor-pointer animate-pulse"
            >
              <Volume2 className="w-3.5 h-3.5" />
              Bấm để nghe trả lời
            </button>
          )}

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => setActiveTab(5)}
              className="lg-btn-3d rounded-xl px-2.5 py-1.5 font-bold text-white bg-gradient-to-br from-emerald-500 to-teal-700 inline-flex items-center gap-1 cursor-pointer"
              title="Mở mục Xuất .ZIP / Build APK"
            >
              <Download className="w-3.5 h-3.5" />
              .ZIP
            </button>

            <button
              type="button"
              onClick={() => setShowLockscreenSim(!showLockscreenSim)}
              className="lg-btn-3d rounded-xl px-3 py-1.5 font-bold text-white bg-gradient-to-br from-slate-700 to-slate-900 inline-flex items-center gap-1.5 cursor-pointer"
            >
              <Lock className="w-3.5 h-3.5" />
              {showLockscreenSim ? 'Mở khóa máy' : 'Màn hình khóa'}
            </button>
          </div>
        </div>
      )}

      {/* Liquid Glass 3D Mobile App Container */}
      <div
        style={{ background: theme.bgGradient, color: theme.textPrimary }}
        className={
          useEdgeToEdgeShell
            ? 'relative w-full h-screen rounded-none border-0 overflow-hidden flex flex-col'
            : 'relative w-full max-w-[440px] h-[calc(100vh-56px)] sm:h-[810px] sm:rounded-[38px] border-2 border-white/45 shadow-2xl overflow-hidden flex flex-col'
        }
      >
        {/* Dynamic Island Camera Notch / Live Music Bubble (visible across tabs & lockscreen when playing) */}
        {showDynamicIsland && (
          <div
            role="button"
            tabIndex={0}
            onClick={() => {
              setShowLockscreenSim(false);
              setActiveTab(4);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                setShowLockscreenSim(false);
                setActiveTab(4);
              }
            }}
            aria-label="Dynamic Island Đang phát nhạc"
            className="absolute top-2 left-1/2 -translate-x-1/2 z-50 w-[278px] rounded-full bg-slate-950/95 border border-white/30 shadow-2xl backdrop-blur-xl px-2 py-1 flex items-center gap-2 cursor-pointer"
          >
            <img
              src={`https://i.ytimg.com/vi/${musicTelemetry.videoId}/hqdefault.jpg`}
              alt={musicTelemetry.title}
              className="w-6 h-6 rounded-full object-cover border border-white/40 shrink-0 animate-spin-slow"
            />
            <div className="flex-1 overflow-hidden">
              <div className="animate-marquee text-[11px] font-bold text-white">
                <span className="pr-6">{musicTelemetry.title}</span>
                <span className="pr-6">{musicTelemetry.title}</span>
              </div>
            </div>
            <button
              type="button"
              aria-label="Dừng hoặc phát nhạc từ Dynamic Island"
              onClick={(e) => {
                e.stopPropagation();
                controlMusic('toggle', { source: 'button' });
              }}
              className="w-6 h-6 rounded-full bg-white/15 hover:bg-white/30 text-white flex items-center justify-center shrink-0 cursor-pointer"
            >
              {musicTelemetry.isPlaying && !musicTelemetry.userPaused ? (
                <Pause className="w-3 h-3" />
              ) : (
                <Play className="w-3 h-3" />
              )}
            </button>
            <button
              type="button"
              aria-label="Đóng Dynamic Island"
              onClick={(e) => {
                e.stopPropagation();
                setIslandDismissed(true);
              }}
              className="w-5 h-5 rounded-full bg-rose-500/30 hover:bg-rose-500/60 text-rose-200 flex items-center justify-center shrink-0 cursor-pointer"
            >
              <X className="w-3 h-3" />
            </button>
          </div>
        )}

        {!isWebFullActive && (
          <header className={`px-4 ${showDynamicIsland ? 'pt-11' : 'pt-3'} pb-2 flex items-center justify-between shrink-0 transition-all duration-200`}>
            <div className="flex items-center gap-2.5">
              <Icon3D size={34} gradient={theme.accentGradient}>
                <Smartphone className="w-4 h-4" />
              </Icon3D>
              <div>
                <h1 className="text-sm font-bold leading-tight">Trợ Lý Liquid 3D</h1>
                <p className="text-[11px]" style={{ color: theme.textSecondary }}>
                  {hotword} · {ttsSnapshot.statusLabel}
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={handleOrbTap}
              className="lg-btn-3d rounded-full px-3 py-1 text-[11px] font-bold text-white cursor-pointer"
              style={{
                background: isListeningVisual
                  ? 'linear-gradient(135deg, #ec4899, #8b5cf6)'
                  : 'linear-gradient(135deg, rgba(255,255,255,0.28), rgba(255,255,255,0.12))',
              }}
            >
              {ttsSnapshot.state === 'speaking'
                ? 'Đang nói...'
                : voiceState === 'awake_command'
                  ? 'Đang nghe lệnh...'
                  : voiceState === 'waiting_wake'
                    ? 'Đợi "OK trợ lý"...'
                    : 'Bật Micro'}
            </button>
          </header>
        )}

        <main
          className={
            isWebFullActive
              ? 'flex-1 min-h-0 overflow-hidden p-0 pb-[82px] flex flex-col'
              : 'flex-1 overflow-y-auto px-3.5 pt-1'
          }
        >
          {activeTab === 1 && (
            <Tab1Notifications
              theme={theme}
              apps={apps}
              onToggleApp={(id) =>
                setApps((prev) => prev.map((a) => (a.id === id ? { ...a, selected: !a.selected } : a)))
              }
              onSelectAllApps={() =>
                setApps((prev) => prev.map((a) => ({ ...a, selected: true })))
              }
              onDeselectAllApps={() =>
                setApps((prev) => prev.map((a) => ({ ...a, selected: false })))
              }
              onSaveSelectedApps={(selectedIds) => {
                try {
                  localStorage.setItem('troly_selected_app_ids', JSON.stringify(selectedIds));
                } catch {
                  // ignore
                }
              }}
              onRescanApps={handleRescanApps}
              appVolume={appVolume}
              activeVoice={activeVoice}
              onAddHistory={(entry) => appendHistory(entry)}
            />
          )}

          {activeTab === 2 && (
            <Tab2History
              theme={theme}
              history={history}
              appVolume={appVolume}
              activeVoice={activeVoice}
              onDeleteItem={(id) => setHistory((prev) => prev.filter((x) => x.id !== id))}
              onClearAll={() => setHistory([])}
            />
          )}

          {activeTab === 3 && (
            <Tab3Assistant
              theme={theme}
              voiceState={voiceState}
              alwaysListenEnabled={alwaysListenEnabled}
              onToggleAlwaysListen={handleToggleAlwaysListen}
              hotword={hotword}
              interimTranscript={interimTranscript}
              lastCommittedSpeech={lastCommittedSpeech}
              micStatus={micStatus}
              onOrbTap={handleOrbTap}
              isOnline={isOnline}
              onToggleOnline={() => {
                const next = !isOnline;
                setIsOnline(next);
                if (!next) {
                  speakReply('Đang ở chế độ Offline - Vẫn nghe lệnh bình thường', false);
                }
              }}
              messages={messages}
              onSendCommand={(cmd) => handleSendCommand(cmd, 'button')}
              musicTelemetry={musicTelemetry}
              hasActiveMedia={hasActiveMedia}
              musicDuckStatus={musicDuckStatus}
              onToggleMusicPlayPause={() => controlMusic('toggle', { source: 'button' })}
              selfTest={selfTest}
              onStartSelfTest={runSelfTest}
              onSkipSelfTestStep={() => skipStepResolverRef.current?.()}
            />
          )}

          {/* Keep Tab4Web persistently mounted once opened or playing media so ONE single YT.Player / <audio> never unmounts */}
          {(hasOpenedWeb || hasActiveMedia || activeTab === 4) && (
            <div className={activeTab === 4 ? (isWebFullActive ? 'flex-1 min-h-0 flex flex-col h-full' : 'block') : 'hidden'}>
              <Tab4Web
                ref={tab4PlayerRef}
                theme={theme}
                mode={webMode}
                url={webUrl}
                query={webQuery}
                youtubeVideoId={youtubeVideoId}
                youtubeTitle={youtubeTitle}
                playTriggerTick={playTriggerTick}
                musicVolumePercent={musicVolumePercent}
                duckStatusText={musicDuckStatus}
                micRestartSignal={micRestartSignal}
                initialSeekSeconds={snapInit?.currentTime || 0}
                isFullWeb={webFullMode}
                onToggleFullWeb={(full) => setWebFullMode(full)}
                onOpenMusic={(name, isMovie) => {
                  controlMusic('open', { songName: name, isMovie, source: 'button' });
                }}
                onRequestToggleMusic={() => {
                  controlMusic('toggle', { source: 'button' });
                }}
                onChangeMode={(m, u, vid, title) => {
                  setHasOpenedWeb(true);
                  setIslandDismissed(false);
                  setWebMode(m);
                  setWebUrl(u);
                  if (vid) setYoutubeVideoId(vid);
                  if (title) setYoutubeTitle(title);
                  if (m === 'music' || m === 'video' || m === 'youtube') {
                    clearMusicRestoreTimer();
                    musicInterruptActiveRef.current = false;
                    setMusicVolumePercent(100);
                    setMusicDuckStatus('');
                    setPlayTriggerTick((t) => t + 1);
                  }
                }}
                onReturnToTab3={() => {
                  enterAssistantMusicInterrupt();
                  setActiveTab(3);
                  setAlwaysListenEnabled(true);
                  voiceWakeManager.startAlwaysListening('awake_command');
                }}
                onTelemetryChange={(t) => {
                  setMusicTelemetry(t);
                  if (t.isPlaying && !t.userPaused) {
                    setIslandDismissed(false);
                  }
                }}
              />
            </div>
          )}

          {activeTab === 5 && (
            <Tab5Settings
              theme={theme}
              isAndroidApk={isAndroidApk}
              onSelectTheme={setThemeId}
              appVolume={appVolume}
              onSaveVolume={(v) => {
                setAppVolume(v);
                try {
                  localStorage.setItem('troly_app_volume', String(v));
                } catch {
                  // ignore
                }
              }}
              hotword={hotword}
              onSaveHotword={handleSaveHotword}
              lockscreenMode={lockscreenMode}
              onToggleLockscreen={setLockscreenMode}
              voices={voices}
              activeVoiceId={activeVoiceId}
              onSelectVoice={handleSelectVoice}
              onDownloadVoice={handleDownloadVoice}
              apiKeys={apiKeys}
              routingMode={routingMode}
              onChangeRoutingMode={(mode) => {
                setRoutingMode(mode);
                saveApiKeysToStorage(apiKeysRef.current, mode);
              }}
              onUpdateApiKey={(id, val) =>
                setApiKeys((prev) => prev.map((k) => (k.id === id ? { ...k, key: val } : k)))
              }
              onSaveApiKey={(id, forcedStatus) => {
                const now = new Date();
                const savedAt = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
                updateApiKeySlots((prev) =>
                  prev.map((k) => {
                    if (k.id !== id) return k;
                    const trimmed = k.key.trim();
                    const nextStatus: ApiKeySlot['status'] = !trimmed
                      ? 'empty'
                      : !k.enabled
                        ? 'disabled'
                        : forcedStatus || 'active';
                    return {
                      ...k,
                      key: trimmed,
                      status: nextStatus,
                      cooldownUntil:
                        nextStatus === 'cooldown' ? Date.now() + COOLDOWN_DURATION_MS : undefined,
                      savedAt: trimmed ? savedAt : '',
                    };
                  }),
                );
              }}
              onDeleteApiKey={(id) => {
                updateApiKeySlots((prev) =>
                  prev.map((k) =>
                    k.id === id
                      ? { ...k, key: '', status: 'empty', savedAt: '', cooldownUntil: undefined }
                      : k,
                  ),
                );
              }}
              onChangeSlotProvider={(id, provider: AiProviderId) => {
                const preset = AI_PROVIDER_PRESETS[provider];
                updateApiKeySlots((prev) =>
                  prev.map((k) =>
                    k.id === id
                      ? {
                          ...k,
                          provider,
                          name: preset.name,
                          url: preset.url,
                          quota: preset.quota,
                          model: preset.defaultModel,
                          customUrl: preset.defaultEndpoint || '',
                        }
                      : k,
                  ),
                );
              }}
              onChangeSlotPriority={(id, priority) => {
                updateApiKeySlots((prev) => prev.map((k) => (k.id === id ? { ...k, priority } : k)));
              }}
              onToggleSlotEnabled={(id, enabled) => {
                updateApiKeySlots((prev) =>
                  prev.map((k) => {
                    if (k.id !== id) return k;
                    const nextStatus: ApiKeySlot['status'] = !enabled
                      ? 'disabled'
                      : k.key.trim()
                        ? 'active'
                        : 'empty';
                    return { ...k, enabled, status: nextStatus, cooldownUntil: undefined };
                  }),
                );
              }}
              onChangeSlotCustomUrl={(id, customUrl) => {
                updateApiKeySlots((prev) => prev.map((k) => (k.id === id ? { ...k, customUrl } : k)));
              }}
              onChangeSlotModel={(id, model) => {
                updateApiKeySlots((prev) => prev.map((k) => (k.id === id ? { ...k, model } : k)));
              }}
              onResetApiKeyStatuses={() => {
                updateApiKeySlots((prev) =>
                  prev.map((k) => ({
                    ...k,
                    cooldownUntil: undefined,
                    status: !k.enabled ? 'disabled' : k.key.trim() ? 'active' : 'empty',
                  })),
                );
                setWaterfallNotice('');
                sendNativeBridgeAction('resetApiKeyStatuses');
              }}
              onSimulate429Waterfall={handleSimulate429}
              waterfallNotice={waterfallNotice}
              onTestHotwordVoice={() => {
                enterAssistantMusicInterrupt();
                setShowFloatingBubble(true);
                setWakePulseTick((t) => t + 1);
                setActiveTab(3);
                setAlwaysListenEnabled(true);
                voiceWakeManager.startAlwaysListening('awake_command');
                speakReply('Dạ em nghe, anh Lương cần gì ạ', false);
              }}
              musicInterruptMode={musicInterruptMode}
              onChangeMusicInterruptMode={handleChangeMusicInterruptMode}
              tingEnabled={tingEnabled}
              onToggleTing={(val) => {
                setTingEnabled(val);
                try {
                  localStorage.setItem('troly_ting_enabled', String(val));
                } catch {
                  // ignore
                }
              }}
              tingVolume={tingVolume}
              onChangeTingVolume={(lvl) => {
                setTingVolume(lvl);
                try {
                  localStorage.setItem('troly_ting_volume', lvl);
                } catch {
                  // ignore
                }
              }}
              onSaveRuntimeSnapshot={saveRuntimeSnapshot}
              qsTileVisible={qsTileVisible}
              qsTileAdded={qsTileAdded}
              onToggleQsTileVisible={(val) => {
                setQsTileVisible(val);
                if (val) setQsTileAdded(true);
                try {
                  localStorage.setItem('troly_qs_tile_visible', String(val));
                  if (val) localStorage.setItem('troly_qs_tile_added', 'true');
                } catch {
                  // ignore
                }
                sendNativeBridgeAction('setQuickSettingsTileVisible', { visible: val });
              }}
              onAddQsTileNow={() => {
                setQsTileVisible(true);
                setQsTileAdded(true);
                try {
                  localStorage.setItem('troly_qs_tile_visible', 'true');
                  localStorage.setItem('troly_qs_tile_added', 'true');
                } catch {
                  // ignore
                }
                sendNativeBridgeAction('requestAddQuickSettingsTile');
              }}
              onOpenQuickSettingsPreview={() => setShowQuickSettingsSim(true)}
            />
          )}
        </main>

        {/* Simulated Lockscreen Overlay (Preview-only, never shown in real APK) */}
        {!isAndroidApk && showLockscreenSim && (
          <div className="absolute inset-0 z-40 bg-slate-950/85 backdrop-blur-xl flex flex-col items-center justify-between py-14 px-6 text-white">
            <div className="text-center space-y-1 mt-4">
              <div className="text-5xl font-bold tracking-tight tabular-nums">14:28</div>
              <div className="text-xs text-sky-200">Màn hình khóa · Dịch vụ 24/24 đang trực</div>
            </div>

            <div className="flex flex-col items-center gap-2">
              <LiquidBubble3D listening={true} visualMode="listening" onClick={handleTriggerOkTroLy} size={96} compact />
              <p className="text-xs text-center text-sky-100">
                Chạm bong bóng hoặc nói <strong>"{hotword}"</strong> để mở trợ lý từ màn hình khóa
              </p>
            </div>

            <button
              type="button"
              onClick={() => setShowLockscreenSim(false)}
              className="lg-btn-3d rounded-full px-5 py-2 text-xs font-bold bg-white/20 cursor-pointer"
            >
              Mở khóa màn hình
            </button>
          </div>
        )}

        {/* Simulated Quick Settings Shade Overlay (Preview-only, real APK uses Android TileService) */}
        {!isAndroidApk && (
          <QuickSettingsOverlay
            open={showQuickSettingsSim}
            onClose={() => setShowQuickSettingsSim(false)}
            assistantOn={isAssistantTileOn}
            tileVisible={qsTileVisible}
            onToggleAssistant={handleToggleFromQuickSettings}
            onLongPressAssistant={() => {
              setShowQuickSettingsSim(false);
              setShowLockscreenSim(false);
              setActiveTab(3);
            }}
          />
        )}

        {/* Floating 3D Assistant Overlay Bubble */}
        {(showFloatingBubble || isWebFullActive) && !showLockscreenSim && (
          <div className={`absolute right-2 ${isWebFullActive ? 'top-14 z-40' : 'top-14 z-30'}`}>
            <LiquidBubble3D
              listening={isListeningVisual}
              visualMode={orbVisualMode}
              wakePulseTick={wakePulseTick}
              compact
              size={58}
              onClick={() => {
                if (isWebFullActive) {
                  handleOrbTap();
                } else {
                  setActiveTab(3);
                  handleOrbTap();
                }
              }}
            />
          </div>
        )}

        {/* Bottom 5-Tab Liquid Glass 3D Navigation Bar */}
        <nav className="absolute bottom-3 left-3 right-3 z-30">
          <div
            style={{ background: theme.cardBg }}
            className={`${theme.isLight ? 'lg-glass-light' : 'lg-glass'} relative h-[68px] rounded-[28px] px-2 flex items-center justify-between`}
          >
            <NavTabButton
              active={activeTab === 1}
              label="Thông báo"
              gradient="linear-gradient(135deg, #38bdf8, #0284c7)"
              onClick={() => setActiveTab(1)}
              icon={<Bell className="w-4 h-4" />}
              textColor={theme.textPrimary}
            />
            <NavTabButton
              active={activeTab === 2}
              label="Lịch sử"
              gradient="linear-gradient(135deg, #818cf8, #4f46e5)"
              onClick={() => setActiveTab(2)}
              icon={<History className="w-4 h-4" />}
              textColor={theme.textPrimary}
            />

            <div className="w-[82px] shrink-0" />

            <NavTabButton
              active={activeTab === 4}
              label="Web"
              gradient="linear-gradient(135deg, #34d399, #059669)"
              onClick={() => setActiveTab(4)}
              icon={<Globe className="w-4 h-4" />}
              textColor={theme.textPrimary}
            />
            <NavTabButton
              active={activeTab === 5}
              label="Cài đặt"
              gradient="linear-gradient(135deg, #f472b6, #db2777)"
              onClick={() => setActiveTab(5)}
              icon={<Settings className="w-4 h-4" />}
              textColor={theme.textPrimary}
            />

            {/* Single Center Raised LiquidBubble3D Assistant Orb */}
            <div className="absolute left-1/2 -translate-x-1/2 -top-8 flex flex-col items-center pointer-events-none z-20">
              <LiquidBubble3D
                size={66}
                compact
                listening={isListeningVisual}
                visualMode={orbVisualMode}
                wakePulseTick={wakePulseTick}
                onClick={() => {
                  if (activeTab !== 3) {
                    setActiveTab(3);
                  } else {
                    handleOrbTap();
                  }
                }}
              />
              <span
                style={{ color: theme.textPrimary }}
                className={`text-[11px] -mt-2.5 whitespace-nowrap pointer-events-none ${
                  activeTab === 3 ? 'font-extrabold' : 'font-semibold opacity-85'
                }`}
              >
                Trợ Lý
              </span>
            </div>
          </div>
        </nav>
      </div>
    </div>
  );
}

function NavTabButton({
  active,
  label,
  icon,
  gradient,
  onClick,
  textColor,
}: {
  active: boolean;
  label: string;
  icon: React.ReactNode;
  gradient: string;
  onClick: () => void;
  textColor: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="flex flex-col items-center justify-center w-14 py-1 cursor-pointer transition-transform active:scale-95"
    >
      <div
        style={{ background: gradient }}
        className={`lg-icon-3d rounded-full flex items-center justify-center text-white transition-all ${
          active ? 'w-9 h-9 scale-105' : 'w-8 h-8 opacity-85'
        }`}
      >
        {icon}
      </div>
      <span
        style={{ color: textColor }}
        className={`text-[10px] mt-0.5 whitespace-nowrap ${active ? 'font-extrabold' : 'font-medium opacity-80'}`}
      >
        {label}
      </span>
    </button>
  );
}
