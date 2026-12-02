package ai.proma.android.host

import android.Manifest
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.provider.DocumentsContract
import android.provider.OpenableColumns
import android.provider.Settings
import ai.proma.android.core.Paths
import ai.proma.android.system.PromaDocumentsProvider
import java.io.File
import java.util.UUID

/** 把 SAF 返回的 Uri 映射成 Node 可直接读写的真实路径 */
object StorageAccess {
    /** 目录树 Uri → 路径：本应用 DocumentsProvider 直接映射；主存储映射到 /storage/emulated/0；SD 卡映射到 /storage/<uuid> */
    fun treeUriToPath(ctx: Context, uri: Uri): String? {
        val docId = try { DocumentsContract.getTreeDocumentId(uri) } catch (_: Exception) { return null }
        return docIdToPath(uri.authority, docId)
    }

    fun documentUriToPath(uri: Uri): String? {
        val docId = try { DocumentsContract.getDocumentId(uri) } catch (_: Exception) { return null }
        return docIdToPath(uri.authority, docId)
    }

    private fun docIdToPath(authority: String?, docId: String): String? {
        if (authority == PromaDocumentsProvider.AUTHORITY) return docId
        if (authority != "com.android.externalstorage.documents") return null
        val parts = docId.split(":", limit = 2)
        if (parts.size != 2) return null
        val (vol, rel) = parts
        val base = if (vol.equals("primary", true)) Environment.getExternalStorageDirectory().absolutePath else "/storage/$vol"
        return if (rel.isEmpty()) base else "$base/$rel"
    }

    fun hasAllFilesAccess(ctx: Context): Boolean =
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) Environment.isExternalStorageManager()
        else ctx.checkSelfPermission(Manifest.permission.WRITE_EXTERNAL_STORAGE) == android.content.pm.PackageManager.PERMISSION_GRANTED

    /** 访问手机存储中的目录需要“所有文件访问权限”（Android 11+）或存储权限（Android 10） */
    suspend fun ensureAllFilesAccess(ctx: Context): Boolean {
        if (hasAllFilesAccess(ctx)) return true
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            val intent = Intent(Settings.ACTION_MANAGE_APP_ALL_FILES_ACCESS_PERMISSION, Uri.parse("package:${ctx.packageName}"))
            try { ActivityBridge.startForResult(intent) } catch (_: Exception) {
                ActivityBridge.startForResult(Intent(Settings.ACTION_MANAGE_ALL_FILES_ACCESS_PERMISSION))
            }
            return Environment.isExternalStorageManager()
        }
        return ActivityBridge.requestPermissions(arrayOf(Manifest.permission.READ_EXTERNAL_STORAGE, Manifest.permission.WRITE_EXTERNAL_STORAGE))
    }

    fun displayName(ctx: Context, uri: Uri): String {
        try {
            ctx.contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { c ->
                if (c.moveToFirst()) c.getString(0)?.let { return sanitize(it) }
            }
        } catch (_: Exception) {}
        return sanitize(uri.lastPathSegment?.substringAfterLast('/') ?: "file")
    }

    private fun sanitize(name: String): String = name.replace(Regex("[\\\\/:*?\"<>|\\u0000]"), "_").take(180).ifBlank { "file" }

    /** 外部文件（相册、下载、云盘）先复制到 Proma 的导入目录，返回真实路径 */
    fun importToLocal(ctx: Context, uri: Uri): String {
        documentUriToPath(uri)?.let { p -> if (File(p).canRead()) return p }
        val dir = File(Paths.promaHome(ctx), "android-imports/${UUID.randomUUID().toString().take(8)}")
        dir.mkdirs()
        val out = File(dir, displayName(ctx, uri))
        ctx.contentResolver.openInputStream(uri)?.use { input -> out.outputStream().use { input.copyTo(it) } }
            ?: throw IllegalStateException("无法读取所选文件")
        return out.absolutePath
    }
}
