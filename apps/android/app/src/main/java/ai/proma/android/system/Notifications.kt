package ai.proma.android.system

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import ai.proma.android.R
import ai.proma.android.host.HostRpcServer
import ai.proma.android.ui.MainActivity
import org.json.JSONObject

/**
 * 通知：内核状态（前台服务常驻）、Agent 完成 / 等待审批、提醒、定时任务。
 * 带操作按钮的通知点击后通过 Host RPC 推送 notification.action 事件给内核。
 */
object Notifications {
    const val CH_CORE = "core"
    const val CH_AGENT = "agent"
    const val CH_REMINDER = "reminder"
    const val CH_AUTOMATION = "automation"
    const val ACTION = "ai.proma.android.NOTIFICATION_ACTION"

    fun createChannels(ctx: Context) {
        val nm = ctx.getSystemService(NotificationManager::class.java)
        nm.createNotificationChannels(listOf(
            NotificationChannel(CH_CORE, "Proma 内核运行状态", NotificationManager.IMPORTANCE_LOW).apply { description = "后台运行 Agent、远程桥与定时任务时常驻显示"; setShowBadge(false) },
            NotificationChannel(CH_AGENT, "Agent 任务", NotificationManager.IMPORTANCE_HIGH).apply { description = "任务完成、需要你审批或回答问题" },
            NotificationChannel(CH_REMINDER, "日程与待办提醒", NotificationManager.IMPORTANCE_HIGH).apply { description = "日程、待办到点提醒" },
            NotificationChannel(CH_AUTOMATION, "定时任务", NotificationManager.IMPORTANCE_DEFAULT).apply { description = "定时任务的运行结果" },
        ))
    }

    fun openAppIntent(ctx: Context, route: String? = null, requestCode: Int = 0): PendingIntent {
        val i = Intent(ctx, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP)
        if (route != null) i.putExtra("route", route)
        return PendingIntent.getActivity(ctx, requestCode, i, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
    }

    /**
     * params: {id?, tag?, title, body, channel?, route?, silent?, ongoing?, progress?,
     *          actions?: [{id, title}], payload?: any}
     */
    fun show(ctx: Context, p: JSONObject) {
        val tag = p.optString("tag").ifBlank { null }
        val id = p.optInt("id", (tag ?: p.optString("title")).hashCode())
        val channel = p.optString("channel", CH_AGENT)
        val b = NotificationCompat.Builder(ctx, channel)
            .setSmallIcon(R.drawable.ic_stat_proma)
            .setContentTitle(p.optString("title", "Proma"))
            .setContentText(p.optString("body"))
            .setStyle(NotificationCompat.BigTextStyle().bigText(p.optString("body")))
            .setAutoCancel(!p.optBoolean("ongoing"))
            .setOngoing(p.optBoolean("ongoing"))
            .setSilent(p.optBoolean("silent"))
            .setColor(0xFF1B3F2D.toInt())
            .setContentIntent(openAppIntent(ctx, p.optString("route").ifBlank { null }, id))
            .setPriority(if (channel == CH_CORE) NotificationCompat.PRIORITY_LOW else NotificationCompat.PRIORITY_HIGH)
        if (p.has("progress")) {
            val pr = p.optInt("progress", -1)
            b.setProgress(100, pr.coerceAtLeast(0), pr < 0)
        }
        val actions = p.optJSONArray("actions")
        if (actions != null) {
            for (i in 0 until minOf(actions.length(), 3)) {
                val a = actions.getJSONObject(i)
                val intent = Intent(ctx, NotificationActionReceiver::class.java).setAction(ACTION)
                    .putExtra("notificationId", id).putExtra("tag", tag)
                    .putExtra("actionId", a.optString("id")).putExtra("payload", p.optJSONObject("payload")?.toString() ?: p.opt("payload")?.toString())
                val pi = PendingIntent.getBroadcast(ctx, (id * 7 + i), intent, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
                b.addAction(0, a.optString("title"), pi)
            }
        }
        try { NotificationManagerCompat.from(ctx).notify(tag, id, b.build()) } catch (_: SecurityException) { /* 用户关闭了通知权限 */ }
    }

    fun cancel(ctx: Context, tag: String?, id: Int) {
        NotificationManagerCompat.from(ctx).cancel(tag?.ifBlank { null }, id)
    }
}

class NotificationActionReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val id = intent.getIntExtra("notificationId", 0)
        val tag = intent.getStringExtra("tag")
        val actionId = intent.getStringExtra("actionId") ?: return
        HostRpcServer.emit("notification.action", mapOf("id" to id, "tag" to tag, "actionId" to actionId, "payload" to intent.getStringExtra("payload")))
        Notifications.cancel(context, tag, id)
        // 确保内核在运行（进程被回收后从通知操作恢复）
        CoreService.ensureRunning(context)
    }
}
