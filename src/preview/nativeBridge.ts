import { Capacitor, registerPlugin } from '@capacitor/core';
import type { PluginListenerHandle } from '@capacitor/core';
import { SpeechRecognition } from '@capacitor-community/speech-recognition';

export type MicPermissionState = 'unknown' | 'granted' | 'denied' | 'permanently_denied';

export interface MicPermissionResult {
  status: MicPermissionState;
  granted: boolean;
  shouldShowRationale: boolean;
}

export interface ViLuongBridgePluginInterface {
  checkMicPermission(): Promise<{ status?: string; granted?: boolean; shouldShowRationale?: boolean }>;
  requestMicPermission(): Promise<{ status?: string; granted?: boolean; shouldShowRationale?: boolean }>;
  openAppSettings(): Promise<{ ok?: boolean }>;
  openAppDetailsSettings(): Promise<{ ok?: boolean }>;
  getNetworkStatus(): Promise<{ online?: boolean }>;
  vibrate(options?: { durationMs?: number }): Promise<{ ok?: boolean }>;
  startHotwordService(): Promise<{ ok?: boolean; reason?: string }>;
  stopHotwordService(): Promise<{ ok?: boolean }>;
  pauseHotwordForSpeech(): Promise<{ ok?: boolean }>;
  resumeHotwordAfterSpeech(): Promise<{ ok?: boolean }>;
  setHotword(options: { hotword: string }): Promise<{ ok?: boolean }>;
  setLockscreenEnabled(options: { enabled: boolean }): Promise<{ ok?: boolean }>;
  speakNative(options: { text: string; normalize?: boolean; interrupt?: boolean }): Promise<{ ok?: boolean }>;
  stopSpeaking(): Promise<{ ok?: boolean }>;
  setTtsMuted(options: { muted: boolean }): Promise<{ ok?: boolean; muted?: boolean }>;
  updateTtsSettings(options: { volume?: number; rate?: number; pitch?: number }): Promise<{ ok?: boolean }>;
  startBackgroundService(): Promise<{ ok?: boolean }>;
  stopBackgroundService(): Promise<{ ok?: boolean }>;
  showFloatingBubble(options: { listening: boolean; state?: string; statusText?: string }): Promise<{ ok?: boolean }>;
  hideFloatingBubble(): Promise<{ ok?: boolean }>;
  setBubbleListening(options: { listening: boolean }): Promise<{ ok?: boolean }>;
  setBubbleEnabled(options: { enabled: boolean }): Promise<{ ok?: boolean; enabled?: boolean }>;
  getBubbleEnabled(): Promise<{ enabled?: boolean }>;
  drainPendingVoiceTurns(): Promise<{
    items?: { userText?: string; replyText?: string; source?: string; timestamp?: number }[];
  }>;
  showMusicIsland(options: { title: string; playing: boolean }): Promise<{ ok?: boolean }>;
  hideMusicIsland(): Promise<{ ok?: boolean }>;
  checkNativePermissions(): Promise<Record<string, unknown>>;
  openOverlaySettings(): Promise<{ ok?: boolean }>;
  openNotificationListenerSettings(): Promise<{ ok?: boolean }>;
  openBatteryWhitelist(): Promise<{
    ok?: boolean;
    oem?: string;
    oemFamily?: string;
    openedScreen?: string;
    usedFallback?: boolean;
    batteryIgnored?: boolean;
  }>;
  requestIgnoreBattery(): Promise<{ ok?: boolean; oemFamily?: string; batteryIgnored?: boolean }>;
  openOemAutoStartSettings(): Promise<{
    ok?: boolean;
    oemFamily?: string;
    openedScreen?: string;
    usedFallback?: boolean;
  }>;
  openOemBatteryOptimizationSettings(): Promise<{
    ok?: boolean;
    oemFamily?: string;
    openedScreen?: string;
    usedFallback?: boolean;
    batteryIgnored?: boolean;
  }>;
  getBackgroundProtectionStatus(): Promise<{
    oemFamily?: string;
    manufacturer?: string;
    brand?: string;
    model?: string;
    ignoringBatteryOptimizations?: boolean;
    hasOemAutoStart?: boolean;
    hasOemBatterySettings?: boolean;
    serviceRunning?: boolean;
    hotwordActive?: boolean;
    persistentBackgroundEnabled?: boolean;
    lastHeartbeatAt?: number;
    restartCount?: number;
    recommendedSteps?: string;
  }>;
  openAccessibilitySettings(): Promise<{ ok?: boolean }>;
  openSystemSetting(options: { target: string }): Promise<{ ok?: boolean }>;
  openExternalUrl(options: { url: string }): Promise<{ ok?: boolean }>;
  setSystemVolume(options: { percent: number }): Promise<{ ok?: boolean }>;
  controlWifi(options: { enable: boolean }): Promise<{ result?: string }>;
  controlBluetooth(options: { enable: boolean }): Promise<{ result?: string }>;
  setFlashlight(options: { enable: boolean }): Promise<{ ok?: boolean; enabled?: boolean; message?: string }>;
  openGoogleMapsNavigation(options: { destination: string }): Promise<{ ok?: boolean; mode?: string }>;
  saveNotificationSettings(options: {
    enabled: boolean;
    silenceDnd: boolean;
    read24h: boolean;
    selectedHours?: number[];
    selectedPkgs?: string[];
  }): Promise<{ ok?: boolean }>;
  getPendingNotificationHistory(): Promise<{
    items?: {
      packageName?: string;
      appName?: string;
      title?: string;
      rawText?: string;
      spokenText?: string;
      timestamp?: number;
    }[];
  }>;
  launchAppByName(options: { name: string }): Promise<{ ok?: boolean; appName?: string; packageName?: string }>;
  getInstalledApps(): Promise<{
    apps?: { packageName: string; appName: string; category?: 'installed' | 'system'; iconBase64?: string }[];
  }>;
  makePhoneCall(options: { phone: string }): Promise<{ ok?: boolean }>;
  composeSms(options: { phone: string; body: string }): Promise<{ ok?: boolean }>;
  syncAssistantTile(options: { enabled: boolean }): Promise<{ ok?: boolean }>;
  setQuickSettingsTileVisible(options: { visible: boolean }): Promise<{ ok?: boolean }>;
  requestAddQuickSettingsTile(): Promise<{ status?: string }>;
  getQuickSettingsTileStatus(): Promise<{ visible?: boolean; added?: boolean; enabled?: boolean }>;
  saveApiKeysConfig(options: { routingMode: string; slots: unknown[] }): Promise<{ ok?: boolean }>;
  resetApiKeyStatuses(): Promise<{ slots?: unknown[] }>;
  checkApiKeyStatus(options: { slot: unknown }): Promise<{ ok?: boolean; status?: string; message?: string }>;
  callAiWithFailover(options: {
    prompt: string;
    routingMode?: string;
    slots?: unknown[];
  }): Promise<{
    ok?: boolean;
    reply?: string;
    usedSlotNumber?: number;
    usedProviderName?: string;
    failoverLog?: string;
    allExhausted?: boolean;
    lastHttpCode?: number;
    isAuthError?: boolean;
    isNetworkError?: boolean;
    slots?: unknown[];
  }>;
  consumePendingLaunchIntent(): Promise<{
    hasPending?: boolean;
    tab?: number;
    hotword?: boolean;
    hotword_triggered?: boolean;
    startListening?: boolean;
    handledNatively?: boolean;
    deviceLocked?: boolean;
  }>;
  addListener(
    eventName: 'nativeEvent',
    listenerFunc: (event: { type?: string; payload?: Record<string, unknown> }) => void,
  ): Promise<PluginListenerHandle>;
}

let cachedBridge: ViLuongBridgePluginInterface | null = null;

export function isCapacitorNative(): boolean {
  try {
    if (typeof window === 'undefined') return false;
    return Capacitor.isNativePlatform() || Boolean(window.AndroidBridge);
  } catch {
    return typeof window !== 'undefined' && Boolean(window.AndroidBridge);
  }
}

export function isRealCapacitorPluginAvailable(): boolean {
  try {
    return typeof window !== 'undefined' && Capacitor.isNativePlatform();
  } catch {
    return false;
  }
}

export function getViLuongBridge(): ViLuongBridgePluginInterface | null {
  if (!isRealCapacitorPluginAvailable()) return null;
  if (!cachedBridge) {
    try {
      cachedBridge = registerPlugin<ViLuongBridgePluginInterface>('ViLuongBridge');
    } catch {
      cachedBridge = null;
    }
  }
  return cachedBridge;
}

export function getCapacitorSpeech() {
  return SpeechRecognition;
}

function normalizePermissionState(raw?: string, granted?: boolean): MicPermissionState {
  if (granted || raw === 'granted') return 'granted';
  if (raw === 'permanently_denied') return 'permanently_denied';
  if (raw === 'denied' || raw === 'prompt-with-rationale' || raw === 'prompt') return 'denied';
  return 'unknown';
}

export async function checkNativeMicPermission(): Promise<MicPermissionResult> {
  const bridge = getViLuongBridge();
  if (bridge) {
    try {
      const res = await bridge.checkMicPermission();
      const status = normalizePermissionState(res?.status, res?.granted);
      return {
        status,
        granted: status === 'granted',
        shouldShowRationale: Boolean(res?.shouldShowRationale),
      };
    } catch {
      // Fallback to Capacitor SpeechRecognition plugin permission check
    }
    try {
      const perm = await SpeechRecognition.checkPermissions();
      const state = perm?.speechRecognition;
      const granted = state === 'granted';
      return {
        status: granted ? 'granted' : state === 'denied' ? 'denied' : 'unknown',
        granted,
        shouldShowRationale: state === 'prompt-with-rationale',
      };
    } catch {
      return { status: 'unknown', granted: false, shouldShowRationale: false };
    }
  }

  // Browser check via Permissions API (passive, never shows popup unexpectedly)
  if (typeof navigator !== 'undefined' && navigator.permissions?.query) {
    try {
      const status = await navigator.permissions.query({ name: 'microphone' as PermissionName });
      if (status.state === 'granted') {
        return { status: 'granted', granted: true, shouldShowRationale: false };
      }
      if (status.state === 'denied') {
        return { status: 'permanently_denied', granted: false, shouldShowRationale: false };
      }
      return { status: 'denied', granted: false, shouldShowRationale: false };
    } catch {
      // Firefox / Safari may throw for 'microphone' query
    }
  }

  return { status: 'unknown', granted: false, shouldShowRationale: false };
}

export async function requestNativeMicPermission(): Promise<MicPermissionResult> {
  const bridge = getViLuongBridge();
  if (bridge) {
    try {
      const res = await bridge.requestMicPermission();
      const status = normalizePermissionState(res?.status, res?.granted);
      if (status === 'granted') {
        try {
          await SpeechRecognition.requestPermissions();
        } catch {
          // ignore if plugin shares same RECORD_AUDIO permission
        }
      }
      return {
        status,
        granted: status === 'granted',
        shouldShowRationale: Boolean(res?.shouldShowRationale),
      };
    } catch {
      try {
        const perm = await SpeechRecognition.requestPermissions();
        const granted = perm?.speechRecognition === 'granted';
        return {
          status: granted ? 'granted' : 'denied',
          granted,
          shouldShowRationale: perm?.speechRecognition === 'prompt-with-rationale',
        };
      } catch {
        return { status: 'denied', granted: false, shouldShowRationale: false };
      }
    }
  }

  // Browser interactive prompt via getUserMedia
  if (typeof navigator !== 'undefined' && navigator.mediaDevices?.getUserMedia) {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      stream.getTracks().forEach((t) => {
        try {
          t.stop();
        } catch {
          // ignore
        }
      });
      return { status: 'granted', granted: true, shouldShowRationale: false };
    } catch (err: any) {
      const name = String(err?.name || '');
      if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
        return { status: 'permanently_denied', granted: false, shouldShowRationale: false };
      }
      return { status: 'denied', granted: false, shouldShowRationale: false };
    }
  }

  return { status: 'denied', granted: false, shouldShowRationale: false };
}

export async function openNativeAppSettings(): Promise<boolean> {
  const bridge = getViLuongBridge();
  if (bridge) {
    try {
      const res = await bridge.openAppSettings();
      return Boolean(res?.ok ?? true);
    } catch {
      return false;
    }
  }
  return false;
}

export async function openNativeOverlaySettings(): Promise<boolean> {
  const bridge = getViLuongBridge();
  if (bridge) {
    try {
      const res = await bridge.openOverlaySettings();
      return Boolean(res?.ok ?? true);
    } catch {
      return false;
    }
  }
  return openNativeAppSettings();
}

export interface BackgroundProtectionStatus {
  oemFamily: string;
  manufacturer: string;
  ignoringBatteryOptimizations: boolean;
  serviceRunning: boolean;
  hotwordActive: boolean;
  persistentBackgroundEnabled: boolean;
  recommendedSteps: string;
}

export async function getBackgroundProtectionStatusNative(): Promise<BackgroundProtectionStatus | null> {
  const bridge = getViLuongBridge();
  if (!bridge) return null;
  try {
    const res = await bridge.getBackgroundProtectionStatus();
    return {
      oemFamily: String(res?.oemFamily || 'standard'),
      manufacturer: String(res?.manufacturer || ''),
      ignoringBatteryOptimizations: Boolean(res?.ignoringBatteryOptimizations),
      serviceRunning: Boolean(res?.serviceRunning),
      hotwordActive: Boolean(res?.hotwordActive),
      persistentBackgroundEnabled: Boolean(res?.persistentBackgroundEnabled),
      recommendedSteps: String(res?.recommendedSteps || ''),
    };
  } catch {
    return null;
  }
}

export async function checkNativeNetworkStatus(): Promise<boolean> {
  const bridge = getViLuongBridge();
  if (bridge) {
    try {
      const res = await bridge.getNetworkStatus();
      if (typeof res?.online === 'boolean') {
        return res.online;
      }
    } catch {
      // fall through
    }
  }
  if (typeof navigator !== 'undefined' && typeof navigator.onLine === 'boolean') {
    return navigator.onLine;
  }
  return true;
}

export async function vibrateNative(durationMs = 70): Promise<void> {
  const bridge = getViLuongBridge();
  if (bridge) {
    try {
      await bridge.vibrate({ durationMs });
      return;
    } catch {
      // ignore
    }
  }
  if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
    try {
      navigator.vibrate(durationMs);
    } catch {
      // ignore
    }
  }
}

export async function setFlashlightNative(enable: boolean): Promise<{ ok: boolean; message?: string }> {
  const bridge = getViLuongBridge();
  if (bridge) {
    try {
      const res = await bridge.setFlashlight({ enable });
      return { ok: Boolean(res?.ok), message: res?.message };
    } catch (e: any) {
      return { ok: false, message: String(e?.message || e) };
    }
  }
  return { ok: false, message: 'Cần chạy trong APK Android để điều khiển đèn pin phần cứng.' };
}

export async function launchAppNative(
  name: string,
): Promise<{ ok: boolean; appName?: string; packageName?: string }> {
  const bridge = getViLuongBridge();
  if (bridge) {
    try {
      const res = await bridge.launchAppByName({ name });
      return {
        ok: Boolean(res?.ok),
        appName: res?.appName || name,
        packageName: res?.packageName,
      };
    } catch {
      return { ok: false, appName: name };
    }
  }
  return { ok: false, appName: name };
}

export async function openGoogleMapsNavigationNative(
  destination: string,
): Promise<{ ok: boolean; mode?: string }> {
  const cleanDest = destination.trim();
  if (!cleanDest) return { ok: false };
  const bridge = getViLuongBridge();
  if (bridge) {
    try {
      const res = await bridge.openGoogleMapsNavigation({ destination: cleanDest });
      return { ok: Boolean(res?.ok), mode: res?.mode };
    } catch {
      return { ok: false };
    }
  }
  if (typeof window !== 'undefined') {
    try {
      window.open(
        `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(cleanDest)}`,
        '_blank',
        'noopener,noreferrer',
      );
      return { ok: true, mode: 'web' };
    } catch {
      return { ok: false };
    }
  }
  return { ok: false };
}

export async function saveNativeNotificationSettings(settings: {
  enabled: boolean;
  silenceDnd: boolean;
  read24h: boolean;
  selectedHours: number[];
  selectedPkgs: string[];
}): Promise<boolean> {
  const bridge = getViLuongBridge();
  if (!bridge) return false;
  try {
    const res = await bridge.saveNotificationSettings(settings);
    return Boolean(res?.ok);
  } catch {
    return false;
  }
}

export async function drainNativeNotificationHistory(): Promise<
  {
    packageName: string;
    appName: string;
    title: string;
    rawText: string;
    spokenText: string;
    timestamp: number;
  }[]
> {
  const bridge = getViLuongBridge();
  if (!bridge) return [];
  try {
    const res = await bridge.getPendingNotificationHistory();
    const items = Array.isArray(res?.items) ? res.items : [];
    return items.map((x) => ({
      packageName: String(x?.packageName || ''),
      appName: String(x?.appName || x?.packageName || 'Thông báo'),
      title: String(x?.title || ''),
      rawText: String(x?.rawText || ''),
      spokenText: String(x?.spokenText || ''),
      timestamp: typeof x?.timestamp === 'number' ? x.timestamp : Date.now(),
    }));
  } catch {
    return [];
  }
}

export async function consumePendingLaunchIntentNative(): Promise<{
  hasPending: boolean;
  tab: number;
  hotword: boolean;
  startListening: boolean;
  handledNatively: boolean;
  deviceLocked: boolean;
}> {
  const bridge = getViLuongBridge();
  if (!bridge) {
    return { hasPending: false, tab: 3, hotword: false, startListening: false, handledNatively: false, deviceLocked: false };
  }
  try {
    const res = await bridge.consumePendingLaunchIntent();
    return {
      hasPending: Boolean(res?.hasPending),
      tab: typeof res?.tab === 'number' ? res.tab : 3,
      hotword: Boolean(res?.hotword || res?.hotword_triggered),
      startListening: Boolean(res?.startListening),
      handledNatively: Boolean(res?.handledNatively),
      deviceLocked: Boolean(res?.deviceLocked),
    };
  } catch {
    return { hasPending: false, tab: 3, hotword: false, startListening: false, handledNatively: false, deviceLocked: false };
  }
}

export async function drainPendingVoiceTurnsNative(): Promise<
  { userText: string; replyText: string; source: string; timestamp: number }[]
> {
  const bridge = getViLuongBridge();
  if (!bridge) return [];
  try {
    const res = await bridge.drainPendingVoiceTurns();
    const items = Array.isArray(res?.items) ? res.items : [];
    return items
      .map((x) => ({
        userText: String(x?.userText || '').trim(),
        replyText: String(x?.replyText || '').trim(),
        source: String(x?.source || 'Trợ lý nền 3D'),
        timestamp: typeof x?.timestamp === 'number' ? x.timestamp : Date.now(),
      }))
      .filter((x) => x.userText || x.replyText);
  } catch {
    return [];
  }
}

export function initNativeEventForwarder(): () => void {
  const bridge = getViLuongBridge();
  if (!bridge || typeof window === 'undefined') {
    return () => {};
  }

  let handle: PluginListenerHandle | null = null;
  let disposed = false;

  try {
    bridge
      .addListener('nativeEvent', (event) => {
        if (disposed || !event) return;
        window.dispatchEvent(
          new CustomEvent('nativeEvent', {
            detail: {
              type: event.type,
              payload: event.payload || {},
            },
          }),
        );
      })
      .then((h) => {
        if (disposed) {
          h.remove().catch(() => {});
        } else {
          handle = h;
        }
      })
      .catch(() => {});
  } catch {
    // ignore listener error
  }

  return () => {
    disposed = true;
    if (handle) {
      handle.remove().catch(() => {});
      handle = null;
    }
  };
}
