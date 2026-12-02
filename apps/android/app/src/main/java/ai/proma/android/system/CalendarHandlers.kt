package ai.proma.android.system

import android.Manifest
import android.content.ContentUris
import android.content.ContentValues
import android.content.Context
import android.content.pm.PackageManager
import android.provider.CalendarContract
import ai.proma.android.host.ActivityBridge
import ai.proma.android.host.HostRpcServer
import org.json.JSONObject
import java.util.TimeZone

/**
 * 系统日历同步（替代 macOS EventKit）：通过 CalendarContract 读写系统日历。
 * 安卓没有系统级待办 API，Todo 只保存在 Proma 内。
 */
object CalendarHandlers {
    private val PERMS = arrayOf(Manifest.permission.READ_CALENDAR, Manifest.permission.WRITE_CALENDAR)

    fun register(ctx: Context) {
        val app = ctx.applicationContext
        val rpc = HostRpcServer
        rpc.register("calendar.status") {
            mapOf("authorized" to PERMS.all { app.checkSelfPermission(it) == PackageManager.PERMISSION_GRANTED })
        }
        rpc.register("calendar.requestAccess") { ActivityBridge.requestPermissions(PERMS) }
        rpc.register("calendar.listCalendars") {
            ensure(app)
            val out = ArrayList<Map<String, Any?>>()
            app.contentResolver.query(CalendarContract.Calendars.CONTENT_URI, arrayOf(
                CalendarContract.Calendars._ID, CalendarContract.Calendars.CALENDAR_DISPLAY_NAME, CalendarContract.Calendars.ACCOUNT_NAME,
                CalendarContract.Calendars.CALENDAR_COLOR, CalendarContract.Calendars.CALENDAR_ACCESS_LEVEL, CalendarContract.Calendars.VISIBLE,
            ), null, null, null)?.use { c ->
                while (c.moveToNext()) out.add(mapOf(
                    "id" to c.getLong(0).toString(), "title" to c.getString(1), "account" to c.getString(2),
                    "color" to String.format("#%06X", 0xFFFFFF and c.getInt(3)),
                    "writable" to (c.getInt(4) >= CalendarContract.Calendars.CAL_ACCESS_CONTRIBUTOR), "visible" to (c.getInt(5) == 1),
                ))
            }
            out
        }
        rpc.register("calendar.listEvents") { p ->
            ensure(app)
            val start = p.getLong("start"); val end = p.getLong("end")
            val ids = p.optJSONArray("calendarIds")?.let { a -> (0 until a.length()).map { a.getString(it) } }
            val builder = CalendarContract.Instances.CONTENT_URI.buildUpon()
            ContentUris.appendId(builder, start); ContentUris.appendId(builder, end)
            val out = ArrayList<Map<String, Any?>>()
            app.contentResolver.query(builder.build(), arrayOf(
                CalendarContract.Instances.EVENT_ID, CalendarContract.Instances.TITLE, CalendarContract.Instances.BEGIN,
                CalendarContract.Instances.END, CalendarContract.Instances.ALL_DAY, CalendarContract.Instances.CALENDAR_ID,
                CalendarContract.Instances.DESCRIPTION, CalendarContract.Instances.EVENT_LOCATION,
            ), null, null, "${CalendarContract.Instances.BEGIN} ASC")?.use { c ->
                while (c.moveToNext()) {
                    val calId = c.getLong(5).toString()
                    if (ids != null && calId !in ids) continue
                    out.add(mapOf("id" to c.getLong(0).toString(), "title" to c.getString(1), "start" to c.getLong(2), "end" to c.getLong(3),
                        "allDay" to (c.getInt(4) == 1), "calendarId" to calId, "notes" to c.getString(6), "location" to c.getString(7)))
                }
            }
            out
        }
        rpc.register("calendar.upsertEvent") { p -> upsert(app, p) }
        rpc.register("calendar.deleteEvent") { p ->
            ensure(app)
            app.contentResolver.delete(ContentUris.withAppendedId(CalendarContract.Events.CONTENT_URI, p.getString("id").toLong()), null, null) > 0
        }
    }

    private fun ensure(ctx: Context) {
        if (!PERMS.all { ctx.checkSelfPermission(it) == PackageManager.PERMISSION_GRANTED }) throw SecurityException("未授权访问系统日历")
    }

    private fun upsert(ctx: Context, p: JSONObject): String {
        ensure(ctx)
        val v = ContentValues().apply {
            put(CalendarContract.Events.TITLE, p.optString("title"))
            put(CalendarContract.Events.DESCRIPTION, p.optString("notes"))
            put(CalendarContract.Events.EVENT_LOCATION, p.optString("location"))
            put(CalendarContract.Events.DTSTART, p.getLong("start"))
            put(CalendarContract.Events.DTEND, p.optLong("end", p.getLong("start") + 3600_000))
            put(CalendarContract.Events.ALL_DAY, if (p.optBoolean("allDay")) 1 else 0)
            put(CalendarContract.Events.EVENT_TIMEZONE, if (p.optBoolean("allDay")) "UTC" else TimeZone.getDefault().id)
        }
        val id = p.optString("id")
        return if (id.isNotEmpty()) {
            ctx.contentResolver.update(ContentUris.withAppendedId(CalendarContract.Events.CONTENT_URI, id.toLong()), v, null, null)
            id
        } else {
            v.put(CalendarContract.Events.CALENDAR_ID, p.getString("calendarId").toLong())
            val uri = ctx.contentResolver.insert(CalendarContract.Events.CONTENT_URI, v) ?: throw IllegalStateException("创建日程失败")
            uri.lastPathSegment ?: ""
        }
    }
}
