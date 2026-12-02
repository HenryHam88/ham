package ai.proma.android.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Assume.assumeTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File
import java.io.FileInputStream
import java.nio.file.Files
import java.nio.file.LinkOption
import java.nio.file.Paths
import java.nio.file.attribute.PosixFilePermission
import java.util.concurrent.atomic.AtomicInteger
import java.util.zip.ZipEntry
import java.util.zip.ZipOutputStream

class ZipExtractorTest {
    @get:Rule val tmp = TemporaryFolder()

    private class JvmPlatform(var free: Long = Long.MAX_VALUE) : ZipExtractor.Platform {
        override fun chmod(path: String, mode: Int) {
            val perms = HashSet<PosixFilePermission>()
            if (mode and 256 != 0) perms.add(PosixFilePermission.OWNER_READ)
            if (mode and 128 != 0) perms.add(PosixFilePermission.OWNER_WRITE)
            if (mode and 64 != 0) perms.add(PosixFilePermission.OWNER_EXECUTE)
            Files.setPosixFilePermissions(Paths.get(path), perms)
        }
        override fun symlink(target: String, path: String) { Files.createSymbolicLink(Paths.get(path), Paths.get(target)) }
        override fun freeBytes(dir: File): Long = free
    }

    private val realZip: File? = listOf(
        "src/x64/assets/bootstrap-x86_64.zip",
        "app/src/x64/assets/bootstrap-x86_64.zip",
    ).map { File(it) }.firstOrNull { it.exists() }

    private fun execBit(f: File) = Files.getPosixFilePermissions(f.toPath(), LinkOption.NOFOLLOW_LINKS).contains(PosixFilePermission.OWNER_EXECUTE)

    @Test fun realBootstrapExtractsWithSymlinksAndExecBits() {
        assumeTrue("需要真实 bootstrap-x86_64.zip", realZip != null)
        val zip = realZip!!
        val target = File(tmp.root, "data/usr")
        val r = ZipExtractor(JvmPlatform()).extract({ FileInputStream(zip) }, zip.length(), target, "v1", File(tmp.root, "cache"))
        assertTrue(r.files > 2000)
        assertTrue(r.symlinks > 100)
        assertEquals(0, r.skipped)
        assertEquals("v1", File(target, ".proma-version").readText())
        // 符号链接：bunzip2 → bzip2（相对链接），coreutils 多调用
        val bunzip2 = File(target, "bin/bunzip2").toPath()
        assertTrue(Files.isSymbolicLink(bunzip2))
        assertEquals("bzip2", Files.readSymbolicLink(bunzip2).toString())
        assertTrue(Files.isSymbolicLink(File(target, "bin/basename").toPath()))
        // 可执行位
        assertTrue(execBit(File(target, "bin/bash")))
        assertTrue(execBit(File(target, "libexec/sftp-server")))
        val someDoc = target.walkTopDown().first { it.isFile && it.name.endsWith(".txt") && !it.path.contains("/bin/") }
        assertFalse(execBit(someDoc))
        // 无残留
        assertFalse(File(tmp.root, "data/usr.staging").exists())
        assertFalse(File(target, ".journal").exists())
        assertTrue(File(tmp.root, "cache").listFiles()!!.isEmpty())
    }

    @Test fun realBootstrapResumesAfterInterruption() {
        assumeTrue(realZip != null)
        val zip = realZip!!
        val target = File(tmp.root, "data/usr")
        val count = AtomicInteger()
        try {
            ZipExtractor(JvmPlatform(), threads = 3).extract({ FileInputStream(zip) }, zip.length(), target, "v1", File(tmp.root, "cache"),
                progress = { _, _, _ -> count.incrementAndGet() }, cancelled = { count.get() > 1200 })
            fail("应当中断")
        } catch (e: ZipExtractor.ExtractException) { /* 预期 */ }
        assertFalse(target.exists())
        assertTrue(File(tmp.root, "data/usr.staging/.journal").exists())
        val r = ZipExtractor(JvmPlatform()).extract({ FileInputStream(zip) }, zip.length(), target, "v1", File(tmp.root, "cache"))
        assertTrue("续传应跳过已完成文件，实际跳过 ${r.skipped}", r.skipped >= 1000)
        assertTrue(execBit(File(target, "bin/bash")))
        assertTrue(Files.isSymbolicLink(File(target, "bin/bunzip2").toPath()))
        // 与一次性解压结果一致
        val ref = File(tmp.root, "ref/usr")
        ZipExtractor(JvmPlatform()).extract({ FileInputStream(zip) }, zip.length(), ref, "v1", File(tmp.root, "cache2"))
        assertEquals(tree(ref), tree(target))
    }

    private fun tree(root: File): Map<String, Long> = root.walkTopDown().filter { Files.isRegularFile(it.toPath(), LinkOption.NOFOLLOW_LINKS) }
        .associate { it.relativeTo(root).path to it.length() }

    private fun makeZip(entries: Map<String, ByteArray>, symlinks: String? = null): File {
        val f = File(tmp.root, "t${System.nanoTime()}.zip")
        ZipOutputStream(f.outputStream()).use { z ->
            for ((n, b) in entries) { z.putNextEntry(ZipEntry(n)); z.write(b); z.closeEntry() }
            if (symlinks != null) { z.putNextEntry(ZipEntry("SYMLINKS.txt")); z.write(symlinks.toByteArray()); z.closeEntry() }
        }
        return f
    }

    @Test fun versionChangeDiscardsStaleStagingAndSwapsAtomically() {
        val z1 = makeZip(mapOf("a.txt" to "one".toByteArray()))
        val target = File(tmp.root, "core")
        ZipExtractor(JvmPlatform()).extract({ z1.inputStream() }, z1.length(), target, "v1", File(tmp.root, "c"))
        assertEquals("one", File(target, "a.txt").readText())
        // 残留的旧版本 staging 不应混入
        val staging = File(tmp.root, "core.staging"); staging.mkdirs()
        File(staging, ".proma-staging").writeText("v0"); File(staging, "junk").writeText("x")
        val z2 = makeZip(mapOf("a.txt" to "two".toByteArray(), "bin/run.sh" to "#!/bin/sh\necho".toByteArray()))
        ZipExtractor(JvmPlatform()).extract({ z2.inputStream() }, z2.length(), target, "v2", File(tmp.root, "c"))
        assertEquals("two", File(target, "a.txt").readText())
        assertFalse(File(target, "junk").exists())
        assertTrue(execBit(File(target, "bin/run.sh")))
        assertEquals("v2", File(target, ".proma-version").readText())
    }

    @Test fun lowSpaceFailsEarlyWithClearMessage() {
        val z = makeZip(mapOf("big.bin" to ByteArray(1024)))
        try {
            ZipExtractor(JvmPlatform(free = 1024)).extract({ z.inputStream() }, z.length(), File(tmp.root, "x"), "v1", File(tmp.root, "c"))
            fail("应因空间不足失败")
        } catch (e: ZipExtractor.ExtractException) {
            assertTrue(e.message!!.contains("存储空间不足"))
        }
        assertFalse(File(tmp.root, "x").exists())
    }

    @Test fun rejectsPathTraversal() {
        val z = makeZip(mapOf("../evil" to "x".toByteArray()))
        try {
            ZipExtractor(JvmPlatform()).extract({ z.inputStream() }, z.length(), File(tmp.root, "y"), "v1", File(tmp.root, "c"))
            fail()
        } catch (e: ZipExtractor.ExtractException) { assertTrue(e.message!!.contains("非法路径")) }
        assertFalse(File(tmp.root, "evil").exists())
    }

    @Test fun symlinkFileDoesNotCloseStream() {
        // 回归：旧实现读取 SYMLINKS.txt 时用 readLines() 关闭了 ZipInputStream → "Stream closed"
        val z = makeZip(linkedMapOf("usr/bin/tool" to "#!/bin/sh".toByteArray()), symlinks = "tool←usr/bin/alias\n")
        // 让 SYMLINKS.txt 出现在中间：再追加一个文件
        val z2 = File(tmp.root, "mid.zip")
        ZipOutputStream(z2.outputStream()).use { o ->
            o.putNextEntry(ZipEntry("usr/bin/tool")); o.write("#!/bin/sh".toByteArray()); o.closeEntry()
            o.putNextEntry(ZipEntry("SYMLINKS.txt")); o.write("tool←usr/bin/alias\n".toByteArray()); o.closeEntry()
            o.putNextEntry(ZipEntry("usr/share/after.txt")); o.write("after".toByteArray()); o.closeEntry()
        }
        val target = File(tmp.root, "d/usr")
        ZipExtractor(JvmPlatform()).extract({ z2.inputStream() }, z2.length(), target, "v1", File(tmp.root, "c"))
        assertEquals("after", File(target, "share/after.txt").readText())
        assertEquals("tool", Files.readSymbolicLink(File(target, "bin/alias").toPath()).toString())
        assertTrue(z.exists())
    }
}
