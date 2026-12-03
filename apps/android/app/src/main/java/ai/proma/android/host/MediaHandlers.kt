package ai.proma.android.host

import android.Manifest
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Matrix
import android.media.ExifInterface
import android.net.Uri
import android.os.Environment
import android.provider.MediaStore
import android.webkit.MimeTypeMap
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.content.FileProvider
import ai.proma.android.core.Paths
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.util.UUID

/**
 * 相册 / 拍照 / 保存到相册（Host RPC，供 Chat / Agent 输入栏的 📎 底部弹层使用）。
 *
 *  - media.pickVisual：系统照片选择器（PickMultipleVisualMedia，图片+视频，多选；无需存储权限；
 *    不支持照片选择器的设备由 androidx 自动退回 ACTION_OPEN_DOCUMENT（图片与视频类型））
 *  - media.takePhoto：系统相机拍照（TakePicture → FileProvider 缓存 Uri；需要 CAMERA 权限）
 *  - media.recoverPhoto：拍照期间进程被系统回收时，恢复上次已拍好的照片
 *  - media.saveToGallery：把图片写入 MediaStore（Pictures/Proma）。minSdk 29 起写入本应用新建的媒体不需要权限。
 *
 * 图片统一做 EXIF 方向校正、长边缩到 2048、JPEG 85（GIF 保持原样以保留动画）；视频原样复制。
 * 返回的都是本应用私有目录中的绝对路径，内核按普通附件读取。
 */
object MediaHandlers {
    private const val PREFS = "proma-media"
    private const val KEY_PENDING_PHOTO = "pendingPhoto"
    private const val MAX_EDGE = 2048
    private const val JPEG_QUALITY = 85
    private const val MAX_PICK = 20

    fun register(ctx: Context) {
        val app = ctx.applicationContext
        val rpc = HostRpcServer
        rpc.register("media.pickVisual") { p -> pickVisual(app, p) }
        rpc.register("media.takePhoto") { takePhoto(app) }
        rpc.register("media.recoverPhoto") { recoverPhoto(app) }
        rpc.register("media.saveToGallery") { p -> saveToGallery(app, p) }
    }

    private fun importDir(ctx: Context): File =
        File(Paths.promaHome(ctx), "android-imports/${UUID.randomUUID().toString().take(8)}").apply { mkdirs() }

    private suspend fun pickVisual(ctx: Context, p: JSONObject): Map<String, Any?> {
        val activity = ActivityBridge.awaitActivity()
        val max = p.optInt("max", MAX_PICK).coerceIn(2, MAX_PICK)
        val contract = ActivityResultContracts.PickMultipleVisualMedia(max)
        val intent = contract.createIntent(activity, PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageAndVideo))
        val (code, data) = ActivityBridge.startForResult(intent)
        val uris = contract.parseResult(code, data)
        if (uris.isEmpty()) return mapOf("canceled" to true, "files" to emptyList<Any>())
        val files = withContext(Dispatchers.IO) { uris.map { importMedia(ctx, it) } }
        return mapOf("canceled" to false, "files" to files)
    }

    private suspend fun takePhoto(ctx: Context): Map<String, Any?> {
        val pm = ctx.packageManager
        if (!pm.hasSystemFeature(PackageManager.FEATURE_CAMERA_ANY)) throw IllegalStateException("这台设备没有可用的相机")
        if (!ActivityBridge.requestPermissions(arrayOf(Manifest.permission.CAMERA))) {
            throw IllegalStateException("没有相机权限：请在系统设置 → 应用 → Proma → 权限中允许使用相机后重试")
        }
        val dir = File(ctx.cacheDir, "camera").apply { mkdirs() }
        val file = File(dir, "IMG_${System.currentTimeMillis()}.jpg")
        val uri = FileProvider.getUriForFile(ctx, "${ctx.packageName}.files", file)
        // 拍照时系统可能回收本进程：先记下目标文件，回来后可经 media.recoverPhoto 取回
        ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putString(KEY_PENDING_PHOTO, file.absolutePath).apply()
        val intent = Intent(MediaStore.ACTION_IMAGE_CAPTURE)
            .putExtra(MediaStore.EXTRA_OUTPUT, uri)
            .addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION or Intent.FLAG_GRANT_READ_URI_PERMISSION)
        if (intent.resolveActivity(pm) == null) throw IllegalStateException("没有找到可用的相机应用")
        val (code, _) = try { ActivityBridge.startForResult(intent) } catch (e: Exception) {
            throw IllegalStateException("无法打开相机：${e.message}")
        }
        ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().remove(KEY_PENDING_PHOTO).apply()
        if (!ActivityBridge.isOk(code) || !file.exists() || file.length() == 0L) {
            file.delete()
            return mapOf("canceled" to true, "files" to emptyList<Any>())
        }
        val out = withContext(Dispatchers.IO) { processImage(file, importDir(ctx), file.name, "image/jpeg") }
        file.delete()
        return mapOf("canceled" to false, "files" to listOf(out))
    }

    private suspend fun recoverPhoto(ctx: Context): Map<String, Any?> {
        val prefs = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        val path = prefs.getString(KEY_PENDING_PHOTO, null) ?: return mapOf("files" to emptyList<Any>())
        prefs.edit().remove(KEY_PENDING_PHOTO).apply()
        val f = File(path)
        // 只恢复 1 小时内、确实写入了内容的照片
        if (!f.exists() || f.length() == 0L || System.currentTimeMillis() - f.lastModified() > 3_600_000L) {
            f.delete(); return mapOf("files" to emptyList<Any>())
        }
        val out = withContext(Dispatchers.IO) { processImage(f, importDir(ctx), f.name, "image/jpeg") }
        f.delete()
        return mapOf("files" to listOf(out), "recovered" to true)
    }

    private fun importMedia(ctx: Context, uri: Uri): Map<String, Any?> {
        val name = StorageAccess.displayName(ctx, uri)
        val mime = ctx.contentResolver.getType(uri)
            ?: MimeTypeMap.getSingleton().getMimeTypeFromExtension(name.substringAfterLast('.', "").lowercase())
            ?: "application/octet-stream"
        val dir = importDir(ctx)
        val raw = File(dir, "src-" + name)
        ctx.contentResolver.openInputStream(uri)?.use { input -> raw.outputStream().use { input.copyTo(it) } }
            ?: throw IllegalStateException("无法读取所选媒体：$name")
        if (mime.startsWith("image/") && mime != "image/gif") {
            val out = processImage(raw, dir, name, mime)
            if (out["path"] != raw.absolutePath) raw.delete()
            return out
        }
        val final = File(dir, name)
        raw.renameTo(final)
        return mapOf("path" to final.absolutePath, "filename" to name, "mediaType" to mime, "size" to final.length())
    }

    /** EXIF 方向校正 + 长边 ≤2048 + JPEG 85。解码失败（如 HEIC 在旧系统上）时原样返回。 */
    fun processImage(src: File, dir: File, name: String, mime: String): Map<String, Any?> {
        val keep = mapOf("path" to src.absolutePath, "filename" to name, "mediaType" to mime, "size" to src.length())
        return try {
            val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
            BitmapFactory.decodeFile(src.absolutePath, bounds)
            if (bounds.outWidth <= 0 || bounds.outHeight <= 0) return keep
            var sample = 1
            while (bounds.outWidth / (sample * 2) >= MAX_EDGE || bounds.outHeight / (sample * 2) >= MAX_EDGE) sample *= 2
            val decoded = BitmapFactory.decodeFile(src.absolutePath, BitmapFactory.Options().apply { inSampleSize = sample }) ?: return keep
            val orientation = try { ExifInterface(src.absolutePath).getAttributeInt(ExifInterface.TAG_ORIENTATION, ExifInterface.ORIENTATION_NORMAL) } catch (_: Exception) { ExifInterface.ORIENTATION_NORMAL }
            val m = Matrix()
            when (orientation) {
                ExifInterface.ORIENTATION_ROTATE_90 -> m.postRotate(90f)
                ExifInterface.ORIENTATION_ROTATE_180 -> m.postRotate(180f)
                ExifInterface.ORIENTATION_ROTATE_270 -> m.postRotate(270f)
                ExifInterface.ORIENTATION_FLIP_HORIZONTAL -> m.postScale(-1f, 1f)
                ExifInterface.ORIENTATION_FLIP_VERTICAL -> m.postScale(1f, -1f)
                ExifInterface.ORIENTATION_TRANSPOSE -> { m.postRotate(90f); m.postScale(-1f, 1f) }
                ExifInterface.ORIENTATION_TRANSVERSE -> { m.postRotate(270f); m.postScale(-1f, 1f) }
            }
            val scale = minOf(1f, MAX_EDGE.toFloat() / maxOf(decoded.width, decoded.height))
            if (scale < 1f) m.postScale(scale, scale)
            val bmp = if (m.isIdentity) decoded else Bitmap.createBitmap(decoded, 0, 0, decoded.width, decoded.height, m, true)
            val base = name.substringBeforeLast('.').ifBlank { "image" }
            val out = File(dir, "$base.jpg")
            FileOutputStream(out).use { bmp.compress(Bitmap.CompressFormat.JPEG, JPEG_QUALITY, it) }
            val w = bmp.width; val h = bmp.height
            if (bmp !== decoded) bmp.recycle()
            decoded.recycle()
            mapOf("path" to out.absolutePath, "filename" to out.name, "mediaType" to "image/jpeg", "size" to out.length(),
                "width" to w, "height" to h)
        } catch (_: OutOfMemoryError) { keep } catch (_: Exception) { keep }
    }

    private suspend fun saveToGallery(ctx: Context, p: JSONObject): Map<String, Any?> = withContext(Dispatchers.IO) {
        val src = File(p.getString("path"))
        if (!src.exists()) throw IllegalStateException("图片文件不存在")
        val mime = p.optString("mimeType").ifBlank { "image/png" }
        val ext = MimeTypeMap.getSingleton().getExtensionFromMimeType(mime) ?: "png"
        val name = p.optString("name").ifBlank { "Proma_${System.currentTimeMillis()}.$ext" }
        val values = ContentValues().apply {
            put(MediaStore.Images.Media.DISPLAY_NAME, name)
            put(MediaStore.Images.Media.MIME_TYPE, mime)
            put(MediaStore.Images.Media.RELATIVE_PATH, Environment.DIRECTORY_PICTURES + "/Proma")
            put(MediaStore.Images.Media.IS_PENDING, 1)
        }
        val resolver = ctx.contentResolver
        val uri = resolver.insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, values)
            ?: throw IllegalStateException("无法写入相册（系统媒体库不可用）")
        try {
            resolver.openOutputStream(uri)?.use { out -> src.inputStream().use { it.copyTo(out) } } ?: throw IllegalStateException("无法写入相册")
            resolver.update(uri, ContentValues().apply { put(MediaStore.Images.Media.IS_PENDING, 0) }, null, null)
        } catch (e: Exception) {
            resolver.delete(uri, null, null); throw e
        }
        mapOf("uri" to uri.toString(), "name" to name, "album" to "Pictures/Proma")
    }
}
