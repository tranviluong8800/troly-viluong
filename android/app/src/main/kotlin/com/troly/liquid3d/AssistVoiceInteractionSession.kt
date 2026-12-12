package com.troly.liquid3d

import android.app.ActivityOptions
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.service.voice.VoiceInteractionSession

class AssistVoiceInteractionSession(context: Context) : VoiceInteractionSession(context) {

    private val mainHandler = Handler(Looper.getMainLooper())

    override fun onShow(args: Bundle?, showFlags: Int) {
        super.onShow(args, showFlags)
        try {
            AudioCoordinator.init(context.applicationContext)
        } catch (_: Exception) {
        }

        val isLocked = ChineseRomHelper.isDeviceLocked(context)
        val launchIntent = Intent(context, MainActivity::class.java).apply {
            action = Intent.ACTION_ASSIST
            addFlags(
                Intent.FLAG_ACTIVITY_NEW_TASK or
                    Intent.FLAG_ACTIVITY_SINGLE_TOP or
                    Intent.FLAG_ACTIVITY_CLEAR_TOP
            )
            putExtra("open_tab", 3)
            putExtra("start_listening", true)
            putExtra("assist_launch", true)
            putExtra("device_locked", isLocked)
            putExtra("show_flags", showFlags)
        }

        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
                val opts = ActivityOptions.makeBasic()
                    .setPendingIntentBackgroundActivityStartMode(
                        ActivityOptions.MODE_BACKGROUND_ACTIVITY_START_ALLOWED
                    )
                context.startActivity(launchIntent, opts.toBundle())
            } else {
                context.startActivity(launchIntent)
            }
        } catch (_: Exception) {
            try {
                context.startActivity(launchIntent)
            } catch (_: Exception) {
            }
        }

        mainHandler.postDelayed({
            try {
                finish()
            } catch (_: Exception) {
            }
        }, 120L)
    }
}
