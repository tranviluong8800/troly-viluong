package com.troly.liquid3d

import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.graphics.drawable.Icon
import android.os.Build
import android.service.quicksettings.Tile
import android.service.quicksettings.TileService

class AssistantQuickSettingsTileService : TileService() {

    companion object {
        const val PREFS_NAME = NativeTtsEngine.PREFS_NAME
        const val KEY_ASSISTANT_TILE_ENABLED = "assistant_tile_enabled"
        const val KEY_QS_TILE_VISIBLE = "qs_tile_visible"
        const val KEY_QS_TILE_ADDED = "qs_tile_added"

        fun isAssistantEnabled(context: Context): Boolean {
            val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            return if (prefs.contains(AssistantForegroundService.KEY_HOTWORD_ENABLED)) {
                prefs.getBoolean(AssistantForegroundService.KEY_HOTWORD_ENABLED, false)
            } else {
                prefs.getBoolean(KEY_ASSISTANT_TILE_ENABLED, false)
            }
        }

        fun setAssistantEnabled(context: Context, enabled: Boolean) {
            val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            prefs.edit()
                .putBoolean(KEY_ASSISTANT_TILE_ENABLED, enabled)
                .putBoolean(AssistantForegroundService.KEY_HOTWORD_ENABLED, enabled)
                .apply()
            refreshTile(context)
        }

        fun refreshTile(context: Context) {
            try {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
                    requestListeningState(
                        context.applicationContext,
                        ComponentName(context.applicationContext, AssistantQuickSettingsTileService::class.java)
                    )
                }
            } catch (_: Exception) {
            }
        }
    }

    override fun onTileAdded() {
        super.onTileAdded()
        val prefs = getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        prefs.edit().putBoolean(KEY_QS_TILE_ADDED, true).apply()
        AssistantForegroundService.eventCallback?.invoke(
            "qs_tile_status",
            mapOf("added" to true, "enabled" to isAssistantEnabled(this))
        )
        updateTileUi(isAssistantEnabled(this))
    }

    override fun onTileRemoved() {
        super.onTileRemoved()
        val prefs = getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        prefs.edit().putBoolean(KEY_QS_TILE_ADDED, false).apply()
        AssistantForegroundService.eventCallback?.invoke(
            "qs_tile_status",
            mapOf("added" to false, "enabled" to isAssistantEnabled(this))
        )
    }

    override fun onStartListening() {
        super.onStartListening()
        updateTileUi(isAssistantEnabled(this))
    }

    override fun onClick() {
        super.onClick()
        val nextEnabled = !isAssistantEnabled(this)
        val prefs = getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        prefs.edit()
            .putBoolean(KEY_ASSISTANT_TILE_ENABLED, nextEnabled)
            .putBoolean(AssistantForegroundService.KEY_HOTWORD_ENABLED, nextEnabled)
            .putBoolean(KEY_QS_TILE_ADDED, true)
            .apply()

        updateTileUi(nextEnabled)

        try {
            if (nextEnabled) {
                val svc = Intent(this, AssistantForegroundService::class.java).apply {
                    action = AssistantForegroundService.ACTION_ENABLE_FROM_TILE
                }
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    startForegroundService(svc)
                } else {
                    startService(svc)
                }
                NativeTtsEngine.speak(this, "Dạ em đã bật, em nghe đây ạ", normalize = false, interrupt = true)
            } else {
                val svc = Intent(this, AssistantForegroundService::class.java).apply {
                    action = AssistantForegroundService.ACTION_DISABLE_FROM_TILE
                }
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    startForegroundService(svc)
                } else {
                    startService(svc)
                }
                NativeTtsEngine.speak(this, "Dạ em tắt đây ạ", normalize = false, interrupt = true)
            }
        } catch (_: Exception) {
        }

        AssistantForegroundService.eventCallback?.invoke(
            "assistant_tile_toggled",
            mapOf("enabled" to nextEnabled, "fromTile" to true)
        )
    }

    private fun updateTileUi(enabled: Boolean) {
        val tile = qsTile ?: return
        if (enabled) {
            tile.state = Tile.STATE_ACTIVE
            tile.icon = Icon.createWithResource(this, R.drawable.ic_qs_mic_on)
            tile.label = "Trợ Lý: BẬT"
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                tile.subtitle = "Đang nghe OK trợ lý"
            }
            tile.contentDescription = "Trợ Lý: BẬT - Đang nghe OK trợ lý"
        } else {
            tile.state = Tile.STATE_INACTIVE
            tile.icon = Icon.createWithResource(this, R.drawable.ic_qs_mic_off)
            tile.label = "Trợ Lý: TẮT"
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                tile.subtitle = ""
            }
            tile.contentDescription = "Trợ Lý: TẮT"
        }
        tile.updateTile()
    }
}
