package com.troly.liquid3d;

import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.SharedPreferences;
import android.graphics.Color;
import android.graphics.Point;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.view.MotionEvent;
import android.view.View;
import android.view.ViewConfiguration;
import android.view.WindowManager;
import android.webkit.WebSettings;
import android.webkit.WebView;

import androidx.activity.EdgeToEdge;
import androidx.activity.OnBackPressedCallback;
import androidx.core.graphics.Insets;
import androidx.core.splashscreen.SplashScreen;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;

import com.getcapacitor.BridgeActivity;

import java.util.HashMap;
import java.util.Map;

public class MainActivity extends BridgeActivity {
    public static volatile boolean isForegroundVisible = false;

    private final Handler swipeHandler = new Handler(Looper.getMainLooper());
    private float swipeDownX = 0f;
    private float swipeDownY = 0f;
    private long swipeDownAtMs = 0L;
    private boolean swipeTracking = false;
    private BroadcastReceiver lockStateReceiver = null;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        try {
            SplashScreen.installSplashScreen(this);
        } catch (Throwable ignored) {
        }
        try {
            EdgeToEdge.enable(this);
        } catch (Throwable ignored) {
        }
        registerPlugin(ViLuongBridgePlugin.class);
        registerPlugin(DefaultAssistantPlugin.class);
        registerPlugin(WebSessionPlugin.class);
        super.onCreate(savedInstanceState);

        try {
            if (this.bridge != null && this.bridge.getWebView() != null) {
                final WebView mainWebView = this.bridge.getWebView();
                WebSettings webSettings = mainWebView.getSettings();
                webSettings.setMediaPlaybackRequiresUserGesture(false);
                webSettings.setJavaScriptEnabled(true);
                webSettings.setDomStorageEnabled(true);
                mainWebView.post(() -> {
                    try {
                        PersistentWebViewManager.configurePersistentWebView(mainWebView, MainActivity.this, true);
                    } catch (Throwable ignored) {
                    }
                });
            }
        } catch (Throwable ignored) {
        }

        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                if (PersistentWebViewManager.handleBackIfVisible()) {
                    return;
                }
                setEnabled(false);
                getOnBackPressedDispatcher().onBackPressed();
                setEnabled(true);
            }
        });

        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O_MR1) {
                setShowWhenLocked(true);
                setTurnScreenOn(true);
            } else {
                @SuppressWarnings("deprecation")
                int flags = WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED
                    | WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON
                    | WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON;
                getWindow().addFlags(flags);
            }
        } catch (Throwable ignored) {
        }

        try {
            WindowCompat.setDecorFitsSystemWindows(getWindow(), false);
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.VANILLA_ICE_CREAM) {
                @SuppressWarnings("deprecation")
                int barColor = Color.parseColor("#082f49");
                getWindow().setStatusBarColor(barColor);
                getWindow().setNavigationBarColor(barColor);
            }
            WindowInsetsControllerCompat controller = WindowCompat.getInsetsController(getWindow(), getWindow().getDecorView());
            if (controller != null) {
                controller.setAppearanceLightStatusBars(false);
                controller.setAppearanceLightNavigationBars(false);
            }
            final View rootView = findViewById(android.R.id.content);
            final View decorView = getWindow().getDecorView();
            if (rootView != null) {
                rootView.setBackgroundColor(Color.parseColor("#082f49"));
                ViewCompat.setOnApplyWindowInsetsListener(rootView, (v, windowInsets) -> {
                    Insets bars = windowInsets.getInsets(
                        WindowInsetsCompat.Type.systemBars() | WindowInsetsCompat.Type.displayCutout()
                    );
                    Insets ime = windowInsets.getInsets(WindowInsetsCompat.Type.ime());

                    int fullDisplayH = getResources().getDisplayMetrics().heightPixels;
                    try {
                        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                            fullDisplayH = getWindowManager().getMaximumWindowMetrics().getBounds().height();
                        } else {
                            Point realSize = new Point();
                            @SuppressWarnings("deprecation")
                            android.view.Display disp = getWindowManager().getDefaultDisplay();
                            if (disp != null) {
                                disp.getRealSize(realSize);
                                if (realSize.y > 0) fullDisplayH = realSize.y;
                            }
                        }
                    } catch (Throwable ignored) {
                    }

                    int alreadyShrunkPx = 0;
                    try {
                        int[] loc = new int[2];
                        decorView.getLocationOnScreen(loc);
                        int decorBottomOnScreen = loc[1] + decorView.getHeight();
                        if (decorView.getHeight() > 0 && fullDisplayH > decorBottomOnScreen) {
                            alreadyShrunkPx = fullDisplayH - decorBottomOnScreen;
                        }
                    } catch (Throwable ignored) {
                    }

                    int remainingImeBottom = Math.max(0, ime.bottom - alreadyShrunkPx);
                    int bottomPad = Math.max(bars.bottom, remainingImeBottom);
                    v.setPadding(bars.left, bars.top, bars.right, bottomPad);
                    return WindowInsetsCompat.CONSUMED;
                });
                ViewCompat.requestApplyInsets(rootView);
            }
        } catch (Throwable ignored) {
        }

        registerLockStateObserver();
        ensureNotificationChannels();
        swipeHandler.postDelayed(() -> {
            if (!isFinishing() && !isDestroyed()) {
                try {
                    AssistantForegroundService.Companion.ensureRunningIfPersistent(MainActivity.this, "main_create");
                } catch (Throwable ignored) {
                }
            }
        }, 700L);
        dispatchLaunchIntent(getIntent());
    }

    private void registerLockStateObserver() {
        if (lockStateReceiver != null) return;
        lockStateReceiver = new BroadcastReceiver() {
            @Override
            public void onReceive(Context context, Intent intent) {
                emitDeviceLockState();
            }
        };
        try {
            IntentFilter filter = new IntentFilter();
            filter.addAction(Intent.ACTION_USER_PRESENT);
            filter.addAction(Intent.ACTION_SCREEN_OFF);
            filter.addAction(Intent.ACTION_SCREEN_ON);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                registerReceiver(lockStateReceiver, filter, Context.RECEIVER_NOT_EXPORTED);
            } else {
                registerReceiver(lockStateReceiver, filter);
            }
        } catch (Exception ignored) {
        }
    }

    private void emitDeviceLockState() {
        try {
            boolean locked = ChineseRomHelper.INSTANCE.isDeviceLocked(this);
            Map<String, Object> payload = new HashMap<>();
            payload.put("isDeviceLocked", locked);
            payload.put("keyguardLocked", locked);
            ViLuongBridgePlugin.dispatchIntentEvent("device_lock_state", payload);
        } catch (Exception ignored) {
        }
    }

    @Override
    public void onPause() {
        isForegroundVisible = false;
        PersistentWebViewManager.onActivityPause();
        super.onPause();
    }

    @Override
    public void onStop() {
        isForegroundVisible = false;
        PersistentWebViewManager.flushCookies();
        super.onStop();
    }

    @Override
    public void onDestroy() {
        isForegroundVisible = false;
        PersistentWebViewManager.onActivityDestroy(this);
        if (lockStateReceiver != null) {
            try {
                unregisterReceiver(lockStateReceiver);
            } catch (Exception ignored) {
            }
            lockStateReceiver = null;
        }
        super.onDestroy();
    }

    @Override
    public boolean dispatchTouchEvent(MotionEvent ev) {
        if (ev != null) {
            int action = ev.getActionMasked();
            if (action == MotionEvent.ACTION_DOWN) {
                swipeDownX = ev.getRawX();
                swipeDownY = ev.getRawY();
                swipeDownAtMs = SystemClock.uptimeMillis();
                swipeTracking = ev.getPointerCount() == 1;
            } else if (action == MotionEvent.ACTION_POINTER_DOWN || action == MotionEvent.ACTION_CANCEL) {
                swipeTracking = false;
            }
        }

        boolean handled = super.dispatchTouchEvent(ev);

        if (ev != null && ev.getActionMasked() == MotionEvent.ACTION_UP && swipeTracking) {
            swipeTracking = false;
            float dx = ev.getRawX() - swipeDownX;
            float dy = ev.getRawY() - swipeDownY;
            long dt = Math.max(1L, SystemClock.uptimeMillis() - swipeDownAtMs);
            float density = getResources().getDisplayMetrics().density;
            int widthPx = getResources().getDisplayMetrics().widthPixels;
            int touchSlop = ViewConfiguration.get(this).getScaledTouchSlop();
            float edgeThreshold = 42f * density;
            boolean startedAtEdge = swipeDownX <= edgeThreshold || swipeDownX >= (widthPx - edgeThreshold);
            boolean crispFling = Math.abs(dx) > (96f * density) && dt < 360L;
            boolean mostlyHorizontal = Math.abs(dx) > Math.max(touchSlop * 2.5f, Math.abs(dy) * 1.85f);

            if (mostlyHorizontal && (startedAtEdge || crispFling)) {
                final String direction = dx < 0f ? "next" : "prev";
                swipeHandler.postDelayed(() -> {
                    Map<String, Object> payload = new HashMap<>();
                    payload.put("direction", direction);
                    ViLuongBridgePlugin.dispatchIntentEvent("swipe_tab", payload);
                }, 90L);
            }
        }
        return handled;
    }

    @Override
    public void onResume() {
        super.onResume();
        isForegroundVisible = true;
        emitDeviceLockState();
        try {
            if (!ChineseRomHelper.INSTANCE.isDeviceLocked(this)) {
                Intent hideBubble = new Intent(this, FloatingBubbleService.class);
                hideBubble.setAction(FloatingBubbleService.ACTION_HIDE);
                hideBubble.putExtra("force", true);
                startService(hideBubble);
            }
        } catch (Throwable ignored) {
        }
        try {
            SharedPreferences prefs = getSharedPreferences(AssistantQuickSettingsTileService.PREFS_NAME, Context.MODE_PRIVATE);
            boolean hotwordEnabled = AssistantForegroundService.Companion.isHotwordEnabledPref(this);
            boolean tileEnabled = prefs.getBoolean(AssistantQuickSettingsTileService.KEY_ASSISTANT_TILE_ENABLED, false);
            if (hotwordEnabled != tileEnabled) {
                AssistantQuickSettingsTileService.Companion.setAssistantEnabled(this, hotwordEnabled);
            }
            boolean tileAdded = prefs.getBoolean(AssistantQuickSettingsTileService.KEY_QS_TILE_ADDED, false);
            Map<String, Object> payload = new HashMap<>();
            payload.put("enabled", hotwordEnabled);
            payload.put("hotwordEnabled", hotwordEnabled);
            payload.put("added", tileAdded);
            ViLuongBridgePlugin.dispatchIntentEvent("qs_tile_sync", payload);
        } catch (Exception ignored) {
        }
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        dispatchLaunchIntent(intent);
    }

    private void dispatchLaunchIntent(Intent intent) {
        if (intent == null) return;
        String action = intent.getAction();
        boolean isFromQsLongPress = "android.service.quicksettings.action.QS_TILE_PREFERENCES".equals(action);
        boolean isAssistAction = Intent.ACTION_ASSIST.equals(action)
            || Intent.ACTION_VOICE_COMMAND.equals(action)
            || intent.getBooleanExtra("assist_launch", false);
        int openTab = intent.getIntExtra("open_tab", (isFromQsLongPress || isAssistAction) ? 3 : -1);
        boolean hotword = intent.getBooleanExtra("hotword_triggered", false);
        boolean startListening = intent.getBooleanExtra("start_listening", false) || isAssistAction;
        boolean handledNatively = intent.getBooleanExtra("handled_natively", false);
        boolean deviceLocked = ChineseRomHelper.INSTANCE.isDeviceLocked(this)
            || intent.getBooleanExtra("device_locked", false);

        if (openTab >= 0 || hotword || startListening || isFromQsLongPress || isAssistAction) {
            Map<String, Object> payload = new HashMap<>();
            payload.put("tab", openTab > 0 ? openTab : 3);
            payload.put("hotword", hotword);
            payload.put("hotword_triggered", hotword);
            payload.put("startListening", startListening);
            payload.put("handledNatively", handledNatively);
            payload.put("assistLaunch", isAssistAction);
            payload.put("deviceLocked", deviceLocked);
            ViLuongBridgePlugin.dispatchIntentEvent("open_tab", payload);
        }
        emitDeviceLockState();
    }

    private void ensureNotificationChannels() {
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
                if (nm == null) return;
                NotificationChannel bgChannel = new NotificationChannel(
                    AssistantForegroundService.CHANNEL_ID,
                    "Trợ Lý Liquid 3D (24/7)",
                    NotificationManager.IMPORTANCE_LOW
                );
                bgChannel.setDescription("Trợ lý đang nghe OK trợ lý và đọc thông báo nền 24/24");
                bgChannel.setShowBadge(false);

                NotificationChannel alertChannel = new NotificationChannel(
                    "troly_alerts_channel",
                    "Thông báo Trợ Lý Liquid 3D",
                    NotificationManager.IMPORTANCE_HIGH
                );
                alertChannel.setDescription("Hiển thị trạng thái trả lời và cảnh báo từ Trợ Lý Liquid 3D");

                nm.createNotificationChannel(bgChannel);
                nm.createNotificationChannel(alertChannel);
            }
        } catch (Exception ignored) {
        }
    }
}
