package com.troly.liquid3d

import android.service.voice.VoiceInteractionService

class AssistVoiceInteractionService : VoiceInteractionService() {

    override fun onReady() {
        super.onReady()
        isServiceReady = true
        try {
            AudioCoordinator.init(applicationContext)
        } catch (_: Exception) {
        }
    }

    override fun onShutdown() {
        isServiceReady = false
        super.onShutdown()
    }

    companion object {
        @Volatile
        var isServiceReady: Boolean = false
    }
}
