package ai.proma.android.core

import android.content.Context
import android.os.StatFs
import android.system.Os
import android.util.Log
import ai.proma.android.BuildConfig
import java.io.File

/**
 * 运行时安装器：把 APK 内的两个压缩包解压到数据目录。
 *  - bootstrap-<arch>.zip → usr/（bash、coreutils、git、ripgrep、Node 24 …，Termux 格式，含 SYMLINKS.txt）
 *  - proma-core.zip       → core/（HAM 主进程打包产物、Agent 运行时、界面静态文件、默认 Skills）
 *
 * 安全升级：先解压到 *.staging，完成后原子替换；中途被杀进程下次启动从断点续传（ZipExtractor），不会启用半套运行时。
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
            throw InstallException("当前是工作资料或多用户环境（数据目录不是 ${Paths.FIXED_DATA_DIR}），内置运行时无法使用。请在手机主用户下安装 HAM。")
        }
        ensureFreeSpace(450L * 1024 * 1024)
        val prefixVer = assetVersion(prefixAsset)
        if (installedVersion(Paths.prefix(ctx)) != prefixVer) {
            extractTermuxZip(prefixAsset, Paths.prefix(ctx), prefixVer, UiLang.tr("正在安装命令行工具与 Node.js", "Installing command-line tools and Node.js"), 0, 70, onProgress)
        }
        val coreVer = assetVersion(coreAsset)
        if (installedVersion(Paths.core(ctx)) != coreVer) {
            extractTermuxZip(coreAsset, Paths.core(ctx), coreVer, UiLang.tr("正在安装 HAM 内核", "Installing HAM core"), 70, 98, onProgress)
        }
        finishLayout()
        onProgress(Progress(UiLang.tr("完成", "Done"), 100))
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
                # HAM 安卓版默认 shell 配置
                export PS1='\[\e[32m\]\w\[\e[0m\] \$ '
                alias ll='ls -la'
                """.trimIndent() + "\n"
            )
        }
    }

    private val platform = object : ZipExtractor.Platform {
        override fun chmod(path: String, mode: Int) = Os.chmod(path, mode)
        override fun symlink(target: String, path: String) = Os.symlink(target, path)
        override fun freeBytes(dir: File): Long = try { StatFs((if (dir.exists()) dir else ctx.dataDir).absolutePath).availableBytes } catch (_: Exception) { -1L }
    }

    private fun extractTermuxZip(
        asset: String, target: File, version: String, label: String,
        from: Int, to: Int, onProgress: (Progress) -> Unit,
    ) {
        val length = try { ctx.assets.openFd(asset).use { it.length } } catch (_: Exception) { -1L }
        var lastPct = -1
        val t0 = System.currentTimeMillis()
        try {
            val r = ZipExtractor(platform).extract(
                openAsset = { ctx.assets.open(asset) },
                assetLength = length,
                target = target,
                version = version,
                workDir = File(ctx.cacheDir, "runtime-zips"),
                progress = { done, total, current ->
                    val pct = if (total > 0) from + ((to - from) * done / total).toInt() else from
                    if (pct != lastPct) { lastPct = pct; onProgress(Progress(label, pct, current)) }
                },
            )
            Log.i(TAG, "$asset 安装完成：$target（版本 $version，文件 ${r.files}，续传跳过 ${r.skipped}，链接 ${r.symlinks}，耗时 ${System.currentTimeMillis() - t0} ms）")
        } catch (e: ZipExtractor.ExtractException) {
            // 不清空 staging：下次启动从断点继续
            throw InstallException("安装 $asset 失败：${e.message}", e)
        } catch (e: Exception) {
            throw InstallException("安装 $asset 失败：${e.message}", e)
        }
    }

    companion object { private const val TAG = "PromaInstaller" }
}
