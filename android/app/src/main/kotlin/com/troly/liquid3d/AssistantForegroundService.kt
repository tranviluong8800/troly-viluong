package com.troly.liquid3d

import android.app.*
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.IBinder
import android.os.PowerManager
import android.os.SystemClock
import androidx.core.app.NotificationCompat
import org.json.JSONObject
import org.vosk.Model
import org.vosk.Recognizer
import org.vosk.android.RecognitionListener
import org.vosk.android.SpeechService
import java.io.File

class AssistantForegroundService : Service(), RecognitionListener {

    companion object {
        const val CHANNEL_ID = "troly_247_channel"
        const val NOTIF_ID = 3001
        const val ACTION_UPDATE_CONFIG = "com.troly.liquid3d.UPDATE_HOTWORD"
        const val ACTION_START_DICTATION = "com.troly.liquid3d.START_DICTATION"
        const val ACTION_STOP_DICTATION = "com.troly.liquid3d.STOP_DICTATION"
        const val ACTION_ENABLE_FROM_TILE = "com.troly.liquid3d.ENABLE_FROM_TILE"
        const val ACTION_DISABLE_FROM_TILE = "com.troly.liquid3d.DISABLE_FROM_TILE"

        var eventCallback: ((String, Map<String, Any?>) -> Unit)? = null
        var isRunning = false
    }

    private var wakeLock: PowerManager.WakeLock? = null
    private var voskModel: Model? = null
    private var speechService: SpeechService? = null
    private var hotwordPhrase = "ok trợ lý"
    private var lockscreenEnabled = true
    private var isCommandCaptureMode = false

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        isRunning = true
        createChannel()
        startForeground(NOTIF_ID, buildStickyNotification("Đang chạy nền 24/7 • Chờ \"$hotwordPhrase\""))
        acquirePartialWakeLock()
        NativeTtsEngine.init(this)
        loadHotwordPrefs()
        val prefs = getSharedPreferences("FlutterSharedPreferences", Context.MODE_PRIVATE)
        if (prefs.getBoolean(AssistantQuickSettingsTileService.KEY_ASSISTANT_TILE_ENABLED, true)) {
            initVoskIfAvailable()
        }
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            ACTION_UPDATE_CONFIG -> {
                loadHotwordPrefs()
                updateNotification("Đang chạy nền 24/7 • Lệnh gọi: \"$hotwordPhrase\"")
                initVoskIfAvailable()
            }
            ACTION_START_DICTATION -> {
                isCommandCaptureMode = true
                setOverlayListening(true)
                initVoskIfAvailable()
            }
            ACTION_STOP_DICTATION -> {
                isCommandCaptureMode = false
                setOverlayListening(false)
            }
            ACTION_ENABLE_FROM_TILE -> {
                loadHotwordPrefs()
                isCommandCaptureMode = false
                setOverlayListening(true)
                updateNotification("Trợ Lý: BẬT • Đang nghe \"$hotwordPhrase\"")
                initVoskIfAvailable()
            }
            ACTION_DISABLE_FROM_TILE -> {
                isCommandCaptureMode = false
                setOverlayListening(false)
                speechService?.stop()
                speechService?.shutdown()
                speechService = null
                updateNotification("Trợ Lý: TẮT (Bấm Tile Quick Settings để bật)")
            }
        }
        return START_STICKY
    }

    private fun loadHotwordPrefs() {
        val prefs = getSharedPreferences("FlutterSharedPreferences", Context.MODE_PRIVATE)
        hotwordPhrase = (prefs.getString("flutter.hotword_phrase", "OK Trợ lý") ?: "OK Trợ lý")
            .lowercase()
            .trim()
        lockscreenEnabled = prefs.getBoolean("flutter.lockscreen_assistant", true)
    }

    private fun initVoskIfAvailable() {
        val modelDir = File(filesDir, "vosk-model-vi")
        if (!modelDir.exists() || !modelDir.isDirectory) return
        if (speechService != null) return

        Thread {
            try {
                voskModel = Model(modelDir.absolutePath)
                val recognizer = Recognizer(voskModel, 16000.0f)
                speechService = SpeechService(recognizer, 16000.0f).apply {
                    startListening(this@AssistantForegroundService)
                }
            } catch (_: Exception) {
                // Model incomplete or microphone permission not granted yet
            }
        }.start()
    }

    private fun acquirePartialWakeLock() {
        try {
            val pm = getSystemService(Context.POWER_SERVICE) as PowerManager
            wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "TroLyLiquid3D::HotwordWakeLock")
            wakeLock?.acquire(24 * 60 * 60 * 1000L)
        } catch (_: Exception) {
        }
    }

    private fun wakeScreenAndShowBubble() {
        try {
            val pm = getSystemService(Context.POWER_SERVICE) as PowerManager
            @Suppress("DEPRECATION")
            val screenLock = pm.newWakeLock(
                PowerManager.FULL_WAKE_LOCK or PowerManager.ACQUIRE_CAUSES_WAKEUP or PowerManager.ON_AFTER_RELEASE,
                "TroLyLiquid3D::ScreenWake"
            )
            screenLock.acquire(8000L)
        } catch (_: Exception) {
        }

        val bubbleIntent = Intent(this, FloatingBubbleService::class.java).apply {
            action = FloatingBubbleService.ACTION_SHOW
            putExtra("listening", true)
        }
        startService(bubbleIntent)

        val appIntent = Intent(this, MainActivity::class.java).apply {
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
            putExtra("open_tab", 2)
            putExtra("hotword_triggered", true)
        }
        startActivity(appIntent)
    }

    private fun setOverlayListening(listening: Boolean) {
        val intent = Intent(this, FloatingBubbleService::class.java).apply {
            action = FloatingBubbleService.ACTION_SET_LISTENING
            putExtra("listening", listening)
        }
        startService(intent)
    }

    override fun onPartialResult(hypothesis: String?) {
        handleVoskText(hypothesis, isFinal = false)
    }

    override fun onResult(hypothesis: String?) {
        handleVoskText(hypothesis, isFinal = true)
    }

    override fun onFinalResult(hypothesis: String?) {
        handleVoskText(hypothesis, isFinal = true)
    }

    private fun handleVoskText(jsonRaw: String?, isFinal: Boolean) {
        if (jsonRaw.isNullOrBlank()) return
        try {
            val obj = JSONObject(jsonRaw)
            val text = (obj.optString("text").ifBlank { obj.optString("partial") }).trim()
            if (text.isBlank()) return
            val lower = text.lowercase()

            val cleanHotword = hotwordPhrase.ifBlank { "ok trợ lý" }
            val matchedHotword = lower.contains(cleanHotword) ||
                lower.contains(cleanHotword.replace("lý", "lí")) ||
                lower.contains("ok trợ lý") ||
                lower.contains("ok trợ lí")
            if (!isCommandCaptureMode && matchedHotword) {
                isCommandCaptureMode = true
                if (lockscreenEnabled) {
                    wakeScreenAndShowBubble()
                }
                eventCallback?.invoke("hotword_detected", mapOf("phrase" to text))
                NativeTtsEngine.speak(this, "Dạ em nghe đây anh", normalize = false, interrupt = true)
            } else if (isCommandCaptureMode && isFinal) {
                isCommandCaptureMode = false
                setOverlayListening(false)
                eventCallback?.invoke("vosk_command", mapOf("text" to text))
            }
        } catch (_: Exception) {
        }
    }

    override fun onError(exception: Exception?) {
        // Keep service resilient
    }

    override fun onTimeout() {
        isCommandCaptureMode = false
        setOverlayListening(false)
    }

    override fun onTaskRemoved(rootIntent: Intent?) {
        // Keep running 24/7 even when swiped out of recents (for Xiaomi/Oppo/Vivo)
        val restartIntent = Intent(applicationContext, AssistantForegroundService::class.java).apply {
            setPackage(packageName)
        }
        val pi = PendingIntent.getService(
            applicationContext,
            1002,
            restartIntent,
            PendingIntent.FLAG_ONE_SHOT or PendingIntent.FLAG_IMMUTABLE
        )
        val alarm = applicationContext.getSystemService(Context.ALARM_SERVICE) as AlarmManager
        alarm.set(AlarmManager.ELAPSED_REALTIME_WAKEUP, SystemClock.elapsedRealtime() + 1200L, pi)
        super.onTaskRemoved(rootIntent)
    }

    override fun onDestroy() {
        isRunning = false
        speechService?.stop()
        speechService?.shutdown()
        speechService = null
        voskModel?.close()
        voskModel = null
        if (wakeLock?.isHeld == true) wakeLock?.release()
        super.onDestroy()
    }

    private fun createChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val channel = NotificationChannel(
                CHANNEL_ID,
                "Trợ Lý Liquid 3D (24/7)",
                NotificationManager.IMPORTANCE_LOW
            ).apply {
                description = "Giữ trợ lý nghe lệnh màn hình khóa và đọc thông báo nền 24/24"
                setShowBadge(false)
            }
            val nm = getSystemService(NotificationManager::class.java)
            nm.createNotificationChannel(channel)
        }
    }

    private fun buildStickyNotification(subtitle: String): Notification {
        val openIntent = PendingIntent.getActivity(
            this,
            0,
            Intent(this, MainActivity::class.java),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
        return NotificationCompat.Builder(this, CHANNEL_ID)
            .setContentTitle("Trợ Lý Liquid 3D đang trực 24/7")
            .setContentText(subtitle)
            .setSmallIcon(android.R.drawable.ic_btn_speak_now)
            .setOngoing(true)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .setContentIntent(openIntent)
            .build()
    }

    private fun updateNotification(subtitle: String) {
        val nm = getSystemService(NotificationManager::class.java)
        nm.notify(NOTIF_ID, buildStickyNotification(subtitle))
    }
}
