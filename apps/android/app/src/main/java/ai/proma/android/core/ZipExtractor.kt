package ai.proma.android.core

import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.io.InputStream
import java.util.concurrent.Executors
import java.util.concurrent.Future
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicLong
import java.util.zip.ZipEntry
import java.util.zip.ZipFile

/**
 * 纯 JVM 的运行时解压器（不依赖 Android，便于宿主机 JUnit 用真实 bootstrap zip 测试）。
 *
 * 特性：
 *  - 先把 APK 资产原样拷成本地 zip（大块顺序拷贝，已拷贝且大小一致则复用），再用 ZipFile 随机访问，
 *    按条目分给 N 个线程并行解压（每线程独立 ZipFile 句柄）。
 *  - **可续传**：staging/.proma-staging 记录目标版本；staging/.journal 逐条追加已完成条目（批量 flush，不逐文件 fsync）。
 *    进程被杀/崩溃后再次运行，跳过日志中且大小一致的文件，只解压剩余部分。版本变化则清空重来。
 *  - Termux 格式：SYMLINKS.txt（`目标←链接路径`）在全部文件解压后建立符号链接。
 *  - 可执行位：ELF/shebang 魔数或 bin/libexec/.so 路径 → 0700，其余 0600。
 *  - 原子切换：target → target.old，staging 根 → target，失败可回滚；旧目录后台删除。
 *  - 空间检查：按 (剩余未解压字节 + 本地 zip) 与可用空间比较，提前给出明确错误。
 */
class ZipExtractor(
    private val platform: Platform,
    private val threads: Int = Runtime.getRuntime().availableProcessors().coerceIn(1, 4),
) {
    interface Platform {
        fun chmod(path: String, mode: Int)
        fun symlink(target: String, path: String)
        fun freeBytes(dir: File): Long
    }

    class ExtractException(message: String, cause: Throwable? = null) : Exception(message, cause)

    /** 进度：已完成字节 / 总字节，当前文件名 */
    fun interface Progress { fun onProgress(done: Long, total: Long, current: String) }

    data class Result(val files: Int, val skipped: Int, val symlinks: Int)

    fun extract(
        openAsset: () -> InputStream,
        assetLength: Long,
        target: File,
        version: String,
        workDir: File,
        progress: Progress = Progress { _, _, _ -> },
        cancelled: () -> Boolean = { false },
    ): Result {
        val parent = target.absoluteFile.parentFile ?: throw ExtractException("目标目录无父目录")
        parent.mkdirs(); workDir.mkdirs()
        val staging = File(parent, target.name + ".staging")
        val stamp = File(staging, ".proma-staging")
        if (!stamp.exists() || stamp.readText().trim() != version) {
            staging.deleteRecursively()
            staging.mkdirs()
            stamp.writeText(version)
        }

        // 1) 本地 zip 副本（可复用）
        val localZip = File(workDir, target.name + "-$version.zip")
        if (!localZip.exists() || (assetLength > 0 && localZip.length() != assetLength)) {
            ensureSpace(workDir, if (assetLength > 0) assetLength + MARGIN else MARGIN)
            val tmp = File(workDir, localZip.name + ".part")
            openAsset().use { input -> FileOutputStream(tmp).use { out -> input.copyTo(out, 1 shl 20) } }
            if (!tmp.renameTo(localZip)) throw ExtractException("无法写入临时压缩包")
        }
        // 清理旧版本残留的本地 zip
        workDir.listFiles()?.filter { it.name.startsWith(target.name + "-") && it.name.endsWith(".zip") && it != localZip }?.forEach { it.delete() }

        // 2) 读取续传日志
        val journal = File(staging, ".journal")
        val done = HashSet<String>()
        if (journal.exists()) journal.forEachLine { if (it.isNotBlank()) done.add(it) }

        val entries: List<ZipEntry>
        var symlinkText = ""
        ZipFile(localZip).use { zf ->
            entries = zf.entries().toList()
            zf.getEntry("SYMLINKS.txt")?.let { e -> symlinkText = zf.getInputStream(e).use { String(it.readBytes(), Charsets.UTF_8) } }
        }
        for (e in entries) {
            val n = e.name
            if (n.startsWith("/") || n.split('/').any { it == ".." }) throw ExtractException("压缩包含非法路径：$n")
        }
        val files = entries.filter { !it.isDirectory && it.name != "SYMLINKS.txt" }
        val todo = files.filter { e ->
            if (e.name !in done) return@filter true
            val f = File(staging, e.name)
            !(f.isFile && (e.size < 0 || f.length() == e.size))
        }
        val total = files.sumOf { maxOf(it.size, 0L) }
        val remaining = todo.sumOf { maxOf(it.size, 0L) }
        ensureSpace(staging, remaining + MARGIN)
        val doneBytes = AtomicLong(total - remaining)
        entries.filter { it.isDirectory }.forEach { File(staging, it.name).mkdirs() }

        // 3) 并行解压
        val failed = AtomicBoolean(false)
        val jw = java.io.BufferedWriter(java.io.FileWriter(journal, true), 1 shl 16)
        val jLock = Any()
        var journaled = 0
        val pool = Executors.newFixedThreadPool(threads)
        try {
            val chunks = todo.withIndex().groupBy { it.index % threads }.values.map { list -> list.map { it.value } }
            val futures: List<Future<*>> = chunks.map { chunk ->
                pool.submit {
                    ZipFile(localZip).use { zf ->
                        val buf = ByteArray(1 shl 18)
                        for (e in chunk) {
                            if (failed.get()) return@submit
                            if (cancelled()) { failed.set(true); throw InterruptedException("已取消") }
                            val out = File(staging, e.name)
                            out.parentFile?.mkdirs()
                            var head = ByteArray(0)
                            zf.getInputStream(e).use { input ->
                                FileOutputStream(out).use { fos ->
                                    while (true) {
                                        val n = input.read(buf)
                                        if (n < 0) break
                                        if (head.isEmpty()) head = buf.copyOf(minOf(n, 4))
                                        fos.write(buf, 0, n)
                                    }
                                }
                            }
                            platform.chmod(out.path, if (isExecutable(e.name, head)) 448 else 384)
                            synchronized(jLock) { jw.write(e.name); jw.write("\n"); if (++journaled % 200 == 0) jw.flush() }
                            val d = doneBytes.addAndGet(maxOf(e.size, 0L))
                            progress.onProgress(d, total, e.name.substringAfterLast('/'))
                        }
                    }
                }
            }
            var error: Throwable? = null
            for (f in futures) {
                try { f.get() } catch (ex: java.util.concurrent.ExecutionException) { failed.set(true); if (error == null) error = ex.cause ?: ex }
            }
            if (error != null) {
                if (error is InterruptedException) throw ExtractException("解压已中断（可续传）", error)
                throw ExtractException("解压失败：${error.message}", error)
            }
        } finally {
            pool.shutdownNow()
            synchronized(jLock) { try { jw.flush(); jw.close() } catch (_: IOException) {} }
        }

        // 4) 符号链接（相对 target：bootstrap 的路径以 usr/ 开头且目标就是 usr 时去掉一层）
        val stripUsr = target.name == "usr" && File(staging, "usr").isDirectory
        val root = if (stripUsr) File(staging, "usr") else staging
        var links = 0
        for (line in symlinkText.lineSequence()) {
            val parts = line.split("←")
            if (parts.size != 2) continue
            val rel = if (stripUsr && parts[1].startsWith("usr/")) parts[1].removePrefix("usr/") else parts[1]
            if (rel.split('/').any { it == ".." }) throw ExtractException("符号链接路径非法：$rel")
            val f = File(root, rel)
            f.parentFile?.mkdirs()
            f.delete()
            platform.symlink(parts[0], f.path)
            links++
        }
        File(root, ".proma-version").writeText(version)

        // 5) 原子切换
        val old = File(parent, target.name + ".old")
        old.deleteRecursively()
        val hadOld = target.exists()
        if (hadOld && !target.renameTo(old)) throw ExtractException("无法替换旧版本目录 ${target.name}")
        if (!root.renameTo(target)) {
            if (hadOld) old.renameTo(target)
            throw ExtractException("无法启用新版本目录 ${target.name}")
        }
        // 清理：staging（stripUsr 时还剩外壳）、本地 zip、旧目录（后台）
        staging.deleteRecursively()
        File(target, ".proma-staging").delete(); File(target, ".journal").delete()
        localZip.delete()
        if (hadOld) Thread { old.deleteRecursively() }.apply { isDaemon = true }.start()
        return Result(files = files.size, skipped = files.size - todo.size, symlinks = links)
    }

    private fun ensureSpace(dir: File, need: Long) {
        val free = platform.freeBytes(dir)
        if (free in 0 until need) throw ExtractException("存储空间不足：需要约 ${need / MB} MB，可用 ${free / MB} MB。请清理空间后重试。")
    }

    companion object {
        private const val MB = 1024L * 1024
        private const val MARGIN = 32 * MB

        fun isExecutable(name: String, head: ByteArray): Boolean {
            val magic = (head.size >= 2 && head[0] == '#'.code.toByte() && head[1] == '!'.code.toByte()) ||
                (head.size >= 4 && head[0] == 0x7f.toByte() && head[1] == 'E'.code.toByte() && head[2] == 'L'.code.toByte() && head[3] == 'F'.code.toByte())
            return magic || name.startsWith("usr/bin/") || name.startsWith("bin/") || name.startsWith("libexec/") ||
                name.contains("/libexec/") || name.endsWith(".so") || name.contains(".so.") || name.startsWith("lib/apt/") ||
                name.contains("/bin/")
        }
    }
}
