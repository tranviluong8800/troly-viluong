package com.troly.liquid3d

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

class BootCompletedReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val action = intent.action ?: return
        if (action == Intent.ACTION_BOOT_COMPLETED ||
            action == Intent.ACTION_LOCKED_BOOT_COMPLETED ||
            action == Intent.ACTION_MY_PACKAGE_REPLACED ||
            action == "android.intent.action.QUICKBOOT_POWERON" ||
            action == "com.htc.intent.action.QUICKBOOT_POWERON"
        ) {
            try {
                val prefs = context.getSharedPreferences(NativeTtsEngine.PREFS_NAME, Context.MODE_PRIVATE)
                val hotwordEnabled = AssistantForegroundService.isHotwordEnabledPref(context)
                prefs.edit()
                    .putBoolean(AssistantForegroundService.KEY_HOTWORD_ENABLED, hotwordEnabled)
                    .putBoolean(AssistantQuickSettingsTileService.KEY_ASSISTANT_TILE_ENABLED, hotwordEnabled)
                    .apply()
                AssistantQuickSettingsTileService.refreshTile(context)
            } catch (_: Throwable) {
            }

            try {
                AssistantForegroundService.ensureRunningIfPersistent(context, "boot_or_update")
            } catch (_: Throwable) {
            }
        }
    }
}
