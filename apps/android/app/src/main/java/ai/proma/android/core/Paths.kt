package ai.proma.android.core

import android.content.Context
import java.io.File

/**
 * 应用内路径约定。
 *
 * 工具前缀里的程序（来自 Termux 软件包）把前缀路径编译进了二进制：
 * 构建时已把 /data/data/com.termux/files 等长替换为 /data/data/ai.proma.android，
 * 所以前缀必须位于 /data/data/ai.proma.android/usr，HOME 位于 /data/data/ai.proma.android/home。
 */
object Paths {
    const val FIXED_DATA_DIR = "/data/data/ai.proma.android"

    fun dataDir(ctx: Context): File = File(FIXED_DATA_DIR)
    fun prefix(ctx: Context): File = File(dataDir(ctx), "usr")
    fun home(ctx: Context): File = File(dataDir(ctx), "home")
    fun core(ctx: Context): File = File(dataDir(ctx), "core")
    fun tmp(ctx: Context): File = File(prefix(ctx), "tmp")
    fun logs(ctx: Context): File = File(dataDir(ctx), "logs")
    fun promaHome(ctx: Context): File = File(home(ctx), ".proma")

    /**
     * 只有主用户（user 0）下 /data/data/<pkg> 指向本应用的真实数据目录；
     * 工作资料 / 多用户下数据目录是 /data/user/<n>/<pkg>，前缀里写死的路径不可用。
     */
    fun isSupportedUser(ctx: Context): Boolean {
        return try {
            val real = ctx.dataDir.canonicalPath
            val fixed = File(FIXED_DATA_DIR).canonicalPath
            real == fixed
        } catch (_: Exception) {
            false
        }
    }
}
