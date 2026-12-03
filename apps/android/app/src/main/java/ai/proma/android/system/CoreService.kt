package ai.proma.android.system

import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.net.wifi.WifiManager
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import ai.proma.android.R
import ai.proma.android.core.NodeCore
import ai.proma.android.host.HostRpcServer
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.launch

/**
 * 前台服务：持有 Proma 内核（Node 进程）。界面被系统回收时 Agent、远程桥、定时任务继续运行。
 *
 * 后台韧性：
 *  - 运行任务数变化直接更新已运行的服务实例（不从后台调用 startForegroundService，安卓 12+ 会抛异常）
 *  - startForeground 失败（后台启动受限）不崩溃：降级为普通服务继续持有内核
 *  - 有任务时：部分唤醒锁 + Wi-Fi 高性能锁（2 小时安全超时），通知显示任务数与「停止任务」
 */
class CoreService : Service() {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
    private var wakeLock: PowerManager.WakeLock? = null
    private var wifiLock: WifiManager.WifiLock? = null
    @Volatile private var coreText = "正在启动 Proma 内核…"

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        instance = this
        promote()
        val core = core(this)
        core.start()
        scope.launch {
            core.state.collectLatest { s ->
                coreText = when (s) {
                    is NodeCore.State.Installing -> "${s.stage} ${s.percent}%"
                    NodeCore.State.Starting -> "正在启动 Proma 内核…"
                    is NodeCore.State.Ready -> "Proma 正在后台待命"
                    is NodeCore.State.Restarting -> s.reason
                    is NodeCore.State.Failed -> "内核出错：${s.message.take(60)}"
                    NodeCore.State.Idle -> "Proma 已停止"
                }
                refresh()
            }
        }
    }

    /** 进入前台状态；后台受限（ForegroundServiceStartNotAllowedException 等）时不崩溃 */
    private fun promote() {
        try {
            ServiceCompat.startForeground(this, NOTIF_ID, buildNotification(),
                if (Build.VERSION.SDK_INT >= 34) ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE else 0)
        } catch (e: Exception) {
            Log.w(TAG, "startForeground 失败（后台启动受限），以普通服务继续运行", e)
        }
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            ACTION_STOP -> { core(this).stop(); stopForeground(STOP_FOREGROUND_REMOVE); stopSelf(); return START_NOT_STICKY }
            ACTION_STOP_TASKS -> HostRpcServer.emit("notification.action", mapOf("actionId" to "stop-all", "tag" to "core"))
            ACTION_RESTART -> core(this).restart()
            ACTION_TASKS -> applyTasks(intent.getIntExtra("count", 0))
            ACTION_SUBAGENTS -> applySubagents(SubagentProgress(intent.getIntExtra("running", 0), intent.getIntExtra("done", 0), intent.getIntExtra("total", 0)))
            else -> core(this).start()
        }
        return START_STICKY
    }

    fun applyTasks(count: Int) {
        activeTasks = count
        updateLocks()
        refresh()
        if (count > 0) BackgroundGuard.maybePrompt(this, count)
    }

    fun applySubagents(p: SubagentProgress) {
        subagents = p
        updateLocks()
        refresh()
        if (p.active) BackgroundGuard.maybePrompt(this, maxOf(1, activeTasks))
    }

    private fun busy(): Boolean = activeTasks > 0 || subagents.active

    private fun refresh() {
        try { getSystemService(android.app.NotificationManager::class.java).notify(NOTIF_ID, buildNotification()) } catch (_: Exception) {}
    }

    /** 有任务时持有部分唤醒锁与 Wi-Fi 锁，避免熄屏后 CPU 休眠 / Wi-Fi 省电导致任务中断（最长 2 小时自动释放） */
    private fun updateLocks() {
        if (busy()) {
            if (wakeLock?.isHeld != true) {
                wakeLock = (getSystemService(Context.POWER_SERVICE) as PowerManager)
                    .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "Proma:agent").apply { setReferenceCounted(false); acquire(LOCK_TIMEOUT_MS) }
            }
            if (wifiLock?.isHeld != true) {
                try {
                    @Suppress("DEPRECATION")
                    wifiLock = (applicationContext.getSystemService(Context.WIFI_SERVICE) as WifiManager)
                        .createWifiLock(WifiManager.WIFI_MODE_FULL_HIGH_PERF, "Proma:agent").apply { setReferenceCounted(false); acquire() }
                    handler.removeCallbacks(releaseWifi); handler.postDelayed(releaseWifi, LOCK_TIMEOUT_MS)
                } catch (e: Exception) { Log.w(TAG, "Wi-Fi 锁不可用", e) }
            }
        } else releaseLocks()
    }

    private val handler = Handler(Looper.getMainLooper())
    private val releaseWifi = Runnable { wifiLock?.takeIf { it.isHeld }?.release(); wifiLock = null }

    private fun releaseLocks() {
        wakeLock?.takeIf { it.isHeld }?.release(); wakeLock = null
        handler.removeCallbacks(releaseWifi); releaseWifi.run()
    }

    private fun buildNotification(): android.app.Notification {
        val tasks = activeTasks
        val sub = subagents
        val ready = core(this).state.value is NodeCore.State.Ready
        val text = when {
            sub.active && ready -> SubagentProgress.describe(sub)
            tasks > 0 && ready -> "Proma 正在运行任务（$tasks 个）…"
            else -> coreText
        }
        val b = NotificationCompat.Builder(this, Notifications.CH_CORE)
            .setSmallIcon(R.drawable.ic_stat_proma)
            .setContentTitle("Proma")
            .setContentText(text)
            .setOngoing(true)
            .setShowWhen(false)
            .setColor(0xFF1B3F2D.toInt())
            .setContentIntent(Notifications.openAppIntent(this))
        if (sub.active && ready) {
            b.setProgress(sub.total, sub.done, false)
            b.addAction(0, "停止任务", android.app.PendingIntent.getService(this, 2, Intent(this, CoreService::class.java).setAction(ACTION_STOP_TASKS), android.app.PendingIntent.FLAG_IMMUTABLE))
        } else if (tasks > 0) {
            b.setProgress(0, 0, true)
            b.addAction(0, "停止任务", android.app.PendingIntent.getService(this, 2, Intent(this, CoreService::class.java).setAction(ACTION_STOP_TASKS), android.app.PendingIntent.FLAG_IMMUTABLE))
        }
        b.addAction(0, "退出", android.app.PendingIntent.getService(this, 1, Intent(this, CoreService::class.java).setAction(ACTION_STOP), android.app.PendingIntent.FLAG_IMMUTABLE))
        return b.build()
    }

    override fun onDestroy() {
        if (instance === this) instance = null
        releaseLocks()
        scope.cancel()
        super.onDestroy()
    }

    companion object {
        private const val TAG = "PromaCoreService"
        const val NOTIF_ID = 1001
        private const val LOCK_TIMEOUT_MS = 2 * 60 * 60 * 1000L
        const val ACTION_STOP = "ai.proma.android.STOP"
        const val ACTION_STOP_TASKS = "ai.proma.android.STOP_TASKS"
        const val ACTION_RESTART = "ai.proma.android.RESTART"
        const val ACTION_TASKS = "ai.proma.android.TASKS"
        const val ACTION_SUBAGENTS = "ai.proma.android.SUBAGENTS"
        @Volatile var activeTasks = 0
        @Volatile var subagents = SubagentProgress(0, 0, 0)
        @Volatile private var instance: CoreService? = null
        @Volatile private var coreRef: NodeCore? = null
        private val coreScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
        private val main = Handler(Looper.getMainLooper())

        fun core(ctx: Context): NodeCore = coreRef ?: synchronized(this) {
            coreRef ?: NodeCore(ctx.applicationContext, coreScope).also { coreRef = it }
        }

        /** 启动服务；后台受限时不抛异常（返回是否成功） */
        fun safeStart(ctx: Context, intent: Intent): Boolean = try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) ctx.startForegroundService(intent) else ctx.startService(intent)
            true
        } catch (e: Exception) {
            Log.w(TAG, "启动前台服务失败（可能处于后台受限）：${e.javaClass.simpleName}", e)
            try { ctx.startService(intent); true } catch (_: Exception) { false }
        }

        fun ensureRunning(ctx: Context) { safeStart(ctx, Intent(ctx, CoreService::class.java)) }

        fun restart(ctx: Context) {
            val svc = instance
            if (svc != null) core(ctx).restart() else safeStart(ctx, Intent(ctx, CoreService::class.java).setAction(ACTION_RESTART))
        }

        /** 子代理进度变化（内核每次计数变化时调用）：直接更新运行中的服务实例 */
        fun setSubagentProgress(ctx: Context, p: SubagentProgress) {
            if (p == subagents) return
            val svc = instance
            if (svc != null) main.post { svc.applySubagents(p) }
            else {
                subagents = p
                if (p.active) safeStart(ctx, Intent(ctx, CoreService::class.java).setAction(ACTION_SUBAGENTS)
                    .putExtra("running", p.running).putExtra("done", p.done).putExtra("total", p.total))
            }
        }

        /** 运行任务数变化：优先直接更新运行中的服务实例，不从后台发起前台服务启动 */
        fun setActiveTasks(ctx: Context, count: Int) {
            if (count == activeTasks) return
            val svc = instance
            if (svc != null) main.post { svc.applyTasks(count) }
            else {
                activeTasks = count
                safeStart(ctx, Intent(ctx, CoreService::class.java).setAction(ACTION_TASKS).putExtra("count", count))
            }
        }
    }
}
