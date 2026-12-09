package com.troly.liquid3d

import android.content.Context
import android.media.AudioAttributes
import android.media.AudioManager
import android.os.Bundle
import android.speech.tts.TextToSpeech
import java.util.Locale
import java.util.UUID

object NativeTtsEngine {
    private var tts: TextToSpeech? = null
    private var isReady = false
    private var appVolume: Float = 0.9f
    private var speechRate: Float = 1.0f
    private var pitch: Float = 1.0f

    fun init(context: Context) {
        if (tts != null) return
        val appCtx = context.applicationContext
        val prefs = appCtx.getSharedPreferences("FlutterSharedPreferences", Context.MODE_PRIVATE)
        appVolume = prefs.getFloat("flutter.app_volume_float", 0.9f)
        speechRate = prefs.getFloat("flutter.tts_rate_float", 1.0f)
        pitch = prefs.getFloat("flutter.tts_pitch_float", 1.0f)

        tts = TextToSpeech(appCtx) { status ->
            if (status == TextToSpeech.SUCCESS) {
                isReady = true
                tts?.language = Locale("vi", "VN")
                // Use USAGE_ALARM / STREAM_ALARM so Media volume changes do NOT reduce assistant volume
                // and playing video/YouTube does not interrupt assistant announcements
                val attrs = AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_ALARM)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                    .build()
                tts?.setAudioAttributes(attrs)
                tts?.setSpeechRate(speechRate)
                tts?.setPitch(pitch)
            }
        }
    }

    fun updateSettings(context: Context, volume: Float, rate: Float, voicePitch: Float) {
        appVolume = volume.coerceIn(0.05f, 1.0f)
        speechRate = rate.coerceIn(0.6f, 1.6f)
        pitch = voicePitch.coerceIn(0.6f, 1.6f)

        val prefs = context.applicationContext.getSharedPreferences("FlutterSharedPreferences", Context.MODE_PRIVATE)
        prefs.edit()
            .putFloat("flutter.app_volume_float", appVolume)
            .putFloat("flutter.tts_rate_float", speechRate)
            .putFloat("flutter.tts_pitch_float", pitch)
            .apply()

        tts?.setSpeechRate(speechRate)
        tts?.setPitch(pitch)
    }

    fun speak(context: Context, rawText: String, normalize: Boolean = true, interrupt: Boolean = false) {
        init(context)
        val finalText = if (normalize) VietnameseSpeechNormalizer.normalizeForSpeech(rawText) else rawText
        if (finalText.isBlank()) return

        // Ensure independent Alarm stream has adequate level without touching Media stream
        try {
            val am = context.getSystemService(Context.AUDIO_SERVICE) as AudioManager
            val maxAlarm = am.getStreamMaxVolume(AudioManager.STREAM_ALARM)
            val targetAlarm = (maxAlarm * appVolume).toInt().coerceAtLeast(1)
            am.setStreamVolume(AudioManager.STREAM_ALARM, targetAlarm, 0)
        } catch (_: Exception) {
        }

        if (!isReady) return

        val params = Bundle().apply {
            putInt(TextToSpeech.Engine.KEY_PARAM_STREAM, AudioManager.STREAM_ALARM)
            putFloat(TextToSpeech.Engine.KEY_PARAM_VOLUME, appVolume)
        }
        val queueMode = if (interrupt) TextToSpeech.QUEUE_FLUSH else TextToSpeech.QUEUE_ADD
        tts?.speak(finalText, queueMode, params, UUID.randomUUID().toString())
    }

    fun stop() {
        tts?.stop()
    }
}
