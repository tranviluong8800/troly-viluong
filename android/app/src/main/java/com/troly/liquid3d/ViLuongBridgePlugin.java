package com.troly.liquid3d;

import android.Manifest;
import android.app.Activity;
import android.app.StatusBarManager;
import android.bluetooth.BluetoothAdapter;
import android.bluetooth.BluetoothManager;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageManager;
import android.content.pm.ResolveInfo;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.drawable.BitmapDrawable;
import android.graphics.drawable.Drawable;
import android.graphics.drawable.Icon;
import android.hardware.camera2.CameraCharacteristics;
import android.hardware.camera2.CameraManager;
import android.media.AudioManager;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.net.Uri;
import android.net.wifi.WifiManager;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.os.VibrationEffect;
import android.os.Vibrator;
import android.os.VibratorManager;
import android.provider.Settings;
import android.text.TextUtils;
import android.util.Base64;

import androidx.core.app.ActivityCompat;
import androidx.core.content.ContextCompat;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.text.Normalizer;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Comparator;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Iterator;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;

@CapacitorPlugin(
    name = "ViLuongBridge",
    permissions = {
        @Permission(strings = { Manifest.permission.RECORD_AUDIO }, alias = ViLuongBridgePlugin.MIC_ALIAS)
    }
)
public class ViLuongBridgePlugin extends Plugin {
    public static final String MIC_ALIAS = "mic";
    private static final String KEY_HAS_REQUESTED_MIC = "has_requested_mic";

    private static ViLuongBridgePlugin activeInstance = null;
    private static Map<String, Object> pendingLaunchPayload = null;
    private ConnectivityManager.NetworkCallback networkCallback = null;

    @Override
    public void load() {
        super.load();
        activeInstance = this;
        try {
            Context ctx = getContext();
            if (ctx != null) {
                AudioCoordinator.INSTANCE.init(ctx);
                AudioCoordinator.INSTANCE.setOnAssistantSpeechFinished(() -> {
                    emitBridgeEvent("tts_done", new HashMap<>());
                    return kotlin.Unit.INSTANCE;
                });
                AssistantForegroundService.Companion.setEventCallback((type, payload) -> {
                    emitBridgeEvent(type, payload);
                    return kotlin.Unit.INSTANCE;
                });
                registerNetworkObserver(ctx);
            }
        } catch (Exception ignored) {
        }
    }

    @Override
    protected void handleOnDestroy() {
        try {
            if (networkCallback != null && getContext() != null) {
                ConnectivityManager cm = (ConnectivityManager) getContext().getSystemService(Context.CONNECTIVITY_SERVICE);
                if (cm != null) {
                    cm.unregisterNetworkCallback(networkCallback);
                }
            }
        } catch (Exception ignored) {
        }
        networkCallback = null;
        if (activeInstance == this) {
            activeInstance = null;
        }
        super.handleOnDestroy();
    }

    public static void dispatchIntentEvent(String type, Map<String, Object> payload) {
        if ("open_tab".equals(type) && payload != null) {
            pendingLaunchPayload = new HashMap<>(payload);
        }
        if (activeInstance != null) {
            activeInstance.emitBridgeEvent(type, payload);
        }
    }

    @PluginMethod
    public void consumePendingLaunchIntent(PluginCall call) {
        JSObject ret = new JSObject();
        if (pendingLaunchPayload != null) {
            Map<String, Object> copy = new HashMap<>(pendingLaunchPayload);
            pendingLaunchPayload = null;
            ret.put("hasPending", true);
            for (Map.Entry<String, Object> entry : copy.entrySet()) {
                ret.put(entry.getKey(), entry.getValue());
            }
        } else {
            ret.put("hasPending", false);
        }
        call.resolve(ret);
    }

    private void emitBridgeEvent(String type, Map<String, ?> payload) {
        try {
            JSObject event = new JSObject();
            event.put("type", type);
            JSObject data = new JSObject();
            if (payload != null) {
                for (Map.Entry<String, ?> entry : payload.entrySet()) {
                    data.put(entry.getKey(), entry.getValue());
                }
            }
            event.put("payload", data);
            notifyListeners("nativeEvent", event, true);
        } catch (Exception ignored) {
        }
    }

    private void registerNetworkObserver(Context ctx) {
        try {
            ConnectivityManager cm = (ConnectivityManager) ctx.getSystemService(Context.CONNECTIVITY_SERVICE);
            if (cm == null) return;
            networkCallback = new ConnectivityManager.NetworkCallback() {
                @Override
                public void onAvailable(Network network) {
                    emitBridgeEvent("network_changed", Collections.singletonMap("online", true));
                }

                @Override
                public void onLost(Network network) {
                    emitBridgeEvent("network_changed", Collections.singletonMap("online", isInternetAvailable(ctx)));
                }

                @Override
                public void onCapabilitiesChanged(Network network, NetworkCapabilities caps) {
                    boolean hasNet = caps != null && caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET);
                    emitBridgeEvent("network_changed", Collections.singletonMap("online", hasNet));
                }
            };
            cm.registerDefaultNetworkCallback(networkCallback);
        } catch (Exception ignored) {
        }
    }

    private boolean isInternetAvailable(Context ctx) {
        try {
            ConnectivityManager cm = (ConnectivityManager) ctx.getSystemService(Context.CONNECTIVITY_SERVICE);
            if (cm == null) return true;
            Network nw = cm.getActiveNetwork();
            if (nw == null) return false;
            NetworkCapabilities caps = cm.getNetworkCapabilities(nw);
            return caps != null && (
                caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) ||
                caps.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR) ||
                caps.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET) ||
                caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
            );
        } catch (Exception ignored) {
            return true;
        }
    }

    private JSObject buildMicPermissionResult() {
        Activity activity = getActivity();
        Context ctx = getContext();
        JSObject ret = new JSObject();
        if (ctx == null) {
            ret.put("status", "denied");
            ret.put("granted", false);
            ret.put("shouldShowRationale", false);
            return ret;
        }
        boolean granted = ContextCompat.checkSelfPermission(ctx, Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED;
        SharedPreferences prefs = ctx.getSharedPreferences(NativeTtsEngine.PREFS_NAME, Context.MODE_PRIVATE);
        boolean hasRequested = prefs.getBoolean(KEY_HAS_REQUESTED_MIC, false);
        boolean rationale = activity != null && ActivityCompat.shouldShowRequestPermissionRationale(activity, Manifest.permission.RECORD_AUDIO);

        String status;
        if (granted) {
            status = "granted";
        } else if (hasRequested && !rationale) {
            status = "permanently_denied";
        } else {
            status = "denied";
        }
        ret.put("status", status);
        ret.put("granted", granted);
        ret.put("shouldShowRationale", rationale);
        return ret;
    }

    @PluginMethod
    public void checkMicPermission(PluginCall call) {
        call.resolve(buildMicPermissionResult());
    }

    @PluginMethod
    public void requestMicPermission(PluginCall call) {
        try {
            Context ctx = getContext();
            if (ctx != null && ContextCompat.checkSelfPermission(ctx, Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) {
                call.resolve(buildMicPermissionResult());
                return;
            }
            if (ctx != null) {
                SharedPreferences prefs = ctx.getSharedPreferences(NativeTtsEngine.PREFS_NAME, Context.MODE_PRIVATE);
                prefs.edit().putBoolean(KEY_HAS_REQUESTED_MIC, true).apply();
            }
            if (getPermissionState(MIC_ALIAS) == PermissionState.GRANTED) {
                call.resolve(buildMicPermissionResult());
            } else {
                requestPermissionForAlias(MIC_ALIAS, call, "micPermissionCallback");
            }
        } catch (Exception ex) {
            call.reject("Mic permission request failed: " + ex.getMessage());
        }
    }

    @PermissionCallback
    private void micPermissionCallback(PluginCall call) {
        JSObject result = buildMicPermissionResult();
        emitBridgeEvent("mic_permission_changed", Collections.singletonMap("status", result.getString("status")));
        call.resolve(result);
    }

    @PluginMethod
    public void openAppSettings(PluginCall call) {
        openAppDetailsSettings(call);
    }

    @PluginMethod
    public void openAppDetailsSettings(PluginCall call) {
        try {
            Context ctx = getContext();
            Intent intent = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:" + ctx.getPackageName()));
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            ctx.startActivity(intent);
            call.resolve(new JSObject().put("ok", true));
        } catch (Exception ex) {
            call.resolve(new JSObject().put("ok", false));
        }
    }

    @PluginMethod
    public void getNetworkStatus(PluginCall call) {
        boolean online = isInternetAvailable(getContext());
        call.resolve(new JSObject().put("online", online));
    }

    @PluginMethod
    public void vibrate(PluginCall call) {
        long durationMs = call.getInt("durationMs", 70);
        try {
            Context ctx = getContext();
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                VibratorManager vm = (VibratorManager) ctx.getSystemService(Context.VIBRATOR_MANAGER_SERVICE);
                if (vm != null) {
                    vm.getDefaultVibrator().vibrate(VibrationEffect.createOneShot(durationMs, VibrationEffect.DEFAULT_AMPLITUDE));
                }
            } else {
                @SuppressWarnings("deprecation")
                Vibrator v = (Vibrator) ctx.getSystemService(Context.VIBRATOR_SERVICE);
                if (v != null) {
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                        v.vibrate(VibrationEffect.createOneShot(durationMs, VibrationEffect.DEFAULT_AMPLITUDE));
                    } else {
                        @SuppressWarnings("deprecation")
                        long dur = durationMs;
                        v.vibrate(dur);
                    }
                }
            }
        } catch (Exception ignored) {
        }
        call.resolve(new JSObject().put("ok", true));
    }

    @PluginMethod
    public void startHotwordService(PluginCall call) {
        try {
            Context ctx = getContext();
            boolean granted = ContextCompat.checkSelfPermission(ctx, Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED;
            if (!granted) {
                AssistantForegroundService.Companion.setHotwordEnabledPref(ctx, false, true);
                AudioCoordinator.INSTANCE.onHotwordServiceDisabled(ctx);
                call.resolve(new JSObject().put("ok", false).put("reason", "mic_denied"));
                return;
            }
            AudioCoordinator.INSTANCE.onHotwordServiceEnabled(ctx);
            AssistantForegroundService.Companion.setHotwordEnabledPref(ctx, true, true);
            Intent svc = new Intent(ctx, AssistantForegroundService.class);
            svc.setAction(AssistantForegroundService.ACTION_START_HOTWORD);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                ctx.startForegroundService(svc);
            } else {
                ctx.startService(svc);
            }
            call.resolve(new JSObject().put("ok", true));
        } catch (Exception ex) {
            call.resolve(new JSObject().put("ok", false).put("error", ex.getMessage()));
        }
    }

    @PluginMethod
    public void stopHotwordService(PluginCall call) {
        try {
            Context ctx = getContext();
            AudioCoordinator.INSTANCE.releaseForegroundCommandMic(ctx, false);
            AudioCoordinator.INSTANCE.onHotwordServiceDisabled(ctx);
            AssistantForegroundService.Companion.setHotwordEnabledPref(ctx, false, true);
            Intent svc = new Intent(ctx, AssistantForegroundService.class);
            svc.setAction(AssistantForegroundService.ACTION_STOP_HOTWORD);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                ctx.startForegroundService(svc);
            } else {
                ctx.startService(svc);
            }
            call.resolve(new JSObject().put("ok", true));
        } catch (Exception ex) {
            call.resolve(new JSObject().put("ok", false).put("error", ex.getMessage()));
        }
    }

    @PluginMethod
    public void pauseHotwordForSpeech(PluginCall call) {
        try {
            Context ctx = getContext();
            if (ctx != null) {
                AudioCoordinator.INSTANCE.acquireForegroundCommandMic(ctx);
                if (Looper.myLooper() != Looper.getMainLooper()) {
                    CountDownLatch latch = new CountDownLatch(1);
                    new Handler(Looper.getMainLooper()).post(() -> {
                        try {
                            AssistantForegroundService.Companion.pauseHotwordForCommandImmediate();
                        } finally {
                            latch.countDown();
                        }
                    });
                    latch.await(160L, TimeUnit.MILLISECONDS);
                } else {
                    AssistantForegroundService.Companion.pauseHotwordForCommandImmediate();
                }
                Intent svc = new Intent(ctx, AssistantForegroundService.class);
                svc.setAction(AssistantForegroundService.ACTION_PAUSE_FOR_SPEECH);
                ctx.startService(svc);
            }
        } catch (Exception ignored) {
        }
        call.resolve(new JSObject().put("ok", true));
    }

    @PluginMethod
    public void resumeHotwordAfterSpeech(PluginCall call) {
        try {
            Context ctx = getContext();
            if (ctx != null) {
                AudioCoordinator.INSTANCE.releaseForegroundCommandMic(ctx, true);
                if (AssistantForegroundService.Companion.isHotwordEnabledPref(ctx)) {
                    Intent svc = new Intent(ctx, AssistantForegroundService.class);
                    svc.setAction(AssistantForegroundService.ACTION_RESUME_AFTER_SPEECH);
                    ctx.startService(svc);
                }
            }
        } catch (Exception ignored) {
        }
        call.resolve(new JSObject().put("ok", true));
    }

    @PluginMethod
    public void setHotword(PluginCall call) {
        String hotword = call.getString("hotword", "OK trợ lý");
        try {
            Context ctx = getContext();
            SharedPreferences prefs = ctx.getSharedPreferences(NativeTtsEngine.PREFS_NAME, Context.MODE_PRIVATE);
            prefs.edit().putString("hotword_phrase", hotword).apply();
            Intent svc = new Intent(ctx, AssistantForegroundService.class);
            svc.setAction(AssistantForegroundService.ACTION_UPDATE_CONFIG);
            ctx.startService(svc);
        } catch (Exception ignored) {
        }
        call.resolve(new JSObject().put("ok", true));
    }

    @PluginMethod
    public void setLockscreenEnabled(PluginCall call) {
        boolean enabled = Boolean.TRUE.equals(call.getBoolean("enabled", true));
        try {
            Context ctx = getContext();
            SharedPreferences prefs = ctx.getSharedPreferences(NativeTtsEngine.PREFS_NAME, Context.MODE_PRIVATE);
            prefs.edit().putBoolean("lockscreen_assistant", enabled).apply();
            Intent svc = new Intent(ctx, AssistantForegroundService.class);
            svc.setAction(AssistantForegroundService.ACTION_UPDATE_CONFIG);
            ctx.startService(svc);
        } catch (Exception ignored) {
        }
        call.resolve(new JSObject().put("ok", true));
    }

    @PluginMethod
    public void speakNative(PluginCall call) {
        String text = call.getString("text", "");
        boolean normalize = Boolean.TRUE.equals(call.getBoolean("normalize", true));
        boolean interrupt = Boolean.TRUE.equals(call.getBoolean("interrupt", true));
        String utteranceId = "";
        try {
            String resId = AudioCoordinator.INSTANCE.speakAssistant(getContext(), text, normalize, interrupt);
            if (resId != null) {
                utteranceId = resId;
            }
        } catch (Exception ignored) {
        }
        call.resolve(new JSObject().put("ok", true).put("utteranceId", utteranceId));
    }

    @PluginMethod
    public void stopSpeaking(PluginCall call) {
        try {
            AudioCoordinator.INSTANCE.stopAssistantSpeech(getContext());
        } catch (Exception ignored) {
        }
        call.resolve(new JSObject().put("ok", true));
    }

    @PluginMethod
    public void setTtsMuted(PluginCall call) {
        boolean muted = Boolean.TRUE.equals(call.getBoolean("muted", false));
        try {
            NativeTtsEngine.INSTANCE.setMuted(getContext(), muted);
        } catch (Exception ignored) {
        }
        call.resolve(new JSObject().put("ok", true).put("muted", muted));
    }

    @PluginMethod
    public void updateTtsSettings(PluginCall call) {
        Double vol = call.getDouble("volume", 0.9);
        Double rate = call.getDouble("rate", 1.0);
        Double pitch = call.getDouble("pitch", 1.0);
        try {
            NativeTtsEngine.INSTANCE.updateSettings(
                getContext(),
                vol != null ? vol.floatValue() : 0.9f,
                rate != null ? rate.floatValue() : 1.0f,
                pitch != null ? pitch.floatValue() : 1.0f
            );
        } catch (Exception ignored) {
        }
        call.resolve(new JSObject().put("ok", true));
    }

    @PluginMethod
    public void startBackgroundService(PluginCall call) {
        try {
            Context ctx = getContext();
            AssistantForegroundService.Companion.setPersistentBackgroundEnabled(ctx, true);
            Intent svc = new Intent(ctx, AssistantForegroundService.class);
            svc.setAction(AssistantForegroundService.ACTION_RESTORE_PERSISTENT_STATE);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                ctx.startForegroundService(svc);
            } else {
                ctx.startService(svc);
            }
            call.resolve(new JSObject().put("ok", true).put("persistent", true));
        } catch (Exception ex) {
            call.resolve(new JSObject().put("ok", false));
        }
    }

    @PluginMethod
    public void stopBackgroundService(PluginCall call) {
        try {
            Context ctx = getContext();
            AssistantForegroundService.Companion.setPersistentBackgroundEnabled(ctx, false);
            Intent stopIntent = new Intent(ctx, AssistantForegroundService.class);
            stopIntent.setAction(AssistantForegroundService.ACTION_STOP_SERVICE);
            ctx.startService(stopIntent);
            ctx.stopService(new Intent(ctx, AssistantForegroundService.class));
        } catch (Exception ignored) {
        }
        call.resolve(new JSObject().put("ok", true).put("persistent", false));
    }

    private boolean openOverlayPermissionScreen(Context ctx) {
        try {
            Intent intent = new Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION, Uri.parse("package:" + ctx.getPackageName()));
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            ctx.startActivity(intent);
            return true;
        } catch (Exception ignored) {
            return false;
        }
    }

    private void startOverlayServiceWithOverlayCheck(PluginCall call, Intent intent) {
        Context ctx = getContext();
        if (ctx == null) {
            call.resolve(new JSObject().put("ok", false).put("reason", "no_context"));
            return;
        }
        if (!Settings.canDrawOverlays(ctx)) {
            boolean shouldOpenSettings = Boolean.TRUE.equals(call.getBoolean("openSettings", false));
            if (shouldOpenSettings) {
                openOverlayPermissionScreen(ctx);
            }
            emitBridgeEvent("overlay_permission_required", Collections.singletonMap("reason", "missing_overlay_permission"));
            call.resolve(new JSObject().put("ok", false).put("reason", "overlay_permission_required"));
            return;
        }
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                ctx.startForegroundService(intent);
            } else {
                ctx.startService(intent);
            }
            call.resolve(new JSObject().put("ok", true));
        } catch (Exception ex) {
            call.resolve(new JSObject()
                .put("ok", false)
                .put("reason", "start_overlay_service_failed")
                .put("error", ex.getMessage() != null ? ex.getMessage() : "unknown_error"));
        }
    }

    @PluginMethod
    public void showFloatingBubble(PluginCall call) {
        boolean listening = Boolean.TRUE.equals(call.getBoolean("listening", true));
        String state = call.getString("state", listening ? "LISTENING" : "THINKING");
        String statusText = call.getString("statusText", listening ? "Đang nghe..." : "Đang nghĩ...");
        Context ctx = getContext();
        if (ctx == null) {
            call.resolve(new JSObject().put("ok", false).put("reason", "no_context"));
            return;
        }
        if (!AssistantForegroundService.Companion.isBubbleEnabledPref(ctx)) {
            call.resolve(new JSObject().put("ok", false).put("reason", "bubble_disabled"));
            return;
        }
        Intent intent = new Intent(ctx, FloatingBubbleService.class);
        intent.setAction(FloatingBubbleService.ACTION_SHOW);
        intent.putExtra("listening", listening);
        intent.putExtra("state", state);
        intent.putExtra("statusText", statusText);
        startOverlayServiceWithOverlayCheck(call, intent);
    }

    @PluginMethod
    public void hideFloatingBubble(PluginCall call) {
        try {
            Context ctx = getContext();
            if (ctx != null) {
                AssistantForegroundService.Companion.cancelActiveWakeSession(ctx, true);
            }
            call.resolve(new JSObject().put("ok", true));
        } catch (Exception ex) {
            call.resolve(new JSObject().put("ok", false).put("error", ex.getMessage() != null ? ex.getMessage() : "hide_failed"));
        }
    }

    @PluginMethod
    public void setBubbleEnabled(PluginCall call) {
        boolean enabled = Boolean.TRUE.equals(call.getBoolean("enabled", true));
        try {
            Context ctx = getContext();
            if (ctx != null) {
                AssistantForegroundService.Companion.setBubbleEnabledPref(ctx, enabled);
                Intent svc = new Intent(ctx, AssistantForegroundService.class);
                svc.setAction(AssistantForegroundService.ACTION_UPDATE_CONFIG);
                ctx.startService(svc);
            }
            call.resolve(new JSObject().put("ok", true).put("enabled", enabled));
        } catch (Exception ex) {
            call.resolve(new JSObject().put("ok", false));
        }
    }

    @PluginMethod
    public void getBubbleEnabled(PluginCall call) {
        Context ctx = getContext();
        boolean enabled = ctx == null || AssistantForegroundService.Companion.isBubbleEnabledPref(ctx);
        call.resolve(new JSObject().put("enabled", enabled));
    }

    @PluginMethod
    public void drainPendingVoiceTurns(PluginCall call) {
        try {
            Context ctx = getContext();
            SharedPreferences prefs = ctx.getSharedPreferences(NativeTtsEngine.PREFS_NAME, Context.MODE_PRIVATE);
            String raw = prefs.getString(AssistantForegroundService.KEY_PENDING_VOICE_TURNS, "[]");
            prefs.edit().putString(AssistantForegroundService.KEY_PENDING_VOICE_TURNS, "[]").apply();
            JSArray arr = new JSArray(raw != null ? raw : "[]");
            call.resolve(new JSObject().put("items", arr));
        } catch (Exception ex) {
            call.resolve(new JSObject().put("items", new JSArray()));
        }
    }

    @PluginMethod
    public void setBubbleListening(PluginCall call) {
        boolean listening = Boolean.TRUE.equals(call.getBoolean("listening", false));
        Context ctx = getContext();
        if (ctx == null) {
            call.resolve(new JSObject().put("ok", false).put("reason", "no_context"));
            return;
        }
        Intent intent = new Intent(ctx, FloatingBubbleService.class);
        intent.setAction(FloatingBubbleService.ACTION_SET_LISTENING);
        intent.putExtra("listening", listening);
        startOverlayServiceWithOverlayCheck(call, intent);
    }

    @PluginMethod
    public void showMusicIsland(PluginCall call) {
        String title = call.getString("title", "Đang phát nhạc");
        boolean playing = Boolean.TRUE.equals(call.getBoolean("playing", true));
        Context ctx = getContext();
        if (ctx == null) {
            call.resolve(new JSObject().put("ok", false).put("reason", "no_context"));
            return;
        }
        Intent intent = new Intent(ctx, FloatingBubbleService.class);
        intent.setAction(FloatingBubbleService.ACTION_SHOW_MUSIC_ISLAND);
        intent.putExtra("title", title);
        intent.putExtra("playing", playing);
        startOverlayServiceWithOverlayCheck(call, intent);
    }

    @PluginMethod
    public void hideMusicIsland(PluginCall call) {
        try {
            Context ctx = getContext();
            if (ctx != null && Settings.canDrawOverlays(ctx)) {
                Intent intent = new Intent(ctx, FloatingBubbleService.class);
                intent.setAction(FloatingBubbleService.ACTION_HIDE_MUSIC_ISLAND);
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    ctx.startForegroundService(intent);
                } else {
                    ctx.startService(intent);
                }
            } else if (ctx != null) {
                ctx.stopService(new Intent(ctx, FloatingBubbleService.class));
            }
            call.resolve(new JSObject().put("ok", true));
        } catch (Exception ex) {
            call.resolve(new JSObject().put("ok", false).put("error", ex.getMessage() != null ? ex.getMessage() : "hide_island_failed"));
        }
    }

    @PluginMethod
    public void checkNativePermissions(PluginCall call) {
        Context ctx = getContext();
        JSObject ret = new JSObject();
        try {
            ret.put("micGranted", ContextCompat.checkSelfPermission(ctx, Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED);
            ret.put("overlay", Settings.canDrawOverlays(ctx));
            ret.put("notificationListener", isNotificationListenerEnabled(ctx));
            ret.put("batteryIgnored", ChineseRomHelper.INSTANCE.isIgnoringBatteryOptimizations(ctx));
            ret.put("serviceRunning", AssistantForegroundService.Companion.isRunning());
            ret.put("hotwordActive", AssistantForegroundService.Companion.isHotwordActive());
            ret.put("bubbleEnabled", AssistantForegroundService.Companion.isBubbleEnabledPref(ctx));
            ret.put("bubbleVisible", FloatingBubbleService.Companion.isBubbleCurrentlyVisible());
            ret.put("persistentBackgroundEnabled", AssistantForegroundService.Companion.isPersistentBackgroundEnabled(ctx));
            ret.put("oemFamily", ChineseRomHelper.INSTANCE.detectOemFamily());
            ret.put("online", isInternetAvailable(ctx));
        } catch (Exception ignored) {
        }
        call.resolve(ret);
    }

    private boolean isNotificationListenerEnabled(Context ctx) {
        try {
            String flat = Settings.Secure.getString(ctx.getContentResolver(), "enabled_notification_listeners");
            if (!TextUtils.isEmpty(flat)) {
                String[] names = flat.split(":");
                for (String name : names) {
                    ComponentName cn = ComponentName.unflattenFromString(name);
                    if (cn != null && TextUtils.equals(ctx.getPackageName(), cn.getPackageName())) {
                        return true;
                    }
                }
            }
        } catch (Exception ignored) {
        }
        return false;
    }

    @PluginMethod
    public void openOverlaySettings(PluginCall call) {
        try {
            Context ctx = getContext();
            Intent intent = new Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION, Uri.parse("package:" + ctx.getPackageName()));
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            ctx.startActivity(intent);
            call.resolve(new JSObject().put("ok", true));
        } catch (Exception ex) {
            call.resolve(new JSObject().put("ok", false));
        }
    }

    @PluginMethod
    public void openNotificationListenerSettings(PluginCall call) {
        try {
            Intent intent = new Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS);
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(intent);
            call.resolve(new JSObject().put("ok", true));
        } catch (Exception ex) {
            call.resolve(new JSObject().put("ok", false));
        }
    }

    @PluginMethod
    public void openBatteryWhitelist(PluginCall call) {
        try {
            Context ctx = getContext();
            ChineseRomHelper.OemIntentResult res = ChineseRomHelper.INSTANCE.openOemAutoStart(ctx);
            call.resolve(new JSObject()
                .put("ok", res.getOk())
                .put("oem", res.getOemFamily())
                .put("oemFamily", res.getOemFamily())
                .put("openedScreen", res.getOpenedScreen())
                .put("usedFallback", res.getUsedFallback())
                .put("batteryIgnored", ChineseRomHelper.INSTANCE.isIgnoringBatteryOptimizations(ctx)));
        } catch (Exception ex) {
            call.resolve(new JSObject().put("ok", false));
        }
    }

    @PluginMethod
    public void requestIgnoreBattery(PluginCall call) {
        try {
            Context ctx = getContext();
            boolean res = ChineseRomHelper.INSTANCE.requestIgnoreBatteryOptimizations(ctx);
            call.resolve(new JSObject()
                .put("ok", res)
                .put("oemFamily", ChineseRomHelper.INSTANCE.detectOemFamily())
                .put("batteryIgnored", ChineseRomHelper.INSTANCE.isIgnoringBatteryOptimizations(ctx)));
        } catch (Exception ex) {
            call.resolve(new JSObject().put("ok", false));
        }
    }

    @PluginMethod
    public void openOemAutoStartSettings(PluginCall call) {
        try {
            Context ctx = getContext();
            ChineseRomHelper.OemIntentResult res = ChineseRomHelper.INSTANCE.openOemAutoStart(ctx);
            call.resolve(new JSObject()
                .put("ok", res.getOk())
                .put("oemFamily", res.getOemFamily())
                .put("openedScreen", res.getOpenedScreen())
                .put("usedFallback", res.getUsedFallback()));
        } catch (Exception ex) {
            call.resolve(new JSObject().put("ok", false));
        }
    }

    @PluginMethod
    public void openOemBatteryOptimizationSettings(PluginCall call) {
        try {
            Context ctx = getContext();
            ChineseRomHelper.OemIntentResult res = ChineseRomHelper.INSTANCE.openOemBatteryOptimization(ctx);
            call.resolve(new JSObject()
                .put("ok", res.getOk())
                .put("oemFamily", res.getOemFamily())
                .put("openedScreen", res.getOpenedScreen())
                .put("usedFallback", res.getUsedFallback())
                .put("batteryIgnored", ChineseRomHelper.INSTANCE.isIgnoringBatteryOptimizations(ctx)));
        } catch (Exception ex) {
            call.resolve(new JSObject().put("ok", false));
        }
    }

    @PluginMethod
    public void getBackgroundProtectionStatus(PluginCall call) {
        try {
            Context ctx = getContext();
            Map<String, Object> report = ChineseRomHelper.INSTANCE.getBackgroundProtectionReport(ctx);
            JSObject ret = new JSObject();
            for (Map.Entry<String, Object> entry : report.entrySet()) {
                ret.put(entry.getKey(), entry.getValue());
            }
            call.resolve(ret);
        } catch (Exception ex) {
            call.resolve(new JSObject().put("oemFamily", "standard").put("ignoringBatteryOptimizations", false));
        }
    }

    @PluginMethod
    public void openAccessibilitySettings(PluginCall call) {
        try {
            Intent intent = new Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS);
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(intent);
            call.resolve(new JSObject().put("ok", true));
        } catch (Exception ex) {
            call.resolve(new JSObject().put("ok", false));
        }
    }

    @PluginMethod
    public void openSystemSetting(PluginCall call) {
        String target = call.getString("target", "").toLowerCase();
        String action = Settings.ACTION_SETTINGS;
        if (target.contains("wifi")) action = Settings.ACTION_WIFI_SETTINGS;
        else if (target.contains("bluetooth")) action = Settings.ACTION_BLUETOOTH_SETTINGS;
        else if (target.contains("vị trí") || target.contains("gps") || target.contains("location")) action = Settings.ACTION_LOCATION_SOURCE_SETTINGS;
        else if (target.contains("màn hình") || target.contains("display")) action = Settings.ACTION_DISPLAY_SETTINGS;
        else if (target.contains("âm thanh") || target.contains("sound")) action = Settings.ACTION_SOUND_SETTINGS;
        else if (target.contains("pin") || target.contains("battery")) action = Settings.ACTION_BATTERY_SAVER_SETTINGS;
        try {
            Intent intent = new Intent(action);
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(intent);
            call.resolve(new JSObject().put("ok", true));
        } catch (Exception ex) {
            call.resolve(new JSObject().put("ok", false));
        }
    }

    @PluginMethod
    public void openExternalUrl(PluginCall call) {
        String url = call.getString("url", "https://www.youtube.com");
        try {
            Intent intent = new Intent(Intent.ACTION_VIEW, Uri.parse(url));
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(intent);
            call.resolve(new JSObject().put("ok", true));
        } catch (Exception ex) {
            call.resolve(new JSObject().put("ok", false));
        }
    }

    @PluginMethod
    public void setSystemVolume(PluginCall call) {
        int percent = call.getInt("percent", 60);
        try {
            AudioManager am = (AudioManager) getContext().getSystemService(Context.AUDIO_SERVICE);
            if (am != null) {
                int max = am.getStreamMaxVolume(AudioManager.STREAM_MUSIC);
                int target = Math.max(0, Math.min(max, (int) Math.round((max * percent) / 100.0)));
                am.setStreamVolume(AudioManager.STREAM_MUSIC, target, AudioManager.FLAG_SHOW_UI);
            }
        } catch (Exception ignored) {
        }
        call.resolve(new JSObject().put("ok", true));
    }

    @PluginMethod
    public void controlWifi(PluginCall call) {
        boolean enable = Boolean.TRUE.equals(call.getBoolean("enable", true));
        try {
            Context ctx = getContext();
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                Intent panel = new Intent(Settings.Panel.ACTION_WIFI);
                panel.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                ctx.startActivity(panel);
                call.resolve(new JSObject().put("result", "panel_opened"));
            } else {
                @SuppressWarnings("deprecation")
                WifiManager wm = (WifiManager) ctx.getApplicationContext().getSystemService(Context.WIFI_SERVICE);
                if (wm != null) {
                    @SuppressWarnings("deprecation")
                    boolean ok = wm.setWifiEnabled(enable);
                    call.resolve(new JSObject().put("result", ok ? "toggled" : "failed"));
                } else {
                    call.resolve(new JSObject().put("result", "unavailable"));
                }
            }
        } catch (Exception ex) {
            call.resolve(new JSObject().put("result", "error"));
        }
    }

    @PluginMethod
    public void controlBluetooth(PluginCall call) {
        boolean enable = Boolean.TRUE.equals(call.getBoolean("enable", true));
        try {
            Context ctx = getContext();
            BluetoothManager bm = (BluetoothManager) ctx.getSystemService(Context.BLUETOOTH_SERVICE);
            BluetoothAdapter adapter = bm != null ? bm.getAdapter() : null;
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU && adapter != null) {
                @SuppressWarnings("deprecation")
                boolean ok = enable ? adapter.enable() : adapter.disable();
                call.resolve(new JSObject().put("result", ok ? "toggled" : "settings_opened"));
            } else {
                Intent intent = new Intent(Settings.ACTION_BLUETOOTH_SETTINGS);
                intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                ctx.startActivity(intent);
                call.resolve(new JSObject().put("result", "settings_opened"));
            }
        } catch (Exception ex) {
            call.resolve(new JSObject().put("result", "settings_opened"));
        }
    }

    @PluginMethod
    public void setFlashlight(PluginCall call) {
        boolean enable = Boolean.TRUE.equals(call.getBoolean("enable", true));
        boolean success = false;
        String message = "";
        try {
            Context ctx = getContext();
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M && ctx != null) {
                CameraManager cm = (CameraManager) ctx.getSystemService(Context.CAMERA_SERVICE);
                if (cm != null) {
                    for (String id : cm.getCameraIdList()) {
                        CameraCharacteristics chars = cm.getCameraCharacteristics(id);
                        Boolean hasFlash = chars.get(CameraCharacteristics.FLASH_INFO_AVAILABLE);
                        if (Boolean.TRUE.equals(hasFlash)) {
                            cm.setTorchMode(id, enable);
                            success = true;
                            break;
                        }
                    }
                }
            }
        } catch (Exception ex) {
            message = ex.getMessage() != null ? ex.getMessage() : "flashlight_error";
        }
        call.resolve(new JSObject().put("ok", success).put("enabled", enable).put("message", message));
    }

    @PluginMethod
    public void openGoogleMapsNavigation(PluginCall call) {
        String destination = call.getString("destination", "").trim();
        if (destination.isEmpty()) {
            call.resolve(new JSObject().put("ok", false).put("reason", "empty_destination"));
            return;
        }
        Context ctx = getContext();
        if (ctx == null) {
            call.resolve(new JSObject().put("ok", false));
            return;
        }
        String encoded = Uri.encode(destination);
        try {
            Intent navIntent = new Intent(Intent.ACTION_VIEW, Uri.parse("google.navigation:q=" + encoded));
            navIntent.setPackage("com.google.android.apps.maps");
            navIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            ctx.startActivity(navIntent);
            call.resolve(new JSObject().put("ok", true).put("mode", "turn_by_turn"));
            return;
        } catch (Exception ignored) {
        }
        try {
            Intent geoIntent = new Intent(Intent.ACTION_VIEW, Uri.parse("geo:0,0?q=" + encoded));
            geoIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            ctx.startActivity(geoIntent);
            call.resolve(new JSObject().put("ok", true).put("mode", "geo"));
            return;
        } catch (Exception ignored) {
        }
        try {
            Intent webIntent = new Intent(Intent.ACTION_VIEW, Uri.parse("https://www.google.com/maps/dir/?api=1&destination=" + encoded));
            webIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            ctx.startActivity(webIntent);
            call.resolve(new JSObject().put("ok", true).put("mode", "web"));
        } catch (Exception ex) {
            call.resolve(new JSObject().put("ok", false));
        }
    }

    @PluginMethod
    public void saveNotificationSettings(PluginCall call) {
        try {
            Context ctx = getContext();
            SharedPreferences prefs = ctx.getSharedPreferences(NativeTtsEngine.PREFS_NAME, Context.MODE_PRIVATE);
            boolean enabled = Boolean.TRUE.equals(call.getBoolean("enabled", true));
            boolean silenceDnd = Boolean.TRUE.equals(call.getBoolean("silenceDnd", true));
            boolean read24h = Boolean.TRUE.equals(call.getBoolean("read24h", true));
            JSArray pkgsArr = call.getArray("selectedPkgs");
            JSArray hoursArr = call.getArray("selectedHours");
            SharedPreferences.Editor ed = prefs.edit()
                .putBoolean("notif_reader_enabled", enabled)
                .putBoolean("notif_silence_dnd", silenceDnd)
                .putBoolean("notif_24h", read24h);
            if (pkgsArr != null) {
                ed.putString("notif_selected_pkgs", pkgsArr.toString());
            }
            if (hoursArr != null) {
                ed.putString("notif_selected_hours", hoursArr.toString());
            }
            ed.apply();
            call.resolve(new JSObject().put("ok", true));
        } catch (Exception ex) {
            call.resolve(new JSObject().put("ok", false));
        }
    }

    @PluginMethod
    public void getPendingNotificationHistory(PluginCall call) {
        try {
            Context ctx = getContext();
            SharedPreferences prefs = ctx.getSharedPreferences(NativeTtsEngine.PREFS_NAME, Context.MODE_PRIVATE);
            String raw = prefs.getString("pending_notif_history", "[]");
            prefs.edit().putString("pending_notif_history", "[]").apply();
            JSArray arr = new JSArray(raw != null ? raw : "[]");
            call.resolve(new JSObject().put("items", arr));
        } catch (Exception ex) {
            call.resolve(new JSObject().put("items", new JSArray()));
        }
    }

    private String normalizeForAppMatch(String raw) {
        if (raw == null) return "";
        String nfd = Normalizer.normalize(raw.toLowerCase().trim(), Normalizer.Form.NFD);
        return nfd.replaceAll("\\p{InCombiningDiacriticalMarks}+", "")
            .replace("đ", "d")
            .replaceAll("\\s+", " ")
            .trim();
    }

    private String resolveKnownAppPackage(String normalizedQuery) {
        if (normalizedQuery.contains("zalo") && !normalizedQuery.contains("zalopay")) return "com.zing.zalo";
        if (normalizedQuery.contains("zalopay") || normalizedQuery.contains("zalo pay")) return "vn.com.vng.zalopay";
        if (normalizedQuery.contains("messenger")) return "com.facebook.orca";
        if (normalizedQuery.equals("fb") || normalizedQuery.contains("facebook")) return "com.facebook.katana";
        if (normalizedQuery.contains("vneid") || normalizedQuery.contains("dinh danh")) return "com.vnid";
        if (normalizedQuery.contains("youtube")) return "com.google.android.youtube";
        if (normalizedQuery.contains("tiktok")) return "com.ss.android.ugc.trill";
        if (normalizedQuery.contains("telegram")) return "org.telegram.messenger";
        if (normalizedQuery.contains("chrome")) return "com.android.chrome";
        if (normalizedQuery.contains("momo")) return "com.mservice.momotransfer";
        if (normalizedQuery.contains("vcb") || normalizedQuery.contains("vietcombank")) return "com.VCB";
        if (normalizedQuery.contains("shopee")) return "com.shopee.vn";
        if (normalizedQuery.contains("lazada")) return "com.lazada.android";
        if (normalizedQuery.contains("grab")) return "com.grabtaxi.passenger";
        if (normalizedQuery.contains("cai dat") || normalizedQuery.contains("settings")) return "com.android.settings";
        if (normalizedQuery.contains("google map") || normalizedQuery.contains("ban do")) return "com.google.android.apps.maps";
        return null;
    }

    @PluginMethod
    public void launchAppByName(PluginCall call) {
        String rawQuery = call.getString("name", "").trim();
        String normQuery = normalizeForAppMatch(rawQuery);
        boolean launched = false;
        String matchedName = rawQuery;
        String matchedPkg = "";
        try {
            Context ctx = getContext();
            PackageManager pm = ctx.getPackageManager();

            // 1. Direct alias resolution first (Zalo, Facebook, Messenger, VNeID, etc.)
            String knownPkg = resolveKnownAppPackage(normQuery);
            if (knownPkg != null) {
                Intent direct = pm.getLaunchIntentForPackage(knownPkg);
                if (direct != null) {
                    direct.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                    ctx.startActivity(direct);
                    launched = true;
                    matchedPkg = knownPkg;
                    try {
                        ApplicationInfo appInfo = Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU
                            ? pm.getApplicationInfo(knownPkg, PackageManager.ApplicationInfoFlags.of(0))
                            : pm.getApplicationInfo(knownPkg, 0);
                        matchedName = pm.getApplicationLabel(appInfo).toString();
                    } catch (Exception ignored) {
                    }
                }
            }

            // 2. Fallback scan of all installed launcher apps with diacritic-insensitive matching
            if (!launched && !normQuery.isEmpty()) {
                Intent intent = new Intent(Intent.ACTION_MAIN);
                intent.addCategory(Intent.CATEGORY_LAUNCHER);
                List<ResolveInfo> resolveInfos = Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU
                    ? pm.queryIntentActivities(intent, PackageManager.ResolveInfoFlags.of(PackageManager.MATCH_ALL))
                    : pm.queryIntentActivities(intent, PackageManager.MATCH_ALL);
                for (ResolveInfo ri : resolveInfos) {
                    String label = ri.loadLabel(pm).toString();
                    String normLabel = normalizeForAppMatch(label);
                    String pkg = ri.activityInfo.packageName;
                    String normPkg = pkg.toLowerCase();
                    if (normLabel.contains(normQuery) || normQuery.contains(normLabel) || normPkg.contains(normQuery)) {
                        Intent launch = pm.getLaunchIntentForPackage(pkg);
                        if (launch != null) {
                            launch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                            ctx.startActivity(launch);
                            launched = true;
                            matchedName = label;
                            matchedPkg = pkg;
                            break;
                        }
                    }
                }
            }
        } catch (Exception ignored) {
        }
        call.resolve(new JSObject().put("ok", launched).put("appName", matchedName).put("packageName", matchedPkg));
    }

    private boolean isPureSystemPackage(ApplicationInfo ai, String pkg) {
        if (pkg == null) return false;
        String p = pkg.toLowerCase();
        // Play Store / downloaded / social / bank apps must NEVER be categorized as system apps
        if (p.equals("com.vnid") ||
            p.contains("zalo") ||
            p.contains("facebook") ||
            p.contains("whatsapp") ||
            p.contains("telegram") ||
            p.contains("instagram") ||
            p.contains("tiktok") ||
            p.contains("musically") ||
            p.contains("shopee") ||
            p.contains("lazada") ||
            p.contains("grab") ||
            p.contains("momo") ||
            p.equals("com.vcb") ||
            p.contains("vnpay") ||
            p.contains("techcombank") ||
            p.contains("mbmobile") ||
            p.contains("tpb.") ||
            p.contains("chrome") ||
            p.contains("youtube")) {
            return false;
        }
        // Core Android system packages
        if (p.equals("com.android.settings") ||
            p.equals("com.android.mms") ||
            p.equals("com.android.dialer") ||
            p.equals("com.android.phone") ||
            p.equals("com.android.contacts") ||
            p.equals("com.google.android.dialer") ||
            p.equals("com.google.android.apps.messaging")) {
            return true;
        }
        if (ai == null) return false;
        boolean hasSystemFlag = (ai.flags & ApplicationInfo.FLAG_SYSTEM) != 0;
        boolean isUpdatedSystem = (ai.flags & ApplicationInfo.FLAG_UPDATED_SYSTEM_APP) != 0;
        return hasSystemFlag && !isUpdatedSystem;
    }

    @PluginMethod
    public void getInstalledApps(PluginCall call) {
        new Thread(() -> {
            JSArray arr = new JSArray();
            try {
                Context ctx = getContext();
                PackageManager pm = ctx.getPackageManager();
                Intent launcherIntent = new Intent(Intent.ACTION_MAIN);
                launcherIntent.addCategory(Intent.CATEGORY_LAUNCHER);
                List<ResolveInfo> resolved = Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU
                    ? pm.queryIntentActivities(launcherIntent, PackageManager.ResolveInfoFlags.of(PackageManager.MATCH_ALL))
                    : pm.queryIntentActivities(launcherIntent, PackageManager.MATCH_ALL);
                Set<String> seen = new HashSet<>();
                List<JSObject> items = new ArrayList<>();
                for (ResolveInfo ri : resolved) {
                    String pkg = ri.activityInfo.packageName;
                    if (pkg.equals(ctx.getPackageName()) || seen.contains(pkg)) continue;
                    seen.add(pkg);
                    String label = ri.loadLabel(pm).toString();
                    String iconB64 = drawableToBase64(ri.loadIcon(pm));
                    ApplicationInfo ai = ri.activityInfo.applicationInfo;
                    String category = isPureSystemPackage(ai, pkg) ? "system" : "installed";
                    JSObject o = new JSObject();
                    o.put("packageName", pkg);
                    o.put("appName", label);
                    o.put("category", category);
                    o.put("iconBase64", iconB64);
                    items.add(o);
                }
                Collections.sort(items, Comparator.comparing(o -> o.getString("appName", "").toLowerCase()));
                for (JSObject o : items) arr.put(o);
            } catch (Exception ignored) {
            }
            JSObject ret = new JSObject().put("apps", arr);
            Activity act = getActivity();
            if (act != null && !act.isFinishing()) {
                act.runOnUiThread(() -> call.resolve(ret));
            } else {
                call.resolve(ret);
            }
        }).start();
    }

    @PluginMethod
    public void makePhoneCall(PluginCall call) {
        String phone = call.getString("phone", "").trim();
        try {
            Context ctx = getContext();
            Intent callIntent = new Intent(Intent.ACTION_CALL, Uri.parse("tel:" + phone));
            callIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            ctx.startActivity(callIntent);
            call.resolve(new JSObject().put("ok", true));
        } catch (Exception ex) {
            try {
                Context ctx = getContext();
                Intent dialIntent = new Intent(Intent.ACTION_DIAL, Uri.parse("tel:" + phone));
                dialIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                ctx.startActivity(dialIntent);
                call.resolve(new JSObject().put("ok", false));
            } catch (Exception ignored) {
                call.resolve(new JSObject().put("ok", false));
            }
        }
    }

    @PluginMethod
    public void composeSms(PluginCall call) {
        String phone = call.getString("phone", "").trim();
        String body = call.getString("body", "");
        try {
            Context ctx = getContext();
            Intent intent = new Intent(Intent.ACTION_SENDTO, Uri.parse("smsto:" + phone));
            intent.putExtra("sms_body", body);
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            ctx.startActivity(intent);
            call.resolve(new JSObject().put("ok", true));
        } catch (Exception ex) {
            call.resolve(new JSObject().put("ok", false));
        }
    }

    private String drawableToBase64(Drawable drawable) {
        try {
            Bitmap bitmap;
            if (drawable instanceof BitmapDrawable && ((BitmapDrawable) drawable).getBitmap() != null) {
                bitmap = ((BitmapDrawable) drawable).getBitmap();
            } else {
                bitmap = Bitmap.createBitmap(64, 64, Bitmap.Config.ARGB_8888);
                Canvas canvas = new Canvas(bitmap);
                drawable.setBounds(0, 0, canvas.getWidth(), canvas.getHeight());
                drawable.draw(canvas);
            }
            Bitmap scaled = Bitmap.createScaledBitmap(bitmap, 64, 64, true);
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            scaled.compress(Bitmap.CompressFormat.PNG, 85, out);
            return Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP);
        } catch (Exception e) {
            return "";
        }
    }

    @PluginMethod
    public void syncAssistantTile(PluginCall call) {
        boolean enabled = Boolean.TRUE.equals(call.getBoolean("enabled", false));
        try {
            Context ctx = getContext();
            AssistantQuickSettingsTileService.Companion.setAssistantEnabled(ctx, enabled);
            Intent svc = new Intent(ctx, AssistantForegroundService.class);
            svc.setAction(enabled ? AssistantForegroundService.ACTION_ENABLE_FROM_TILE : AssistantForegroundService.ACTION_DISABLE_FROM_TILE);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                ctx.startForegroundService(svc);
            } else {
                ctx.startService(svc);
            }
        } catch (Exception ignored) {
        }
        call.resolve(new JSObject().put("ok", true));
    }

    @PluginMethod
    public void setQuickSettingsTileVisible(PluginCall call) {
        boolean visible = Boolean.TRUE.equals(call.getBoolean("visible", true));
        try {
            Context ctx = getContext();
            SharedPreferences prefs = ctx.getSharedPreferences(AssistantQuickSettingsTileService.PREFS_NAME, Context.MODE_PRIVATE);
            prefs.edit().putBoolean(AssistantQuickSettingsTileService.KEY_QS_TILE_VISIBLE, visible).apply();
            ComponentName cn = new ComponentName(ctx, AssistantQuickSettingsTileService.class);
            ctx.getPackageManager().setComponentEnabledSetting(
                cn,
                visible ? PackageManager.COMPONENT_ENABLED_STATE_ENABLED : PackageManager.COMPONENT_ENABLED_STATE_DISABLED,
                PackageManager.DONT_KILL_APP
            );
            if (visible) {
                AssistantQuickSettingsTileService.Companion.refreshTile(ctx);
            }
        } catch (Exception ignored) {
        }
        call.resolve(new JSObject().put("ok", true));
    }

    @PluginMethod
    public void requestAddQuickSettingsTile(PluginCall call) {
        try {
            Context ctx = getContext();
            SharedPreferences prefs = ctx.getSharedPreferences(AssistantQuickSettingsTileService.PREFS_NAME, Context.MODE_PRIVATE);
            prefs.edit().putBoolean(AssistantQuickSettingsTileService.KEY_QS_TILE_VISIBLE, true).apply();
            ComponentName cn = new ComponentName(ctx, AssistantQuickSettingsTileService.class);
            ctx.getPackageManager().setComponentEnabledSetting(cn, PackageManager.COMPONENT_ENABLED_STATE_ENABLED, PackageManager.DONT_KILL_APP);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                StatusBarManager sbm = ctx.getSystemService(StatusBarManager.class);
                sbm.requestAddTileService(
                    cn,
                    "Trợ Lý Liquid",
                    Icon.createWithResource(ctx, R.drawable.ic_qs_mic_on),
                    ContextCompat.getMainExecutor(ctx),
                    resCode -> {
                        boolean addedNow = resCode == StatusBarManager.TILE_ADD_REQUEST_RESULT_TILE_ADDED ||
                            resCode == StatusBarManager.TILE_ADD_REQUEST_RESULT_TILE_ALREADY_ADDED;
                        if (addedNow) {
                            prefs.edit().putBoolean(AssistantQuickSettingsTileService.KEY_QS_TILE_ADDED, true).apply();
                        }
                        Map<String, Object> payload = new HashMap<>();
                        payload.put("added", addedNow);
                        payload.put("enabled", AssistantQuickSettingsTileService.Companion.isAssistantEnabled(ctx));
                        emitBridgeEvent("qs_tile_status", payload);
                    }
                );
                call.resolve(new JSObject().put("status", "prompted"));
                return;
            }
        } catch (Exception ignored) {
        }
        call.resolve(new JSObject().put("status", "manual"));
    }

    @PluginMethod
    public void getQuickSettingsTileStatus(PluginCall call) {
        Context ctx = getContext();
        SharedPreferences prefs = ctx.getSharedPreferences(AssistantQuickSettingsTileService.PREFS_NAME, Context.MODE_PRIVATE);
        boolean hotwordEnabled = AssistantForegroundService.Companion.isHotwordEnabledPref(ctx);
        JSObject ret = new JSObject();
        ret.put("visible", prefs.getBoolean(AssistantQuickSettingsTileService.KEY_QS_TILE_VISIBLE, true));
        ret.put("added", prefs.getBoolean(AssistantQuickSettingsTileService.KEY_QS_TILE_ADDED, false));
        ret.put("enabled", hotwordEnabled);
        ret.put("hotwordEnabled", hotwordEnabled);
        call.resolve(ret);
    }

    @PluginMethod
    public void saveApiKeysConfig(PluginCall call) {
        try {
            List<Map<String, Object>> slots = jsonArrayToJavaList(call.getArray("slots"));
            String routingMode = call.getString("routingMode", "priority");
            ApiKeyManager.INSTANCE.saveConfig(getContext(), slots, routingMode);
            call.resolve(new JSObject().put("ok", true));
        } catch (Exception ex) {
            call.resolve(new JSObject().put("ok", false));
        }
    }

    @PluginMethod
    public void resetApiKeyStatuses(PluginCall call) {
        try {
            List<Map<String, Object>> updated = ApiKeyManager.INSTANCE.resetAllStatuses(getContext());
            call.resolve(new JSObject().put("slots", javaListToJsonArray(updated)));
        } catch (Exception ex) {
            call.resolve(new JSObject().put("slots", new JSArray()));
        }
    }

    @PluginMethod
    public void checkApiKeyStatus(PluginCall call) {
        JSObject slotObj = call.getObject("slot", new JSObject());
        Map<String, Object> slotMap = jsonObjectToJavaMap(slotObj);
        new Thread(() -> {
            Map<String, Object> res = ApiKeyManager.INSTANCE.checkSingleKey(slotMap);
            JSObject out = javaMapToJsonObject(res);
            Activity act = getActivity();
            if (act != null && !act.isFinishing()) {
                act.runOnUiThread(() -> call.resolve(out));
            } else {
                call.resolve(out);
            }
        }).start();
    }

    @PluginMethod
    public void callAiWithFailover(PluginCall call) {
        String prompt = call.getString("prompt", "");
        JSArray slotsArr = call.getArray("slots");
        List<Map<String, Object>> slots = slotsArr != null ? jsonArrayToJavaList(slotsArr) : null;
        String routingMode = call.getString("routingMode");
        new Thread(() -> {
            Map<String, Object> res = ApiKeyManager.INSTANCE.callAiWithFailover(getContext(), prompt, slots, routingMode);
            JSObject out = javaMapToJsonObject(res);
            Activity act = getActivity();
            if (act != null && !act.isFinishing()) {
                act.runOnUiThread(() -> call.resolve(out));
            } else {
                call.resolve(out);
            }
        }).start();
    }

    private List<Map<String, Object>> jsonArrayToJavaList(JSONArray arr) {
        List<Map<String, Object>> list = new ArrayList<>();
        if (arr == null) return list;
        for (int i = 0; i < arr.length(); i++) {
            JSONObject obj = arr.optJSONObject(i);
            if (obj != null) {
                list.add(jsonObjectToJavaMap(obj));
            }
        }
        return list;
    }

    private Map<String, Object> jsonObjectToJavaMap(JSONObject obj) {
        Map<String, Object> map = new HashMap<>();
        if (obj == null) return map;
        Iterator<String> keys = obj.keys();
        while (keys.hasNext()) {
            String key = keys.next();
            Object val = obj.opt(key);
            if (val != null && val != JSONObject.NULL) {
                map.put(key, val);
            }
        }
        return map;
    }

    @SuppressWarnings("unchecked")
    private JSObject javaMapToJsonObject(Map<String, ?> map) {
        JSObject obj = new JSObject();
        if (map == null) return obj;
        for (Map.Entry<String, ?> entry : map.entrySet()) {
            Object val = entry.getValue();
            if (val instanceof List) {
                obj.put(entry.getKey(), javaListToJsonArray((List<Map<String, Object>>) val));
            } else {
                obj.put(entry.getKey(), val);
            }
        }
        return obj;
    }

    private JSArray javaListToJsonArray(List<Map<String, Object>> list) {
        JSArray arr = new JSArray();
        if (list == null) return arr;
        for (Map<String, Object> item : list) {
            arr.put(javaMapToJsonObject(item));
        }
        return arr;
    }
}
