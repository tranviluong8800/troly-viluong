package com.troly.liquid3d

import android.app.Notification
import android.app.NotificationManager
import android.content.Context
import android.service.notification.NotificationListenerService
import android.service.notification.StatusBarNotification
import org.json.JSONArray
import java.util.Calendar

class TroLyNotificationListenerService : NotificationListenerService() {

    private var lastSpokenKey = ""
    private var lastSpokenAt = 0L

    override fun onNotificationPosted(sbn: StatusBarNotification?) {
        if (sbn == null) return
        val pkg = sbn.packageName ?: return
        if (pkg == packageName) return

        val prefs = getSharedPreferences("FlutterSharedPreferences", Context.MODE_PRIVATE)
        val masterEnabled = prefs.getBoolean("flutter.notif_reader_enabled", false)
        if (!masterEnabled) return

        // Check Do Not Disturb silence toggle
        val silenceOnDnd = prefs.getBoolean("flutter.notif_silence_dnd", true)
        if (silenceOnDnd && isDndActive()) return

        // Check 24h vs daytime mode
        val read24h = prefs.getBoolean("flutter.notif_24h", true)
        if (!read24h) {
            val hour = Calendar.getInstance().get(Calendar.HOUR_OF_DAY)
            if (hour < 6 || hour >= 22) return
        }

        // Check user-selected packages list
        val selectedJson = prefs.getString("flutter.notif_selected_pkgs", "[]") ?: "[]"
        val selectedList = mutableSetOf<String>()
        try {
            val arr = JSONArray(selectedJson)
            for (i in 0 until arr.length()) {
                selectedList.add(arr.getString(i))
            }
        } catch (_: Exception) {
        }

        if (selectedList.isNotEmpty() && !selectedList.contains(pkg)) {
            return
        }

        val extras = sbn.notification.extras ?: return
        val title = extras.getCharSequence(Notification.EXTRA_TITLE)?.toString()?.trim() ?: ""
        val text = (extras.getCharSequence(Notification.EXTRA_BIG_TEXT)
            ?: extras.getCharSequence(Notification.EXTRA_TEXT))?.toString()?.trim() ?: ""

        if (title.isBlank() && text.isBlank()) return

        // Deduplicate rapid duplicate banners
        val dedupeKey = "$pkg|$title|$text"
        val now = System.currentTimeMillis()
        if (dedupeKey == lastSpokenKey && now - lastSpokenAt < 4000L) return
        lastSpokenKey = dedupeKey
        lastSpokenAt = now

        val appLabel = try {
            val ai = packageManager.getApplicationInfo(pkg, 0)
            packageManager.getApplicationLabel(ai).toString()
        } catch (_: Exception) {
            pkg
        }

        // Read SMS / bank transfer notification content naturally without hooking banking app internals
        val rawCombined = "Thông báo từ $appLabel: $title. $text"
        val spokenText = VietnameseSpeechNormalizer.normalizeForSpeech(rawCombined)

        NativeTtsEngine.speak(applicationContext, spokenText, normalize = false, interrupt = false)

        AssistantForegroundService.eventCallback?.invoke(
            "notification_read",
            mapOf(
                "packageName" to pkg,
                "appName" to appLabel,
                "title" to title,
                "rawText" to text,
                "spokenText" to spokenText,
                "timestamp" to now
            )
        )
    }

    private fun isDndActive(): Boolean {
        val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        return nm.currentInterruptionFilter != NotificationManager.INTERRUPTION_FILTER_ALL
    }
}
