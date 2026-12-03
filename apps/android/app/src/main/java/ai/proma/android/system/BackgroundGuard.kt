package ai.proma.android.system

import android.app.Activity
import android.app.Application
import android.app.PendingIntent
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.PowerManager
import android.provider.Settings
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import ai.proma.android.R

/**
 * 后台运行保护：
 *  - 记录界面是否在前台（Activity 计数，不依赖 MainActivity）
 *  - 第一次在后台跑任务且未加入电池优化白名单时，发一次性通知引导“忽略电池优化 + 自启动”
 */
object BackgroundGuard {
    private const val PREFS = "proma-bg-guard"
    private const val KEY_PROMPTED = "whitelistPrompted"
    const val NOTIF_ID = 1002
    @Volatile var appVisible = false
        private set
    private var started = 0

    fun install(app: Application) {
        app.registerActivityLifecycleCallbacks(object : Application.ActivityLifecycleCallbacks {
            override fun onActivityStarted(a: Activity) { started++; appVisible = started > 0 }
            override fun onActivityStopped(a: Activity) {
                started = (started - 1).coerceAtLeast(0); appVisible = started > 0
                if (!appVisible) maybePrompt(app, CoreService.activeTasks)
            }
            override fun onActivityCreated(a: Activity, b: Bundle?) {}
            override fun onActivityResumed(a: Activity) {}
            override fun onActivityPaused(a: Activity) {}
            override fun onActivitySaveInstanceState(a: Activity, b: Bundle) {}
            override fun onActivityDestroyed(a: Activity) {}
        })
    }

    /** 纯逻辑（单测覆盖）：有任务、界面不在前台、未加白名单、未提示过 → 提示 */
    fun shouldPrompt(activeTasks: Int, visible: Boolean, ignoringBatteryOpt: Boolean, alreadyPrompted: Boolean): Boolean =
        activeTasks > 0 && !visible && !ignoringBatteryOpt && !alreadyPrompted

    /** 各厂商“自启动 / 后台运行”管理页（按顺序尝试，都不可用时退回应用详情页） */
    fun autoStartComponents(manufacturer: String): List<ComponentName> = when (manufacturer.lowercase()) {
        "xiaomi", "redmi", "poco" -> listOf(
            ComponentName("com.miui.securitycenter", "com.miui.permcenter.autostart.AutoStartManagementActivity"),
            ComponentName("com.miui.powerkeeper", "com.miui.powerkeeper.ui.HiddenAppsConfigActivity"))
        "huawei", "honor" -> listOf(
            ComponentName("com.huawei.systemmanager", "com.huawei.systemmanager.startupmgr.ui.StartupNormalAppListActivity"),
            ComponentName("com.huawei.systemmanager", "com.huawei.systemmanager.optimize.process.ProtectActivity"))
        "oppo", "realme", "oneplus" -> listOf(
            ComponentName("com.coloros.safecenter", "com.coloros.safecenter.permission.startup.StartupAppListActivity"),
            ComponentName("com.oplus.safecenter", "com.oplus.safecenter.permission.startup.StartupAppListActivity"))
        "vivo", "iqoo" -> listOf(
            ComponentName("com.vivo.permissionmanager", "com.vivo.permissionmanager.activity.BgStartUpManagerActivity"),
            ComponentName("com.iqoo.secure", "com.iqoo.secure.ui.phoneoptimize.BgStartUpManager"))
        "meizu" -> listOf(ComponentName("com.meizu.safe", "com.meizu.safe.permission.SmartBGActivity"))
        else -> emptyList()
    }

    fun autoStartIntent(ctx: Context): Intent {
        val pm = ctx.packageManager
        for (c in autoStartComponents(Build.MANUFACTURER)) {
            val i = Intent().setComponent(c).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            if (i.resolveActivity(pm) != null) return i
        }
        return Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:${ctx.packageName}")).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    }

    private fun isIgnoring(ctx: Context): Boolean = try {
        (ctx.getSystemService(Context.POWER_SERVICE) as PowerManager).isIgnoringBatteryOptimizations(ctx.packageName)
    } catch (_: Exception) { false }

    fun maybePrompt(ctx: Context, activeTasks: Int) {
        val prefs = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        if (!shouldPrompt(activeTasks, appVisible, isIgnoring(ctx), prefs.getBoolean(KEY_PROMPTED, false))) return
        prefs.edit().putBoolean(KEY_PROMPTED, true).apply()
        try {
            val battery = Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:${ctx.packageName}")).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            val flags = PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
            val n = NotificationCompat.Builder(ctx, Notifications.CH_AGENT)
                .setSmallIcon(R.drawable.ic_stat_proma)
                .setContentTitle("让 Proma 在后台稳定运行")
                .setContentText("任务正在后台运行。为防止被系统中断，请允许忽略电池优化并开启自启动。")
                .setStyle(NotificationCompat.BigTextStyle().bigText(
                    "任务正在后台运行。小米/红米、华为、OPPO、vivo 等手机的省电策略可能会在后台结束 Proma，导致任务中断。\n" +
                        "请点「允许后台运行」关闭电池优化，再点「自启动设置」为 Proma 开启自启动（小米还需在“省电策略”中选择“无限制”）。"))
                .setAutoCancel(true)
                .setContentIntent(PendingIntent.getActivity(ctx, 41, battery, flags))
                .addAction(0, "允许后台运行", PendingIntent.getActivity(ctx, 42, battery, flags))
                .addAction(0, "自启动设置", PendingIntent.getActivity(ctx, 43, autoStartIntent(ctx), flags))
                .build()
            NotificationManagerCompat.from(ctx).notify(NOTIF_ID, n)
        } catch (_: SecurityException) { /* 未授予通知权限 */ } catch (_: Exception) {}
    }
}
