package com.viluong.ai.business;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.Activity;
import android.app.KeyguardManager;
import android.app.role.RoleManager;
import android.bluetooth.BluetoothAdapter;
import android.bluetooth.BluetoothDevice;
import android.bluetooth.BluetoothSocket;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageManager;
import android.content.pm.ResolveInfo;
import android.database.Cursor;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.drawable.BitmapDrawable;
import android.graphics.drawable.Drawable;
import android.location.Location;
import android.location.LocationListener;
import android.location.LocationManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.PowerManager;
import android.provider.ContactsContract;
import android.provider.Settings;
import android.provider.Telephony;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.speech.SpeechRecognizer;
import android.telephony.SmsManager;
import android.util.Base64;

import androidx.activity.result.ActivityResult;
import androidx.core.app.ActivityCompat;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

import java.io.ByteArrayOutputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Comparator;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

@CapacitorPlugin(
    name = "ViLuongBridge",
    permissions = {
        @Permission(
            alias = "location",
            strings = {
                Manifest.permission.ACCESS_FINE_LOCATION,
                Manifest.permission.ACCESS_COARSE_LOCATION
            }
        ),
        @Permission(
            alias = "microphone",
            strings = {
                Manifest.permission.RECORD_AUDIO
            }
        ),
        @Permission(
            alias = "postNotifications",
            strings = {
                "android.permission.POST_NOTIFICATIONS"
            }
        ),
        @Permission(
            alias = "contactsSms",
            strings = {
                Manifest.permission.READ_CONTACTS,
                Manifest.permission.CALL_PHONE,
                Manifest.permission.SEND_SMS
            }
        )
    }
)
public class ViLuongBridgePlugin extends Plugin {
    private static final UUID SPP_UUID = UUID.fromString("00001101-0000-1000-8000-00805F9B34FB");
    private static final ExecutorService BT_PRINT_EXECUTOR = Executors.newSingleThreadExecutor();
    private static volatile ViLuongBridgePlugin activeInstance;
    private static volatile boolean appInForeground = false;
    private static volatile Boolean pendingLockScreenWake = null;
    private static volatile boolean pendingLockScreenWakeDetected = false;
    private static volatile String pendingLockScreenRemainder = null;
    private static volatile String pendingLockScreenTrigger = null;
    private static volatile long pendingVoiceSessionId = 0L;
    private static volatile String pendingVoiceCommand = null;
    private static volatile boolean pendingVoiceLocked = false;
    private static volatile String pendingVoiceTrigger = null;
    private volatile boolean isSpeechActive = false;

    public static void setAppInForeground(boolean foreground) {
        appInForeground = foreground;
    }

    private static ViLuongBridgePlugin getLiveBridgeInstance() {
        ViLuongBridgePlugin inst = activeInstance;
        if (inst == null) return null;
        try {
            if (inst.getBridge() == null || inst.getBridge().getWebView() == null) {
                return null;
            }
            Activity act = inst.getActivity();
            if (act != null && act.isDestroyed()) {
                return null;
            }
            return inst;
        } catch (Throwable ignored) {
            return null;
        }
    }

    public static boolean isWebViewBridgeAlive() {
        return getLiveBridgeInstance() != null;
    }

    public static boolean isAppInForeground() {
        return appInForeground && getLiveBridgeInstance() != null;
    }

    @Override
    public void load() {
        super.load();
        activeInstance = this;
        AiForegroundService.loadConfig(getContext());
        if (pendingVoiceCommand != null && !pendingVoiceCommand.trim().isEmpty()) {
            long sid = pendingVoiceSessionId;
            String cmd = pendingVoiceCommand;
            boolean locked = pendingVoiceLocked;
            String trig = pendingVoiceTrigger;
            pendingVoiceSessionId = 0L;
            pendingVoiceCommand = null;
            pendingVoiceLocked = false;
            pendingVoiceTrigger = null;
            emitNativeVoiceCommand(sid, cmd, locked, trig);
        }
        if (pendingLockScreenWake != null) {
            boolean locked = pendingLockScreenWake;
            boolean wakeDetected = pendingLockScreenWakeDetected;
            String rem = pendingLockScreenRemainder;
            String trig = pendingLockScreenTrigger;
            pendingLockScreenWake = null;
            pendingLockScreenWakeDetected = false;
            pendingLockScreenRemainder = null;
            pendingLockScreenTrigger = null;
            emitLockScreenWakeEvent(locked, wakeDetected, rem, trig);
        }
    }

    @Override
    protected void handleOnDestroy() {
        if (activeInstance == this) {
            activeInstance = null;
            appInForeground = false;
        }
        super.handleOnDestroy();
    }

    public static void emitNotificationEvent(String pkg, String appName, String sender, String message) {
        emitNotificationEvent("", 0, System.currentTimeMillis(), pkg, appName, sender, message, "", false);
    }

    public static void emitNotificationEvent(
        String uniqueKey,
        int notifId,
        long postTime,
        String pkg,
        String appName,
        String sender,
        String message,
        String logLine,
        boolean spokenByNative
    ) {
        ViLuongBridgePlugin inst = getLiveBridgeInstance();
        if (inst != null) {
            try {
                JSObject data = new JSObject();
                data.put("uniqueKey", uniqueKey);
                data.put("notifId", notifId);
                data.put("postTime", postTime);
                data.put("packageName", pkg);
                data.put("appName", appName);
                data.put("sender", sender);
                data.put("message", message);
                data.put("logLine", logLine);
                data.put("spokenByNative", spokenByNative);
                inst.notifyListeners("nativeNotification", data, true);
            } catch (Throwable ignored) {
            }
        }
    }

    public static boolean emitNativeVoiceCommand(
        long sessionId,
        String text,
        boolean isLocked,
        String triggerSource
    ) {
        if (text == null || text.trim().isEmpty()) return false;
        String clean = text.trim();
        String trig = (triggerSource != null && !triggerSource.trim().isEmpty()) ? triggerSource.trim() : "floating_bubble";
        ViLuongBridgePlugin inst = getLiveBridgeInstance();
        if (inst != null) {
            try {
                JSObject data = new JSObject();
                data.put("sessionId", sessionId);
                data.put("text", clean);
                data.put("isLocked", isLocked);
                data.put("trigger", trig);
                inst.notifyListeners("nativeVoiceCommand", data, true);
                return true;
            } catch (Throwable ignored) {
            }
        }
        pendingVoiceSessionId = sessionId;
        pendingVoiceCommand = clean;
        pendingVoiceLocked = isLocked;
        pendingVoiceTrigger = trig;
        return false;
    }

    public static void emitFloatingBubbleState(long sessionId, String state, String text) {
        ViLuongBridgePlugin inst = getLiveBridgeInstance();
        if (inst != null) {
            try {
                JSObject data = new JSObject();
                data.put("sessionId", sessionId);
                data.put("state", state != null ? state : "idle");
                data.put("text", text != null ? text : "");
                inst.notifyListeners("floatingBubbleState", data);
            } catch (Throwable ignored) {
            }
        }
    }

    public static void emitPermissionsMayHaveChanged() {
        ViLuongBridgePlugin inst = getLiveBridgeInstance();
        if (inst != null) {
            try {
                inst.notifyListeners("permissionsMayHaveChanged", new JSObject());
            } catch (Throwable ignored) {
            }
        }
    }

    public static void emitLockScreenWakeEvent(boolean isLocked) {
        emitLockScreenWakeEvent(isLocked, false, null, null);
    }

    public static void emitLockScreenWakeEvent(boolean isLocked, boolean wakeWordDetected, String remainder) {
        emitLockScreenWakeEvent(isLocked, wakeWordDetected, remainder, null);
    }

    public static void emitLockScreenWakeEvent(
        boolean isLocked,
        boolean wakeWordDetected,
        String remainder,
        String triggerSource
    ) {
        ViLuongBridgePlugin inst = getLiveBridgeInstance();
        if (inst != null) {
            pendingLockScreenWake = null;
            pendingLockScreenWakeDetected = false;
            pendingLockScreenRemainder = null;
            pendingLockScreenTrigger = null;
            try {
                JSObject data = new JSObject();
                data.put("isLocked", isLocked);
                data.put("locked", isLocked);
                data.put("wakeWordDetected", wakeWordDetected);
                data.put("remainder", remainder != null ? remainder : "");
                data.put("trigger", triggerSource != null ? triggerSource : "wake_word");
                inst.notifyListeners("lockScreenWake", data, isLocked || wakeWordDetected);
            } catch (Throwable ignored) {
            }
        } else {
            pendingLockScreenWake = (isLocked || wakeWordDetected) ? isLocked : null;
            pendingLockScreenWakeDetected = wakeWordDetected;
            pendingLockScreenRemainder = remainder;
            pendingLockScreenTrigger = triggerSource;
        }
    }

    public static void emitDeviceLockStateChanged(boolean isLocked) {
        ViLuongBridgePlugin inst = getLiveBridgeInstance();
        if (inst != null) {
            try {
                JSObject data = new JSObject();
                data.put("isLocked", isLocked);
                data.put("locked", isLocked);
                inst.notifyListeners("deviceLockState", data, isLocked);
            } catch (Throwable ignored) {
            }
        }
    }

    public static void emitAmbientDbLevel(double db, boolean isLocked) {
        ViLuongBridgePlugin inst = getLiveBridgeInstance();
        if (inst != null) {
            try {
                JSObject data = new JSObject();
                data.put("db", db);
                data.put("isLocked", isLocked);
                inst.notifyListeners("ambientNoiseDb", data);
            } catch (Throwable ignored) {
            }
        }
    }

    @PluginMethod
    public void setMonitoredPackages(PluginCall call) {
        JSArray arr = call.getArray("packages");
        Set<String> pkgs = new HashSet<>();
        if (arr != null) {
            for (int i = 0; i < arr.length(); i++) {
                String p = arr.optString(i, "");
                if (!p.trim().isEmpty()) {
                    pkgs.add(p.trim());
                }
            }
        }
        NotificationReaderService.saveMonitoredPackages(getContext(), pkgs);
        JSObject ret = new JSObject();
        ret.put("ok", true);
        ret.put("count", pkgs.size());
        call.resolve(ret);
    }

    private boolean isNotifListenerEnabledInternal() {
        String flat = Settings.Secure.getString(getContext().getContentResolver(), "enabled_notification_listeners");
        ComponentName cn = new ComponentName(getContext(), NotificationReaderService.class);
        return flat != null && flat.contains(cn.flattenToString());
    }

    private boolean isBatteryIgnoredInternal() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M) return true;
        PowerManager pm = (PowerManager) getContext().getSystemService(Context.POWER_SERVICE);
        return pm != null && pm.isIgnoringBatteryOptimizations(getContext().getPackageName());
    }

    private boolean isOverlayGrantedInternal() {
        return Build.VERSION.SDK_INT < Build.VERSION_CODES.M || Settings.canDrawOverlays(getContext());
    }

    private boolean isLocationGrantedInternal() {
        return getContext().checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED
            || getContext().checkSelfPermission(Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED;
    }

    private boolean isContactsAndSmsGrantedInternal() {
        return getContext().checkSelfPermission(Manifest.permission.READ_CONTACTS) == PackageManager.PERMISSION_GRANTED
            && getContext().checkSelfPermission(Manifest.permission.CALL_PHONE) == PackageManager.PERMISSION_GRANTED
            && getContext().checkSelfPermission(Manifest.permission.SEND_SMS) == PackageManager.PERMISSION_GRANTED;
    }

    private boolean isPostNotificationsGrantedInternal() {
        if (Build.VERSION.SDK_INT < 33) return true;
        return getContext().checkSelfPermission("android.permission.POST_NOTIFICATIONS") == PackageManager.PERMISSION_GRANTED;
    }

    private boolean isLocationPermanentlyDeniedInternal() {
        if (isLocationGrantedInternal()) return false;
        Activity activity = getActivity();
        if (activity == null) return false;
        SharedPreferences prefs = getContext().getSharedPreferences(NotificationReaderService.PREFS_NAME, Context.MODE_PRIVATE);
        boolean askedBefore = prefs.getBoolean("gps_permission_requested", false);
        if (!askedBefore) return false;
        return !ActivityCompat.shouldShowRequestPermissionRationale(activity, Manifest.permission.ACCESS_FINE_LOCATION)
            && !ActivityCompat.shouldShowRequestPermissionRationale(activity, Manifest.permission.ACCESS_COARSE_LOCATION);
    }

    @PluginMethod
    public void getPermissionStatuses(PluginCall call) {
        boolean notifListener = false;
        boolean postNotif = true;
        boolean mic = false;
        boolean battery = false;
        boolean overlay = false;
        boolean gps = false;
        boolean gpsPermanentlyDenied = false;
        boolean contactsSms = false;
        try {
            notifListener = isNotifListenerEnabledInternal();
            postNotif = isPostNotificationsGrantedInternal();
            mic = getContext().checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED;
            battery = isBatteryIgnoredInternal();
            overlay = isOverlayGrantedInternal();
            gps = isLocationGrantedInternal();
            gpsPermanentlyDenied = !gps && isLocationPermanentlyDeniedInternal();
            contactsSms = isContactsAndSmsGrantedInternal();
        } catch (Exception ignored) {
        }

        JSObject ret = new JSObject();
        ret.put("notifications", notifListener && postNotif);
        ret.put("notificationListener", notifListener);
        ret.put("postNotifications", postNotif);
        ret.put("microphone", mic);
        ret.put("background247", battery);
        ret.put("batteryUnrestricted", battery);
        ret.put("lockScreen", overlay);
        ret.put("overlay", overlay);
        ret.put("gps", gps);
        ret.put("gpsPermanentlyDenied", gpsPermanentlyDenied);
        ret.put("installedApps", true);
        ret.put("contactsAndSms", contactsSms);
        call.resolve(ret);
    }

    @PluginMethod
    public void requestPostNotificationsPermission(PluginCall call) {
        if (Build.VERSION.SDK_INT >= 33 && !isPostNotificationsGrantedInternal()) {
            requestPermissionForAlias("postNotifications", call, "postNotificationsPermissionCallback");
            return;
        }
        JSObject ret = new JSObject();
        ret.put("granted", isPostNotificationsGrantedInternal());
        call.resolve(ret);
    }

    @PermissionCallback
    private void postNotificationsPermissionCallback(PluginCall call) {
        JSObject ret = new JSObject();
        ret.put("granted", isPostNotificationsGrantedInternal());
        call.resolve(ret);
    }

    @PluginMethod
    public void requestLocationPermission(PluginCall call) {
        if (isLocationGrantedInternal()) {
            JSObject ret = new JSObject();
            ret.put("granted", true);
            ret.put("permanentlyDenied", false);
            call.resolve(ret);
            return;
        }
        SharedPreferences prefs = getContext().getSharedPreferences(NotificationReaderService.PREFS_NAME, Context.MODE_PRIVATE);
        prefs.edit().putBoolean("gps_permission_requested", true).apply();
        if (isLocationPermanentlyDeniedInternal()) {
            JSObject ret = new JSObject();
            ret.put("granted", false);
            ret.put("permanentlyDenied", true);
            call.resolve(ret);
            return;
        }
        requestPermissionForAlias("location", call, "onlyLocationPermissionCallback");
    }

    @PermissionCallback
    private void onlyLocationPermissionCallback(PluginCall call) {
        boolean granted = isLocationGrantedInternal();
        JSObject ret = new JSObject();
        ret.put("granted", granted);
        ret.put("permanentlyDenied", !granted && isLocationPermanentlyDeniedInternal());
        call.resolve(ret);
    }

    @PluginMethod
    public void openAppSettings(PluginCall call) {
        boolean opened = false;
        try {
            Intent intent = new Intent(
                Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                Uri.parse("package:" + getContext().getPackageName())
            );
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(intent);
            opened = true;
        } catch (Exception ignored) {
            opened = false;
        }
        JSObject ret = new JSObject();
        ret.put("opened", opened);
        call.resolve(ret);
    }

    @PluginMethod
    public void requestContactsAndSmsPermissions(PluginCall call) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M && !isContactsAndSmsGrantedInternal()) {
            requestPermissionForAlias("contactsSms", call, "contactsSmsPermissionCallback");
            return;
        }
        JSObject ret = new JSObject();
        ret.put("granted", isContactsAndSmsGrantedInternal());
        call.resolve(ret);
    }

    @PermissionCallback
    private void contactsSmsPermissionCallback(PluginCall call) {
        JSObject ret = new JSObject();
        ret.put("granted", isContactsAndSmsGrantedInternal());
        call.resolve(ret);
    }

    @PluginMethod
    public void requestNotificationAccess(PluginCall call) {
        boolean opened = false;
        Activity activity = getActivity();
        if (activity != null && Build.VERSION.SDK_INT >= 33 && !isPostNotificationsGrantedInternal()) {
            try {
                activity.requestPermissions(new String[]{"android.permission.POST_NOTIFICATIONS"}, 1092);
            } catch (Exception ignored) {
            }
        }
        try {
            Intent intent = new Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS);
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(intent);
            opened = true;
        } catch (Exception ignored) {
            opened = false;
        }
        JSObject ret = new JSObject();
        ret.put("opened", opened);
        ret.put("granted", isNotifListenerEnabledInternal());
        call.resolve(ret);
    }

    @PluginMethod
    public void isNotificationAccessEnabled(PluginCall call) {
        JSObject ret = new JSObject();
        ret.put("enabled", isNotifListenerEnabledInternal());
        call.resolve(ret);
    }

    @PluginMethod
    public void requestOverlayPermission(PluginCall call) {
        Context ctx = getContext();
        boolean opened = false;
        boolean usedFallback = false;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M && !Settings.canDrawOverlays(ctx)) {
            try {
                Intent intent = new Intent(
                    Settings.ACTION_MANAGE_OVERLAY_PERMISSION,
                    Uri.parse("package:" + ctx.getPackageName())
                );
                intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                ctx.startActivity(intent);
                opened = true;
            } catch (Exception ignored) {
                try {
                    Intent fallback = new Intent(
                        Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                        Uri.parse("package:" + ctx.getPackageName())
                    );
                    fallback.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                    ctx.startActivity(fallback);
                    opened = true;
                    usedFallback = true;
                } catch (Exception ignored2) {
                    opened = false;
                }
            }
        }
        JSObject ret = new JSObject();
        ret.put("opened", opened);
        ret.put("usedFallback", usedFallback);
        ret.put("granted", isOverlayGrantedInternal());
        call.resolve(ret);
    }

    @PluginMethod
    public void isOverlayPermissionGranted(PluginCall call) {
        JSObject ret = new JSObject();
        ret.put("granted", isOverlayGrantedInternal());
        call.resolve(ret);
    }

    @PluginMethod
    public void isBatteryOptimizationIgnored(PluginCall call) {
        JSObject ret = new JSObject();
        ret.put("ignored", isBatteryIgnoredInternal());
        call.resolve(ret);
    }

    @PluginMethod
    public void isMicrophoneGranted(PluginCall call) {
        boolean granted = getContext().checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED;
        JSObject ret = new JSObject();
        ret.put("granted", granted);
        call.resolve(ret);
    }

    @PluginMethod
    public void requestMicrophonePermission(PluginCall call) {
        boolean granted = getContext().checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED;
        if (!granted && Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            requestPermissionForAlias("microphone", call, "microphonePermissionCallback");
            return;
        }
        JSObject ret = new JSObject();
        ret.put("granted", granted);
        call.resolve(ret);
    }

    @PermissionCallback
    private void microphonePermissionCallback(PluginCall call) {
        boolean granted = getContext().checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED;
        if (granted) {
            try {
                Intent serviceIntent = new Intent(getContext(), AiForegroundService.class);
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    getContext().startForegroundService(serviceIntent);
                } else {
                    getContext().startService(serviceIntent);
                }
            } catch (Exception ignored) {
            }
        }
        JSObject ret = new JSObject();
        ret.put("granted", granted);
        call.resolve(ret);
    }

    @PluginMethod
    public void isDeviceLocked(PluginCall call) {
        KeyguardManager km = (KeyguardManager) getContext().getSystemService(Context.KEYGUARD_SERVICE);
        boolean locked = km != null && km.isKeyguardLocked();
        JSObject ret = new JSObject();
        ret.put("locked", locked);
        call.resolve(ret);
    }

    @PluginMethod
    public void requestBiometricUnlockForOrders(PluginCall call) {
        Activity activity = getActivity();
        KeyguardManager km = (KeyguardManager) getContext().getSystemService(Context.KEYGUARD_SERVICE);
        if (activity != null && km != null && km.isKeyguardLocked() && Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            km.requestDismissKeyguard(activity, new KeyguardManager.KeyguardDismissCallback() {
                @Override
                public void onDismissSucceeded() {
                    JSObject ret = new JSObject();
                    ret.put("unlocked", true);
                    call.resolve(ret);
                }

                @Override
                public void onDismissCancelled() {
                    JSObject ret = new JSObject();
                    ret.put("unlocked", false);
                    call.resolve(ret);
                }

                @Override
                public void onDismissError() {
                    JSObject ret = new JSObject();
                    ret.put("unlocked", false);
                    call.resolve(ret);
                }
            });
            return;
        }
        JSObject ret = new JSObject();
        ret.put("unlocked", true);
        call.resolve(ret);
    }

    @PluginMethod
    public void setLockScreenAssistantConfig(PluginCall call) {
        boolean enabled = call.getBoolean("enabled", true);
        int sensitivity = call.getInt("sensitivityBoost", 0);
        int noiseDb = call.getInt("minNoiseDb", 40);
        int timeoutMs = call.getInt("silenceTimeoutMs", (int) FloatingBubbleService.DEFAULT_SILENCE_TIMEOUT_MS);
        String customWakeWord = call.getString("customWakeWord", null);
        AiForegroundService.saveConfig(getContext(), enabled, sensitivity, noiseDb, timeoutMs, customWakeWord);
        JSObject ret = new JSObject();
        ret.put("ok", true);
        ret.put("silenceTimeoutMs", AiForegroundService.bubbleSilenceTimeoutMs);
        ret.put("customWakeWord", AiForegroundService.customWakeWord);
        call.resolve(ret);
    }

    @PluginMethod
    public void showLockScreenOverlay(PluginCall call) {
        boolean visible = call.getBoolean("visible", true);
        Activity activity = getActivity();

        if (!visible) {
            pendingLockScreenWake = null;
            pendingLockScreenWakeDetected = false;
            pendingLockScreenRemainder = null;
            AiForegroundService.hideOverlayBubble(getContext());
            emitLockScreenWakeEvent(false, false, null);
            if (activity instanceof MainActivity) {
                ((MainActivity) activity).setLockScreenOverlayActive(false);
            }
            if (activity != null) {
                KeyguardManager km = (KeyguardManager) getContext().getSystemService(Context.KEYGUARD_SERVICE);
                if (km != null && km.isKeyguardLocked()) {
                    activity.runOnUiThread(() -> activity.moveTaskToBack(true));
                }
            }
            JSObject ret = new JSObject();
            ret.put("shown", false);
            call.resolve(ret);
            return;
        }

        if (AiForegroundService.lockScreenAssistantEnabled) {
            AiForegroundService.setWakeListenerPaused(true);
            AiForegroundService.showOverlayBubble(getContext());
            if (activity instanceof MainActivity) {
                ((MainActivity) activity).setLockScreenOverlayActive(true);
            }
            Intent wakeIntent = new Intent(getContext(), MainActivity.class);
            wakeIntent.putExtra(MainActivity.EXTRA_LOCK_SCREEN_WAKE, true);
            wakeIntent.putExtra(MainActivity.EXTRA_WAKE_WORD_DETECTED, true);
            wakeIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
            getContext().startActivity(wakeIntent);
        }
        JSObject ret = new JSObject();
        ret.put("shown", AiForegroundService.lockScreenAssistantEnabled);
        call.resolve(ret);
    }

    @PluginMethod
    public void showFloatingBubble(PluginCall call) {
        boolean visible = call.getBoolean("visible", false);
        Context ctx = getContext();
        if (!visible) {
            FloatingBubbleService.dismissSession(ctx, 0L);
            JSObject ret = new JSObject();
            ret.put("shown", false);
            ret.put("overlayGranted", isOverlayGrantedInternal());
            call.resolve(ret);
            return;
        }
        if (!FloatingBubbleService.canDrawOverlaySafely(ctx)) {
            JSObject ret = new JSObject();
            ret.put("shown", false);
            ret.put("overlayGranted", false);
            ret.put("permissionRequired", true);
            call.resolve(ret);
            return;
        }
        KeyguardManager km = (KeyguardManager) ctx.getSystemService(Context.KEYGUARD_SERVICE);
        boolean locked = km != null && km.isKeyguardLocked();
        String trigger = call.getString("trigger", "manual_trigger");
        String remainder = call.getString("remainder", "");
        long sessionId = FloatingBubbleService.startWakeSession(ctx, remainder, locked, trigger);
        JSObject ret = new JSObject();
        ret.put("shown", sessionId > 0L);
        ret.put("sessionId", sessionId);
        ret.put("overlayGranted", true);
        call.resolve(ret);
    }

    @PluginMethod
    public void acknowledgeNativeVoiceCommand(PluginCall call) {
        Long sidObj = call.getLong("sessionId");
        long sid = sidObj != null ? sidObj : 0L;
        FloatingBubbleService.acknowledgeJsCommand(sid);
        JSObject ret = new JSObject();
        ret.put("ok", true);
        call.resolve(ret);
    }

    @PluginMethod
    public void updateFloatingBubbleState(PluginCall call) {
        Long sidObj = call.getLong("sessionId");
        long sid = sidObj != null ? sidObj : 0L;
        String state = call.getString("state", "idle");
        String text = call.getString("text", "");
        FloatingBubbleService.updateStateFromJs(sid, state, text);
        JSObject ret = new JSObject();
        ret.put("ok", true);
        call.resolve(ret);
    }

    @PluginMethod
    public void dismissFloatingBubble(PluginCall call) {
        Long sidObj = call.getLong("sessionId");
        long sid = sidObj != null ? sidObj : 0L;
        FloatingBubbleService.dismissSession(getContext(), sid);
        JSObject ret = new JSObject();
        ret.put("dismissed", true);
        call.resolve(ret);
    }

    @PluginMethod
    public void getFloatingBubbleState(PluginCall call) {
        JSObject ret = new JSObject();
        ret.put("visible", FloatingBubbleService.isOverlayVisible());
        ret.put("active", FloatingBubbleService.isSessionActive());
        ret.put("sessionId", FloatingBubbleService.getCurrentSessionId());
        ret.put("state", FloatingBubbleService.getCurrentState().name().toLowerCase(Locale.ROOT));
        ret.put("text", FloatingBubbleService.getCurrentCaption());
        ret.put("overlayGranted", isOverlayGrantedInternal());
        ret.put("serviceRunning", AiForegroundService.isServiceRunning());
        ret.put("micFgsActive", AiForegroundService.isMicForegroundTypeActive());
        call.resolve(ret);
    }

    private String extractAppIconBase64(PackageManager pm, ApplicationInfo appInfo) {
        try {
            Drawable drawable = pm.getApplicationIcon(appInfo);
            if (drawable == null) return "";
            final int size = 48;
            Bitmap bitmap;
            if (drawable instanceof BitmapDrawable && ((BitmapDrawable) drawable).getBitmap() != null) {
                Bitmap src = ((BitmapDrawable) drawable).getBitmap();
                bitmap = Bitmap.createScaledBitmap(src, size, size, true);
            } else {
                bitmap = Bitmap.createBitmap(size, size, Bitmap.Config.ARGB_8888);
                Canvas canvas = new Canvas(bitmap);
                drawable.setBounds(0, 0, canvas.getWidth(), canvas.getHeight());
                drawable.draw(canvas);
            }
            ByteArrayOutputStream baos = new ByteArrayOutputStream();
            bitmap.compress(Bitmap.CompressFormat.PNG, 80, baos);
            byte[] bytes = baos.toByteArray();
            if (!bitmap.isRecycled()) {
                bitmap.recycle();
            }
            return "data:image/png;base64," + Base64.encodeToString(bytes, Base64.NO_WRAP);
        } catch (Throwable ignored) {
            return "";
        }
    }

    private boolean isRelevantCommunicationOrFinancePackage(String pkgLower) {
        return pkgLower.contains("zalo")
            || pkgLower.contains("facebook.orca")
            || pkgLower.contains("facebook.mlite")
            || pkgLower.contains("messenger")
            || pkgLower.contains("telegram")
            || pkgLower.contains("viber")
            || pkgLower.contains("whatsapp")
            || pkgLower.contains("vcb")
            || pkgLower.contains("vietcombank")
            || pkgLower.contains("mbmobile")
            || pkgLower.contains("techcombank")
            || pkgLower.contains("momo")
            || pkgLower.contains("bidv")
            || pkgLower.contains("acb")
            || pkgLower.contains("tpb")
            || pkgLower.contains("vietinbank")
            || pkgLower.contains("sacombank")
            || pkgLower.contains("agribank")
            || pkgLower.contains("vib")
            || pkgLower.contains("vpbank")
            || pkgLower.contains("mms")
            || pkgLower.contains("messaging")
            || pkgLower.contains("dialer")
            || pkgLower.contains("incallui")
            || pkgLower.contains("telecom");
    }

    private String detectAppCategory(String pkgLower, boolean isSystem) {
        if (pkgLower.contains("vcb")
            || pkgLower.contains("vietcombank")
            || pkgLower.contains("mbmobile")
            || pkgLower.contains("techcombank")
            || pkgLower.contains("momo")
            || pkgLower.contains("bidv")
            || pkgLower.contains("acb")
            || pkgLower.contains("tpb")
            || pkgLower.contains("vietinbank")
            || pkgLower.contains("sacombank")
            || pkgLower.contains("agribank")
            || pkgLower.contains("vpbank")
            || pkgLower.contains("bank")
            || pkgLower.contains("zalopay")) {
            return "bank";
        }
        if (pkgLower.contains("zalo")
            || pkgLower.contains("facebook")
            || pkgLower.contains("orca")
            || pkgLower.contains("messenger")
            || pkgLower.contains("telegram")
            || pkgLower.contains("whatsapp")
            || pkgLower.contains("viber")) {
            return "social";
        }
        return isSystem ? "system" : "business";
    }

    @PluginMethod
    public void getInstalledApps(PluginCall call) {
        JSArray appsArray = new JSArray();
        try {
            Context ctx = getContext();
            PackageManager pm = ctx.getPackageManager();
            String selfPkg = ctx.getPackageName();

            SharedPreferences prefs = ctx.getSharedPreferences(NotificationReaderService.PREFS_NAME, Context.MODE_PRIVATE);
            boolean hasSavedSelection = prefs.contains(NotificationReaderService.KEY_MONITORED_PACKAGES);
            Set<String> savedMonitored = hasSavedSelection
                ? prefs.getStringSet(NotificationReaderService.KEY_MONITORED_PACKAGES, new HashSet<>())
                : new HashSet<>();

            String defaultSmsPkg = "";
            try {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.KITKAT) {
                    String defSms = Telephony.Sms.getDefaultSmsPackage(ctx);
                    if (defSms != null) defaultSmsPkg = defSms;
                }
            } catch (Exception ignored) {
            }

            Set<String> launchablePkgs = new HashSet<>();
            try {
                Intent launcherIntent = new Intent(Intent.ACTION_MAIN);
                launcherIntent.addCategory(Intent.CATEGORY_LAUNCHER);
                List<ResolveInfo> resolvedLaunchers = pm.queryIntentActivities(launcherIntent, 0);
                if (resolvedLaunchers != null) {
                    for (ResolveInfo ri : resolvedLaunchers) {
                        if (ri != null && ri.activityInfo != null && ri.activityInfo.packageName != null) {
                            launchablePkgs.add(ri.activityInfo.packageName);
                        }
                    }
                }
            } catch (Exception ignored) {
            }

            List<ApplicationInfo> allPackages = pm.getInstalledApplications(PackageManager.GET_META_DATA);
            Map<String, ApplicationInfo> uniqueMap = new HashMap<>();
            for (ApplicationInfo appInfo : allPackages) {
                if (appInfo == null || appInfo.packageName == null) continue;
                String pkg = appInfo.packageName;
                if (pkg.equals(selfPkg)) continue;
                boolean isSystem = (appInfo.flags & ApplicationInfo.FLAG_SYSTEM) != 0;
                boolean isUpdatedSystem = (appInfo.flags & ApplicationInfo.FLAG_UPDATED_SYSTEM_APP) != 0;
                boolean isUserApp = !isSystem || isUpdatedSystem;
                boolean isLaunchable = launchablePkgs.contains(pkg);
                String lower = pkg.toLowerCase(Locale.ROOT);
                boolean isKeySystemComm = pkg.equals(defaultSmsPkg)
                    || lower.equals("com.android.mms")
                    || lower.equals("com.google.android.apps.messaging")
                    || lower.equals("com.samsung.android.messaging")
                    || lower.equals("com.android.incallui")
                    || lower.equals("com.google.android.dialer")
                    || lower.equals("com.android.dialer");

                if (isUserApp || isLaunchable || isKeySystemComm) {
                    uniqueMap.put(pkg, appInfo);
                }
            }

            List<ApplicationInfo> sorted = new ArrayList<>(uniqueMap.values());
            Collections.sort(sorted, (a, b) -> {
                String la = pm.getApplicationLabel(a).toString();
                String lb = pm.getApplicationLabel(b).toString();
                return la.compareToIgnoreCase(lb);
            });

            for (ApplicationInfo appInfo : sorted) {
                try {
                    String pkg = appInfo.packageName;
                    String lower = pkg.toLowerCase(Locale.ROOT);
                    boolean isSystem = (appInfo.flags & ApplicationInfo.FLAG_SYSTEM) != 0;
                    CharSequence rawLabel = pm.getApplicationLabel(appInfo);
                    String label = rawLabel != null ? rawLabel.toString().trim() : pkg;
                    if (label.isEmpty()) label = pkg;

                    boolean selected = hasSavedSelection
                        ? (savedMonitored != null && savedMonitored.contains(pkg))
                        : isRelevantCommunicationOrFinancePackage(lower);

                    JSObject obj = new JSObject();
                    obj.put("packageName", pkg);
                    obj.put("name", label);
                    obj.put("isSystem", isSystem);
                    obj.put("installed", true);
                    obj.put("selected", selected);
                    obj.put("category", detectAppCategory(lower, isSystem));
                    String iconBase64 = extractAppIconBase64(pm, appInfo);
                    if (!iconBase64.isEmpty()) {
                        obj.put("iconBase64", iconBase64);
                    }
                    appsArray.put(obj);
                } catch (Throwable ignored) {
                }
            }
        } catch (Throwable ignored) {
        }

        JSObject ret = new JSObject();
        ret.put("apps", appsArray);
        call.resolve(ret);
    }

    @PluginMethod
    @SuppressLint("BatteryLife")
    public void requestIgnoreBatteryOptimization(PluginCall call) {
        Context ctx = getContext();
        boolean alreadyIgnored = isBatteryIgnoredInternal();
        boolean opened = false;
        boolean usedFallback = false;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M && !alreadyIgnored) {
            try {
                Intent intent = new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS);
                intent.setData(Uri.parse("package:" + ctx.getPackageName()));
                intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                ctx.startActivity(intent);
                opened = true;
            } catch (Exception ignored) {
                try {
                    Intent listIntent = new Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS);
                    listIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                    ctx.startActivity(listIntent);
                    opened = true;
                    usedFallback = true;
                } catch (Exception ignored2) {
                    try {
                        Intent details = new Intent(
                            Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                            Uri.parse("package:" + ctx.getPackageName())
                        );
                        details.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                        ctx.startActivity(details);
                        opened = true;
                        usedFallback = true;
                    } catch (Exception ignored3) {
                        opened = false;
                    }
                }
            }
        }
        JSObject ret = new JSObject();
        ret.put("requested", opened || alreadyIgnored);
        ret.put("opened", opened);
        ret.put("ignored", isBatteryIgnoredInternal());
        ret.put("usedFallback", usedFallback);
        call.resolve(ret);
    }

    @PluginMethod
    public void openBatteryOptimizationSettings(PluginCall call) {
        Context ctx = getContext();
        boolean opened = false;
        String target = "battery_optimization_settings";
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            try {
                Intent listIntent = new Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS);
                listIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                ctx.startActivity(listIntent);
                opened = true;
            } catch (Exception ignored) {
                opened = false;
            }
        }
        if (!opened) {
            target = "app_details";
            try {
                Intent details = new Intent(
                    Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                    Uri.parse("package:" + ctx.getPackageName())
                );
                details.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                ctx.startActivity(details);
                opened = true;
            } catch (Exception ignored) {
                opened = false;
            }
        }
        JSObject ret = new JSObject();
        ret.put("opened", opened);
        ret.put("target", target);
        ret.put("ignored", isBatteryIgnoredInternal());
        call.resolve(ret);
    }

    @PluginMethod
    public void openAppByPackage(PluginCall call) {
        String pkg = call.getString("packageName", "");
        PackageManager pm = getContext().getPackageManager();
        Intent launchIntent = pm.getLaunchIntentForPackage(pkg);
        boolean opened = false;
        if (launchIntent != null) {
            launchIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(launchIntent);
            opened = true;
        }
        JSObject ret = new JSObject();
        ret.put("opened", opened);
        call.resolve(ret);
    }

    @PluginMethod
    public void openZaloChat(PluginCall call) {
        String phone = call.getString("phone", "");
        Intent intent = new Intent(Intent.ACTION_VIEW, Uri.parse("https://zalo.me/" + phone));
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        getContext().startActivity(intent);
        JSObject ret = new JSObject();
        ret.put("opened", true);
        call.resolve(ret);
    }

    @PluginMethod
    public void findAndCallContact(PluginCall call) {
        String query = call.getString("query", "");
        String fallbackPhone = call.getString("fallbackPhone", "");
        String matchedPhone = fallbackPhone;
        String matchedName = query;

        if (getContext().checkSelfPermission(Manifest.permission.READ_CONTACTS) == PackageManager.PERMISSION_GRANTED) {
            Cursor cursor = getContext().getContentResolver().query(
                ContactsContract.CommonDataKinds.Phone.CONTENT_URI,
                new String[]{ContactsContract.CommonDataKinds.Phone.DISPLAY_NAME, ContactsContract.CommonDataKinds.Phone.NUMBER},
                ContactsContract.CommonDataKinds.Phone.DISPLAY_NAME + " LIKE ?",
                new String[]{"%" + query + "%"},
                null
            );
            if (cursor != null) {
                if (cursor.moveToFirst()) {
                    matchedName = cursor.getString(0);
                    matchedPhone = cursor.getString(1);
                }
                cursor.close();
            }
        }

        boolean called = false;
        if (matchedPhone != null && !matchedPhone.isEmpty()) {
            String action = getContext().checkSelfPermission(Manifest.permission.CALL_PHONE) == PackageManager.PERMISSION_GRANTED
                ? Intent.ACTION_CALL
                : Intent.ACTION_DIAL;
            Intent intent = new Intent(action, Uri.parse("tel:" + matchedPhone));
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(intent);
            called = true;
        }

        JSObject ret = new JSObject();
        ret.put("called", called);
        ret.put("name", matchedName);
        ret.put("phone", matchedPhone);
        call.resolve(ret);
    }

    @PluginMethod
    public void sendSms(PluginCall call) {
        String phone = call.getString("phone", "");
        String message = call.getString("message", "");
        boolean sent = false;
        if (!phone.isEmpty() && getContext().checkSelfPermission(Manifest.permission.SEND_SMS) == PackageManager.PERMISSION_GRANTED) {
            try {
                SmsManager smsManager = Build.VERSION.SDK_INT >= Build.VERSION_CODES.S
                    ? getContext().getSystemService(SmsManager.class)
                    : SmsManager.getDefault();
                if (smsManager != null) {
                    smsManager.sendTextMessage(phone, null, message, null, null);
                    sent = true;
                }
            } catch (Exception ignored) {
                sent = false;
            }
        }
        JSObject ret = new JSObject();
        ret.put("sent", sent);
        call.resolve(ret);
    }

    @PluginMethod
    public void startWakeWordService(PluginCall call) {
        try {
            Intent serviceIntent = new Intent(getContext(), AiForegroundService.class);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                getContext().startForegroundService(serviceIntent);
            } else {
                getContext().startService(serviceIntent);
            }
        } catch (Exception ignored) {
        }
        JSObject ret = new JSObject();
        ret.put("active", true);
        call.resolve(ret);
    }

    @PluginMethod
    public void stopWakeWordService(PluginCall call) {
        AiForegroundService.hideOverlayBubble(getContext());
        getContext().stopService(new Intent(getContext(), AiForegroundService.class));
        JSObject ret = new JSObject();
        ret.put("active", false);
        call.resolve(ret);
    }

    @PluginMethod
    public void getBluetoothStatus(PluginCall call) {
        JSObject ret = new JSObject();
        try {
            BluetoothAdapter adapter = BluetoothAdapter.getDefaultAdapter();
            if (adapter == null) {
                ret.put("supported", false);
                ret.put("enabled", false);
                ret.put("permissionGranted", false);
                call.resolve(ret);
                return;
            }
            boolean permGranted = Build.VERSION.SDK_INT < Build.VERSION_CODES.S
                || getContext().checkSelfPermission(Manifest.permission.BLUETOOTH_CONNECT) == PackageManager.PERMISSION_GRANTED;
            boolean enabled = false;
            try {
                enabled = adapter.isEnabled();
            } catch (SecurityException se) {
                permGranted = false;
            }
            ret.put("supported", true);
            ret.put("enabled", enabled);
            ret.put("permissionGranted", permGranted);
            ret.put("requiresConnectPermission", Build.VERSION.SDK_INT >= Build.VERSION_CODES.S && !permGranted);
        } catch (Exception e) {
            ret.put("supported", false);
            ret.put("enabled", false);
            ret.put("permissionGranted", false);
            ret.put("error", e.getMessage());
        }
        call.resolve(ret);
    }

    @PluginMethod
    @SuppressLint("MissingPermission")
    public void requestEnableBluetooth(PluginCall call) {
        try {
            BluetoothAdapter adapter = BluetoothAdapter.getDefaultAdapter();
            if (adapter == null) {
                JSObject ret = new JSObject();
                ret.put("supported", false);
                ret.put("enabled", false);
                ret.put("requested", false);
                ret.put("error", "Thiết bị không hỗ trợ Bluetooth.");
                call.resolve(ret);
                return;
            }
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S
                && getContext().checkSelfPermission(Manifest.permission.BLUETOOTH_CONNECT) != PackageManager.PERMISSION_GRANTED) {
                Activity activity = getActivity();
                if (activity != null) {
                    ActivityCompat.requestPermissions(
                        activity,
                        new String[] { Manifest.permission.BLUETOOTH_CONNECT, Manifest.permission.BLUETOOTH_SCAN },
                        4102
                    );
                }
                JSObject ret = new JSObject();
                ret.put("supported", true);
                ret.put("enabled", false);
                ret.put("requested", false);
                ret.put("permissionRequired", true);
                ret.put("error", "Vui lòng cấp quyền Thiết bị ở gần (Bluetooth) rồi thử lại.");
                call.resolve(ret);
                return;
            }
            if (adapter.isEnabled()) {
                JSObject ret = new JSObject();
                ret.put("supported", true);
                ret.put("enabled", true);
                ret.put("requested", false);
                call.resolve(ret);
                return;
            }
            // Official supported Android system dialog (never deprecated silent adapter.enable()).
            Intent enableIntent = new Intent(BluetoothAdapter.ACTION_REQUEST_ENABLE);
            startActivityForResult(call, enableIntent, "bluetoothEnableResult");
        } catch (Exception e) {
            JSObject ret = new JSObject();
            ret.put("supported", true);
            ret.put("enabled", false);
            ret.put("requested", false);
            ret.put("error", "Không mở được hộp thoại bật Bluetooth: " + e.getMessage());
            call.resolve(ret);
        }
    }

    @ActivityCallback
    private void bluetoothEnableResult(PluginCall call, ActivityResult result) {
        if (call == null) return;
        boolean enabled = false;
        try {
            BluetoothAdapter adapter = BluetoothAdapter.getDefaultAdapter();
            enabled = adapter != null && adapter.isEnabled();
        } catch (Exception ignored) {
            enabled = result != null && result.getResultCode() == Activity.RESULT_OK;
        }
        boolean cancelled = result != null && result.getResultCode() == Activity.RESULT_CANCELED && !enabled;
        JSObject ret = new JSObject();
        ret.put("supported", true);
        ret.put("enabled", enabled);
        ret.put("requested", true);
        ret.put("cancelled", cancelled);
        call.resolve(ret);
    }

    @PluginMethod
    public void getFirebaseAuthDiagnostics(PluginCall call) {
        JSObject ret = new JSObject();
        Context ctx = getContext();
        String pkg = ctx.getPackageName();
        ret.put("applicationId", pkg);
        boolean pluginClassPresent = false;
        try {
            Class.forName("io.capawesome.capacitorjs.plugins.firebase.authentication.FirebaseAuthenticationPlugin");
            pluginClassPresent = true;
        } catch (Throwable ignored) {
        }
        int googleAppIdRes = ctx.getResources().getIdentifier("google_app_id", "string", pkg);
        int webClientIdRes = ctx.getResources().getIdentifier("default_web_client_id", "string", pkg);
        boolean firebaseInitialized = false;
        try {
            Class<?> firebaseAppCls = Class.forName("com.google.firebase.FirebaseApp");
            Object apps = firebaseAppCls.getMethod("getApps", Context.class).invoke(null, ctx);
            firebaseInitialized = (apps instanceof List) && !((List<?>) apps).isEmpty();
        } catch (Throwable ignored) {
        }
        ret.put("pluginClassPresent", pluginClassPresent);
        ret.put("googleServicesConfigured", googleAppIdRes != 0);
        ret.put("defaultWebClientIdPresent", webClientIdRes != 0);
        ret.put("firebaseAppInitialized", firebaseInitialized);
        call.resolve(ret);
    }

    @PluginMethod
    @SuppressLint("MissingPermission")
    public void scanBluetoothPrinters(PluginCall call) {
        JSArray devices = new JSArray();
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S
                && getContext().checkSelfPermission(Manifest.permission.BLUETOOTH_CONNECT) != PackageManager.PERMISSION_GRANTED) {
                JSObject ret = new JSObject();
                ret.put("devices", devices);
                ret.put("permissionDenied", true);
                call.resolve(ret);
                return;
            }
            BluetoothAdapter adapter = BluetoothAdapter.getDefaultAdapter();
            if (adapter != null && adapter.isEnabled()) {
                Set<BluetoothDevice> bonded = adapter.getBondedDevices();
                if (bonded != null) {
                    for (BluetoothDevice device : bonded) {
                        JSObject obj = new JSObject();
                        obj.put("name", device.getName() != null ? device.getName() : "Bluetooth Printer");
                        obj.put("address", device.getAddress());
                        devices.put(obj);
                    }
                }
            }
        } catch (Exception ignored) {
        }
        JSObject ret = new JSObject();
        ret.put("devices", devices);
        call.resolve(ret);
    }

    @PluginMethod
    @SuppressLint("MissingPermission")
    public void printEscPos(PluginCall call) {
        String address = call.getString("address", "");
        String text = call.getString("text", "");
        if (address.trim().isEmpty()) {
            JSObject ret = new JSObject();
            ret.put("printed", false);
            call.resolve(ret);
            return;
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S
            && getContext().checkSelfPermission(Manifest.permission.BLUETOOTH_CONNECT) != PackageManager.PERMISSION_GRANTED) {
            JSObject ret = new JSObject();
            ret.put("printed", false);
            ret.put("permissionDenied", true);
            call.resolve(ret);
            return;
        }
        BT_PRINT_EXECUTOR.execute(() -> {
            boolean printed = false;
            BluetoothSocket socket = null;
            try {
                BluetoothAdapter adapter = BluetoothAdapter.getDefaultAdapter();
                if (adapter != null) {
                    BluetoothDevice device = adapter.getRemoteDevice(address.trim());
                    socket = device.createRfcommSocketToServiceRecord(SPP_UUID);
                    socket.connect();
                    OutputStream os = socket.getOutputStream();
                    os.write((text + "\n\n\n").getBytes(StandardCharsets.UTF_8));
                    os.flush();
                    printed = true;
                }
            } catch (Exception ignored) {
                printed = false;
            } finally {
                if (socket != null) {
                    try {
                        socket.close();
                    } catch (Exception ignored) {
                    }
                }
            }
            JSObject ret = new JSObject();
            ret.put("printed", printed);
            call.resolve(ret);
        });
    }

    @PluginMethod
    public void getCurrentGpsLocation(PluginCall call) {
        if (getPermissionState("location") != PermissionState.GRANTED) {
            requestPermissionForAlias("location", call, "locationPermissionCallback");
            return;
        }
        resolveNativeLocation(call);
    }

    @PermissionCallback
    private void locationPermissionCallback(PluginCall call) {
        if (getPermissionState("location") == PermissionState.GRANTED) {
            resolveNativeLocation(call);
        } else {
            JSObject ret = new JSObject();
            ret.put("ok", false);
            ret.put("permissionDenied", true);
            ret.put("message", "Chưa cấp quyền Vị trí (GPS) trong cài đặt ứng dụng.");
            call.resolve(ret);
        }
    }

    @SuppressLint("MissingPermission")
    private void resolveNativeLocation(PluginCall call) {
        try {
            LocationManager lm = (LocationManager) getContext().getSystemService(Context.LOCATION_SERVICE);
            if (lm == null) {
                JSObject ret = new JSObject();
                ret.put("ok", false);
                ret.put("message", "Không tìm thấy dịch vụ định vị trên máy.");
                call.resolve(ret);
                return;
            }

            Location best = null;
            for (String provider : new String[]{LocationManager.GPS_PROVIDER, LocationManager.NETWORK_PROVIDER, LocationManager.PASSIVE_PROVIDER}) {
                try {
                    if (lm.isProviderEnabled(provider)) {
                        Location loc = lm.getLastKnownLocation(provider);
                        if (loc != null && (best == null || loc.getTime() > best.getTime())) {
                            best = loc;
                        }
                    }
                } catch (Exception ignored) {
                }
            }

            if (best != null && (System.currentTimeMillis() - best.getTime()) < 180000L) {
                JSObject ret = new JSObject();
                ret.put("ok", true);
                ret.put("lat", best.getLatitude());
                ret.put("lon", best.getLongitude());
                ret.put("accuracy", best.getAccuracy());
                call.resolve(ret);
                return;
            }

            final boolean[] settled = new boolean[]{false};
            final Handler handler = new Handler(Looper.getMainLooper());
            final Location fallbackLoc = best;
            final LocationListener listener = new LocationListener() {
                @Override
                public void onLocationChanged(Location location) {
                    if (settled[0]) return;
                    settled[0] = true;
                    try {
                        lm.removeUpdates(this);
                    } catch (Exception ignored) {
                    }
                    JSObject ret = new JSObject();
                    ret.put("ok", true);
                    ret.put("lat", location.getLatitude());
                    ret.put("lon", location.getLongitude());
                    ret.put("accuracy", location.getAccuracy());
                    call.resolve(ret);
                }

                @Override
                public void onStatusChanged(String provider, int status, Bundle extras) {}

                @Override
                public void onProviderEnabled(String provider) {}

                @Override
                public void onProviderDisabled(String provider) {}
            };

            if (lm.isProviderEnabled(LocationManager.GPS_PROVIDER)) {
                lm.requestLocationUpdates(LocationManager.GPS_PROVIDER, 0, 0, listener, Looper.getMainLooper());
            }
            if (lm.isProviderEnabled(LocationManager.NETWORK_PROVIDER)) {
                lm.requestLocationUpdates(LocationManager.NETWORK_PROVIDER, 0, 0, listener, Looper.getMainLooper());
            }

            handler.postDelayed(() -> {
                if (settled[0]) return;
                settled[0] = true;
                try {
                    lm.removeUpdates(listener);
                } catch (Exception ignored) {
                }
                JSObject ret = new JSObject();
                if (fallbackLoc != null) {
                    ret.put("ok", true);
                    ret.put("lat", fallbackLoc.getLatitude());
                    ret.put("lon", fallbackLoc.getLongitude());
                    ret.put("accuracy", fallbackLoc.getAccuracy());
                } else {
                    ret.put("ok", false);
                    ret.put("message", "GPS chưa bắt được tín hiệu, anh kiểm tra Vị trí/Location đang bật nhé.");
                }
                call.resolve(ret);
            }, 6000);
        } catch (Exception ex) {
            JSObject ret = new JSObject();
            ret.put("ok", false);
            ret.put("message", "Không thể đọc tọa độ GPS trên thiết bị.");
            call.resolve(ret);
        }
    }

    @PluginMethod
    public void isGpsEnabled(PluginCall call) {
        boolean enabled = false;
        try {
            LocationManager lm = (LocationManager) getContext().getSystemService(Context.LOCATION_SERVICE);
            if (lm != null) {
                enabled = lm.isProviderEnabled(LocationManager.GPS_PROVIDER)
                    || lm.isProviderEnabled(LocationManager.NETWORK_PROVIDER);
            }
        } catch (Exception ignored) {
        }
        JSObject ret = new JSObject();
        ret.put("enabled", enabled);
        call.resolve(ret);
    }

    @PluginMethod
    public void openLocationSettings(PluginCall call) {
        boolean opened = false;
        try {
            Intent intent = new Intent(Settings.ACTION_LOCATION_SOURCE_SETTINGS);
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(intent);
            opened = true;
        } catch (Exception ignored) {
            opened = false;
        }
        JSObject ret = new JSObject();
        ret.put("opened", opened);
        call.resolve(ret);
    }

    @PluginMethod
    public void openGoogleMapsDirections(PluginCall call) {
        Double originLat = call.getDouble("originLat");
        Double originLon = call.getDouble("originLon");
        String originQuery = call.getString("originQuery", "");
        Double destLat = call.getDouble("destLat");
        Double destLon = call.getDouble("destLon");
        String destQuery = call.getString("destQuery", "");
        String travelMode = call.getString("travelMode", "driving");
        String explicitUrl = call.getString("url", "");

        String urlMode = "driving";
        if ("bike".equals(travelMode) || "bicycling".equals(travelMode)) {
            urlMode = "bicycling";
        } else if ("foot".equals(travelMode) || "walking".equals(travelMode)) {
            urlMode = "walking";
        }

        String dirUrlStr = (explicitUrl != null && explicitUrl.startsWith("https://"))
            ? explicitUrl
            : null;
        if (dirUrlStr == null) {
            String target = (destLat != null && destLon != null)
                ? (destLat + "," + destLon)
                : Uri.encode(destQuery != null ? destQuery : "");
            String originPart = "";
            if (originLat != null && originLon != null) {
                originPart = "&origin=" + originLat + "," + originLon;
            } else if (originQuery != null && !originQuery.trim().isEmpty()) {
                originPart = "&origin=" + Uri.encode(originQuery.trim());
            }
            dirUrlStr = "https://www.google.com/maps/dir/?api=1"
                + originPart
                + "&destination=" + target
                + "&travelmode=" + urlMode;
        }

        boolean opened = false;
        Uri dirUri = Uri.parse(dirUrlStr);
        PackageManager pm = getContext().getPackageManager();
        try {
            Intent mapIntent = new Intent(Intent.ACTION_VIEW, dirUri);
            mapIntent.setPackage("com.google.android.apps.maps");
            mapIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            if (mapIntent.resolveActivity(pm) != null) {
                getContext().startActivity(mapIntent);
                opened = true;
            }
        } catch (Exception ignored) {
            opened = false;
        }

        if (!opened) {
            try {
                Intent viewIntent = new Intent(Intent.ACTION_VIEW, dirUri);
                viewIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                if (viewIntent.resolveActivity(pm) != null) {
                    getContext().startActivity(viewIntent);
                    opened = true;
                }
            } catch (Exception ignored) {
                opened = false;
            }
        }

        JSObject ret = new JSObject();
        ret.put("opened", opened);
        ret.put("url", dirUrlStr);
        call.resolve(ret);
    }

    @PluginMethod
    public void openExternalUrl(PluginCall call) {
        String rawUrl = call.getString("url", "").trim();
        boolean opened = false;
        if (rawUrl.startsWith("https://")) {
            try {
                Intent browserIntent = new Intent(Intent.ACTION_VIEW, Uri.parse(rawUrl));
                browserIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                getContext().startActivity(browserIntent);
                opened = true;
            } catch (Exception ignored) {
                opened = false;
            }
        }
        JSObject ret = new JSObject();
        ret.put("opened", opened);
        call.resolve(ret);
    }

    @PluginMethod
    public void startNativeSpeechRecognition(PluginCall call) {
        if (getContext().checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            requestPermissionForAlias("microphone", call, "speechMicPermissionCallback");
            return;
        }
        startNativeSpeechInternal(call);
    }

    @PermissionCallback
    private void speechMicPermissionCallback(PluginCall call) {
        if (getContext().checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) {
            startNativeSpeechInternal(call);
        } else {
            JSObject ret = new JSObject();
            ret.put("started", false);
            ret.put("permissionDenied", true);
            call.resolve(ret);
        }
    }

    private void startNativeSpeechInternal(PluginCall call) {
        if (!SpeechRecognizer.isRecognitionAvailable(getContext())) {
            JSObject ret = new JSObject();
            ret.put("started", false);
            ret.put("unavailable", true);
            call.resolve(ret);
            return;
        }

        AiForegroundService.setWakeListenerPaused(true);
        AudioCoordinator.getInstance(getContext()).startCommandRecognition(new AudioCoordinator.CommandSpeechCallback() {
            @Override
            public void onReady() {
                isSpeechActive = true;
            }

            @Override
            public void onPartial(String text) {
                JSObject data = new JSObject();
                data.put("text", text != null ? text : "");
                data.put("isFinal", false);
                notifyListeners("nativeSpeechResult", data);
            }

            @Override
            public void onResult(String text) {
                isSpeechActive = false;
                if (!FloatingBubbleService.isSessionActive()) {
                    AiForegroundService.setWakeListenerPaused(false);
                }
                JSObject data = new JSObject();
                data.put("text", text != null ? text : "");
                data.put("isFinal", true);
                notifyListeners("nativeSpeechResult", data);
                notifyListeners("nativeSpeechEnd", new JSObject());
            }

            @Override
            public void onError(int errorCode) {
                isSpeechActive = false;
                if (!FloatingBubbleService.isSessionActive()) {
                    AiForegroundService.setWakeListenerPaused(false);
                }
                JSObject err = new JSObject();
                err.put("code", errorCode);
                notifyListeners("nativeSpeechError", err);
            }

            @Override
            public void onEnded() {
                // Emitted already in onResult
            }
        });

        isSpeechActive = true;
        JSObject ret = new JSObject();
        ret.put("started", true);
        call.resolve(ret);
    }

    @PluginMethod
    public void stopNativeSpeechRecognition(PluginCall call) {
        isSpeechActive = false;
        AudioCoordinator.getInstance(getContext()).stopCommandRecognition();
        if (!FloatingBubbleService.isSessionActive()) {
            AiForegroundService.setWakeListenerPaused(false);
        }
        JSObject ret = new JSObject();
        ret.put("stopped", true);
        call.resolve(ret);
    }

    private static final String API_VAULT_PREFS = "vl_secure_api_vault";
    private static final String API_VAULT_KEY = "api_slots_enc";
    private static final String ANDROID_KEY_ALIAS = "ViLuongApiVaultAesKey";

    private SecretKey getOrCreateVaultSecretKey() throws Exception {
        KeyStore ks = KeyStore.getInstance("AndroidKeyStore");
        ks.load(null);
        if (ks.containsAlias(ANDROID_KEY_ALIAS)) {
            KeyStore.Entry entry = ks.getEntry(ANDROID_KEY_ALIAS, null);
            if (entry instanceof KeyStore.SecretKeyEntry) {
                return ((KeyStore.SecretKeyEntry) entry).getSecretKey();
            }
        }
        KeyGenerator keyGen = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
        KeyGenParameterSpec spec = new KeyGenParameterSpec.Builder(
            ANDROID_KEY_ALIAS,
            KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT
        )
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setKeySize(256)
            .build();
        keyGen.init(spec);
        return keyGen.generateKey();
    }

    @PluginMethod
    public void saveSecureApiKeys(PluginCall call) {
        String payload = call.getString("payload", "");
        SharedPreferences prefs = getContext().getSharedPreferences(API_VAULT_PREFS, Context.MODE_PRIVATE);
        boolean encrypted = false;
        try {
            SecretKey key = getOrCreateVaultSecretKey();
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.ENCRYPT_MODE, key);
            byte[] iv = cipher.getIV();
            byte[] cipherBytes = cipher.doFinal(payload.getBytes(StandardCharsets.UTF_8));
            byte[] combined = new byte[1 + iv.length + cipherBytes.length];
            combined[0] = (byte) iv.length;
            System.arraycopy(iv, 0, combined, 1, iv.length);
            System.arraycopy(cipherBytes, 0, combined, 1 + iv.length, cipherBytes.length);
            String encoded = Base64.encodeToString(combined, Base64.NO_WRAP);
            prefs.edit().putString(API_VAULT_KEY, encoded).putBoolean("is_enc", true).apply();
            encrypted = true;
        } catch (Exception ignored) {
            prefs.edit().putString(API_VAULT_KEY, payload).putBoolean("is_enc", false).apply();
        }
        JSObject ret = new JSObject();
        ret.put("saved", true);
        ret.put("encrypted", encrypted);
        call.resolve(ret);
    }

    @PluginMethod
    public void loadSecureApiKeys(PluginCall call) {
        SharedPreferences prefs = getContext().getSharedPreferences(API_VAULT_PREFS, Context.MODE_PRIVATE);
        String raw = prefs.getString(API_VAULT_KEY, "");
        boolean isEnc = prefs.getBoolean("is_enc", false);
        String resultPayload = "";
        if (raw != null && !raw.isEmpty()) {
            if (!isEnc) {
                resultPayload = raw;
            } else {
                try {
                    byte[] combined = Base64.decode(raw, Base64.NO_WRAP);
                    int ivLen = combined[0] & 0xFF;
                    byte[] iv = new byte[ivLen];
                    byte[] cipherBytes = new byte[combined.length - 1 - ivLen];
                    System.arraycopy(combined, 1, iv, 0, ivLen);
                    System.arraycopy(combined, 1 + ivLen, cipherBytes, 0, cipherBytes.length);
                    SecretKey key = getOrCreateVaultSecretKey();
                    Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
                    cipher.init(Cipher.DECRYPT_MODE, key, new GCMParameterSpec(128, iv));
                    byte[] plain = cipher.doFinal(cipherBytes);
                    resultPayload = new String(plain, StandardCharsets.UTF_8);
                } catch (Exception ignored) {
                    resultPayload = "";
                }
            }
        }
        JSObject ret = new JSObject();
        ret.put("payload", resultPayload);
        ret.put("encrypted", isEnc);
        call.resolve(ret);
    }

    @PluginMethod
    public void clearSecureApiKeys(PluginCall call) {
        SharedPreferences prefs = getContext().getSharedPreferences(API_VAULT_PREFS, Context.MODE_PRIVATE);
        prefs.edit().clear().apply();
        JSObject ret = new JSObject();
        ret.put("cleared", true);
        call.resolve(ret);
    }

    @PluginMethod
    public void requestAddQuickSettingsTile(PluginCall call) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            try {
                android.app.StatusBarManager sbm = getContext().getSystemService(android.app.StatusBarManager.class);
                if (sbm != null) {
                    ComponentName tileComponent = new ComponentName(getContext(), QuickAssistantTileService.class);
                    android.graphics.drawable.Icon tileIcon = android.graphics.drawable.Icon.createWithResource(
                        getContext(),
                        android.R.drawable.ic_btn_speak_now
                    );
                    sbm.requestAddTileService(
                        tileComponent,
                        getContext().getString(R.string.quick_tile_label),
                        tileIcon,
                        getContext().getMainExecutor(),
                        resultCode -> {
                            JSObject ret = new JSObject();
                            ret.put("requested", true);
                            ret.put("message", "Đã gửi yêu cầu ghim ô OK Trợ lý AI vào thanh Quick Settings Android.");
                            call.resolve(ret);
                        }
                    );
                    return;
                }
            } catch (Exception ignored) {
            }
        }
        JSObject ret = new JSObject();
        ret.put("requested", false);
        ret.put("message", "Anh kéo thanh thông báo Android từ trên xuống, bấm Sửa (cây bút) và kéo ô OK Trợ lý AI lên nhé.");
        call.resolve(ret);
    }

    @PluginMethod
    public void replayLastNotificationTenTimes(PluginCall call) {
        String fallbackText = call.getString("fallbackText", "");
        NotificationReaderService.replayLastNotificationTenTimes(getContext(), fallbackText);
        JSObject ret = new JSObject();
        ret.put("started", true);
        call.resolve(ret);
    }

    @PluginMethod
    public void syncNotificationTtsConfig(PluginCall call) {
        boolean enabled = call.getBoolean("enabled", true);
        int volume = call.getInt("volume", 90);
        String persona = call.getString("persona", "gentle_girl");
        Float speechRateObj = call.getFloat("speechRate");
        float speechRate = speechRateObj != null ? speechRateObj : 1.0f;
        boolean shareRateWithNotifications = call.getBoolean("shareSpeechRateWithNotifications", true);
        boolean readDuringDnd = call.getBoolean("readDuringDnd", false);
        NotificationReaderService.saveTtsConfig(
            getContext(),
            enabled,
            volume,
            persona,
            speechRate,
            shareRateWithNotifications,
            readDuringDnd
        );
        JSObject ret = new JSObject();
        ret.put("ok", true);
        ret.put("dndActive", NotificationReaderService.isDeviceInDoNotDisturb(getContext()));
        call.resolve(ret);
    }

    @PluginMethod
    public void getRecentNativeNotifications(PluginCall call) {
        List<org.json.JSONObject> stored = NotificationReaderService.getStoredRecentNotifications(getContext());
        JSArray arr = new JSArray();
        for (org.json.JSONObject item : stored) {
            try {
                JSObject jsItem = new JSObject();
                jsItem.put("uniqueKey", item.optString("uniqueKey", ""));
                jsItem.put("notifId", item.optInt("notifId", 0));
                jsItem.put("postTime", item.optLong("postTime", 0L));
                jsItem.put("packageName", item.optString("packageName", ""));
                jsItem.put("appName", item.optString("appName", ""));
                jsItem.put("sender", item.optString("sender", ""));
                jsItem.put("message", item.optString("message", ""));
                jsItem.put("logLine", item.optString("logLine", ""));
                jsItem.put("timestamp", item.optLong("timestamp", 0L));
                arr.put(jsItem);
            } catch (Exception ignored) {
            }
        }
        JSObject ret = new JSObject();
        ret.put("items", arr);
        call.resolve(ret);
    }

    @PluginMethod
    public void speakNativeTts(PluginCall call) {
        String text = call.getString("text", "");
        boolean interruptCurrent = call.getBoolean("interrupt", true);
        if (!text.trim().isEmpty()) {
            AudioCoordinator.getInstance(getContext()).enqueueAssistantSpeech(text.trim(), interruptCurrent);
        }
        JSObject ret = new JSObject();
        ret.put("spoken", !text.trim().isEmpty());
        call.resolve(ret);
    }

    @PluginMethod
    public void stopNativeSpeech(PluginCall call) {
        AudioCoordinator.getInstance(getContext()).stopAllTts();
        JSObject ret = new JSObject();
        ret.put("stopped", true);
        call.resolve(ret);
    }

    @PluginMethod
    public void stopNotificationSpeechOnly(PluginCall call) {
        AudioCoordinator.getInstance(getContext()).stopNotificationTtsOnly();
        JSObject ret = new JSObject();
        ret.put("stopped", true);
        call.resolve(ret);
    }

    @PluginMethod
    public void setJsTtsSpeaking(PluginCall call) {
        boolean speaking = call.getBoolean("speaking", false);
        AudioCoordinator.getInstance(getContext()).setJsTtsSpeaking(speaking);
        JSObject ret = new JSObject();
        ret.put("ok", true);
        call.resolve(ret);
    }

    @PluginMethod
    public void getAudioCoordinatorState(PluginCall call) {
        AudioCoordinator coordinator = AudioCoordinator.getInstance(getContext());
        JSObject ret = new JSObject();
        ret.put("micMode", coordinator.getMicMode().name());
        ret.put("commandMicBusy", coordinator.isCommandMicBusy());
        ret.put("nativeTtsSpeaking", coordinator.isNativeTtsSpeaking());
        ret.put("jsTtsSpeaking", coordinator.isJsTtsSpeaking());
        ret.put("notificationQueueSize", coordinator.getNotificationQueueSize());
        ret.put("assistantQueueSize", coordinator.getAssistantQueueSize());
        ret.put("notificationListenerConnected", NotificationReaderService.isListenerConnected());
        call.resolve(ret);
    }

    private boolean isRoleAssistantHeldInternal() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            try {
                RoleManager rm = getContext().getSystemService(RoleManager.class);
                if (rm != null && rm.isRoleHeld(RoleManager.ROLE_ASSISTANT)) {
                    return true;
                }
            } catch (Exception ignored) {
            }
        }
        return false;
    }

    private String readSecureSettingSafe(String key) {
        try {
            String val = Settings.Secure.getString(getContext().getContentResolver(), key);
            return val != null ? val : "";
        } catch (Exception ignored) {
            return "";
        }
    }

    private boolean isDefaultAssistantHeldInternal() {
        if (isRoleAssistantHeldInternal()) {
            return true;
        }
        String pkg = getContext().getPackageName();
        String assistant = readSecureSettingSafe("assistant");
        String voiceInteraction = readSecureSettingSafe("voice_interaction_service");
        return assistant.contains(pkg) || voiceInteraction.contains(pkg);
    }

    private boolean isHonorOrHuaweiDevice() {
        String manufacturer = Build.MANUFACTURER != null ? Build.MANUFACTURER.toLowerCase(Locale.ROOT) : "";
        String brand = Build.BRAND != null ? Build.BRAND.toLowerCase(Locale.ROOT) : "";
        return manufacturer.contains("honor")
            || manufacturer.contains("huawei")
            || brand.contains("honor")
            || brand.contains("huawei");
    }

    @PluginMethod
    public void isDefaultAssistant(PluginCall call) {
        boolean roleAvailable = false;
        boolean roleHeld = isRoleAssistantHeldInternal();
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            try {
                RoleManager rm = getContext().getSystemService(RoleManager.class);
                roleAvailable = rm != null && rm.isRoleAvailable(RoleManager.ROLE_ASSISTANT);
            } catch (Exception ignored) {
            }
        }
        String assistantSetting = readSecureSettingSafe("assistant");
        String voiceInteractionSetting = readSecureSettingSafe("voice_interaction_service");
        boolean micGranted = getContext().checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED;

        JSObject ret = new JSObject();
        ret.put("isDefault", isDefaultAssistantHeldInternal());
        ret.put("roleAvailable", roleAvailable);
        ret.put("roleHeld", roleHeld);
        ret.put("assistantSetting", assistantSetting);
        ret.put("voiceInteractionSetting", voiceInteractionSetting);
        ret.put("manufacturer", Build.MANUFACTURER != null ? Build.MANUFACTURER : "");
        ret.put("brand", Build.BRAND != null ? Build.BRAND : "");
        ret.put("model", Build.MODEL != null ? Build.MODEL : "");
        ret.put("androidVersion", Build.VERSION.RELEASE != null ? Build.VERSION.RELEASE : "");
        ret.put("sdkInt", Build.VERSION.SDK_INT);
        ret.put("isHonorOrHuawei", isHonorOrHuaweiDevice());
        ret.put("micGranted", micGranted);
        ret.put("batteryIgnored", isBatteryIgnoredInternal());
        ret.put("overlayGranted", isOverlayGrantedInternal());
        ret.put("notificationListenerEnabled", isNotifListenerEnabledInternal());
        call.resolve(ret);
    }

    private boolean tryOpenVoiceInputOrDefaultAppsSettings() {
        Context ctx = getContext();
        String[] actions = new String[]{
            Settings.ACTION_VOICE_INPUT_SETTINGS,
            Settings.ACTION_MANAGE_DEFAULT_APPS_SETTINGS
        };
        for (String action : actions) {
            try {
                Intent intent = new Intent(action);
                intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                if (intent.resolveActivity(ctx.getPackageManager()) != null) {
                    ctx.startActivity(intent);
                    return true;
                }
            } catch (Exception ignored) {
            }
        }
        try {
            Intent details = new Intent(
                Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                Uri.parse("package:" + ctx.getPackageName())
            );
            details.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            ctx.startActivity(details);
            return true;
        } catch (Exception ignored) {
            return false;
        }
    }

    @PluginMethod
    public void requestDefaultAssistantRole(PluginCall call) {
        if (isDefaultAssistantHeldInternal()) {
            JSObject ret = new JSObject();
            ret.put("isDefault", true);
            ret.put("opened", false);
            ret.put("alreadyDefault", true);
            call.resolve(ret);
            return;
        }

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            try {
                RoleManager rm = getContext().getSystemService(RoleManager.class);
                if (rm != null && rm.isRoleAvailable(RoleManager.ROLE_ASSISTANT)) {
                    Intent roleIntent = rm.createRequestRoleIntent(RoleManager.ROLE_ASSISTANT);
                    startActivityForResult(call, roleIntent, "defaultAssistantRoleCallback");
                    return;
                }
            } catch (Exception ignored) {
            }
        }

        boolean opened = tryOpenVoiceInputOrDefaultAppsSettings();
        JSObject ret = new JSObject();
        ret.put("isDefault", isDefaultAssistantHeldInternal());
        ret.put("opened", opened);
        ret.put("usedSettingsScreen", true);
        call.resolve(ret);
    }

    @ActivityCallback
    private void defaultAssistantRoleCallback(PluginCall call, ActivityResult result) {
        if (call == null) return;
        boolean nowDefault = isDefaultAssistantHeldInternal();
        JSObject ret = new JSObject();
        ret.put("isDefault", nowDefault);
        ret.put("opened", true);
        ret.put("cancelled", !nowDefault);
        call.resolve(ret);
    }

    @PluginMethod
    public void openDefaultAssistantSettings(PluginCall call) {
        boolean opened = tryOpenVoiceInputOrDefaultAppsSettings();
        JSObject ret = new JSObject();
        ret.put("opened", opened);
        ret.put("isDefault", isDefaultAssistantHeldInternal());
        call.resolve(ret);
    }

    @PluginMethod
    public void openHonorBackgroundSettings(PluginCall call) {
        Context ctx = getContext();
        PackageManager pm = ctx.getPackageManager();
        String[][] oemTargets = new String[][]{
            {"com.hihonor.systemmanager", "com.hihonor.systemmanager.startupmgr.ui.StartupNormalAppListActivity"},
            {"com.hihonor.systemmanager", "com.hihonor.systemmanager.appcontrol.activity.StartupAppControlActivity"},
            {"com.huawei.systemmanager", "com.huawei.systemmanager.startupmgr.ui.StartupNormalAppListActivity"},
            {"com.huawei.systemmanager", "com.huawei.systemmanager.appcontrol.activity.StartupAppControlActivity"}
        };
        for (String[] pair : oemTargets) {
            try {
                Intent intent = new Intent();
                intent.setComponent(new ComponentName(pair[0], pair[1]));
                intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                if (intent.resolveActivity(pm) != null) {
                    ctx.startActivity(intent);
                    JSObject ret = new JSObject();
                    ret.put("opened", true);
                    ret.put("target", pair[1]);
                    call.resolve(ret);
                    return;
                }
            } catch (Exception ignored) {
            }
        }

        boolean opened = false;
        String fallbackTarget = "battery_optimization_settings";
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            try {
                Intent batIntent = new Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS);
                batIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                if (batIntent.resolveActivity(pm) != null) {
                    ctx.startActivity(batIntent);
                    opened = true;
                }
            } catch (Exception ignored) {
            }
        }
        if (!opened) {
            fallbackTarget = "app_details";
            try {
                Intent appDetails = new Intent(
                    Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                    Uri.parse("package:" + ctx.getPackageName())
                );
                appDetails.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                ctx.startActivity(appDetails);
                opened = true;
            } catch (Exception ignored) {
            }
        }
        JSObject ret = new JSObject();
        ret.put("opened", opened);
        ret.put("target", fallbackTarget);
        call.resolve(ret);
    }

    public static void emitEmbeddedBrowserEvent(JSObject payload) {
        ViLuongBridgePlugin inst = getLiveBridgeInstance();
        if (inst != null && payload != null) {
            try {
                inst.notifyListeners("embeddedBrowserEvent", payload);
            } catch (Throwable ignored) {
            }
        }
    }

    @PluginMethod
    public void openEmbeddedBrowser(PluginCall call) {
        String url = call.getString("url", "");
        int x = call.getInt("x", 0);
        int y = call.getInt("y", 0);
        int width = call.getInt("width", 0);
        int height = call.getInt("height", 0);
        boolean opened = EmbeddedBrowserManager.getInstance().open(getActivity(), url, x, y, width, height);
        JSObject ret = new JSObject();
        ret.put("opened", opened);
        call.resolve(ret);
    }

    @PluginMethod
    public void setEmbeddedBrowserBounds(PluginCall call) {
        int x = call.getInt("x", 0);
        int y = call.getInt("y", 0);
        int width = call.getInt("width", 0);
        int height = call.getInt("height", 0);
        boolean visible = Boolean.TRUE.equals(call.getBoolean("visible", true));
        EmbeddedBrowserManager.getInstance().setBounds(x, y, width, height, visible);
        JSObject ret = new JSObject();
        ret.put("ok", true);
        call.resolve(ret);
    }

    @PluginMethod
    public void goBackEmbeddedBrowser(PluginCall call) {
        boolean navigated = EmbeddedBrowserManager.getInstance().goBackSyncState();
        JSObject ret = new JSObject();
        ret.put("navigated", navigated);
        call.resolve(ret);
    }

    @PluginMethod
    public void goForwardEmbeddedBrowser(PluginCall call) {
        EmbeddedBrowserManager.getInstance().goForward();
        JSObject ret = new JSObject();
        ret.put("ok", true);
        call.resolve(ret);
    }

    @PluginMethod
    public void reloadEmbeddedBrowser(PluginCall call) {
        EmbeddedBrowserManager.getInstance().reload();
        JSObject ret = new JSObject();
        ret.put("ok", true);
        call.resolve(ret);
    }

    @PluginMethod
    public void closeEmbeddedBrowser(PluginCall call) {
        EmbeddedBrowserManager.getInstance().close();
        JSObject ret = new JSObject();
        ret.put("closed", true);
        call.resolve(ret);
    }

    @PluginMethod
    public void openOfficialAppOrWeb(PluginCall call) {
        String packageName = call.getString("packageName", "");
        String url = call.getString("url", "");
        boolean opened = EmbeddedBrowserManager.openOfficialAppOrWeb(getActivity(), packageName, url);
        JSObject ret = new JSObject();
        ret.put("opened", opened);
        call.resolve(ret);
    }
}
