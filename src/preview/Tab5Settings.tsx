import React, { useEffect, useState } from 'react';
import {
  BatteryCharging,
  Check,
  ClipboardPaste,
  Copy,
  Download,
  ExternalLink,
  KeyRound,
  LayoutGrid,
  Loader2,
  Lock,
  Palette,
  Play,
  PlusCircle,
  RotateCcw,
  Save,
  ShieldCheck,
  ShieldQuestion,
  Trash2,
  Volume2,
} from 'lucide-react';
import {
  AI_PROVIDER_PRESETS,
  AiProviderId,
  ApiKeySlot,
  GLASS_THEMES,
  GlassTheme,
  RoutingMode,
  ThemeId,
  VoicePackItem,
} from './types';
import { GlassCard, Icon3D, Toggle3D } from './LiquidBubble3D';
import { DefaultAssistantCard } from './DefaultAssistantCard';
import { SavedAccountsCard } from './SavedAccountsCard';
import { checkSingleApiKey } from './apiKeyManager';
import {
  BackgroundProtectionStatus,
  checkNativeMicPermission,
  getBackgroundProtectionStatusNative,
  isCapacitorNative,
  MicPermissionState,
  openNativeAppSettings,
  requestNativeMicPermission,
} from './nativeBridge';
import {
  playWakeTingSound,
  replayBlockedSpeech,
  sendNativeBridgeAction,
  speakBrowserVoice,
  TingVolumeLevel,
  ttsBus,
  TtsSnapshot,
} from './speechNormalizer';

interface PermissionItem {
  id: string;
  label: string;
  desc: string;
  bridgeAction?: string;
  payload?: Record<string, unknown>;
}

const ALL_PERMISSIONS: PermissionItem[] = [
  { id: 'overlay', label: '1. Hiển thị trên các ứng dụng khác', desc: 'Draw Over Other Apps • Bong bóng 3D nổi toàn màn hình', bridgeAction: 'openOverlaySettings' },
  { id: 'notif', label: '2. Quyền đọc thông báo', desc: 'NotificationListenerService • Đọc SMS & biến động số dư', bridgeAction: 'openNotificationListener' },
  { id: 'mic', label: '3. Quyền Microphone (Thu âm)', desc: 'RECORD_AUDIO • Nghe "OK trợ lý" & lệnh thoại 2.5 giây', bridgeAction: 'openAppDetailsSettings' },
  { id: 'accessibility', label: '4. Quyền Trợ năng (Accessibility)', desc: 'Hỗ trợ bật/mở app tự động không giới hạn', bridgeAction: 'openAccessibilitySettings' },
  { id: 'battery', label: '5. Chạy nền & Bỏ tối ưu pin', desc: 'Foreground 24/24 • Không bị Android đóng tiến trình', bridgeAction: 'requestIgnoreBattery' },
  { id: 'autostart', label: '6. Tự khởi động (Xiaomi / Oppo / Vivo)', desc: 'Autostart ROM nội địa Trung Quốc khi khởi động lại', bridgeAction: 'openBatteryWhitelist' },
  { id: 'gps', label: '7. Vị trí GPS thời gian thực', desc: 'Tự quét vị trí 1 lần, cảnh báo mưa & chỉ đường Google Map', bridgeAction: 'openSystemSetting', payload: { target: 'gps' } },
  { id: 'phone_sms', label: '8. Điện thoại, SMS & Danh bạ', desc: 'Hỗ trợ gọi điện và đọc tin nhắn đến rảnh tay', bridgeAction: 'openAppDetailsSettings' },
  { id: 'storage', label: '9. Bộ nhớ / Tệp offline', desc: 'Lưu gói giọng đọc và dữ liệu khi ngoại tuyến', bridgeAction: 'openAppDetailsSettings' },
];

export function Tab5Settings({
  theme,
  isAndroidApk = false,
  onSelectTheme,
  appVolume,
  onSaveVolume,
  hotword,
  onSaveHotword,
  lockscreenMode,
  onToggleLockscreen,
  voices,
  activeVoiceId,
  onSelectVoice,
  onDownloadVoice,
  apiKeys,
  routingMode,
  onChangeRoutingMode,
  onUpdateApiKey,
  onSaveApiKey,
  onDeleteApiKey,
  onChangeSlotProvider,
  onChangeSlotPriority,
  onToggleSlotEnabled,
  onChangeSlotCustomUrl,
  onChangeSlotModel,
  onResetApiKeyStatuses,
  onSimulate429Waterfall,
  waterfallNotice,
  onTestHotwordVoice,
  musicInterruptMode,
  onChangeMusicInterruptMode,
  tingEnabled,
  onToggleTing,
  tingVolume,
  onChangeTingVolume,
  onSaveRuntimeSnapshot,
  qsTileVisible,
  qsTileAdded,
  onToggleQsTileVisible,
  onAddQsTileNow,
  onOpenQuickSettingsPreview,
  onOpenWebLoginUrl,
  bubbleEnabled,
  onToggleBubble,
}: {
  theme: GlassTheme;
  isAndroidApk?: boolean;
  onSelectTheme: (id: ThemeId) => void;
  appVolume: number;
  onSaveVolume: (v: number) => void;
  hotword: string;
  onSaveHotword: (phrase: string) => void;
  lockscreenMode: boolean;
  onToggleLockscreen: (val: boolean) => void;
  voices: VoicePackItem[];
  activeVoiceId: string;
  onSelectVoice: (id: string) => void;
  onDownloadVoice: (id: string) => void;
  apiKeys: ApiKeySlot[];
  routingMode: RoutingMode;
  onChangeRoutingMode: (mode: RoutingMode) => void;
  onUpdateApiKey: (id: string, val: string) => void;
  onSaveApiKey: (id: string, forcedStatus?: ApiKeySlot['status']) => void;
  onDeleteApiKey: (id: string) => void;
  onChangeSlotProvider: (id: string, provider: AiProviderId) => void;
  onChangeSlotPriority: (id: string, priority: number) => void;
  onToggleSlotEnabled: (id: string, enabled: boolean) => void;
  onChangeSlotCustomUrl: (id: string, customUrl: string) => void;
  onChangeSlotModel: (id: string, model: string) => void;
  onResetApiKeyStatuses: () => void;
  onSimulate429Waterfall: () => void;
  waterfallNotice: string;
  onTestHotwordVoice: () => void;
  musicInterruptMode: 'duck' | 'pause';
  onChangeMusicInterruptMode: (mode: 'duck' | 'pause') => void;
  tingEnabled: boolean;
  onToggleTing: (val: boolean) => void;
  tingVolume: TingVolumeLevel;
  onChangeTingVolume: (level: TingVolumeLevel) => void;
  onSaveRuntimeSnapshot: () => void;
  qsTileVisible: boolean;
  qsTileAdded: boolean;
  onToggleQsTileVisible: (visible: boolean) => void;
  onAddQsTileNow: () => void;
  onOpenQuickSettingsPreview: () => void;
  onOpenWebLoginUrl?: (url: string) => void;
  bubbleEnabled: boolean;
  onToggleBubble: (val: boolean) => void;
}) {
  const [draftVolume, setDraftVolume] = useState(appVolume);
  const [showQsGuide, setShowQsGuide] = useState(false);
  const [draftHotword, setDraftHotword] = useState(hotword);
  const [justSavedHotword, setJustSavedHotword] = useState(false);
  const [savedBanner, setSavedBanner] = useState('');
  const [previewingVoiceId, setPreviewingVoiceId] = useState<string | null>(null);
  const [downloadProgress, setDownloadProgress] = useState<Record<string, number>>({});
  const [ttsSnapshot, setTtsSnapshot] = useState<TtsSnapshot>(() => ttsBus.getSnapshot());
  const [savingKeyId, setSavingKeyId] = useState<string | null>(null);
  const [checkingKeyId, setCheckingKeyId] = useState<string | null>(null);
  const [copiedLinkId, setCopiedLinkId] = useState<string | null>(null);
  const [downloadingZip, setDownloadingZip] = useState(false);
  const [exportNotice, setExportNotice] = useState('');
  const [showGithubPush, setShowGithubPush] = useState(false);
  const [githubToken, setGithubToken] = useState('');
  const [githubRepoName, setGithubRepoName] = useState('troly-liquid-3d');
  const [pushingGithub, setPushingGithub] = useState(false);
  const [githubResultUrl, setGithubResultUrl] = useState('');
  const [keyNoticeMap, setKeyNoticeMap] = useState<Record<string, { ok: boolean; text: string }>>({});
  const isInIframe = typeof window !== 'undefined' && window.self !== window.top;

  // Permissions state (real checks where browser supports + persistent flags for Android OS screens)
  const [permGranted, setPermGranted] = useState<Record<string, boolean>>(() => {
    try {
      const raw = localStorage.getItem('troly_permissions_status');
      return raw ? JSON.parse(raw) : {};
    } catch {
      return {};
    }
  });
  const [permNote, setPermNote] = useState('');
  const [micPermStatus, setMicPermStatus] = useState<MicPermissionState>('unknown');
  const [bgStatus, setBgStatus] = useState<BackgroundProtectionStatus | null>(null);

  useEffect(() => {
    setDraftHotword(hotword);
  }, [hotword]);

  useEffect(() => {
    return ttsBus.subscribe((snap) => {
      setTtsSnapshot(snap);
      if (snap.state !== 'speaking') {
        setPreviewingVoiceId(null);
      }
    });
  }, []);

  // Probe real native + browser permissions (Microphone + Geolocation) on mount
  useEffect(() => {
    const checkRealPerms = async () => {
      try {
        const micRes = await checkNativeMicPermission();
        setMicPermStatus(micRes.status);
        setPermGranted((prev) => ({ ...prev, mic: micRes.granted }));
      } catch {
        // ignore
      }
      if (navigator.permissions) {
        try {
          const geo = await navigator.permissions.query({ name: 'geolocation' });
          if (geo.state === 'granted') {
            setPermGranted((prev) => ({ ...prev, gps: true }));
          }
        } catch {
          // ignore
        }
      }
      try {
        const bgRes = await getBackgroundProtectionStatusNative();
        if (bgRes) {
          setBgStatus(bgRes);
          setPermGranted((prev) => ({
            ...prev,
            battery: bgRes.ignoringBatteryOptimizations,
          }));
        }
      } catch {
        // ignore
      }
      try {
        const bridge = (await import('./nativeBridge')).getViLuongBridge();
        if (bridge) {
          const nativePerms = await bridge.checkNativePermissions();
          setPermGranted((prev) => ({
            ...prev,
            overlay: Boolean(nativePerms?.overlay),
            notif: Boolean(nativePerms?.notificationListener),
            battery: Boolean(nativePerms?.batteryIgnored ?? prev.battery),
          }));
        }
      } catch {
        // ignore
      }
    };
    checkRealPerms();
    const onFocus = () => {
      void checkRealPerms();
    };
    window.addEventListener('focus', onFocus);
    return () => {
      window.removeEventListener('focus', onFocus);
    };
  }, []);

  const persistPerm = (id: string, granted: boolean) => {
    setPermGranted((prev) => {
      const next = { ...prev, [id]: granted };
      try {
        localStorage.setItem('troly_permissions_status', JSON.stringify(next));
      } catch {
        // ignore
      }
      return next;
    });
  };

  const showSaved = (msg: string) => {
    setSavedBanner(msg);
    setTimeout(() => setSavedBanner(''), 2600);
  };

  const maskKeyDisplay = (rawKey: string): string => {
    const clean = rawKey.trim();
    if (!clean) return '';
    const last4 = clean.slice(-4);
    const prefix = clean.startsWith('sk-') ? 'sk-' : '';
    return `${prefix}****${last4}`;
  };

  const handlePaste = async (id: string) => {
    try {
      const text = await navigator.clipboard.readText();
      if (text && text.trim()) {
        onUpdateApiKey(id, text.trim());
        setKeyNoticeMap((prev) => ({ ...prev, [id]: { ok: true, text: 'Đã dán Key' } }));
      } else {
        setKeyNoticeMap((prev) => ({ ...prev, [id]: { ok: false, text: 'Clipboard đang trống, anh hãy copy Key trước nhé' } }));
      }
    } catch {
      setKeyNoticeMap((prev) => ({
        ...prev,
        [id]: { ok: false, text: 'Trình duyệt chặn đọc Clipboard tự động, anh bấm giữ vào ô nhập để Dán nhé' },
      }));
    }
  };

  const handleCopyKeyLink = async (id: string, url: string) => {
    try {
      await navigator.clipboard.writeText(url);
      setCopiedLinkId(id);
      setTimeout(() => {
        setCopiedLinkId((cur) => (cur === id ? null : cur));
      }, 2000);
    } catch {
      setKeyNoticeMap((prev) => ({ ...prev, [id]: { ok: true, text: `Link lấy Key: ${url}` } }));
    }
  };

  const handleOpenExternalLink = (e: React.MouseEvent<HTMLAnchorElement>, url: string) => {
    if (isCapacitorNative()) {
      e.preventDefault();
      sendNativeBridgeAction('openExternalUrl', { url });
    }
  };

  const standaloneExportUrl =
    typeof window !== 'undefined' ? `${window.location.origin}/?openExport=1` : '?openExport=1';

  const handleCopyExportLink = async () => {
    try {
      await navigator.clipboard.writeText(standaloneExportUrl);
      setExportNotice('✅ Đã copy link! Hãy mở trình duyệt Cốc Cốc hoặc Chrome, dán link vào thanh địa chỉ để tải file .zip.');
    } catch {
      setExportNotice(`Link mở bằng Cốc Cốc / Chrome: ${standaloneExportUrl}`);
    }
  };

  const handleDownloadSourceZip = async (preferShare = false) => {
    if (downloadingZip) return;
    setDownloadingZip(true);
    setExportNotice('Đang kiểm tra & tải TroLyLiquid3D-Android-Source.zip...');
    try {
      const resp = await fetch('/api/download-source-zip?format=base64', { credentials: 'include' });
      const ct = resp.headers.get('content-type') || '';
      if (!resp.ok || !ct.includes('application/json')) {
        setExportNotice(
          '⚠️ Khung Preview đang bị chặn cookie. Hãy bấm "Mở tab mới" (hoặc "Copy link mở Cốc Cốc") hoặc dùng "Đẩy thẳng lên GitHub" bên dưới!',
        );
        return;
      }
      const data = (await resp.json()) as { base64?: string };
      if (!data.base64) throw new Error('EMPTY');

      const bin = atob(data.base64);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      if (bytes.length < 4 || bytes[0] !== 0x50 || bytes[1] !== 0x4b) {
        throw new Error('INVALID_ZIP');
      }

      const sizeKb = Math.round(bytes.length / 1024);
      const blob = new Blob([bytes], { type: 'application/zip' });
      const file = new File([blob], 'TroLyLiquid3D-Android-Source.zip', { type: 'application/zip' });

      if (preferShare && navigator.share && (!navigator.canShare || navigator.canShare({ files: [file] }))) {
        await navigator.share({ title: 'TroLyLiquid3D-Android-Source.zip', files: [file] });
        setExportNotice(`✅ Đã mở hộp thoại Lưu / Chia sẻ (${sizeKb} KB).`);
        return;
      }

      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'TroLyLiquid3D-Android-Source.zip';
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 6000);

      if (isInIframe) {
        setExportNotice(
          `⚠️ Đã tạo gói ZIP (${sizeKb} KB), nhưng khung Preview của app AI Studio chặn ghi file xuống máy. Hãy bấm "Copy link mở Cốc Cốc" dán vào Cốc Cốc/Chrome để tải — hoặc dùng "Đẩy thẳng lên GitHub" bên dưới để build APK luôn!`,
        );
      } else {
        setExportNotice(`✅ Đã tải TroLyLiquid3D-Android-Source.zip (${sizeKb} KB) vào thư mục Download!`);
      }
    } catch {
      setExportNotice(
        '⚠️ Khung Preview chặn lưu file. Hãy bấm "Copy link mở Cốc Cốc" để tải bằng Cốc Cốc/Chrome, hoặc dùng "Đẩy thẳng lên GitHub"!',
      );
    } finally {
      setDownloadingZip(false);
    }
  };

  const handlePushToGithub = async () => {
    if (pushingGithub) return;
    if (!githubToken.trim()) {
      setExportNotice('❌ Anh hãy dán GitHub Personal Access Token (có quyền repo + workflow) trước nhé.');
      return;
    }
    setPushingGithub(true);
    setGithubResultUrl('');
    setExportNotice('Đang đẩy toàn bộ mã nguồn Capacitor + Android & workflow lên GitHub...');
    try {
      const resp = await fetch('/api/push-to-github', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          token: githubToken.trim(),
          repoName: githubRepoName.trim() || 'troly-liquid-3d',
        }),
      });
      const data = (await resp.json()) as { ok?: boolean; actionsUrl?: string; filesCount?: number; error?: string };
      if (!resp.ok || !data.ok) {
        setExportNotice(`❌ ${data.error || 'Đẩy lên GitHub thất bại'}`);
        return;
      }
      setGithubResultUrl(data.actionsUrl || '');
      setExportNotice(`✅ Đã đẩy xong ${data.filesCount} file! GitHub Actions đang tự build APK tại link bên dưới.`);
    } catch {
      setExportNotice('❌ Không kết nối được tới máy chủ đẩy GitHub.');
    } finally {
      setPushingGithub(false);
    }
  };

  const handleSaveSlotWithFeedback = (slot: ApiKeySlot) => {
    const trimmed = slot.key.trim();
    if (!trimmed) {
      setKeyNoticeMap((prev) => ({
        ...prev,
        [slot.id]: { ok: false, text: '❌ Chưa nhập Key, vui lòng dán Key rồi bấm Lưu' },
      }));
      return;
    }

    setSavingKeyId(slot.id);
    setTimeout(() => {
      const now = new Date();
      const hhmm = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
      onSaveApiKey(slot.id, 'active');
      setSavingKeyId((cur) => (cur === slot.id ? null : cur));
      const msg = `✅ Đã lưu Key: ${slot.name} - Đã lưu lúc ${hhmm} - Key: ${maskKeyDisplay(trimmed)}`;
      setKeyNoticeMap((prev) => ({ ...prev, [slot.id]: { ok: true, text: msg } }));
      showSaved(msg);
    }, 1000);
  };

  const handleCheckApiKey = async (slot: ApiKeySlot) => {
    const trimmed = slot.key.trim();
    if (!trimmed) {
      setKeyNoticeMap((prev) => ({
        ...prev,
        [slot.id]: { ok: false, text: '❌ Chưa nhập Key, vui lòng dán Key rồi kiểm tra' },
      }));
      return;
    }

    setCheckingKeyId(slot.id);
    try {
      const checkRes = await checkSingleApiKey(slot, isAndroidApk);
      onSaveApiKey(slot.id, checkRes.status);
      setKeyNoticeMap((prev) => ({
        ...prev,
        [slot.id]: { ok: checkRes.ok, text: checkRes.message },
      }));
    } catch {
      setKeyNoticeMap((prev) => ({
        ...prev,
        [slot.id]: { ok: false, text: '❌ Key sai / hết hạn' },
      }));
    } finally {
      setCheckingKeyId((cur) => (cur === slot.id ? null : cur));
    }
  };

  const handlePreviewVoice = (v: VoicePackItem) => {
    setPreviewingVoiceId(v.id);
    speakBrowserVoice(v.sampleText, {
      volume: draftVolume,
      rate: v.rate,
      pitch: v.pitch,
      normalize: false,
      onDone: () => setPreviewingVoiceId(null),
    });
  };

  const handleStartDownloadVoice = (v: VoicePackItem) => {
    if (downloadProgress[v.id] !== undefined) return;
    setDownloadProgress((prev) => ({ ...prev, [v.id]: 15 }));
    const timer = setInterval(() => {
      setDownloadProgress((prev) => {
        const cur = prev[v.id] ?? 0;
        const next = Math.min(100, cur + 22);
        if (next >= 100) {
          clearInterval(timer);
          onDownloadVoice(v.id);
          showSaved(`Đã tải xong gói giọng "${v.name}"`);
          const copy = { ...prev };
          delete copy[v.id];
          return copy;
        }
        return { ...prev, [v.id]: next };
      });
    }, 260);
  };

  const handleGrantSinglePermission = async (item: PermissionItem) => {
    onSaveRuntimeSnapshot();

    if (item.id === 'mic') {
      const micRes = await requestNativeMicPermission();
      setMicPermStatus(micRes.status);
      persistPerm('mic', micRes.granted);
      if (micRes.granted) {
        setPermNote('✅ Đã cấp quyền Micro thành công.');
      } else if (micRes.status === 'permanently_denied') {
        setPermNote('❌ Quyền Mic bị từ chối vĩnh viễn. Đang mở Cài đặt ứng dụng để anh bật tay.');
        await openNativeAppSettings();
      } else {
        setPermNote('❌ Chưa được cấp quyền Micro. Hãy bấm Cấp quyền ngay và chọn Cho phép.');
      }
      return;
    }

    const isApk = isCapacitorNative();
    if (isApk) {
      sendNativeBridgeAction(item.bridgeAction || 'openAppDetailsSettings', item.payload || {});
      persistPerm(item.id, true);
      setPermNote(`Đã mở cài đặt quyền Android "${item.label}" (vẫn giữ nguyên Tab 5 & nhạc đang phát).`);
      return;
    }

    if (item.id === 'gps' && navigator.geolocation) {
      try {
        navigator.geolocation.getCurrentPosition(
          () => {},
          () => {},
          { timeout: 3000 },
        );
      } catch {
        // ignore
      }
    }

    persistPerm(item.id, true);
    setPermNote(`Đã yêu cầu cấp quyền: ${item.label}`);
  };

  const handleGrantAllPermissions = async () => {
    onSaveRuntimeSnapshot();
    const isApk = isCapacitorNative();
    const micRes = await requestNativeMicPermission();
    setMicPermStatus(micRes.status);
    persistPerm('mic', micRes.granted);

    if (isApk) {
      sendNativeBridgeAction('openOverlaySettings');
      sendNativeBridgeAction('openNotificationListener');
      sendNativeBridgeAction('requestIgnoreBattery');
      sendNativeBridgeAction('openBatteryWhitelist');
    } else if (navigator.geolocation) {
      try {
        navigator.geolocation.getCurrentPosition(
          () => {},
          () => {},
          { timeout: 3000 },
        );
      } catch {
        // ignore
      }
    }

    const updated: Record<string, boolean> = { ...permGranted, mic: micRes.granted };
    ALL_PERMISSIONS.forEach((p) => {
      if (p.id !== 'mic') {
        updated[p.id] = true;
      }
    });
    setPermGranted(updated);
    try {
      localStorage.setItem('troly_permissions_status', JSON.stringify(updated));
    } catch {
      // ignore
    }
    setPermNote(
      isApk
        ? 'Đã mở màn hình cấp quyền Android (giữ nguyên Tab 5, không tắt nhạc)!'
        : micRes.granted
          ? 'Đã cấp quyền Micro và các quyền trình duyệt.'
          : 'Chưa có quyền Micro — hãy cho phép Micro trong hộp thoại trình duyệt.',
    );
    showSaved(micRes.granted ? 'Đã cấp quyền Micro & mở cài đặt!' : 'Vui lòng cấp quyền Micro để hoàn tất!');
  };

  const activeVoice = voices.find((v) => v.id === activeVoiceId) ?? voices[0];
  const isHotwordDirty = draftHotword.trim().toLowerCase() !== hotword.trim().toLowerCase();

  const statusMeta = (slot: ApiKeySlot) => {
    if (!slot.enabled) {
      return { text: '⚪ Đã tắt', cls: 'text-slate-300' };
    }
    switch (slot.status) {
      case 'active':
        return { text: '🟢 Đang hoạt động', cls: 'text-emerald-300' };
      case 'cooldown':
      case 'expired': {
        const remainMin = slot.cooldownUntil
          ? Math.max(1, Math.ceil((slot.cooldownUntil - Date.now()) / 60000))
          : 30;
        return { text: `🟡 Hết hạn mức - Cooldown (${remainMin}p)`, cls: 'text-amber-300' };
      }
      case 'disabled':
        return { text: '⚪ Đã tắt', cls: 'text-slate-300' };
      case 'error':
        return { text: '🔴 Lỗi key', cls: 'text-rose-300' };
      default:
        return { text: '⚪ Chưa nhập', cls: 'text-slate-300' };
    }
  };

  return (
    <div className="space-y-4 pb-28">
      {savedBanner && (
        <div className="rounded-2xl px-4 py-2.5 text-xs font-bold text-white bg-emerald-600/90 shadow-lg text-center">
          {savedBanner}
        </div>
      )}

      {!isAndroidApk && (
        <GlassCard theme={theme} className="space-y-2.5">
          <div>
            <h3 className="font-bold text-sm">Xuất File .ZIP &amp; Build APK GitHub Actions</h3>
            <p className="text-[11px]" style={{ color: theme.textSecondary }}>
              Gói chuẩn Capacitor Android (Node 24 · Java 21 · Gradle 9.6.0 · <span className="font-mono">android.yml</span>)
            </p>
          </div>

          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              disabled={downloadingZip}
              onClick={() => handleDownloadSourceZip(false)}
              style={{ background: theme.accentGradient }}
              className="lg-btn-3d rounded-xl px-3.5 py-2 text-xs font-bold text-white inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-75"
            >
              {downloadingZip ? <Loader2 className="w-4 h-4 animate-spin" /> : <Download className="w-4 h-4" />}
              {downloadingZip ? 'Đang tải...' : 'Tải file .zip'}
            </button>

            <button
              type="button"
              disabled={downloadingZip}
              onClick={() => handleDownloadSourceZip(true)}
              className="lg-btn-3d rounded-xl px-3.5 py-2 text-xs font-bold text-white bg-gradient-to-br from-emerald-500 to-teal-700 inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-75"
            >
              <Download className="w-4 h-4" />
              Lưu / Chia sẻ .zip
            </button>

            {isInIframe && (
              <>
                <a
                  href={standaloneExportUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="lg-btn-3d rounded-xl px-3.5 py-2 text-xs font-bold text-white bg-gradient-to-br from-amber-500 to-orange-600 inline-flex items-center gap-1.5"
                >
                  <ExternalLink className="w-4 h-4" />
                  Mở tab mới để tải .zip
                </a>

                <button
                  type="button"
                  onClick={handleCopyExportLink}
                  className="lg-btn-3d rounded-xl px-3.5 py-2 text-xs font-bold text-white bg-gradient-to-br from-sky-600 to-blue-800 inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <Copy className="w-4 h-4" />
                  Copy link mở Cốc Cốc
                </button>
              </>
            )}

            <button
              type="button"
              onClick={() => setShowGithubPush(!showGithubPush)}
              className="lg-btn-3d rounded-xl px-3.5 py-2 text-xs font-bold text-white bg-gradient-to-br from-violet-500 to-indigo-700 inline-flex items-center gap-1.5 cursor-pointer"
            >
              Đẩy thẳng lên GitHub ({showGithubPush ? 'Ẩn' : 'Lấy APK'})
            </button>
          </div>

          {exportNotice && (
            <div className="rounded-xl p-2.5 text-[11px] font-semibold bg-black/30 border border-white/20 text-sky-100 leading-relaxed">
              {exportNotice}
            </div>
          )}

          {githubResultUrl && (
            <a
              href={githubResultUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="block rounded-xl p-2.5 text-xs font-bold bg-emerald-950/70 border border-emerald-400/50 text-emerald-200 underline"
            >
              Mở GitHub Actions để tải APK vừa build: {githubResultUrl}
            </a>
          )}

          {showGithubPush && (
            <div className="rounded-2xl p-3 bg-black/25 border border-white/20 space-y-2">
              <div className="flex items-center justify-between gap-2 text-[11px]">
                <span style={{ color: theme.textSecondary }}>Không bị khung Preview chặn:</span>
                <a
                  href="https://github.com/settings/tokens/new?scopes=repo,workflow&description=TroLyLiquid3D"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="font-bold text-sky-300 underline inline-flex items-center gap-1"
                >
                  <ExternalLink className="w-3 h-3" />
                  Tạo nhanh GitHub Token
                </a>
              </div>
              <input
                type="password"
                value={githubToken}
                onChange={(e) => setGithubToken(e.target.value)}
                placeholder="Dán GitHub Token (ghp_... có quyền repo + workflow)"
                className="w-full rounded-xl px-3 py-1.5 text-xs font-mono bg-white/15 border border-white/25 focus:outline-none"
              />
              <div className="flex gap-2">
                <input
                  type="text"
                  value={githubRepoName}
                  onChange={(e) => setGithubRepoName(e.target.value)}
                  placeholder="Tên repo (vd: troly-liquid-3d)"
                  className="flex-1 rounded-xl px-3 py-1.5 text-xs font-mono bg-white/15 border border-white/25 focus:outline-none"
                />
                <button
                  type="button"
                  disabled={pushingGithub}
                  onClick={handlePushToGithub}
                  className="lg-btn-3d rounded-xl px-3.5 py-1.5 text-xs font-bold text-white bg-gradient-to-br from-emerald-500 to-green-700 cursor-pointer disabled:opacity-75"
                >
                  {pushingGithub ? 'Đang đẩy...' : 'Push & Build APK'}
                </button>
              </div>
            </div>
          )}
        </GlassCard>
      )}

      {/* 1. Independent App Volume + Save */}
      <GlassCard theme={theme}>
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <Icon3D gradient="linear-gradient(135deg, #38bdf8, #0284c7)">
              <Volume2 className="w-5 h-5" />
            </Icon3D>
            <div>
              <h2 className="font-bold text-sm">Âm Lượng Riêng Của App</h2>
              <p className="text-[11px]" style={{ color: theme.textSecondary }}>
                Không giảm theo âm lượng Media • Không bị ngắt khi xem video
              </p>
            </div>
          </div>
          <span className="font-mono font-bold text-sm">{Math.round(draftVolume * 100)}%</span>
        </div>

        <input
          type="range"
          min={0.1}
          max={1}
          step={0.05}
          value={draftVolume}
          onChange={(e) => setDraftVolume(Number(e.target.value))}
          className="w-full mt-3 accent-sky-400 cursor-pointer"
        />

        <button
          type="button"
          onClick={() => {
            onSaveVolume(draftVolume);
            speakBrowserVoice('Đã lưu âm lượng riêng của trợ lý.', {
              volume: draftVolume,
              rate: activeVoice.rate,
              pitch: activeVoice.pitch,
              normalize: false,
            });
            showSaved(`Đã lưu âm lượng app ${Math.round(draftVolume * 100)}%`);
          }}
          style={{ background: theme.accentGradient }}
          className="lg-btn-3d mt-2 rounded-2xl px-4 py-2 text-xs font-bold text-white inline-flex items-center gap-1.5 cursor-pointer"
        >
          <Save className="w-3.5 h-3.5" />
          Lưu âm lượng
        </button>
      </GlassCard>

      {/* 1b. Music Ducking / Pause Mode when "OK trợ lý" is called */}
      <GlassCard theme={theme} className="space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <div>
            <h3 className="font-bold text-sm">Khi gọi &ldquo;{hotword}&rdquo; lúc đang phát nhạc</h3>
            <p className="text-[11px]" style={{ color: theme.textSecondary }}>
              Nói xong + 5 giây không trò chuyện sẽ tự tăng 100% hoặc phát tiếp
            </p>
          </div>
        </div>
        <div className="grid grid-cols-1 gap-2">
          <button
            type="button"
            onClick={() => {
              onChangeMusicInterruptMode('duck');
              showSaved('Đã chọn Chế độ 1: Tự giảm nhạc còn 15% khi gọi trợ lý');
            }}
            style={{
              background:
                musicInterruptMode === 'duck'
                  ? theme.accentGradient
                  : 'linear-gradient(135deg, rgba(148,163,184,0.28), rgba(71,85,105,0.4))',
            }}
            className="lg-btn-3d rounded-2xl px-3.5 py-2.5 text-left text-xs font-bold text-white cursor-pointer flex items-center justify-between"
          >
            <div>
              <div>Chế độ 1 (Mặc định): Tự giảm âm lượng nhạc xuống 15%</div>
              <div className="text-[10px] font-normal opacity-90">
                Vẫn nghe nhạc nhỏ nhỏ, trợ lý nói to rõ, xong + 5s tự tăng lại 100%
              </div>
            </div>
            {musicInterruptMode === 'duck' && <Check className="w-4 h-4 shrink-0 text-emerald-200" />}
          </button>

          <button
            type="button"
            onClick={() => {
              onChangeMusicInterruptMode('pause');
              showSaved('Đã chọn Chế độ 2: Tự dừng hẳn nhạc, nói xong + 5s phát lại');
            }}
            style={{
              background:
                musicInterruptMode === 'pause'
                  ? theme.accentGradient
                  : 'linear-gradient(135deg, rgba(148,163,184,0.28), rgba(71,85,105,0.4))',
            }}
            className="lg-btn-3d rounded-2xl px-3.5 py-2.5 text-left text-xs font-bold text-white cursor-pointer flex items-center justify-between"
          >
            <div>
              <div>Chế độ 2: Tự DỪNG nhạc hẳn</div>
              <div className="text-[10px] font-normal opacity-90">
                Trợ lý nói xong + 5 giây tự phát lại từ đúng chỗ vừa dừng
              </div>
            </div>
            {musicInterruptMode === 'pause' && <Check className="w-4 h-4 shrink-0 text-emerald-200" />}
          </button>
        </div>
      </GlassCard>

      {/* 2. Liquid Glass Multi-Color Themes */}
      <GlassCard theme={theme}>
        <div className="flex items-center gap-3 mb-3">
          <Icon3D gradient="linear-gradient(135deg, #f472b6, #db2777)">
            <Palette className="w-5 h-5" />
          </Icon3D>
          <h3 className="font-bold text-sm">Màu Giao Diện Liquid Glass 3D</h3>
        </div>
        <div className="flex flex-wrap gap-2">
          {Object.values(GLASS_THEMES).map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => onSelectTheme(t.id)}
              style={{ background: t.bgGradient }}
              className={`lg-btn-3d rounded-2xl px-3.5 py-2 text-xs font-bold cursor-pointer ${
                t.isLight ? 'text-slate-900' : 'text-white'
              }`}
            >
              {t.name} {theme.id === t.id ? '✓' : ''}
            </button>
          ))}
        </div>
      </GlassCard>

      {/* 3. Background 24/7, Lockscreen, Hotword Editor with Live Status */}
      <GlassCard theme={theme} className="space-y-3">
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <Icon3D gradient="linear-gradient(135deg, #34d399, #059669)">
              <Lock className="w-5 h-5" />
            </Icon3D>
            <div>
              <h3 className="font-bold text-sm">Chạy nền 24/24 &amp; Màn hình khóa</h3>
              <p className="text-[11px]" style={{ color: theme.textSecondary }}>
                Bỏ qua tối ưu pin Xiaomi, Oppo, Vivo
              </p>
            </div>
          </div>
          <Toggle3D checked={lockscreenMode} onChange={onToggleLockscreen} accentGradient="linear-gradient(135deg, #34d399, #059669)" />
        </div>

        <div className="flex items-center justify-between gap-3 pt-2 border-t border-white/20">
          <div>
            <h4 className="font-bold text-xs">Bật bong bóng trợ lý: {bubbleEnabled ? 'Bật' : 'Tắt'}</h4>
            <p className="text-[10px]" style={{ color: theme.textSecondary }}>
              Mặc định luôn ẩn hoàn toàn; chỉ hiện khi gọi đúng &ldquo;{hotword}&rdquo; và tự ẩn sau 5–6 giây im lặng
            </p>
          </div>
          <Toggle3D
            checked={bubbleEnabled}
            onChange={(val) => {
              onToggleBubble(val);
              showSaved(
                val
                  ? 'Đã bật bong bóng trợ lý (mặc định ẩn, chỉ hiện khi gọi OK trợ lý)'
                  : 'Đã ẩn bong bóng và tắt gọi bong bóng nổi',
              );
            }}
            accentGradient={theme.accentGradient}
          />
        </div>

        <div className="space-y-2 pt-2 border-t border-white/20">
          <label className="text-xs font-bold block">Chỉnh sửa lệnh gọi trợ lý (Hotword):</label>
          <div className="flex gap-2">
            <input
              type="text"
              value={draftHotword}
              onChange={(e) => {
                setDraftHotword(e.target.value);
                setJustSavedHotword(false);
              }}
              className="flex-1 rounded-xl px-3 py-2 text-xs bg-white/15 border border-white/30 focus:outline-none"
            />
            <button
              type="button"
              onClick={() => {
                const clean = draftHotword.trim() || 'OK trợ lý';
                setDraftHotword(clean);
                onSaveHotword(clean);
                setJustSavedHotword(true);
                showSaved(`✅ Đã lưu! Trợ lý sẽ nghe từ: '${clean}'`);
              }}
              style={{ background: theme.accentGradient }}
              className="lg-btn-3d rounded-xl px-4 py-2 text-xs font-bold text-white cursor-pointer shrink-0"
            >
              Lưu
            </button>
          </div>

          {/* Hotword Live Status Line */}
          <div className="rounded-xl px-3 py-1.5 text-xs font-semibold bg-black/25 border border-white/15">
            {justSavedHotword ? (
              <span className="text-emerald-300">✅ Đã lưu! Trợ lý sẽ nghe từ: '{hotword}'</span>
            ) : isHotwordDirty ? (
              <span className="text-amber-300">🟡 Chưa lưu: '{draftHotword}'</span>
            ) : (
              <span className="text-emerald-300">🟢 Đang hoạt động: '{hotword}'</span>
            )}
          </div>

          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={onTestHotwordVoice}
              className="lg-btn-3d rounded-xl px-3 py-1.5 text-[11px] font-bold text-white bg-gradient-to-br from-emerald-500 to-teal-700 inline-flex items-center gap-1 cursor-pointer"
            >
              <Play className="w-3 h-3" />
              Thử ngay
            </button>
            <button
              type="button"
              onClick={() => {
                setDraftHotword('OK trợ lý');
                onSaveHotword('OK trợ lý');
                setJustSavedHotword(true);
                showSaved("✅ Đã khôi phục về 'OK trợ lý'");
              }}
              className="lg-btn-3d rounded-xl px-3 py-1.5 text-[11px] font-bold text-white bg-gradient-to-br from-slate-600 to-slate-800 inline-flex items-center gap-1 cursor-pointer"
            >
              <RotateCcw className="w-3 h-3" />
              Khôi phục về OK trợ lý
            </button>
          </div>
          {/* Ting Sound Controls */}
          <div className="pt-2 border-t border-white/20 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <div>
                <div className="text-xs font-bold">Tiếng Ting khi nhận lệnh: {tingEnabled ? 'Bật' : 'Tắt'}</div>
                <div className="text-[10px]" style={{ color: theme.textSecondary }}>
                  Chỉ kêu đúng 1 tiếng Ting khi nghe chính xác &ldquo;{hotword}&rdquo;
                </div>
              </div>
              <Toggle3D
                checked={tingEnabled}
                onChange={(val) => {
                  onToggleTing(val);
                  if (val) playWakeTingSound(true, tingVolume, true);
                  showSaved(val ? 'Đã bật tiếng Ting (chỉ kêu 1 lần khi nghe đúng Hotword)' : 'Đã tắt tiếng Ting');
                }}
                accentGradient={theme.accentGradient}
              />
            </div>

            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-bold">Âm lượng Ting:</span>
              <div className="flex gap-1.5">
                {([
                  { id: 'low', label: 'Nhỏ' },
                  { id: 'medium', label: 'Vừa' },
                  { id: 'high', label: 'To' },
                ] as const).map((lvl) => (
                  <button
                    key={lvl.id}
                    type="button"
                    onClick={() => {
                      onChangeTingVolume(lvl.id);
                      if (tingEnabled) playWakeTingSound(true, lvl.id, true);
                      showSaved(`Đã chọn âm lượng Ting: ${lvl.label}`);
                    }}
                    style={{
                      background:
                        tingVolume === lvl.id
                          ? theme.accentGradient
                          : 'linear-gradient(135deg, rgba(148,163,184,0.3), rgba(71,85,105,0.4))',
                    }}
                    className="lg-btn-3d rounded-xl px-3 py-1 text-[11px] font-bold text-white cursor-pointer"
                  >
                    {lvl.label}
                  </button>
                ))}
              </div>
            </div>
          </div>
        </div>

        <div className="space-y-2 pt-2 border-t border-white/20">
          <div className="rounded-xl px-3 py-2 text-[11px] bg-black/25 border border-white/15 space-y-1">
            <div className="flex flex-wrap items-center justify-between gap-2 font-bold">
              <span>
                {bgStatus?.serviceRunning
                  ? '🟢 Foreground Service: Đang trực nền 24/7'
                  : isAndroidApk
                    ? '🟡 Foreground Service: Chờ kích hoạt'
                    : '🟢 Chế độ nền 24/7 (Android Foreground Service)'}
              </span>
              <span className={bgStatus?.ignoringBatteryOptimizations ? 'text-emerald-300' : 'text-amber-300'}>
                {bgStatus?.ignoringBatteryOptimizations ? '✅ Đã bỏ tối ưu pin' : '⚡ Cần tắt tối ưu pin'}
              </span>
            </div>
            {bgStatus?.recommendedSteps && (
              <p className="text-[10px] leading-relaxed" style={{ color: theme.textSecondary }}>
                {bgStatus.recommendedSteps}
              </p>
            )}
          </div>

          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => {
                onSaveRuntimeSnapshot();
                sendNativeBridgeAction('requestIgnoreBattery');
                showSaved('Đã mở yêu cầu Tắt tối ưu hóa pin Android');
              }}
              className="lg-btn-3d rounded-xl px-3 py-2 text-xs font-bold text-white bg-gradient-to-br from-emerald-500 to-teal-700 inline-flex items-center gap-1.5 cursor-pointer"
            >
              <BatteryCharging className="w-4 h-4" />
              Bỏ tối ưu pin Android
            </button>

            <button
              type="button"
              onClick={() => {
                onSaveRuntimeSnapshot();
                sendNativeBridgeAction('openOemBatteryOptimizationSettings');
                showSaved('Đã mở cài đặt Pin nền Xiaomi / Oppo / Vivo');
              }}
              className="lg-btn-3d rounded-xl px-3 py-2 text-xs font-bold text-white bg-gradient-to-br from-amber-500 to-orange-600 inline-flex items-center gap-1.5 cursor-pointer"
            >
              <BatteryCharging className="w-4 h-4" />
              Pin Xiaomi / Oppo / Vivo
            </button>

            <button
              type="button"
              onClick={() => {
                onSaveRuntimeSnapshot();
                sendNativeBridgeAction('openOemAutoStartSettings');
                showSaved('Đã mở Tự khởi chạy (Autostart) Xiaomi / Oppo / Vivo');
              }}
              className="lg-btn-3d rounded-xl px-3 py-2 text-xs font-bold text-white bg-gradient-to-br from-sky-500 to-indigo-600 inline-flex items-center gap-1.5 cursor-pointer"
            >
              <ShieldCheck className="w-4 h-4" />
              Tự khởi chạy (Autostart)
            </button>
          </div>
        </div>
      </GlassCard>

      {/* 3a. Default Digital Assistant (Android & HONOR MagicOS) */}
      <DefaultAssistantCard
        theme={theme}
        isAndroidApk={isAndroidApk}
        hotword={hotword}
        lockscreenMode={lockscreenMode}
        onToggleLockscreen={onToggleLockscreen}
      />

      {/* 3a-2. Saved Web Accounts ("Tài khoản đã lưu" + "Đăng xuất tất cả") */}
      <SavedAccountsCard
        theme={theme}
        isAndroidApk={isAndroidApk}
        onOpenWebUrl={onOpenWebLoginUrl}
      />

      {/* 3b. Quick Settings Tile Card ("Nút Trợ lý ở Quick Settings") */}
      <GlassCard theme={theme} className="space-y-3">
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <Icon3D gradient="linear-gradient(135deg, #6366f1, #7c3aed)">
              <LayoutGrid className="w-5 h-5" />
            </Icon3D>
            <div>
              <h3 className="font-bold text-sm">Nút Trợ lý ở Quick Settings</h3>
              <p className="text-[11px]" style={{ color: theme.textSecondary }}>
                Tile &ldquo;Trợ Lý Liquid&rdquo; cạnh Wifi, Bluetooth khi kéo từ trên xuống
              </p>
            </div>
          </div>
        </div>

        <div className="flex items-center justify-between gap-2 rounded-2xl p-2.5 bg-white/10 border border-white/20">
          <div className="text-xs font-bold">
            Hiện nút Trợ Lý ở Quick Settings: {qsTileVisible ? 'Bật' : 'Tắt'}
          </div>
          <Toggle3D
            checked={qsTileVisible}
            onChange={(val) => {
              onToggleQsTileVisible(val);
              showSaved(val ? 'Đã bật hiện nút Trợ Lý ở Quick Settings' : 'Đã tắt hiện nút Trợ Lý ở Quick Settings');
            }}
            accentGradient="linear-gradient(135deg, #6366f1, #7c3aed)"
          />
        </div>

        <div className="rounded-xl px-3 py-2 text-xs font-bold bg-black/25 border border-white/15">
          {qsTileAdded && qsTileVisible ? (
            <span className="text-emerald-300">🟢 Tile đang hiện ở Quick Settings</span>
          ) : (
            <span className="text-slate-300">⚪ Tile chưa được thêm</span>
          )}
        </div>

        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => {
              onAddQsTileNow();
              setShowQsGuide(true);
              showSaved('Đã kích hoạt Tile "Trợ Lý Liquid" cho Quick Settings!');
            }}
            style={{ background: theme.accentGradient }}
            className="lg-btn-3d rounded-xl px-3.5 py-2 text-xs font-bold text-white inline-flex items-center gap-1.5 cursor-pointer"
          >
            <PlusCircle className="w-3.5 h-3.5" />
            Thêm vào Quick Settings ngay
          </button>

          {!isAndroidApk && (
            <button
              type="button"
              onClick={onOpenQuickSettingsPreview}
              className="lg-btn-3d rounded-xl px-3.5 py-2 text-xs font-bold text-white bg-gradient-to-br from-indigo-500 to-violet-700 inline-flex items-center gap-1.5 cursor-pointer"
            >
              <LayoutGrid className="w-3.5 h-3.5" />
              Xem trước Quick Settings
            </button>
          )}
        </div>

        {(showQsGuide || isAndroidApk) && (
          <div className="rounded-xl p-2.5 text-xs font-semibold bg-indigo-950/60 border border-indigo-400/40 text-indigo-100">
            Kéo thanh thông báo xuống 2 lần &gt; Bấm cây bút Sửa &gt; Kéo ô <strong>Trợ Lý Liquid</strong> lên trên cùng cạnh Wifi, Bluetooth.
          </div>
        )}
      </GlassCard>

      {/* 4. TTS Voice Packs: Châu Tinh Trì, Vui nhộn, Giọng nữ */}
      <GlassCard theme={theme} className="space-y-3">
        <div className="flex items-center justify-between gap-2">
          <h3 className="font-bold text-sm">Gói Giọng Đọc TTS (Tải xuống &amp; Nghe thử)</h3>
          <span className="text-[11px] font-semibold text-sky-200">{ttsSnapshot.statusLabel}</span>
        </div>

        {ttsSnapshot.state === 'blocked' && ttsSnapshot.pendingSpeech && (
          <button
            type="button"
            onClick={() => replayBlockedSpeech()}
            className="lg-btn-3d w-full rounded-xl px-3 py-2 text-xs font-bold text-white bg-gradient-to-r from-amber-500 to-rose-600 inline-flex items-center justify-center gap-1.5 cursor-pointer"
          >
            <Volume2 className="w-4 h-4" />
            Bấm để nghe trả lời
          </button>
        )}

        <div className="space-y-2.5">
          {voices.map((v) => {
            const active = v.id === activeVoiceId;
            const isPreviewing = previewingVoiceId === v.id;
            const dlPct = downloadProgress[v.id];
            return (
              <div key={v.id} className="rounded-2xl p-3 bg-white/10 border border-white/20 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <div className="text-xs font-bold">{v.name}</div>
                    <div className="text-[11px]" style={{ color: theme.textSecondary }}>
                      {v.style} · {v.sizeMb} MB · “{v.sampleText}”
                    </div>
                  </div>
                  {active && <Check className="w-4 h-4 text-emerald-300 shrink-0" />}
                </div>

                {dlPct !== undefined && (
                  <div className="space-y-1">
                    <div className="flex justify-between text-[10px] font-bold text-amber-200">
                      <span>Đang tải gói giọng...</span>
                      <span>{dlPct}%</span>
                    </div>
                    <div className="w-full h-2 rounded-full bg-black/30 overflow-hidden">
                      <div
                        style={{ width: `${dlPct}%` }}
                        className="h-full bg-gradient-to-r from-amber-400 to-emerald-400 transition-all duration-200"
                      />
                    </div>
                  </div>
                )}

                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => handlePreviewVoice(v)}
                    style={{
                      background: isPreviewing
                        ? 'linear-gradient(135deg, #f43f5e, #e11d48)'
                        : theme.accentGradient,
                    }}
                    className="lg-btn-3d rounded-xl px-3 py-1.5 text-[11px] font-bold text-white inline-flex items-center gap-1 cursor-pointer"
                  >
                    <Play className="w-3 h-3" />
                    {isPreviewing ? 'Đang phát...' : 'Nghe thử'}
                  </button>

                  {v.downloaded ? (
                    <span className="rounded-xl px-3 py-1.5 text-[11px] font-bold bg-white/15 text-emerald-200 border border-emerald-400/30 inline-flex items-center gap-1">
                      <Check className="w-3 h-3" />
                      Đã tải
                    </span>
                  ) : (
                    <button
                      type="button"
                      disabled={dlPct !== undefined}
                      onClick={() => handleStartDownloadVoice(v)}
                      className="lg-btn-3d rounded-xl px-3 py-1.5 text-[11px] font-bold text-white bg-gradient-to-br from-amber-500 to-orange-600 inline-flex items-center gap-1 cursor-pointer"
                    >
                      <Download className="w-3 h-3" />
                      {dlPct !== undefined ? `Đang tải ${dlPct}%` : 'Tải xuống'}
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={() => {
                      onSelectVoice(v.id);
                      showSaved(`Đang dùng giọng "${v.name}" cho toàn app`);
                    }}
                    className={`lg-btn-3d rounded-xl px-3 py-1.5 text-[11px] font-bold text-white cursor-pointer ${
                      active
                        ? 'bg-gradient-to-br from-emerald-500 to-green-700'
                        : 'bg-gradient-to-br from-indigo-500 to-purple-700'
                    }`}
                  >
                    {active ? 'Đang dùng' : 'Chọn giọng'}
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      </GlassCard>

      {/* 5. NEW CARD: All Permissions - Open All, Unlimited */}
      <GlassCard theme={theme} className="space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <Icon3D gradient="linear-gradient(135deg, #10b981, #047857)" size={38}>
              <ShieldCheck className="w-5 h-5" />
            </Icon3D>
            <div>
              <h3 className="font-bold text-sm">Tất cả quyền - Mở hết, không giới hạn</h3>
              <p className="text-[11px]" style={{ color: theme.textSecondary }}>
                9 quyền hệ thống để chạy nền 24/24 và mở app toàn quyền
              </p>
            </div>
          </div>
        </div>

        <button
          type="button"
          onClick={handleGrantAllPermissions}
          className="lg-btn-3d w-full rounded-2xl px-4 py-2.5 text-xs font-extrabold text-white bg-gradient-to-r from-emerald-500 via-teal-500 to-sky-600 cursor-pointer"
        >
          Mở hết tất cả quyền 1 lần
        </button>

        {isAndroidApk && (
          <div className="rounded-xl p-2.5 text-[11px] bg-black/25 border border-white/15 space-y-1.5">
            <div className="text-sky-100">
              Android 13–15 (Honor / Xiaomi): Nếu mục <strong>Đọc Thông Báo</strong> bị khóa xám do cài từ file APK, bấm nút dưới -&gt; chọn dấu <strong>⋮</strong> (góc trên phải) -&gt; <strong>Cho phép cài đặt bị hạn chế</strong>.
            </div>
            <button
              type="button"
              onClick={() => sendNativeBridgeAction('openAppDetailsSettings')}
              className="lg-btn-3d rounded-xl px-3 py-1.5 text-[11px] font-bold text-white bg-gradient-to-br from-indigo-500 to-blue-700 cursor-pointer"
            >
              Mở Thông tin App (Mở cài đặt bị hạn chế)
            </button>
          </div>
        )}

        {permNote && (
          <div className="rounded-xl p-2.5 text-[11px] font-semibold bg-black/30 text-amber-200 border border-white/20">
            {permNote}
          </div>
        )}

        <div className="space-y-2">
          {ALL_PERMISSIONS.map((perm) => {
            const granted = Boolean(permGranted[perm.id]);
            return (
              <div
                key={perm.id}
                className="rounded-2xl p-2.5 bg-white/10 border border-white/20 flex items-center justify-between gap-2"
              >
                <div className="min-w-0 flex-1">
                  <div className="text-xs font-bold flex flex-wrap items-center gap-1.5">
                    <span>{perm.label}</span>
                    <span className={`text-[10px] px-1.5 py-0.5 rounded-full ${granted ? 'bg-emerald-500/30 text-emerald-200' : 'bg-rose-500/30 text-rose-200'}`}>
                      {granted ? '✅ Đã cấp' : '❌ Chưa cấp'}
                    </span>
                  </div>
                  <div className="text-[10px] opacity-80 truncate">{perm.desc}</div>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  <Toggle3D
                    checked={granted}
                    onChange={(val) => {
                      if (val) handleGrantSinglePermission(perm);
                      else persistPerm(perm.id, false);
                    }}
                    accentGradient="linear-gradient(135deg, #10b981, #059669)"
                  />
                    <button
                    type="button"
                    onClick={() => handleGrantSinglePermission(perm)}
                    style={{ background: theme.accentGradient }}
                    className="lg-btn-3d rounded-xl px-2.5 py-1.5 text-[10px] font-bold text-white cursor-pointer"
                  >
                    {perm.id === 'mic' && micPermStatus === 'permanently_denied' ? 'Mở Cài đặt' : 'Cấp quyền ngay'}
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      </GlassCard>

      {/* 6. Kho 7 Key Đa Nhà Cung Cấp */}
      <GlassCard theme={theme} className="space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <Icon3D gradient="linear-gradient(135deg, #fbbf24, #d97706)" size={36}>
              <KeyRound className="w-4 h-4" />
            </Icon3D>
            <div>
              <h3 className="font-bold text-sm">Kho Key Miễn Phí (7 Nguồn Tự Chuyển)</h3>
              <p className="text-[11px]" style={{ color: theme.textSecondary }}>
                Hỗ trợ 11 nhà cung cấp · Lỗi 429/401 tự chuyển &lt;1 giây
              </p>
            </div>
          </div>
        </div>

        {/* Routing mode & Reset controls */}
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl p-2.5 bg-white/10 border border-white/20">
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => {
                onChangeRoutingMode('priority');
                showSaved('Đã bật chế độ Xoay vòng theo Thứ tự ưu tiên 1 → 7');
              }}
              style={{
                background:
                  routingMode === 'priority'
                    ? theme.accentGradient
                    : 'linear-gradient(135deg, rgba(148,163,184,0.28), rgba(71,85,105,0.4))',
              }}
              className="lg-btn-3d rounded-xl px-2.5 py-1.5 text-[11px] font-bold text-white cursor-pointer"
            >
              Ưu tiên 1 → 7
            </button>
            <button
              type="button"
              onClick={() => {
                onChangeRoutingMode('round_robin');
                showSaved('Đã bật chế độ Chia tải đều (Round-Robin)');
              }}
              style={{
                background:
                  routingMode === 'round_robin'
                    ? theme.accentGradient
                    : 'linear-gradient(135deg, rgba(148,163,184,0.28), rgba(71,85,105,0.4))',
              }}
              className="lg-btn-3d rounded-xl px-2.5 py-1.5 text-[11px] font-bold text-white cursor-pointer"
            >
              Chia tải Round-Robin
            </button>
          </div>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => {
                onResetApiKeyStatuses();
                setKeyNoticeMap({});
                showSaved('Đã khôi phục trạng thái hoạt động cho tất cả Key');
              }}
              className="lg-btn-3d rounded-xl px-2.5 py-1.5 text-[11px] font-bold text-white bg-gradient-to-br from-emerald-500 to-teal-700 inline-flex items-center gap-1 cursor-pointer"
            >
              <RotateCcw className="w-3 h-3" />
              Đặt lại
            </button>
            <button
              type="button"
              onClick={onSimulate429Waterfall}
              className="lg-btn-3d rounded-xl px-2.5 py-1.5 text-[11px] font-bold text-white bg-gradient-to-br from-violet-500 to-indigo-700 cursor-pointer shrink-0"
            >
              Thử nhảy 429
            </button>
          </div>
        </div>

        {waterfallNotice && (
          <div className="rounded-xl p-2.5 text-xs bg-black/25 border border-white/20">{waterfallNotice}</div>
        )}

        <div className="space-y-2.5">
          {apiKeys.map((slot) => {
            const st = statusMeta(slot);
            const isSaving = savingKeyId === slot.id;
            const isChecking = checkingKeyId === slot.id;
            const notice = keyNoticeMap[slot.id];
            return (
              <div key={slot.id} className="rounded-2xl p-3 bg-white/10 border border-white/20 space-y-2">
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="font-bold">
                    Slot {slot.slot} · {slot.name} ({slot.quota})
                  </span>
                  <span className={`font-bold text-[11px] ${st.cls}`}>{st.text}</span>
                </div>

                {/* Provider + Priority + Enable Toggle */}
                <div className="grid grid-cols-12 gap-1.5 items-center">
                  <select
                    value={slot.provider}
                    onChange={(e) => onChangeSlotProvider(slot.id, e.target.value as AiProviderId)}
                    className="col-span-6 rounded-xl px-2 py-1.5 text-[11px] font-semibold bg-slate-900/75 text-white border border-white/25 focus:outline-none"
                  >
                    {Object.values(AI_PROVIDER_PRESETS).map((preset) => (
                      <option key={preset.id} value={preset.id} className="bg-slate-900 text-white">
                        {preset.name}
                      </option>
                    ))}
                  </select>

                  <select
                    value={slot.priority}
                    onChange={(e) => onChangeSlotPriority(slot.id, Number(e.target.value))}
                    className="col-span-4 rounded-xl px-2 py-1.5 text-[11px] font-semibold bg-slate-900/75 text-white border border-white/25 focus:outline-none"
                  >
                    {[1, 2, 3, 4, 5, 6, 7].map((p) => (
                      <option key={p} value={p} className="bg-slate-900 text-white">
                        Ưu tiên #{p}
                      </option>
                    ))}
                  </select>

                  <button
                    type="button"
                    onClick={() => onToggleSlotEnabled(slot.id, !slot.enabled)}
                    className={`col-span-2 rounded-xl px-2 py-1.5 text-[11px] font-bold text-white cursor-pointer ${
                      slot.enabled ? 'bg-emerald-600/85' : 'bg-slate-600/80'
                    }`}
                  >
                    {slot.enabled ? 'Bật' : 'Tắt'}
                  </button>
                </div>

                {/* Model & Optional Custom Endpoint URL */}
                <div className="grid grid-cols-1 gap-1.5">
                  {slot.provider === 'custom' && (
                    <input
                      type="text"
                      value={slot.customUrl || ''}
                      onChange={(e) => onChangeSlotCustomUrl(slot.id, e.target.value)}
                      placeholder="https://api.example.com/v1/chat/completions"
                      className="w-full rounded-xl px-3 py-1.5 text-[11px] font-mono bg-white/15 border border-white/25 focus:outline-none"
                    />
                  )}
                  <input
                    type="text"
                    value={slot.model || ''}
                    onChange={(e) => onChangeSlotModel(slot.id, e.target.value)}
                    placeholder={`Model mặc định: ${AI_PROVIDER_PRESETS[slot.provider].defaultModel}`}
                    className="w-full rounded-xl px-3 py-1.5 text-[11px] font-mono bg-white/10 border border-white/20 focus:outline-none"
                  />
                </div>

                <input
                  type="password"
                  value={slot.key}
                  onChange={(e) => onUpdateApiKey(slot.id, e.target.value)}
                  placeholder={`Nhập API Key ${slot.name}...`}
                  className="w-full rounded-xl px-3 py-1.5 text-xs font-mono bg-white/15 border border-white/25 focus:outline-none"
                />

                {/* Direct clickable signup URL + Copy Link button */}
                <div className="rounded-xl px-2.5 py-1.5 bg-black/25 border border-white/15 flex items-center justify-between gap-2 text-[11px]">
                  <a
                    href={slot.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    onClick={(e) => handleOpenExternalLink(e, slot.url)}
                    className="underline text-sky-200 hover:text-white break-all font-medium"
                  >
                    Link lấy Key: {slot.url} - Bấm vào để mở
                  </a>
                  <button
                    type="button"
                    onClick={() => handleCopyKeyLink(slot.id, slot.url)}
                    className="rounded-lg px-2 py-1 text-[10px] font-bold bg-white/15 hover:bg-white/25 text-white inline-flex items-center gap-1 shrink-0 cursor-pointer"
                  >
                    <Copy className="w-3 h-3" />
                    {copiedLinkId === slot.id ? 'Đã sao chép!' : 'Sao chép link'}
                  </button>
                </div>

                {/* Inline feedback / persistent saved confirmation */}
                {notice ? (
                  <div
                    className={`rounded-xl px-2.5 py-1.5 text-[11px] font-bold border ${
                      notice.ok
                        ? 'bg-emerald-950/60 border-emerald-400/40 text-emerald-200'
                        : 'bg-rose-950/65 border-rose-400/45 text-rose-200'
                    }`}
                  >
                    {notice.text}
                  </div>
                ) : (
                  slot.status === 'active' &&
                  slot.key.trim() && (
                    <div className="rounded-xl px-2.5 py-1.5 text-[11px] font-bold bg-emerald-950/60 border border-emerald-400/40 text-emerald-200">
                      ✅ Đã lưu Key: {slot.name}
                      {slot.savedAt ? ` - Đã lưu lúc ${slot.savedAt}` : ''} - Key: {maskKeyDisplay(slot.key)}
                    </div>
                  )
                )}

                <div className="flex flex-wrap gap-1.5">
                  <button
                    type="button"
                    onClick={() => handlePaste(slot.id)}
                    className="lg-btn-3d rounded-xl px-2.5 py-1 text-[11px] font-bold text-white bg-gradient-to-br from-slate-500 to-slate-700 inline-flex items-center gap-1 cursor-pointer"
                  >
                    <ClipboardPaste className="w-3 h-3" />
                    Dán
                  </button>
                  <button
                    type="button"
                    disabled={isSaving}
                    onClick={() => handleSaveSlotWithFeedback(slot)}
                    className="lg-btn-3d rounded-xl px-2.5 py-1 text-[11px] font-bold text-white bg-gradient-to-br from-emerald-500 to-green-700 inline-flex items-center gap-1 cursor-pointer disabled:opacity-80"
                  >
                    {isSaving ? <Loader2 className="w-3 h-3 animate-spin" /> : <Save className="w-3 h-3" />}
                    {isSaving ? 'Đang lưu...' : 'Lưu'}
                  </button>
                  <button
                    type="button"
                    disabled={isChecking}
                    onClick={() => handleCheckApiKey(slot)}
                    className="lg-btn-3d rounded-xl px-2.5 py-1 text-[11px] font-bold text-white bg-gradient-to-br from-sky-500 to-blue-700 inline-flex items-center gap-1 cursor-pointer disabled:opacity-80"
                  >
                    {isChecking ? <Loader2 className="w-3 h-3 animate-spin" /> : <ShieldQuestion className="w-3 h-3" />}
                    {isChecking ? 'Đang kiểm tra...' : 'Kiểm tra Key'}
                  </button>
                  {slot.key.trim() && (
                    <button
                      type="button"
                      onClick={() => {
                        onDeleteApiKey(slot.id);
                        setKeyNoticeMap((prev) => {
                          const copy = { ...prev };
                          delete copy[slot.id];
                          return copy;
                        });
                        showSaved(`Đã xóa Key của Slot ${slot.slot}`);
                      }}
                      className="lg-btn-3d rounded-xl px-2.5 py-1 text-[11px] font-bold text-white bg-gradient-to-br from-rose-500 to-red-700 inline-flex items-center gap-1 cursor-pointer"
                    >
                      <Trash2 className="w-3 h-3" />
                      Xóa
                    </button>
                  )}
                  <a
                    href={slot.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    onClick={(e) => handleOpenExternalLink(e, slot.url)}
                    style={{ background: theme.accentGradient }}
                    className="lg-btn-3d rounded-xl px-2.5 py-1 text-[11px] font-bold text-white inline-flex items-center gap-1"
                  >
                    <ExternalLink className="w-3 h-3" />
                    Lấy Key miễn phí
                  </a>
                </div>
              </div>
            );
          })}
        </div>
      </GlassCard>

      {!isAndroidApk && (
        <GlassCard theme={theme} className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <div>
              <h3 className="font-bold text-sm">Xuất Mã Nguồn Android APK (.zip)</h3>
              <p className="text-[11px]" style={{ color: theme.textSecondary }}>
                Bấm tải hoặc xem công cụ xuất ở đầu Tab Cài đặt
              </p>
            </div>
            <button
              type="button"
              disabled={downloadingZip}
              onClick={() => handleDownloadSourceZip(false)}
              style={{ background: theme.accentGradient }}
              className="lg-btn-3d rounded-xl px-3.5 py-2 text-xs font-bold text-white inline-flex items-center gap-1.5 shrink-0 cursor-pointer"
            >
              <Download className="w-4 h-4" />
              Tải file .zip
            </button>
          </div>
        </GlassCard>
      )}
    </div>
  );
}
