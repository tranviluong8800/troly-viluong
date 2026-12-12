import React from 'react';
import { createRoot } from 'react-dom/client';
import App from './App.tsx';
import './index.css';

interface ErrorBoundaryState {
  hasError: boolean;
  message: string;
}

class AppErrorBoundary extends React.Component<{ children: React.ReactNode }, ErrorBoundaryState> {
  state: ErrorBoundaryState = { hasError: false, message: '' };

  static getDerivedStateFromError(error: unknown): ErrorBoundaryState {
    const msg = error instanceof Error ? error.message : String(error || 'Lỗi khởi tạo giao diện');
    return { hasError: true, message: msg };
  }

  componentDidCatch(error: unknown) {
    console.error('AppErrorBoundary caught error:', error);
  }

  private handleReset = () => {
    try {
      localStorage.removeItem('troly_runtime_snapshot');
    } catch {
      // ignore
    }
    window.location.reload();
  };

  render() {
    if (this.state.hasError) {
      return (
        <div
          style={{ background: 'linear-gradient(160deg, #082f49 0%, #0e7490 55%, #0f172a 100%)' }}
          className="min-h-screen w-full flex flex-col items-center justify-center p-6 text-white text-center"
        >
          <div className="max-w-sm w-full rounded-3xl bg-white/10 border border-white/25 p-5 space-y-3 backdrop-blur-xl shadow-2xl">
            <h1 className="text-base font-extrabold">Trợ Lý Liquid 3D cần khởi động lại</h1>
            <p className="text-xs text-sky-100/90 leading-relaxed">
              Đã phát hiện lỗi tạm thời khi nạp màn hình ({this.state.message}). Bấm nút bên dưới để khôi phục ngay.
            </p>
            <button
              type="button"
              onClick={this.handleReset}
              className="w-full rounded-2xl px-4 py-2.5 text-xs font-extrabold text-white bg-gradient-to-r from-sky-500 to-indigo-600 cursor-pointer"
            >
              Khởi động lại Trợ Lý
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

createRoot(document.getElementById('root')!).render(
  <AppErrorBoundary>
    <App />
  </AppErrorBoundary>,
);
