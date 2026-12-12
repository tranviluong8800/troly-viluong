package com.troly.liquid3d

import android.app.Notification
import android.app.NotificationManager
import android.content.ComponentName
import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import android.os.Bundle
import android.os.Parcelable
import android.os.PowerManager
import android.service.notification.NotificationListenerService
import android.service.notification.StatusBarNotification
import org.json.JSONArray
import org.json.JSONObject
import java.util.Calendar

class TroLyNotificationListenerService : NotificationListenerService() {

    private var lastSpokenKey = ""
    private var lastSpokenAt = 0L

    override fun onListenerConnected() {
        super.onListenerConnected()
        val prefs = getSharedPreferences(NativeTtsEngine.PREFS_NAME, Context.MODE_PRIVATE)
        if (!prefs.contains("notif_reader_enabled")) {
            prefs.edit().putBoolean("notif_reader_enabled", true).apply()
        }
        AudioCoordinator.init(applicationContext)
    }

    override fun onListenerDisconnected() {
        super.onListenerDisconnected()
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
            try {
                requestRebind(ComponentName(this, TroLyNotificationListenerService::class.java))
            } catch (_: Exception) {
            }
        }
    }

    override fun onNotificationPosted(sbn: StatusBarNotification?) {
        if (sbn == null) return
        val pkg = sbn.packageName ?: return
        if (pkg == packageName) return

        val notification = sbn.notification ?: return
        // Skip persistent ongoing notifications (e.g. music player bars, foreground service notices)
        if ((notification.flags and Notification.FLAG_ONGOING_EVENT) != 0) return

        val prefs = getSharedPreferences(NativeTtsEngine.PREFS_NAME, Context.MODE_PRIVATE)
        val masterEnabled = prefs.getBoolean("notif_reader_enabled", true)
        if (!masterEnabled) return

        val silenceOnDnd = prefs.getBoolean("notif_silence_dnd", true)
        if (silenceOnDnd && isDndActive()) return

        val read24h = prefs.getBoolean("notif_24h", true)
        val currentHour = Calendar.getInstance().get(Calendar.HOUR_OF_DAY)
        if (!read24h) {
            if (currentHour < 6 || currentHour >= 22) return
        } else {
            val hoursJson = prefs.getString("notif_selected_hours", "[]") ?: "[]"
            try {
                val hArr = JSONArray(hoursJson)
                if (hArr.length() > 0) {
                    val allowedHours = mutableSetOf<Int>()
                    for (i in 0 until hArr.length()) {
                        allowedHours.add(hArr.getInt(i))
                    }
                    if (!allowedHours.contains(currentHour)) return
                }
            } catch (_: Exception) {
            }
        }

        val selectedJson = prefs.getString("notif_selected_pkgs", "[]") ?: "[]"
        val selectedList = mutableSetOf<String>()
        try {
            val arr = JSONArray(selectedJson)
            for (i in 0 until arr.length()) {
                selectedList.add(arr.getString(i))
            }
        } catch (_: Exception) {
        }

        if (selectedList.isNotEmpty() && !matchesSelectedPackage(pkg, selectedList)) {
            return
        }

        val extras = notification.extras ?: return
        val extracted = extractNotificationContent(extras, notification.flags) ?: return
        val title = extracted.first
        val text = extracted.second

        if (title.isBlank() && text.isBlank()) return

        val dedupeKey = "$pkg|$title|$text"
        val now = System.currentTimeMillis()
        if (dedupeKey == lastSpokenKey && now - lastSpokenAt < 2200L) return
        lastSpokenKey = dedupeKey
        lastSpokenAt = now

        val appLabel = resolveFriendlyAppLabel(pkg)

        val rawCombined = when {
            title.isNotBlank() && text.isNotBlank() -> "Thông báo từ $appLabel: $title. $text"
            title.isNotBlank() -> "Thông báo từ $appLabel: $title"
            else -> "Thông báo từ $appLabel: $text"
        }
        val spokenText = VietnameseSpeechNormalizer.normalizeForSpeech(rawCombined)

        acquireShortWakeLock()
        // Route through AudioCoordinator so incoming notifications NEVER stop active microphone or overlap assistant TTS
        AudioCoordinator.enqueueOrSpeakNotification(applicationContext, dedupeKey, spokenText, normalize = false)

        persistNotificationHistory(prefs, pkg, appLabel, title, text, spokenText, now)

        val eventPayload = mapOf(
            "packageName" to pkg,
            "appName" to appLabel,
            "title" to title,
            "rawText" to text,
            "spokenText" to spokenText,
            "timestamp" to now
        )
        AssistantForegroundService.eventCallback?.invoke("notification_read", eventPayload)
        ViLuongBridgePlugin.dispatchIntentEvent("notification_read", eventPayload)
    }

    private fun matchesSelectedPackage(pkg: String, selected: Set<String>): Boolean {
        if (selected.contains(pkg)) return true
        // Support Messenger Lite / Facebook Lite aliases seamlessly when user ticks Facebook or Messenger
        if (pkg == "com.facebook.mlite" && selected.contains("com.facebook.orca")) return true
        if (pkg == "com.facebook.orca" && selected.contains("com.facebook.mlite")) return true
        if (pkg == "com.facebook.lite" && selected.contains("com.facebook.katana")) return true
        if (pkg == "com.facebook.katana" && selected.contains("com.facebook.lite")) return true
        return false
    }

    private fun extractNotificationContent(extras: Bundle, flags: Int): Pair<String, String>? {
        val convTitle = extras.getCharSequence(Notification.EXTRA_CONVERSATION_TITLE)?.toString()?.trim() ?: ""
        var title = extras.getCharSequence(Notification.EXTRA_TITLE)?.toString()?.trim() ?: ""
        if (convTitle.isNotBlank() && !title.contains(convTitle)) {
            title = if (title.isNotBlank()) "$convTitle - $title" else convTitle
        }

        // 1. MessagingStyle messages (used by Zalo, Messenger, SMS)
        var messageText = ""
        try {
            val messages: Array<Parcelable>? = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                extras.getParcelableArray(Notification.EXTRA_MESSAGES, Parcelable::class.java)
            } else {
                @Suppress("DEPRECATION")
                extras.getParcelableArray(Notification.EXTRA_MESSAGES)
            }
            if (!messages.isNullOrEmpty()) {
                val lastBundle = messages.lastOrNull() as? Bundle
                val msgBody = lastBundle?.getCharSequence("text")?.toString()?.trim() ?: ""
                val sender = lastBundle?.getCharSequence("sender")?.toString()?.trim() ?: ""
                if (msgBody.isNotBlank()) {
                    if (sender.isNotBlank() && !title.contains(sender)) {
                        title = if (title.isNotBlank()) "$title ($sender)" else sender
                    }
                    messageText = msgBody
                }
            }
        } catch (_: Exception) {
        }

        // 2. InboxStyle lines (used by Zalo / Facebook / Gmail summaries)
        if (messageText.isBlank()) {
            val lines = extras.getCharSequenceArray(Notification.EXTRA_TEXT_LINES)
            if (!lines.isNullOrEmpty()) {
                val lastLine = lines.lastOrNull()?.toString()?.trim() ?: ""
                if (lastLine.isNotBlank()) {
                    messageText = lastLine
                }
            }
        }

        // 3. BigText / Standard Text / SubText
        if (messageText.isBlank()) {
            messageText = (extras.getCharSequence(Notification.EXTRA_BIG_TEXT)
                ?: extras.getCharSequence(Notification.EXTRA_TEXT)
                ?: extras.getCharSequence(Notification.EXTRA_SUB_TEXT))?.toString()?.trim() ?: ""
        }

        // Skip empty Android group summary container notifications so we don't repeat generic counts like "2 tin nhắn mới"
        val isGroupSummary = (flags and Notification.FLAG_GROUP_SUMMARY) != 0
        if (isGroupSummary && (messageText.isBlank() || Regex("^\\d+\\s+(tin nhắn mới|new messages|thông báo mới)$", RegexOption.IGNORE_CASE).matches(messageText))) {
            return null
        }

        return title to messageText
    }

    private fun resolveFriendlyAppLabel(pkg: String): String {
        return when (pkg) {
            "com.zing.zalo" -> "Zalo"
            "com.facebook.orca", "com.facebook.mlite" -> "Messenger"
            "com.facebook.katana", "com.facebook.lite" -> "Facebook"
            "com.mservice.momotransfer" -> "Ví MoMo"
            "com.VCB" -> "VCB Digibank"
            "com.vnid" -> "VNeID"
            else -> try {
                val ai = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                    packageManager.getApplicationInfo(pkg, PackageManager.ApplicationInfoFlags.of(0))
                } else {
                    @Suppress("DEPRECATION")
                    packageManager.getApplicationInfo(pkg, 0)
                }
                packageManager.getApplicationLabel(ai).toString()
            } catch (_: Exception) {
                pkg
            }
        }
    }

    private fun acquireShortWakeLock() {
        try {
            val pm = getSystemService(Context.POWER_SERVICE) as PowerManager
            val wl = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "TroLyLiquid3D::NotifSpeakLock")
            wl.acquire(6000L)
        } catch (_: Exception) {
        }
    }

    private fun persistNotificationHistory(
        prefs: android.content.SharedPreferences,
        pkg: String,
        appLabel: String,
        title: String,
        rawText: String,
        spokenText: String,
        timestamp: Long
    ) {
        try {
            val existingRaw = prefs.getString("pending_notif_history", "[]") ?: "[]"
            val arr = try {
                JSONArray(existingRaw)
            } catch (_: Exception) {
                JSONArray()
            }
            val item = JSONObject().apply {
                put("packageName", pkg)
                put("appName", appLabel)
                put("title", title)
                put("rawText", rawText)
                put("spokenText", spokenText)
                put("timestamp", timestamp)
            }
            val next = JSONArray()
            next.put(item)
            val limit = minOf(arr.length(), 59)
            for (i in 0 until limit) {
                next.put(arr.getJSONObject(i))
            }
            prefs.edit().putString("pending_notif_history", next.toString()).apply()
        } catch (_: Exception) {
        }
    }

    private fun isDndActive(): Boolean {
        val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        return nm.currentInterruptionFilter != NotificationManager.INTERRUPTION_FILTER_ALL
    }
}
