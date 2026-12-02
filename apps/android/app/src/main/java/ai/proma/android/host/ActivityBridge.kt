package ai.proma.android.host

import android.app.Activity
import android.content.Intent
import android.content.pm.PackageManager
import androidx.activity.ComponentActivity
import androidx.core.content.ContextCompat
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import java.lang.ref.WeakReference
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicInteger

/**
 * 需要界面的宿主能力（文件选择、权限申请、对话框）统一通过当前前台 Activity 完成。
 * Activity 不在前台时（例如 Agent 在后台运行）会等待用户回到应用，最多等待 timeout。
 */
object ActivityBridge {
    private var ref: WeakReference<ComponentActivity>? = null
    private val pending = ConcurrentHashMap<Int, CompletableDeferred<Pair<Int, Intent?>>>()
    private val pendingPerms = ConcurrentHashMap<Int, CompletableDeferred<Boolean>>()
    private val seq = AtomicInteger(4000)

    fun attach(a: ComponentActivity) { ref = WeakReference(a) }
    fun detach(a: ComponentActivity) { if (ref?.get() === a) ref = null }
    fun current(): ComponentActivity? = ref?.get()?.takeIf { !it.isFinishing && !it.isDestroyed }

    suspend fun awaitActivity(timeoutMs: Long = 120_000): ComponentActivity {
        return withTimeoutOrNull(timeoutMs) {
            while (true) {
                current()?.let { return@withTimeoutOrNull it }
                delay(300)
            }
            @Suppress("UNREACHABLE_CODE") null
        } ?: throw IllegalStateException("Proma 界面未打开，无法显示系统对话框")
    }

    @Suppress("DEPRECATION")
    suspend fun startForResult(intent: Intent): Pair<Int, Intent?> {
        val activity = awaitActivity()
        val code = seq.incrementAndGet()
        val d = CompletableDeferred<Pair<Int, Intent?>>()
        pending[code] = d
        withContext(Dispatchers.Main) { activity.startActivityForResult(intent, code) }
        return try { d.await() } finally { pending.remove(code) }
    }

    /** 由 MainActivity.onActivityResult 转发 */
    fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?): Boolean {
        val d = pending[requestCode] ?: return false
        d.complete(resultCode to data)
        return true
    }

    suspend fun requestPermissions(perms: Array<String>): Boolean {
        val activity = awaitActivity()
        if (perms.all { ContextCompat.checkSelfPermission(activity, it) == PackageManager.PERMISSION_GRANTED }) return true
        val code = seq.incrementAndGet()
        val d = CompletableDeferred<Boolean>()
        pendingPerms[code] = d
        withContext(Dispatchers.Main) { activity.requestPermissions(perms, code) }
        return try { d.await() } finally { pendingPerms.remove(code) }
    }

    fun onRequestPermissionsResult(requestCode: Int, grantResults: IntArray): Boolean {
        val d = pendingPerms[requestCode] ?: return false
        d.complete(grantResults.isNotEmpty() && grantResults.all { it == PackageManager.PERMISSION_GRANTED })
        return true
    }

    fun isOk(code: Int) = code == Activity.RESULT_OK
}
