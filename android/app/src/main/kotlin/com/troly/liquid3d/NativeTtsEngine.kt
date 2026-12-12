package com.troly.liquid3d

import android.content.Context
import android.media.AudioAttributes
import android.media.AudioManager
import android.os.Bundle
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import java.util.Locale
import java.util.UUID

object NativeTtsEngine {
    const val PREFS_NAME = "TroLyPrefs"
    const val KEY_VOLUME = "app_volume_float"
    const val KEY_RATE = "tts_rate_float"
    const val KEY_PITCH = "tts_pitch_float"
    const val KEY_MUTED = "tts_muted"

    private data class QueuedUtterance(
        val text: String,
        val utteranceId: String,
        val flush: Boolean
    )

    private var tts: TextToSpeech? = null
    private var isReady = false
    private var isInitializing = false
    private var lastAppContext: Context? = null
    private var appVolume: Float = 0.9f
    private var speechRate: Float = 1.0f
    private var pitch: Float = 1.0f
    private var isMuted: Boolean = false
    private val pendingItems = mutableListOf<QueuedUtterance>()
    var onSpeechStarted: (() -> Unit)? = null
    var onSpeechFinished: (() -> Unit)? = null

    fun init(context: Context) {
        val appCtx = context.applicationContext
        lastAppContext = appCtx
        val prefs = appCtx.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        appVolume = prefs.getFloat(KEY_VOLUME, 0.9f)
        speechRate = prefs.getFloat(KEY_RATE, 1.0f)
        pitch = prefs.getFloat(KEY_PITCH, 1.0f)
        isMuted = prefs.getBoolean(KEY_MUTED, false)

        if (tts != null || isInitializing) return

        isInitializing = true
        try {
            tts = TextToSpeech(appCtx) { status ->
                isInitializing = false
                if (status == TextToSpeech.SUCCESS) {
                    isReady = true
                    tts?.language = Locale("vi", "VN")
                    val attrs = AudioAttributes.Builder()
                        .setUsage(AudioAttributes.USAGE_ASSISTANCE_ACCESSIBILITY)
                        .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                        .build()
                    tts?.setAudioAttributes(attrs)
                    tts?.setSpeechRate(speechRate)
                    tts?.setPitch(pitch)
                    tts?.setOnUtteranceProgressListener(object : UtteranceProgressListener() {
                        override fun onStart(utteranceId: String?) {
                            AudioCoordinator.onEngineSpeechStarted(utteranceId)
                            if (utteranceId == null || utteranceId.startsWith("asst_")) {
                                onSpeechStarted?.invoke()
                            }
                        }

                        override fun onDone(utteranceId: String?) {
                            AudioCoordinator.onEngineSpeechDone(utteranceId, hadError = false)
                            if (utteranceId == null || utteranceId.startsWith("asst_")) {
                                onSpeechFinished?.invoke()
                            }
                        }

                        @Deprecated("Deprecated in Java")
                        override fun onError(utteranceId: String?) {
                            AudioCoordinator.onEngineSpeechDone(utteranceId, hadError = true)
                            if (utteranceId == null || utteranceId.startsWith("asst_")) {
                                onSpeechFinished?.invoke()
                            }
                        }

                        override fun onError(utteranceId: String?, errorCode: Int) {
                            AudioCoordinator.onEngineSpeechDone(utteranceId, hadError = true)
                            if (utteranceId == null || utteranceId.startsWith("asst_")) {
                                onSpeechFinished?.invoke()
                            }
                        }
                    })
                    val queued = synchronized(pendingItems) {
                        val copy = pendingItems.toList()
                        pendingItems.clear()
                        copy
                    }
                    for (item in queued) {
                        speakQueued(appCtx, item.text, item.utteranceId, item.flush)
                    }
                } else {
                    isReady = false
                    try {
                        tts?.shutdown()
                    } catch (_: Exception) {
                    }
                    tts = null
                    val failed = synchronized(pendingItems) {
                        val copy = pendingItems.toList()
                        pendingItems.clear()
                        copy
                    }
                    for (item in failed) {
                        AudioCoordinator.onEngineSpeechDone(item.utteranceId, hadError = true)
                    }
                }
            }
        } catch (_: Exception) {
            isInitializing = false
            isReady = false
            tts = null
        }
    }

    fun setMuted(context: Context, muted: Boolean) {
        isMuted = muted
        val prefs = context.applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        prefs.edit().putBoolean(KEY_MUTED, muted).apply()
        AudioCoordinator.onMutedChanged(context, muted)
    }

    fun isMuted(context: Context): Boolean {
        val prefs = context.applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        isMuted = prefs.getBoolean(KEY_MUTED, false)
        return isMuted
    }

    fun updateSettings(context: Context, volume: Float, rate: Float, voicePitch: Float) {
        appVolume = volume.coerceIn(0.05f, 1.0f)
        speechRate = rate.coerceIn(0.6f, 1.6f)
        pitch = voicePitch.coerceIn(0.6f, 1.6f)

        val prefs = context.applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        prefs.edit()
            .putFloat(KEY_VOLUME, appVolume)
            .putFloat(KEY_RATE, speechRate)
            .putFloat(KEY_PITCH, pitch)
            .apply()

        tts?.setSpeechRate(speechRate)
        tts?.setPitch(pitch)
    }

    fun speak(context: Context, rawText: String, normalize: Boolean = true, interrupt: Boolean = false) {
        AudioCoordinator.speakAssistant(context, rawText, normalize, interrupt)
    }

    fun speakQueued(
        context: Context,
        finalText: String,
        utteranceId: String = "asst_${UUID.randomUUID()}",
        flush: Boolean = false
    ) {
        init(context)
        if (isMuted || finalText.isBlank()) {
            AudioCoordinator.onEngineSpeechDone(utteranceId, hadError = false)
            return
        }

        try {
            val am = context.getSystemService(Context.AUDIO_SERVICE) as AudioManager
            val maxMusic = am.getStreamMaxVolume(AudioManager.STREAM_MUSIC)
            val currentMusic = am.getStreamVolume(AudioManager.STREAM_MUSIC)
            if (currentMusic == 0 && maxMusic > 0) {
                am.setStreamVolume(AudioManager.STREAM_MUSIC, (maxMusic * appVolume).toInt().coerceAtLeast(1), 0)
            }
        } catch (_: Exception) {
        }

        if (!isReady || tts == null) {
            synchronized(pendingItems) {
                if (flush) pendingItems.clear()
                pendingItems.add(QueuedUtterance(finalText, utteranceId, flush))
            }
            return
        }

        val params = Bundle().apply {
            putInt(TextToSpeech.Engine.KEY_PARAM_STREAM, AudioManager.STREAM_MUSIC)
            putFloat(TextToSpeech.Engine.KEY_PARAM_VOLUME, appVolume)
        }
        val queueMode = if (flush) TextToSpeech.QUEUE_FLUSH else TextToSpeech.QUEUE_ADD
        val speakRes = try {
            tts?.speak(finalText, queueMode, params, utteranceId) ?: TextToSpeech.ERROR
        } catch (_: Exception) {
            TextToSpeech.ERROR
        }
        if (speakRes == TextToSpeech.ERROR) {
            AudioCoordinator.onEngineSpeechDone(utteranceId, hadError = true)
        }
    }

    fun stop() {
        val ctx = lastAppContext
        if (ctx != null) {
            AudioCoordinator.stopAssistantSpeech(ctx)
        } else {
            stopInternalOnly()
        }
    }

    fun stopInternalOnly() {
        try {
            synchronized(pendingItems) { pendingItems.clear() }
            tts?.stop()
        } catch (_: Exception) {
        }
    }

    fun shutdown() {
        try {
            synchronized(pendingItems) { pendingItems.clear() }
            tts?.stop()
            tts?.shutdown()
        } catch (_: Exception) {
        }
        tts = null
        isReady = false
        isInitializing = false
    }
}
