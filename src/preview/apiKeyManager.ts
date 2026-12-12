import {
  AI_PROVIDER_PRESETS,
  AiProviderId,
  ApiKeySlot,
  INITIAL_API_KEYS,
  KeyStatus,
  RoutingMode,
} from './types';
import { getViLuongBridge, isRealCapacitorPluginAvailable } from './nativeBridge';
import { sendNativeBridgeAction } from './speechNormalizer';

export const API_KEYS_STORAGE_KEY = 'troly_api_keys_v2';
export const LEGACY_API_KEYS_STORAGE_KEY = 'troly_api_keys_v1';
export const ROUTING_MODE_STORAGE_KEY = 'troly_api_routing_mode';
export const RR_CURSOR_STORAGE_KEY = 'troly_api_rr_cursor';
export const COOLDOWN_DURATION_MS = 30 * 60 * 1000; // 30 minutes

const LEGACY_ID_MAP: Record<number, string> = {
  1: 'gemini',
  2: 'groq',
  3: 'openrouter',
  4: 'huggingface',
  5: 'cohere',
  6: 'mistral',
  7: 'together',
};

export function normalizeSlotCooldown(slot: ApiKeySlot, now = Date.now()): ApiKeySlot {
  if (!slot.enabled) {
    return { ...slot, status: 'disabled' };
  }
  if (!slot.key.trim()) {
    return { ...slot, status: 'empty', cooldownUntil: undefined };
  }
  if ((slot.status === 'cooldown' || slot.status === 'expired') && slot.cooldownUntil && now >= slot.cooldownUntil) {
    return { ...slot, status: 'active', cooldownUntil: undefined };
  }
  if (slot.status === 'expired') {
    return { ...slot, status: 'cooldown', cooldownUntil: slot.cooldownUntil || now + COOLDOWN_DURATION_MS };
  }
  return slot;
}

export function loadRoutingMode(): RoutingMode {
  try {
    const val = localStorage.getItem(ROUTING_MODE_STORAGE_KEY);
    return val === 'round_robin' ? 'round_robin' : 'priority';
  } catch {
    return 'priority';
  }
}

export function loadApiKeysFromStorage(): ApiKeySlot[] {
  try {
    const rawV2 = localStorage.getItem(API_KEYS_STORAGE_KEY);
    if (rawV2) {
      const parsed = JSON.parse(rawV2) as Partial<ApiKeySlot>[];
      if (Array.isArray(parsed) && parsed.length > 0) {
        return INITIAL_API_KEYS.map((base, idx) => {
          const hit = parsed.find((p) => p.slot === base.slot || p.id === base.id) || parsed[idx];
          if (!hit) return base;
          const provider: AiProviderId =
            hit.provider && hit.provider in AI_PROVIDER_PRESETS
              ? hit.provider
              : base.provider;
          const preset = AI_PROVIDER_PRESETS[provider];
          const key = (hit.key || '').trim();
          const enabled = typeof hit.enabled === 'boolean' ? hit.enabled : true;
          let status: KeyStatus = hit.status || (key ? 'active' : 'empty');
          if (!enabled) status = 'disabled';
          else if (!key) status = 'empty';
          else if (status === 'disabled' || status === 'empty') status = 'active';
          return normalizeSlotCooldown({
            slot: base.slot,
            id: base.id,
            provider,
            name: hit.name || preset.name,
            url: preset.url,
            quota: preset.quota,
            key,
            priority: typeof hit.priority === 'number' && hit.priority >= 1 && hit.priority <= 7 ? hit.priority : base.priority,
            enabled,
            status,
            savedAt: hit.savedAt || '',
            customUrl: hit.customUrl || preset.defaultEndpoint || '',
            model: hit.model || preset.defaultModel,
            cooldownUntil: hit.cooldownUntil,
          });
        });
      }
    }

    // Migrate v1 if present
    const rawV1 = localStorage.getItem(LEGACY_API_KEYS_STORAGE_KEY);
    if (rawV1) {
      const v1Map = JSON.parse(rawV1) as Record<string, { key?: string; status?: string; savedAt?: string }>;
      return INITIAL_API_KEYS.map((base) => {
        const legacyKey = LEGACY_ID_MAP[base.slot];
        const hit = v1Map[base.id] || (legacyKey ? v1Map[legacyKey] : undefined);
        if (!hit?.key) return base;
        const st: KeyStatus = hit.status === 'error' ? 'error' : hit.status === 'expired' ? 'cooldown' : 'active';
        return {
          ...base,
          key: hit.key.trim(),
          status: st,
          savedAt: hit.savedAt || '',
          cooldownUntil: st === 'cooldown' ? Date.now() + COOLDOWN_DURATION_MS : undefined,
        };
      });
    }
  } catch {
    // ignore storage errors
  }
  return INITIAL_API_KEYS;
}

export function saveApiKeysToStorage(slots: ApiKeySlot[], routingMode: RoutingMode): void {
  try {
    localStorage.setItem(API_KEYS_STORAGE_KEY, JSON.stringify(slots));
    localStorage.setItem(ROUTING_MODE_STORAGE_KEY, routingMode);
  } catch {
    // ignore
  }
  // Sync encrypted config to Android Kotlin Keystore when running inside APK
  sendNativeBridgeAction('saveApiKeysConfig', {
    routingMode,
    slots,
  });
}

export function orderUsableSlots(
  slots: ApiKeySlot[],
  routingMode: RoutingMode,
): { usable: ApiKeySlot[]; normalizedAll: ApiKeySlot[] } {
  const now = Date.now();
  const normalizedAll = slots.map((s) => normalizeSlotCooldown(s, now));
  const candidates = normalizedAll
    .filter((s) => s.enabled && s.key.trim().length > 0 && s.status === 'active')
    .sort((a, b) => a.priority - b.priority || a.slot - b.slot);

  if (routingMode !== 'round_robin' || candidates.length <= 1) {
    return { usable: candidates, normalizedAll };
  }

  let cursor = 0;
  try {
    cursor = Number(localStorage.getItem(RR_CURSOR_STORAGE_KEY) || '0') || 0;
  } catch {
    cursor = 0;
  }
  const offset = cursor % candidates.length;
  const rotated = [...candidates.slice(offset), ...candidates.slice(0, offset)];
  try {
    localStorage.setItem(RR_CURSOR_STORAGE_KEY, String((cursor + 1) % candidates.length));
  } catch {
    // ignore
  }
  return { usable: rotated, normalizedAll };
}

async function callNativeBridgeAiFailover(
  prompt: string,
  slots: ApiKeySlot[],
  routingMode: RoutingMode,
): Promise<{
  handled: boolean;
  ok: boolean;
  reply: string;
  usedSlotNumber?: number;
  usedProviderName?: string;
  slots?: ApiKeySlot[];
  failoverLog?: string;
  allExhausted?: boolean;
  isAuthError?: boolean;
  isNetworkError?: boolean;
  lastHttpCode?: number;
}> {
  const bridge = getViLuongBridge();
  if (bridge) {
    try {
      const p = await bridge.callAiWithFailover({
        prompt,
        routingMode,
        slots,
      });
      return {
        handled: true,
        ok: Boolean(p?.ok),
        reply: String(p?.reply || ''),
        usedSlotNumber: typeof p?.usedSlotNumber === 'number' ? p.usedSlotNumber : undefined,
        usedProviderName: typeof p?.usedProviderName === 'string' ? p.usedProviderName : undefined,
        slots: Array.isArray(p?.slots) ? (p.slots as ApiKeySlot[]) : undefined,
        failoverLog: typeof p?.failoverLog === 'string' ? p.failoverLog : undefined,
        allExhausted: Boolean(p?.allExhausted),
        isAuthError: Boolean(p?.isAuthError),
        isNetworkError: Boolean(p?.isNetworkError),
        lastHttpCode: typeof p?.lastHttpCode === 'number' ? p.lastHttpCode : undefined,
      };
    } catch {
      return { handled: false, ok: false, reply: '', isNetworkError: true };
    }
  }

  return new Promise((resolve) => {
    if (typeof window === 'undefined' || !window.AndroidBridge) {
      resolve({ handled: false, ok: false, reply: '' });
      return;
    }

    const requestId = `ai_req_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    let done = false;

    const finish = (res: {
      handled: boolean;
      ok: boolean;
      reply: string;
      usedSlotNumber?: number;
      usedProviderName?: string;
      slots?: ApiKeySlot[];
      failoverLog?: string;
      allExhausted?: boolean;
      isAuthError?: boolean;
      isNetworkError?: boolean;
      lastHttpCode?: number;
    }) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      window.removeEventListener('nativeEvent', onEv);
      resolve(res);
    };

    const onEv = (ev: Event) => {
      const custom = ev as CustomEvent<{ type?: string; payload?: Record<string, any> }>;
      if (custom.detail?.type !== 'ai_failover_result') return;
      const p = custom.detail.payload || {};
      if (p.requestId && p.requestId !== requestId) return;
      finish({
        handled: true,
        ok: Boolean(p.ok),
        reply: String(p.reply || ''),
        usedSlotNumber: typeof p.usedSlotNumber === 'number' ? p.usedSlotNumber : undefined,
        usedProviderName: typeof p.usedProviderName === 'string' ? p.usedProviderName : undefined,
        slots: Array.isArray(p.slots) ? (p.slots as ApiKeySlot[]) : undefined,
        failoverLog: typeof p.failoverLog === 'string' ? p.failoverLog : undefined,
        allExhausted: Boolean(p.allExhausted),
        isAuthError: Boolean(p.isAuthError),
        isNetworkError: Boolean(p.isNetworkError),
        lastHttpCode: typeof p.lastHttpCode === 'number' ? p.lastHttpCode : undefined,
      });
    };

    const timer = setTimeout(() => {
      finish({ handled: false, ok: false, reply: '' });
    }, 18000);

    window.addEventListener('nativeEvent', onEv);
    sendNativeBridgeAction('callAiWithFailover', {
      requestId,
      prompt,
      routingMode,
      slots,
    });
  });
}

export async function checkSingleApiKey(
  slot: ApiKeySlot,
  isAndroidApk: boolean,
): Promise<{ ok: boolean; status: KeyStatus; message: string }> {
  const cleanKey = slot.key.trim();
  if (!cleanKey) {
    return { ok: false, status: 'empty', message: '❌ Chưa nhập Key, vui lòng dán Key rồi kiểm tra' };
  }

  const bridge = getViLuongBridge();
  if (isAndroidApk && bridge) {
    try {
      const res = await bridge.checkApiKeyStatus({ slot });
      return {
        ok: Boolean(res?.ok),
        status: (res?.status as KeyStatus) || (res?.ok ? 'active' : 'error'),
        message: res?.message || (res?.ok ? '✅ Key dùng được' : '❌ API Key sai / hết hạn'),
      };
    } catch {
      // fall through
    }
  }

  if (isAndroidApk && typeof window !== 'undefined' && window.AndroidBridge) {
    const res = await new Promise<{ ok: boolean; status?: KeyStatus; message?: string } | null>((resolve) => {
      const requestId = `chk_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      let done = false;
      const onEv = (ev: Event) => {
        const custom = ev as CustomEvent<{ type?: string; payload?: Record<string, any> }>;
        if (custom.detail?.type !== 'api_key_check_result') return;
        const p = custom.detail.payload || {};
        if (p.requestId !== requestId) return;
        if (done) return;
        done = true;
        clearTimeout(t);
        window.removeEventListener('nativeEvent', onEv);
        resolve({
          ok: Boolean(p.ok),
          status: p.status as KeyStatus,
          message: String(p.message || ''),
        });
      };
      const t = setTimeout(() => {
        if (done) return;
        done = true;
        window.removeEventListener('nativeEvent', onEv);
        resolve(null);
      }, 9000);
      window.addEventListener('nativeEvent', onEv);
      sendNativeBridgeAction('checkApiKeyStatus', { requestId, slot });
    });
    if (res) {
      return {
        ok: res.ok,
        status: res.status || (res.ok ? 'active' : 'error'),
        message: res.message || (res.ok ? '✅ Key dùng được' : '❌ Key sai / hết hạn'),
      };
    }
  }

  try {
    const res = await fetch('/api/check-key', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        provider: slot.provider,
        apiKey: cleanKey,
        customUrl: slot.customUrl || '',
        model: slot.model || '',
      }),
    });
    const data = (await res.json()) as { ok?: boolean; status?: number; message?: string };
    if (data.ok) {
      return { ok: true, status: 'active', message: '✅ Key dùng được' };
    }
    if (data.status === 429 || data.status === 402) {
      return { ok: false, status: 'cooldown', message: '🟡 Key đang hết hạn mức (429/402) - Cooldown 30p' };
    }
    return { ok: false, status: 'error', message: data.message || '❌ Key sai / hết hạn' };
  } catch {
    return { ok: false, status: 'error', message: '❌ Không kết nối được máy chủ kiểm tra Key' };
  }
}

export interface AiFailoverResult {
  ok: boolean;
  reply: string;
  usedSlot?: ApiKeySlot;
  usedSourceLabel: string;
  updatedSlots: ApiKeySlot[];
  failoverLog: string;
  allExhausted: boolean;
  isAuthError?: boolean;
  isNetworkError?: boolean;
  lastHttpCode?: number;
}

export async function executeAiWithFailover(params: {
  prompt: string;
  slots: ApiKeySlot[];
  routingMode: RoutingMode;
  isAndroidApk: boolean;
}): Promise<AiFailoverResult> {
  const { prompt, slots, routingMode, isAndroidApk } = params;
  const { usable, normalizedAll } = orderUsableSlots(slots, routingMode);

  // If inside native Android APK, prefer Kotlin native HttpURLConnection engine (zero CORS, Keystore encrypted)
  if (
    usable.length > 0 &&
    (isRealCapacitorPluginAvailable() || (isAndroidApk && typeof window !== 'undefined' && Boolean(window.AndroidBridge)))
  ) {
    const nativeRes = await callNativeBridgeAiFailover(prompt, normalizedAll, routingMode);
    if (nativeRes.handled) {
      const mergedSlots = nativeRes.slots || normalizedAll;
      const usedSlot = mergedSlots.find((s) => s.slot === nativeRes.usedSlotNumber);
      return {
        ok: nativeRes.ok,
        reply: nativeRes.reply,
        usedSlot,
        usedSourceLabel: usedSlot ? `${usedSlot.name} (#${usedSlot.slot})` : nativeRes.usedProviderName || 'AI',
        updatedSlots: mergedSlots,
        failoverLog: nativeRes.failoverLog || '',
        allExhausted: Boolean(nativeRes.allExhausted),
        isAuthError: Boolean(nativeRes.isAuthError),
        isNetworkError: Boolean(nativeRes.isNetworkError),
        lastHttpCode: nativeRes.lastHttpCode,
      };
    }
  }

  let working = [...normalizedAll];
  const logs: string[] = [];
  let hasAuthError = false;
  let hasNetworkError = false;
  let lastHttpCode = 0;

  // If user configured keys, try them in order (<1s immediate switch on any failure!)
  for (const candidate of usable) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 12000);
    try {
      const resp = await fetch('/api/ai-proxy', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          provider: candidate.provider,
          apiKey: candidate.key.trim(),
          prompt,
          customUrl: candidate.customUrl || '',
          model: candidate.model || '',
        }),
      });
      clearTimeout(timer);

      if (resp.ok) {
        const data = (await resp.json()) as { reply?: string };
        if (data.reply && data.reply.trim()) {
          if (logs.length > 0) {
            logs.push(`-> Chuyển thành công sang #${candidate.slot} (${candidate.name})`);
          }
          return {
            ok: true,
            reply: data.reply.trim(),
            usedSlot: candidate,
            usedSourceLabel: `${candidate.name} (#${candidate.slot})`,
            updatedSlots: working,
            failoverLog: logs.join(' '),
            allExhausted: false,
            isAuthError: false,
            isNetworkError: false,
            lastHttpCode: resp.status,
          };
        }
      }

      const st = resp.status;
      lastHttpCode = st;
      if (st === 429 || st === 402) {
        const cooldownUntil = Date.now() + COOLDOWN_DURATION_MS;
        working = working.map((s) =>
          s.slot === candidate.slot ? { ...s, status: 'cooldown', cooldownUntil } : s,
        );
        logs.push(`#${candidate.slot} (${candidate.name}) báo ${st} -> Cooldown.`);
      } else if (st === 401 || st === 403 || st === 400) {
        hasAuthError = true;
        working = working.map((s) =>
          s.slot === candidate.slot ? { ...s, status: 'error' } : s,
        );
        logs.push(`#${candidate.slot} (${candidate.name}) lỗi Key (${st}).`);
      } else {
        logs.push(`#${candidate.slot} (${candidate.name}) lỗi mạng/HTTP ${st}.`);
      }
    } catch {
      clearTimeout(timer);
      hasNetworkError = true;
      logs.push(`#${candidate.slot} (${candidate.name}) quá thời gian.`);
    }
  }

  // Fallback to built-in server GEMINI_API_KEY in Web Preview when no user slots are configured
  if (!isAndroidApk && usable.length === 0) {
    try {
      const resp = await fetch('/api/ai-proxy', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ provider: 'gemini', apiKey: '', prompt }),
      });
      lastHttpCode = resp.status;
      if (resp.ok) {
        const data = (await resp.json()) as { reply?: string };
        if (data.reply?.trim()) {
          return {
            ok: true,
            reply: data.reply.trim(),
            usedSourceLabel: 'Gemini Server',
            updatedSlots: working,
            failoverLog: '',
            allExhausted: false,
            isAuthError: false,
            isNetworkError: false,
            lastHttpCode: resp.status,
          };
        }
      } else if (resp.status === 401 || resp.status === 403) {
        hasAuthError = true;
      }
    } catch {
      hasNetworkError = true;
    }
  }

  const anyConfigured = working.some((s) => s.key.trim().length > 0 && s.enabled);
  const exhaustedReply = hasAuthError
    ? 'API Key sai, bấm để đổi Key'
    : hasNetworkError && !anyConfigured
      ? 'Không kết nối được tới máy chủ AI. Kiểm tra mạng rồi thử lại nhé.'
      : anyConfigured
        ? 'Tất cả nguồn API Key hiện đang hết lượt (Cooldown) hoặc bị lỗi. Anh kiểm tra lại kho Key trong Cài đặt hoặc bấm "Đặt lại" nhé!'
        : 'Chưa có API Key hoạt động. Anh hãy vào Tab Cài đặt > Kho Key Miễn Phí để dán ít nhất 1 Key (Gemini, Groq, OpenAI, OpenRouter...) nhé!';

  return {
    ok: false,
    reply: exhaustedReply,
    usedSourceLabel: hasAuthError ? 'Lỗi API Key' : 'Hết nguồn AI',
    updatedSlots: working,
    failoverLog: logs.join(' '),
    allExhausted: anyConfigured,
    isAuthError: hasAuthError,
    isNetworkError: hasNetworkError && !hasAuthError,
    lastHttpCode,
  };
}
