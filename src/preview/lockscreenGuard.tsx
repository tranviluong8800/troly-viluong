import React from 'react';
import { Capacitor, registerPlugin } from '@capacitor/core';
import { KeyRound, Lock, ShieldAlert } from 'lucide-react';
import { GlassTheme } from './types';
import { GlassCard, Icon3D } from './LiquidBubble3D';

export interface DefaultAssistantStatus {
  isDefaultAssistant: boolean;
  roleAvailable: boolean;
  isDeviceLocked: boolean;
  keyguardLocked: boolean;
  hasMicPermission: boolean;
  batteryIgnored: boolean;
  notificationListenerEnabled: boolean;
  lockscreenAssistantEnabled: boolean;
  hotwordEnabled: boolean;
  manufacturer: string;
  brand: string;
  sdkInt: number;
  isHonorOrMagicOs: boolean;
}

interface DefaultAssistantPluginInterface {
  getDefaultAssistantStatus(): Promise<Partial<DefaultAssistantStatus>>;
  openDefaultAssistantSettings(): Promise<{ ok?: boolean }>;
  requestDefaultAssistantRole(): Promise<
    Partial<DefaultAssistantStatus> & { ok?: boolean; mode?: string; accepted?: boolean }
  >;
  getDeviceLockState(): Promise<{ isDeviceLocked?: boolean; keyguardLocked?: boolean }>;
  requestUnlockDevice(): Promise<{ unlocked?: boolean }>;
}

let cachedDefaultAssistantPlugin: DefaultAssistantPluginInterface | null = null;

function getDefaultAssistantPlugin(): DefaultAssistantPluginInterface | null {
  try {
    if (typeof window === 'undefined' || !Capacitor.isNativePlatform()) return null;
    if (!cachedDefaultAssistantPlugin) {
      cachedDefaultAssistantPlugin = registerPlugin<DefaultAssistantPluginInterface>('DefaultAssistant');
    }
    return cachedDefaultAssistantPlugin;
  } catch {
    return null;
  }
}

export async function getDefaultAssistantStatusNative(): Promise<DefaultAssistantStatus> {
  const plugin = getDefaultAssistantPlugin();
  if (!plugin) {
    return {
      isDefaultAssistant: false,
      roleAvailable: false,
      isDeviceLocked: false,
      keyguardLocked: false,
      hasMicPermission: false,
      batteryIgnored: false,
      notificationListenerEnabled: false,
      lockscreenAssistantEnabled: true,
      hotwordEnabled: false,
      manufacturer: 'Web Preview',
      brand: 'Browser',
      sdkInt: 0,
      isHonorOrMagicOs: false,
    };
  }
  try {
    const res = await plugin.getDefaultAssistantStatus();
    return {
      isDefaultAssistant: Boolean(res?.isDefaultAssistant),
      roleAvailable: Boolean(res?.roleAvailable),
      isDeviceLocked: Boolean(res?.isDeviceLocked ?? res?.keyguardLocked),
      keyguardLocked: Boolean(res?.keyguardLocked ?? res?.isDeviceLocked),
      hasMicPermission: Boolean(res?.hasMicPermission),
      batteryIgnored: Boolean(res?.batteryIgnored),
      notificationListenerEnabled: Boolean(res?.notificationListenerEnabled),
      lockscreenAssistantEnabled: res?.lockscreenAssistantEnabled !== false,
      hotwordEnabled: Boolean(res?.hotwordEnabled),
      manufacturer: String(res?.manufacturer || ''),
      brand: String(res?.brand || ''),
      sdkInt: Number(res?.sdkInt || 0),
      isHonorOrMagicOs: Boolean(res?.isHonorOrMagicOs),
    };
  } catch {
    return {
      isDefaultAssistant: false,
      roleAvailable: false,
      isDeviceLocked: false,
      keyguardLocked: false,
      hasMicPermission: false,
      batteryIgnored: false,
      notificationListenerEnabled: false,
      lockscreenAssistantEnabled: true,
      hotwordEnabled: false,
      manufacturer: 'Android',
      brand: 'Android',
      sdkInt: 0,
      isHonorOrMagicOs: false,
    };
  }
}

export async function openDefaultAssistantSettingsNative(): Promise<boolean> {
  const plugin = getDefaultAssistantPlugin();
  if (!plugin) return false;
  try {
    const res = await plugin.openDefaultAssistantSettings();
    return Boolean(res?.ok);
  } catch {
    return false;
  }
}

export async function requestDefaultAssistantRoleNative(): Promise<{
  ok: boolean;
  isDefaultAssistant: boolean;
  mode?: string;
}> {
  const plugin = getDefaultAssistantPlugin();
  if (!plugin) return { ok: false, isDefaultAssistant: false };
  try {
    const res = await plugin.requestDefaultAssistantRole();
    return {
      ok: Boolean(res?.ok),
      isDefaultAssistant: Boolean(res?.isDefaultAssistant),
      mode: res?.mode,
    };
  } catch {
    return { ok: false, isDefaultAssistant: false };
  }
}

export async function getDeviceLockStateNative(): Promise<boolean> {
  const plugin = getDefaultAssistantPlugin();
  if (!plugin) return false;
  try {
    const res = await plugin.getDeviceLockState();
    return Boolean(res?.isDeviceLocked ?? res?.keyguardLocked);
  } catch {
    return false;
  }
}

export async function requestUnlockDeviceNative(): Promise<boolean> {
  const plugin = getDefaultAssistantPlugin();
  if (!plugin) return false;
  try {
    const res = await plugin.requestUnlockDevice();
    return Boolean(res?.unlocked);
  } catch {
    return false;
  }
}

function normalizePlainLockText(raw: string): string {
  return raw
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/[.,!?;:'"()]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function isSensitiveVoiceCommand(
  rawCmd: string,
  customHotword: string,
): { restricted: boolean; reason?: string } {
  const escapedHotword = customHotword.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const wakePrefix = new RegExp(`^(?:${escapedHotword}|ok\\s*tro\\s*l[yi]|hey\\s*vi\\s*luong)\\s*`, 'i');
  const plain = normalizePlainLockText(rawCmd).replace(wakePrefix, '').trim();
  if (!plain) return { restricted: false };

  const privateDataKeywords = [
    'thong bao',
    'tin nhan',
    'zalo',
    'messenger',
    'facebook',
    'vneid',
    'ngan hang',
    'momo',
    'vietcombank',
    'vcb',
    'lich su',
    'danh ba',
    'goi dien',
    'goi cho',
    'nhan tin',
    'gui sms',
    'cai dat',
    'kho key',
    'api key',
    'dia chi nha',
    'nha rieng',
    'tab 1',
    'tab 2',
    'tab 5',
    'muc 1',
    'muc 2',
    'muc 5',
  ];

  if (privateDataKeywords.some((kw) => plain.includes(kw))) {
    return {
      restricted: true,
      reason: 'Truy cập thông báo, tin nhắn, lịch sử hoặc dữ liệu riêng tư bị khóa trên màn hình khóa.',
    };
  }

  if (/^(?:hay\s+|giup\s+)?(?:mo|vao|khoi dong|chay)\s+(?:ung dung\s+|app\s+)?.+/.test(plain)) {
    const isMediaOrMap =
      plain.includes('nhac') ||
      plain.includes('bai ') ||
      plain.includes('phim') ||
      plain.includes('den pin') ||
      plain.includes('flash');
    if (!isMediaOrMap) {
      return {
        restricted: true,
        reason: 'Cần mở khóa màn hình để mở ứng dụng bên thứ ba.',
      };
    }
  }

  if (
    plain.includes('wifi') ||
    plain.includes('wi fi') ||
    plain.includes('bluetooth') ||
    plain.includes('am luong he thong')
  ) {
    return {
      restricted: true,
      reason: 'Cần mở khóa màn hình để thay đổi thiết lập hệ thống.',
    };
  }

  return { restricted: false };
}

export function LockscreenPrivacyShield({
  theme,
  title,
  description,
  onRequestUnlock,
  isUnlocking = false,
}: {
  theme: GlassTheme;
  title: string;
  description: string;
  onRequestUnlock: () => void;
  isUnlocking?: boolean;
}) {
  return (
    <div className="space-y-4 pb-28 pt-2">
      <GlassCard theme={theme} className="space-y-3 text-center py-6 px-4">
        <div className="flex justify-center">
          <Icon3D gradient="linear-gradient(135deg, #f59e0b, #dc2626)" size={52}>
            <Lock className="w-6 h-6" />
          </Icon3D>
        </div>

        <div className="space-y-1">
          <h2 className="text-sm font-extrabold flex items-center justify-center gap-1.5">
            <ShieldAlert className="w-4 h-4 text-amber-300" />
            <span>{title}</span>
          </h2>
          <p className="text-xs leading-relaxed opacity-90" style={{ color: theme.textSecondary }}>
            {description}
          </p>
        </div>

        <button
          type="button"
          disabled={isUnlocking}
          onClick={onRequestUnlock}
          style={{ background: theme.accentGradient }}
          className="lg-btn-3d rounded-2xl px-4 py-2.5 text-xs font-extrabold text-white inline-flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-75"
        >
          <KeyRound className="w-4 h-4" />
          {isUnlocking ? 'Đang chờ xác thực...' : 'Mở khóa màn hình để xem'}
        </button>

        <p className="text-[10px] opacity-75">
          Bảo mật tuyệt đối: Trợ lý không tự vượt qua PIN, vân tay hoặc khuôn mặt.
        </p>
      </GlassCard>
    </div>
  );
}
