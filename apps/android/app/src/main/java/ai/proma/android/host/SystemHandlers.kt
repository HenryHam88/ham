package ai.proma.android.host

import android.app.AlertDialog
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.net.ConnectivityManager
import android.net.Uri
import android.os.Build
import android.os.PowerManager
import android.os.StatFs
import android.provider.Settings
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import android.webkit.MimeTypeMap
import android.widget.CheckBox
import android.widget.LinearLayout
import androidx.browser.customtabs.CustomTabsIntent
import androidx.core.content.FileProvider
import ai.proma.android.BuildConfig
import ai.proma.android.core.Paths
import ai.proma.android.system.Notifications
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/** 注册通用宿主能力：应用信息、外链、剪贴板、对话框、文件选择、Keystore、代理、图片、设备状态 */
object SystemHandlers {
    fun register(ctx: Context) {
        val app = ctx.applicationContext
        val rpc = HostRpcServer

        rpc.register("app.info") {
            mapOf(
                "version" to BuildConfig.VERSION_NAME, "promaVersion" to BuildConfig.PROMA_VERSION,
                "sdk" to Build.VERSION.SDK_INT, "release" to Build.VERSION.RELEASE,
                "device" to "${Build.MANUFACTURER} ${Build.MODEL}", "abi" to Build.SUPPORTED_ABIS.firstOrNull(),
                "dataDir" to Paths.FIXED_DATA_DIR, "locale" to java.util.Locale.getDefault().toLanguageTag(),
                "methods" to rpc.methods().toList(),
            )
        }
        rpc.register("app.ping") { "pong" }

        // ---------- shell ----------
        rpc.register("shell.openExternal") { p ->
            val url = p.getString("url")
            withContext(Dispatchers.Main) { openExternal(app, url) }
            true
        }
        rpc.register("shell.openPath") { p ->
            val path = p.getString("path")
            val f = File(path)
            if (!f.exists()) return@register "文件不存在：$path"
            withContext(Dispatchers.Main) {
                try {
                    if (f.isDirectory) {
                        // 目录：在系统文件管理器中通过本应用的 DocumentsProvider 打开
                        val uri = android.provider.DocumentsContract.buildDocumentUri(ai.proma.android.system.PromaDocumentsProvider.AUTHORITY, f.absolutePath)
                        val i = Intent(Intent.ACTION_VIEW).setDataAndType(uri, android.provider.DocumentsContract.Document.MIME_TYPE_DIR)
                            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_GRANT_READ_URI_PERMISSION)
                        app.startActivity(i)
                    } else {
                        val uri = FileProvider.getUriForFile(app, "${app.packageName}.files", f)
                        val i = Intent(Intent.ACTION_VIEW).setDataAndType(uri, mimeOf(f.name))
                            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_GRANT_READ_URI_PERMISSION)
                        i.clipData = android.content.ClipData.newRawUri(f.name, uri)
                        app.startActivity(Intent.createChooser(i, f.name).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
                    }
                    ""
                } catch (e: Exception) { "没有可以打开此文件的应用：${e.message}" }
            }
        }
        // 把文件保存到手机「下载/Proma」（MediaStore.Downloads；minSdk 29 起写入本应用新建的下载项无需权限）
        rpc.register("file.saveToDownloads") { p -> saveToDownloads(app, p) }
        rpc.register("shell.share") { p ->
            withContext(Dispatchers.Main) {
                val i = Intent(Intent.ACTION_SEND)
                val path = p.optString("path")
                if (path.isNotEmpty()) {
                    val uri = FileProvider.getUriForFile(app, "${app.packageName}.files", File(path))
                    i.type = mimeOf(path); i.putExtra(Intent.EXTRA_STREAM, uri); i.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                    i.clipData = android.content.ClipData.newRawUri(File(path).name, uri)
                } else { i.type = "text/plain"; i.putExtra(Intent.EXTRA_TEXT, p.optString("text")) }
                app.startActivity(Intent.createChooser(i, p.optString("title", "分享")).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
            }
            true
        }

        // ---------- clipboard ----------
        val cm = { app.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager }
        rpc.register("clipboard.writeText") { p ->
            withContext(Dispatchers.Main) { cm().setPrimaryClip(ClipData.newPlainText("Proma", p.optString("text"))) }; true
        }
        rpc.register("clipboard.readText") {
            withContext(Dispatchers.Main) { cm().primaryClip?.takeIf { it.itemCount > 0 }?.getItemAt(0)?.coerceToText(app)?.toString() ?: "" }
        }
        rpc.register("clipboard.writeImage") { p ->
            val bytes = Base64.decode(p.getString("pngBase64"), Base64.DEFAULT)
            val f = File(app.cacheDir, "clipboard/clip-${System.currentTimeMillis()}.png").apply { parentFile?.mkdirs(); writeBytes(bytes) }
            val uri = FileProvider.getUriForFile(app, "${app.packageName}.files", f)
            withContext(Dispatchers.Main) { cm().setPrimaryClip(ClipData.newUri(app.contentResolver, "image", uri)) }
            true
        }
        rpc.register("clipboard.readImage") {
            withContext(Dispatchers.Main) {
                val clip = cm().primaryClip ?: return@withContext null
                if (clip.itemCount == 0) return@withContext null
                val uri = clip.getItemAt(0).uri ?: return@withContext null
                app.contentResolver.openInputStream(uri)?.use { Base64.encodeToString(it.readBytes(), Base64.NO_WRAP) }
            }
        }

        // ---------- dialogs ----------
        rpc.register("dialog.open") { p -> openDialog(app, p) }
        rpc.register("dialog.save") { p -> saveDialog(app, p) }
        rpc.register("saf.copyToUri") { p ->
            val uri = Uri.parse(p.getString("uri"))
            File(p.getString("path")).inputStream().use { input ->
                app.contentResolver.openOutputStream(uri, "wt")?.use { input.copyTo(it) } ?: throw IllegalStateException("无法写入目标位置")
            }
            true
        }
        rpc.register("dialog.message") { p -> messageBox(p) }
        rpc.register("storage.allFilesAccess") { StorageAccess.hasAllFilesAccess(app) }
        rpc.register("storage.requestAllFilesAccess") { StorageAccess.ensureAllFilesAccess(app) }

        // ---------- permissions ----------
        rpc.register("permission.request") { p ->
            val names = p.optJSONArray("permissions")?.let { a -> Array(a.length()) { a.getString(it) } } ?: arrayOf(p.getString("permission"))
            ActivityBridge.requestPermissions(names)
        }

        // ---------- notifications ----------
        rpc.register("notification.show") { p -> Notifications.show(app, p); true }
        rpc.register("notification.cancel") { p -> Notifications.cancel(app, p.optString("tag"), p.optInt("id")); true }

        // ---------- Keystore（safeStorage） ----------
        rpc.register("keystore.isAvailable") { true }
        rpc.register("keystore.encrypt") { p -> Keystore.encrypt(p.getString("plain").toByteArray(Charsets.UTF_8)) }
        rpc.register("keystore.decrypt") { p -> String(Keystore.decrypt(p.getString("data")), Charsets.UTF_8) }

        // ---------- 代理 ----------
        rpc.register("proxy.get") {
            val c = app.getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager
            val proxy = c.defaultProxy
            val net = c.activeNetwork
            val caps = net?.let { c.getNetworkCapabilities(it) }
            mapOf(
                "host" to proxy?.host, "port" to proxy?.port, "exclusionList" to proxy?.exclusionList?.toList(),
                "pacUrl" to proxy?.pacFileUrl?.toString()?.takeIf { it != "" && it != "null" },
                "online" to (caps?.hasCapability(android.net.NetworkCapabilities.NET_CAPABILITY_VALIDATED) == true),
                "metered" to c.isActiveNetworkMetered,
            )
        }

        // ---------- 图片（替代 sharp） ----------
        rpc.register("image.metadata") { p ->
            val o = BitmapFactory.Options().apply { inJustDecodeBounds = true }
            BitmapFactory.decodeFile(p.getString("path"), o)
            if (o.outWidth <= 0) throw IllegalArgumentException("无法识别的图片")
            mapOf("width" to o.outWidth, "height" to o.outHeight, "format" to (o.outMimeType ?: "").substringAfter('/'))
        }
        rpc.register("image.resize") { p -> resizeImage(p) }

        // ---------- 设备状态 ----------
        rpc.register("device.status") {
            val pm = app.getSystemService(Context.POWER_SERVICE) as PowerManager
            val st = StatFs(app.dataDir.absolutePath)
            mapOf(
                "ignoringBatteryOptimizations" to pm.isIgnoringBatteryOptimizations(app.packageName),
                "deviceIdle" to pm.isDeviceIdleMode, "powerSave" to pm.isPowerSaveMode,
                "storageFree" to st.availableBytes, "storageTotal" to st.totalBytes,
                "notificationsEnabled" to androidx.core.app.NotificationManagerCompat.from(app).areNotificationsEnabled(),
                "allFilesAccess" to StorageAccess.hasAllFilesAccess(app),
            )
        }
        rpc.register("device.requestIgnoreBatteryOptimizations") {
            @Suppress("BatteryLife")
            val i = Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:${app.packageName}"))
            ActivityBridge.startForResult(i)
            (app.getSystemService(Context.POWER_SERVICE) as PowerManager).isIgnoringBatteryOptimizations(app.packageName)
        }
        rpc.register("device.openAppSettings") {
            withContext(Dispatchers.Main) {
                app.startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:${app.packageName}")).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
            }; true
        }
    }

    private suspend fun saveToDownloads(ctx: Context, p: JSONObject): Map<String, Any?> = withContext(Dispatchers.IO) {
        val src = File(p.getString("path"))
        if (!src.isFile) throw IllegalStateException("文件不存在：${src.name}")
        val name = DocMime.safeFileName(p.optString("name").ifBlank { src.name })
        val values = android.content.ContentValues().apply {
            put(android.provider.MediaStore.Downloads.DISPLAY_NAME, name)
            put(android.provider.MediaStore.Downloads.MIME_TYPE, mimeOf(name))
            put(android.provider.MediaStore.Downloads.RELATIVE_PATH, android.os.Environment.DIRECTORY_DOWNLOADS + "/Proma")
            put(android.provider.MediaStore.Downloads.IS_PENDING, 1)
        }
        val resolver = ctx.contentResolver
        val uri = resolver.insert(android.provider.MediaStore.Downloads.EXTERNAL_CONTENT_URI, values)
            ?: throw IllegalStateException("无法写入「下载」目录（系统媒体库不可用）")
        try {
            resolver.openOutputStream(uri)?.use { out -> src.inputStream().use { it.copyTo(out) } } ?: throw IllegalStateException("无法写入「下载」目录")
            resolver.update(uri, android.content.ContentValues().apply { put(android.provider.MediaStore.Downloads.IS_PENDING, 0) }, null, null)
        } catch (e: Exception) {
            resolver.delete(uri, null, null); throw e
        }
        // 系统遇到重名会自动改成「name (1).ext」，读回实际显示名
        val finalName = resolver.query(uri, arrayOf(android.provider.MediaStore.Downloads.DISPLAY_NAME), null, null, null)?.use { c -> if (c.moveToFirst()) c.getString(0) else null } ?: name
        mapOf("uri" to uri.toString(), "name" to finalName, "location" to "下载/Proma")
    }

    fun mimeOf(name: String): String =
        DocMime.of(name) { MimeTypeMap.getSingleton().getMimeTypeFromExtension(it) }

    fun openExternal(ctx: Context, url: String) {
        val uri = Uri.parse(url)
        val activity = ActivityBridge.current()
        // 桌面专用的系统设置链接（macOS 隐私设置 / Windows 设置）→ 本应用的系统设置页（权限、通知、电池）
        if (uri.scheme == "x-apple.systempreferences" || uri.scheme == "ms-settings") {
            ctx.startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:${ctx.packageName}")).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
            return
        }
        if (uri.scheme == "http" || uri.scheme == "https") {
            val ct = CustomTabsIntent.Builder().setShowTitle(true).build()
            if (activity != null) { ct.launchUrl(activity, uri); return }
            ct.intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK); ct.launchUrl(ctx, uri); return
        }
        val i = Intent(Intent.ACTION_VIEW, uri).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        if (uri.scheme == "file") {
            val f = File(uri.path ?: "")
            i.setDataAndType(FileProvider.getUriForFile(ctx, "${ctx.packageName}.files", f), mimeOf(f.name)).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        }
        try { ctx.startActivity(i) } catch (e: android.content.ActivityNotFoundException) {
            throw IllegalStateException("没有可以打开此链接的应用：$url")
        }
    }

    private suspend fun openDialog(ctx: Context, p: JSONObject): Map<String, Any?> {
        val props = p.optJSONArray("properties")?.let { a -> (0 until a.length()).map { a.getString(it) } } ?: listOf("openFile")
        val wantsDir = props.contains("openDirectory") && !props.contains("openFile")
        val multi = props.contains("multiSelections")
        if (wantsDir) {
            val intent = Intent(Intent.ACTION_OPEN_DOCUMENT_TREE).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION)
            val (code, data) = ActivityBridge.startForResult(intent)
            val uri = data?.data
            if (!ActivityBridge.isOk(code) || uri == null) return mapOf("canceled" to true, "filePaths" to emptyList<String>())
            val path = StorageAccess.treeUriToPath(ctx, uri) ?: throw IllegalStateException("所选位置不是本机存储目录（云盘目录暂不支持作为工作目录）")
            if (!path.startsWith(Paths.FIXED_DATA_DIR) && !File(path).canRead()) {
                if (!StorageAccess.ensureAllFilesAccess(ctx)) throw IllegalStateException("需要“所有文件访问权限”才能让 Agent 读写手机存储中的目录")
            }
            return mapOf("canceled" to false, "filePaths" to listOf(path))
        }
        val mimes = mimeTypesFromFilters(p.optJSONArray("filters"))
        val intent = Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE)
            .setType(if (mimes.size == 1) mimes[0] else "*/*")
            .putExtra(Intent.EXTRA_ALLOW_MULTIPLE, multi)
        if (mimes.size > 1) intent.putExtra(Intent.EXTRA_MIME_TYPES, mimes.toTypedArray())
        val (code, data) = ActivityBridge.startForResult(intent)
        if (!ActivityBridge.isOk(code) || data == null) return mapOf("canceled" to true, "filePaths" to emptyList<String>())
        val uris = ArrayList<Uri>()
        data.clipData?.let { c -> for (i in 0 until c.itemCount) uris.add(c.getItemAt(i).uri) }
        if (uris.isEmpty()) data.data?.let { uris.add(it) }
        val paths = withContext(Dispatchers.IO) { uris.map { StorageAccess.importToLocal(ctx, it) } }
        return mapOf("canceled" to paths.isEmpty(), "filePaths" to paths)
    }

    private fun mimeTypesFromFilters(filters: JSONArray?): List<String> {
        if (filters == null) return listOf("*/*")
        val out = LinkedHashSet<String>()
        for (i in 0 until filters.length()) {
            val exts = filters.getJSONObject(i).optJSONArray("extensions") ?: continue
            for (j in 0 until exts.length()) {
                val e = exts.getString(j).lowercase()
                if (e == "*") return listOf("*/*")
                out.add(MimeTypeMap.getSingleton().getMimeTypeFromExtension(e) ?: return listOf("*/*"))
            }
        }
        return if (out.isEmpty()) listOf("*/*") else out.toList()
    }

    private suspend fun saveDialog(ctx: Context, p: JSONObject): Map<String, Any?> {
        val defaultPath = p.optString("defaultPath")
        val name = File(defaultPath.ifBlank { "untitled" }).name
        val intent = Intent(Intent.ACTION_CREATE_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE)
            .setType(mimeOf(name)).putExtra(Intent.EXTRA_TITLE, name)
        val (code, data) = ActivityBridge.startForResult(intent)
        val uri = data?.data
        if (!ActivityBridge.isOk(code) || uri == null) return mapOf("canceled" to true)
        // 直接可映射到真实路径（手机存储 + 已授权 / 本应用目录）就返回路径，否则交给内核写临时文件后回写 Uri
        val direct = StorageAccess.documentUriToPath(uri)
        if (direct != null && (direct.startsWith(Paths.FIXED_DATA_DIR) || StorageAccess.hasAllFilesAccess(ctx))) {
            return mapOf("canceled" to false, "filePath" to direct)
        }
        val tmp = File(Paths.promaHome(ctx), "android-exports/${System.currentTimeMillis()}/${StorageAccess.displayName(ctx, uri)}")
        tmp.parentFile?.mkdirs()
        return mapOf("canceled" to false, "filePath" to tmp.absolutePath, "targetUri" to uri.toString())
    }

    private suspend fun messageBox(p: JSONObject): Map<String, Any?> {
        val activity = ActivityBridge.awaitActivity()
        val buttons = p.optJSONArray("buttons")?.let { a -> (0 until a.length()).map { a.getString(it) } }?.takeIf { it.isNotEmpty() } ?: listOf("确定")
        val cancelId = p.optInt("cancelId", if (buttons.size > 1) buttons.size - 1 else 0)
        val d = CompletableDeferred<Map<String, Any?>>()
        withContext(Dispatchers.Main) {
            var checkbox: CheckBox? = null
            val b = AlertDialog.Builder(activity)
                .setTitle(p.optString("title").ifBlank { null })
                .setMessage(listOf(p.optString("message"), p.optString("detail")).filter { it.isNotBlank() }.joinToString("\n\n"))
                .setOnCancelListener { d.complete(mapOf("response" to cancelId, "checkboxChecked" to (checkbox?.isChecked ?: false))) }
            p.optString("checkboxLabel").takeIf { it.isNotBlank() }?.let { label ->
                checkbox = CheckBox(activity).apply { text = label; isChecked = p.optBoolean("checkboxChecked") }
                b.setView(LinearLayout(activity).apply { setPadding(56, 8, 56, 0); addView(checkbox) })
            }
            // AlertDialog 最多三个按钮；更多按钮时用列表
            if (buttons.size <= 3) {
                val pick = { i: Int -> d.complete(mapOf("response" to i, "checkboxChecked" to (checkbox?.isChecked ?: false))) }
                b.setPositiveButton(buttons[0]) { _, _ -> pick(0) }
                if (buttons.size >= 2) b.setNegativeButton(buttons[1]) { _, _ -> pick(1) }
                if (buttons.size >= 3) b.setNeutralButton(buttons[2]) { _, _ -> pick(2) }
            } else {
                b.setItems(buttons.toTypedArray()) { _, i -> d.complete(mapOf("response" to i, "checkboxChecked" to (checkbox?.isChecked ?: false))) }
            }
            b.show()
        }
        return d.await()
    }

    private fun resizeImage(p: JSONObject): Map<String, Any?> {
        val path = p.getString("path")
        val maxEdge = p.optInt("maxEdge", 2048)
        val o = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeFile(path, o)
        if (o.outWidth <= 0) throw IllegalArgumentException("无法识别的图片：$path")
        var sample = 1
        while (o.outWidth / (sample * 2) >= maxEdge || o.outHeight / (sample * 2) >= maxEdge) sample *= 2
        val bmp = BitmapFactory.decodeFile(path, BitmapFactory.Options().apply { inSampleSize = sample }) ?: throw IllegalArgumentException("图片解码失败")
        val scale = minOf(1f, maxEdge.toFloat() / maxOf(bmp.width, bmp.height))
        val out = if (scale < 1f) Bitmap.createScaledBitmap(bmp, (bmp.width * scale).toInt().coerceAtLeast(1), (bmp.height * scale).toInt().coerceAtLeast(1), true) else bmp
        val fmt = p.optString("format", "jpeg")
        val outPath = p.optString("outPath").ifBlank { File.createTempFile("resized", ".$fmt").absolutePath }
        FileOutputStream(outPath).use { fos ->
            out.compress(if (fmt == "png") Bitmap.CompressFormat.PNG else if (fmt == "webp") Bitmap.CompressFormat.WEBP else Bitmap.CompressFormat.JPEG, p.optInt("quality", 85), fos)
        }
        return mapOf("outPath" to outPath, "width" to out.width, "height" to out.height, "originalWidth" to o.outWidth, "originalHeight" to o.outHeight)
    }
}

/** Android Keystore 中的 AES-256-GCM 密钥；替代 Electron safeStorage */
object Keystore {
    private const val ALIAS = "proma-safe-storage"
    private fun key(): SecretKey {
        val ks = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        (ks.getEntry(ALIAS, null) as? KeyStore.SecretKeyEntry)?.let { return it.secretKey }
        val gen = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
        gen.init(KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setKeySize(256).build())
        return gen.generateKey()
    }
    fun encrypt(plain: ByteArray): String {
        val c = Cipher.getInstance("AES/GCM/NoPadding"); c.init(Cipher.ENCRYPT_MODE, key())
        val iv = c.iv; val ct = c.doFinal(plain)
        return Base64.encodeToString(byteArrayOf(1, iv.size.toByte()) + iv + ct, Base64.NO_WRAP)
    }
    fun decrypt(data: String): ByteArray {
        val raw = Base64.decode(data, Base64.DEFAULT)
        require(raw.size > 2 && raw[0] == 1.toByte()) { "密文格式不正确" }
        val ivLen = raw[1].toInt()
        val iv = raw.copyOfRange(2, 2 + ivLen)
        val c = Cipher.getInstance("AES/GCM/NoPadding"); c.init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(128, iv))
        return c.doFinal(raw.copyOfRange(2 + ivLen, raw.size))
    }
}
