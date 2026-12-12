package com.troly.liquid3d

import android.Manifest
import android.app.*
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.hardware.camera2.CameraCharacteristics
import android.hardware.camera2.CameraManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import android.os.SystemClock
import android.os.VibrationEffect
import android.os.Vibrator
import android.os.VibratorManager
import android.provider.Settings
import android.speech.RecognitionListener
import android.speech.RecognitionService
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat
import org.json.JSONArray
import org.json.JSONObject
import java.text.Normalizer
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.concurrent.Executors

class AssistantForegroundService : Service() {

    companion object {
        const val CHANNEL_ID = "troly_247_channel"
        const val NOTIF_ID = 3001
        const val KEY_HOTWORD_ENABLED = "hotword_enabled"
        const val KEY_BUBBLE_ENABLED = "bubble_enabled"
        const val KEY_BACKGROUND_PERSISTENT = "background_service_persistent"
        const val KEY_BACKGROUND_STARTED_AT = "background_service_started_at"
        const val KEY_BACKGROUND_HEARTBEAT_AT = "background_service_heartbeat_at"
        const val KEY_BACKGROUND_RESTART_COUNT = "background_service_restart_count"
        const val KEY_PENDING_VOICE_TURNS = "pending_voice_turns"

        const val ACTION_UPDATE_CONFIG = "com.troly.liquid3d.UPDATE_HOTWORD"
        const val ACTION_START_HOTWORD = "com.troly.liquid3d.START_HOTWORD"
        const val ACTION_STOP_HOTWORD = "com.troly.liquid3d.STOP_HOTWORD"
        const val ACTION_PAUSE_FOR_SPEECH = "com.troly.liquid3d.PAUSE_FOR_SPEECH"
        const val ACTION_RESUME_AFTER_SPEECH = "com.troly.liquid3d.RESUME_AFTER_SPEECH"
        const val ACTION_ENABLE_FROM_TILE = "com.troly.liquid3d.ENABLE_FROM_TILE"
        const val ACTION_DISABLE_FROM_TILE = "com.troly.liquid3d.DISABLE_FROM_TILE"
        const val ACTION_TOGGLE_HOTWORD_FROM_NOTIF = "com.troly.liquid3d.TOGGLE_HOTWORD_FROM_NOTIF"
        const val ACTION_RESTORE_PERSISTENT_STATE = "com.troly.liquid3d.RESTORE_PERSISTENT_STATE"
        const val ACTION_STOP_SERVICE = "com.troly.liquid3d.STOP_BACKGROUND_SERVICE"
        const val ACTION_TRIGGER_ASSIST_WAKE = "com.troly.liquid3d.TRIGGER_ASSIST_WAKE"

        private const val COMMAND_TIMEOUT_MS = 6000L
        private const val POST_SPEECH_AUTO_HIDE_MS = 5000L
        private const val MAX_PENDING_TURNS = 20

        var eventCallback: ((String, Map<String, Any?>) -> Unit)? = null
        @Volatile
        var isRunning = false
        @Volatile
        var isHotwordActive = false

        @Volatile
        private var activeInstance: AssistantForegroundService? = null

        fun isPersistentBackgroundEnabled(context: Context): Boolean {
            val prefs = context.getSharedPreferences(NativeTtsEngine.PREFS_NAME, Context.MODE_PRIVATE)
            if (prefs.contains(KEY_BACKGROUND_PERSISTENT)) {
                return prefs.getBoolean(KEY_BACKGROUND_PERSISTENT, true)
            }
            return prefs.getBoolean("lockscreen_assistant", true) || isHotwordEnabledPref(context)
        }

        fun setPersistentBackgroundEnabled(context: Context, enabled: Boolean) {
            val prefs = context.getSharedPreferences(NativeTtsEngine.PREFS_NAME, Context.MODE_PRIVATE)
            prefs.edit().putBoolean(KEY_BACKGROUND_PERSISTENT, enabled).apply()
        }

        fun isBubbleEnabledPref(context: Context): Boolean {
            val prefs = context.getSharedPreferences(NativeTtsEngine.PREFS_NAME, Context.MODE_PRIVATE)
            return prefs.getBoolean(KEY_BUBBLE_ENABLED, true)
        }

        fun setBubbleEnabledPref(context: Context, enabled: Boolean) {
            val prefs = context.getSharedPreferences(NativeTtsEngine.PREFS_NAME, Context.MODE_PRIVATE)
            prefs.edit().putBoolean(KEY_BUBBLE_ENABLED, enabled).apply()
            if (!enabled) {
                cancelActiveWakeSession(context, hideBubble = true)
            }
        }

        fun ensureRunningIfPersistent(context: Context, source: String = "app"): Boolean {
            val persistent = isPersistentBackgroundEnabled(context)
            val hotwordOn = isHotwordEnabledPref(context)
            val lockscreenOn = context.getSharedPreferences(NativeTtsEngine.PREFS_NAME, Context.MODE_PRIVATE)
                .getBoolean("lockscreen_assistant", true)
            if (!persistent && !hotwordOn && !lockscreenOn) {
                return false
            }
            return try {
                val svc = Intent(context, AssistantForegroundService::class.java).apply {
                    action = ACTION_RESTORE_PERSISTENT_STATE
                    putExtra("restore_source", source)
                }
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    context.startForegroundService(svc)
                } else {
                    context.startService(svc)
                }
                true
            } catch (_: Throwable) {
                false
            }
        }

        fun isHotwordEnabledPref(context: Context): Boolean {
            val prefs = context.getSharedPreferences(NativeTtsEngine.PREFS_NAME, Context.MODE_PRIVATE)
            return if (prefs.contains(KEY_HOTWORD_ENABLED)) {
                prefs.getBoolean(KEY_HOTWORD_ENABLED, false)
            } else {
                prefs.getBoolean(AssistantQuickSettingsTileService.KEY_ASSISTANT_TILE_ENABLED, false)
            }
        }

        fun setHotwordEnabledPref(context: Context, enabled: Boolean, syncTile: Boolean = true) {
            val prefs = context.getSharedPreferences(NativeTtsEngine.PREFS_NAME, Context.MODE_PRIVATE)
            val editor = prefs.edit().putBoolean(KEY_HOTWORD_ENABLED, enabled)
            if (enabled) {
                editor.putBoolean(KEY_BACKGROUND_PERSISTENT, true)
            }
            if (syncTile) {
                editor.putBoolean(AssistantQuickSettingsTileService.KEY_ASSISTANT_TILE_ENABLED, enabled)
            }
            editor.apply()
            if (syncTile) {
                AssistantQuickSettingsTileService.refreshTile(context)
            }
        }

        fun pauseHotwordForTtsImmediate() {
            val svc = activeInstance ?: return
            svc.pausedForTtsSpeech = true
            svc.stopHotwordRecognizerNow()
        }

        fun pauseHotwordForCommandImmediate() {
            val svc = activeInstance ?: return
            svc.pausedForForegroundSpeech = true
            svc.stopHotwordRecognizerNow()
        }

        fun resumeHotwordAfterTts(context: Context) {
            val svc = activeInstance ?: return
            svc.pausedForTtsSpeech = false
            svc.loadHotwordPrefs()
            if (svc.hotwordDesired &&
                svc.activeWakeSessionId == 0L &&
                !svc.pausedForForegroundSpeech &&
                svc.hasMicPermission() &&
                AudioCoordinator.canHotwordServiceRecognize(context)
            ) {
                svc.errorBackoffIndex = 0
                svc.scheduleRecognizerStart(180L)
            }
        }

        fun notifyAssistantTtsFinished() {
            val svc = activeInstance ?: return
            svc.onCoordinatorAssistantSpeechFinished()
        }

        fun cancelActiveWakeSession(context: Context, hideBubble: Boolean = true) {
            val svc = activeInstance
            if (svc != null) {
                svc.finishWakeSession(
                    sessionId = svc.activeWakeSessionId,
                    hideBubble = hideBubble,
                    resumeHotword = true,
                    reason = "cancelled"
                )
            } else if (hideBubble) {
                try {
                    val hideIntent = Intent(context, FloatingBubbleService::class.java).apply {
                        action = FloatingBubbleService.ACTION_HIDE
                        putExtra("force", true)
                    }
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                        context.startForegroundService(hideIntent)
                    } else {
                        context.startService(hideIntent)
                    }
                } catch (_: Exception) {
                }
            }
        }
    }

    private enum class WakeSessionStage {
        IDLE,
        GREETING_TTS,
        CAPTURING_COMMAND,
        THINKING_AI,
        SPEAKING_REPLY,
        POST_REPLY_GRACE
    }

    private val mainHandler = Handler(Looper.getMainLooper())
    private val aiExecutor = Executors.newSingleThreadExecutor()
    private var wakeLock: PowerManager.WakeLock? = null
    private var speechRecognizer: SpeechRecognizer? = null
    private var commandRecognizer: SpeechRecognizer? = null

    private var hotwordPhrase = "ok trợ lý"
    private var lockscreenEnabled = true
    private var hotwordDesired = false
    private var bubbleEnabled = true

    @Volatile
    private var pausedForForegroundSpeech = false
    @Volatile
    private var pausedForTtsSpeech = false

    private var restartRunnable: Runnable? = null
    private var heartbeatRunnable: Runnable? = null
    private var ttsWaitFallbackRunnable: Runnable? = null
    private var commandTimeoutRunnable: Runnable? = null
    private var speakingGraceRunnable: Runnable? = null

    @Volatile
    private var wakeSessionSeq = 0L
    @Volatile
    private var activeWakeSessionId = 0L
    @Volatile
    private var wakeStage = WakeSessionStage.IDLE

    private var lastHotwordTriggerAt = 0L
    private val backoffStepsMs = longArrayOf(650L, 1500L, 3000L)
    private var errorBackoffIndex = 0
    private val heartbeatIntervalMs = 4 * 60 * 1000L

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        activeInstance = this
        isRunning = true
        createChannel()
        loadHotwordPrefs()
        recordServiceStarted()
        val initialSubtitle = if (hotwordDesired) {
            "Trợ lý đang nghe \"${hotwordPhrase.ifBlank { "OK trợ lý" }}\""
        } else {
            "Đang trực nền 24/7 & đọc thông báo"
        }
        startForegroundSafely(buildStickyNotification(initialSubtitle), fromBoot = true)
        acquirePartialWakeLock()
        try {
            AudioCoordinator.init(this)
        } catch (_: Throwable) {
        }
        scheduleHeartbeatWatchdog()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        updateHeartbeatPref()
        val restoreSource = intent?.getStringExtra("restore_source") ?: ""
        if (intent?.action == ACTION_RESTORE_PERSISTENT_STATE && restoreSource == "boot_or_update") {
            startForegroundSafely(
                buildStickyNotification("Đang trực nền 24/7 & đọc thông báo"),
                fromBoot = true
            )
        } else if (intent != null && intent.action != ACTION_STOP_SERVICE) {
            startForegroundSafely(
                buildStickyNotification(
                    if (hotwordDesired) "Trợ lý đang nghe \"${hotwordPhrase.ifBlank { "OK trợ lý" }}\"" else "Đang trực nền 24/7 & đọc thông báo"
                ),
                fromBoot = false
            )
        }
        when (intent?.action) {
            ACTION_STOP_SERVICE -> {
                setPersistentBackgroundEnabled(this, false)
                hotwordDesired = false
                isHotwordActive = false
                setHotwordEnabledPref(this, false, syncTile = true)
                finishWakeSession(activeWakeSessionId, hideBubble = true, resumeHotword = false, reason = "stop_service")
                AudioCoordinator.onHotwordServiceDisabled(this)
                stopHotwordRecognizerNow()
                stopHeartbeatWatchdog()
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
                    stopForeground(STOP_FOREGROUND_REMOVE)
                } else {
                    @Suppress("DEPRECATION")
                    stopForeground(true)
                }
                stopSelf()
                return START_NOT_STICKY
            }
            ACTION_UPDATE_CONFIG -> {
                loadHotwordPrefs()
                if (!bubbleEnabled && activeWakeSessionId > 0L) {
                    finishWakeSession(activeWakeSessionId, hideBubble = true, resumeHotword = hotwordDesired, reason = "bubble_disabled")
                }
                if (hotwordDesired && hasMicPermission() && !pausedForForegroundSpeech && !pausedForTtsSpeech && activeWakeSessionId == 0L) {
                    errorBackoffIndex = 0
                    updateNotification("Trợ lý đang nghe \"${hotwordPhrase.ifBlank { "OK trợ lý" }}\"")
                    scheduleRecognizerStart(180L)
                } else if (!hotwordDesired) {
                    updateNotification("Đang trực nền 24/7 & đọc thông báo")
                }
            }
            ACTION_TOGGLE_HOTWORD_FROM_NOTIF -> {
                loadHotwordPrefs()
                if (hotwordDesired) {
                    hotwordDesired = false
                    isHotwordActive = false
                    pausedForForegroundSpeech = false
                    pausedForTtsSpeech = false
                    errorBackoffIndex = 0
                    setHotwordEnabledPref(this, false, syncTile = true)
                    finishWakeSession(activeWakeSessionId, hideBubble = true, resumeHotword = false, reason = "notif_off")
                    AudioCoordinator.onHotwordServiceDisabled(this)
                    stopHotwordRecognizerNow()
                    updateNotification("Đang trực nền 24/7 (Mic tạm tắt)")
                } else {
                    if (!hasMicPermission()) {
                        updateNotification("Chưa có quyền Mic - Bấm Mở để cấp quyền")
                        eventCallback?.invoke("mic_permission_required", mapOf("reason" to "hotword_notif"))
                    } else {
                        hotwordDesired = true
                        pausedForForegroundSpeech = false
                        pausedForTtsSpeech = false
                        errorBackoffIndex = 0
                        setPersistentBackgroundEnabled(this, true)
                        setHotwordEnabledPref(this, true, syncTile = true)
                        AudioCoordinator.onHotwordServiceEnabled(this)
                        updateNotification("Trợ lý đang nghe \"${hotwordPhrase.ifBlank { "OK trợ lý" }}\"")
                        if (AudioCoordinator.canHotwordServiceRecognize(this)) {
                            scheduleRecognizerStart(150L)
                        }
                    }
                }
            }
            ACTION_START_HOTWORD, ACTION_ENABLE_FROM_TILE -> {
                val fromTile = intent.action == ACTION_ENABLE_FROM_TILE
                loadHotwordPrefs()
                if (!hasMicPermission()) {
                    hotwordDesired = false
                    isHotwordActive = false
                    setHotwordEnabledPref(this, false, syncTile = true)
                    AudioCoordinator.onHotwordServiceDisabled(this)
                    updateNotification("Chưa có quyền Mic - Bấm để cấp quyền")
                    eventCallback?.invoke("mic_permission_required", mapOf("reason" to "hotword"))
                } else {
                    hotwordDesired = true
                    pausedForForegroundSpeech = false
                    pausedForTtsSpeech = false
                    errorBackoffIndex = 0
                    setPersistentBackgroundEnabled(this, true)
                    setHotwordEnabledPref(this, true, syncTile = !fromTile)
                    AudioCoordinator.onHotwordServiceEnabled(this)
                    updateNotification("Trợ lý đang nghe \"${hotwordPhrase.ifBlank { "OK trợ lý" }}\"")
                    if (activeWakeSessionId == 0L && AudioCoordinator.canHotwordServiceRecognize(this)) {
                        scheduleRecognizerStart(150L)
                    }
                }
            }
            ACTION_STOP_HOTWORD, ACTION_DISABLE_FROM_TILE -> {
                val fromTile = intent.action == ACTION_DISABLE_FROM_TILE
                hotwordDesired = false
                isHotwordActive = false
                pausedForForegroundSpeech = false
                pausedForTtsSpeech = false
                errorBackoffIndex = 0
                setHotwordEnabledPref(this, false, syncTile = !fromTile)
                finishWakeSession(activeWakeSessionId, hideBubble = true, resumeHotword = false, reason = "stop_hotword")
                AudioCoordinator.onHotwordServiceDisabled(this)
                stopHotwordRecognizerNow()
                updateNotification("Đang trực nền 24/7 (Mic tạm tắt)")
            }
            ACTION_PAUSE_FOR_SPEECH -> {
                pausedForForegroundSpeech = true
                stopHotwordRecognizerNow()
            }
            ACTION_RESUME_AFTER_SPEECH -> {
                pausedForForegroundSpeech = false
                loadHotwordPrefs()
                if (activeWakeSessionId == 0L &&
                    hotwordDesired &&
                    hasMicPermission() &&
                    !pausedForTtsSpeech &&
                    AudioCoordinator.canHotwordServiceRecognize(this)
                ) {
                    errorBackoffIndex = 0
                    scheduleRecognizerStart(320L)
                }
            }
            ACTION_TRIGGER_ASSIST_WAKE -> {
                loadHotwordPrefs()
                if (hasMicPermission()) {
                    triggerWakeFromHotword("assist_button", forceBubble = true)
                }
            }
            ACTION_RESTORE_PERSISTENT_STATE, null -> {
                loadHotwordPrefs()
                acquirePartialWakeLock()
                // Strict default-hidden rule: never auto-show floating bubble when service restores on boot/start
                if (activeWakeSessionId == 0L) {
                    hideBubbleOverlay(0L, force = true)
                }
                if (hotwordDesired &&
                    activeWakeSessionId == 0L &&
                    hasMicPermission() &&
                    !pausedForForegroundSpeech &&
                    !pausedForTtsSpeech &&
                    AudioCoordinator.canHotwordServiceRecognize(this)
                ) {
                    errorBackoffIndex = 0
                    AudioCoordinator.onHotwordServiceEnabled(this)
                    updateNotification("Trợ lý đang nghe \"${hotwordPhrase.ifBlank { "OK trợ lý" }}\"")
                    scheduleRecognizerStart(240L)
                } else {
                    updateNotification("Đang trực nền 24/7 & đọc thông báo")
                }
            }
            else -> {
                loadHotwordPrefs()
                if (hotwordDesired &&
                    activeWakeSessionId == 0L &&
                    hasMicPermission() &&
                    !pausedForForegroundSpeech &&
                    !pausedForTtsSpeech &&
                    AudioCoordinator.canHotwordServiceRecognize(this)
                ) {
                    errorBackoffIndex = 0
                    updateNotification("Trợ lý đang nghe \"${hotwordPhrase.ifBlank { "OK trợ lý" }}\"")
                    scheduleRecognizerStart(250L)
                } else {
                    updateNotification("Đang trực nền 24/7 & đọc thông báo")
                }
            }
        }
        return START_STICKY
    }

    private fun recordServiceStarted() {
        try {
            val prefs = getSharedPreferences(NativeTtsEngine.PREFS_NAME, Context.MODE_PRIVATE)
            val now = System.currentTimeMillis()
            val count = prefs.getInt(KEY_BACKGROUND_RESTART_COUNT, 0) + 1
            prefs.edit()
                .putLong(KEY_BACKGROUND_STARTED_AT, now)
                .putLong(KEY_BACKGROUND_HEARTBEAT_AT, now)
                .putInt(KEY_BACKGROUND_RESTART_COUNT, count)
                .apply()
        } catch (_: Exception) {
        }
    }

    private fun updateHeartbeatPref() {
        try {
            val prefs = getSharedPreferences(NativeTtsEngine.PREFS_NAME, Context.MODE_PRIVATE)
            prefs.edit().putLong(KEY_BACKGROUND_HEARTBEAT_AT, System.currentTimeMillis()).apply()
        } catch (_: Exception) {
        }
    }

    private fun scheduleHeartbeatWatchdog() {
        heartbeatRunnable?.let { mainHandler.removeCallbacks(it) }
        val r = object : Runnable {
            override fun run() {
                if (!isRunning) return
                updateHeartbeatPref()
                if (wakeLock?.isHeld != true) {
                    acquirePartialWakeLock()
                }
                loadHotwordPrefs()
                if (hotwordDesired &&
                    activeWakeSessionId == 0L &&
                    !pausedForForegroundSpeech &&
                    !pausedForTtsSpeech &&
                    !isHotwordActive &&
                    hasMicPermission() &&
                    AudioCoordinator.canHotwordServiceRecognize(this@AssistantForegroundService) &&
                    restartRunnable == null
                ) {
                    errorBackoffIndex = 0
                    scheduleRecognizerStart(250L)
                }
                mainHandler.postDelayed(this, heartbeatIntervalMs)
            }
        }
        heartbeatRunnable = r
        mainHandler.postDelayed(r, heartbeatIntervalMs)
    }

    private fun stopHeartbeatWatchdog() {
        heartbeatRunnable?.let { mainHandler.removeCallbacks(it) }
        heartbeatRunnable = null
    }

    private fun hasMicPermission(): Boolean {
        return ContextCompat.checkSelfPermission(this, Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED
    }

    private fun loadHotwordPrefs() {
        val prefs = getSharedPreferences(NativeTtsEngine.PREFS_NAME, Context.MODE_PRIVATE)
        hotwordPhrase = (prefs.getString("hotword_phrase", "OK trợ lý") ?: "OK trợ lý")
            .lowercase()
            .trim()
        lockscreenEnabled = prefs.getBoolean("lockscreen_assistant", true)
        bubbleEnabled = prefs.getBoolean(KEY_BUBBLE_ENABLED, true)
        val hasSeparateFlag = prefs.contains(KEY_HOTWORD_ENABLED)
        val tileEnabled = prefs.getBoolean(AssistantQuickSettingsTileService.KEY_ASSISTANT_TILE_ENABLED, false)
        hotwordDesired = if (hasSeparateFlag) {
            prefs.getBoolean(KEY_HOTWORD_ENABLED, false)
        } else {
            tileEnabled
        }
        if (hasSeparateFlag && tileEnabled != hotwordDesired) {
            prefs.edit().putBoolean(AssistantQuickSettingsTileService.KEY_ASSISTANT_TILE_ENABLED, hotwordDesired).apply()
            AssistantQuickSettingsTileService.refreshTile(this)
        }
    }

    private fun normalizeDiacritics(input: String): String {
        val normalized = Normalizer.normalize(input.lowercase().trim(), Normalizer.Form.NFD)
        return normalized.replace(Regex("\\p{InCombiningDiacriticalMarks}+"), "")
            .replace("đ", "d")
            .replace(Regex("\\s+"), " ")
            .trim()
    }

    private fun isHotwordMatch(spoken: String): Boolean {
        val lower = spoken.lowercase().trim()
        val plain = normalizeDiacritics(spoken)
        if (plain.length < 7) return false
        val cleanTarget = normalizeDiacritics(hotwordPhrase.ifBlank { "ok trợ lý" })
        return lower.contains("ok trợ lý") ||
            lower.contains("ok trợ lí") ||
            lower.contains("hey vĩ lương") ||
            plain.contains("ok tro ly") ||
            plain.contains("oke tro ly") ||
            plain.contains("o ke tro ly") ||
            plain.contains("ok tro li") ||
            plain.contains("hey vi luong") ||
            plain.contains("hey vy luong") ||
            (cleanTarget.length >= 4 && plain.contains(cleanTarget))
    }

    private fun isHideBubbleCommand(spoken: String): Boolean {
        val plain = normalizeDiacritics(spoken)
        return plain == "an di" ||
            plain.contains("an bong bong") ||
            plain.contains("tat bong bong") ||
            plain.contains("dong bong bong") ||
            plain.contains("ok tro ly tat") ||
            plain.contains("tro ly an di") ||
            plain == "tat di" ||
            plain == "dong lai"
    }

    private fun resolveSpeechComponent(): ComponentName? {
        return try {
            val query = Intent(RecognitionService.SERVICE_INTERFACE)
            val services = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                packageManager.queryIntentServices(query, PackageManager.ResolveInfoFlags.of(0))
            } else {
                @Suppress("DEPRECATION")
                packageManager.queryIntentServices(query, 0)
            }
            if (services.isEmpty()) return null
            val preferred = services.firstOrNull {
                val pkg = it.serviceInfo.packageName.lowercase()
                pkg.contains("google") || pkg.contains("tts") || pkg.contains("honor") || pkg.contains("huawei")
            } ?: services.first()
            ComponentName(preferred.serviceInfo.packageName, preferred.serviceInfo.name)
        } catch (_: Exception) {
            null
        }
    }

    private fun createBestSpeechRecognizer(): SpeechRecognizer? {
        return try {
            if (SpeechRecognizer.isRecognitionAvailable(this)) {
                SpeechRecognizer.createSpeechRecognizer(this)
            } else {
                val comp = resolveSpeechComponent()
                if (comp != null) SpeechRecognizer.createSpeechRecognizer(this, comp) else null
            }
        } catch (_: Exception) {
            val comp = resolveSpeechComponent()
            if (comp != null) SpeechRecognizer.createSpeechRecognizer(this, comp) else null
        }
    }

    private fun scheduleRecognizerStart(delayMs: Long) {
        restartRunnable?.let { mainHandler.removeCallbacks(it) }
        val r = Runnable {
            restartRunnable = null
            startHotwordRecognitionNow()
        }
        restartRunnable = r
        mainHandler.postDelayed(r, delayMs)
    }

    private fun stopHotwordRecognizerNow() {
        restartRunnable?.let { mainHandler.removeCallbacks(it) }
        restartRunnable = null
        val cleanup = Runnable {
            try {
                speechRecognizer?.cancel()
                speechRecognizer?.destroy()
            } catch (_: Exception) {
            }
            speechRecognizer = null
            isHotwordActive = false
            AudioCoordinator.registerHotwordRecognizerActive(false)
        }
        if (Looper.myLooper() == Looper.getMainLooper()) {
            cleanup.run()
        } else {
            mainHandler.post(cleanup)
        }
    }

    private fun stopCommandRecognizerNow() {
        val cleanup = Runnable {
            try {
                commandRecognizer?.cancel()
                commandRecognizer?.destroy()
            } catch (_: Exception) {
            }
            commandRecognizer = null
        }
        if (Looper.myLooper() == Looper.getMainLooper()) {
            cleanup.run()
        } else {
            mainHandler.post(cleanup)
        }
    }

    private fun startHotwordRecognitionNow() {
        mainHandler.post {
            if (!hotwordDesired ||
                activeWakeSessionId != 0L ||
                pausedForForegroundSpeech ||
                pausedForTtsSpeech ||
                !hasMicPermission() ||
                !AudioCoordinator.canHotwordServiceRecognize(this)
            ) {
                isHotwordActive = false
                AudioCoordinator.registerHotwordRecognizerActive(false)
                return@post
            }

            try {
                speechRecognizer?.cancel()
                speechRecognizer?.destroy()
            } catch (_: Exception) {
            }
            speechRecognizer = null

            val recognizer = createBestSpeechRecognizer()
            if (recognizer == null) {
                isHotwordActive = false
                AudioCoordinator.registerHotwordRecognizerActive(false)
                eventCallback?.invoke("hotword_status", mapOf("active" to false, "reason" to "no_recognizer"))
                return@post
            }

            speechRecognizer = recognizer
            AudioCoordinator.registerHotwordRecognizerActive(true)
            recognizer.setRecognitionListener(object : RecognitionListener {
                override fun onReadyForSpeech(params: Bundle?) {
                    isHotwordActive = true
                    errorBackoffIndex = 0
                    AudioCoordinator.registerHotwordRecognizerActive(true)
                    eventCallback?.invoke("hotword_status", mapOf("active" to true))
                }

                override fun onBeginningOfSpeech() {}
                override fun onRmsChanged(rmsdB: Float) {
                    if (activeWakeSessionId == 0L && !pausedForForegroundSpeech && !pausedForTtsSpeech) {
                        eventCallback?.invoke("hotword_rms", mapOf("rms" to rmsdB))
                    }
                }
                override fun onBufferReceived(buffer: ByteArray?) {}
                override fun onEndOfSpeech() {
                    isHotwordActive = false
                    AudioCoordinator.registerHotwordRecognizerActive(false)
                }

                override fun onError(error: Int) {
                    isHotwordActive = false
                    AudioCoordinator.registerHotwordRecognizerActive(false)
                    if (!hotwordDesired || pausedForForegroundSpeech || pausedForTtsSpeech || activeWakeSessionId != 0L) return
                    if (error == SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS) {
                        hotwordDesired = false
                        setHotwordEnabledPref(this@AssistantForegroundService, false, syncTile = true)
                        AudioCoordinator.onHotwordServiceDisabled(this@AssistantForegroundService)
                        eventCallback?.invoke("mic_permission_required", mapOf("reason" to "insufficient_permissions"))
                        return
                    }
                    if (!AudioCoordinator.canHotwordServiceRecognize(this@AssistantForegroundService)) return
                    val delay = backoffStepsMs[errorBackoffIndex.coerceIn(0, backoffStepsMs.lastIndex)]
                    errorBackoffIndex = (errorBackoffIndex + 1).coerceAtMost(backoffStepsMs.lastIndex)
                    eventCallback?.invoke(
                        "hotword_status",
                        mapOf("active" to false, "error" to error, "retryDelayMs" to delay)
                    )
                    scheduleRecognizerStart(delay)
                }

                override fun onResults(results: Bundle?) {
                    isHotwordActive = false
                    AudioCoordinator.registerHotwordRecognizerActive(false)
                    errorBackoffIndex = 0
                    if (activeWakeSessionId != 0L) return
                    val list = results?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)
                    val heard = list?.firstOrNull()?.trim() ?: ""
                    if (heard.isNotEmpty() && isHotwordMatch(heard)) {
                        triggerWakeFromHotword(heard, forceBubble = false)
                        return
                    }
                    if (hotwordDesired &&
                        !pausedForForegroundSpeech &&
                        !pausedForTtsSpeech &&
                        AudioCoordinator.canHotwordServiceRecognize(this@AssistantForegroundService)
                    ) {
                        scheduleRecognizerStart(backoffStepsMs[0])
                    }
                }

                override fun onPartialResults(partialResults: Bundle?) {
                    if (activeWakeSessionId != 0L) return
                    val list = partialResults?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)
                    val heard = list?.firstOrNull()?.trim() ?: ""
                    if (heard.isNotEmpty()) {
                        errorBackoffIndex = 0
                        if (isHotwordMatch(heard)) {
                            triggerWakeFromHotword(heard, forceBubble = false)
                        }
                    }
                }

                override fun onEvent(eventType: Int, params: Bundle?) {}
            })

            val intent = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
                putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
                putExtra(RecognizerIntent.EXTRA_LANGUAGE, "vi-VN")
                putExtra(RecognizerIntent.EXTRA_LANGUAGE_PREFERENCE, "vi-VN")
                putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true)
                putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 3)
                putExtra(RecognizerIntent.EXTRA_CALLING_PACKAGE, packageName)
                putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_COMPLETE_SILENCE_LENGTH_MILLIS, 1500L)
            }
            try {
                recognizer.startListening(intent)
            } catch (_: Exception) {
                isHotwordActive = false
                AudioCoordinator.registerHotwordRecognizerActive(false)
                if (hotwordDesired &&
                    activeWakeSessionId == 0L &&
                    !pausedForForegroundSpeech &&
                    !pausedForTtsSpeech &&
                    AudioCoordinator.canHotwordServiceRecognize(this)
                ) {
                    val delay = backoffStepsMs[errorBackoffIndex.coerceIn(0, backoffStepsMs.lastIndex)]
                    errorBackoffIndex = (errorBackoffIndex + 1).coerceAtMost(backoffStepsMs.lastIndex)
                    scheduleRecognizerStart(delay)
                }
            }
        }
    }

    private fun vibrateLight() {
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                val vm = getSystemService(Context.VIBRATOR_MANAGER_SERVICE) as VibratorManager
                vm.defaultVibrator.vibrate(VibrationEffect.createOneShot(70L, VibrationEffect.DEFAULT_AMPLITUDE))
            } else {
                @Suppress("DEPRECATION")
                val v = getSystemService(Context.VIBRATOR_SERVICE) as Vibrator
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    v.vibrate(VibrationEffect.createOneShot(70L, VibrationEffect.DEFAULT_AMPLITUDE))
                } else {
                    @Suppress("DEPRECATION")
                    v.vibrate(70L)
                }
            }
        } catch (_: Exception) {
        }
    }

    private fun startOverlayServiceSafely(overlayIntent: Intent): Boolean {
        if (!Settings.canDrawOverlays(this)) {
            updateNotification("Chưa có quyền Bong bóng nổi — Bấm Cài đặt để bật")
            eventCallback?.invoke(
                "overlay_permission_required",
                mapOf(
                    "reason" to "hotword_overlay",
                    "message" to "Chưa cấp quyền \"Hiển thị trên ứng dụng khác\" (Overlay) nên chưa hiện được bong bóng nổi khi đang ở màn hình khóa hoặc ứng dụng khác."
                )
            )
            return false
        }
        return try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                startForegroundService(overlayIntent)
            } else {
                startService(overlayIntent)
            }
            true
        } catch (_: Exception) {
            false
        }
    }

    private fun showOrUpdateBubbleState(
        sessionId: Long,
        state: FloatingBubbleService.BubbleVisualState,
        statusText: String
    ) {
        if (!bubbleEnabled) return
        val actionName = if (FloatingBubbleService.isBubbleCurrentlyVisible) {
            FloatingBubbleService.ACTION_UPDATE_STATE
        } else {
            FloatingBubbleService.ACTION_SHOW
        }
        val intent = Intent(this, FloatingBubbleService::class.java).apply {
            action = actionName
            putExtra("sessionId", sessionId)
            putExtra("state", state.name)
            putExtra("statusText", statusText)
            putExtra("listening", state == FloatingBubbleService.BubbleVisualState.LISTENING)
        }
        startOverlayServiceSafely(intent)
    }

    private fun hideBubbleOverlay(sessionId: Long, force: Boolean = false) {
        try {
            val intent = Intent(this, FloatingBubbleService::class.java).apply {
                action = FloatingBubbleService.ACTION_HIDE
                putExtra("sessionId", sessionId)
                putExtra("force", force)
            }
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                startForegroundService(intent)
            } else {
                startService(intent)
            }
        } catch (_: Exception) {
        }
    }

    private fun pushBubbleRms(rmsDb: Float) {
        if (!bubbleEnabled || !FloatingBubbleService.isBubbleCurrentlyVisible || !Settings.canDrawOverlays(this)) return
        try {
            val intent = Intent(this, FloatingBubbleService::class.java).apply {
                action = FloatingBubbleService.ACTION_SET_RMS
                putExtra("rms", rmsDb)
            }
            startService(intent)
        } catch (_: Exception) {
        }
    }

    private fun triggerWakeFromHotword(matchedPhrase: String, forceBubble: Boolean) {
        val now = SystemClock.elapsedRealtime()
        if (!forceBubble && now - lastHotwordTriggerAt < 2500L) return
        lastHotwordTriggerAt = now

        loadHotwordPrefs()
        cancelAllWakeTimers()
        stopHotwordRecognizerNow()
        stopCommandRecognizerNow()

        val sessionId = ++wakeSessionSeq
        activeWakeSessionId = sessionId
        pausedForForegroundSpeech = true
        AudioCoordinator.acquireForegroundCommandMic(this)
        vibrateLight()

        val isLocked = ChineseRomHelper.isDeviceLocked(this)
        val isAppVisible = MainActivity.isForegroundVisible

        // Case 1: User is unlocked and already inside MainActivity -> NEVER overlay floating bubble on top of the app UI
        if (isAppVisible && !isLocked) {
            hideBubbleOverlay(0L, force = true)
            wakeStage = WakeSessionStage.IDLE
            eventCallback?.invoke(
                "hotword_detected",
                mapOf(
                    "phrase" to matchedPhrase,
                    "handledNatively" to false,
                    "sessionId" to sessionId
                )
            )
            return
        }

        // Case 2 & 3: Show Liquid Glass 3D bubble ONLY outside MainActivity or on lockscreen
        if (bubbleEnabled) {
            showOrUpdateBubbleState(
                sessionId = sessionId,
                state = FloatingBubbleService.BubbleVisualState.LISTENING,
                statusText = "Đang nghe..."
            )
        }

        // Case 2: Device is locked -> safely wake lockscreen UI via showWhenLocked/turnScreenOn if lockscreen assistant is ON
        if (isLocked && lockscreenEnabled) {
            wakeScreenAndShowLockscreenUi(sessionId)
        }

        // Case 2 & Case 3 (user is on Lockscreen OR inside Facebook / Zalo / YouTube / CH Play / Chrome):
        // Run single cohesive TTS -> Native Command SpeechRecognizer -> Local/AI reply -> 5s Auto-Hide!
        wakeStage = WakeSessionStage.GREETING_TTS
        eventCallback?.invoke(
            "hotword_detected",
            mapOf(
                "phrase" to matchedPhrase,
                "handledNatively" to true,
                "sessionId" to sessionId,
                "deviceLocked" to isLocked
            )
        )

        AudioCoordinator.speakAssistant(this, "Dạ em nghe", normalize = false, interrupt = true)
        scheduleTtsWaitFallback(sessionId, 2400L) {
            if (activeWakeSessionId == sessionId && wakeStage == WakeSessionStage.GREETING_TTS) {
                startNativeCommandCapture(sessionId)
            }
        }
    }

    private fun onCoordinatorAssistantSpeechFinished() {
        val sessionId = activeWakeSessionId
        if (sessionId == 0L) return

        mainHandler.post {
            if (activeWakeSessionId != sessionId) return@post
            when (wakeStage) {
                WakeSessionStage.GREETING_TTS -> {
                    ttsWaitFallbackRunnable?.let { mainHandler.removeCallbacks(it) }
                    ttsWaitFallbackRunnable = null
                    startNativeCommandCapture(sessionId)
                }
                WakeSessionStage.SPEAKING_REPLY -> {
                    ttsWaitFallbackRunnable?.let { mainHandler.removeCallbacks(it) }
                    ttsWaitFallbackRunnable = null
                    schedulePostSpeechAutoHide(sessionId)
                }
                else -> {}
            }
        }
    }

    private fun scheduleTtsWaitFallback(sessionId: Long, delayMs: Long, action: () -> Unit) {
        ttsWaitFallbackRunnable?.let { mainHandler.removeCallbacks(it) }
        val r = Runnable {
            ttsWaitFallbackRunnable = null
            if (activeWakeSessionId == sessionId) {
                action()
            }
        }
        ttsWaitFallbackRunnable = r
        mainHandler.postDelayed(r, delayMs)
    }

    private fun resetCommandTimeout(sessionId: Long, timeoutMs: Long = COMMAND_TIMEOUT_MS) {
        commandTimeoutRunnable?.let { mainHandler.removeCallbacks(it) }
        val r = Runnable {
            commandTimeoutRunnable = null
            if (activeWakeSessionId == sessionId && wakeStage == WakeSessionStage.CAPTURING_COMMAND) {
                stopCommandRecognizerNow()
                showOrUpdateBubbleState(
                    sessionId,
                    FloatingBubbleService.BubbleVisualState.ERROR,
                    "Không nghe thấy lệnh"
                )
                mainHandler.postDelayed({
                    finishWakeSession(sessionId, hideBubble = true, resumeHotword = true, reason = "timeout_no_speech")
                }, 700L)
            }
        }
        commandTimeoutRunnable = r
        mainHandler.postDelayed(r, timeoutMs)
    }

    private fun schedulePostSpeechAutoHide(sessionId: Long) {
        wakeStage = WakeSessionStage.POST_REPLY_GRACE
        showOrUpdateBubbleState(
            sessionId,
            FloatingBubbleService.BubbleVisualState.SPEAKING,
            "Xong · Tự ẩn sau 5s"
        )
        speakingGraceRunnable?.let { mainHandler.removeCallbacks(it) }
        val r = Runnable {
            speakingGraceRunnable = null
            if (activeWakeSessionId == sessionId) {
                finishWakeSession(sessionId, hideBubble = true, resumeHotword = true, reason = "post_speech_idle")
            }
        }
        speakingGraceRunnable = r
        mainHandler.postDelayed(r, POST_SPEECH_AUTO_HIDE_MS)
    }

    private fun startNativeCommandCapture(sessionId: Long) {
        mainHandler.post {
            if (activeWakeSessionId != sessionId) return@post
            if (!hasMicPermission()) {
                finishWakeSession(sessionId, hideBubble = true, resumeHotword = false, reason = "no_mic_perm")
                return@post
            }

            wakeStage = WakeSessionStage.CAPTURING_COMMAND
            showOrUpdateBubbleState(
                sessionId,
                FloatingBubbleService.BubbleVisualState.LISTENING,
                "Đang nghe lệnh..."
            )
            resetCommandTimeout(sessionId, COMMAND_TIMEOUT_MS)

            stopCommandRecognizerNow()
            val recognizer = createBestSpeechRecognizer()
            if (recognizer == null) {
                showOrUpdateBubbleState(
                    sessionId,
                    FloatingBubbleService.BubbleVisualState.ERROR,
                    "Thiếu bộ nhận giọng nói"
                )
                mainHandler.postDelayed({
                    finishWakeSession(sessionId, hideBubble = true, resumeHotword = true, reason = "no_recognizer")
                }, 900L)
                return@post
            }

            commandRecognizer = recognizer
            var gotSpeechResults = false

            recognizer.setRecognitionListener(object : RecognitionListener {
                override fun onReadyForSpeech(params: Bundle?) {
                    if (activeWakeSessionId != sessionId) return
                    resetCommandTimeout(sessionId, COMMAND_TIMEOUT_MS)
                }

                override fun onBeginningOfSpeech() {
                    if (activeWakeSessionId != sessionId) return
                    resetCommandTimeout(sessionId, 7500L)
                }

                override fun onRmsChanged(rmsdB: Float) {
                    if (activeWakeSessionId != sessionId) return
                    pushBubbleRms(rmsdB)
                    eventCallback?.invoke("hotword_rms", mapOf("rms" to rmsdB))
                }

                override fun onBufferReceived(buffer: ByteArray?) {}
                override fun onEndOfSpeech() {}

                override fun onError(error: Int) {
                    if (activeWakeSessionId != sessionId || wakeStage != WakeSessionStage.CAPTURING_COMMAND || gotSpeechResults) {
                        return
                    }
                    stopCommandRecognizerNow()
                    commandTimeoutRunnable?.let { mainHandler.removeCallbacks(it) }
                    commandTimeoutRunnable = null

                    val label = if (error == SpeechRecognizer.ERROR_SPEECH_TIMEOUT || error == SpeechRecognizer.ERROR_NO_MATCH) {
                        "Chưa nghe rõ"
                    } else {
                        "Tạm ngắt Micro"
                    }
                    showOrUpdateBubbleState(
                        sessionId,
                        FloatingBubbleService.BubbleVisualState.ERROR,
                        label
                    )
                    mainHandler.postDelayed({
                        finishWakeSession(sessionId, hideBubble = true, resumeHotword = true, reason = "cmd_error_$error")
                    }, 750L)
                }

                override fun onResults(results: Bundle?) {
                    if (activeWakeSessionId != sessionId || gotSpeechResults) return
                    val list = results?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)
                    val heard = list?.firstOrNull()?.trim() ?: ""
                    if (heard.isBlank()) {
                        onError(SpeechRecognizer.ERROR_NO_MATCH)
                        return
                    }
                    gotSpeechResults = true
                    commandTimeoutRunnable?.let { mainHandler.removeCallbacks(it) }
                    commandTimeoutRunnable = null
                    stopCommandRecognizerNow()
                    processCapturedCommandNatively(sessionId, heard)
                }

                override fun onPartialResults(partialResults: Bundle?) {
                    if (activeWakeSessionId != sessionId) return
                    val list = partialResults?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)
                    val partial = list?.firstOrNull()?.trim() ?: ""
                    if (partial.isNotBlank()) {
                        resetCommandTimeout(sessionId, 6000L)
                        eventCallback?.invoke("speech_partial", mapOf("text" to partial))
                    }
                }

                override fun onEvent(eventType: Int, params: Bundle?) {}
            })

            val intent = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
                putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
                putExtra(RecognizerIntent.EXTRA_LANGUAGE, "vi-VN")
                putExtra(RecognizerIntent.EXTRA_LANGUAGE_PREFERENCE, "vi-VN")
                putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true)
                putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 3)
                putExtra(RecognizerIntent.EXTRA_CALLING_PACKAGE, packageName)
                putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_COMPLETE_SILENCE_LENGTH_MILLIS, 2200L)
            }
            try {
                recognizer.startListening(intent)
            } catch (_: Exception) {
                stopCommandRecognizerNow()
                finishWakeSession(sessionId, hideBubble = true, resumeHotword = true, reason = "start_cmd_failed")
            }
        }
    }

    private fun processCapturedCommandNatively(sessionId: Long, rawCommand: String) {
        if (activeWakeSessionId != sessionId) return

        // Manual hide voice commands -> hide immediately
        if (isHideBubbleCommand(rawCommand)) {
            recordAndEmitNativeTurn(rawCommand, "Đã ẩn bong bóng trợ lý.", "Bong bóng nổi")
            finishWakeSession(sessionId, hideBubble = true, resumeHotword = false, reason = "voice_hide")
            AudioCoordinator.speakAssistant(this, "Đã ẩn bong bóng", normalize = false, interrupt = true)
            mainHandler.postDelayed({
                loadHotwordPrefs()
                if (hotwordDesired && activeWakeSessionId == 0L) {
                    AudioCoordinator.releaseForegroundCommandMic(this, resumeHotword = true)
                }
            }, 900L)
            return
        }

        // Pure wake repetition -> keep listening another 6s
        val plain = normalizeDiacritics(rawCommand)
        if (plain == "ok tro ly" || plain == "ok tro li" || plain == normalizeDiacritics(hotwordPhrase)) {
            startNativeCommandCapture(sessionId)
            return
        }

        val isLocked = ChineseRomHelper.isDeviceLocked(this)
        if (isLocked && isSensitiveNativeCommand(plain)) {
            val guardMsg = "Thiết bị đang ở màn hình khóa. Anh vui lòng mở khóa để xem thông báo hoặc mở ứng dụng riêng tư."
            speakNativeReplyAndScheduleHide(sessionId, rawCommand, guardMsg, "Bảo vệ Màn hình khóa")
            return
        }

        // Local quick device commands that work even when UI/WebView is dead
        val localReply = tryExecuteLocalDeviceCommand(rawCommand, plain, isLocked)
        if (localReply != null) {
            speakNativeReplyAndScheduleHide(sessionId, rawCommand, localReply.first, localReply.second)
            return
        }

        // Otherwise ask AI provider failover natively on background thread
        wakeStage = WakeSessionStage.THINKING_AI
        showOrUpdateBubbleState(
            sessionId,
            FloatingBubbleService.BubbleVisualState.THINKING,
            "Đang nghĩ..."
        )

        aiExecutor.execute {
            val res = try {
                ApiKeyManager.callAiWithFailover(this@AssistantForegroundService, rawCommand, null, null)
            } catch (_: Exception) {
                mapOf("ok" to false, "reply" to "Chưa kết nối được AI lúc này. Anh kiểm tra mạng hoặc Kho Key trong Cài đặt nhé.")
            }
            val reply = (res["reply"] as? String)?.trim().takeUnless { it.isNullOrBlank() }
                ?: "Em chưa nhận được câu trả lời từ AI."
            val provider = (res["usedProviderName"] as? String)?.takeIf { it.isNotBlank() } ?: "Trợ lý nền 3D"

            mainHandler.post {
                if (activeWakeSessionId != sessionId) return@post
                speakNativeReplyAndScheduleHide(sessionId, rawCommand, reply, provider)
            }
        }
    }

    private fun isSensitiveNativeCommand(plain: String): Boolean {
        val sensitiveKeywords = listOf(
            "doc tin nhan", "doc thong bao", "thong bao moi", "lich su",
            "zalo", "messenger", "facebook", "tin nhan", "ngan hang",
            "vietcombank", "momo", "vneid", "goi cho", "goi dien", "nhan tin"
        )
        return sensitiveKeywords.any { plain.contains(it) }
    }

    private fun tryExecuteLocalDeviceCommand(
        rawCommand: String,
        plain: String,
        isLocked: Boolean
    ): Pair<String, String>? {
        // 1. Flashlight on/off
        if (plain.contains("den pin") || plain.contains("den flash")) {
            val enable = !plain.contains("tat")
            val ok = toggleTorch(enable)
            val msg = if (ok) {
                if (enable) "Đã bật đèn pin." else "Đã tắt đèn pin."
            } else {
                "Thiết bị không hỗ trợ bật tắt đèn pin."
            }
            return msg to "Điều khiển phần cứng"
        }

        // 2. Time / Date
        if (plain.contains("may gio") || plain.contains("bao nhieu gio")) {
            val timeStr = SimpleDateFormat("HH 'giờ' mm 'phút'", Locale.forLanguageTag("vi-VN")).format(Date())
            return "Bây giờ là $timeStr." to "Đồng hồ"
        }
        if (plain.contains("ngay may") || plain.contains("thu may") || plain.contains("hom nay la")) {
            val dateStr = SimpleDateFormat("EEEE, 'ngày' dd 'tháng' MM 'năm' yyyy", Locale.forLanguageTag("vi-VN")).format(Date())
            return "Hôm nay là $dateStr." to "Lịch"
        }

        // 3. Maps navigation (only when unlocked)
        if (!isLocked && (plain.contains("chi duong") || plain.contains("dan duong") || plain.contains("google map"))) {
            val dest = rawCommand.replace(
                Regex("^(?:ok\\s*trợ\\s*l[ýí][,\\s]*|hãy\\s+|chỉ\\s*đường|dẫn\\s*đường|mở\\s*(?:google\\s*)?maps?)\\s*(?:đến|tới|về)?\\s*", RegexOption.IGNORE_CASE),
                ""
            ).trim()
            if (dest.isNotEmpty()) {
                try {
                    val encoded = Uri.encode(dest)
                    val nav = Intent(Intent.ACTION_VIEW, Uri.parse("google.navigation:q=$encoded")).apply {
                        setPackage("com.google.android.apps.maps")
                        addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                    }
                    startActivity(nav)
                    return "Đang mở Google Maps dẫn đường đến $dest." to "Google Maps"
                } catch (_: Exception) {
                }
            }
        }

        // 4. Launch app cleanly if unlocked
        if (!isLocked && plain.startsWith("mo ")) {
            val target = plain.removePrefix("mo ").replace("ung dung ", "").replace("app ", "").trim()
            val pkg = when {
                target.contains("youtube") -> "com.google.android.youtube"
                target.contains("chrome") -> "com.android.chrome"
                target.contains("facebook") -> "com.facebook.katana"
                target.contains("messenger") -> "com.facebook.orca"
                target.contains("zalo") -> "com.zing.zalo"
                target.contains("google map") || target.contains("ban do") -> "com.google.android.apps.maps"
                target.contains("cai dat") -> "com.android.settings"
                else -> null
            }
            if (pkg != null) {
                val launch = packageManager.getLaunchIntentForPackage(pkg)
                if (launch != null) {
                    launch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                    try {
                        startActivity(launch)
                        return "Đang mở $target." to "Mở ứng dụng"
                    } catch (_: Exception) {
                    }
                }
            }
        }

        return null
    }

    private fun toggleTorch(enable: Boolean): Boolean {
        return try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                val cm = getSystemService(Context.CAMERA_SERVICE) as CameraManager
                for (id in cm.cameraIdList) {
                    val hasFlash = cm.getCameraCharacteristics(id).get(CameraCharacteristics.FLASH_INFO_AVAILABLE)
                    if (hasFlash == true) {
                        cm.setTorchMode(id, enable)
                        return true
                    }
                }
            }
            false
        } catch (_: Exception) {
            false
        }
    }

    private fun speakNativeReplyAndScheduleHide(
        sessionId: Long,
        userText: String,
        replyText: String,
        source: String
    ) {
        if (activeWakeSessionId != sessionId) return
        recordAndEmitNativeTurn(userText, replyText, source)

        wakeStage = WakeSessionStage.SPEAKING_REPLY
        showOrUpdateBubbleState(
            sessionId,
            FloatingBubbleService.BubbleVisualState.SPEAKING,
            "Đang trả lời..."
        )
        val estimatedMs = (replyText.length * 85L + 1600L).coerceIn(2800L, 18000L)
        AudioCoordinator.speakAssistant(this, replyText, normalize = true, interrupt = true)
        scheduleTtsWaitFallback(sessionId, estimatedMs) {
            if (activeWakeSessionId == sessionId && wakeStage == WakeSessionStage.SPEAKING_REPLY) {
                schedulePostSpeechAutoHide(sessionId)
            }
        }
    }

    private fun recordAndEmitNativeTurn(userText: String, replyText: String, source: String) {
        val ts = System.currentTimeMillis()
        try {
            val prefs = getSharedPreferences(NativeTtsEngine.PREFS_NAME, Context.MODE_PRIVATE)
            val raw = prefs.getString(KEY_PENDING_VOICE_TURNS, "[]") ?: "[]"
            val arr = try {
                JSONArray(raw)
            } catch (_: Exception) {
                JSONArray()
            }
            val item = JSONObject().apply {
                put("userText", userText)
                put("replyText", replyText)
                put("source", source)
                put("timestamp", ts)
            }
            arr.put(item)
            val trimmed = JSONArray()
            val start = (arr.length() - MAX_PENDING_TURNS).coerceAtLeast(0)
            for (i in start until arr.length()) {
                trimmed.put(arr.get(i))
            }
            prefs.edit().putString(KEY_PENDING_VOICE_TURNS, trimmed.toString()).apply()
        } catch (_: Exception) {
        }

        eventCallback?.invoke(
            "native_voice_turn",
            mapOf(
                "userText" to userText,
                "replyText" to replyText,
                "source" to source,
                "timestamp" to ts
            )
        )
    }

    private fun cancelAllWakeTimers() {
        ttsWaitFallbackRunnable?.let { mainHandler.removeCallbacks(it) }
        ttsWaitFallbackRunnable = null
        commandTimeoutRunnable?.let { mainHandler.removeCallbacks(it) }
        commandTimeoutRunnable = null
        speakingGraceRunnable?.let { mainHandler.removeCallbacks(it) }
        speakingGraceRunnable = null
    }

    private fun finishWakeSession(
        sessionId: Long,
        hideBubble: Boolean,
        resumeHotword: Boolean,
        reason: String
    ) {
        mainHandler.post {
            if (sessionId > 0L && activeWakeSessionId > 0L && sessionId != activeWakeSessionId) {
                return@post
            }
            cancelAllWakeTimers()
            stopCommandRecognizerNow()
            activeWakeSessionId = 0L
            wakeStage = WakeSessionStage.IDLE
            pausedForForegroundSpeech = false
            pausedForTtsSpeech = false

            if (hideBubble) {
                hideBubbleOverlay(sessionId, force = sessionId == 0L)
            }

            AudioCoordinator.releaseForegroundCommandMic(
                this@AssistantForegroundService,
                resumeHotword = resumeHotword && hotwordDesired
            )

            eventCallback?.invoke("wake_session_ended", mapOf("reason" to reason))
        }
    }

    private fun acquirePartialWakeLock() {
        try {
            val pm = getSystemService(Context.POWER_SERVICE) as PowerManager
            wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "TroLyLiquid3D::HotwordWakeLock")
            wakeLock?.acquire(24 * 60 * 60 * 1000L)
        } catch (_: Exception) {
        }
    }

    // Invoked ONLY when device keyguard is genuinely locked & lockscreen assistant is ON
    private fun wakeScreenAndShowLockscreenUi(sessionId: Long) {
        try {
            val pm = getSystemService(Context.POWER_SERVICE) as PowerManager
            val partial = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "TroLyLiquid3D::WakeTriggerCpu")
            partial.acquire(6500L)
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O_MR1) {
                @Suppress("DEPRECATION")
                val screenLock = pm.newWakeLock(
                    PowerManager.SCREEN_BRIGHT_WAKE_LOCK or PowerManager.ACQUIRE_CAUSES_WAKEUP or PowerManager.ON_AFTER_RELEASE,
                    "TroLyLiquid3D::ScreenWake"
                )
                screenLock.acquire(6500L)
            }
        } catch (_: Exception) {
        }

        val appIntent = Intent(this, MainActivity::class.java).apply {
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP)
            putExtra("open_tab", 3)
            putExtra("hotword_triggered", true)
            putExtra("handled_natively", true)
            putExtra("device_locked", true)
            putExtra("session_id", sessionId)
        }

        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
                val opts = ActivityOptions.makeBasic()
                    .setPendingIntentBackgroundActivityStartMode(ActivityOptions.MODE_BACKGROUND_ACTIVITY_START_ALLOWED)
                startActivity(appIntent, opts.toBundle())
            } else {
                startActivity(appIntent)
            }
        } catch (_: Exception) {
            // If direct launch from background is restricted by OEM lockscreen policy, use high-priority FullScreenIntent ONLY while locked
            try {
                val pendingFlags = PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
                val fullScreenPi = PendingIntent.getActivity(this, 3009, appIntent, pendingFlags)
                val nm = getSystemService(NotificationManager::class.java)
                val wakeNotif = NotificationCompat.Builder(this, "troly_alerts_channel")
                    .setSmallIcon(android.R.drawable.ic_btn_speak_now)
                    .setContentTitle("Trợ Lý Liquid 3D")
                    .setContentText("Dạ em nghe • Đang chờ lệnh trên màn hình khóa")
                    .setPriority(NotificationCompat.PRIORITY_HIGH)
                    .setCategory(NotificationCompat.CATEGORY_CALL)
                    .setAutoCancel(true)
                    .setTimeoutAfter(5500L)
                    .setFullScreenIntent(fullScreenPi, true)
                    .setContentIntent(fullScreenPi)
                    .build()
                nm?.notify(3009, wakeNotif)
            } catch (_: Exception) {
            }
        }
    }

    override fun onTaskRemoved(rootIntent: Intent?) {
        if (isPersistentBackgroundEnabled(this) || hotwordDesired) {
            try {
                val restartIntent = Intent(applicationContext, AssistantForegroundService::class.java).apply {
                    setPackage(packageName)
                    action = ACTION_RESTORE_PERSISTENT_STATE
                    putExtra("restore_source", "task_removed")
                }
                val pi = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    PendingIntent.getForegroundService(
                        applicationContext,
                        1002,
                        restartIntent,
                        PendingIntent.FLAG_ONE_SHOT or PendingIntent.FLAG_IMMUTABLE
                    )
                } else {
                    PendingIntent.getService(
                        applicationContext,
                        1002,
                        restartIntent,
                        PendingIntent.FLAG_ONE_SHOT or PendingIntent.FLAG_IMMUTABLE
                    )
                }
                val alarm = applicationContext.getSystemService(Context.ALARM_SERVICE) as AlarmManager
                alarm.set(AlarmManager.ELAPSED_REALTIME_WAKEUP, SystemClock.elapsedRealtime() + 1000L, pi)
            } catch (_: Exception) {
            }
        }
        super.onTaskRemoved(rootIntent)
    }

    override fun onDestroy() {
        if (activeInstance === this) {
            activeInstance = null
        }
        isRunning = false
        isHotwordActive = false
        cancelAllWakeTimers()
        stopHeartbeatWatchdog()
        stopHotwordRecognizerNow()
        stopCommandRecognizerNow()
        hideBubbleOverlay(0L, force = true)
        aiExecutor.shutdownNow()
        AudioCoordinator.onHotwordServiceDisabled(this)
        try {
            if (wakeLock?.isHeld == true) wakeLock?.release()
        } catch (_: Exception) {
        }
        super.onDestroy()
    }

    private fun createChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val channel = NotificationChannel(
                CHANNEL_ID,
                "Trợ Lý Liquid 3D (24/7)",
                NotificationManager.IMPORTANCE_LOW
            ).apply {
                description = "Trợ lý đang nghe OK trợ lý và đọc thông báo nền 24/24"
                setShowBadge(false)
                lockscreenVisibility = Notification.VISIBILITY_PUBLIC
            }
            val nm = getSystemService(NotificationManager::class.java)
            nm.createNotificationChannel(channel)
        }
    }

    private fun buildStickyNotification(subtitle: String): Notification {
        val openAppIntent = Intent(this, MainActivity::class.java).apply {
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP)
            putExtra("open_tab", 3)
        }
        val openPendingIntent = PendingIntent.getActivity(
            this,
            0,
            openAppIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

        val toggleHotwordIntent = Intent(this, AssistantForegroundService::class.java).apply {
            action = ACTION_TOGGLE_HOTWORD_FROM_NOTIF
        }
        val toggleHotwordPendingIntent = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            PendingIntent.getForegroundService(
                this,
                3002,
                toggleHotwordIntent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
            )
        } else {
            PendingIntent.getService(
                this,
                3002,
                toggleHotwordIntent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
            )
        }

        val toggleLabel = if (hotwordDesired) "Tắt Mic" else "Bật Mic"

        return NotificationCompat.Builder(this, CHANNEL_ID)
            .setContentTitle("Trợ Lý Liquid 3D đang trực 24/7")
            .setContentText(subtitle)
            .setSmallIcon(android.R.drawable.ic_btn_speak_now)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setShowWhen(false)
            .setCategory(NotificationCompat.CATEGORY_SERVICE)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
            .setContentIntent(openPendingIntent)
            .addAction(android.R.drawable.ic_menu_view, "Mở Trợ Lý", openPendingIntent)
            .addAction(android.R.drawable.ic_btn_speak_now, toggleLabel, toggleHotwordPendingIntent)
            .build()
    }

    private fun startForegroundSafely(notification: Notification, fromBoot: Boolean = false) {
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
                var fgType = ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE
                if (!fromBoot) {
                    fgType = fgType or ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK
                    if (hasMicPermission()) {
                        fgType = fgType or ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE
                    }
                    if (ContextCompat.checkSelfPermission(this, Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED ||
                        ContextCompat.checkSelfPermission(this, Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED) {
                        fgType = fgType or ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION
                    }
                }
                ServiceCompat.startForeground(this, NOTIF_ID, notification, fgType)
            } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                ServiceCompat.startForeground(
                    this,
                    NOTIF_ID,
                    notification,
                    ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK
                )
            } else {
                startForeground(NOTIF_ID, notification)
            }
        } catch (_: Throwable) {
            try {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
                    ServiceCompat.startForeground(
                        this,
                        NOTIF_ID,
                        notification,
                        ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE
                    )
                } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    startForeground(NOTIF_ID, notification)
                }
            } catch (_: Throwable) {
            }
        }
    }

    private fun updateNotification(subtitle: String) {
        try {
            val nm = getSystemService(NotificationManager::class.java)
            nm.notify(NOTIF_ID, buildStickyNotification(subtitle))
        } catch (_: Exception) {
        }
    }
}
