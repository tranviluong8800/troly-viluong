import React, { useCallback, useEffect, useState } from 'react';
import {
  BatteryCharging,
  CheckCircle2,
  ExternalLink,
  RefreshCw,
  ShieldCheck,
  Smartphone,
  Sparkles,
} from 'lucide-react';
import { GlassTheme } from './types';
import { GlassCard, Icon3D, Toggle3D } from './LiquidBubble3D';
import {
  DefaultAssistantStatus,
  getDefaultAssistantStatusNative,
  openDefaultAssistantSettingsNative,
  requestDefaultAssistantRoleNative,
} from './lockscreenGuard';
import { sendNativeBridgeAction } from './speechNormalizer';

export function DefaultAssistantCard({
  theme,
  isAndroidApk,
  hotword,
  lockscreenMode,
  onToggleLockscreen,
}: {
  theme: GlassTheme;
  isAndroidApk: boolean;
  hotword: string;
  lockscreenMode: boolean;
  onToggleLockscreen: (val: boolean) => void;
}) {
  const [status, setStatus] = useState<DefaultAssistantStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState('');

  const refreshStatus = useCallback(async () => {
    const next = await getDefaultAssistantStatusNative();
    setStatus(next);
  }, []);

  useEffect(() => {
    refreshStatus();
    const onFocus = () => {
      void refreshStatus();
    };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [refreshStatus]);

  const handleChooseAsDefaultAssistant = async () => {
    if (!isAndroidApk) {
      setFeedback('Trên trình duyệt web chỉ xem trước giao diện. Cài file APK Android để chọn Vĩ Lương làm Trợ lý kỹ thuật số mặc định.');
      return;
    }
    setBusy(true);
    setFeedback('');
    try {
      const res = await requestDefaultAssistantRoleNative();
      await refreshStatus();
      if (res.isDefaultAssistant) {
        setFeedback('✅ Vĩ Lương (Trợ Lý Liquid 3D) đang là Trợ lý kỹ thuật số mặc định của máy.');
      } else if (res.mode === 'settings_opened') {
        setFeedback('Đã mở Cài đặt Trợ lý mặc định. Hãy chọn "Trợ Lý Liquid 3D / Vĩ Lương" nếu hệ thống hỏi xác nhận.');
      } else {
        setFeedback('Bạn có thể chọn Vĩ Lương làm Trợ lý kỹ thuật số mặc định khi hệ thống hiển thị hộp thoại xác nhận.');
      }
    } finally {
      setBusy(false);
    }
  };

  const handleOpenAssistantSettings = async () => {
    if (!isAndroidApk) {
      setFeedback('Tính năng mở Cài đặt Trợ lý mặc định chỉ chạy trên APK Android.');
      return;
    }
    const ok = await openDefaultAssistantSettingsNative();
    setFeedback(
      ok
        ? 'Đã mở trang Cài đặt Trợ lý mặc định Android. Vui lòng chọn "Trợ Lý Liquid 3D" theo ý bạn.'
        : 'Không mở trực tiếp được màn hình Trợ lý mặc định. Vào Cài đặt → Ứng dụng → Ứng dụng mặc định → Trợ lý kỹ thuật số.',
    );
  };

  const isHonor = Boolean(status?.isHonorOrMagicOs);

  return (
    <GlassCard theme={theme} className="space-y-3">
      <div className="flex items-start justify-between gap-2">
        <div className="flex items-center gap-3">
          <Icon3D gradient="linear-gradient(135deg, #0ea5e9, #6366f1)">
            <Sparkles className="w-5 h-5" />
          </Icon3D>
          <div>
            <h3 className="font-bold text-sm">Trợ Lý Mặc Định Android &amp; Màn Hình Khóa</h3>
            <p className="text-[11px]" style={{ color: theme.textSecondary }}>
              Đăng ký VoiceInteractionService · Hỗ trợ Android 8–16 &amp; HONOR MagicOS
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => void refreshStatus()}
          title="Kiểm tra lại trạng thái"
          className="lg-btn-3d rounded-xl p-2 bg-white/15 text-white cursor-pointer shrink-0"
        >
          <RefreshCw className="w-3.5 h-3.5" />
        </button>
      </div>

      {/* Live Default Assistant Status */}
      <div className="rounded-2xl p-3 bg-black/25 border border-white/15 space-y-1.5 text-xs">
        <div className="flex items-center justify-between gap-2">
          <span className="font-bold">Trạng thái Trợ lý mặc định:</span>
          {status?.isDefaultAssistant ? (
            <span className="font-extrabold text-emerald-300 inline-flex items-center gap-1">
              <CheckCircle2 className="w-3.5 h-3.5" />
              Đang bật (Vĩ Lương)
            </span>
          ) : (
            <span className="font-bold text-amber-300">
              {isAndroidApk ? 'Chưa đặt mặc định' : 'Chế độ Web Preview'}
            </span>
          )}
        </div>

        <div className="grid grid-cols-2 gap-1.5 text-[11px] pt-1">
          <div className="rounded-xl px-2.5 py-1.5 bg-white/10">
            Micro nền:{' '}
            <strong className={status?.hasMicPermission ? 'text-emerald-300' : 'text-rose-300'}>
              {status?.hasMicPermission ? 'Đã cấp' : 'Chưa cấp'}
            </strong>
          </div>
          <div className="rounded-xl px-2.5 py-1.5 bg-white/10">
            Chạy nền Pin:{' '}
            <strong className={status?.batteryIgnored ? 'text-emerald-300' : 'text-amber-300'}>
              {status?.batteryIgnored ? 'Không giới hạn' : 'Cần bỏ tối ưu'}
            </strong>
          </div>
        </div>
      </div>

      {/* Lockscreen assistant display toggle */}
      <div className="flex items-center justify-between gap-2 rounded-2xl p-2.5 bg-white/10 border border-white/20">
        <div className="min-w-0">
          <div className="text-xs font-bold">Mở giao diện trợ lý trên màn hình khóa</div>
          <div className="text-[10px]" style={{ color: theme.textSecondary }}>
            Hiện giao diện Liquid 3D khi gọi &ldquo;{hotword}&rdquo; hoặc cử chỉ trợ lý · Vẫn khóa dữ liệu riêng tư đến khi mở khóa máy
          </div>
        </div>
        <Toggle3D
          checked={lockscreenMode}
          onChange={(val) => {
            onToggleLockscreen(val);
            sendNativeBridgeAction('setLockscreenEnabled', { enabled: val });
          }}
          accentGradient={theme.accentGradient}
        />
      </div>

      {/* User-consent buttons only */}
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          disabled={busy}
          onClick={() => void handleChooseAsDefaultAssistant()}
          style={{ background: theme.accentGradient }}
          className="lg-btn-3d rounded-xl px-3.5 py-2 text-xs font-bold text-white inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-70"
        >
          <ShieldCheck className="w-4 h-4" />
          {busy ? 'Đang mở...' : 'Chọn Vĩ Lương làm Trợ lý mặc định'}
        </button>

        <button
          type="button"
          onClick={() => void handleOpenAssistantSettings()}
          className="lg-btn-3d rounded-xl px-3.5 py-2 text-xs font-bold text-white bg-gradient-to-br from-slate-600 to-slate-800 inline-flex items-center gap-1.5 cursor-pointer"
        >
          <ExternalLink className="w-3.5 h-3.5" />
          Mở Cài đặt Trợ lý hệ thống
        </button>
      </div>

      {feedback && (
        <div className="rounded-xl p-2.5 text-[11px] font-semibold bg-emerald-950/60 border border-emerald-400/35 text-emerald-100 leading-relaxed">
          {feedback}
        </div>
      )}

      {/* Honest Guide for Standard Android + HONOR MagicOS */}
      <div className="rounded-2xl p-3 bg-indigo-950/45 border border-indigo-400/30 space-y-2 text-[11px] leading-relaxed text-indigo-100">
        <div className="font-bold flex items-center gap-1.5 text-sky-200">
          <Smartphone className="w-3.5 h-3.5" />
          <span>
            Hướng dẫn thiết lập {isHonor ? '(Phát hiện thiết bị HONOR / MagicOS)' : '(Android & HONOR MagicOS)'}
          </span>
        </div>

        <div>
          <strong>1. Trên Android tiêu chuẩn:</strong> Bấm <em>Chọn Vĩ Lương làm Trợ lý mặc định</em> → chọn{' '}
          <strong>Trợ Lý Liquid 3D</strong> trong mục <em>Ứng dụng hỗ trợ kỹ thuật số mặc định</em>.
        </div>

        <div>
          <strong>2. Trên HONOR (MagicOS):</strong> Vào{' '}
          <em>Cài đặt → Ứng dụng → Ứng dụng mặc định → Ứng dụng hỗ trợ / Trợ lý giọng nói</em> → chọn{' '}
          <strong>Trợ Lý Liquid 3D</strong>. Sau đó vào <em>Pin → Khởi chạy ứng dụng</em> → chuyển sang{' '}
          <strong>Quản lý thủ công</strong> (bật 3 mục: Tự khởi chạy, Khởi chạy phụ, Chạy nền).
        </div>

        <div className="text-amber-200/95">
          <strong>Lưu ý giới hạn hệ thống:</strong> Android 12+ và HONOR MagicOS không cho app bên thứ ba đánh thức phần cứng DSP khi tắt màn hình sâu như YOYO/Google; cần bật dịch vụ nền 24/7 + quyền Micro <strong>Luôn cho phép</strong> để nhận diện ổn định hơn.
        </div>

        {isAndroidApk && (
          <button
            type="button"
            onClick={() => sendNativeBridgeAction('openBatteryWhitelist')}
            className="lg-btn-3d rounded-xl px-3 py-1.5 text-[11px] font-bold text-white bg-gradient-to-br from-amber-500 to-orange-600 inline-flex items-center gap-1.5 cursor-pointer"
          >
            <BatteryCharging className="w-3.5 h-3.5" />
            Mở Khởi chạy &amp; Chạy nền (HONOR / OEM)
          </button>
        )}
      </div>
    </GlassCard>
  );
}
