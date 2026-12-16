package ai.proma.android.core

import android.content.Context
import android.util.Log
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import java.io.File
import java.io.FileOutputStream
import java.net.InetSocketAddress
import java.net.ServerSocket
import java.net.Socket
import java.security.SecureRandom
import java.util.ArrayDeque
import java.util.concurrent.TimeUnit

/**
 * HAM 内核进程（Node 24 运行 server.cjs）的生命周期管理：
 * 启动、就绪检测（stdout 中的 PROMA_READY 行）、日志落盘、崩溃后指数退避重启。
 */
class NodeCore(private val ctx: Context, private val scope: CoroutineScope) {
    sealed class State {
        data object Idle : State()
        data class Installing(val stage: String, val percent: Int, val detail: String) : State()
        data object Starting : State()
        data class Ready(val port: Int, val token: String, val startedAt: Long) : State()
        data class Restarting(val attempt: Int, val reason: String) : State()
        data class Failed(val message: String, val logTail: String) : State()
    }

    private val _state = MutableStateFlow<State>(State.Idle)
    val state: StateFlow<State> = _state

    @Volatile private var process: Process? = null
    private var supervisor: Job? = null
    private val tail = ArrayDeque<String>()
    private val prefs = ctx.getSharedPreferences("proma-core", Context.MODE_PRIVATE)
    @Volatile private var stopping = false

    val token: String by lazy {
        prefs.getString("token", null) ?: ByteArray(32).also { SecureRandom().nextBytes(it) }
            .joinToString("") { "%02x".format(it) }.also { prefs.edit().putString("token", it).apply() }
    }

    /** 端口持久化：界面来源（origin）固定，localStorage 中的主题等设置不会因端口变化丢失 */
    private fun choosePort(): Int {
        val saved = prefs.getInt("port", 0)
        if (saved > 0 && isPortFree(saved)) return saved
        val rnd = SecureRandom()
        repeat(50) {
            val p = 20000 + rnd.nextInt(40000)
            if (isPortFree(p)) { prefs.edit().putInt("port", p).apply(); return p }
        }
        ServerSocket(0).use { s -> val p = s.localPort; prefs.edit().putInt("port", p).apply(); return p }
    }

    private fun isPortFree(port: Int): Boolean = try {
        ServerSocket().use { it.reuseAddress = true; it.bind(InetSocketAddress("127.0.0.1", port)); true }
    } catch (_: Exception) { false }

    fun start() {
        if (supervisor?.isActive == true) return
        stopping = false
        supervisor = scope.launch(Dispatchers.IO) { superviseLoop() }
    }

    private suspend fun superviseLoop() {
        val installer = RuntimeInstaller(ctx)
        try {
            if (installer.needsInstall()) {
                installer.install { p -> _state.value = State.Installing(p.stage, p.percent, p.detail) }
            }
        } catch (e: Exception) {
            Log.e(TAG, "运行时安装失败", e)
            _state.value = State.Failed(e.message ?: "运行时安装失败", e.stackTraceToString().take(4000))
            return
        }
        var attempt = 0
        var windowStart = System.currentTimeMillis()
        while (scope.isActive && !stopping) {
            _state.value = if (attempt == 0) State.Starting else _state.value
            val exit = runOnce()
            if (stopping) break
            val now = System.currentTimeMillis()
            if (now - windowStart > 120_000) { windowStart = now; attempt = 0 }
            attempt++
            if (attempt > 5) {
                _state.value = State.Failed(UiLang.tr("HAM 内核连续崩溃（退出码 $exit）。可在“运行环境”中修复运行时，或导出日志反馈。", "The HAM core keeps crashing (exit code $exit). Repair the runtime, or share the log to report it."), tailText())
                return
            }
            val backoff = (1000L shl (attempt - 1)).coerceAtMost(15_000L)
            _state.value = State.Restarting(attempt, UiLang.tr("内核已退出（退出码 $exit），${backoff / 1000} 秒后重启", "Core exited (exit code $exit); restarting in ${backoff / 1000}s"))
            delay(backoff)
        }
    }

    private fun tailText(): String = synchronized(tail) { tail.joinToString("\n") }

    private fun runOnce(): Int {
        val port = choosePort()
        val core = Paths.core(ctx)
        // Node 本体放在 APK 原生库目录（nativeLibraryDir 可执行，符合 W^X）
        val node = File(ctx.applicationInfo.nativeLibraryDir, "libnode.so")
        RuntimeInstaller(ctx).linkNativeBinaries()
        NetworkConfig.apply(ctx); NetworkConfig.watch(ctx)
        if (!node.exists()) {
            _state.value = State.Failed(UiLang.tr("找不到内置 Node.js（${node.absolutePath}），请在设置中修复运行时。", "Built-in Node.js not found (${node.absolutePath}). Please repair the runtime."), "")
            stopping = true
            return -1
        }
        val env = CoreEnv.build(ctx, mapOf(
            "PROMA_TOKEN" to token,
            "PROMA_HOST" to "127.0.0.1",
            "PROMA_PORT" to port.toString(),
            "PROMA_WEB_ROOT" to File(core, "web").absolutePath,
            "PROMA_RESOURCES_DIR" to File(core, "resources").absolutePath,
            "PROMA_HOST_SOCKET" to HOST_SOCKET_NAME,
            "PROMA_CORE_DIR" to core.absolutePath,
            "NODE_OPTIONS" to "--max-old-space-size=1024",
        ))
        val pb = ProcessBuilder(node.absolutePath, File(core, "server.cjs").absolutePath)
            .directory(Paths.home(ctx))
            .redirectErrorStream(true)
        pb.environment().clear()
        pb.environment().putAll(env)
        val logFile = File(Paths.logs(ctx), "core.log")
        logFile.parentFile?.mkdirs()
        if (logFile.length() > 5 * 1024 * 1024) logFile.renameTo(File(logFile.parentFile, "core.log.1"))
        val p = try { pb.start() } catch (e: Exception) {
            Log.e(TAG, "启动 Node 失败", e)
            synchronized(tail) { tail.add("启动失败：${e.message}") }
            return -1
        }
        process = p
        val started = System.currentTimeMillis()
        FileOutputStream(logFile, true).use { log ->
            log.write("\n===== 启动 ${java.util.Date()} port=$port =====\n".toByteArray())
            p.inputStream.bufferedReader().useLines { lines ->
                for (line in lines) {
                    log.write((line + "\n").toByteArray()); log.flush()
                    synchronized(tail) { tail.add(line); while (tail.size > 200) tail.removeFirst() }
                    if (line.startsWith("PROMA_READY")) {
                        Log.i(TAG, "内核就绪 port=$port 用时 ${System.currentTimeMillis() - started}ms")
                        _state.value = State.Ready(port, token, System.currentTimeMillis())
                    } else if (Log.isLoggable(TAG, Log.DEBUG) || line.contains("错误") || line.contains("Error")) {
                        Log.d(TAG, line.take(500))
                    }
                }
            }
        }
        val code = try { p.waitFor() } catch (_: InterruptedException) { -1 }
        process = null
        Log.w(TAG, "内核退出 code=$code")
        return code
    }

    fun isHealthy(): Boolean {
        val s = _state.value as? State.Ready ?: return false
        return try { Socket().use { it.connect(InetSocketAddress("127.0.0.1", s.port), 1000); true } } catch (_: Exception) { false }
    }

    fun stop() {
        stopping = true
        supervisor?.cancel()
        process?.let { p ->
            try {
                android.os.Process.sendSignal(pid(p), 15)
                if (!p.waitFor(6, TimeUnit.SECONDS)) p.destroyForcibly()
            } catch (_: Exception) { p.destroyForcibly() }
        }
        process = null
        _state.value = State.Idle
    }

    /** 强制重启（设置页“重启内核”、运行时修复后） */
    fun restart() {
        scope.launch(Dispatchers.IO) {
            stop()
            delay(300)
            start()
        }
    }

    private fun pid(p: Process): Int = try {
        val f = p.javaClass.getDeclaredField("pid"); f.isAccessible = true; f.getInt(p)
    } catch (_: Exception) { -1 }

    companion object {
        private const val TAG = "PromaCore"
        const val HOST_SOCKET_NAME = "ai.proma.android.host"
    }
}
