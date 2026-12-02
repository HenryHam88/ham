package ai.proma.android.system

import android.app.AlarmManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.os.Build
import ai.proma.android.host.HostRpcServer
import org.json.JSONObject

/**
 * 唤醒调度：调度判定留在 Node（automation-scheduler / planning-reminder-scheduler），
 * 宿主只负责在指定时刻用 AlarmManager 唤醒设备、确保内核在运行，并把 alarm.fired 事件推给内核。
 * 精确闹钟（setExactAndAllowWhileIdle）可在 Doze 下触发；闹钟表持久化，开机后重新登记。
 */
object SchedulerHandlers {
    private const val PREFS = "proma-alarms"
    const val ACTION_ALARM = "ai.proma.android.ALARM"

    fun register(ctx: Context) {
        val app = ctx.applicationContext
        HostRpcServer.register("alarm.schedule") { p -> schedule(app, p.getString("id"), p.getLong("at"), p.optString("kind", "generic")); true }
        HostRpcServer.register("alarm.cancel") { p -> cancel(app, p.getString("id")); true }
        HostRpcServer.register("alarm.list") {
            app.getSharedPreferences(PREFS, Context.MODE_PRIVATE).all.map { (k, v) -> mapOf("id" to k, "spec" to JSONObject(v.toString())) }
        }
        HostRpcServer.register("alarm.canScheduleExact") {
            val am = app.getSystemService(AlarmManager::class.java)
            if (Build.VERSION.SDK_INT >= 31) am.canScheduleExactAlarms() else true
        }
    }

    private fun pi(ctx: Context, id: String): PendingIntent {
        val i = Intent(ctx, AlarmReceiver::class.java).setAction(ACTION_ALARM).putExtra("id", id)
        return PendingIntent.getBroadcast(ctx, id.hashCode(), i, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
    }

    fun schedule(ctx: Context, id: String, at: Long, kind: String) {
        val am = ctx.getSystemService(AlarmManager::class.java)
        val exact = Build.VERSION.SDK_INT < 31 || am.canScheduleExactAlarms()
        if (exact) am.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, pi(ctx, id))
        else am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, pi(ctx, id))
        ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit()
            .putString(id, JSONObject().put("at", at).put("kind", kind).put("exact", exact).toString()).apply()
    }

    fun cancel(ctx: Context, id: String) {
        ctx.getSystemService(AlarmManager::class.java).cancel(pi(ctx, id))
        ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().remove(id).apply()
    }

    fun rescheduleAll(ctx: Context) {
        val prefs = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        val now = System.currentTimeMillis()
        for ((id, v) in prefs.all) {
            val spec = try { JSONObject(v.toString()) } catch (_: Exception) { continue }
            val at = spec.optLong("at")
            // 关机期间错过的闹钟：立即触发一次（内核会自行判断是否补跑）
            schedule(ctx, id, if (at < now) now + 5_000 else at, spec.optString("kind"))
        }
    }
}

class AlarmReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val id = intent.getStringExtra("id") ?: return
        context.getSharedPreferences("proma-alarms", Context.MODE_PRIVATE).edit().remove(id).apply()
        CoreService.ensureRunning(context)
        val pending = goAsync()
        Thread {
            // 内核可能刚被唤起：最多等 60 秒连上 Host RPC 再推送
            val deadline = System.currentTimeMillis() + 60_000
            while (!HostRpcServer.connected() && System.currentTimeMillis() < deadline) Thread.sleep(500)
            HostRpcServer.emit("alarm.fired", mapOf("id" to id, "at" to System.currentTimeMillis()))
            pending.finish()
        }.start()
    }
}

class BootReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action == Intent.ACTION_BOOT_COMPLETED || intent.action == Intent.ACTION_MY_PACKAGE_REPLACED) {
            SchedulerHandlers.rescheduleAll(context)
            if (context.getSharedPreferences("proma-alarms", Context.MODE_PRIVATE).all.isNotEmpty() ||
                context.getSharedPreferences("proma-settings", Context.MODE_PRIVATE).getBoolean("startOnBoot", false)) {
                try { CoreService.ensureRunning(context) } catch (_: Exception) { /* Android 12+ 后台启动限制 */ }
            }
        }
    }
}
