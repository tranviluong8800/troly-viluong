import React, { useRef, useState } from 'react';
import { Bluetooth, ChevronUp, Flashlight, Mic, MicOff, Plane, Wifi, X } from 'lucide-react';
import { sendNativeBridgeAction } from './speechNormalizer';

export function QuickSettingsOverlay({
  open,
  onClose,
  assistantOn,
  tileVisible,
  onToggleAssistant,
  onLongPressAssistant,
}: {
  open: boolean;
  onClose: () => void;
  assistantOn: boolean;
  tileVisible: boolean;
  onToggleAssistant: (next: boolean) => void;
  onLongPressAssistant: () => void;
}) {
  const [wifiOn, setWifiOn] = useState(true);
  const [btOn, setBtOn] = useState(false);
  const [torchOn, setTorchOn] = useState(false);
  const [airplaneOn, setAirplaneOn] = useState(false);
  const holdTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const longPressFiredRef = useRef(false);

  if (!open) return null;

  const clearHoldTimer = () => {
    if (holdTimerRef.current) {
      clearTimeout(holdTimerRef.current);
      holdTimerRef.current = null;
    }
  };

  const handleTilePointerDown = () => {
    longPressFiredRef.current = false;
    clearHoldTimer();
    holdTimerRef.current = setTimeout(() => {
      longPressFiredRef.current = true;
      onLongPressAssistant();
    }, 550);
  };

  const handleTileClick = () => {
    if (longPressFiredRef.current) {
      longPressFiredRef.current = false;
      return;
    }
    onToggleAssistant(!assistantOn);
  };

  return (
    <div
      onClick={onClose}
      className="absolute inset-0 z-50 bg-slate-950/60 backdrop-blur-sm flex flex-col justify-start animate-fadeIn"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full rounded-b-[30px] bg-slate-900/95 border-b border-white/25 shadow-2xl px-4 pt-3 pb-3.5 text-white space-y-3"
      >
        {/* Status bar */}
        <div className="flex items-center justify-between text-[11px] text-slate-300">
          <div className="flex items-center gap-2 font-bold text-white">
            <span>Quick Settings</span>
            <span className="text-[10px] font-normal text-sky-300">• Kéo từ trên xuống</span>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Đóng Quick Settings"
            className="w-6 h-6 rounded-full bg-white/15 hover:bg-white/25 flex items-center justify-center cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>

        {/* Android Quick Settings 2-column Tiles Grid */}
        <div className="grid grid-cols-2 gap-2">
          {/* Wifi */}
          <button
            type="button"
            onClick={() => {
              const next = !wifiOn;
              setWifiOn(next);
              sendNativeBridgeAction('controlWifi', { enable: next });
            }}
            className={`rounded-2xl px-3 py-2.5 flex items-center gap-2.5 text-left transition-all cursor-pointer border ${
              wifiOn
                ? 'bg-sky-500 border-sky-300/60 text-white shadow-md'
                : 'bg-slate-800/80 border-white/10 text-slate-300'
            }`}
          >
            <Wifi className="w-4 h-4 shrink-0" />
            <div className="min-w-0">
              <div className="text-xs font-bold leading-tight">Wifi</div>
              <div className="text-[10px] opacity-85 truncate">{wifiOn ? 'Đang bật' : 'Đã tắt'}</div>
            </div>
          </button>

          {/* Bluetooth */}
          <button
            type="button"
            onClick={() => {
              const next = !btOn;
              setBtOn(next);
              sendNativeBridgeAction('controlBluetooth', { enable: next });
            }}
            className={`rounded-2xl px-3 py-2.5 flex items-center gap-2.5 text-left transition-all cursor-pointer border ${
              btOn
                ? 'bg-blue-600 border-blue-300/60 text-white shadow-md'
                : 'bg-slate-800/80 border-white/10 text-slate-300'
            }`}
          >
            <Bluetooth className="w-4 h-4 shrink-0" />
            <div className="min-w-0">
              <div className="text-xs font-bold leading-tight">Bluetooth</div>
              <div className="text-[10px] opacity-85 truncate">{btOn ? 'Đang bật' : 'Đã tắt'}</div>
            </div>
          </button>

          {/* Đèn pin */}
          <button
            type="button"
            onClick={() => setTorchOn((v) => !v)}
            className={`rounded-2xl px-3 py-2.5 flex items-center gap-2.5 text-left transition-all cursor-pointer border ${
              torchOn
                ? 'bg-amber-500 border-amber-200/70 text-white shadow-md'
                : 'bg-slate-800/80 border-white/10 text-slate-300'
            }`}
          >
            <Flashlight className="w-4 h-4 shrink-0" />
            <div className="min-w-0">
              <div className="text-xs font-bold leading-tight">Đèn pin</div>
              <div className="text-[10px] opacity-85 truncate">{torchOn ? 'Đang sáng' : 'Đã tắt'}</div>
            </div>
          </button>

          {/* Chế độ máy bay */}
          <button
            type="button"
            onClick={() => setAirplaneOn((v) => !v)}
            className={`rounded-2xl px-3 py-2.5 flex items-center gap-2.5 text-left transition-all cursor-pointer border ${
              airplaneOn
                ? 'bg-orange-600 border-orange-300/60 text-white shadow-md'
                : 'bg-slate-800/80 border-white/10 text-slate-300'
            }`}
          >
            <Plane className="w-4 h-4 shrink-0" />
            <div className="min-w-0">
              <div className="text-xs font-bold leading-tight">Chế độ máy bay</div>
              <div className="text-[10px] opacity-85 truncate">{airplaneOn ? 'Đang bật' : 'Đã tắt'}</div>
            </div>
          </button>

          {/* Trợ Lý Liquid Tile */}
          {tileVisible ? (
            <button
              type="button"
              onPointerDown={handleTilePointerDown}
              onPointerUp={clearHoldTimer}
              onPointerLeave={clearHoldTimer}
              onPointerCancel={clearHoldTimer}
              onContextMenu={(e) => {
                e.preventDefault();
                clearHoldTimer();
                onLongPressAssistant();
              }}
              onClick={handleTileClick}
              style={
                assistantOn
                  ? {
                      background: 'linear-gradient(135deg, #4f46e5 0%, #7c3aed 55%, #2563eb 100%)',
                      boxShadow: '0 6px 20px rgba(99, 102, 241, 0.55)',
                    }
                  : undefined
              }
              className={`col-span-2 rounded-2xl px-3.5 py-3 flex items-center gap-3 text-left transition-all cursor-pointer border select-none ${
                assistantOn
                  ? 'border-indigo-300/80 text-white'
                  : 'bg-slate-800/75 border-white/15 text-slate-300 opacity-85'
              }`}
            >
              <div
                className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 ${
                  assistantOn ? 'bg-white/25 text-white' : 'bg-slate-700/80 text-slate-400'
                }`}
              >
                {assistantOn ? <Mic className="w-5 h-5" /> : <MicOff className="w-5 h-5" />}
              </div>
              <div className="min-w-0 flex-1">
                <div className="text-xs font-extrabold leading-snug">
                  {assistantOn ? 'Trợ Lý: BẬT - Đang nghe OK trợ lý' : 'Trợ Lý: TẮT'}
                </div>
                <div className="text-[10px] opacity-85">
                  Trợ Lý Liquid · {assistantOn ? 'Chạm để tắt ngay' : 'Chạm để bật ngay'}
                </div>
              </div>
            </button>
          ) : (
            <div className="col-span-2 rounded-2xl px-3 py-2 bg-slate-800/60 border border-dashed border-white/20 text-[11px] text-slate-300 text-center">
              ⚪ Tile &ldquo;Trợ Lý Liquid&rdquo; đang ẩn (bật công tắc trong Cài đặt để hiện cạnh Wifi, Bluetooth).
            </div>
          )}
        </div>

        {/* Footer hint & collapse bar */}
        <div className="flex items-center justify-between pt-1 text-[10px] text-slate-300">
          <span>Chạm 1 cái: Bật / Tắt · Giữ lâu: Mở app Trợ Lý</span>
          <button
            type="button"
            onClick={onClose}
            className="inline-flex items-center gap-1 font-bold text-sky-300 hover:text-white cursor-pointer"
          >
            <ChevronUp className="w-3.5 h-3.5" />
            Thu gọn
          </button>
        </div>
      </div>
    </div>
  );
}
