import React, { useCallback, useEffect, useState } from 'react';
import {
  CheckCircle2,
  ExternalLink,
  Globe,
  LogOut,
  RefreshCw,
  ShieldAlert,
  UserCheck,
} from 'lucide-react';
import { GlassTheme } from './types';
import { GlassCard, Icon3D } from './LiquidBubble3D';
import {
  getSavedWebAccountsNative,
  logoutAllWebAccountsNative,
  SavedWebAccountItem,
} from './webSessionBridge';

export function SavedAccountsCard({
  theme,
  isAndroidApk,
  onOpenWebUrl,
}: {
  theme: GlassTheme;
  isAndroidApk: boolean;
  onOpenWebUrl?: (url: string) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const [loading, setLoading] = useState(false);
  const [accounts, setAccounts] = useState<SavedWebAccountItem[]>([]);
  const [activeCount, setActiveCount] = useState(0);
  const [confirmLogout, setConfirmLogout] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);
  const [feedback, setFeedback] = useState('');

  const refreshSavedAccounts = useCallback(async (expandOnResult = false) => {
    setLoading(true);
    try {
      const res = await getSavedWebAccountsNative();
      setAccounts(res.accounts);
      setActiveCount(res.activeCount);
      if (expandOnResult) {
        setExpanded(true);
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refreshSavedAccounts(false);
    const onFocus = () => {
      void refreshSavedAccounts(false);
    };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [refreshSavedAccounts]);

  const handleConfirmLogoutAll = async () => {
    setLoggingOut(true);
    setFeedback('');
    try {
      if (isAndroidApk) {
        await logoutAllWebAccountsNative();
        await refreshSavedAccounts(true);
        setFeedback('Đã đăng xuất tất cả tài khoản và xóa sạch cookie/phiên đăng nhập trong Tab Web.');
      } else {
        setFeedback('Trên bản APK Android thật, nút này sẽ xóa toàn bộ Cookie & phiên đăng nhập WebView.');
      }
    } finally {
      setLoggingOut(false);
      setConfirmLogout(false);
    }
  };

  return (
    <GlassCard theme={theme} className="space-y-3">
      <div className="flex items-start justify-between gap-2">
        <div className="flex items-center gap-3">
          <Icon3D gradient="linear-gradient(135deg, #10b981, #0284c7)">
            <UserCheck className="w-5 h-5" />
          </Icon3D>
          <div>
            <h3 className="font-bold text-sm">Tài Khoản Đã Lưu Trong Tab Web</h3>
            <p className="text-[11px]" style={{ color: theme.textSecondary }}>
              CookieManager lưu vĩnh viễn Google, YouTube, Facebook, Shopee, Lazada, TikTok qua tắt app &amp; khởi động lại
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => void refreshSavedAccounts(true)}
          disabled={loading}
          title="Quét lại cookie tài khoản"
          className="lg-btn-3d rounded-xl p-2 bg-white/15 text-white cursor-pointer shrink-0 disabled:opacity-60"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
        </button>
      </div>

      {/* Summary bar */}
      <div className="rounded-2xl p-2.5 bg-black/25 border border-white/15 flex items-center justify-between gap-2 text-xs">
        <span className="font-bold">Phiên đang lưu trong WebView:</span>
        {isAndroidApk ? (
          <span className="font-extrabold text-emerald-300">
            {activeCount > 0 ? `${activeCount} tài khoản đang đăng nhập` : 'Chưa phát hiện phiên đăng nhập'}
          </span>
        ) : (
          <span className="font-bold text-amber-300">Chế độ Web Preview</span>
        )}
      </div>

      {/* Primary Action Buttons: Tài khoản đã lưu + Đăng xuất tất cả */}
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          onClick={() => {
            if (expanded) {
              setExpanded(false);
            } else {
              void refreshSavedAccounts(true);
            }
          }}
          style={{ background: theme.accentGradient }}
          className="lg-btn-3d rounded-xl px-3.5 py-2 text-xs font-bold text-white inline-flex items-center gap-1.5 cursor-pointer"
        >
          <Globe className="w-3.5 h-3.5" />
          Tài khoản đã lưu ({activeCount})
        </button>

        {!confirmLogout ? (
          <button
            type="button"
            onClick={() => setConfirmLogout(true)}
            className="lg-btn-3d rounded-xl px-3.5 py-2 text-xs font-bold text-white bg-gradient-to-br from-rose-500 to-red-700 inline-flex items-center gap-1.5 cursor-pointer"
          >
            <LogOut className="w-3.5 h-3.5" />
            Đăng xuất tất cả
          </button>
        ) : (
          <div className="w-full rounded-2xl p-2.5 bg-rose-950/70 border border-rose-400/50 space-y-2">
            <div className="text-[11px] font-bold text-rose-100 flex items-center gap-1.5">
              <ShieldAlert className="w-4 h-4 text-rose-300 shrink-0" />
              <span>Xác nhận đăng xuất toàn bộ tài khoản Google, YouTube, Facebook, Shopee, Lazada trong Tab Web?</span>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={loggingOut}
                onClick={() => void handleConfirmLogoutAll()}
                className="lg-btn-3d rounded-xl px-3 py-1.5 text-[11px] font-bold text-white bg-rose-600 cursor-pointer disabled:opacity-60"
              >
                {loggingOut ? 'Đang đăng xuất...' : 'Xác nhận xóa & đăng xuất'}
              </button>
              <button
                type="button"
                disabled={loggingOut}
                onClick={() => setConfirmLogout(false)}
                className="rounded-xl px-3 py-1.5 text-[11px] font-bold bg-white/15 text-white cursor-pointer"
              >
                Hủy
              </button>
            </div>
          </div>
        )}
      </div>

      {feedback && (
        <div className="rounded-xl p-2.5 text-[11px] font-semibold bg-emerald-950/60 border border-emerald-400/35 text-emerald-100">
          {feedback}
        </div>
      )}

      {/* Expanded Live Cookie Account Viewer */}
      {expanded && (
        <div className="space-y-1.5 pt-1 border-t border-white/15">
          {accounts.map((acc) => (
            <div
              key={acc.id}
              className="rounded-xl px-3 py-2 bg-white/10 border border-white/15 flex items-center justify-between gap-2 text-xs"
            >
              <div className="min-w-0">
                <div className="font-bold flex items-center gap-1.5">
                  <span className="truncate">{acc.name}</span>
                  <span className="text-[10px] font-mono opacity-75">({acc.domain})</span>
                </div>
                <div className="text-[10px] mt-0.5">
                  {acc.loggedIn ? (
                    <span className="text-emerald-300 font-bold inline-flex items-center gap-1">
                      <CheckCircle2 className="w-3 h-3" />
                      Đã đăng nhập · Đã lưu {acc.cookieCount} cookie
                    </span>
                  ) : acc.hasAnyCookie ? (
                    <span className="text-sky-200">Đã truy cập ({acc.cookieCount} cookie) · Chưa đăng nhập</span>
                  ) : (
                    <span className="text-slate-300/80">Chưa đăng nhập</span>
                  )}
                </div>
              </div>

              {onOpenWebUrl && (
                <button
                  type="button"
                  onClick={() => onOpenWebUrl(acc.loginUrl)}
                  className="rounded-lg px-2.5 py-1 text-[11px] font-bold bg-white/20 hover:bg-white/30 text-white inline-flex items-center gap-1 shrink-0 cursor-pointer"
                >
                  <ExternalLink className="w-3 h-3" />
                  {acc.loggedIn ? 'Mở Web' : 'Đăng nhập'}
                </button>
              )}
            </div>
          ))}
        </div>
      )}
    </GlassCard>
  );
}
