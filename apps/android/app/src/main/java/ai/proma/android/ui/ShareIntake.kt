package ai.proma.android.ui

import android.content.Context
import android.content.Intent
import android.net.Uri
import ai.proma.android.host.HostRpcServer
import ai.proma.android.host.StorageAccess

/** 系统分享到 Proma：文字 / 链接 / 文件 → 推送 share.received 给内核与界面（新建 Agent 会话并附上内容） */
object ShareIntake {
    fun handle(ctx: Context, intent: Intent?): Boolean {
        if (intent == null) return false
        if (intent.action != Intent.ACTION_SEND && intent.action != Intent.ACTION_SEND_MULTIPLE) return false
        val text = intent.getStringExtra(Intent.EXTRA_TEXT)
        val uris = ArrayList<Uri>()
        @Suppress("DEPRECATION")
        (intent.getParcelableExtra<Uri>(Intent.EXTRA_STREAM))?.let { uris.add(it) }
        @Suppress("DEPRECATION")
        intent.getParcelableArrayListExtra<Uri>(Intent.EXTRA_STREAM)?.let { uris.addAll(it) }
        val files = uris.mapNotNull { try { StorageAccess.importToLocal(ctx, it) } catch (_: Exception) { null } }
        HostRpcServer.emit("share.received", mapOf("text" to text, "subject" to intent.getStringExtra(Intent.EXTRA_SUBJECT), "files" to files))
        pending = mapOf("text" to text, "files" to files)
        return true
    }
    @Volatile var pending: Map<String, Any?>? = null
}
