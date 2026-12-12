package com.troly.liquid3d

import android.content.Intent
import android.speech.RecognitionService
import android.speech.SpeechRecognizer

class AssistRecognitionService : RecognitionService() {

    override fun onStartListening(recognizerIntent: Intent?, listener: Callback?) {
        if (listener == null) return
        try {
            if (AudioCoordinator.isAssistantSpeakingOrBusy()) {
                listener.error(SpeechRecognizer.ERROR_RECOGNIZER_BUSY)
                return
            }
            listener.error(SpeechRecognizer.ERROR_NO_MATCH)
        } catch (_: Exception) {
        }
    }

    override fun onCancel(listener: Callback?) {
        try {
            listener?.error(SpeechRecognizer.ERROR_CLIENT)
        } catch (_: Exception) {
        }
    }

    override fun onStopListening(listener: Callback?) {
        try {
            listener?.error(SpeechRecognizer.ERROR_NO_MATCH)
        } catch (_: Exception) {
        }
    }
}
