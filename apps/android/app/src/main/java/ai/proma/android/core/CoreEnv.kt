package ai.proma.android.core

import android.content.Context
import android.os.Build
import java.io.File

/** Node 内核与终端共用的进程环境变量（与 Termux 的 shell 环境保持一致） */
object CoreEnv {
    fun build(ctx: Context, extra: Map<String, String> = emptyMap()): MutableMap<String, String> {
        val prefix = Paths.prefix(ctx).absolutePath
        val home = Paths.home(ctx).absolutePath
        val env = LinkedHashMap<String, String>()
        env["HOME"] = home
        env["PREFIX"] = prefix
        env["TMPDIR"] = Paths.tmp(ctx).absolutePath
        env["PATH"] = "$prefix/bin:${Paths.core(ctx).absolutePath}/bin"
        env["PROOT_LOADER"] = "${ctx.applicationInfo.nativeLibraryDir}/libproot-loader.so"
        if (File(ctx.applicationInfo.nativeLibraryDir, "libproot-loader32.so").exists()) env["PROOT_LOADER_32"] = "${ctx.applicationInfo.nativeLibraryDir}/libproot-loader32.so"
        env["PROOT_TMP_DIR"] = "${Paths.tmp(ctx).absolutePath}/proot"
        env["LANG"] = "en_US.UTF-8"
        env["TERM"] = "xterm-256color"
        env["COLORTERM"] = "truecolor"
        env["SHELL"] = "$prefix/bin/bash"
        env["SSL_CERT_FILE"] = "$prefix/etc/tls/cert.pem"
        env["NODE_EXTRA_CA_CERTS"] = "$prefix/etc/tls/cert.pem"
        env["GIT_SSL_CAINFO"] = "$prefix/etc/tls/cert.pem"
        env["CURL_CA_BUNDLE"] = "$prefix/etc/tls/cert.pem"
        env["TERMUX__PREFIX"] = prefix
        env["TERMUX__HOME"] = home
        env["TERMUX_APP__DATA_DIR"] = Paths.FIXED_DATA_DIR
        // termux-exec 2.x 判断“程序是否在应用数据目录下”（决定是否改走 /system/bin/linker64）用的是 LEGACY_DATA_DIR，
        // 默认编译值为 /data/data/com.termux；不设置则所有前缀程序直接 execve → SELinux execute_no_trans 拒绝（EACCES）
        env["TERMUX_APP__LEGACY_DATA_DIR"] = Paths.FIXED_DATA_DIR
        env["TERMUX_VERSION"] = "0.118.3"
        env["ANDROID_DATA"] = "/data"
        env["ANDROID_ROOT"] = "/system"
        env["ANDROID_ART_ROOT"] = System.getenv("ANDROID_ART_ROOT") ?: "/apex/com.android.art"
        env["ANDROID_I18N_ROOT"] = System.getenv("ANDROID_I18N_ROOT") ?: "/apex/com.android.i18n"
        env["ANDROID_TZDATA_ROOT"] = System.getenv("ANDROID_TZDATA_ROOT") ?: "/apex/com.android.tzdata"
        env["BOOTCLASSPATH"] = System.getenv("BOOTCLASSPATH") ?: ""
        env["ANDROID_STORAGE"] = "/storage"
        env["EXTERNAL_STORAGE"] = System.getenv("EXTERNAL_STORAGE") ?: "/sdcard"
        env["TZ"] = java.util.TimeZone.getDefault().id
        // termux-exec（linker 变体）：拦截 execve，把前缀中的程序改为 /system/bin/linker64 <程序> 启动，
        // 满足 Android 10+ 的 W^X 限制（数据目录文件不可直接 exec）；同时修正 #!/usr/bin/env 等 shebang。
        val preload = listOf("$prefix/lib/libtermux-exec-linker-ld-preload.so", "$prefix/lib/libtermux-exec-ld-preload.so").firstOrNull { File(it).exists() }
        if (preload != null) env["LD_PRELOAD"] = preload
        env["TERMUX_EXEC__SYSTEM_LINKER_EXEC__MODE"] = "force"
        env["TERMUX__SE_PROCESS_CONTEXT"] = "u:r:untrusted_app:s0"
        env["PROMA_NATIVE_LIB_DIR"] = ctx.applicationInfo.nativeLibraryDir
        env["PROMA_ANDROID"] = "1"
        env["PROMA_ANDROID_SDK"] = Build.VERSION.SDK_INT.toString()
        env["PROMA_ANDROID_DEVICE"] = "${Build.MANUFACTURER} ${Build.MODEL}"
        // 子进程冷启动超时缩放（见 apps/electron/src/main/lib/timeout-scale.ts）：真机 ×2，模拟器（常为软件模拟）×8
        env["PROMA_TIMEOUT_SCALE"] = if (isEmulator()) "8" else "2"
        env.putAll(extra)
        return env
    }

    fun isEmulator(): Boolean =
        Build.HARDWARE.contains("ranchu") || Build.HARDWARE.contains("goldfish") ||
            Build.FINGERPRINT.startsWith("generic") || Build.PRODUCT.contains("sdk_gphone") || Build.PRODUCT.startsWith("sdk")
}
