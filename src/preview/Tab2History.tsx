import React, { useMemo, useState } from 'react';
import { History, Search, Trash2, Volume2 } from 'lucide-react';
import { GlassTheme, HistoryEntry, VoicePackItem } from './types';
import { GlassCard, Icon3D } from './LiquidBubble3D';
import { speakBrowserVoice } from './speechNormalizer';

export function Tab2History({
  theme,
  history,
  appVolume,
  activeVoice,
  onDeleteItem,
  onClearAll,
}: {
  theme: GlassTheme;
  history: HistoryEntry[];
  appVolume: number;
  activeVoice: VoicePackItem;
  onDeleteItem: (id: string) => void;
  onClearAll: () => void;
}) {
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState<'all' | HistoryEntry['category']>('all');

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return history.filter((item) => {
      const catOk = category === 'all' || item.category === category;
      const textOk =
        !q ||
        item.title.toLowerCase().includes(q) ||
        item.content.toLowerCase().includes(q) ||
        item.source.toLowerCase().includes(q);
      return catOk && textOk;
    });
  }, [history, query, category]);

  const filters: { id: 'all' | HistoryEntry['category']; label: string }[] = [
    { id: 'all', label: 'Tất cả' },
    { id: 'notification', label: 'Thông báo' },
    { id: 'command', label: 'Lệnh' },
    { id: 'chat', label: 'Trò chuyện' },
  ];

  return (
    <div className="space-y-4 pb-28">
      <GlassCard theme={theme}>
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <Icon3D gradient="linear-gradient(135deg, #818cf8, #4f46e5)">
              <History className="w-5 h-5" />
            </Icon3D>
            <div>
              <h2 className="font-bold text-base">Lịch Sử Hoạt Động</h2>
              <p className="text-xs" style={{ color: theme.textSecondary }}>
                Thông báo đã đọc, lệnh thoại &amp; trò chuyện ({filtered.length})
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClearAll}
            className="lg-btn-3d rounded-xl px-3 py-1.5 text-xs font-bold text-white bg-gradient-to-br from-rose-500 to-red-600 inline-flex items-center gap-1 cursor-pointer"
          >
            <Trash2 className="w-3.5 h-3.5" />
            Xóa hết
          </button>
        </div>

        <div className="mt-3 relative">
          <Search className="w-4 h-4 absolute left-3 top-2.5 opacity-70" />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Tìm trong lịch sử thông báo, lệnh, chat..."
            className="w-full rounded-2xl pl-9 pr-3 py-2 text-xs bg-white/15 border border-white/30 focus:outline-none focus:ring-2 focus:ring-sky-300"
          />
        </div>

        <div className="mt-3 flex flex-wrap gap-1.5">
          {filters.map((f) => (
            <button
              key={f.id}
              type="button"
              onClick={() => setCategory(f.id)}
              style={{
                background:
                  category === f.id
                    ? theme.accentGradient
                    : 'linear-gradient(135deg, rgba(148,163,184,0.35), rgba(71,85,105,0.45))',
              }}
              className="lg-btn-3d rounded-xl px-3 py-1.5 text-xs font-semibold text-white cursor-pointer"
            >
              {f.label}
            </button>
          ))}
        </div>
      </GlassCard>

      {filtered.length === 0 ? (
        <GlassCard theme={theme} className="text-center py-8">
          <p className="text-sm font-semibold">Không có mục lịch sử nào</p>
          <p className="text-xs mt-1" style={{ color: theme.textSecondary }}>
            Thử ra lệnh ở Tab 3 hoặc bấm Đọc thông báo ở Tab 1 để ghi nhận tự động.
          </p>
        </GlassCard>
      ) : (
        <div className="space-y-2.5">
          {filtered.map((item) => (
            <GlassCard key={item.id} theme={theme} className="p-3.5">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0 space-y-1">
                  <div className="text-sm font-bold">{item.title}</div>
                  <p className="text-xs leading-relaxed opacity-95">{item.content}</p>
                  <div className="text-[11px]" style={{ color: theme.textSecondary }}>
                    {item.source} · {item.time}
                  </div>
                </div>
                <div className="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    aria-label="Nghe lại"
                    onClick={() =>
                      speakBrowserVoice(item.content, {
                        volume: appVolume,
                        rate: activeVoice.rate,
                        pitch: activeVoice.pitch,
                        normalize: false,
                      })
                    }
                    className="p-2 rounded-xl bg-white/15 hover:bg-white/25 transition-colors cursor-pointer"
                  >
                    <Volume2 className="w-4 h-4" />
                  </button>
                  <button
                    type="button"
                    aria-label="Xóa mục"
                    onClick={() => onDeleteItem(item.id)}
                    className="p-2 rounded-xl bg-rose-500/20 hover:bg-rose-500/35 text-rose-200 transition-colors cursor-pointer"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              </div>
            </GlassCard>
          ))}
        </div>
      )}
    </div>
  );
}
