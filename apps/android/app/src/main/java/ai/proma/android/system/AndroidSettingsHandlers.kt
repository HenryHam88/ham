package ai.proma.android.system

import android.app.AlarmManager
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.PowerManager
import android.os.Process
import android.os.UserManager
import android.provider.Settings
import android.webkit.WebView
import ai.proma.android.BuildConfig
import ai.proma.android.core.Paths
import ai.proma.android.host.ActivityBridge
import ai.proma.android.host.HostRpcServer
import ai.proma.android.host.StorageAccess
import ai.proma.android.ui.SystemHandlerShare
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.io.File

/**
 * 设置页「本机（安卓）」的宿主能力：
 *  - Agent 浏览器的 WebView 远程调试开关（暴露面说明见 VERIFICATION.md 偏差 #5）
 *  - 电池优化白名单、精确闹钟、所有文件访问的状态与申请
 *  - 导出诊断日志（系统分享面板）
 */
object AndroidSettingsHandlers {
    private const val PREFS = "proma-android-settings"
    /** on-demand：Agent 浏览器首次使用时开启（默认）；off：关闭，Agent 浏览器不可用 */
    private const val KEY_WEBVIEW_DEBUG = "webview-debug-mode"
    @Volatile var webviewDebugActive = false
        private set

    fun webviewDebugMode(ctx: Context): String =
        ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString(KEY_WEBVIEW_DEBUG, "on-demand") ?: "on-demand"

    /** 供 BrowserManager 调用：按设置决定是否允许开启 WebView 调试 */
    suspend fun enableWebViewDebugging(ctx: Context) {
        if (webviewDebugMode(ctx) == "off") {
            throw IllegalStateException("Agent 浏览器已关闭：设置 → 本机（安卓）→「Agent 浏览器（WebView 调试）」中开启后可用")
        }
        withContext(Dispatchers.Main) { WebView.setWebContentsDebuggingEnabled(true) }
        webviewDebugActive = true
    }

    fun markDebugActive() { webviewDebugActive = true }

    fun canScheduleExact(ctx: Context): Boolean =
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) (ctx.getSystemService(AlarmManager::class.java)).canScheduleExactAlarms() else true

    /** 是否为主用户（前缀路径固定在 /data/data/<pkg>，次用户 / 工作资料不可用） */
    fun userInfo(ctx: Context): Map<String, Any?> {
        val um = ctx.getSystemService(UserManager::class.java)
        val profile = try { if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) um.isManagedProfile else false } catch (_: Exception) { false }
        return mapOf(
            "userId" to Process.myUid() / 100000,
            "isSystemUser" to um.isSystemUser,
            "isManagedProfile" to profile,
            "supported" to Paths.isSupportedUser(ctx),
        )
    }

    fun register(ctx: Context) {
        val app = ctx.applicationContext
        val r = HostRpcServer::register
        r("android.settings.get") { _ ->
            val pm = app.getSystemService(PowerManager::class.java)
            mapOf(
                "webviewDebugMode" to webviewDebugMode(app),
                "webviewDebugActive" to webviewDebugActive,
                "ignoringBatteryOptimizations" to pm.isIgnoringBatteryOptimizations(app.packageName),
                "exactAlarm" to canScheduleExact(app),
                "exactAlarmNeedsGrant" to (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S),
                "allFilesAccess" to StorageAccess.hasAllFilesAccess(app),
                "notificationsEnabled" to androidx.core.app.NotificationManagerCompat.from(app).areNotificationsEnabled(),
                "sdk" to Build.VERSION.SDK_INT,
                "release" to Build.VERSION.RELEASE,
                "device" to "${Build.MANUFACTURER} ${Build.MODEL}",
                "abi" to (Build.SUPPORTED_ABIS.firstOrNull() ?: ""),
                "appVersion" to BuildConfig.VERSION_NAME,
                "debugBuild" to BuildConfig.DEBUG,
                "user" to userInfo(app),
            )
        }
        r("android.settings.setWebviewDebugMode") { p ->
            val mode = p.optString("mode")
            require(mode == "on-demand" || mode == "off") { "无效的模式 $mode" }
            app.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putString(KEY_WEBVIEW_DEBUG, mode).apply()
            if (mode == "off" && !BuildConfig.DEBUG) {
                // 立即关闭：已打开的 Agent 浏览器标签页随之失去自动化能力
                withContext(Dispatchers.Main) { WebView.setWebContentsDebuggingEnabled(false) }
                webviewDebugActive = false
            }
            mapOf("webviewDebugMode" to mode, "webviewDebugActive" to webviewDebugActive)
        }
        r("android.requestExactAlarm") { _ ->
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S && !canScheduleExact(app)) {
                val i = Intent(Settings.ACTION_REQUEST_SCHEDULE_EXACT_ALARM, Uri.parse("package:${app.packageName}"))
                try { ActivityBridge.startForResult(i) } catch (_: Exception) {
                    ActivityBridge.startForResult(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:${app.packageName}")))
                }
            }
            canScheduleExact(app)
        }
        r("android.requestIgnoreBatteryOptimizations") { _ ->
            val pm = app.getSystemService(PowerManager::class.java)
            if (!pm.isIgnoringBatteryOptimizations(app.packageName)) {
                @Suppress("BatteryLife")
                val i = Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:${app.packageName}"))
                try { ActivityBridge.startForResult(i) } catch (_: Exception) {
                    ActivityBridge.startForResult(Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS))
                }
            }
            pm.isIgnoringBatteryOptimizations(app.packageName)
        }
        r("android.requestNotifications") { _ ->
            if (Build.VERSION.SDK_INT >= 33 && !androidx.core.app.NotificationManagerCompat.from(app).areNotificationsEnabled()) {
                val granted = ActivityBridge.requestPermissions(arrayOf(android.Manifest.permission.POST_NOTIFICATIONS))
                if (!granted) ActivityBridge.startForResult(Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, app.packageName))
            } else if (!androidx.core.app.NotificationManagerCompat.from(app).areNotificationsEnabled()) {
                ActivityBridge.startForResult(Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, app.packageName))
            }
            androidx.core.app.NotificationManagerCompat.from(app).areNotificationsEnabled()
        }
        r("android.shareLogs") { _ ->
            val f = buildDiagnostics(app)
            val a = ActivityBridge.awaitActivity(10_000)
            withContext(Dispatchers.Main) { SystemHandlerShare.share(a, f) }
            mapOf("path" to f.absolutePath, "size" to f.length())
        }
    }

    /** 诊断包：设备信息 + 内核日志尾部（不含令牌、API Key：内核日志本身不记录这些） */
    fun buildDiagnostics(ctx: Context): File {
        val dir = Paths.logs(ctx).apply { mkdirs() }
        val out = File(dir, "proma-diagnostics.txt")
        val sb = StringBuilder()
        sb.append("Proma 安卓版诊断信息\n生成时间：").append(java.util.Date()).append('\n')
        sb.append("应用版本：").append(BuildConfig.VERSION_NAME).append(if (BuildConfig.DEBUG) " (debug)" else "").append('\n')
        sb.append("设备：").append(Build.MANUFACTURER).append(' ').append(Build.MODEL).append("，Android ").append(Build.VERSION.RELEASE)
            .append(" (SDK ").append(Build.VERSION.SDK_INT).append(")，ABI ").append(Build.SUPPORTED_ABIS.joinToString()).append('\n')
        sb.append("用户：").append(userInfo(ctx)).append('\n')
        sb.append("所有文件访问：").append(StorageAccess.hasAllFilesAccess(ctx)).append("，精确闹钟：").append(canScheduleExact(ctx)).append('\n')
        try { sb.append("resolv.conf：\n").append(File(Paths.prefix(ctx), "etc/resolv.conf").readText()).append('\n') } catch (_: Exception) {}
        for (name in listOf("core.log.1", "core.log")) {
            val f = File(dir, name)
            if (!f.exists()) continue
            sb.append("\n===== ").append(name).append("（末尾 400 KB）=====\n")
            val len = f.length(); val skip = (len - 400_000).coerceAtLeast(0)
            f.inputStream().use { it.skip(skip); sb.append(it.readBytes().toString(Charsets.UTF_8)) }
        }
        out.writeText(sb.toString())
        return out
    }
}
