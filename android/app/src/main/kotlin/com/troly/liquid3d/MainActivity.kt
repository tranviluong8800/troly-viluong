package com.troly.liquid3d

import android.app.StatusBarManager
import android.bluetooth.BluetoothAdapter
import android.bluetooth.BluetoothManager
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.drawable.BitmapDrawable
import android.graphics.drawable.Drawable
import android.graphics.drawable.Icon
import android.media.AudioManager
import android.net.Uri
import android.net.wifi.WifiManager
import android.os.Build
import android.os.Bundle
import android.provider.Settings
import android.text.TextUtils
import android.util.Base64
import android.view.WindowManager
import androidx.core.content.ContextCompat
import io.flutter.embedding.android.FlutterActivity
import io.flutter.embedding.engine.FlutterEngine
import io.flutter.plugin.common.EventChannel
import io.flutter.plugin.common.MethodCall
import io.flutter.plugin.common.MethodChannel
import java.io.ByteArrayOutputStream

class MainActivity : FlutterActivity() {
    private val METHOD_CHANNEL = "com.troly.liquid3d/native"
    private val EVENT_CHANNEL = "com.troly.liquid3d/events"

    private var eventSink: EventChannel.EventSink? = null

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O_MR1) {
            setShowWhenLocked(true)
            setTurnScreenOn(true)
        } else {
            @Suppress("DEPRECATION")
            window.addFlags(
                WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED or
                    WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON or
                    WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON
            )
        }
        NativeTtsEngine.init(this)
    }

    override fun configureFlutterEngine(flutterEngine: FlutterEngine) {
        super.configureFlutterEngine(flutterEngine)

        EventChannel(flutterEngine.dartExecutor.binaryMessenger, EVENT_CHANNEL).setStreamHandler(
            object : EventChannel.StreamHandler {
                override fun onListen(arguments: Any?, events: EventChannel.EventSink?) {
                    eventSink = events
                    AssistantForegroundService.eventCallback = { type, payload ->
                        runOnUiThread {
                            eventSink?.success(mapOf("type" to type, "payload" to payload))
                        }
                    }
                }

                override fun onCancel(arguments: Any?) {
                    eventSink = null
                    AssistantForegroundService.eventCallback = null
                }
            }
        )

        MethodChannel(flutterEngine.dartExecutor.binaryMessenger, METHOD_CHANNEL).setMethodCallHandler { call, result ->
            handleMethodCall(call, result)
        }
    }

    override fun onResume() {
        super.onResume()
        val prefs = getSharedPreferences(AssistantQuickSettingsTileService.PREFS_NAME, Context.MODE_PRIVATE)
        val tileEnabled = prefs.getBoolean(AssistantQuickSettingsTileService.KEY_ASSISTANT_TILE_ENABLED, false)
        val tileAdded = prefs.getBoolean(AssistantQuickSettingsTileService.KEY_QS_TILE_ADDED, false)
        eventSink?.success(
            mapOf(
                "type" to "qs_tile_sync",
                "payload" to mapOf("enabled" to tileEnabled, "added" to tileAdded)
            )
        )
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        val isFromQsLongPress = intent.action == "android.service.quicksettings.action.QS_TILE_PREFERENCES"
        val openTab = intent.getIntExtra("open_tab", if (isFromQsLongPress) 3 else -1)
        val hotword = intent.getBooleanExtra("hotword_triggered", false)
        if (openTab >= 0 || hotword || isFromQsLongPress) {
            eventSink?.success(
                mapOf(
                    "type" to "open_tab",
                    "payload" to mapOf("tab" to (if (openTab > 0) openTab else 3), "hotword" to hotword)
                )
            )
        }
    }

    private fun handleMethodCall(call: MethodCall, result: MethodChannel.Result) {
        when (call.method) {
            "getInstalledApps" -> {
                Thread {
                    val apps = fetchInstalledApps()
                    runOnUiThread { result.success(apps) }
                }.start()
            }
            "checkNativePermissions" -> {
                result.success(
                    mapOf(
                        "overlay" to Settings.canDrawOverlays(this),
                        "notificationListener" to isNotificationListenerEnabled(),
                        "batteryIgnored" to ChineseRomHelper.isIgnoringBatteryOptimizations(this),
                        "serviceRunning" to AssistantForegroundService.isRunning
                    )
                )
            }
            "openOverlaySettings" -> {
                val intent = Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION, Uri.parse("package:$packageName")).apply {
                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                }
                startActivity(intent)
                result.success(true)
            }
            "openNotificationListenerSettings" -> {
                startActivity(Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS).apply {
                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                })
                result.success(true)
            }
            "openBatteryWhitelist" -> {
                val oem = ChineseRomHelper.openChineseOemAutoStart(this)
                result.success(oem)
            }
            "requestIgnoreBattery" -> {
                result.success(ChineseRomHelper.requestIgnoreBatteryOptimizations(this))
            }
            "startBackgroundService" -> {
                val svc = Intent(this, AssistantForegroundService::class.java)
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    startForegroundService(svc)
                } else {
                    startService(svc)
                }
                result.success(true)
            }
            "stopBackgroundService" -> {
                stopService(Intent(this, AssistantForegroundService::class.java))
                result.success(true)
            }
            "updateHotwordConfig" -> {
                val intent = Intent(this, AssistantForegroundService::class.java).apply {
                    action = AssistantForegroundService.ACTION_UPDATE_CONFIG
                }
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) startForegroundService(intent) else startService(intent)
                result.success(true)
            }
            "showFloatingBubble" -> {
                val listening = call.argument<Boolean>("listening") ?: false
                val intent = Intent(this, FloatingBubbleService::class.java).apply {
                    action = FloatingBubbleService.ACTION_SHOW
                    putExtra("listening", listening)
                }
                startService(intent)
                result.success(true)
            }
            "hideFloatingBubble" -> {
                val intent = Intent(this, FloatingBubbleService::class.java).apply {
                    action = FloatingBubbleService.ACTION_HIDE
                }
                startService(intent)
                result.success(true)
            }
            "setBubbleListening" -> {
                val listening = call.argument<Boolean>("listening") ?: false
                val intent = Intent(this, FloatingBubbleService::class.java).apply {
                    action = FloatingBubbleService.ACTION_SET_LISTENING
                    putExtra("listening", listening)
                }
                startService(intent)
                result.success(true)
            }
            "showMusicIsland" -> {
                val title = call.argument<String>("title") ?: "Đang phát nhạc"
                val playing = call.argument<Boolean>("playing") ?: true
                val intent = Intent(this, FloatingBubbleService::class.java).apply {
                    action = FloatingBubbleService.ACTION_SHOW_MUSIC_ISLAND
                    putExtra("title", title)
                    putExtra("playing", playing)
                }
                startService(intent)
                result.success(true)
            }
            "hideMusicIsland" -> {
                val intent = Intent(this, FloatingBubbleService::class.java).apply {
                    action = FloatingBubbleService.ACTION_HIDE_MUSIC_ISLAND
                }
                startService(intent)
                result.success(true)
            }
            "speakIndependent" -> {
                val text = call.argument<String>("text") ?: ""
                val normalize = call.argument<Boolean>("normalize") ?: true
                val interrupt = call.argument<Boolean>("interrupt") ?: false
                NativeTtsEngine.speak(this, text, normalize, interrupt)
                result.success(true)
            }
            "updateTtsSettings" -> {
                val vol = (call.argument<Double>("volume") ?: 0.9).toFloat()
                val rate = (call.argument<Double>("rate") ?: 1.0).toFloat()
                val pitch = (call.argument<Double>("pitch") ?: 1.0).toFloat()
                NativeTtsEngine.updateSettings(this, vol, rate, pitch)
                result.success(true)
            }
            "stopSpeaking" -> {
                NativeTtsEngine.stop()
                result.success(true)
            }
            "normalizeForSpeech" -> {
                val text = call.argument<String>("text") ?: ""
                result.success(VietnameseSpeechNormalizer.normalizeForSpeech(text))
            }
            "controlWifi" -> {
                val enable = call.argument<Boolean>("enable") ?: true
                result.success(toggleWifi(enable))
            }
            "controlBluetooth" -> {
                val enable = call.argument<Boolean>("enable") ?: true
                result.success(toggleBluetooth(enable))
            }
            "setSystemVolume" -> {
                val percent = call.argument<Int>("percent") ?: 60
                val am = getSystemService(Context.AUDIO_SERVICE) as AudioManager
                val max = am.getStreamMaxVolume(AudioManager.STREAM_MUSIC)
                val target = ((max * percent) / 100.0).toInt().coerceIn(0, max)
                am.setStreamVolume(AudioManager.STREAM_MUSIC, target, AudioManager.FLAG_SHOW_UI)
                result.success(true)
            }
            "openAppByName" -> {
                val query = call.argument<String>("name")?.lowercase()?.trim() ?: ""
                result.success(launchAppMatching(query))
            }
            "makePhoneCall" -> {
                val phone = call.argument<String>("phone") ?: ""
                val intent = Intent(Intent.ACTION_CALL, Uri.parse("tel:$phone")).apply {
                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                }
                try {
                    startActivity(intent)
                    result.success(true)
                } catch (_: Exception) {
                    val dial = Intent(Intent.ACTION_DIAL, Uri.parse("tel:$phone")).apply {
                        addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                    }
                    startActivity(dial)
                    result.success(false)
                }
            }
            "composeSms" -> {
                val phone = call.argument<String>("phone") ?: ""
                val body = call.argument<String>("body") ?: ""
                val intent = Intent(Intent.ACTION_SENDTO, Uri.parse("smsto:$phone")).apply {
                    putExtra("sms_body", body)
                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                }
                startActivity(intent)
                result.success(true)
            }
            "openSystemSetting" -> {
                val target = call.argument<String>("target")?.lowercase() ?: ""
                val action = when {
                    target.contains("wifi") -> Settings.ACTION_WIFI_SETTINGS
                    target.contains("bluetooth") -> Settings.ACTION_BLUETOOTH_SETTINGS
                    target.contains("vị trí") || target.contains("gps") || target.contains("location") -> Settings.ACTION_LOCATION_SOURCE_SETTINGS
                    target.contains("màn hình") || target.contains("display") -> Settings.ACTION_DISPLAY_SETTINGS
                    target.contains("âm thanh") || target.contains("sound") -> Settings.ACTION_SOUND_SETTINGS
                    target.contains("pin") || target.contains("battery") -> Settings.ACTION_BATTERY_SAVER_SETTINGS
                    else -> Settings.ACTION_SETTINGS
                }
                startActivity(Intent(action).apply { addFlags(Intent.FLAG_ACTIVITY_NEW_TASK) })
                result.success(true)
            }
            "openExternalUrl" -> {
                val url = call.argument<String>("url") ?: "https://www.youtube.com"
                val intent = Intent(Intent.ACTION_VIEW, Uri.parse(url)).apply {
                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                }
                startActivity(intent)
                result.success(true)
            }
            "openAccessibilitySettings" -> {
                startActivity(Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS).apply {
                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                })
                result.success(true)
            }
            "openAppDetailsSettings" -> {
                val intent = Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:$packageName")).apply {
                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                }
                startActivity(intent)
                result.success(true)
            }
            "syncAssistantTile" -> {
                val enabled = call.argument<Boolean>("enabled") ?: false
                AssistantQuickSettingsTileService.setAssistantEnabled(this, enabled)
                val svc = Intent(this, AssistantForegroundService::class.java).apply {
                    action = if (enabled) {
                        AssistantForegroundService.ACTION_ENABLE_FROM_TILE
                    } else {
                        AssistantForegroundService.ACTION_DISABLE_FROM_TILE
                    }
                }
                try {
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                        startForegroundService(svc)
                    } else {
                        startService(svc)
                    }
                } catch (_: Exception) {
                }
                result.success(true)
            }
            "setQuickSettingsTileVisible" -> {
                val visible = call.argument<Boolean>("visible") ?: true
                val prefs = getSharedPreferences(AssistantQuickSettingsTileService.PREFS_NAME, Context.MODE_PRIVATE)
                prefs.edit().putBoolean(AssistantQuickSettingsTileService.KEY_QS_TILE_VISIBLE, visible).apply()
                val cn = ComponentName(this, AssistantQuickSettingsTileService::class.java)
                val newState = if (visible) {
                    PackageManager.COMPONENT_ENABLED_STATE_ENABLED
                } else {
                    PackageManager.COMPONENT_ENABLED_STATE_DISABLED
                }
                packageManager.setComponentEnabledSetting(cn, newState, PackageManager.DONT_KILL_APP)
                if (visible) {
                    AssistantQuickSettingsTileService.refreshTile(this)
                }
                result.success(true)
            }
            "requestAddQuickSettingsTile" -> {
                val prefs = getSharedPreferences(AssistantQuickSettingsTileService.PREFS_NAME, Context.MODE_PRIVATE)
                prefs.edit().putBoolean(AssistantQuickSettingsTileService.KEY_QS_TILE_VISIBLE, true).apply()
                val cn = ComponentName(this, AssistantQuickSettingsTileService::class.java)
                packageManager.setComponentEnabledSetting(
                    cn,
                    PackageManager.COMPONENT_ENABLED_STATE_ENABLED,
                    PackageManager.DONT_KILL_APP
                )
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                    try {
                        val sbm = getSystemService(StatusBarManager::class.java)
                        sbm.requestAddTileService(
                            cn,
                            "Trợ Lý Liquid",
                            Icon.createWithResource(this, R.drawable.ic_qs_mic_on),
                            ContextCompat.getMainExecutor(this)
                        ) { resCode ->
                            val addedNow = resCode == StatusBarManager.TILE_ADD_REQUEST_RESULT_TILE_ADDED ||
                                resCode == StatusBarManager.TILE_ADD_REQUEST_RESULT_TILE_ALREADY_ADDED
                            if (addedNow) {
                                prefs.edit().putBoolean(AssistantQuickSettingsTileService.KEY_QS_TILE_ADDED, true).apply()
                            }
                            eventSink?.success(
                                mapOf(
                                    "type" to "qs_tile_status",
                                    "payload" to mapOf("added" to addedNow, "enabled" to AssistantQuickSettingsTileService.isAssistantEnabled(this))
                                )
                            )
                        }
                        result.success("prompted")
                    } catch (_: Exception) {
                        result.success("manual")
                    }
                } else {
                    result.success("manual")
                }
            }
            "getQuickSettingsTileStatus" -> {
                val prefs = getSharedPreferences(AssistantQuickSettingsTileService.PREFS_NAME, Context.MODE_PRIVATE)
                result.success(
                    mapOf(
                        "visible" to prefs.getBoolean(AssistantQuickSettingsTileService.KEY_QS_TILE_VISIBLE, true),
                        "added" to prefs.getBoolean(AssistantQuickSettingsTileService.KEY_QS_TILE_ADDED, false),
                        "enabled" to prefs.getBoolean(AssistantQuickSettingsTileService.KEY_ASSISTANT_TILE_ENABLED, false)
                    )
                )
            }
            "saveApiKeysConfig" -> {
                @Suppress("UNCHECKED_CAST")
                val slots = call.argument<List<Map<String, Any?>>>("slots") ?: emptyList()
                val routingMode = call.argument<String>("routingMode") ?: "priority"
                ApiKeyManager.saveConfig(this, slots, routingMode)
                result.success(true)
            }
            "resetApiKeyStatuses" -> {
                val updated = ApiKeyManager.resetAllStatuses(this)
                result.success(updated)
            }
            "checkApiKeyStatus" -> {
                @Suppress("UNCHECKED_CAST")
                val slotMap = call.argument<Map<String, Any?>>("slot") ?: emptyMap()
                Thread {
                    val res = ApiKeyManager.checkSingleKey(slotMap)
                    runOnUiThread { result.success(res) }
                }.start()
            }
            "callAiWithFailover" -> {
                val prompt = call.argument<String>("prompt") ?: ""
                @Suppress("UNCHECKED_CAST")
                val slots = call.argument<List<Map<String, Any?>>>("slots")
                val routingMode = call.argument<String>("routingMode")
                Thread {
                    val res = ApiKeyManager.callAiWithFailover(this, prompt, slots, routingMode)
                    runOnUiThread { result.success(res) }
                }.start()
            }
            else -> result.notImplemented()
        }
    }

    private fun isNotificationListenerEnabled(): Boolean {
        val flat = Settings.Secure.getString(contentResolver, "enabled_notification_listeners")
        if (!TextUtils.isEmpty(flat)) {
            val names = flat.split(":")
            for (name in names) {
                val cn = ComponentName.unflattenFromString(name)
                if (cn != null && TextUtils.equals(packageName, cn.packageName)) {
                    return true
                }
            }
        }
        return false
    }

    private fun toggleWifi(enable: Boolean): String {
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            val panel = Intent(Settings.Panel.ACTION_WIFI).apply {
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            startActivity(panel)
            "panel_opened"
        } else {
            @Suppress("DEPRECATION")
            val wm = applicationContext.getSystemService(Context.WIFI_SERVICE) as WifiManager
            @Suppress("DEPRECATION")
            wm.isWifiEnabled = enable
            "toggled"
        }
    }

    private fun toggleBluetooth(enable: Boolean): String {
        return try {
            val bm = getSystemService(Context.BLUETOOTH_SERVICE) as BluetoothManager
            val adapter: BluetoothAdapter? = bm.adapter
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU && adapter != null) {
                @Suppress("DEPRECATION")
                if (enable) adapter.enable() else adapter.disable()
                "toggled"
            } else {
                startActivity(Intent(Settings.ACTION_BLUETOOTH_SETTINGS).apply {
                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                })
                "settings_opened"
            }
        } catch (_: Exception) {
            startActivity(Intent(Settings.ACTION_BLUETOOTH_SETTINGS).apply {
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            })
            "settings_opened"
        }
    }

    private fun launchAppMatching(query: String): Boolean {
        val pm = packageManager
        val intent = Intent(Intent.ACTION_MAIN).apply { addCategory(Intent.CATEGORY_LAUNCHER) }
        val resolveInfos = pm.queryIntentActivities(intent, 0)
        for (ri in resolveInfos) {
            val label = ri.loadLabel(pm).toString().lowercase()
            val pkg = ri.activityInfo.packageName.lowercase()
            if (label.contains(query) || pkg.contains(query)) {
                val launch = pm.getLaunchIntentForPackage(ri.activityInfo.packageName)
                if (launch != null) {
                    launch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                    startActivity(launch)
                    return true
                }
            }
        }
        return false
    }

    private fun fetchInstalledApps(): List<Map<String, Any>> {
        val pm = packageManager
        val launcherIntent = Intent(Intent.ACTION_MAIN).apply { addCategory(Intent.CATEGORY_LAUNCHER) }
        val resolved = pm.queryIntentActivities(launcherIntent, PackageManager.MATCH_ALL)
        val seen = mutableSetOf<String>()
        val results = mutableListOf<Map<String, Any>>()

        for (ri in resolved) {
            val pkg = ri.activityInfo.packageName
            if (pkg == packageName || seen.contains(pkg)) continue
            seen.add(pkg)
            val label = ri.loadLabel(pm).toString()
            val iconBase64 = drawableToBase64(ri.loadIcon(pm))
            results.add(
                mapOf(
                    "packageName" to pkg,
                    "appName" to label,
                    "iconBase64" to iconBase64
                )
            )
        }
        return results.sortedBy { (it["appName"] as String).lowercase() }
    }

    private fun drawableToBase64(drawable: Drawable): String {
        val bitmap = if (drawable is BitmapDrawable && drawable.bitmap != null) {
            drawable.bitmap
        } else {
            val bmp = Bitmap.createBitmap(64, 64, Bitmap.Config.ARGB_8888)
            val canvas = Canvas(bmp)
            drawable.setBounds(0, 0, canvas.width, canvas.height)
            drawable.draw(canvas)
            bmp
        }
        val scaled = Bitmap.createScaledBitmap(bitmap, 64, 64, true)
        val out = ByteArrayOutputStream()
        scaled.compress(Bitmap.CompressFormat.PNG, 85, out)
        return Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP)
    }
}
