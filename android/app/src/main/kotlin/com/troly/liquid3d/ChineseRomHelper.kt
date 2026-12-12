package com.troly.liquid3d

import android.app.KeyguardManager
import android.app.role.RoleManager
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.PowerManager
import android.provider.Settings

object ChineseRomHelper {

    data class OemIntentResult(
        val ok: Boolean,
        val oemFamily: String,
        val openedScreen: String,
        val usedFallback: Boolean
    )

    fun detectOemFamily(): String {
        val m = Build.MANUFACTURER.lowercase()
        val b = Build.BRAND.lowercase()
        val combined = "$m $b"
        return when {
            combined.contains("xiaomi") ||
                combined.contains("redmi") ||
                combined.contains("poco") ||
                combined.contains("blackshark") -> "xiaomi"
            combined.contains("oppo") ||
                combined.contains("realme") ||
                combined.contains("oneplus") -> "oppo"
            combined.contains("vivo") ||
                combined.contains("iqoo") -> "vivo"
            combined.contains("honor") ||
                combined.contains("huawei") -> "honor"
            combined.contains("samsung") -> "samsung"
            else -> "standard"
        }
    }

    fun isHonorOrMagicOs(): Boolean = detectOemFamily() == "honor"

    fun isDeviceLocked(context: Context): Boolean {
        return try {
            val km = context.getSystemService(Context.KEYGUARD_SERVICE) as? KeyguardManager ?: return false
            km.isKeyguardLocked || km.isDeviceLocked
        } catch (_: Exception) {
            false
        }
    }

    fun isAssistantRoleAvailable(context: Context): Boolean {
        return try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                val rm = context.getSystemService(RoleManager::class.java)
                rm?.isRoleAvailable(RoleManager.ROLE_ASSISTANT) == true
            } else {
                false
            }
        } catch (_: Exception) {
            false
        }
    }

    fun isDefaultAssistantApp(context: Context): Boolean {
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                val rm = context.getSystemService(RoleManager::class.java)
                if (rm != null && rm.isRoleHeld(RoleManager.ROLE_ASSISTANT)) {
                    return true
                }
            }
        } catch (_: Exception) {
        }
        return try {
            val cr = context.contentResolver
            val assistPkg = Settings.Secure.getString(cr, "assistant") ?: ""
            val voiceService = Settings.Secure.getString(cr, "voice_interaction_service") ?: ""
            val prefix = "${context.packageName}/"
            assistPkg == context.packageName ||
                assistPkg.startsWith(prefix) ||
                voiceService == context.packageName ||
                voiceService.startsWith(prefix)
        } catch (_: Exception) {
            false
        }
    }

    fun createDefaultAssistantRoleIntent(context: Context): Intent? {
        return try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                val rm = context.getSystemService(RoleManager::class.java)
                if (rm != null && rm.isRoleAvailable(RoleManager.ROLE_ASSISTANT)) {
                    return rm.createRequestRoleIntent(RoleManager.ROLE_ASSISTANT)
                }
            }
            null
        } catch (_: Exception) {
            null
        }
    }

    fun openDefaultAssistantSettings(context: Context): Boolean {
        val intents = listOf(
            Intent(Settings.ACTION_VOICE_INPUT_SETTINGS),
            Intent(Settings.ACTION_MANAGE_DEFAULT_APPS_SETTINGS),
            Intent(Settings.ACTION_SETTINGS)
        )
        for (candidate in intents) {
            try {
                candidate.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                context.startActivity(candidate)
                return true
            } catch (_: Exception) {
            }
        }
        return false
    }

    fun isNotificationListenerEnabled(context: Context): Boolean {
        return try {
            val flat = Settings.Secure.getString(context.contentResolver, "enabled_notification_listeners")
            if (flat.isNullOrBlank()) return false
            flat.split(":").any { raw ->
                val cn = ComponentName.unflattenFromString(raw)
                cn != null && cn.packageName == context.packageName
            }
        } catch (_: Exception) {
            false
        }
    }

    fun isIgnoringBatteryOptimizations(context: Context): Boolean {
        return try {
            val pm = context.getSystemService(Context.POWER_SERVICE) as PowerManager
            pm.isIgnoringBatteryOptimizations(context.packageName)
        } catch (_: Exception) {
            false
        }
    }

    private fun canResolveIntent(context: Context, intent: Intent): Boolean {
        return try {
            val pm = context.packageManager
            val resolved = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                pm.queryIntentActivities(intent, PackageManager.ResolveInfoFlags.of(PackageManager.MATCH_DEFAULT_ONLY.toLong()))
            } else {
                @Suppress("DEPRECATION")
                pm.queryIntentActivities(intent, PackageManager.MATCH_DEFAULT_ONLY)
            }
            resolved.isNotEmpty()
        } catch (_: Exception) {
            false
        }
    }

    private fun getAppLabel(context: Context): String {
        return try {
            val pm = context.packageManager
            val ai = context.applicationInfo
            pm.getApplicationLabel(ai).toString()
        } catch (_: Exception) {
            "Trợ Lý Liquid 3D"
        }
    }

    private fun buildXiaomiAutoStartIntents(): List<Intent> = listOf(
        Intent().setComponent(
            ComponentName("com.miui.securitycenter", "com.miui.permcenter.autostart.AutoStartManagementActivity")
        ),
        Intent("miui.intent.action.OP_AUTO_START").addCategory(Intent.CATEGORY_DEFAULT)
    )

    private fun buildXiaomiBatteryIntents(context: Context): List<Intent> {
        val appLabel = getAppLabel(context)
        return listOf(
            Intent().apply {
                component = ComponentName("com.miui.powerkeeper", "com.miui.powerkeeper.ui.HiddenAppsConfigActivity")
                putExtra("package_name", context.packageName)
                putExtra("package_label", appLabel)
            },
            Intent().apply {
                component = ComponentName("com.miui.powerkeeper", "com.miui.powerkeeper.ui.HiddenAppsContainerManagementActivity")
            },
            Intent().apply {
                component = ComponentName("com.miui.securitycenter", "com.miui.powercenter.PowerSettings")
            }
        )
    }

    private fun buildOppoAutoStartIntents(context: Context): List<Intent> = listOf(
        Intent().apply {
            component = ComponentName("com.coloros.safecenter", "com.coloros.safecenter.permission.startup.StartupAppListActivity")
            putExtra("packageName", context.packageName)
        },
        Intent().apply {
            component = ComponentName("com.coloros.safecenter", "com.coloros.safecenter.startupapp.StartupAppListActivity")
        },
        Intent().apply {
            component = ComponentName("com.oppo.safe", "com.oppo.safe.permission.startup.StartupAppListActivity")
        }
    )

    private fun buildOppoBatteryIntents(context: Context): List<Intent> = listOf(
        Intent().apply {
            component = ComponentName("com.oplus.battery", "com.oplus.powermanager.fuelgaue.PowerControlActivity")
            putExtra("packageName", context.packageName)
        },
        Intent().apply {
            component = ComponentName("com.oplus.battery", "com.oplus.powermanager.fuelgaue.PowerUsageModelActivity")
        },
        Intent().apply {
            component = ComponentName("com.coloros.oppoguardelf", "com.coloros.powermanager.fuelgaue.PowerUsageModelActivity")
        },
        Intent().apply {
            component = ComponentName("com.coloros.oppoguardelf", "com.coloros.powermanager.fuelgaue.PowerConsumptionActivity")
        }
    )

    private fun buildVivoAutoStartIntents(context: Context): List<Intent> = listOf(
        Intent().apply {
            component = ComponentName("com.vivo.permissionmanager", "com.vivo.permissionmanager.activity.BgStartUpManagerActivity")
            putExtra("packagename", context.packageName)
        },
        Intent().apply {
            component = ComponentName("com.vivo.permissionmanager", "com.vivo.permissionmanager.activity.PurviewTabActivity")
        },
        Intent().apply {
            component = ComponentName("com.iqoo.secure", "com.iqoo.secure.ui.phoneoptimize.BgStartUpManager")
        }
    )

    private fun buildVivoBatteryIntents(context: Context): List<Intent> = listOf(
        Intent().apply {
            component = ComponentName("com.vivo.abe", "com.vivo.applicationbehaviorengine.ui.ExcessivePowerManagerActivity")
            putExtra("packagename", context.packageName)
        },
        Intent().apply {
            component = ComponentName("com.iqoo.secure", "com.iqoo.secure.ui.phoneoptimize.AddWhiteListActivity")
        }
    )

    private fun buildHonorIntents(): List<Intent> = listOf(
        Intent().setComponent(
            ComponentName("com.huawei.systemmanager", "com.huawei.systemmanager.startupmgr.ui.StartupNormalAppListActivity")
        ),
        Intent().setComponent(
            ComponentName("com.huawei.systemmanager", "com.huawei.systemmanager.optimize.process.ProtectActivity")
        ),
        Intent().setComponent(
            ComponentName("com.huawei.systemmanager", "com.huawei.systemmanager.appcontrol.activity.StartupAppControlActivity")
        )
    )

    private fun tryLaunchFirstResolvable(context: Context, intents: List<Intent>): String? {
        for (candidate in intents) {
            if (!canResolveIntent(context, candidate)) continue
            try {
                candidate.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                context.startActivity(candidate)
                return candidate.component?.className ?: candidate.action ?: "oem_settings"
            } catch (_: Exception) {
            }
        }
        return null
    }

    fun requestIgnoreBatteryOptimizations(context: Context): Boolean {
        return try {
            if (!isIgnoringBatteryOptimizations(context)) {
                val intent = Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS).apply {
                    data = Uri.parse("package:${context.packageName}")
                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                }
                if (canResolveIntent(context, intent)) {
                    context.startActivity(intent)
                    return true
                }
            }
            openGenericBatterySettings(context)
        } catch (_: Exception) {
            openGenericBatterySettings(context)
        }
    }

    fun openOemAutoStart(context: Context): OemIntentResult {
        val oem = detectOemFamily()
        val candidates = when (oem) {
            "xiaomi" -> buildXiaomiAutoStartIntents() + buildXiaomiBatteryIntents(context)
            "oppo" -> buildOppoAutoStartIntents(context) + buildOppoBatteryIntents(context)
            "vivo" -> buildVivoAutoStartIntents(context) + buildVivoBatteryIntents(context)
            "honor" -> buildHonorIntents()
            else -> emptyList()
        }
        val opened = tryLaunchFirstResolvable(context, candidates)
        if (opened != null) {
            return OemIntentResult(ok = true, oemFamily = oem, openedScreen = opened, usedFallback = false)
        }
        val fallbackOk = requestIgnoreBatteryOptimizations(context) || openAppDetailsSettings(context)
        return OemIntentResult(
            ok = fallbackOk,
            oemFamily = oem,
            openedScreen = if (fallbackOk) "android_battery_or_app_details" else "none",
            usedFallback = true
        )
    }

    fun openOemBatteryOptimization(context: Context): OemIntentResult {
        val oem = detectOemFamily()
        if (!isIgnoringBatteryOptimizations(context)) {
            val dozeIntent = Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS).apply {
                data = Uri.parse("package:${context.packageName}")
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            if (canResolveIntent(context, dozeIntent)) {
                try {
                    context.startActivity(dozeIntent)
                    return OemIntentResult(
                        ok = true,
                        oemFamily = oem,
                        openedScreen = "ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS",
                        usedFallback = false
                    )
                } catch (_: Exception) {
                }
            }
        }

        val oemBatteryCandidates = when (oem) {
            "xiaomi" -> buildXiaomiBatteryIntents(context) + buildXiaomiAutoStartIntents()
            "oppo" -> buildOppoBatteryIntents(context) + buildOppoAutoStartIntents(context)
            "vivo" -> buildVivoBatteryIntents(context) + buildVivoAutoStartIntents(context)
            "honor" -> buildHonorIntents()
            else -> emptyList()
        }
        val opened = tryLaunchFirstResolvable(context, oemBatteryCandidates)
        if (opened != null) {
            return OemIntentResult(ok = true, oemFamily = oem, openedScreen = opened, usedFallback = false)
        }

        val fallbackOk = openGenericBatterySettings(context) || openAppDetailsSettings(context)
        return OemIntentResult(
            ok = fallbackOk,
            oemFamily = oem,
            openedScreen = if (fallbackOk) "generic_battery_settings" else "none",
            usedFallback = true
        )
    }

    fun openChineseOemAutoStart(context: Context): String {
        val res = openOemAutoStart(context)
        return if (res.oemFamily == "standard") Build.MANUFACTURER.lowercase() else res.oemFamily
    }

    fun getBackgroundProtectionReport(context: Context): Map<String, Any?> {
        val oem = detectOemFamily()
        val hasAutoStart = when (oem) {
            "xiaomi" -> buildXiaomiAutoStartIntents().any { canResolveIntent(context, it) }
            "oppo" -> buildOppoAutoStartIntents(context).any { canResolveIntent(context, it) }
            "vivo" -> buildVivoAutoStartIntents(context).any { canResolveIntent(context, it) }
            "honor" -> buildHonorIntents().any { canResolveIntent(context, it) }
            else -> false
        }
        val hasOemBattery = when (oem) {
            "xiaomi" -> buildXiaomiBatteryIntents(context).any { canResolveIntent(context, it) }
            "oppo" -> buildOppoBatteryIntents(context).any { canResolveIntent(context, it) }
            "vivo" -> buildVivoBatteryIntents(context).any { canResolveIntent(context, it) }
            "honor" -> buildHonorIntents().any { canResolveIntent(context, it) }
            else -> false
        }
        val steps = when (oem) {
            "xiaomi" -> "Xiaomi / Redmi / POCO (MIUI/HyperOS): Bật Tự khởi chạy (Autostart) + Chọn 'Không hạn chế' trong Trình tiết kiệm pin + Khóa app ở màn hình Đa nhiệm."
            "oppo" -> "Oppo / Realme / OnePlus (ColorOS): Bật 'Cho phép tự khởi động' + 'Cho phép hoạt động nền' + Tắt 'Tối ưu hóa sử dụng pin'."
            "vivo" -> "Vivo / iQOO (FuntouchOS/OriginOS): Bật 'Tự khởi chạy nền' + Cho phép 'Tiêu thụ pin cao khi chạy nền' trong Quản lý pin."
            "honor" -> "HONOR / Huawei (MagicOS): Vào Quản lý khởi chạy ứng dụng -> Tắt Tự động quản lý -> Bật Tự khởi chạy, Khởi chạy phụ & Chạy nền."
            else -> "Android: Chọn 'Không giới hạn' (Unrestricted) trong mục Pin của Thông tin ứng dụng để trợ lý nghe 24/7."
        }
        val prefs = context.getSharedPreferences(NativeTtsEngine.PREFS_NAME, Context.MODE_PRIVATE)
        return mapOf(
            "oemFamily" to oem,
            "manufacturer" to (Build.MANUFACTURER ?: ""),
            "brand" to (Build.BRAND ?: ""),
            "model" to (Build.MODEL ?: ""),
            "ignoringBatteryOptimizations" to isIgnoringBatteryOptimizations(context),
            "hasOemAutoStart" to hasAutoStart,
            "hasOemBatterySettings" to hasOemBattery,
            "serviceRunning" to AssistantForegroundService.isRunning,
            "hotwordActive" to AssistantForegroundService.isHotwordActive,
            "persistentBackgroundEnabled" to AssistantForegroundService.isPersistentBackgroundEnabled(context),
            "lastHeartbeatAt" to prefs.getLong(AssistantForegroundService.KEY_BACKGROUND_HEARTBEAT_AT, 0L),
            "restartCount" to prefs.getInt(AssistantForegroundService.KEY_BACKGROUND_RESTART_COUNT, 0),
            "recommendedSteps" to steps
        )
    }

    private fun openGenericBatterySettings(context: Context): Boolean {
        return try {
            val intent = Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS).apply {
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            if (canResolveIntent(context, intent)) {
                context.startActivity(intent)
                true
            } else {
                openAppDetailsSettings(context)
            }
        } catch (_: Exception) {
            openAppDetailsSettings(context)
        }
    }

    private fun openAppDetailsSettings(context: Context): Boolean {
        return try {
            val intent = Intent(
                Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                Uri.parse("package:${context.packageName}")
            ).apply {
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            context.startActivity(intent)
            true
        } catch (_: Exception) {
            false
        }
    }
}
