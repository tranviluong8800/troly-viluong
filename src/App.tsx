import React, { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Bell,
  Download,
  Globe,
  History,
  KeyRound,
  Lock,
  Mic,
  Pause,
  Play,
  Settings,
  Smartphone,
  Volume2,
  X,
} from 'lucide-react';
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
  checkNativeMicPermission,
  checkNativeNetworkStatus,
  consumePendingLaunchIntentNative,
  drainNativeNotificationHistory,
  drainPendingVoiceTurnsNative,
  initNativeEventForwarder,
  isCapacitorNative,
  launchAppNative,
  MicPermissionState,
  openGoogleMapsNavigationNative,
  openNativeAppSettings,
  openNativeOverlaySettings,
  saveNativeNotificationSettings,
  setFlashlightNative,
  vibrateNative,
} from './preview/nativeBridge';
import {
  getTtsMuted,
  playWakeTingSound,
  replayBlockedSpeech,
  sendNativeBridgeAction,
  setTtsMuted,
  speakBrowserVoice,
  TingVolumeLevel,
  ttsBus,
  TtsSnapshot,
} from './preview/speechNormalizer';
import { hasRepeatedWordsBug, VoiceListenState, voiceWakeManager } from './preview/voiceWakeManager';
import {
  getDeviceLockStateNative,
  isSensitiveVoiceCommand,
  LockscreenPrivacyShield,
  requestUnlockDeviceNative,
} from './preview/lockscreenGuard';

const RUNTIME_SNAPSHOT_KEY = 'troly_runtime_snapshot';
const HISTORY_STORAGE_KEY = 'troly_history';
const HOME_ADDRESS_KEY = 'troly_home_address';
const HOME_COORDS_KEY = 'troly_home_coords';

function loadSavedHistory(): HistoryEntry[] {
  try {
    const raw = localStorage.getItem(HISTORY_STORAGE_KEY);
    if (!raw) return INITIAL_HISTORY;
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) return parsed;
  } catch {
    // ignore
  }
  return INITIAL_HISTORY;
}

function saveHistoryToStorage(items: HistoryEntry[]) {
  try {
    localStorage.setItem(HISTORY_STORAGE_KEY, JSON.stringify(items.slice(0, 120)));
  } catch {
    // ignore
  }
}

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

function normalizePlainVi(raw: string): string {
  return raw
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/[.,!?;:'"()]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function stripWakePrefix(raw: string, customHotword: string): string {
  const escapedHotword = customHotword.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const wakePrefixRegex = new RegExp(
    `^(?:${escapedHotword}|ok[,\\s]*trợ\\s*l[ýí]|okay[,\\s]*trợ\\s*l[ýí]|ô\\s*kê[,\\s]*trợ\\s*l[ýí]|ok[,\\s]*tro\\s*l[yi]|ok[,\\s]*ai)[,\\s.!?]*`,
    'i',
  );
  return raw.trim().replace(wakePrefixRegex, '').trim();
}

function isPureWakePhrase(raw: string, customHotword: string): boolean {
  const plain = normalizePlainVi(raw);
  const customPlain = normalizePlainVi(customHotword);
  if (!plain) return false;
  if (
    plain === 'ok tro ly' ||
    plain === 'ok tro li' ||
    plain === 'okay tro ly' ||
    plain === 'oke tro ly' ||
    plain === 'o ke tro ly' ||
    plain === 'ok ai' ||
    (customPlain && plain === customPlain)
  ) {
    return true;
  }
  return false;
}

function parseMusicVoiceCommand(raw: string, customHotword: string): ParsedMusicVoiceCommand | null {
  const withoutWake = stripWakePrefix(raw, customHotword);
  const normalized = withoutWake
    .toLowerCase()
    .replace(/[.,!?;:]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const plain = normalizePlainVi(withoutWake);
  if (!normalized) return null;

  // 1. Pause / Stop music or movie commands
  const pausePatterns = [
    'dung nhac',
    'tat nhac',
    'dung phim',
    'tat phim',
    'dung lai',
    'ngung nhac',
    'ngung phim',
    'tat bai hat',
    'dung bai hat',
    'ngung nhac',
    'tam dung nhac',
    'tam dung phim',
    'tam dung',
    'pause nhac',
    'dung phat nhac',
    'tat tieng nhac',
  ];
  if (pausePatterns.some((p) => plain === p || plain.includes(p))) {
    return { action: 'pause' };
  }

  // 2. Resume music commands
  const resumePatterns = [
    'phat tiep',
    'mo nhac lai',
    'phat nhac tiep',
    'tiep tuc phat',
    'mo lai nhac',
    'phat lai nhac',
    'tiep tuc nghe nhac',
    'nghe tiep',
    'xem tiep',
  ];
  if (resumePatterns.some((p) => plain === p || plain.includes(p))) {
    return { action: 'resume' };
  }

  // 3. Next song commands
  const nextPatterns = ['bai tiep theo', 'doi bai', 'chuyen bai', 'qua bai', 'bai khac', 'nhac khac'];
  if (nextPatterns.some((p) => plain === p || plain.includes(p))) {
    return { action: 'next' };
  }

  // 4. Open / Play song or movie commands
  const openPlainPatterns = [
    'mo bai',
    'phat bai',
    'bat bai',
    'nghe bai',
    'hat bai',
    'nghe nhac',
    'mo nhac',
    'phat nhac',
    'bat nhac',
    'anh nho em',
    'khong mon dang ho doi',
    'mo phim',
    'phat phim',
    'xem phim',
    'bat phim',
    'chieu phim',
    'mo video',
    'phat video',
    'tay du ky',
  ];
  if (openPlainPatterns.some((p) => plain.includes(p))) {
    return {
      action: 'open',
      songName: withoutWake || raw,
      isMovie: plain.includes('phim') || plain.includes('tay du ky') || plain.includes('video'),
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
      /^(?:hãy|làm ơn|cho anh|cho tôi|mở giúp|phát giúp|bật giúp)?\s*(?:mở bài hát|phát bài hát|bật bài hát|nghe bài hát|hát bài|mở bài|phát bài|bật bài|nghe bài|mở nhạc|phát nhạc|bật nhạc|nghe nhạc|mở phim|phát phim|xem phim|bật phim|chiếu phim|mở video|phát video)\s*/i,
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
  const [micPermissionState, setMicPermissionState] = useState<MicPermissionState>('unknown');
  const [micLevel, setMicLevel] = useState(0);
  const [interimTranscript, setInterimTranscript] = useState('');
  const [lastCommittedSpeech, setLastCommittedSpeech] = useState('');
  const [micRestartSignal, setMicRestartSignal] = useState(0);
  const [ttsSnapshot, setTtsSnapshot] = useState<TtsSnapshot>(() => ttsBus.getSnapshot());
  const [ttsMuted, setTtsMutedState] = useState<boolean>(() => getTtsMuted());
  const [isAiThinking, setIsAiThinking] = useState(false);
  const lastMicErrorRef = useRef('');

  // Soft-keyboard detection so Bottom Nav hides & input docks cleanly above Gboard
  const [isKeyboardOpen, setIsKeyboardOpen] = useState(false);
  const maxViewportHRef = useRef<number>(
    typeof window !== 'undefined' ? window.visualViewport?.height || window.innerHeight || 0 : 0,
  );
  const keyboardBlurTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Floating 10-second auto-hiding error & permission Snackbar (replaces stuck static status boxes)
  type FloatingNoticeKind = 'mic' | 'overlay' | 'apikey' | 'speech';
  interface FloatingNoticeState {
    id: number;
    kind: FloatingNoticeKind;
    title: string;
    message: string;
    isEnabled: boolean;
    toggleLabel: string;
    settingsLabel: string;
    settingsAction: 'app_settings' | 'overlay_settings' | 'tab5_apikeys';
    expiresAt: number;
  }
  const FLOATING_NOTICE_DURATION_MS = 10000;
  const [floatingNotice, setFloatingNotice] = useState<FloatingNoticeState | null>(null);
  const [floatingNoticeSecondsLeft, setFloatingNoticeSecondsLeft] = useState<number>(10);
  const floatingNoticeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const dismissFloatingNotice = (onlyKind?: FloatingNoticeKind) => {
    setFloatingNotice((prev) => {
      if (!prev) return null;
      if (onlyKind && prev.kind !== onlyKind) return prev;
      if (floatingNoticeTimerRef.current) {
        clearTimeout(floatingNoticeTimerRef.current);
        floatingNoticeTimerRef.current = null;
      }
      return null;
    });
  };

  const showFloatingNotice = (
    notice: Omit<FloatingNoticeState, 'id' | 'expiresAt'>,
  ) => {
    if (floatingNoticeTimerRef.current) {
      clearTimeout(floatingNoticeTimerRef.current);
      floatingNoticeTimerRef.current = null;
    }
    const id = Date.now();
    const expiresAt = id + FLOATING_NOTICE_DURATION_MS;
    setFloatingNoticeSecondsLeft(10);
    setFloatingNotice({ ...notice, id, expiresAt });
    floatingNoticeTimerRef.current = setTimeout(() => {
      floatingNoticeTimerRef.current = null;
      setFloatingNotice((cur) => (cur?.id === id ? null : cur));
    }, FLOATING_NOTICE_DURATION_MS);
  };
  const showFloatingNoticeRef = useRef(showFloatingNotice);
  showFloatingNoticeRef.current = showFloatingNotice;
  const dismissFloatingNoticeRef = useRef(dismissFloatingNotice);
  dismissFloatingNoticeRef.current = dismissFloatingNotice;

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

  const [isOnline, setIsOnline] = useState<boolean>(() => {
    try {
      return typeof navigator !== 'undefined' && typeof navigator.onLine === 'boolean' ? navigator.onLine : true;
    } catch {
      return true;
    }
  });
  const [networkToast, setNetworkToast] = useState<{ message: string; online: boolean } | null>(null);
  const lastOnlineRef = useRef<boolean | null>(null);
  const networkToastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const [homeAddress, setHomeAddress] = useState<string>(() => {
    try {
      return localStorage.getItem(HOME_ADDRESS_KEY) || '';
    } catch {
      return '';
    }
  });
  const [homeCoords, setHomeCoords] = useState<{ lat: number; lon: number } | null>(() => {
    try {
      const raw = localStorage.getItem(HOME_COORDS_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed.lat === 'number' && typeof parsed.lon === 'number') {
        return { lat: parsed.lat, lon: parsed.lon };
      }
    } catch {
      // ignore
    }
    return null;
  });
  const [isRescanningHome, setIsRescanningHome] = useState<boolean>(false);
  const homeAddressRef = useRef(homeAddress);
  homeAddressRef.current = homeAddress;
  const pendingNavDestinationRef = useRef<string>('');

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
  const [bubbleEnabled, setBubbleEnabled] = useState<boolean>(() => {
    try {
      const saved = localStorage.getItem('troly_bubble_enabled');
      return saved === null ? true : saved !== 'false';
    } catch {
      return true;
    }
  });
  const bubbleEnabledRef = useRef(bubbleEnabled);
  bubbleEnabledRef.current = bubbleEnabled;
  const bubbleHideTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [showLockscreenSim, setShowLockscreenSim] = useState(false);
  const [isDeviceLocked, setIsDeviceLocked] = useState(false);
  const [isUnlockingDevice, setIsUnlockingDevice] = useState(false);
  const isDeviceLockedRef = useRef(isDeviceLocked);
  isDeviceLockedRef.current = isDeviceLocked;
  const lockSessionStartedAtRef = useRef<number>(Date.now());

  const applyDeviceLockState = (nextLocked: boolean) => {
    setIsDeviceLocked((prev) => {
      if (!prev && nextLocked) {
        lockSessionStartedAtRef.current = Date.now();
        setInterimTranscript('');
        setLastCommittedSpeech('');
      }
      return nextLocked;
    });
  };

  const handleRequestDeviceUnlock = async () => {
    if (isUnlockingDevice) return;
    setIsUnlockingDevice(true);
    try {
      const unlocked = await requestUnlockDeviceNative();
      if (unlocked) {
        applyDeviceLockState(false);
      }
    } finally {
      setIsUnlockingDevice(false);
    }
  };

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
  const [history, setHistory] = useState<HistoryEntry[]>(loadSavedHistory);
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

  const isAndroidApk = isCapacitorNative();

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
  const speakRef = useRef<(text: string, normalize?: boolean, onAfterSpeak?: () => void) => void>(() => {});
  const hotwordRef = useRef(hotword);
  hotwordRef.current = hotword;
  const lastWakeSwitchAtRef = useRef(0);
  const lastTabSwitchAtRef = useRef(0);

  // Smooth 5-tab horizontal swipe pager state
  const swipeContainerRef = useRef<HTMLDivElement | null>(null);
  const [dragOffsetPx, setDragOffsetPx] = useState(0);
  const [isSwiping, setIsSwiping] = useState(false);
  const swipeTouchRef = useRef<{
    tracking: boolean;
    startX: number;
    startY: number;
    lastDx: number;
    startTime: number;
    axis: 'pending' | 'horizontal' | 'vertical';
    horizontalScroller: HTMLElement | null;
  }>({
    tracking: false,
    startX: 0,
    startY: 0,
    lastDx: 0,
    startTime: 0,
    axis: 'pending',
    horizontalScroller: null,
  });

  const switchToTab = (nextTab: 1 | 2 | 3 | 4 | 5) => {
    lastTabSwitchAtRef.current = Date.now();
    setDragOffsetPx(0);
    setIsSwiping(false);
    setActiveTab(nextTab);
    if (nextTab !== 4) {
      setWebFullMode(false);
    }
  };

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

  const applyOnlineState = (nextOnline: boolean, showOnChange = true) => {
    const prevOnline = lastOnlineRef.current;
    lastOnlineRef.current = nextOnline;
    setIsOnline(nextOnline);
    if (showOnChange && prevOnline !== null && prevOnline !== nextOnline) {
      if (networkToastTimerRef.current) {
        clearTimeout(networkToastTimerRef.current);
      }
      setNetworkToast({
        message: nextOnline ? 'Đã kết nối lại mạng' : 'Mất kết nối mạng (Offline)',
        online: nextOnline,
      });
      networkToastTimerRef.current = setTimeout(() => {
        networkToastTimerRef.current = null;
        setNetworkToast(null);
      }, 3000);
    }
  };

  const scanAndSaveHomeGps = async (force = false) => {
    if (!force && homeAddressRef.current.trim()) return;
    if (typeof navigator === 'undefined' || !navigator.geolocation) return;
    setIsRescanningHome(true);
    try {
      const pos = await new Promise<GeolocationPosition>((resolve, reject) => {
        navigator.geolocation.getCurrentPosition(resolve, reject, {
          enableHighAccuracy: false,
          timeout: 9000,
          maximumAge: force ? 0 : 600000,
        });
      });
      const lat = Number(pos.coords.latitude.toFixed(5));
      const lon = Number(pos.coords.longitude.toFixed(5));
      setHomeCoords({ lat, lon });
      try {
        localStorage.setItem(HOME_COORDS_KEY, JSON.stringify({ lat, lon }));
      } catch {
        // ignore
      }
      let resolvedAddress = `${lat.toFixed(4)}, ${lon.toFixed(4)}`;
      try {
        const res = await fetch(
          `https://nominatim.openstreetmap.org/reverse?format=json&lat=${lat}&lon=${lon}&accept-language=vi`,
        );
        if (res.ok) {
          const data = (await res.json()) as {
            display_name?: string;
            address?: {
              suburb?: string;
              quarter?: string;
              city_district?: string;
              county?: string;
              city?: string;
              state?: string;
            };
          };
          const a = data?.address;
          const parts = [a?.suburb || a?.quarter, a?.city_district || a?.county, a?.city || a?.state].filter(Boolean);
          if (parts.length > 0) {
            resolvedAddress = parts.join(', ');
          } else if (data?.display_name) {
            resolvedAddress = data.display_name.split(',').slice(0, 3).join(', ').trim();
          }
        }
      } catch {
        // fallback to coords string
      }
      setHomeAddress(resolvedAddress);
      try {
        localStorage.setItem(HOME_ADDRESS_KEY, resolvedAddress);
      } catch {
        // ignore
      }
    } catch {
      // keep existing or empty when GPS denied/unavailable
    } finally {
      setIsRescanningHome(false);
    }
  };

  const importNativeNotifItems = (
    items: {
      packageName?: string;
      appName?: string;
      title?: string;
      rawText?: string;
      spokenText?: string;
      timestamp?: number;
    }[],
  ) => {
    if (!Array.isArray(items) || items.length === 0) return;
    setHistory((prev) => {
      const existingKeys = new Set(prev.map((h) => `${h.title}::${h.content}`));
      const additions: HistoryEntry[] = [];
      for (const item of items) {
        const appLabel = String(item.appName || item.packageName || 'Thông báo');
        const titleLine = item.title ? `${appLabel} · ${item.title}` : appLabel;
        const contentLine = String(item.rawText || item.spokenText || '').trim();
        if (!contentLine) continue;
        const dedupeKey = `${titleLine}::${contentLine}`;
        if (existingKeys.has(dedupeKey)) continue;
        existingKeys.add(dedupeKey);
        const ts = typeof item.timestamp === 'number' ? item.timestamp : Date.now();
        const dt = new Date(ts);
        const timeStr = `${String(dt.getHours()).padStart(2, '0')}:${String(dt.getMinutes()).padStart(2, '0')}`;
        additions.push({
          id: `notif-${ts}-${Math.random().toString(36).slice(2, 6)}`,
          category: 'notification',
          title: titleLine,
          content: contentLine,
          time: timeStr,
          source: appLabel,
        });
      }
      if (additions.length === 0) return prev;
      const merged = [...additions.reverse(), ...prev].slice(0, 120);
      saveHistoryToStorage(merged);
      return merged;
    });
  };

  const importedNativeTurnKeysRef = useRef<Set<string>>(new Set());

  const clearBubbleHideTimer = () => {
    if (bubbleHideTimerRef.current) {
      clearTimeout(bubbleHideTimerRef.current);
      bubbleHideTimerRef.current = null;
    }
  };

  const scheduleBubbleAutoHide = (delayMs = 5000) => {
    clearBubbleHideTimer();
    bubbleHideTimerRef.current = setTimeout(() => {
      bubbleHideTimerRef.current = null;
      if (ttsStateRef.current !== 'speaking' && voiceStateRef.current !== 'awake_command') {
        sendNativeBridgeAction('hideFloatingBubble');
      }
    }, delayMs);
  };

  const importNativeVoiceTurns = (
    turns: { userText?: string; replyText?: string; source?: string; timestamp?: number }[],
  ) => {
    if (!Array.isArray(turns) || turns.length === 0) return;
    const fresh = turns.filter((t) => {
      const ts = typeof t.timestamp === 'number' ? t.timestamp : 0;
      const key = `${ts}::${t.userText || ''}::${t.replyText || ''}`;
      if (importedNativeTurnKeysRef.current.has(key)) return false;
      importedNativeTurnKeysRef.current.add(key);
      return Boolean((t.userText || '').trim() || (t.replyText || '').trim());
    });
    if (fresh.length === 0) return;

    setMessages((prev) => {
      const next = [...prev];
      for (const t of fresh) {
        const ts = typeof t.timestamp === 'number' ? t.timestamp : Date.now();
        if (t.replyText) {
          next.unshift({
            id: `nat-a-${ts}`,
            isUser: false,
            text: t.replyText,
            source: t.source || 'Trợ lý nền 3D',
          });
        }
        if (t.userText) {
          next.unshift({
            id: `nat-u-${ts}`,
            isUser: true,
            text: t.userText,
            source: 'Giọng nói (Nền)',
          });
        }
      }
      return next.slice(0, 80);
    });

    setHistory((prev) => {
      const additions: HistoryEntry[] = [];
      for (const t of fresh) {
        const ts = typeof t.timestamp === 'number' ? t.timestamp : Date.now();
        const dt = new Date(ts);
        const timeStr = `${String(dt.getHours()).padStart(2, '0')}:${String(dt.getMinutes()).padStart(2, '0')}`;
        if (t.userText) {
          additions.push({
            id: `nh-u-${ts}`,
            category: 'command',
            title: 'Lệnh giọng nói (Nền)',
            content: t.userText,
            time: timeStr,
            source: 'Giọng nói',
          });
        }
        if (t.replyText) {
          additions.push({
            id: `nh-a-${ts}`,
            category: 'chat',
            title: 'Trả lời trợ lý',
            content: t.replyText,
            time: timeStr,
            source: t.source || 'Trợ lý nền 3D',
          });
        }
      }
      if (additions.length === 0) return prev;
      const merged = [...additions.reverse(), ...prev].slice(0, 120);
      saveHistoryToStorage(merged);
      return merged;
    });
  };

  // Honest startup checks (inside try/catch AFTER mount so first launch never crashes) + online/offline sync
  useEffect(() => {
    let stopForwarder = () => {};
    try {
      stopForwarder = initNativeEventForwarder();
    } catch {
      // ignore
    }

    const syncStartupState = async () => {
      try {
        const perm = await checkNativeMicPermission();
        setMicPermissionState(perm.status);
        if (!perm.granted) {
          setAlwaysListenEnabled(false);
        }
      } catch {
        // ignore
      }
      try {
        const netOnline = await checkNativeNetworkStatus();
        applyOnlineState(netOnline, false);
      } catch {
        // ignore
      }
      try {
        if (getTtsMuted()) {
          sendNativeBridgeAction('setTtsMuted', { muted: true });
        }
      } catch {
        // ignore
      }
      try {
        const enabledRaw = localStorage.getItem('troly_notif_master_enabled');
        const silenceRaw = localStorage.getItem('troly_silence_dnd');
        const read24hRaw = localStorage.getItem('troly_read_24h');
        const hoursRaw = localStorage.getItem('troly_read_hours');
        const parsedHours = hoursRaw ? JSON.parse(hoursRaw) : Array.from({ length: 24 }, (_, i) => i);
        saveNativeNotificationSettings({
          enabled: enabledRaw === null ? true : enabledRaw === 'true',
          silenceDnd: silenceRaw === 'true',
          read24h: read24hRaw === null ? true : read24hRaw === 'true',
          selectedHours: Array.isArray(parsedHours) ? parsedHours : Array.from({ length: 24 }, (_, i) => i),
          selectedPkgs: apps.filter((a) => a.selected).map((a) => a.pkg),
        });
      } catch {
        // ignore
      }
      try {
        sendNativeBridgeAction('setBubbleEnabled', { enabled: bubbleEnabledRef.current });
      } catch {
        // ignore
      }
      try {
        const pendingNotifs = await drainNativeNotificationHistory();
        if (pendingNotifs.length > 0) {
          importNativeNotifItems(pendingNotifs);
        }
      } catch {
        // ignore
      }
      try {
        const pendingTurns = await drainPendingVoiceTurnsNative();
        if (pendingTurns.length > 0) {
          importNativeVoiceTurns(pendingTurns);
        }
      } catch {
        // ignore
      }
      try {
        if (!homeAddressRef.current.trim()) {
          scanAndSaveHomeGps(false);
        }
      } catch {
        // ignore
      }
      try {
        const lockedNow = await getDeviceLockStateNative();
        applyDeviceLockState(lockedNow);
      } catch {
        // ignore
      }
      try {
        const pendingLaunch = await consumePendingLaunchIntentNative();
        if (pendingLaunch.hasPending) {
          if (pendingLaunch.deviceLocked) {
            applyDeviceLockState(true);
          }
          if (pendingLaunch.hotword) {
            triggerWakeSwitchToAssistantTab(true);
            setAlwaysListenEnabled(true);
            if (!pendingLaunch.handledNatively) {
              speakRef.current('Dạ em nghe', false, () => {
                void voiceWakeManager.triggerAwakeFromTap();
              });
            }
          } else {
            if (pendingLaunch.tab >= 1 && pendingLaunch.tab <= 5) {
              setWebFullMode(false);
              setActiveTab(pendingLaunch.tab as 1 | 2 | 3 | 4 | 5);
            }
            if (pendingLaunch.startListening && !pendingLaunch.handledNatively) {
              setAlwaysListenEnabled(true);
              voiceWakeManager.triggerAwakeFromTap();
            }
          }
        }
      } catch {
        // ignore
      }
    };

    const initTimer = setTimeout(syncStartupState, 150);

    const onBrowserOnline = () => {
      applyOnlineState(true, true);
    };
    const onBrowserOffline = () => {
      applyOnlineState(false, true);
    };
    const onFocusRecheck = () => {
      getDeviceLockStateNative()
        .then((locked) => applyDeviceLockState(locked))
        .catch(() => {});
      checkNativeMicPermission()
        .then((perm) => {
          setMicPermissionState(perm.status);
          if (!perm.granted && alwaysListenEnabledRef.current) {
            setAlwaysListenEnabled(false);
            voiceWakeManager.stopAll();
          }
        })
        .catch(() => {});
      checkNativeNetworkStatus()
        .then((netOk) => applyOnlineState(netOk, true))
        .catch(() => {});
      drainNativeNotificationHistory()
        .then((items) => {
          if (items.length > 0) importNativeNotifItems(items);
        })
        .catch(() => {});
      drainPendingVoiceTurnsNative()
        .then((turns) => {
          if (turns.length > 0) importNativeVoiceTurns(turns);
        })
        .catch(() => {});
    };

    window.addEventListener('online', onBrowserOnline);
    window.addEventListener('offline', onBrowserOffline);
    window.addEventListener('focus', onFocusRecheck);

    return () => {
      clearTimeout(initTimer);
      clearBubbleHideTimer();
      if (networkToastTimerRef.current) {
        clearTimeout(networkToastTimerRef.current);
      }
      if (floatingNoticeTimerRef.current) {
        clearTimeout(floatingNoticeTimerRef.current);
      }
      stopForwarder();
      window.removeEventListener('online', onBrowserOnline);
      window.removeEventListener('offline', onBrowserOffline);
      window.removeEventListener('focus', onFocusRecheck);
    };
  }, []);

  // Countdown tick for active 10-second floating Snackbar
  useEffect(() => {
    if (!floatingNotice) return;
    const tick = () => {
      const remainMs = Math.max(0, floatingNotice.expiresAt - Date.now());
      setFloatingNoticeSecondsLeft(Math.max(1, Math.ceil(remainMs / 1000)));
    };
    tick();
    const iv = setInterval(tick, 500);
    return () => clearInterval(iv);
  }, [floatingNotice]);

  // Detect soft keyboard reliably across Android WebView & mobile browsers
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const isEditableTarget = (el: EventTarget | null): boolean => {
      if (!(el instanceof HTMLElement)) return false;
      const tag = el.tagName;
      if (tag === 'TEXTAREA' || el.isContentEditable) return true;
      if (tag === 'INPUT') {
        const type = ((el as HTMLInputElement).type || 'text').toLowerCase();
        return !['range', 'checkbox', 'radio', 'button', 'submit', 'file', 'color', 'hidden'].includes(type);
      }
      return false;
    };

    const syncViewportKeyboard = () => {
      const curH = window.visualViewport?.height || window.innerHeight || 0;
      if (!curH) return;
      if (!isEditableTarget(document.activeElement) && curH > maxViewportHRef.current) {
        maxViewportHRef.current = curH;
      } else if (curH > maxViewportHRef.current) {
        maxViewportHRef.current = curH;
      }
      const shrunkByViewport = maxViewportHRef.current - curH > 130;
      const activeIsInput = isEditableTarget(document.activeElement);
      setIsKeyboardOpen(shrunkByViewport || activeIsInput);
    };

    const onFocusIn = (ev: FocusEvent) => {
      if (keyboardBlurTimerRef.current) {
        clearTimeout(keyboardBlurTimerRef.current);
        keyboardBlurTimerRef.current = null;
      }
      if (isEditableTarget(ev.target)) {
        setIsKeyboardOpen(true);
      }
    };

    const onFocusOut = () => {
      if (keyboardBlurTimerRef.current) {
        clearTimeout(keyboardBlurTimerRef.current);
      }
      keyboardBlurTimerRef.current = setTimeout(() => {
        keyboardBlurTimerRef.current = null;
        syncViewportKeyboard();
      }, 150);
    };

    window.addEventListener('resize', syncViewportKeyboard);
    window.visualViewport?.addEventListener('resize', syncViewportKeyboard);
    document.addEventListener('focusin', onFocusIn);
    document.addEventListener('focusout', onFocusOut);

    return () => {
      if (keyboardBlurTimerRef.current) {
        clearTimeout(keyboardBlurTimerRef.current);
      }
      window.removeEventListener('resize', syncViewportKeyboard);
      window.visualViewport?.removeEventListener('resize', syncViewportKeyboard);
      document.removeEventListener('focusin', onFocusIn);
      document.removeEventListener('focusout', onFocusOut);
    };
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
      } else if (document.visibilityState === 'visible') {
        drainNativeNotificationHistory()
          .then((items) => {
            if (items.length > 0) importNativeNotifItems(items);
          })
          .catch(() => {});
        drainPendingVoiceTurnsNative()
          .then((turns) => {
            if (turns.length > 0) importNativeVoiceTurns(turns);
          })
          .catch(() => {});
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

  // Stop both Music and Movie immediately & switch to Tab 3 whenever "OK trợ lý" triggers
  const triggerWakeSwitchToAssistantTab = (fromNative = false) => {
    lastWakeSwitchAtRef.current = Date.now();
    clearMusicRestoreTimer();
    musicInterruptActiveRef.current = false;
    tab4PlayerRef.current?.stopAllMedia();
    setMusicVolumePercent(100);
    setMusicDuckStatus('⏹ Đã dừng nhạc/phim · Đang nghe trợ lý');
    setMusicTelemetry((prev) => ({
      ...prev,
      isPlaying: false,
      userPaused: true,
    }));
    setShowLockscreenSim(false);
    setWebFullMode(false);
    setActiveTab(3);
    if (!fromNative) {
      vibrateNative(70);
      setWakePulseTick((t) => t + 1);
      playWakeTingSound(tingEnabledRef.current, tingVolumeRef.current);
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

  // Receive native events (Dynamic Island overlay toggle, notifications & PackageManager app scan)
  useEffect(() => {
    const onNativeApps = (ev: Event) => {
      const custom = ev as CustomEvent<{ apps?: { name: string; pkg: string; category?: 'installed' | 'system' }[] }>;
      const list = custom.detail?.apps;
      if (!Array.isArray(list) || list.length === 0) return;
      setApps((prev) => {
        const prevSelectedPkgs = new Set(prev.filter((p) => p.selected).map((p) => p.pkg));
        return list.map((item, idx) => ({
          id: item.pkg || `app_${idx}`,
          name: item.name || item.pkg,
          pkg: item.pkg,
          category: item.pkg === 'com.vnid' ? 'installed' : item.category,
          color: INITIAL_APPS[idx % INITIAL_APPS.length].color,
          shortIcon: (item.name || 'A').slice(0, 3).toUpperCase(),
          selected: prevSelectedPkgs.has(item.pkg),
        }));
      });
    };

    const onNativeEvent = (ev: Event) => {
      const custom = ev as CustomEvent<{
        type?: string;
        payload?: {
          tab?: number;
          enabled?: boolean;
          added?: boolean;
          online?: boolean;
          rms?: number;
          status?: string;
          text?: string;
          code?: string;
          message?: string;
          granted?: boolean;
          hotword?: boolean;
          hotword_triggered?: boolean;
          startListening?: boolean;
          handledNatively?: boolean;
          assistLaunch?: boolean;
          deviceLocked?: boolean;
          isDeviceLocked?: boolean;
          keyguardLocked?: boolean;
          phrase?: string;
          packageName?: string;
          appName?: string;
          title?: string;
          rawText?: string;
          spokenText?: string;
          userText?: string;
          replyText?: string;
          source?: string;
          timestamp?: number;
        };
      }>;
      const evType = custom.detail?.type;
      const evPayload = custom.detail?.payload;
      if (evType === 'device_lock_state') {
        const locked = Boolean(evPayload?.isDeviceLocked ?? evPayload?.keyguardLocked);
        applyDeviceLockState(locked);
      } else if (evType === 'notification_read' && evPayload) {
        importNativeNotifItems([evPayload]);
      } else if (evType === 'native_voice_turn' && evPayload) {
        importNativeVoiceTurns([evPayload]);
      } else if (evType === 'speech_partial' && typeof evPayload?.text === 'string') {
        voiceWakeManager.handleNativePartial(evPayload.text);
      } else if (evType === 'speech_final' && typeof evPayload?.text === 'string') {
        voiceWakeManager.handleNativeFinal(evPayload.text);
      } else if (evType === 'speech_error') {
        const errCode = evPayload?.code || 'unknown';
        const errMsg = evPayload?.message || '';
        voiceWakeManager.handleNativeError(errCode, errMsg);
        if (errCode !== 'no_match' && errCode !== 'speech_timeout') {
          showFloatingNoticeRef.current({
            kind: 'speech',
            title: 'Nhận diện giọng nói gặp gián đoạn',
            message: errMsg || 'Không thu được tiếng nói lúc này. Bật lại Micro hoặc kiểm tra quyền Micro.',
            isEnabled: alwaysListenEnabledRef.current,
            toggleLabel: alwaysListenEnabledRef.current ? 'Tắt Mic' : 'Bật Mic',
            settingsLabel: 'Mở Cài Đặt',
            settingsAction: 'app_settings',
          });
        }
      } else if (evType === 'hotword_rms' && typeof evPayload?.rms === 'number') {
        voiceWakeManager.handleNativeRms(evPayload.rms);
      } else if (evType === 'network_changed' && typeof evPayload?.online === 'boolean') {
        applyOnlineState(evPayload.online, true);
      } else if (evType === 'mic_permission_changed' && typeof evPayload?.status === 'string') {
        const st = evPayload.status as MicPermissionState;
        setMicPermissionState(st);
        if (st !== 'granted') {
          setAlwaysListenEnabled(false);
          voiceWakeManager.stopAll();
        } else {
          dismissFloatingNoticeRef.current('mic');
        }
      } else if (evType === 'mic_permission_required') {
        setAlwaysListenEnabled(false);
        setMicPermissionState('denied');
        lastMicErrorRef.current = 'Chưa có quyền Mic - Bấm để cấp quyền';
        voiceWakeManager.handleNativeError('mic_required', lastMicErrorRef.current);
        showFloatingNoticeRef.current({
          kind: 'mic',
          title: 'Cần cấp quyền Micro',
          message: 'Chưa có quyền Micro để nghe lệnh "OK trợ lý". Bấm Bật hoặc Mở Cài Đặt.',
          isEnabled: false,
          toggleLabel: 'Bật Mic',
          settingsLabel: 'Mở Cài Đặt',
          settingsAction: 'app_settings',
        });
      } else if (evType === 'overlay_permission_required') {
        const warnMsg =
          evPayload?.message ||
          'Chưa cấp quyền "Hiển thị trên ứng dụng khác" (Overlay) cho bong bóng trợ lý.';
        showFloatingNoticeRef.current({
          kind: 'overlay',
          title: 'Cần quyền Bong Bóng Nổi (Overlay)',
          message: warnMsg,
          isEnabled: bubbleEnabledRef.current,
          toggleLabel: bubbleEnabledRef.current ? 'Tắt Bong Bóng' : 'Bật Bong Bóng',
          settingsLabel: 'Mở Cài Đặt',
          settingsAction: 'overlay_settings',
        });
      } else if (evType === 'tts_done') {
        window.dispatchEvent(new Event('nativeTtsDone'));
      } else if (evType === 'native_mic_ready' && evPayload?.granted) {
        setMicPermissionState('granted');
        dismissFloatingNoticeRef.current('mic');
        if (!alwaysListenEnabledRef.current) {
          setAlwaysListenEnabled(true);
          voiceWakeManager.startAlwaysListening('waiting_wake');
        }
      } else if (evType === 'hotword_detected') {
        if (typeof evPayload?.deviceLocked === 'boolean') {
          applyDeviceLockState(evPayload.deviceLocked);
        }
        const isDup = Date.now() - lastWakeSwitchAtRef.current < 1800;
        clearBubbleHideTimer();
        triggerWakeSwitchToAssistantTab(true);
        vibrateNative(70);
        setWakePulseTick((t) => t + 1);
        setAlwaysListenEnabled(true);
        if (!isDup) {
          setMessages((prev) => [
            {
              id: `w-${Date.now()}`,
              isUser: false,
              text: 'Dạ em nghe — Hãy nói lệnh trong 6 giây!',
              source: 'Đánh thức OK trợ lý',
            },
            ...prev,
          ]);
          if (!evPayload?.handledNatively) {
            speakRef.current('Dạ em nghe', false, () => {
              void voiceWakeManager.triggerAwakeFromTap();
            });
          }
        }
      } else if (evType === 'vosk_command' && typeof evPayload?.text === 'string') {
        voiceWakeManager.handleNativeFinal(evPayload.text);
      } else if (evType === 'music_island_toggle') {
        controlMusicRef.current('toggle', { source: 'button' });
      } else if (evType === 'swipe_tab') {
        if (Date.now() - lastTabSwitchAtRef.current > 450) {
          const dir = String((evPayload as { direction?: string } | undefined)?.direction || '');
          const cur = activeTabRef.current;
          if (dir === 'next' && cur < 5) {
            switchToTab((cur + 1) as 1 | 2 | 3 | 4 | 5);
          } else if (dir === 'prev' && cur > 1) {
            switchToTab((cur - 1) as 1 | 2 | 3 | 4 | 5);
          }
        }
      } else if (evType === 'open_tab' && typeof evPayload?.tab === 'number') {
        if (typeof evPayload.deviceLocked === 'boolean') {
          applyDeviceLockState(evPayload.deviceLocked);
        }
        const t = evPayload.tab;
        if (evPayload.hotword || evPayload.hotword_triggered) {
          const isDup = Date.now() - lastWakeSwitchAtRef.current < 1800;
          clearBubbleHideTimer();
          triggerWakeSwitchToAssistantTab(true);
          setAlwaysListenEnabled(true);
          if (!isDup) {
            setMessages((prev) => [
              {
                id: `w-tab-${Date.now()}`,
                isUser: false,
                text: 'Dạ em nghe — Hãy nói lệnh trong 6 giây!',
                source: 'Đánh thức OK trợ lý',
              },
              ...prev,
            ]);
            if (!evPayload?.handledNatively) {
              speakRef.current('Dạ em nghe', false, () => {
                void voiceWakeManager.triggerAwakeFromTap();
              });
            }
          }
        } else if (t >= 1 && t <= 5) {
          setWebFullMode(false);
          switchToTab(t as 1 | 2 | 3 | 4 | 5);
          if (evPayload.startListening && !evPayload?.handledNatively) {
            setAlwaysListenEnabled(true);
            voiceWakeManager.triggerAwakeFromTap();
          }
        }
      } else if (evType === 'assistant_tile_toggled') {
        const nextEnabled = Boolean(evPayload?.enabled);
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
      } else if (evType === 'qs_tile_sync') {
        if (typeof evPayload?.added === 'boolean') {
          setQsTileAdded(evPayload.added);
          try {
            localStorage.setItem('troly_qs_tile_added', String(evPayload.added));
          } catch {
            // ignore
          }
        }
        if (typeof evPayload?.enabled === 'boolean') {
          const syncedEnabled = evPayload.enabled;
          if (syncedEnabled !== alwaysListenEnabledRef.current) {
            setAlwaysListenEnabled(syncedEnabled);
            if (syncedEnabled) {
              voiceWakeManager.startAlwaysListening('waiting_wake');
            } else {
              voiceWakeManager.stopAll();
            }
          }
        }
      } else if (evType === 'qs_tile_status' && typeof evPayload?.added === 'boolean') {
        setQsTileAdded(evPayload.added);
        try {
          localStorage.setItem('troly_qs_tile_added', String(evPayload.added));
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
    setHistory((prev) => {
      const next = [{ ...entry, id: `h-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`, time }, ...prev].slice(0, 120);
      saveHistoryToStorage(next);
      return next;
    });
  };

  const speakReply = (text: string, normalize = true, onAfterSpeak?: () => void) => {
    clearBubbleHideTimer();
    let afterHandled = false;
    let fallbackTimer: ReturnType<typeof setTimeout> | null = null;
    const runAfterOnce = () => {
      if (afterHandled) return;
      afterHandled = true;
      if (fallbackTimer) {
        clearTimeout(fallbackTimer);
        fallbackTimer = null;
      }
      onAfterSpeak?.();
    };
    if (onAfterSpeak) {
      const safeFallbackMs = Math.max(1200, Math.min(3600, text.length * 85 + 750));
      fallbackTimer = setTimeout(runAfterOnce, safeFallbackMs);
    }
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
        if (ttsBus.getSnapshot().state !== 'speaking' && voiceWakeManager.isActive()) {
          voiceWakeManager.resumeAfterTts();
          setMicRestartSignal((n) => n + 1);
        }
        if (musicInterruptActiveRef.current) {
          scheduleMusicRestoreAfter5s();
        }
        runAfterOnce();
        if (!onAfterSpeak) {
          scheduleBubbleAutoHide(5000);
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

    // action === 'open' -> Unified openMusic (strictly mutually exclusive: movie stops music, music stops movie)
    const songName = options?.songName || 'Không Môn Đăng Hộ Đối';
    const cleanSong = extractCleanSongName(songName, hotwordRef.current);
    const cleanSongPlain = normalizePlainVi(cleanSong);
    const modeType: 'music' | 'video' =
      options?.isMovie || cleanSongPlain.includes('phim') || cleanSongPlain.includes('tay du ky') || cleanSongPlain.includes('video')
        ? 'video'
        : 'music';

    tab4PlayerRef.current?.stopAllMedia();
    if (modeType === 'video') {
      tab4PlayerRef.current?.stopMusicOnly();
    } else {
      tab4PlayerRef.current?.stopMovieOnly();
    }

    if (src === 'voice') {
      const logLine = `Lệnh giọng nói -> ${modeType === 'video' ? 'openMovie' : 'openMusic'}('${cleanSong}') đã chạy -> Chuyển Tab 4`;
      setMessages((prev) => [
        { id: `log-${Date.now()}`, isUser: false, text: logLine, source: 'Voice -> Tab 4 Media' },
        ...prev,
      ]);
      appendHistory({ category: 'command', title: `${modeType === 'video' ? 'Mở phim' : 'Phát nhạc'} (Giọng nói)`, content: logLine, source: 'Tab 4 YouTube' });
    }

    setWebFullMode(false);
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
        switchToTab(4);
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
          switchToTab(4);
          return data.title || cleanSong;
        }
      }
    } catch {
      // Fallback below
    }

    setWebMode('google');
    setWebUrl(`https://www.google.com/search?igu=1&q=${encodeURIComponent(cleanSong)}`);
    switchToTab(4);
    return cleanSong;
  };
  controlMusicRef.current = controlMusic;

  const openMusic = (songName: string, options?: { isMovie?: boolean; source?: 'voice' | 'button' }) =>
    controlMusic('open', { songName, isMovie: options?.isMovie, source: options?.source });

  const handleSendCommand = async (rawCmd: string, source: 'voice' | 'button' = 'button') => {
    const cmd = rawCmd.trim();
    if (!cmd) return;
    const cleanCmd = stripWakePrefix(cmd, hotwordRef.current) || cmd;
    const cleanLower = cleanCmd.toLowerCase().replace(/[.,!?;:]+/g, ' ').replace(/\s+/g, ' ').trim();
    const cleanPlain = normalizePlainVi(cleanCmd);

    setLastCommittedSpeech(cmd);
    setMessages((prev) => [{ id: `u-${Date.now()}`, isUser: true, text: cmd, source: source === 'voice' ? 'Giọng nói' : 'Bạn' }, ...prev]);
    appendHistory({ category: 'command', title: 'Lệnh trợ lý', content: cmd, source: isOnline ? 'Online' : 'Offline' });

    const openTab4MapsAfterSpeech = async (dest: string, launchTurnByTurn: boolean) => {
      const targetDest = dest.trim() || homeAddressRef.current || 'vị trí hiện tại';
      const mapsSearchUrl = `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(targetDest)}`;
      setWebFullMode(false);
      setHasOpenedWeb(true);
      setWebMode(isOnline ? 'map' : 'osm_offline');
      setWebUrl(mapsSearchUrl);
      setWebQuery(targetDest);
      switchToTab(4);
      if (launchTurnByTurn && isCapacitorNative()) {
        await openGoogleMapsNavigationNative(targetDest);
      }
    };

    // 0. Manual hide bubble voice commands ("Ẩn đi", "Tắt bong bóng", "OK trợ lý tắt")
    if (
      cleanPlain === 'an di' ||
      cleanPlain.includes('an bong bong') ||
      cleanPlain.includes('tat bong bong') ||
      cleanPlain.includes('dong bong bong') ||
      cleanPlain.includes('ok tro ly tat') ||
      cleanPlain.includes('tro ly an di')
    ) {
      clearBubbleHideTimer();
      sendNativeBridgeAction('hideFloatingBubble');
      const reply = 'Đã ẩn bong bóng trợ lý.';
      setMessages((prev) => [{ id: `hide-${Date.now() + 1}`, isUser: false, text: reply, source: 'Bong bóng nổi' }, ...prev]);
      speakReply(reply, false);
      return;
    }

    // 1. Wake greeting "OK trợ lý" -> ALWAYS stop all Music/Movie + switch immediately to Tab 3 + speak
    if (isPureWakePhrase(cmd, hotwordRef.current)) {
      const greeting = 'Dạ em nghe';
      clearBubbleHideTimer();
      triggerWakeSwitchToAssistantTab(false);
      setMessages((prev) => [
        { id: `a-${Date.now() + 1}`, isUser: false, text: 'Dạ em nghe — Hãy nói lệnh trong 6 giây!', source: 'Trợ Lý 3D' },
        ...prev,
      ]);
      speakReply(greeting, false, () => {
        void voiceWakeManager.triggerAwakeFromTap().then((okMic) => setAlwaysListenEnabled(okMic));
      });
      return;
    }

    // 1b. Lockscreen Privacy Guard: never expose private notifications, history, calls, SMS, or private apps while locked
    if (isDeviceLockedRef.current) {
      const sensitivity = isSensitiveVoiceCommand(cmd, hotwordRef.current);
      if (sensitivity.restricted) {
        const lockReply =
          'Thiết bị đang ở màn hình khóa. Vui lòng mở khóa điện thoại (PIN / vân tay / khuôn mặt) để xem thông báo hoặc thực hiện tác vụ riêng tư.';
        setMessages((prev) => [
          { id: `lock-${Date.now() + 1}`, isUser: false, text: lockReply, source: 'Bảo vệ Màn hình khóa' },
          ...prev,
        ]);
        speakReply(lockReply, false);
        return;
      }
    }

    // 2. Contextual Navigation Follow-up: "Bắt đầu" -> speak first, THEN auto-jump Tab 4 + launch Maps navigation
    if (
      pendingNavDestinationRef.current &&
      /^(?:bắt\s*đầu(?:\s*dẫn\s*đường)?|dẫn\s*đường\s*đi|đi\s*thôi|đi\s*luôn|khởi\s*hành|mở\s*(?:app\s*)?google\s*maps?)$/i.test(cleanLower)
    ) {
      const dest = pendingNavDestinationRef.current;
      pendingNavDestinationRef.current = '';
      const reply = `Đang mở Google Maps dẫn đường đến ${dest}.`;
      setMessages((prev) => [{ id: `nav-${Date.now() + 1}`, isUser: false, text: reply, source: 'Google Maps' }, ...prev]);
      appendHistory({ category: 'chat', title: 'Dẫn đường Google Maps', content: reply, source: 'Google Maps' });
      speakReply(reply, false, () => {
        void openTab4MapsAfterSpeech(dest, true);
      });
      return;
    }

    // 3. Hardware Flashlight Control (runs BEFORE app launcher so "mở đèn pin" turns on hardware torch)
    const flashMatch = cleanLower.match(/\b(bật|mở|tắt)\s*(?:đèn\s*pin|đèn\s*flash|flash)\b/);
    if (flashMatch) {
      const turnOn = flashMatch[1] !== 'tắt';
      const flashRes = await setFlashlightNative(turnOn);
      const reply = flashRes.ok
        ? `Đã ${turnOn ? 'bật' : 'tắt'} đèn pin.`
        : `Không ${turnOn ? 'bật' : 'tắt'} được đèn pin${flashRes.message ? `: ${flashRes.message}` : ''}`;
      setMessages((prev) => [{ id: `fl-${Date.now() + 1}`, isUser: false, text: reply, source: 'Điều khiển thiết bị' }, ...prev]);
      appendHistory({ category: 'command', title: turnOn ? 'Bật đèn pin' : 'Tắt đèn pin', content: reply, source: 'Phần cứng' });
      speakReply(reply, false);
      return;
    }

    // 4. Contextual Directions / Maps -> Speak TTS first, THEN guaranteed auto-jump Tab 4 & load Google Maps inside Tab 4
    const dirMatch = cleanCmd.match(
      /^(?:hãy\s+|giúp\s+(?:anh|tôi|em)\s+)?(?:hướng\s*dẫn(?:\s*đường)?|dẫn\s*đường|chỉ\s*đường|tìm\s*đường|đường\s*đi|đưa\s*(?:tôi|anh|em)\s*(?:đến|tới)|mở\s*(?:google\s*)?maps?(?:\s*dẫn\s*đường)?)\s+(?:đến|tới|đi|về|ra)?\s*(.+)$/i,
    );
    if (dirMatch && dirMatch[1]?.trim()) {
      const dest = dirMatch[1].trim();
      pendingNavDestinationRef.current = dest;
      const reply = `Đang mở Google Maps dẫn đường đến ${dest}.`;
      setMessages((prev) => [{ id: `dir-${Date.now() + 1}`, isUser: false, text: reply, source: 'Tab 4 Google Maps' }, ...prev]);
      appendHistory({ category: 'chat', title: `Lộ trình: ${dest}`, content: reply, source: 'Google Maps' });
      speakReply(reply, false, () => {
        void openTab4MapsAfterSpeech(dest, false);
      });
      return;
    }

    if (
      cleanPlain.includes('cau ca') ||
      cleanPlain.includes('google map') ||
      cleanPlain.includes('ban do') ||
      cleanPlain.includes('chi duong') ||
      cleanPlain.includes('dan duong') ||
      cleanPlain.includes('tim duong')
    ) {
      const cleanQuery =
        cleanCmd
          .replace(/^(?:mở\s*(?:google\s*)?maps?|mở\s*bản\s*đồ|chỉ\s*đường|dẫn\s*đường|tìm\s*đường)\s*(?:đến|tới|đi|về)?\s*/i, '')
          .trim() ||
        (cleanPlain.includes('cau ca')
          ? `hồ câu cá ${homeAddressRef.current || ''}`.trim()
          : homeAddressRef.current || 'vị trí hiện tại');
      pendingNavDestinationRef.current = cleanQuery;
      const reply = isOnline
        ? `Đang mở Google Maps dẫn đường đến ${cleanQuery}.`
        : `Đang Offline - Mở bản đồ OpenStreetMap (${cleanQuery}) tại Tab 4.`;
      setMessages((prev) => [{ id: `a-${Date.now() + 1}`, isUser: false, text: reply, source: 'Tab 4 Bản đồ' }, ...prev]);
      appendHistory({ category: 'chat', title: 'Bản đồ', content: reply, source: 'Tab 4 Bản đồ' });
      speakReply(reply, false, () => {
        void openTab4MapsAfterSpeech(cleanQuery, false);
      });
      return;
    }

    // 5. Real Commerce Search (Clear / Lifebuoy / Shopee / Lazada / Gợi ý tìm sản phẩm) -> Tab 4 Web
    if (
      cleanLower.includes('lifebuoy') ||
      cleanLower.includes('sữa tắm') ||
      cleanLower.includes('dầu gội') ||
      cleanLower.includes('nơi bán') ||
      cleanLower.includes('xin link') ||
      cleanLower.includes('tìm link') ||
      cleanLower.includes('link mua') ||
      cleanLower.includes('gợi ý') ||
      cleanLower.includes('sản phẩm') ||
      cleanLower.includes('tìm đồ') ||
      cleanLower.includes('đặt mua') ||
      cleanLower.includes('mua ') ||
      cleanPlain.includes('goi y') ||
      cleanPlain.includes('san pham')
    ) {
      const cleanItem =
        cleanCmd
          .replace(/(gợi ý|tìm sản phẩm|tìm đồ|nơi bán|cho anh|cho tôi|tìm mua|xin link|tìm link|xem link|link mua|ở đâu bán)/gi, '')
          .replace(/\s+/g, ' ')
          .trim() || 'sữa tắm Lifebuoy';
      const areaNote = homeAddressRef.current ? ` quanh khu vực ${homeAddressRef.current}` : '';
      const reply = `Đang mở kết quả tìm nơi bán ${cleanItem}${areaNote} trên Shopee và Lazada ở Tab 4.`;
      setHasOpenedWeb(true);
      setWebMode('commerce');
      setWebUrl(`https://shopee.vn/search?keyword=${encodeURIComponent(cleanItem)}`);
      setWebQuery(cleanItem);
      setWebFullMode(true);
      switchToTab(4);
      setMessages((prev) => [{ id: `a-${Date.now() + 1}`, isUser: false, text: reply, source: 'Tab 4 Sàn TMĐT' }, ...prev]);
      appendHistory({ category: 'chat', title: 'Phản hồi trợ lý', content: reply, source: 'Tab 4 Sàn TMĐT' });
      speakReply(reply, false);
      return;
    }

    // 6. Unified Music / Movie Control Table (pause, resume, next, open) -> Tab 4 Music/Movie Player
    const musicCmd = parseMusicVoiceCommand(cmd, hotwordRef.current);
    if (musicCmd) {
      if (musicCmd.action === 'open') {
        const resolvedTitle = await openMusic(musicCmd.songName || cmd, { isMovie: musicCmd.isMovie, source });
        const reply = musicCmd.isMovie
          ? `Đang mở phim "${resolvedTitle}" ở Tab 4 (tự tắt nhạc khi xem phim).`
          : `Đang phát nhạc "${resolvedTitle}" ở Tab 4 (tự tắt phim khi nghe nhạc).`;
        setMessages((prev) => [{ id: `a-${Date.now() + 1}`, isUser: false, text: reply, source: 'Tab 4 Nhạc/Phim' }, ...prev]);
        appendHistory({ category: 'chat', title: 'Phản hồi trợ lý', content: reply, source: 'Tab 4 Nhạc/Phim' });
      } else {
        await controlMusic(musicCmd.action, { source });
      }
      return;
    }

    // 7. Real App Launching ("mở Zalo", "mở Messenger", "mở VNeID", "mở Cài đặt", etc.)
    const openAppMatch = cleanCmd.match(
      /^(?:hãy\s+|giúp\s+(?:anh|tôi|em)\s+)?(?:mở|vào|khởi\s*động|chạy)\s+(?:ứng\s*dụng\s+|app\s+)?(.+)$/i,
    );
    if (openAppMatch && openAppMatch[1]?.trim()) {
      const targetName = openAppMatch[1].trim();
      const targetLower = targetName.toLowerCase();
      if (/^(?:tab|mục)\s*(?:thông\s*báo|1)$/i.test(targetLower)) {
        setActiveTab(1);
        speakReply('Đã mở mục Thông báo.', false);
        return;
      }
      if (/^(?:tab|mục)\s*(?:lịch\s*sử|2)$/i.test(targetLower)) {
        setActiveTab(2);
        speakReply('Đã mở mục Lịch sử.', false);
        return;
      }
      if (/^(?:tab|mục)\s*(?:web|4)$/i.test(targetLower) || targetLower === 'trình duyệt web') {
        setHasOpenedWeb(true);
        setActiveTab(4);
        speakReply('Đã mở trình duyệt Web.', false);
        return;
      }
      if (/^(?:tab|mục)\s*(?:cài\s*đặt|5)$/i.test(targetLower)) {
        setActiveTab(5);
        speakReply('Đã mở mục Cài đặt trợ lý.', false);
        return;
      }

      const appRes = await launchAppNative(targetName);
      const reply = appRes.ok
        ? `Đang mở ${appRes.appName || targetName}.`
        : `Không mở được ứng dụng "${targetName}"${isAndroidApk ? ' (kiểm tra lại tên app hoặc cài đặt trên máy)' : ' (cần cài APK Android để mở app thật trên điện thoại)'}.`;
      setMessages((prev) => [
        { id: `app-${Date.now() + 1}`, isUser: false, text: reply, source: appRes.ok ? 'Mở ứng dụng thật' : 'Thiết bị' },
        ...prev,
      ]);
      appendHistory({
        category: 'command',
        title: appRes.ok ? `Mở app: ${appRes.appName || targetName}` : `Lỗi mở app: ${targetName}`,
        content: reply,
        source: 'Thiết bị',
      });
      speakReply(reply, false);
      return;
    }

    // 8. General Q&A -> Multi-Provider 7-Slot AI Failover with real retry & honest auth/offline handling
    const realOnline = await checkNativeNetworkStatus();
    if (realOnline !== isOnline) {
      applyOnlineState(realOnline, true);
    }

    if (realOnline || isOnline) {
      setIsAiThinking(true);
      dismissFloatingNotice('apikey');
      try {
        let aiRes = await executeAiWithFailover({
          prompt: cmd,
          slots: apiKeysRef.current,
          routingMode: routingModeRef.current,
          isAndroidApk,
        });

        // Retry up to 2 more times (total 3 attempts) only on transient network error before concluding Offline
        for (let attempt = 1; attempt <= 2 && !aiRes.ok && aiRes.isNetworkError && !aiRes.isAuthError; attempt++) {
          await new Promise((r) => setTimeout(r, 600 * attempt));
          aiRes = await executeAiWithFailover({
            prompt: cmd,
            slots: apiKeysRef.current,
            routingMode: routingModeRef.current,
            isAndroidApk,
          });
        }

        setApiKeys(aiRes.updatedSlots);
        saveApiKeysToStorage(aiRes.updatedSlots, routingModeRef.current);
        if (aiRes.failoverLog) {
          setWaterfallNotice(aiRes.failoverLog);
        }

        if (aiRes.ok && aiRes.reply) {
          dismissFloatingNotice('apikey');
          setMessages((prev) => [
            { id: `a-${Date.now() + 1}`, isUser: false, text: aiRes.reply, source: aiRes.usedSourceLabel },
            ...prev,
          ]);
          appendHistory({ category: 'chat', title: 'Trả lời AI', content: aiRes.reply, source: aiRes.usedSourceLabel });
          speakReply(aiRes.reply, true);
          return;
        }

        if (aiRes.isAuthError) {
          const authMsg = 'API Key AI bị sai hoặc hết hạn (401/403). Bấm Mở Cài Đặt để đổi Key.';
          setWaterfallNotice(authMsg);
          showFloatingNotice({
            kind: 'apikey',
            title: 'Lỗi API Key (401/403)',
            message: authMsg,
            isEnabled: false,
            toggleLabel: 'Làm mới Key',
            settingsLabel: 'Mở Cài Đặt',
            settingsAction: 'tab5_apikeys',
          });
          setMessages((prev) => [
            { id: `a-${Date.now() + 1}`, isUser: false, text: authMsg, source: 'Lỗi API Key (401/403)' },
            ...prev,
          ]);
          speakReply('API Key đang bị sai hoặc hết hạn, anh bấm để đổi Key nhé.', false);
          return;
        }

        if (aiRes.isNetworkError) {
          const stillOnline = await checkNativeNetworkStatus();
          if (!stillOnline) {
            applyOnlineState(false, true);
          }
        }

        if (aiRes.allExhausted) {
          setWaterfallNotice(aiRes.reply);
          showFloatingNotice({
            kind: 'apikey',
            title: 'Kho 7 API Key đang tạm hết lượt',
            message: aiRes.reply,
            isEnabled: false,
            toggleLabel: 'Đặt lại Key',
            settingsLabel: 'Mở Cài Đặt',
            settingsAction: 'tab5_apikeys',
          });
          setMessages((prev) => [
            { id: `a-${Date.now() + 1}`, isUser: false, text: aiRes.reply, source: 'Kho 7 API Key' },
            ...prev,
          ]);
          speakReply(aiRes.reply, false);
          return;
        }
      } catch {
        // handled below
      } finally {
        setIsAiThinking(false);
      }
    }

    const fallback = !isOnline
      ? 'Đang mất kết nối mạng (Offline). Em vẫn xử lý được lệnh máy: "Mở Zalo", "Bật đèn pin", "Hướng dẫn đến...", "Mở bài hát...", "Dừng nhạc".'
      : `Em đã nghe rõ lệnh "${cmd}". Hiện chưa gọi được AI — kiểm tra Kho Key ở Tab 5 hoặc bấm "Đặt lại".`;
    setMessages((prev) => [{ id: `a-${Date.now() + 1}`, isUser: false, text: fallback, source: isOnline ? 'Trợ Lý 3D' : 'Chế độ Offline' }, ...prev]);
    speakReply(fallback, false);
  };
  sendCommandRef.current = handleSendCommand;

  // Bind Singleton Continuous SpeechRecognition Manager once (DO NOT auto-start on load!)
  useEffect(() => {
    voiceWakeManager.setHotword(hotword);
    voiceWakeManager.setCallbacks({
      onStateChange: (state, statusText) => {
        setVoiceState(state);
        lastMicErrorRef.current = statusText;
        if (state === 'waiting_wake' || state === 'awake_command') {
          setMicRestartSignal((n) => n + 1);
          dismissFloatingNoticeRef.current('mic');
        }
        if (state === 'permission_denied' || state === 'off') {
          setMicLevel(0);
        }
        if (state === 'permission_denied') {
          setAlwaysListenEnabled(false);
          showFloatingNoticeRef.current({
            kind: 'mic',
            title: 'Chưa cấp quyền Micro',
            message: statusText || 'Chưa có quyền Micro để nghe lệnh giọng nói. Bấm Bật Mic hoặc Mở Cài Đặt.',
            isEnabled: false,
            toggleLabel: 'Bật Mic',
            settingsLabel: 'Mở Cài Đặt',
            settingsAction: 'app_settings',
          });
        }
      },
      onMicLevel: (level) => {
        setMicLevel(level);
      },
      onPermissionStatus: (status) => {
        setMicPermissionState(status);
        if (status !== 'granted') {
          setAlwaysListenEnabled(false);
        } else {
          dismissFloatingNoticeRef.current('mic');
        }
      },
      onInterimTranscript: (txt) => {
        setInterimTranscript(txt);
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
            norm.includes('ô kê trợ lý') ||
            norm.includes('hey vĩ lương') ||
            norm.includes('hey vi luong')
          ) {
            enterAssistantMusicInterrupt();
          }
        }
      },
      onCommittedSentence: (sentence) => {
        setLastCommittedSpeech(sentence);
      },
      onWakeDetected: (inlineCmd) => {
        if (inlineCmd) {
          vibrateNative(70);
          setShowLockscreenSim(false);
          setWakePulseTick((t) => t + 1);
          playWakeTingSound(tingEnabledRef.current, tingVolumeRef.current);
          const parsedMusic = parseMusicVoiceCommand(inlineCmd, hotwordRef.current);
          if (parsedMusic) {
            sendCommandRef.current(inlineCmd, 'voice');
          } else {
            enterAssistantMusicInterrupt();
            sendCommandRef.current(inlineCmd, 'voice');
          }
        } else {
          clearBubbleHideTimer();
          triggerWakeSwitchToAssistantTab(false);
          const greeting = 'Dạ em nghe';
          setMessages((prev) => [
            { id: `w-${Date.now()}`, isUser: false, text: 'Dạ em nghe — Hãy nói lệnh trong 6 giây!', source: 'Đánh thức bằng giọng nói' },
            ...prev,
          ]);
          speakRef.current(greeting, false);
        }
      },
      onCommandCaptured: (command) => {
        sendCommandRef.current(command, 'voice');
      },
      onAwakeTimeout: () => {
        clearBubbleHideTimer();
        sendNativeBridgeAction('hideFloatingBubble');
      },
    });

    return () => {
      clearBubbleHideTimer();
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
    const startedOk = await voiceWakeManager.startAlwaysListening('awake_command');
    setAlwaysListenEnabled(startedOk);
    if (!startedOk) {
      setSelfTest((s) => ({
        ...s,
        step1: {
          status: 'fail',
          text: `Mic: Lỗi: Chưa có quyền Mic hoặc thiết bị chưa hỗ trợ nhận dạng giọng nói`,
        },
      }));
    } else {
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
          step1: { status: 'pass', text: 'Mic: OK (Micro đang mở & sẵn sàng)' },
        }));
      } else {
        setSelfTest((s) => ({
          ...s,
          step1: {
            status: 'fail',
            text: `Mic: Lỗi: ${lastMicErrorRef.current || 'Không mở được Micro / chưa cấp quyền'}`,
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
          text: `Nhạc: Đang phát kiểm tra ${sec}/10 giây (YouTube trọn bài)...`,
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
        ? { status: 'pass', text: 'Nhạc: OK (Phát ổn định 10 giây, không tự dừng — YouTube trọn bài)' }
        : { status: 'fail', text: 'Nhạc: Lỗi: Tự dừng hoặc trình duyệt chặn phát tự động' },
    }));
  };

  const handleToggleAlwaysListen = async (enabled: boolean) => {
    if (enabled) {
      const ok = await voiceWakeManager.startAlwaysListening('waiting_wake');
      setAlwaysListenEnabled(ok);
      if (ok) {
        dismissFloatingNotice('mic');
      } else {
        showFloatingNotice({
          kind: 'mic',
          title: 'Chưa cấp quyền Micro',
          message: 'Không thể bật Micro nghe "OK trợ lý" khi chưa có quyền. Bấm Mở Cài Đặt để cấp quyền.',
          isEnabled: false,
          toggleLabel: 'Thử Bật Lại',
          settingsLabel: 'Mở Cài Đặt',
          settingsAction: 'app_settings',
        });
      }
    } else {
      setAlwaysListenEnabled(false);
      voiceWakeManager.stopAll();
    }
  };

  const isAssistantTileOn =
    micPermissionState === 'granted' &&
    alwaysListenEnabled &&
    voiceState !== 'off' &&
    voiceState !== 'permission_denied';

  useEffect(() => {
    sendNativeBridgeAction('syncAssistantTile', { enabled: isAssistantTileOn });
  }, [isAssistantTileOn]);

  const handleToggleFromQuickSettings = async (nextOn: boolean) => {
    if (nextOn) {
      const ok = await voiceWakeManager.startAlwaysListening('waiting_wake');
      setAlwaysListenEnabled(ok);
      if (ok) {
        speakReply('Dạ em đã bật, em nghe đây ạ', false);
      }
    } else {
      setAlwaysListenEnabled(false);
      voiceWakeManager.stopAll();
      speakReply('Dạ em tắt đây ạ', false);
    }
  };

  const handleOrbTap = async () => {
    if (voiceState === 'off' || voiceState === 'permission_denied' || micPermissionState !== 'granted') {
      const ok = await voiceWakeManager.startAlwaysListening('awake_command');
      setAlwaysListenEnabled(ok);
      if (ok) {
        dismissFloatingNotice('mic');
        vibrateNative(50);
      } else {
        showFloatingNotice({
          kind: 'mic',
          title: 'Chưa cấp quyền Micro',
          message: 'Micro chưa sẵn sàng. Bấm Thử Bật Lại hoặc Mở Cài Đặt để cấp quyền Micro.',
          isEnabled: false,
          toggleLabel: 'Thử Bật Lại',
          settingsLabel: 'Mở Cài Đặt',
          settingsAction: 'app_settings',
        });
      }
      return;
    }
    if (voiceState === 'waiting_wake') {
      enterAssistantMusicInterrupt();
      const ok = await voiceWakeManager.triggerAwakeFromTap();
      setAlwaysListenEnabled(ok);
      if (ok) {
        speakReply('Dạ em nghe', false);
      }
      return;
    }
    if (voiceState === 'awake_command') {
      await handleToggleAlwaysListen(false);
    }
  };

  const handleTriggerOkTroLy = async () => {
    triggerWakeSwitchToAssistantTab(false);
    setMessages((prev) => [
      { id: `w-btn-${Date.now()}`, isUser: false, text: 'Dạ em nghe — Hãy nói lệnh trong 10 giây!', source: 'Đánh thức OK trợ lý' },
      ...prev,
    ]);
    const ok = await voiceWakeManager.triggerAwakeFromTap();
    setAlwaysListenEnabled(ok);
    if (ok) {
      speakReply('Dạ em nghe', false);
    }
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

  // Touch gesture handlers for smooth 5-tab left/right swiping synced with Bottom Nav
  const findHorizontalScroller = (target: HTMLElement | null): HTMLElement | null => {
    let cur: HTMLElement | null = target;
    while (cur && cur !== swipeContainerRef.current) {
      if (cur.scrollWidth > cur.clientWidth + 4) {
        const style = window.getComputedStyle(cur);
        if (style.overflowX === 'auto' || style.overflowX === 'scroll') {
          return cur;
        }
      }
      cur = cur.parentElement;
    }
    return null;
  };

  const handleSwipeTouchStart = (e: React.TouchEvent<HTMLElement>) => {
    if (e.touches.length !== 1) return;
    const target = e.target as HTMLElement | null;
    if (target?.closest('input[type="range"], input, textarea, select, [data-no-tab-swipe="true"]')) {
      swipeTouchRef.current.tracking = false;
      return;
    }
    const t = e.touches[0];
    swipeTouchRef.current = {
      tracking: true,
      startX: t.clientX,
      startY: t.clientY,
      lastDx: 0,
      startTime: Date.now(),
      axis: 'pending',
      horizontalScroller: findHorizontalScroller(target),
    };
  };

  const handleSwipeTouchMove = (e: React.TouchEvent<HTMLElement>) => {
    const st = swipeTouchRef.current;
    if (!st.tracking || e.touches.length !== 1) return;
    const t = e.touches[0];
    const dx = t.clientX - st.startX;
    const dy = t.clientY - st.startY;
    st.lastDx = dx;

    if (st.axis === 'pending') {
      if (Math.abs(dx) < 10 && Math.abs(dy) < 10) return;
      if (Math.abs(dy) >= Math.abs(dx) * 0.9) {
        st.axis = 'vertical';
        return;
      }
      if (st.horizontalScroller) {
        const el = st.horizontalScroller;
        const canScrollLeft = el.scrollLeft > 2;
        const canScrollRight = el.scrollLeft + el.clientWidth < el.scrollWidth - 2;
        if ((dx < 0 && canScrollRight) || (dx > 0 && canScrollLeft)) {
          st.axis = 'vertical';
          return;
        }
      }
      st.axis = 'horizontal';
    }

    if (st.axis === 'horizontal') {
      let effectiveDx = dx;
      if ((activeTab === 1 && dx > 0) || (activeTab === 5 && dx < 0)) {
        effectiveDx = dx * 0.25;
      }
      setIsSwiping(true);
      setDragOffsetPx(effectiveDx);
    }
  };

  const handleSwipeTouchEnd = () => {
    const st = swipeTouchRef.current;
    if (!st.tracking) {
      setIsSwiping(false);
      setDragOffsetPx(0);
      return;
    }
    st.tracking = false;
    const wasHorizontal = st.axis === 'horizontal';
    const dx = st.lastDx;
    const elapsed = Math.max(1, Date.now() - st.startTime);
    const velocity = Math.abs(dx) / elapsed;
    const containerW = swipeContainerRef.current?.clientWidth || 360;
    const threshold = Math.min(72, containerW * 0.2);

    setIsSwiping(false);
    setDragOffsetPx(0);

    if (wasHorizontal) {
      if ((dx < -threshold || (dx < -28 && velocity > 0.35)) && activeTab < 5) {
        switchToTab((activeTab + 1) as 1 | 2 | 3 | 4 | 5);
      } else if ((dx > threshold || (dx > 28 && velocity > 0.35)) && activeTab > 1) {
        switchToTab((activeTab - 1) as 1 | 2 | 3 | 4 | 5);
      }
    }
  };

  return (
    <div
      style={{ background: theme.bgGradient }}
      className={
        useEdgeToEdgeShell
          ? 'h-dvh w-full flex flex-col overflow-hidden transition-all duration-300'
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
              onClick={() => switchToTab(5)}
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
            ? 'relative w-full h-dvh rounded-none border-0 overflow-hidden flex flex-col'
            : 'relative w-full max-w-[440px] h-[calc(100vh-56px)] sm:h-[810px] sm:rounded-[38px] border-2 border-white/45 shadow-2xl overflow-hidden flex flex-col'
        }
      >
        {/* 10-Second Auto-Hiding Floating Error & Permission Snackbar (Bật/Tắt + Mở Cài Đặt) */}
        {floatingNotice && (
          <div
            role="alert"
            className="absolute top-[max(env(safe-area-inset-top,0px),10px)] left-3 right-3 z-50 rounded-2xl bg-slate-950/92 border border-rose-300/60 shadow-[0_14px_34px_rgba(2,10,30,0.65)] backdrop-blur-xl p-3 text-white space-y-2 transition-all duration-200"
          >
            <div className="flex items-start justify-between gap-2">
              <div className="flex items-start gap-2 min-w-0">
                <span className="w-7 h-7 rounded-xl bg-rose-500/25 border border-rose-400/40 flex items-center justify-center shrink-0 mt-0.5">
                  {floatingNotice.kind === 'apikey' ? (
                    <KeyRound className="w-3.5 h-3.5 text-amber-300" />
                  ) : (
                    <AlertTriangle className="w-3.5 h-3.5 text-rose-300" />
                  )}
                </span>
                <div className="min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="text-xs font-extrabold text-rose-200">{floatingNotice.title}</span>
                    <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded-md bg-white/10 text-sky-200 tabular-nums">
                      Tự ẩn sau {floatingNoticeSecondsLeft}s
                    </span>
                  </div>
                  <p className="text-[11px] leading-snug text-slate-200 mt-0.5">{floatingNotice.message}</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => dismissFloatingNotice()}
                aria-label="Đóng thông báo"
                className="w-6 h-6 rounded-full bg-white/10 hover:bg-white/25 flex items-center justify-center shrink-0 cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>

            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => {
                  const kind = floatingNotice.kind;
                  if (kind === 'mic' || kind === 'speech') {
                    const nextOn = !alwaysListenEnabledRef.current;
                    void handleToggleAlwaysListen(nextOn);
                  } else if (kind === 'overlay') {
                    const nextBubble = !bubbleEnabledRef.current;
                    setBubbleEnabled(nextBubble);
                    try {
                      localStorage.setItem('troly_bubble_enabled', String(nextBubble));
                    } catch {
                      // ignore
                    }
                    sendNativeBridgeAction('setBubbleEnabled', { enabled: nextBubble });
                    if (!nextBubble) {
                      clearBubbleHideTimer();
                      sendNativeBridgeAction('hideFloatingBubble');
                    }
                    setFloatingNotice((prev) =>
                      prev && prev.id === floatingNotice.id
                        ? {
                            ...prev,
                            isEnabled: nextBubble,
                            toggleLabel: nextBubble ? 'Tắt Bong Bóng' : 'Bật Bong Bóng',
                          }
                        : prev,
                    );
                  } else if (kind === 'apikey') {
                    updateApiKeySlots((prev) =>
                      prev.map((k) => ({
                        ...k,
                        cooldownUntil: undefined,
                        status: !k.enabled ? 'disabled' : k.key.trim() ? 'active' : 'empty',
                      })),
                    );
                    setWaterfallNotice('Đã đặt lại trạng thái 7 API Key.');
                    sendNativeBridgeAction('resetApiKeyStatuses');
                    dismissFloatingNotice('apikey');
                  }
                }}
                className={`rounded-xl px-2.5 py-1.5 text-[11px] font-bold inline-flex items-center gap-1 cursor-pointer ${
                  floatingNotice.isEnabled
                    ? 'bg-emerald-500/30 border border-emerald-300/60 text-emerald-100'
                    : 'bg-sky-500/35 border border-sky-300/60 text-white'
                }`}
              >
                {floatingNotice.toggleLabel}
              </button>

              <button
                type="button"
                onClick={() => {
                  const action = floatingNotice.settingsAction;
                  dismissFloatingNotice();
                  if (action === 'overlay_settings') {
                    void openNativeOverlaySettings();
                  } else if (action === 'tab5_apikeys') {
                    switchToTab(5);
                  } else {
                    void openNativeAppSettings();
                  }
                }}
                className="rounded-xl px-3 py-1.5 text-[11px] font-extrabold bg-gradient-to-r from-amber-500 to-rose-600 text-white shadow cursor-pointer"
              >
                {floatingNotice.settingsLabel}
              </button>
            </div>
          </div>
        )}
        {/* Dynamic Island Camera Notch / Live Music Bubble (visible across tabs & lockscreen when playing) */}
        {showDynamicIsland && (
          <div
            role="button"
            tabIndex={0}
            onClick={() => {
              setShowLockscreenSim(false);
              switchToTab(4);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                setShowLockscreenSim(false);
                switchToTab(4);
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
          <header
            className={`px-4 ${
              showDynamicIsland
                ? 'pt-[max(calc(env(safe-area-inset-top,0px)+42px),52px)]'
                : 'pt-[max(env(safe-area-inset-top,0px),14px)]'
            } pb-2 flex items-center justify-between shrink-0 transition-all duration-200`}
          >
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
            <div className="flex items-center gap-1.5">
              {isDeviceLocked && (
                <button
                  type="button"
                  onClick={() => void handleRequestDeviceUnlock()}
                  className="lg-btn-3d rounded-full px-2.5 py-1 text-[10px] font-bold text-amber-200 bg-amber-950/60 border border-amber-400/40 inline-flex items-center gap-1 cursor-pointer"
                  title="Thiết bị đang ở màn hình khóa — Bấm để mở khóa"
                >
                  <Lock className="w-3 h-3" />
                  Đang khóa
                </button>
              )}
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
                {isAiThinking
                  ? 'Đang nghĩ...'
                  : !ttsMuted && ttsSnapshot.state === 'speaking'
                    ? 'Đang nói...'
                    : micPermissionState !== 'granted' || voiceState === 'permission_denied'
                      ? 'Cấp quyền Mic'
                      : voiceState === 'awake_command'
                        ? 'Đang nghe lệnh...'
                        : voiceState === 'waiting_wake'
                          ? `Đợi "${hotword}"...`
                          : 'Bật Micro'}
              </button>
            </div>
          </header>
        )}

        <main
          ref={swipeContainerRef}
          onTouchStart={handleSwipeTouchStart}
          onTouchMove={handleSwipeTouchMove}
          onTouchEnd={handleSwipeTouchEnd}
          onTouchCancel={handleSwipeTouchEnd}
          className={
            isWebFullActive
              ? 'flex-1 min-h-0 overflow-hidden pt-[max(env(safe-area-inset-top,0px),8px)] pb-[82px] flex flex-col touch-pan-y'
              : 'flex-1 min-h-0 overflow-hidden flex flex-col touch-pan-y'
          }
        >
          <div
            className="flex w-full h-full will-change-transform"
            style={{
              transform: `translate3d(calc(-${(activeTab - 1) * 100}% + ${dragOffsetPx}px), 0, 0)`,
              transition: isSwiping ? 'none' : 'transform 280ms cubic-bezier(0.22, 1, 0.36, 1)',
            }}
          >
            {/* Slide 1: Thông báo */}
            <section className="w-full h-full shrink-0 overflow-y-auto px-3.5 pt-2">
              {isDeviceLocked ? (
                <LockscreenPrivacyShield
                  theme={theme}
                  title="Thông báo riêng tư đang được khóa"
                  description="Đang ở màn hình khóa. Mở khóa điện thoại (PIN / vân tay / khuôn mặt) để xem tin nhắn Zalo, Messenger và danh sách thông báo."
                  onRequestUnlock={() => void handleRequestDeviceUnlock()}
                  isUnlocking={isUnlockingDevice}
                />
              ) : (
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
                  homeAddress={homeAddress}
                  onSyncNotifSettings={(settings) => {
                    saveNativeNotificationSettings(settings);
                  }}
                  onAddHistory={(entry) => appendHistory(entry)}
                />
              )}
            </section>

            {/* Slide 2: Lịch sử */}
            <section className="w-full h-full shrink-0 overflow-y-auto px-3.5 pt-2">
              {isDeviceLocked ? (
                <LockscreenPrivacyShield
                  theme={theme}
                  title="Lịch sử cá nhân đang được khóa"
                  description="Đang ở màn hình khóa. Mở khóa điện thoại để xem lịch sử thông báo, cuộc gọi và hội thoại trước đó."
                  onRequestUnlock={() => void handleRequestDeviceUnlock()}
                  isUnlocking={isUnlockingDevice}
                />
              ) : (
                <Tab2History
                  theme={theme}
                  history={history}
                  appVolume={appVolume}
                  activeVoice={activeVoice}
                  onDeleteItem={(id) =>
                    setHistory((prev) => {
                      const next = prev.filter((x) => x.id !== id);
                      saveHistoryToStorage(next);
                      return next;
                    })
                  }
                  onClearAll={() => {
                    setHistory([]);
                    saveHistoryToStorage([]);
                  }}
                />
              )}
            </section>

            {/* Slide 3: Trợ Lý */}
            <section className="w-full h-full shrink-0 overflow-hidden flex flex-col">
              <Tab3Assistant
                theme={theme}
                voiceState={voiceState}
                alwaysListenEnabled={alwaysListenEnabled}
                onToggleAlwaysListen={handleToggleAlwaysListen}
                micPermissionState={micPermissionState}
                micLevel={micLevel}
                isAiThinking={isAiThinking}
                ttsMuted={ttsMuted}
                onToggleTtsMuted={(muted) => {
                  setTtsMuted(muted);
                  setTtsMutedState(muted);
                }}
                hotword={hotword}
                interimTranscript={interimTranscript}
                lastCommittedSpeech={lastCommittedSpeech}
                networkToast={networkToast}
                messages={
                  isDeviceLocked
                    ? messages.filter((m) => {
                        const parts = m.id.split('-');
                        const ts = Number(parts[parts.length - 1]);
                        return (
                          m.id.startsWith('lock-') ||
                          m.id.startsWith('w-') ||
                          (Number.isFinite(ts) && ts >= lockSessionStartedAtRef.current)
                        );
                      })
                    : messages
                }
                onSendCommand={(cmd) => handleSendCommand(cmd, 'button')}
                musicTelemetry={musicTelemetry}
                hasActiveMedia={hasActiveMedia}
                musicDuckStatus={musicDuckStatus}
                onToggleMusicPlayPause={() => controlMusic('toggle', { source: 'button' })}
                selfTest={selfTest}
                onStartSelfTest={runSelfTest}
                onSkipSelfTestStep={() => skipStepResolverRef.current?.()}
                onCloseSelfTest={() => setSelfTest((s) => ({ ...s, visible: false }))}
                isKeyboardOpen={isKeyboardOpen}
              />
            </section>

            {/* Slide 4: Web & Single Media Player (mounted cleanly across swipes) */}
            <section
              className={
                isWebFullActive
                  ? 'w-full h-full shrink-0 overflow-hidden flex flex-col'
                  : 'w-full h-full shrink-0 overflow-y-auto px-3.5 pt-2'
              }
            >
              {(hasOpenedWeb || hasActiveMedia || activeTab === 4) && (
                <div className={isWebFullActive ? 'flex-1 min-h-0 flex flex-col h-full' : 'block'}>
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
                    isTabActive={activeTab === 4}
                    isSwiping={isSwiping}
                    isDeviceLocked={isDeviceLocked}
                    homeAddress={homeAddress}
                    homeCoords={homeCoords}
                    isRescanningHome={isRescanningHome}
                    onRescanHomeAddress={() => {
                      scanAndSaveHomeGps(true);
                    }}
                    onToggleFullWeb={(full) => setWebFullMode(full)}
                    onChangeMusicVolume={(pct) => setMusicVolumePercent(pct)}
                    onOpenMusic={(name, isMovie) => {
                      controlMusic('open', { songName: name, isMovie, source: 'button' });
                    }}
                    onRequestToggleMusic={() => {
                      controlMusic('toggle', { source: 'button' });
                    }}
                    onStartMapsNavigation={(dest) => {
                      void openGoogleMapsNavigationNative(dest);
                    }}
                    onChangeMode={(m, u, vid, title) => {
                      setHasOpenedWeb(true);
                      setIslandDismissed(false);
                      if (m === 'video' || m === 'youtube') {
                        tab4PlayerRef.current?.stopMusicOnly();
                      } else if (m === 'music') {
                        tab4PlayerRef.current?.stopMovieOnly();
                      }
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
                      triggerWakeSwitchToAssistantTab(false);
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
            </section>

            {/* Slide 5: Cài đặt */}
            <section className="w-full h-full shrink-0 overflow-y-auto px-3.5 pt-2">
              {isDeviceLocked ? (
                <LockscreenPrivacyShield
                  theme={theme}
                  title="Cài đặt & Kho API Key đang được khóa"
                  description="Đang ở màn hình khóa. Mở khóa điện thoại để xem hoặc chỉnh sửa API Key, quyền hệ thống và trợ lý mặc định."
                  onRequestUnlock={() => void handleRequestDeviceUnlock()}
                  isUnlocking={isUnlockingDevice}
                />
              ) : (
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
                  onToggleLockscreen={(val) => {
                    setLockscreenMode(val);
                    sendNativeBridgeAction('setLockscreenEnabled', { enabled: val });
                  }}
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
                onUpdateApiKey={(id, val) => {
                  dismissFloatingNotice('apikey');
                  setApiKeys((prev) => prev.map((k) => (k.id === id ? { ...k, key: val } : k)));
                }}
                onSaveApiKey={(id, forcedStatus) => {
                  dismissFloatingNotice('apikey');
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
                  dismissFloatingNotice('apikey');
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
                  dismissFloatingNotice('apikey');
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
                onTestHotwordVoice={async () => {
                  enterAssistantMusicInterrupt();
                  setWakePulseTick((t) => t + 1);
                  switchToTab(3);
                  const ok = await voiceWakeManager.startAlwaysListening('awake_command');
                  setAlwaysListenEnabled(ok);
                  if (ok) {
                    speakReply('Dạ em nghe, anh Lương cần gì ạ', false);
                  }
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
                onOpenWebLoginUrl={(loginUrl) => {
                  setHasOpenedWeb(true);
                  setWebMode('google');
                  setWebUrl(loginUrl);
                  switchToTab(4);
                }}
                bubbleEnabled={bubbleEnabled}
                onToggleBubble={(val) => {
                  setBubbleEnabled(val);
                  try {
                    localStorage.setItem('troly_bubble_enabled', String(val));
                  } catch {
                    // ignore
                  }
                  sendNativeBridgeAction('setBubbleEnabled', { enabled: val });
                  if (!val) {
                    clearBubbleHideTimer();
                    sendNativeBridgeAction('hideFloatingBubble');
                  }
                }}
                />
              )}
            </section>
          </div>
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
              switchToTab(3);
            }}
          />
        )}

        {/* Bottom 5-Tab Liquid Glass 3D Navigation Bar (Hidden when soft keyboard opens so it never overlaps) */}
        {!isKeyboardOpen && (
          <nav
            onTouchStart={handleSwipeTouchStart}
            onTouchMove={handleSwipeTouchMove}
            onTouchEnd={handleSwipeTouchEnd}
            onTouchCancel={handleSwipeTouchEnd}
            className="absolute bottom-3 left-3 right-3 z-30 touch-pan-y"
          >
            <div
              style={{ background: theme.cardBg }}
              className={`${theme.isLight ? 'lg-glass-light' : 'lg-glass'} relative h-[68px] rounded-[28px] px-2 flex items-center justify-between`}
            >
              <NavTabButton
                active={activeTab === 1}
                label="Thông báo"
                gradient="linear-gradient(135deg, #38bdf8, #0284c7)"
                onClick={() => switchToTab(1)}
                icon={<Bell className="w-4 h-4" />}
                textColor={theme.textPrimary}
              />
              <NavTabButton
                active={activeTab === 2}
                label="Lịch sử"
                gradient="linear-gradient(135deg, #818cf8, #4f46e5)"
                onClick={() => switchToTab(2)}
                icon={<History className="w-4 h-4" />}
                textColor={theme.textPrimary}
              />

              <div className="w-[82px] shrink-0" />

              <NavTabButton
                active={activeTab === 4}
                label="Web"
                gradient="linear-gradient(135deg, #34d399, #059669)"
                onClick={() => switchToTab(4)}
                icon={<Globe className="w-4 h-4" />}
                textColor={theme.textPrimary}
              />
              <NavTabButton
                active={activeTab === 5}
                label="Cài đặt"
                gradient="linear-gradient(135deg, #f472b6, #db2777)"
                onClick={() => switchToTab(5)}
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
                      switchToTab(3);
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
        )}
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
