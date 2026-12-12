package com.troly.liquid3d

import android.content.Context
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import android.os.SystemClock
import java.util.ArrayDeque
import java.util.UUID

object AudioCoordinator {

    enum class MicOwner {
        NONE,
        HOTWORD_SERVICE,
        FOREGROUND_COMMAND
    }

    enum class TtsPhase {
        IDLE,
        SPEAKING_ASSISTANT,
        SPEAKING_NOTIFICATION
    }

    data class PendingNotification(
        val key: String,
        val spokenText: String,
        val enqueuedAtMs: Long
    )

    private const val MAX_NOTIF_QUEUE = 25
    private const val POST_TTS_ECHO_GUARD_MS = 360L
    private const val NOTIF_GAP_MS = 180L
    private const val NOTIF_DEDUPE_WINDOW_MS = 3000L

    private val lock = Any()
    private val mainHandler = Handler(Looper.getMainLooper())
    private val notificationQueue = ArrayDeque<PendingNotification>()

    @Volatile
    private var appContext: Context? = null

    @Volatile
    private var micOwner: MicOwner = MicOwner.NONE

    @Volatile
    private var ttsPhase: TtsPhase = TtsPhase.IDLE

    @Volatile
    private var activeAssistantUtteranceId: String? = null

    @Volatile
    private var activeNotificationUtteranceId: String? = null

    @Volatile
    private var ttsEchoGuardUntilMs: Long = 0L

    @Volatile
    private var audioFocusGranted = false

    private var audioFocusRequest: AudioFocusRequest? = null
    private var drainRunnable: Runnable? = null
    private var resumeHotwordRunnable: Runnable? = null

    var onAssistantSpeechStarted: (() -> Unit)? = null
    var onAssistantSpeechFinished: (() -> Unit)? = null

    private fun dispatchAssistantSpeechFinished() {
        mainHandler.post {
            onAssistantSpeechFinished?.invoke()
            AssistantForegroundService.notifyAssistantTtsFinished()
        }
    }

    private val audioFocusListener = AudioManager.OnAudioFocusChangeListener { focusChange ->
        when (focusChange) {
            AudioManager.AUDIOFOCUS_LOSS,
            AudioManager.AUDIOFOCUS_LOSS_TRANSIENT -> {
                val ctx = appContext ?: return@OnAudioFocusChangeListener
                val notifyAssistantDone: Boolean
                synchronized(lock) {
                    notifyAssistantDone = ttsPhase == TtsPhase.SPEAKING_ASSISTANT
                    activeAssistantUtteranceId = null
                    activeNotificationUtteranceId = null
                    ttsPhase = TtsPhase.IDLE
                    audioFocusGranted = false
                    ttsEchoGuardUntilMs = SystemClock.elapsedRealtime() + POST_TTS_ECHO_GUARD_MS
                }
                NativeTtsEngine.stopInternalOnly()
                if (notifyAssistantDone) {
                    dispatchAssistantSpeechFinished()
                }
                scheduleHotwordResumeAfterEchoGuard(ctx, POST_TTS_ECHO_GUARD_MS)
            }
        }
    }

    fun init(context: Context) {
        val appCtx = context.applicationContext
        appContext = appCtx
        NativeTtsEngine.init(appCtx)
    }

    fun getMicOwner(): MicOwner = micOwner

    fun getTtsPhase(): TtsPhase = ttsPhase

    fun isAssistantSpeakingOrBusy(): Boolean {
        return synchronized(lock) {
            micOwner == MicOwner.FOREGROUND_COMMAND ||
                ttsPhase != TtsPhase.IDLE ||
                SystemClock.elapsedRealtime() < ttsEchoGuardUntilMs
        }
    }

    fun canHotwordServiceRecognize(context: Context): Boolean {
        val now = SystemClock.elapsedRealtime()
        return synchronized(lock) {
            if (!AssistantForegroundService.isHotwordEnabledPref(context)) {
                false
            } else if (micOwner == MicOwner.FOREGROUND_COMMAND) {
                false
            } else if (ttsPhase != TtsPhase.IDLE) {
                false
            } else if (now < ttsEchoGuardUntilMs) {
                false
            } else {
                true
            }
        }
    }

    fun registerHotwordRecognizerActive(active: Boolean) {
        synchronized(lock) {
            if (active) {
                if (micOwner == MicOwner.NONE) {
                    micOwner = MicOwner.HOTWORD_SERVICE
                }
            } else if (micOwner == MicOwner.HOTWORD_SERVICE) {
                micOwner = MicOwner.NONE
            }
        }
    }

    fun acquireForegroundCommandMic(context: Context) {
        val appCtx = context.applicationContext
        init(appCtx)
        val stopNotifPlayback: Boolean
        synchronized(lock) {
            cancelScheduledDrainLocked()
            cancelScheduledHotwordResumeLocked()
            micOwner = MicOwner.FOREGROUND_COMMAND
            stopNotifPlayback = ttsPhase == TtsPhase.SPEAKING_NOTIFICATION
            if (stopNotifPlayback) {
                activeNotificationUtteranceId = null
                ttsPhase = TtsPhase.IDLE
            }
        }
        AssistantForegroundService.pauseHotwordForCommandImmediate()
        if (stopNotifPlayback) {
            NativeTtsEngine.stopInternalOnly()
            abandonAudioFocus(appCtx)
        }
    }

    fun releaseForegroundCommandMic(context: Context, resumeHotword: Boolean) {
        val appCtx = context.applicationContext
        init(appCtx)
        val hasQueuedNotifs: Boolean
        val shouldResumeHotword: Boolean
        val waitMs: Long
        synchronized(lock) {
            if (micOwner == MicOwner.FOREGROUND_COMMAND) {
                micOwner = MicOwner.NONE
            }
            hasQueuedNotifs = notificationQueue.isNotEmpty() && ttsPhase == TtsPhase.IDLE
            shouldResumeHotword = resumeHotword &&
                ttsPhase == TtsPhase.IDLE &&
                !hasQueuedNotifs &&
                AssistantForegroundService.isHotwordEnabledPref(appCtx)
            waitMs = computeRemainingEchoGuardMs().coerceAtLeast(180L)
        }
        if (hasQueuedNotifs) {
            scheduleDrainNotifications(appCtx, waitMs)
        } else if (shouldResumeHotword) {
            scheduleHotwordResumeAfterEchoGuard(appCtx, waitMs)
        }
    }

    fun onHotwordServiceEnabled(context: Context) {
        val appCtx = context.applicationContext
        init(appCtx)
        synchronized(lock) {
            if (micOwner == MicOwner.FOREGROUND_COMMAND) {
                micOwner = MicOwner.NONE
            }
        }
    }

    fun onHotwordServiceDisabled(context: Context) {
        synchronized(lock) {
            cancelScheduledHotwordResumeLocked()
            if (micOwner == MicOwner.HOTWORD_SERVICE) {
                micOwner = MicOwner.NONE
            }
        }
    }

    fun speakAssistant(
        context: Context,
        rawText: String,
        normalize: Boolean = true,
        interrupt: Boolean = true
    ): String? {
        val appCtx = context.applicationContext
        init(appCtx)

        if (NativeTtsEngine.isMuted(appCtx)) {
            dispatchAssistantSpeechFinished()
            return null
        }

        val finalText = if (normalize) {
            VietnameseSpeechNormalizer.normalizeForSpeech(rawText)
        } else {
            rawText.trim()
        }
        if (finalText.isBlank()) {
            dispatchAssistantSpeechFinished()
            return null
        }

        val utteranceId = "asst_${UUID.randomUUID()}"
        val flushEngine: Boolean
        synchronized(lock) {
            cancelScheduledDrainLocked()
            cancelScheduledHotwordResumeLocked()
            val wasNotif = ttsPhase == TtsPhase.SPEAKING_NOTIFICATION
            flushEngine = interrupt || wasNotif
            activeNotificationUtteranceId = null
            activeAssistantUtteranceId = utteranceId
            ttsPhase = TtsPhase.SPEAKING_ASSISTANT
            ttsEchoGuardUntilMs = SystemClock.elapsedRealtime() + 2500L
        }

        AssistantForegroundService.pauseHotwordForTtsImmediate()
        requestTransientDuckFocus(appCtx)
        NativeTtsEngine.speakQueued(appCtx, finalText, utteranceId, flush = flushEngine)
        mainHandler.post { onAssistantSpeechStarted?.invoke() }
        return utteranceId
    }

    fun stopAssistantSpeech(context: Context) {
        val appCtx = context.applicationContext
        init(appCtx)
        val notifyAssistantDone: Boolean
        val hasQueuedNotifs: Boolean
        synchronized(lock) {
            cancelScheduledDrainLocked()
            notifyAssistantDone = activeAssistantUtteranceId != null || ttsPhase == TtsPhase.SPEAKING_ASSISTANT
            activeAssistantUtteranceId = null
            activeNotificationUtteranceId = null
            ttsPhase = TtsPhase.IDLE
            ttsEchoGuardUntilMs = SystemClock.elapsedRealtime() + POST_TTS_ECHO_GUARD_MS
            hasQueuedNotifs = notificationQueue.isNotEmpty() && micOwner != MicOwner.FOREGROUND_COMMAND
        }
        NativeTtsEngine.stopInternalOnly()
        abandonAudioFocus(appCtx)
        if (notifyAssistantDone) {
            dispatchAssistantSpeechFinished()
        }
        if (hasQueuedNotifs) {
            scheduleDrainNotifications(appCtx, POST_TTS_ECHO_GUARD_MS)
        } else {
            scheduleHotwordResumeAfterEchoGuard(appCtx, POST_TTS_ECHO_GUARD_MS)
        }
    }

    fun onMutedChanged(context: Context, muted: Boolean) {
        val appCtx = context.applicationContext
        if (!muted) return
        val notifyAssistantDone: Boolean
        synchronized(lock) {
            cancelScheduledDrainLocked()
            notificationQueue.clear()
            notifyAssistantDone = activeAssistantUtteranceId != null || ttsPhase == TtsPhase.SPEAKING_ASSISTANT
            activeAssistantUtteranceId = null
            activeNotificationUtteranceId = null
            ttsPhase = TtsPhase.IDLE
            ttsEchoGuardUntilMs = 0L
        }
        NativeTtsEngine.stopInternalOnly()
        abandonAudioFocus(appCtx)
        if (notifyAssistantDone) {
            dispatchAssistantSpeechFinished()
        }
        scheduleHotwordResumeAfterEchoGuard(appCtx, 200L)
    }

    fun enqueueOrSpeakNotification(
        context: Context,
        dedupeKey: String,
        rawText: String,
        normalize: Boolean = false
    ) {
        val appCtx = context.applicationContext
        init(appCtx)

        if (NativeTtsEngine.isMuted(appCtx)) return

        val spokenText = if (normalize) {
            VietnameseSpeechNormalizer.normalizeForSpeech(rawText)
        } else {
            rawText.trim()
        }
        if (spokenText.isBlank()) return

        val now = SystemClock.elapsedRealtime()
        var immediateText: String? = null
        var immediateUtteranceId: String? = null
        var scheduleDrainDelayMs: Long? = null

        synchronized(lock) {
            val isDuplicateInQueue = notificationQueue.any {
                it.key == dedupeKey && (now - it.enqueuedAtMs) < NOTIF_DEDUPE_WINDOW_MS
            }
            if (isDuplicateInQueue) return

            val assistantOrMicBusy = micOwner == MicOwner.FOREGROUND_COMMAND ||
                ttsPhase != TtsPhase.IDLE ||
                now < ttsEchoGuardUntilMs

            if (assistantOrMicBusy) {
                while (notificationQueue.size >= MAX_NOTIF_QUEUE) {
                    notificationQueue.removeFirst()
                }
                notificationQueue.addLast(PendingNotification(dedupeKey, spokenText, now))
                if (micOwner != MicOwner.FOREGROUND_COMMAND && ttsPhase == TtsPhase.IDLE) {
                    scheduleDrainDelayMs = computeRemainingEchoGuardMs().coerceAtLeast(NOTIF_GAP_MS)
                }
            } else {
                val utteranceId = "notif_${UUID.randomUUID()}"
                activeNotificationUtteranceId = utteranceId
                ttsPhase = TtsPhase.SPEAKING_NOTIFICATION
                ttsEchoGuardUntilMs = now + 2500L
                immediateText = spokenText
                immediateUtteranceId = utteranceId
            }
        }

        if (scheduleDrainDelayMs != null) {
            scheduleDrainNotifications(appCtx, scheduleDrainDelayMs!!)
            return
        }

        val textToSpeak = immediateText ?: return
        val uid = immediateUtteranceId ?: return
        dispatchNotificationUtterance(appCtx, textToSpeak, uid)
    }

    private fun dispatchNotificationUtterance(
        appCtx: Context,
        spokenText: String,
        utteranceId: String
    ) {
        acquireShortWakeLock(appCtx, 6500L)
        AssistantForegroundService.pauseHotwordForTtsImmediate()
        requestTransientDuckFocus(appCtx)
        NativeTtsEngine.speakQueued(appCtx, spokenText, utteranceId, flush = false)
    }

    fun onEngineSpeechStarted(utteranceId: String?) {
        val now = SystemClock.elapsedRealtime()
        synchronized(lock) {
            if (utteranceId == activeAssistantUtteranceId || utteranceId == activeNotificationUtteranceId) {
                ttsEchoGuardUntilMs = maxOf(ttsEchoGuardUntilMs, now + 8000L)
            }
        }
    }

    fun onEngineSpeechDone(utteranceId: String?, hadError: Boolean = false) {
        val ctx = appContext ?: return
        val now = SystemClock.elapsedRealtime()

        var fireAssistantFinished = false
        var shouldDrainNext = false
        var shouldAbandonFocus = false
        var resumeDelayMs = POST_TTS_ECHO_GUARD_MS

        synchronized(lock) {
            when {
                utteranceId != null && utteranceId == activeAssistantUtteranceId -> {
                    activeAssistantUtteranceId = null
                    if (ttsPhase == TtsPhase.SPEAKING_ASSISTANT) {
                        ttsPhase = TtsPhase.IDLE
                    }
                    ttsEchoGuardUntilMs = now + POST_TTS_ECHO_GUARD_MS
                    fireAssistantFinished = true
                }
                utteranceId != null && utteranceId.startsWith("asst_") -> {
                    // Older assistant utterance preempted by QUEUE_FLUSH: do not disturb active utterance
                    return
                }
                utteranceId != null && utteranceId == activeNotificationUtteranceId -> {
                    activeNotificationUtteranceId = null
                    if (ttsPhase == TtsPhase.SPEAKING_NOTIFICATION) {
                        ttsPhase = TtsPhase.IDLE
                    }
                    ttsEchoGuardUntilMs = now + 300L
                    resumeDelayMs = 300L
                }
                utteranceId != null && utteranceId.startsWith("notif_") -> {
                    return
                }
                else -> {
                    if (ttsPhase == TtsPhase.SPEAKING_ASSISTANT) {
                        activeAssistantUtteranceId = null
                        ttsPhase = TtsPhase.IDLE
                        fireAssistantFinished = true
                    } else if (ttsPhase == TtsPhase.SPEAKING_NOTIFICATION) {
                        activeNotificationUtteranceId = null
                        ttsPhase = TtsPhase.IDLE
                    }
                    ttsEchoGuardUntilMs = now + POST_TTS_ECHO_GUARD_MS
                }
            }

            if (ttsPhase == TtsPhase.IDLE) {
                if (notificationQueue.isNotEmpty() && micOwner != MicOwner.FOREGROUND_COMMAND && !NativeTtsEngine.isMuted(ctx)) {
                    shouldDrainNext = true
                } else {
                    shouldAbandonFocus = true
                }
            }
        }

        if (fireAssistantFinished) {
            dispatchAssistantSpeechFinished()
        }

        if (shouldDrainNext) {
            val delay = if (hadError) 250L else NOTIF_GAP_MS
            scheduleDrainNotifications(ctx, delay)
        } else if (shouldAbandonFocus) {
            abandonAudioFocus(ctx)
            scheduleHotwordResumeAfterEchoGuard(ctx, resumeDelayMs)
        }
    }

    fun shutdown(context: Context) {
        val appCtx = context.applicationContext
        synchronized(lock) {
            cancelScheduledDrainLocked()
            cancelScheduledHotwordResumeLocked()
            notificationQueue.clear()
            activeAssistantUtteranceId = null
            activeNotificationUtteranceId = null
            ttsPhase = TtsPhase.IDLE
            micOwner = MicOwner.NONE
            ttsEchoGuardUntilMs = 0L
        }
        NativeTtsEngine.shutdown()
        abandonAudioFocus(appCtx)
    }

    private fun computeRemainingEchoGuardMs(): Long {
        val remaining = ttsEchoGuardUntilMs - SystemClock.elapsedRealtime()
        return if (remaining > 0L) remaining else 0L
    }

    private fun cancelScheduledDrainLocked() {
        drainRunnable?.let { mainHandler.removeCallbacks(it) }
        drainRunnable = null
    }

    private fun cancelScheduledHotwordResumeLocked() {
        resumeHotwordRunnable?.let { mainHandler.removeCallbacks(it) }
        resumeHotwordRunnable = null
    }

    private fun scheduleDrainNotifications(ctx: Context, delayMs: Long) {
        val runnable = Runnable {
            drainNextQueuedNotification(ctx)
        }
        synchronized(lock) {
            cancelScheduledDrainLocked()
            drainRunnable = runnable
        }
        mainHandler.postDelayed(runnable, delayMs.coerceAtLeast(60L))
    }

    private fun drainNextQueuedNotification(ctx: Context) {
        if (NativeTtsEngine.isMuted(ctx)) {
            synchronized(lock) {
                notificationQueue.clear()
                drainRunnable = null
            }
            abandonAudioFocus(ctx)
            scheduleHotwordResumeAfterEchoGuard(ctx, 200L)
            return
        }

        var nextItem: PendingNotification? = null
        var nextUtteranceId: String? = null
        var shouldResumeHotword = false

        synchronized(lock) {
            drainRunnable = null
            if (micOwner == MicOwner.FOREGROUND_COMMAND || ttsPhase != TtsPhase.IDLE) {
                return
            }
            val now = SystemClock.elapsedRealtime()
            val remainingGuard = ttsEchoGuardUntilMs - now
            if (remainingGuard > 0L) {
                scheduleDrainNotifications(ctx, remainingGuard + 40L)
                return
            }
            nextItem = notificationQueue.pollFirst()
            if (nextItem == null) {
                shouldResumeHotword = true
            } else {
                val uid = "notif_${UUID.randomUUID()}"
                activeNotificationUtteranceId = uid
                ttsPhase = TtsPhase.SPEAKING_NOTIFICATION
                ttsEchoGuardUntilMs = now + 2500L
                nextUtteranceId = uid
            }
        }

        val item = nextItem
        val uid = nextUtteranceId
        if (item != null && uid != null) {
            dispatchNotificationUtterance(ctx, item.spokenText, uid)
        } else if (shouldResumeHotword) {
            abandonAudioFocus(ctx)
            scheduleHotwordResumeAfterEchoGuard(ctx, POST_TTS_ECHO_GUARD_MS)
        }
    }

    private fun scheduleHotwordResumeAfterEchoGuard(ctx: Context, delayMs: Long) {
        val runnable = Runnable {
            synchronized(lock) {
                resumeHotwordRunnable = null
                if (micOwner == MicOwner.FOREGROUND_COMMAND || ttsPhase != TtsPhase.IDLE) {
                    return@Runnable
                }
                if (notificationQueue.isNotEmpty() && !NativeTtsEngine.isMuted(ctx)) {
                    scheduleDrainNotifications(ctx, NOTIF_GAP_MS)
                    return@Runnable
                }
            }
            AssistantForegroundService.resumeHotwordAfterTts(ctx)
        }
        synchronized(lock) {
            cancelScheduledHotwordResumeLocked()
            resumeHotwordRunnable = runnable
        }
        mainHandler.postDelayed(runnable, delayMs.coerceAtLeast(100L))
    }

    private fun requestTransientDuckFocus(ctx: Context) {
        synchronized(lock) {
            if (audioFocusGranted) return
        }
        try {
            val am = ctx.getSystemService(Context.AUDIO_SERVICE) as? AudioManager ?: return
            val granted: Int
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                val attrs = AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_ASSISTANCE_ACCESSIBILITY)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                    .build()
                val req = audioFocusRequest ?: AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK)
                    .setAudioAttributes(attrs)
                    .setAcceptsDelayedFocusGain(false)
                    .setWillPauseWhenDucked(false)
                    .setOnAudioFocusChangeListener(audioFocusListener, mainHandler)
                    .build()
                    .also { audioFocusRequest = it }
                granted = am.requestAudioFocus(req)
            } else {
                @Suppress("DEPRECATION")
                granted = am.requestAudioFocus(
                    audioFocusListener,
                    AudioManager.STREAM_MUSIC,
                    AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK
                )
            }
            synchronized(lock) {
                audioFocusGranted = granted == AudioManager.AUDIOFOCUS_REQUEST_GRANTED
            }
        } catch (_: Exception) {
        }
    }

    private fun abandonAudioFocus(ctx: Context) {
        val wasGranted: Boolean
        synchronized(lock) {
            wasGranted = audioFocusGranted
            audioFocusGranted = false
        }
        if (!wasGranted) return
        try {
            val am = ctx.getSystemService(Context.AUDIO_SERVICE) as? AudioManager ?: return
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                audioFocusRequest?.let { am.abandonAudioFocusRequest(it) }
            } else {
                @Suppress("DEPRECATION")
                am.abandonAudioFocus(audioFocusListener)
            }
        } catch (_: Exception) {
        }
    }

    private fun acquireShortWakeLock(ctx: Context, timeoutMs: Long) {
        try {
            val pm = ctx.getSystemService(Context.POWER_SERVICE) as? PowerManager ?: return
            val wl = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "TroLyLiquid3D::NotifSpeakLock")
            wl.acquire(timeoutMs)
        } catch (_: Exception) {
        }
    }
}
