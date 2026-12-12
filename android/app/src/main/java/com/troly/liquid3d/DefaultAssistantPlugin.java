package com.troly.liquid3d;

import android.Manifest;
import android.app.Activity;
import android.app.KeyguardManager;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.os.Build;

import androidx.activity.result.ActivityResult;
import androidx.core.content.ContextCompat;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.util.HashMap;
import java.util.Map;

@CapacitorPlugin(name = "DefaultAssistant")
public class DefaultAssistantPlugin extends Plugin {

    private JSObject buildStatusObject(Context ctx) {
        JSObject ret = new JSObject();
        if (ctx == null) {
            ret.put("isDefaultAssistant", false);
            ret.put("isDeviceLocked", false);
            return ret;
        }
        boolean isDefault = ChineseRomHelper.INSTANCE.isDefaultAssistantApp(ctx);
        boolean roleAvailable = ChineseRomHelper.INSTANCE.isAssistantRoleAvailable(ctx);
        boolean isLocked = ChineseRomHelper.INSTANCE.isDeviceLocked(ctx);
        boolean hasMic = ContextCompat.checkSelfPermission(ctx, Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED;
        boolean batteryIgnored = ChineseRomHelper.INSTANCE.isIgnoringBatteryOptimizations(ctx);
        boolean notifEnabled = ChineseRomHelper.INSTANCE.isNotificationListenerEnabled(ctx);
        boolean isHonor = ChineseRomHelper.INSTANCE.isHonorOrMagicOs();

        SharedPreferences prefs = ctx.getSharedPreferences(NativeTtsEngine.PREFS_NAME, Context.MODE_PRIVATE);
        boolean lockscreenAssistant = prefs.getBoolean("lockscreen_assistant", true);
        boolean hotwordEnabled = AssistantForegroundService.Companion.isHotwordEnabledPref(ctx);

        ret.put("isDefaultAssistant", isDefault);
        ret.put("roleAvailable", roleAvailable);
        ret.put("isDeviceLocked", isLocked);
        ret.put("keyguardLocked", isLocked);
        ret.put("hasMicPermission", hasMic);
        ret.put("batteryIgnored", batteryIgnored);
        ret.put("notificationListenerEnabled", notifEnabled);
        ret.put("lockscreenAssistantEnabled", lockscreenAssistant);
        ret.put("hotwordEnabled", hotwordEnabled);
        ret.put("manufacturer", Build.MANUFACTURER != null ? Build.MANUFACTURER : "");
        ret.put("brand", Build.BRAND != null ? Build.BRAND : "");
        ret.put("sdkInt", Build.VERSION.SDK_INT);
        ret.put("isHonorOrMagicOs", isHonor);
        return ret;
    }

    @PluginMethod
    public void getDefaultAssistantStatus(PluginCall call) {
        call.resolve(buildStatusObject(getContext()));
    }

    @PluginMethod
    public void openDefaultAssistantSettings(PluginCall call) {
        Context ctx = getContext();
        if (ctx == null) {
            call.resolve(new JSObject().put("ok", false));
            return;
        }
        boolean opened = ChineseRomHelper.INSTANCE.openDefaultAssistantSettings(ctx);
        call.resolve(new JSObject().put("ok", opened));
    }

    @PluginMethod
    public void requestDefaultAssistantRole(PluginCall call) {
        Context ctx = getContext();
        if (ctx == null) {
            call.resolve(new JSObject().put("ok", false).put("isDefaultAssistant", false));
            return;
        }
        if (ChineseRomHelper.INSTANCE.isDefaultAssistantApp(ctx)) {
            JSObject res = buildStatusObject(ctx);
            res.put("ok", true);
            res.put("mode", "already_default");
            call.resolve(res);
            return;
        }
        Intent roleIntent = ChineseRomHelper.INSTANCE.createDefaultAssistantRoleIntent(ctx);
        if (roleIntent != null && getActivity() != null) {
            try {
                startActivityForResult(call, roleIntent, "handleRoleRequestResult");
                return;
            } catch (Exception ignored) {
            }
        }
        boolean opened = ChineseRomHelper.INSTANCE.openDefaultAssistantSettings(ctx);
        JSObject res = buildStatusObject(ctx);
        res.put("ok", opened);
        res.put("mode", "settings_opened");
        call.resolve(res);
    }

    @ActivityCallback
    private void handleRoleRequestResult(PluginCall call, ActivityResult result) {
        if (call == null) return;
        Context ctx = getContext();
        JSObject res = buildStatusObject(ctx);
        res.put("ok", true);
        res.put("mode", "role_prompt");
        res.put("accepted", result != null && result.getResultCode() == Activity.RESULT_OK);
        call.resolve(res);
    }

    @PluginMethod
    public void getDeviceLockState(PluginCall call) {
        Context ctx = getContext();
        boolean locked = ctx != null && ChineseRomHelper.INSTANCE.isDeviceLocked(ctx);
        call.resolve(new JSObject().put("isDeviceLocked", locked).put("keyguardLocked", locked));
    }

    @PluginMethod
    public void requestUnlockDevice(PluginCall call) {
        Activity activity = getActivity();
        Context ctx = getContext();
        if (activity == null || ctx == null) {
            call.resolve(new JSObject().put("unlocked", false));
            return;
        }
        if (!ChineseRomHelper.INSTANCE.isDeviceLocked(ctx)) {
            emitLockState(false);
            call.resolve(new JSObject().put("unlocked", true));
            return;
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            KeyguardManager km = (KeyguardManager) ctx.getSystemService(Context.KEYGUARD_SERVICE);
            if (km != null) {
                activity.runOnUiThread(() -> {
                    try {
                        km.requestDismissKeyguard(activity, new KeyguardManager.KeyguardDismissCallback() {
                            @Override
                            public void onDismissSucceeded() {
                                emitLockState(false);
                                call.resolve(new JSObject().put("unlocked", true));
                            }

                            @Override
                            public void onDismissCancelled() {
                                boolean stillLocked = ChineseRomHelper.INSTANCE.isDeviceLocked(ctx);
                                emitLockState(stillLocked);
                                call.resolve(new JSObject().put("unlocked", !stillLocked));
                            }

                            @Override
                            public void onDismissError() {
                                boolean stillLocked = ChineseRomHelper.INSTANCE.isDeviceLocked(ctx);
                                emitLockState(stillLocked);
                                call.resolve(new JSObject().put("unlocked", !stillLocked));
                            }
                        });
                    } catch (Exception ex) {
                        call.resolve(new JSObject().put("unlocked", false));
                    }
                });
                return;
            }
        }
        call.resolve(new JSObject().put("unlocked", false));
    }

    private void emitLockState(boolean locked) {
        Map<String, Object> payload = new HashMap<>();
        payload.put("isDeviceLocked", locked);
        payload.put("keyguardLocked", locked);
        ViLuongBridgePlugin.dispatchIntentEvent("device_lock_state", payload);
    }
}
