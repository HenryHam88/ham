package ai.proma.android.core

import android.content.Context
import android.os.StatFs
import android.system.Os
import android.util.Log
import ai.proma.android.BuildConfig
import java.io.BufferedInputStream
import java.io.File
import java.io.FileOutputStream
import java.util.zip.ZipInputStream

/**
 * 运行时安装器：把 APK 内的两个压缩包解压到数据目录。
 *  - bootstrap-<arch>.zip → usr/（bash、coreutils、git、ripgrep、Node 24 …，Termux 格式，含 SYMLINKS.txt）
 *  - proma-core.zip       → core/（Proma 主进程打包产物、Agent 运行时、界面静态文件、默认 Skills）
 *
 * 安全升级：先解压到 *.staging，校验通过后原子替换；中途被杀进程下次启动会从头重来，不会留下半套运行时。
 */
class RuntimeInstaller(private val ctx: Context) {
    data class Progress(val stage: String, val percent: Int, val detail: String = "")

    class InstallException(message: String, cause: Throwable? = null) : Exception(message, cause)

    private val prefixAsset = "bootstrap-${BuildConfig.PREFIX_ARCH}.zip"
    private val coreAsset = "proma-core.zip"

    private fun assetVersion(name: String): String =
        ctx.assets.open("$name.version").bufferedReader().use { it.readText().trim() }

    private fun installedVersion(dir: File): String? =
        File(dir, ".proma-version").takeIf { it.exists() }?.readText()?.trim()

    fun needsInstall(): Boolean {
        return installedVersion(Paths.prefix(ctx)) != assetVersion(prefixAsset) ||
            installedVersion(Paths.core(ctx)) != assetVersion(coreAsset)
    }

    fun install(onProgress: (Progress) -> Unit) {
        if (!Paths.isSupportedUser(ctx)) {
            throw InstallException("当前是工作资料或多用户环境（数据目录不是 ${Paths.FIXED_DATA_DIR}），内置运行时无法使用。请在手机主用户下安装 Proma。")
        }
        ensureFreeSpace(450L * 1024 * 1024)
        val prefixVer = assetVersion(prefixAsset)
        if (installedVersion(Paths.prefix(ctx)) != prefixVer) {
            extractTermuxZip(prefixAsset, Paths.prefix(ctx), prefixVer, "正在安装命令行工具与 Node.js", 0, 70, onProgress)
        }
        val coreVer = assetVersion(coreAsset)
        if (installedVersion(Paths.core(ctx)) != coreVer) {
            extractTermuxZip(coreAsset, Paths.core(ctx), coreVer, "正在安装 Proma 内核", 70, 98, onProgress)
        }
        finishLayout()
        onProgress(Progress("完成", 100))
    }

    private fun ensureFreeSpace(bytes: Long) {
        val stat = StatFs(ctx.dataDir.absolutePath)
        if (stat.availableBytes < bytes) {
            throw InstallException("存储空间不足：需要约 ${bytes / 1024 / 1024} MB，可用 ${stat.availableBytes / 1024 / 1024} MB。请清理空间后重试。")
        }
    }

    /**
     * 每次启动刷新指向 nativeLibraryDir 的链接（应用升级后该目录路径会变化）：
     *  usr/bin/node → libnode.so；core/node_modules/node-pty/build/Release/pty.node → libnodepty.so
     */
    fun linkNativeBinaries() {
        val lib = ctx.applicationInfo.nativeLibraryDir
        fun link(target: String, path: File) {
            path.parentFile?.mkdirs()
            try { Os.readlink(path.absolutePath).let { if (it == target) return } } catch (_: Exception) {}
            path.delete()
            try { Os.symlink(target, path.absolutePath) } catch (e: Exception) { Log.w(TAG, "链接 $path 失败: ${e.message}") }
        }
        link("$lib/libnode.so", File(Paths.prefix(ctx), "bin/node"))
        link("$lib/libnodepty.so", File(Paths.core(ctx), "node_modules/node-pty/build/Release/pty.node"))
    }

    /** 首次运行建立 HOME、tmp 等目录与默认 shell 配置 */
    private fun finishLayout() {
        val home = Paths.home(ctx)
        home.mkdirs()
        Paths.tmp(ctx).mkdirs()
        Paths.logs(ctx).mkdirs()
        File(home, "projects").mkdirs()
        val profile = File(home, ".bashrc")
        if (!profile.exists()) {
            profile.writeText(
                """
                # Proma 安卓版默认 shell 配置
                export PS1='\[\e[32m\]\w\[\e[0m\] \$ '
                alias ll='ls -la'
                """.trimIndent() + "\n"
            )
        }
    }

    private fun extractTermuxZip(
        asset: String, target: File, version: String, label: String,
        from: Int, to: Int, onProgress: (Progress) -> Unit,
    ) {
        val staging = File(target.parentFile, target.name + ".staging")
        staging.deleteRecursively()
        staging.mkdirs()
        val totalBytes = try { ctx.assets.openFd(asset).use { it.length } } catch (_: Exception) { -1L }
        var readBytes = 0L
        var lastPct = -1
        val symlinks = ArrayList<Pair<String, String>>()
        try {
            val counting = object : java.io.FilterInputStream(BufferedInputStream(ctx.assets.open(asset), 1 shl 16)) {
                override fun read(b: ByteArray, off: Int, len: Int): Int {
                    val n = super.read(b, off, len)
                    if (n > 0) readBytes += n
                    return n
                }
            }
            ZipInputStream(counting).use { zip ->
                val buf = ByteArray(1 shl 16)
                while (true) {
                    val e = zip.nextEntry ?: break
                    val name = e.name
                    if (name.contains("..")) throw InstallException("压缩包含非法路径：$name")
                    if (name == "SYMLINKS.txt") {
                        zip.bufferedReader().readLines().forEach { line ->
                            val parts = line.split("←")
                            if (parts.size == 2) symlinks.add(parts[0] to parts[1])
                        }
                        continue
                    }
                    val out = File(staging, name)
                    if (e.isDirectory) { out.mkdirs(); continue }
                    out.parentFile?.mkdirs()
                    var magicExec = false
                    var first = true
                    FileOutputStream(out).use { fos ->
                        while (true) {
                            val n = zip.read(buf)
                            if (n < 0) break
                            if (first && n >= 2) {
                                first = false
                                magicExec = (buf[0] == '#'.code.toByte() && buf[1] == '!'.code.toByte()) ||
                                    (n >= 4 && buf[0] == 0x7f.toByte() && buf[1] == 'E'.code.toByte() && buf[2] == 'L'.code.toByte() && buf[3] == 'F'.code.toByte())
                            }
                            fos.write(buf, 0, n)
                        }
                    }
                    // Termux bootstrap 惯例：bin/、libexec/、lib/apt 等目录下的文件需要可执行权限
                    val executable = magicExec || name.startsWith("usr/bin/") || name.startsWith("bin/") || name.contains("/libexec") ||
                        name.startsWith("libexec/") || name.endsWith(".so") || name.contains(".so.") ||
                        name.startsWith("lib/apt/") || name.contains("/bin/")
                    Os.chmod(out.absolutePath, if (executable) 448 /*0700*/ else 384 /*0600*/)
                    if (totalBytes > 0) {
                        val pct = from + ((to - from) * readBytes / totalBytes).toInt()
                        if (pct != lastPct) { lastPct = pct; onProgress(Progress(label, pct, name.substringAfterLast('/'))) }
                    }
                }
            }
            // bootstrap 的路径以 usr/ 开头，目标就是 usr 本身时去掉一层
            val root = if (File(staging, "usr").isDirectory && target.name == "usr") File(staging, "usr") else staging
            for ((linkTarget, linkPath) in symlinks) {
                val rel = if (target.name == "usr" && linkPath.startsWith("usr/")) linkPath.removePrefix("usr/") else linkPath
                val f = File(root, rel)
                f.parentFile?.mkdirs()
                f.delete()
                Os.symlink(linkTarget, f.absolutePath)
            }
            File(root, ".proma-version").writeText(version)
            val old = File(target.parentFile, target.name + ".old")
            old.deleteRecursively()
            if (target.exists() && !target.renameTo(old)) throw InstallException("无法替换旧版本目录 ${target.name}")
            if (!root.renameTo(target)) throw InstallException("无法启用新版本目录 ${target.name}")
            staging.deleteRecursively()
            Thread { old.deleteRecursively() }.start()
            Log.i(TAG, "$asset 安装完成：$target（版本 $version）")
        } catch (e: InstallException) {
            staging.deleteRecursively()
            throw e
        } catch (e: Exception) {
            staging.deleteRecursively()
            throw InstallException("安装 $asset 失败：${e.message}", e)
        }
    }

    companion object { private const val TAG = "PromaInstaller" }
}
