import { registerPlugin } from '@capacitor/core';
import { isRealCapacitorPluginAvailable } from './nativeBridge';

export interface SavedWebAccountItem {
  id: string;
  name: string;
  domain: string;
  loginUrl: string;
  loggedIn: boolean;
  hasAnyCookie: boolean;
  cookieCount: number;
}

export interface SavedWebAccountsResult {
  accounts: SavedWebAccountItem[];
  activeCount: number;
  totalCookies: number;
  isNative: boolean;
}

export interface WebSessionBoundsPayload {
  left: number;
  top: number;
  width: number;
  height: number;
  viewportWidth: number;
  viewportHeight: number;
  visible: boolean;
}

interface WebSessionPluginInterface {
  openUrl(options: { url: string }): Promise<{ ok?: boolean; url?: string }>;
  setBounds(options: WebSessionBoundsPayload): Promise<{ ok?: boolean }>;
  setVisible(options: { visible: boolean }): Promise<{ ok?: boolean }>;
  goBack(): Promise<{ ok?: boolean }>;
  goForward(): Promise<{ ok?: boolean }>;
  reload(): Promise<{ ok?: boolean }>;
  flushCookies(): Promise<{ ok?: boolean }>;
  getSavedAccounts(): Promise<{
    accounts?: SavedWebAccountItem[];
    activeCount?: number;
    totalCookies?: number;
  }>;
  logoutAllAccounts(): Promise<{ ok?: boolean }>;
}

export const WEB_QUICK_LOGIN_SITES: {
  id: string;
  label: string;
  url: string;
  domain: string;
}[] = [
  { id: 'google', label: 'Google', url: 'https://accounts.google.com/ServiceLogin?hl=vi', domain: 'accounts.google.com' },
  {
    id: 'youtube',
    label: 'YouTube',
    url: 'https://accounts.google.com/ServiceLogin?service=youtube&hl=vi&continue=https://m.youtube.com/',
    domain: 'youtube.com',
  },
  { id: 'gmail', label: 'Gmail', url: 'https://mail.google.com/', domain: 'mail.google.com' },
  { id: 'maps', label: 'Google Map', url: 'https://www.google.com/maps', domain: 'maps.google.com' },
  { id: 'facebook', label: 'Facebook', url: 'https://m.facebook.com/login/', domain: 'facebook.com' },
  { id: 'shopee', label: 'Shopee', url: 'https://shopee.vn/buyer/login', domain: 'shopee.vn' },
  { id: 'lazada', label: 'Lazada', url: 'https://member.lazada.vn/user/login', domain: 'lazada.vn' },
  { id: 'tiktok', label: 'TikTok', url: 'https://www.tiktok.com/login', domain: 'tiktok.com' },
];

let cachedPlugin: WebSessionPluginInterface | null = null;

function getWebSessionPlugin(): WebSessionPluginInterface | null {
  if (!isRealCapacitorPluginAvailable()) return null;
  if (!cachedPlugin) {
    try {
      cachedPlugin = registerPlugin<WebSessionPluginInterface>('WebSession');
    } catch {
      cachedPlugin = null;
    }
  }
  return cachedPlugin;
}

export function isNativeWebSessionAvailable(): boolean {
  return Boolean(getWebSessionPlugin());
}

export async function openNativeWebUrl(url: string): Promise<boolean> {
  const plugin = getWebSessionPlugin();
  if (!plugin || !url.trim()) return false;
  try {
    const res = await plugin.openUrl({ url: url.trim() });
    return Boolean(res?.ok);
  } catch {
    return false;
  }
}

export async function setNativeWebBounds(bounds: WebSessionBoundsPayload): Promise<boolean> {
  const plugin = getWebSessionPlugin();
  if (!plugin) return false;
  try {
    const res = await plugin.setBounds(bounds);
    return Boolean(res?.ok);
  } catch {
    return false;
  }
}

export async function setNativeWebVisible(visible: boolean): Promise<boolean> {
  const plugin = getWebSessionPlugin();
  if (!plugin) return false;
  try {
    const res = await plugin.setVisible({ visible });
    return Boolean(res?.ok);
  } catch {
    return false;
  }
}

export async function nativeWebGoBack(): Promise<boolean> {
  const plugin = getWebSessionPlugin();
  if (!plugin) return false;
  try {
    const res = await plugin.goBack();
    return Boolean(res?.ok);
  } catch {
    return false;
  }
}

export async function nativeWebGoForward(): Promise<boolean> {
  const plugin = getWebSessionPlugin();
  if (!plugin) return false;
  try {
    const res = await plugin.goForward();
    return Boolean(res?.ok);
  } catch {
    return false;
  }
}

export async function nativeWebReload(): Promise<boolean> {
  const plugin = getWebSessionPlugin();
  if (!plugin) return false;
  try {
    const res = await plugin.reload();
    return Boolean(res?.ok);
  } catch {
    return false;
  }
}

export async function flushNativeWebCookies(): Promise<boolean> {
  const plugin = getWebSessionPlugin();
  if (!plugin) return false;
  try {
    const res = await plugin.flushCookies();
    return Boolean(res?.ok);
  } catch {
    return false;
  }
}

export async function getSavedWebAccountsNative(): Promise<SavedWebAccountsResult> {
  const plugin = getWebSessionPlugin();
  if (!plugin) {
    return {
      accounts: WEB_QUICK_LOGIN_SITES.map((s) => ({
        id: s.id,
        name: s.label,
        domain: s.domain,
        loginUrl: s.url,
        loggedIn: false,
        hasAnyCookie: false,
        cookieCount: 0,
      })),
      activeCount: 0,
      totalCookies: 0,
      isNative: false,
    };
  }
  try {
    const res = await plugin.getSavedAccounts();
    const accounts = Array.isArray(res?.accounts) ? res.accounts : [];
    return {
      accounts,
      activeCount: typeof res?.activeCount === 'number' ? res.activeCount : accounts.filter((a) => a.loggedIn).length,
      totalCookies: typeof res?.totalCookies === 'number' ? res.totalCookies : 0,
      isNative: true,
    };
  } catch {
    return { accounts: [], activeCount: 0, totalCookies: 0, isNative: true };
  }
}

export async function logoutAllWebAccountsNative(): Promise<boolean> {
  const plugin = getWebSessionPlugin();
  if (!plugin) return false;
  try {
    const res = await plugin.logoutAllAccounts();
    return Boolean(res?.ok);
  } catch {
    return false;
  }
}
