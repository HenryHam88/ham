package ai.proma.android.system

import android.Manifest
import android.content.ContentUris
import android.content.ContentValues
import android.content.Context
import android.content.pm.PackageManager
import android.database.ContentObserver
import android.os.Handler
import android.os.Looper
import android.provider.CalendarContract
import ai.proma.android.host.ActivityBridge
import ai.proma.android.host.HostRpcServer
import org.json.JSONArray
import org.json.JSONObject
import java.util.TimeZone

/**
 * 计划（日程）↔ 系统日历同步：实现上游 mac-eventkit-native-addon 的命令协议
 * （authorizationStatus / requestAccess / listWritableTargets / listTargets / listItems / upsert / remove），
 * 由内核 apps/server/src/android/planning-native-sync-service.ts 经 `planning.native` 调用。
 *
 * - 只支持 entity = calendar（CalendarContract）。安卓没有系统级「提醒事项」存储，reminder 返回 unsupported，
 *   Proma 的 Todo 提醒由内核调度 + AlarmManager 唤醒 + 系统通知完成（见 wake-scheduler.ts）。
 * - Proma 标识（identity）写入 Events.CUSTOM_APP_URI（普通应用可写，日历应用可回跳），
 *   用于崩溃恢复时按标识重新定位，等价于 EventKit 中写入的 URL marker。
 * - 变更订阅：ContentObserver 监听 Events，500 ms 去抖后推送 `planning.native.changed`。
 */
object PlanningSyncHandlers {
    private val PERMS = arrayOf(Manifest.permission.READ_CALENDAR, Manifest.permission.WRITE_CALENDAR)
    private const val MARKER_PREFIX = "proma://planning/"
    private var observer: ContentObserver? = null

    fun register(ctx: Context) {
        val app = ctx.applicationContext
        HostRpcServer.register("planning.native") { p ->
            val command = p.getString("command")
            val entity = p.optString("entity", "calendar")
            val payload = p.optJSONObject("payload") ?: JSONObject()
            if (entity != "calendar") {
                return@register when (command) {
                    "authorizationStatus", "requestAccess" -> mapOf("entity" to entity, "status" to "unsupported")
                    "listWritableTargets", "listTargets", "listItems" -> emptyList<Any>()
                    else -> throw UnsupportedOperationException("安卓没有系统提醒事项，Todo 仅保存在 Proma 内")
                }
            }
            when (command) {
                "authorizationStatus" -> mapOf("entity" to entity, "status" to status(app))
                "requestAccess" -> {
                    markAsked(app)
                    val granted = ActivityBridge.requestPermissions(PERMS)
                    if (granted) watch(app)
                    mapOf("entity" to entity, "status" to status(app), "granted" to granted)
                }
                "listWritableTargets" -> targets(app).filter { it["canWrite"] == true }
                "listTargets" -> targets(app)
                "listItems" -> listItems(app, payload)
                "upsert" -> upsert(app, payload)
                "remove" -> { remove(app, payload); emptyMap<String, Any>() }
                "subscribe" -> { watch(app); true }
                else -> throw IllegalArgumentException("未知命令 $command")
            }
        }
        if (granted(app)) watch(app)
    }

    private fun granted(ctx: Context) = PERMS.all { ctx.checkSelfPermission(it) == PackageManager.PERMISSION_GRANTED }

    private fun status(ctx: Context): String {
        if (granted(ctx)) return "full-access"
        val prefs = ctx.getSharedPreferences("proma-perms", Context.MODE_PRIVATE)
        // 未申请过 → not-determined；申请过但被拒 → denied（界面引导去系统设置）
        return if (prefs.getBoolean("calendar-asked", false)) "denied" else "not-determined"
    }

    fun markAsked(ctx: Context) { ctx.getSharedPreferences("proma-perms", Context.MODE_PRIVATE).edit().putBoolean("calendar-asked", true).apply() }

    private fun ensure(ctx: Context) { if (!granted(ctx)) throw SecurityException("未授权访问系统日历") }

    private fun sourceType(accountType: String?): String = when {
        accountType == null -> "unknown"
        accountType == CalendarContract.ACCOUNT_TYPE_LOCAL -> "local"
        accountType.contains("exchange", true) || accountType.contains("eas", true) -> "exchange"
        accountType.contains("caldav", true) || accountType.contains("dav", true) || accountType == "com.google" -> "caldav"
        accountType.contains("birthday", true) -> "birthdays"
        else -> "unknown"
    }

    private fun targets(ctx: Context): List<Map<String, Any?>> {
        ensure(ctx)
        val out = ArrayList<Map<String, Any?>>()
        ctx.contentResolver.query(CalendarContract.Calendars.CONTENT_URI, arrayOf(
            CalendarContract.Calendars._ID, CalendarContract.Calendars.CALENDAR_DISPLAY_NAME, CalendarContract.Calendars.ACCOUNT_NAME,
            CalendarContract.Calendars.ACCOUNT_TYPE, CalendarContract.Calendars.CALENDAR_ACCESS_LEVEL, CalendarContract.Calendars.SYNC_EVENTS,
        ), null, null, "${CalendarContract.Calendars.CALENDAR_DISPLAY_NAME} ASC")?.use { c ->
            while (c.moveToNext()) {
                val type = c.getString(3)
                out.add(mapOf(
                    "id" to c.getLong(0).toString(),
                    "title" to (c.getString(1) ?: "日历"),
                    "sourceTitle" to (c.getString(2) ?: "本机"),
                    "sourceType" to sourceType(type),
                    "canWrite" to (c.getInt(4) >= CalendarContract.Calendars.CAL_ACCESS_CONTRIBUTOR),
                    "isCloudBacked" to (type != null && type != CalendarContract.ACCOUNT_TYPE_LOCAL),
                ))
            }
        }
        return out
    }

    private val EVENT_COLS = arrayOf(
        CalendarContract.Events._ID, CalendarContract.Events.TITLE, CalendarContract.Events.DESCRIPTION,
        CalendarContract.Events.DTSTART, CalendarContract.Events.DTEND, CalendarContract.Events.ALL_DAY,
        CalendarContract.Events.RRULE, CalendarContract.Events.UID_2445, CalendarContract.Events.DURATION,
    )

    private fun rowToItem(c: android.database.Cursor, beginOverride: Long? = null, endOverride: Long? = null): Map<String, Any?> {
        val allDay = c.getInt(5) == 1
        var start = beginOverride ?: c.getLong(3)
        var end: Long? = endOverride ?: if (c.isNull(4)) null else c.getLong(4)
        if (end == null) {
            // 重复事件只有 DURATION（如 P3600S / P1D）
            val dur = c.getString(8)
            end = parseDuration(dur)?.let { start + it }
        }
        if (allDay) {
            // 系统全天事件以 UTC 零点存储；转换为本地零点，与 Proma（本地时区）一致
            start = utcMidnightToLocal(start); end = end?.let { utcMidnightToLocal(it) }
        }
        return mapOf(
            "calendarItemIdentifier" to c.getLong(0).toString(),
            "calendarItemExternalIdentifier" to c.getString(7),
            "title" to (c.getString(1) ?: ""),
            "notes" to c.getString(2),
            "startAt" to start, "endAt" to end, "allDay" to allDay,
            "isRecurring" to !c.getString(6).isNullOrEmpty(),
            "lastModifiedAt" to 0L,
        )
    }

    private fun listItems(ctx: Context, p: JSONObject): List<Map<String, Any?>> {
        ensure(ctx)
        val target = p.getString("targetId").toLong()
        val ids = p.optJSONArray("calendarItemIdentifiers")
        val out = ArrayList<Map<String, Any?>>()
        if (ids != null) {
            if (ids.length() == 0) return out
            val list = (0 until ids.length()).mapNotNull { ids.optString(it).toLongOrNull() }
            if (list.isEmpty()) return out
            val sel = "${CalendarContract.Events.CALENDAR_ID}=? AND ${CalendarContract.Events.DELETED}=0 AND ${CalendarContract.Events._ID} IN (${list.joinToString(",")})"
            ctx.contentResolver.query(CalendarContract.Events.CONTENT_URI, EVENT_COLS, sel, arrayOf(target.toString()), null)?.use { c ->
                while (c.moveToNext()) out.add(rowToItem(c))
            }
            return out
        }
        val from = if (p.has("from")) p.getLong("from") else System.currentTimeMillis() - 30L * 86400_000
        val to = if (p.has("to")) p.getLong("to") else System.currentTimeMillis() + 365L * 86400_000
        // 用 Instances 展开有界范围（含重复事件实例）；非重复事件每个只返回一条
        val b = CalendarContract.Instances.CONTENT_URI.buildUpon()
        ContentUris.appendId(b, from); ContentUris.appendId(b, to)
        val seen = HashSet<Long>()
        ctx.contentResolver.query(b.build(), arrayOf(
            CalendarContract.Instances.EVENT_ID, CalendarContract.Instances.TITLE, CalendarContract.Instances.DESCRIPTION,
            CalendarContract.Instances.DTSTART, CalendarContract.Instances.DTEND, CalendarContract.Instances.ALL_DAY,
            CalendarContract.Instances.RRULE, CalendarContract.Instances.UID_2445, CalendarContract.Instances.DURATION,
            CalendarContract.Instances.BEGIN, CalendarContract.Instances.END, CalendarContract.Instances.CALENDAR_ID,
        ), "${CalendarContract.Instances.CALENDAR_ID}=?", arrayOf(target.toString()), "${CalendarContract.Instances.BEGIN} ASC")?.use { c ->
            while (c.moveToNext()) {
                val id = c.getLong(0)
                val recurring = !c.getString(6).isNullOrEmpty()
                // 重复事件：上游语义是只读展示其首个落在范围内的实例（isRecurring=true，Proma 不回写）
                if (!seen.add(id)) continue
                out.add(rowToItem(c, if (recurring) c.getLong(9) else null, if (recurring) c.getLong(10) else null))
            }
        }
        return out
    }

    private fun findByMarker(ctx: Context, target: Long, identity: String): Long? {
        ctx.contentResolver.query(CalendarContract.Events.CONTENT_URI, arrayOf(CalendarContract.Events._ID),
            "${CalendarContract.Events.CALENDAR_ID}=? AND ${CalendarContract.Events.CUSTOM_APP_URI}=? AND ${CalendarContract.Events.DELETED}=0",
            arrayOf(target.toString(), MARKER_PREFIX + identity), null)?.use { c -> if (c.moveToFirst()) return c.getLong(0) }
        return null
    }

    private fun exists(ctx: Context, id: Long): Boolean {
        ctx.contentResolver.query(ContentUris.withAppendedId(CalendarContract.Events.CONTENT_URI, id), arrayOf(CalendarContract.Events._ID, CalendarContract.Events.DELETED), null, null, null)?.use { c ->
            return c.moveToFirst() && c.getInt(1) == 0
        }
        return false
    }

    private fun upsert(ctx: Context, p: JSONObject): Map<String, Any?> {
        ensure(ctx)
        val target = p.getString("targetId").toLong()
        val identity = p.getString("identity")
        val allDay = p.optBoolean("allDay")
        val startLocal = p.getLong("startAt")
        val endLocal = if (p.has("endAt") && !p.isNull("endAt")) p.getLong("endAt") else startLocal + if (allDay) 86400_000L else 3600_000L
        val start = if (allDay) localMidnightToUtc(startLocal) else startLocal
        var end = if (allDay) localMidnightToUtc(endLocal) else endLocal
        if (end <= start) end = start + if (allDay) 86400_000L else 1_800_000L
        val v = ContentValues().apply {
            put(CalendarContract.Events.TITLE, p.optString("title"))
            put(CalendarContract.Events.DESCRIPTION, if (p.isNull("notes")) "" else p.optString("notes"))
            put(CalendarContract.Events.DTSTART, start)
            put(CalendarContract.Events.DTEND, end)
            put(CalendarContract.Events.ALL_DAY, if (allDay) 1 else 0)
            put(CalendarContract.Events.EVENT_TIMEZONE, if (allDay) "UTC" else TimeZone.getDefault().id)
            put(CalendarContract.Events.CUSTOM_APP_PACKAGE, ctx.packageName)
            put(CalendarContract.Events.CUSTOM_APP_URI, MARKER_PREFIX + identity)
        }
        var id = p.optString("calendarItemIdentifier").toLongOrNull()?.takeIf { exists(ctx, it) }
        if (id == null) id = findByMarker(ctx, target, identity)
        if (id == null && p.optString("calendarItemIdentifier").isNotEmpty() && !p.optBoolean("allowRecreate")) {
            // 与 EventKit 语义一致：locator 指向的项已被用户在系统日历删除，且未明确选择“保留 Proma”时不静默重建
            throw IllegalStateException("系统日历中的对应日程已被删除")
        }
        if (id != null) {
            ctx.contentResolver.update(ContentUris.withAppendedId(CalendarContract.Events.CONTENT_URI, id), v, null, null)
        } else {
            v.put(CalendarContract.Events.CALENDAR_ID, target)
            val uri = ctx.contentResolver.insert(CalendarContract.Events.CONTENT_URI, v) ?: throw IllegalStateException("创建系统日程失败")
            id = ContentUris.parseId(uri)
        }
        var uid: String? = null
        ctx.contentResolver.query(ContentUris.withAppendedId(CalendarContract.Events.CONTENT_URI, id), arrayOf(CalendarContract.Events.UID_2445), null, null, null)?.use { c -> if (c.moveToFirst()) uid = c.getString(0) }
        return mapOf("calendarItemIdentifier" to id.toString(), "calendarItemExternalIdentifier" to uid)
    }

    private fun remove(ctx: Context, p: JSONObject) {
        ensure(ctx)
        val target = p.getString("targetId").toLong()
        val id = p.optString("calendarItemIdentifier").toLongOrNull()?.takeIf { exists(ctx, it) }
            ?: findByMarker(ctx, target, p.getString("identity")) ?: return
        ctx.contentResolver.delete(ContentUris.withAppendedId(CalendarContract.Events.CONTENT_URI, id), null, null)
    }

    private fun watch(ctx: Context) {
        if (observer != null || !granted(ctx)) return
        val handler = Handler(Looper.getMainLooper())
        val fire = Runnable { HostRpcServer.emit("planning.native.changed", mapOf("at" to System.currentTimeMillis())) }
        val o = object : ContentObserver(handler) {
            override fun onChange(selfChange: Boolean) { handler.removeCallbacks(fire); handler.postDelayed(fire, 500) }
        }
        try {
            ctx.contentResolver.registerContentObserver(CalendarContract.Events.CONTENT_URI, true, o)
            observer = o
        } catch (_: SecurityException) { /* 权限被撤销 */ }
    }

    internal fun parseDuration(d: String?): Long? {
        if (d.isNullOrEmpty()) return null
        val m = Regex("^P(?:(\\d+)W)?(?:(\\d+)D)?(?:T(?:(\\d+)H)?(?:(\\d+)M)?(?:(\\d+)S)?)?$").find(d) ?: return null
        val (w, dd, h, mi, s) = m.destructured
        fun n(x: String) = x.toLongOrNull() ?: 0L
        return ((n(w) * 7 + n(dd)) * 86400 + n(h) * 3600 + n(mi) * 60 + n(s)) * 1000
    }

    internal fun utcMidnightToLocal(t: Long): Long = t - TimeZone.getDefault().getOffset(t)
    internal fun localMidnightToUtc(t: Long): Long = t + TimeZone.getDefault().getOffset(t)

    @Suppress("unused") private fun JSONArray.strings() = (0 until length()).map { getString(it) }
}
