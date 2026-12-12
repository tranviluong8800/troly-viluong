import React, { useEffect, useState } from 'react';
import { BellRing, Check, ChevronDown, ChevronUp, Clock, CloudRain, Eye, Loader2, RefreshCw, Save, Search, Volume2, X } from 'lucide-react';
import { GlassTheme, InstalledAppMock, VoicePackItem } from './types';
import { GlassCard, Icon3D, Toggle3D } from './LiquidBubble3D';
import { normalizeVietnameseForSpeech, replayBlockedSpeech, speakBrowserVoice, ttsBus, TtsSnapshot } from './speechNormalizer';

const HOURS = Array.from({ length: 24 }, (_, i) => i);
const DAY_HOURS = Array.from({ length: 17 }, (_, i) => i + 6); // 06h -> 22h

function loadSavedHours(): number[] {
  try {
    const raw = localStorage.getItem('troly_read_hours');
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        return parsed.filter((h) => typeof h === 'number' && h >= 0 && h <= 23);
      }
    }
  } catch {
    // ignore
  }
  return HOURS;
}

function formatHour(h: number): string {
  return `${String(h).padStart(2, '0')}h`;
}

function summarizeHours(hours: number[]): string {
  if (hours.length === 0) return 'Chưa chọn giờ nào';
  if (hours.length === 24) return 'Cả ngày 24/24 (00h - 23h)';
  const sorted = [...hours].sort((a, b) => a - b);
  const ranges: string[] = [];
  let start = sorted[0];
  let prev = sorted[0];
  for (let i = 1; i <= sorted.length; i++) {
    const cur = sorted[i];
    if (cur === prev + 1) {
      prev = cur;
    } else {
      ranges.push(start === prev ? formatHour(start) : `${formatHour(start)}-${formatHour(prev)}`);
      start = cur;
      prev = cur;
    }
  }
  return ranges.join(', ');
}

export function Tab1Notifications({
  theme,
  apps,
  onToggleApp,
  onSelectAllApps,
  onDeselectAllApps,
  onSaveSelectedApps,
  onRescanApps,
  appVolume,
  activeVoice,
  homeAddress,
  onSyncNotifSettings,
  onAddHistory,
}: {
  theme: GlassTheme;
  apps: InstalledAppMock[];
  onToggleApp: (id: string) => void;
  onSelectAllApps: () => void;
  onDeselectAllApps: () => void;
  onSaveSelectedApps: (selectedIds: string[]) => void;
  onRescanApps: () => Promise<number>;
  appVolume: number;
  activeVoice: VoicePackItem;
  homeAddress: string;
  onSyncNotifSettings: (settings: {
    enabled: boolean;
    silenceDnd: boolean;
    read24h: boolean;
    selectedHours: number[];
    selectedPkgs: string[];
  }) => void;
  onAddHistory: (entry: { category: 'notification'; title: string; content: string; source: string }) => void;
}) {
  const [masterEnabled, setMasterEnabled] = useState<boolean>(() => {
    try {
      const val = localStorage.getItem('troly_notif_master_enabled');
      return val === null ? true : val === 'true';
    } catch {
      return true;
    }
  });
  const [read24h, setRead24h] = useState<boolean>(() => {
    try {
      const val = localStorage.getItem('troly_read_24h');
      return val === null ? true : val === 'true';
    } catch {
      return true;
    }
  });
  const [selectedHours, setSelectedHours] = useState<number[]>(loadSavedHours);
  const [showSchedulePanel, setShowSchedulePanel] = useState(false);
  const [scheduleToast, setScheduleToast] = useState('');

  const [weatherAlertEnabled, setWeatherAlertEnabled] = useState<boolean>(() => {
    try {
      const val = localStorage.getItem('troly_weather_alert');
      return val === null ? true : val === 'true';
    } catch {
      return true;
    }
  });
  const [weatherToast, setWeatherToast] = useState('');

  const [silenceDnd, setSilenceDnd] = useState(true);
  const [repeatMins, setRepeatMins] = useState<0 | 15 | 30>(15);
  const [searchApp, setSearchApp] = useState('');
  const [isScanning, setIsScanning] = useState(false);
  const [scanNotice, setScanNotice] = useState(`Đã tìm thấy ${apps.length} app`);
  const [isAppListCollapsed, setIsAppListCollapsed] = useState<boolean>(() => {
    try {
      return localStorage.getItem('troly_apps_collapsed') === 'true';
    } catch {
      return false;
    }
  });
  const [installedGroupOpen, setInstalledGroupOpen] = useState(true);
  const [systemGroupOpen, setSystemGroupOpen] = useState(true);
  const [isSavingApps, setIsSavingApps] = useState(false);
  const [appSaveFeedback, setAppSaveFeedback] = useState('');
  const [ttsSnapshot, setTtsSnapshot] = useState<TtsSnapshot>(() => ttsBus.getSnapshot());
  const [customBankText, setCustomBankText] = useState('VCB +5.000.000đ từ SĐT 0795678923');
  const [lastSpokenPreview, setLastSpokenPreview] = useState('');

  useEffect(() => {
    return ttsBus.subscribe(setTtsSnapshot);
  }, []);

  useEffect(() => {
    try {
      localStorage.setItem('troly_read_24h', String(read24h));
    } catch {
      // ignore
    }
  }, [read24h]);

  useEffect(() => {
    try {
      localStorage.setItem('troly_read_hours', JSON.stringify(selectedHours));
    } catch {
      // ignore
    }
  }, [selectedHours]);

  useEffect(() => {
    setScanNotice(`Đã tìm thấy ${apps.length} app`);
  }, [apps.length]);

  useEffect(() => {
    try {
      localStorage.setItem('troly_notif_master_enabled', String(masterEnabled));
    } catch {
      // ignore
    }
  }, [masterEnabled]);

  useEffect(() => {
    const selectedPkgs = apps.filter((a) => a.selected).map((a) => a.pkg);
    onSyncNotifSettings({
      enabled: masterEnabled,
      silenceDnd,
      read24h,
      selectedHours,
      selectedPkgs,
    });
  }, [masterEnabled, silenceDnd, read24h, selectedHours, apps]);

  const showHourToast = (msg: string) => {
    setScheduleToast(msg);
    setTimeout(() => setScheduleToast(''), 2600);
  };

  const isCurrentHourPermitted = (): boolean => {
    if (!masterEnabled) return false;
    const h = new Date().getHours();
    if (read24h) {
      return selectedHours.includes(h);
    }
    return h >= 6 && h <= 22;
  };

  const handleToggleRead24h = (next: boolean) => {
    setRead24h(next);
    if (next && selectedHours.length === 0) {
      setSelectedHours(HOURS);
    }
    showHourToast(next ? '🟢 Đang BẬT: Đọc 24/24' : '⚪ Đang TẮT: Chỉ đọc 6h-22h');
  };

  const handleToggleHour = (hour: number) => {
    setSelectedHours((prev) => {
      const exists = prev.includes(hour);
      const next = exists ? prev.filter((x) => x !== hour) : [...prev, hour].sort((a, b) => a - b);
      showHourToast(exists ? `Đã tắt đọc lúc ${formatHour(hour)}` : `Đã bật đọc lúc ${formatHour(hour)}`);
      return next;
    });
  };

  const handleToggleWeatherAlert = (next: boolean) => {
    setWeatherAlertEnabled(next);
    try {
      localStorage.setItem('troly_weather_alert', String(next));
    } catch {
      // ignore
    }
    setWeatherToast(next ? 'Đã BẬT cảnh báo thời tiết' : 'Đã TẮT cảnh báo thời tiết');
    setTimeout(() => setWeatherToast(''), 2400);
  };

  const handleRescan = async () => {
    setIsScanning(true);
    const count = await onRescanApps();
    setTimeout(() => {
      setIsScanning(false);
      setScanNotice(`Đã tìm thấy ${count} app`);
    }, 450);
  };

  const selectedApps = apps.filter((a) => a.selected);
  const filteredApps = apps.filter(
    (a) =>
      a.name.toLowerCase().includes(searchApp.toLowerCase()) ||
      a.pkg.toLowerCase().includes(searchApp.toLowerCase()),
  );
  const isSystemApp = (a: InstalledAppMock) => {
    if (a.pkg === 'com.vnid') return false;
    return (
      a.category === 'system' ||
      a.pkg === 'com.android.mms' ||
      a.pkg === 'com.android.dialer' ||
      a.pkg === 'com.android.settings'
    );
  };

  const installedGroupApps = apps.filter((a) => !isSystemApp(a));
  const systemGroupApps = apps.filter((a) => isSystemApp(a));
  const filteredInstalledApps = filteredApps.filter((a) => !isSystemApp(a));
  const filteredSystemApps = filteredApps.filter((a) => isSystemApp(a));

  const handleSaveAppsSelection = () => {
    if (isSavingApps) return;
    setIsSavingApps(true);
    setTimeout(() => {
      const selectedIds = apps.filter((a) => a.selected).map((a) => a.id);
      const selectedPkgs = apps.filter((a) => a.selected).map((a) => a.pkg);
      onSaveSelectedApps(selectedIds);
      onSyncNotifSettings({
        enabled: masterEnabled,
        silenceDnd,
        read24h,
        selectedHours,
        selectedPkgs,
      });
      try {
        localStorage.setItem('troly_apps_collapsed', 'true');
      } catch {
        // ignore
      }
      setIsSavingApps(false);
      setIsAppListCollapsed(true);
      setAppSaveFeedback(`✅ Đã lưu! Đang đọc thông báo từ ${selectedIds.length} app`);
    }, 600);
  };

  const handleExpandAppsForEdit = () => {
    setIsAppListCollapsed(false);
    try {
      localStorage.setItem('troly_apps_collapsed', 'false');
    } catch {
      // ignore
    }
  };

  const locationLabel = homeAddress || 'khu vực của anh';
  const weatherMessage = `Lương ơi sau 1 giờ sẽ có mưa to ở ${locationLabel}, anh nhớ về nhà sớm nhé, nếu ra đường nhớ mang theo áo mưa.`;

  const handleReadSampleNotification = () => {
    if (!isCurrentHourPermitted()) {
      const h = new Date().getHours();
      setLastSpokenPreview(`Đang ngoài khung giờ đọc (${formatHour(h)} bị tắt trong lịch đọc).`);
      return;
    }
    const msg = 'Anh vừa nhận chuyển khoản năm triệu';
    setLastSpokenPreview(msg);
    speakBrowserVoice(msg, {
      volume: appVolume,
      rate: activeVoice.rate,
      pitch: activeVoice.pitch,
      normalize: false,
    });
    onAddHistory({
      category: 'notification',
      title: 'Đọc thông báo mẫu',
      content: msg,
      source: 'Tab 1 Thông báo',
    });
  };

  const handleTestTransfer = () => {
    if (!isCurrentHourPermitted()) {
      const h = new Date().getHours();
      setLastSpokenPreview(`Đang ngoài khung giờ đọc (${formatHour(h)} bị tắt trong lịch đọc).`);
      return;
    }
    const normalized = normalizeVietnameseForSpeech(customBankText);
    setLastSpokenPreview(normalized);
    speakBrowserVoice(normalized, {
      volume: appVolume,
      rate: activeVoice.rate,
      pitch: activeVoice.pitch,
      normalize: false,
    });
    onAddHistory({
      category: 'notification',
      title: 'Đọc chuyển khoản & SĐT thông minh',
      content: normalized,
      source: 'Tab 1 Thông báo',
    });
  };

  const handleSpeakWeather = () => {
    if (!weatherAlertEnabled) return;
    setLastSpokenPreview(weatherMessage);
    speakBrowserVoice(weatherMessage, {
      volume: appVolume,
      rate: activeVoice.rate,
      pitch: activeVoice.pitch,
      normalize: false,
    });
    onAddHistory({
      category: 'notification',
      title: `Cảnh báo thời tiết ${locationLabel} (+1 giờ)`,
      content: weatherMessage,
      source: `GPS ${locationLabel}`,
    });
  };

  return (
    <div className="space-y-4 pb-28">
      <GlassCard theme={theme}>
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <Icon3D gradient="linear-gradient(135deg, #38bdf8, #0284c7)">
              <BellRing className="w-5 h-5" />
            </Icon3D>
            <div className="min-w-0">
              <h2 className="font-bold text-base truncate">Đọc Thông Báo Thông Minh</h2>
              <p style={{ color: theme.textSecondary }} className="text-xs">
                Đọc thông báo SMS &amp; chuyển khoản (không đọc trực tiếp app ngân hàng)
              </p>
            </div>
          </div>
          <Toggle3D checked={masterEnabled} onChange={setMasterEnabled} accentGradient={theme.accentGradient} />
        </div>

        {/* 24h Schedule Toggle Row + Collapsible 00h-23h Grid */}
        <div className="mt-4 pt-3 border-t border-white/20 space-y-2.5">
          <div className="flex items-center justify-between gap-2 rounded-2xl p-2.5 bg-white/10 border border-white/20">
            <button
              type="button"
              onClick={() => setShowSchedulePanel((v) => !v)}
              className="flex-1 text-left flex items-center gap-2 cursor-pointer min-w-0"
            >
              <Clock className="w-4 h-4 shrink-0 text-sky-300" />
              <div className="min-w-0">
                <div className="text-sm font-bold flex items-center gap-1">
                  <span>Đọc thông báo 24 giờ</span>
                  {showSchedulePanel ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
                </div>
                <div className="text-[11px] font-semibold" style={{ color: theme.textSecondary }}>
                  {read24h ? '🟢 Đang BẬT: Đọc 24/24' : '⚪ Đang TẮT: Chỉ đọc 6h-22h'} · Bấm để chỉnh từng giờ
                </div>
              </div>
            </button>
            <Toggle3D checked={read24h} onChange={handleToggleRead24h} accentGradient={theme.accentGradient} />
          </div>

          {showSchedulePanel && (
            <div className="rounded-2xl p-3 bg-white/15 border border-white/30 backdrop-blur-md space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-xs font-extrabold">Lịch đọc thông báo 24 giờ (00h - 23h)</h3>
                <span className="text-[11px] font-bold text-emerald-300">
                  Tổng {selectedHours.length} giờ/ngày
                </span>
              </div>

              <div className="flex flex-wrap gap-1.5">
                <button
                  type="button"
                  onClick={() => {
                    setSelectedHours(HOURS);
                    setRead24h(true);
                    showHourToast('Đã bật đọc tất cả 24 giờ');
                  }}
                  className="lg-btn-3d rounded-xl px-2.5 py-1 text-[11px] font-bold text-white bg-gradient-to-br from-emerald-500 to-teal-700 cursor-pointer"
                >
                  Chọn tất cả 24h
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setSelectedHours(DAY_HOURS);
                    setRead24h(true);
                    showHourToast('Đã chọn chỉ ban ngày 6h-22h');
                  }}
                  className="lg-btn-3d rounded-xl px-2.5 py-1 text-[11px] font-bold text-white bg-gradient-to-br from-sky-500 to-blue-700 cursor-pointer"
                >
                  Chỉ ban ngày 6h-22h
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setSelectedHours((prev) => prev.filter((h) => h >= 6 && h < 22));
                    showHourToast('Đã tắt ban đêm 22h-6h');
                  }}
                  className="lg-btn-3d rounded-xl px-2.5 py-1 text-[11px] font-bold text-white bg-gradient-to-br from-indigo-500 to-purple-700 cursor-pointer"
                >
                  Tắt ban đêm 22h-6h
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setSelectedHours([]);
                    showHourToast('Đã xóa tất cả giờ đọc');
                  }}
                  className="lg-btn-3d rounded-xl px-2.5 py-1 text-[11px] font-bold text-white bg-gradient-to-br from-rose-500 to-red-600 cursor-pointer"
                >
                  Xóa tất cả
                </button>
              </div>

              <div className="grid grid-cols-6 gap-1.5">
                {HOURS.map((h) => {
                  const active = selectedHours.includes(h);
                  return (
                    <button
                      key={h}
                      type="button"
                      onClick={() => handleToggleHour(h)}
                      style={{
                        background: active
                          ? theme.accentGradient
                          : 'linear-gradient(135deg, rgba(15,23,42,0.35), rgba(30,41,59,0.5))',
                      }}
                      className={`lg-btn-3d rounded-xl py-1.5 text-[11px] font-bold cursor-pointer transition-all ${
                        active ? 'text-white border border-white/80' : 'text-white/60 border border-white/15'
                      }`}
                    >
                      {formatHour(h)}
                    </button>
                  );
                })}
              </div>

              {scheduleToast && (
                <div className="rounded-xl px-3 py-1.5 text-[11px] font-bold bg-emerald-600/80 text-white text-center">
                  {scheduleToast}
                </div>
              )}

              <div className="text-[11px] rounded-xl p-2 bg-black/25 border border-white/15">
                <strong>Đang đọc vào:</strong> {summarizeHours(selectedHours)} ·{' '}
                <strong>Tổng {selectedHours.length} giờ/ngày</strong>
              </div>
            </div>
          )}

          <div className="flex items-center justify-between gap-2 pt-1">
            <span className="text-sm font-medium">Im lặng khi Không làm phiền</span>
            <Toggle3D
              checked={silenceDnd}
              onChange={setSilenceDnd}
              accentGradient="linear-gradient(135deg, #a78bfa, #6366f1)"
            />
          </div>
        </div>

        {/* Direct Read Notification + Smart Transfer Test */}
        <div className="mt-4 space-y-2.5 pt-3 border-t border-white/20">
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={handleReadSampleNotification}
              className="lg-btn-3d rounded-2xl px-4 py-2 text-xs font-bold text-white bg-gradient-to-br from-emerald-500 to-teal-700 inline-flex items-center gap-2 cursor-pointer"
            >
              <Volume2 className="w-4 h-4" />
              Đọc thông báo
            </button>

            <button
              type="button"
              onClick={handleTestTransfer}
              style={{ background: theme.accentGradient }}
              className="lg-btn-3d rounded-2xl px-4 py-2 text-xs font-bold text-white inline-flex items-center gap-2 cursor-pointer"
            >
              <Volume2 className="w-4 h-4" />
              Đọc số tiền &amp; SĐT mẫu
            </button>
          </div>

          <input
            type="text"
            value={customBankText}
            onChange={(e) => setCustomBankText(e.target.value)}
            className="w-full rounded-xl px-3 py-2 text-xs bg-white/15 border border-white/30 focus:outline-none focus:ring-2 focus:ring-sky-300"
          />

          <div className="text-xs rounded-xl p-2.5 bg-black/25 border border-white/15 space-y-1.5">
            {lastSpokenPreview && (
              <div>
                <strong>Nội dung đọc:</strong> “{lastSpokenPreview}”
              </div>
            )}
            <div className="flex items-center justify-between gap-2">
              <span className="font-semibold text-sky-200">{ttsSnapshot.statusLabel}</span>
              <span className="text-[11px] opacity-80">Giọng: {activeVoice.name}</span>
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
          </div>
        </div>
      </GlassCard>

      {selectedApps.length > 0 && (
        <GlassCard theme={theme}>
          <div className="flex items-center justify-between mb-2.5">
            <span className="text-xs font-bold">Bong bóng app đã chọn ({selectedApps.length})</span>
            <span className="text-[11px]" style={{ color: theme.textSecondary }}>
              Chạm để bỏ chọn
            </span>
          </div>
          <div className="flex flex-wrap gap-2">
            {selectedApps.map((app) => (
              <button
                key={app.id}
                type="button"
                onClick={() => onToggleApp(app.id)}
                className="lg-btn-3d flex items-center gap-2 rounded-full pl-1.5 pr-3 py-1 bg-white/20 text-xs font-semibold cursor-pointer"
              >
                <span
                  style={{ background: app.color }}
                  className="lg-icon-3d w-7 h-7 rounded-full flex items-center justify-center text-[10px] font-bold text-white"
                >
                  {app.shortIcon}
                </span>
                <span>{app.name}</span>
                <X className="w-3.5 h-3.5 opacity-80" />
              </button>
            ))}
          </div>
        </GlassCard>
      )}

      {/* Weather Alert Card with ON/OFF Toggle */}
      <GlassCard theme={theme} className={`transition-opacity duration-200 ${weatherAlertEnabled ? 'opacity-100' : 'opacity-65'}`}>
        <div className="flex items-start gap-3">
          <Icon3D gradient="linear-gradient(135deg, #60a5fa, #4f46e5)">
            <CloudRain className="w-5 h-5" />
          </Icon3D>
          <div className="flex-1 space-y-2 min-w-0">
            <div className="flex items-start justify-between gap-2">
              <div>
                <h3 className="font-bold text-sm">Cảnh báo thời tiết trước 1 giờ</h3>
                <span className="text-[11px] font-semibold block" style={{ color: theme.textSecondary }}>
                  GPS: {homeAddress || 'Đang tự quét...'} · {weatherAlertEnabled ? 'Đang BẬT' : 'Đang TẮT'}
                </span>
              </div>
              <Toggle3D
                checked={weatherAlertEnabled}
                onChange={handleToggleWeatherAlert}
                accentGradient={theme.accentGradient}
              />
            </div>

            {weatherToast && (
              <div className="rounded-xl px-3 py-1 text-[11px] font-bold bg-black/30 text-amber-200">
                {weatherToast}
              </div>
            )}

            <p className="text-xs leading-relaxed opacity-95">“{weatherMessage}”</p>
            <div className={`flex flex-wrap gap-2 pt-1 ${!weatherAlertEnabled ? 'opacity-50 pointer-events-none' : ''}`}>
              <button
                type="button"
                disabled={!weatherAlertEnabled}
                onClick={handleSpeakWeather}
                style={{ background: theme.accentGradient }}
                className="lg-btn-3d rounded-xl px-3 py-1.5 text-xs font-bold text-white cursor-pointer"
              >
                Đọc cảnh báo ngay
              </button>
              <button
                type="button"
                disabled={!weatherAlertEnabled}
                onClick={() => setRepeatMins(repeatMins === 15 ? 0 : 15)}
                style={{
                  background:
                    repeatMins === 15
                      ? 'linear-gradient(135deg, #10b981, #059669)'
                      : 'linear-gradient(135deg, rgba(148,163,184,0.45), rgba(71,85,105,0.6))',
                }}
                className="lg-btn-3d rounded-xl px-3 py-1.5 text-xs font-bold text-white cursor-pointer"
              >
                {repeatMins === 15 ? 'Lặp 15 phút ✓' : 'Lặp sau 15 phút'}
              </button>
              <button
                type="button"
                disabled={!weatherAlertEnabled}
                onClick={() => setRepeatMins(repeatMins === 30 ? 0 : 30)}
                style={{
                  background:
                    repeatMins === 30
                      ? 'linear-gradient(135deg, #10b981, #059669)'
                      : 'linear-gradient(135deg, rgba(148,163,184,0.45), rgba(71,85,105,0.6))',
                }}
                className="lg-btn-3d rounded-xl px-3 py-1.5 text-xs font-bold text-white cursor-pointer"
              >
                {repeatMins === 30 ? 'Lặp 30 phút ✓' : 'Lặp sau 30 phút'}
              </button>
            </div>
          </div>
        </div>
      </GlassCard>

      {/* App Scanner Card */}
      <GlassCard theme={theme} className="space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div>
            <h3 className="font-bold text-sm">Danh sách App trên máy</h3>
            <p className="text-[11px] font-semibold text-emerald-300">{scanNotice}</p>
          </div>
          <button
            type="button"
            onClick={handleRescan}
            style={{ background: theme.accentGradient }}
            className="lg-btn-3d rounded-xl px-3 py-1.5 text-[11px] font-bold text-white inline-flex items-center gap-1 cursor-pointer shrink-0"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isScanning ? 'animate-spin' : ''}`} />
            {isScanning ? 'Đang quét...' : 'Quét lại tất cả app'}
          </button>
        </div>

        {appSaveFeedback && (
          <div className="rounded-xl px-3 py-2 text-xs font-bold bg-emerald-950/65 border border-emerald-400/50 text-emerald-200">
            {appSaveFeedback}
          </div>
        )}

        {isAppListCollapsed ? (
          <div className="rounded-2xl p-3 bg-white/15 border border-white/25 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <div className="text-xs font-bold text-emerald-200 min-w-0">
                {selectedApps.length > 0
                  ? `✅ Đã chọn ${selectedApps.length} app: ${selectedApps
                      .slice(0, 6)
                      .map((a) => a.name)
                      .join(', ')}${selectedApps.length > 6 ? '...' : ''}`
                  : '⚪ Chưa chọn app nào để đọc thông báo'}
              </div>
              <button
                type="button"
                onClick={handleExpandAppsForEdit}
                style={{ background: theme.accentGradient }}
                className="lg-btn-3d rounded-xl px-3 py-1.5 text-[11px] font-bold text-white inline-flex items-center gap-1 shrink-0 cursor-pointer"
              >
                <Eye className="w-3.5 h-3.5" />
                Xem lại / Sửa
              </button>
            </div>

            {selectedApps.length > 0 && (
              <div className="flex flex-wrap gap-1.5 pt-1 border-t border-white/15">
                {selectedApps.map((app) => (
                  <span
                    key={app.id}
                    className="inline-flex items-center gap-1.5 rounded-full pl-1 pr-2.5 py-0.5 bg-white/15 border border-white/25 text-[11px] font-semibold"
                  >
                    <span
                      style={{ background: app.color }}
                      className="w-5 h-5 rounded-full flex items-center justify-center text-[9px] font-bold text-white shrink-0"
                    >
                      {app.shortIcon}
                    </span>
                    <span>{app.name}</span>
                  </span>
                ))}
              </div>
            )}
          </div>
        ) : (
          <div className="space-y-3">
            <div className="relative">
              <Search className="w-3.5 h-3.5 absolute left-3 top-2.5 opacity-70" />
              <input
                type="text"
                value={searchApp}
                onChange={(e) => setSearchApp(e.target.value)}
                placeholder="Tìm app trong 30 ứng dụng (Facebook, Zalo, VCB, MoMo...)"
                className="w-full rounded-xl pl-8 pr-3 py-1.5 text-xs bg-white/15 border border-white/30 focus:outline-none"
              />
            </div>

            {/* Nhóm 1: App đã cài đặt */}
            <div className="rounded-2xl bg-white/10 border border-white/20 overflow-hidden">
              <button
                type="button"
                onClick={() => setInstalledGroupOpen((v) => !v)}
                className="w-full px-3 py-2.5 flex items-center justify-between gap-2 text-left bg-white/10 cursor-pointer"
              >
                <div className="min-w-0">
                  <div className="text-xs font-extrabold truncate">
                    📱 App đã cài đặt (Zalo, Facebook, Messenger, VNeID, Chrome...)
                  </div>
                  <div className="text-[11px] font-semibold text-emerald-300">
                    Đã chọn {installedGroupApps.filter((a) => a.selected).length} / {installedGroupApps.length} app
                  </div>
                </div>
                {installedGroupOpen ? (
                  <ChevronUp className="w-4 h-4 shrink-0" />
                ) : (
                  <ChevronDown className="w-4 h-4 shrink-0" />
                )}
              </button>

              {installedGroupOpen && (
                <div className="divide-y divide-white/15 max-h-64 overflow-y-auto px-3">
                  {filteredInstalledApps.map((app) => (
                    <button
                      key={app.id}
                      type="button"
                      onClick={() => onToggleApp(app.id)}
                      className="w-full flex items-center justify-between py-2.5 cursor-pointer text-left"
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        <span
                          style={{ background: app.color }}
                          className="lg-icon-3d w-9 h-9 rounded-full flex items-center justify-center text-xs font-bold text-white shrink-0"
                        >
                          {app.shortIcon}
                        </span>
                        <div className="min-w-0">
                          <div className="text-sm font-semibold truncate">{app.name}</div>
                          <div className="text-[11px] font-mono truncate" style={{ color: theme.textSecondary }}>
                            {app.pkg}
                          </div>
                        </div>
                      </div>
                      <span
                        className={`w-6 h-6 rounded-lg border-2 flex items-center justify-center shrink-0 transition-all ${
                          app.selected
                            ? 'bg-emerald-500 border-emerald-200 shadow-[0_0_10px_rgba(16,185,129,0.75)]'
                            : 'bg-white/15 border-white/45'
                        }`}
                      >
                        {app.selected && <Check className="w-4 h-4 text-white stroke-[3]" />}
                      </span>
                    </button>
                  ))}
                  {filteredInstalledApps.length === 0 && (
                    <div className="py-3 text-center text-[11px] opacity-75">Không tìm thấy app đã cài đặt khớp từ khóa</div>
                  )}
                </div>
              )}
            </div>

            {/* Nhóm 2: App hệ thống */}
            <div className="rounded-2xl bg-white/10 border border-white/20 overflow-hidden">
              <button
                type="button"
                onClick={() => setSystemGroupOpen((v) => !v)}
                className="w-full px-3 py-2.5 flex items-center justify-between gap-2 text-left bg-white/10 cursor-pointer"
              >
                <div className="min-w-0">
                  <div className="text-xs font-extrabold truncate">
                    ⚙️ App hệ thống (Cuộc gọi hệ thống, SMS, Cài đặt...)
                  </div>
                  <div className="text-[11px] font-semibold text-emerald-300">
                    Đã chọn {systemGroupApps.filter((a) => a.selected).length} / {systemGroupApps.length} app
                  </div>
                </div>
                {systemGroupOpen ? (
                  <ChevronUp className="w-4 h-4 shrink-0" />
                ) : (
                  <ChevronDown className="w-4 h-4 shrink-0" />
                )}
              </button>

              {systemGroupOpen && (
                <div className="divide-y divide-white/15 max-h-56 overflow-y-auto px-3">
                  {filteredSystemApps.map((app) => (
                    <button
                      key={app.id}
                      type="button"
                      onClick={() => onToggleApp(app.id)}
                      className="w-full flex items-center justify-between py-2.5 cursor-pointer text-left"
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        <span
                          style={{ background: app.color }}
                          className="lg-icon-3d w-9 h-9 rounded-full flex items-center justify-center text-xs font-bold text-white shrink-0"
                        >
                          {app.shortIcon}
                        </span>
                        <div className="min-w-0">
                          <div className="text-sm font-semibold truncate">{app.name}</div>
                          <div className="text-[11px] font-mono truncate" style={{ color: theme.textSecondary }}>
                            {app.pkg}
                          </div>
                        </div>
                      </div>
                      <span
                        className={`w-6 h-6 rounded-lg border-2 flex items-center justify-center shrink-0 transition-all ${
                          app.selected
                            ? 'bg-emerald-500 border-emerald-200 shadow-[0_0_10px_rgba(16,185,129,0.75)]'
                            : 'bg-white/15 border-white/45'
                        }`}
                      >
                        {app.selected && <Check className="w-4 h-4 text-white stroke-[3]" />}
                      </span>
                    </button>
                  ))}
                  {filteredSystemApps.length === 0 && (
                    <div className="py-3 text-center text-[11px] opacity-75">Không tìm thấy app hệ thống khớp từ khóa</div>
                  )}
                </div>
              )}
            </div>

            {/* Bottom Easy-Tap Action Buttons */}
            <div className="space-y-2 pt-1">
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={onSelectAllApps}
                  className="lg-btn-3d rounded-2xl px-3 py-2.5 text-xs font-bold text-white bg-gradient-to-br from-sky-500 to-blue-700 cursor-pointer"
                >
                  Chọn tất cả
                </button>
                <button
                  type="button"
                  onClick={onDeselectAllApps}
                  className="lg-btn-3d rounded-2xl px-3 py-2.5 text-xs font-bold text-white bg-gradient-to-br from-slate-600 to-slate-800 cursor-pointer"
                >
                  Bỏ chọn tất cả
                </button>
              </div>
              <button
                type="button"
                disabled={isSavingApps}
                onClick={handleSaveAppsSelection}
                className="lg-btn-3d w-full rounded-2xl px-4 py-3 text-sm font-extrabold text-white bg-gradient-to-r from-emerald-500 via-green-500 to-teal-600 inline-flex items-center justify-center gap-2 cursor-pointer disabled:opacity-80 shadow-lg"
              >
                {isSavingApps ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
                {isSavingApps ? 'Đang lưu...' : '💾 Lưu lựa chọn'}
              </button>
            </div>
          </div>
        )}
      </GlassCard>
    </div>
  );
}
