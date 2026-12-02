package ai.proma.android.system

import android.app.Service
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.IBinder
import android.os.PowerManager
import androidx.core.app.NotificationCompat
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
 */
class CoreService : Service() {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
    private var wakeLock: PowerManager.WakeLock? = null

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        startForeground(NOTIF_ID, buildNotification("正在启动 Proma 内核…"))
        val core = core(this)
        core.start()
        scope.launch {
            core.state.collectLatest { s ->
                val text = when (s) {
                    is NodeCore.State.Installing -> "${s.stage} ${s.percent}%"
                    NodeCore.State.Starting -> "正在启动 Proma 内核…"
                    is NodeCore.State.Ready -> if (activeTasks > 0) "$activeTasks 个任务运行中" else "Proma 正在后台待命"
                    is NodeCore.State.Restarting -> s.reason
                    is NodeCore.State.Failed -> "内核出错：${s.message.take(60)}"
                    NodeCore.State.Idle -> "Proma 已停止"
                }
                getSystemService(android.app.NotificationManager::class.java).notify(NOTIF_ID, buildNotification(text))
            }
        }
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            ACTION_STOP -> { core(this).stop(); stopForeground(STOP_FOREGROUND_REMOVE); stopSelf(); return START_NOT_STICKY }
            ACTION_RESTART -> core(this).restart()
            ACTION_TASKS -> {
                activeTasks = intent.getIntExtra("count", 0)
                updateWakeLock()
                getSystemService(android.app.NotificationManager::class.java).notify(NOTIF_ID, buildNotification(
                    if (activeTasks > 0) "$activeTasks 个任务运行中" else "Proma 正在后台待命"))
            }
            else -> core(this).start()
        }
        return START_STICKY
    }

    /** 有 Agent 任务运行时持有部分唤醒锁，避免熄屏后 CPU 休眠导致任务中断（最长 2 小时自动释放） */
    private fun updateWakeLock() {
        if (activeTasks > 0) {
            if (wakeLock?.isHeld != true) {
                wakeLock = (getSystemService(Context.POWER_SERVICE) as PowerManager).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "Proma:agent").apply { acquire(2 * 60 * 60 * 1000L) }
            }
        } else {
            wakeLock?.takeIf { it.isHeld }?.release(); wakeLock = null
        }
    }

    private fun buildNotification(text: String) = NotificationCompat.Builder(this, Notifications.CH_CORE)
        .setSmallIcon(R.drawable.ic_stat_proma)
        .setContentTitle("Proma")
        .setContentText(text)
        .setOngoing(true)
        .setShowWhen(false)
        .setColor(0xFF1B3F2D.toInt())
        .setContentIntent(Notifications.openAppIntent(this))
        .addAction(0, "退出", android.app.PendingIntent.getService(this, 1, Intent(this, CoreService::class.java).setAction(ACTION_STOP), android.app.PendingIntent.FLAG_IMMUTABLE))
        .build()

    override fun onDestroy() {
        wakeLock?.takeIf { it.isHeld }?.release()
        scope.cancel()
        super.onDestroy()
    }

    companion object {
        const val NOTIF_ID = 1001
        const val ACTION_STOP = "ai.proma.android.STOP"
        const val ACTION_RESTART = "ai.proma.android.RESTART"
        const val ACTION_TASKS = "ai.proma.android.TASKS"
        @Volatile var activeTasks = 0
        @Volatile private var coreRef: NodeCore? = null
        private val coreScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

        fun core(ctx: Context): NodeCore = coreRef ?: synchronized(this) {
            coreRef ?: NodeCore(ctx.applicationContext, coreScope).also { coreRef = it }
        }

        fun ensureRunning(ctx: Context) {
            val i = Intent(ctx, CoreService::class.java)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) ctx.startForegroundService(i) else ctx.startService(i)
        }

        fun restart(ctx: Context) {
            ctx.startForegroundService(Intent(ctx, CoreService::class.java).setAction(ACTION_RESTART))
        }

        fun setActiveTasks(ctx: Context, count: Int) {
            if (count == activeTasks) return
            ctx.startForegroundService(Intent(ctx, CoreService::class.java).setAction(ACTION_TASKS).putExtra("count", count))
        }
    }
}
