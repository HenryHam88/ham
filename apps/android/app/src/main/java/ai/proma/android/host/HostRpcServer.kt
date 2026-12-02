package ai.proma.android.host

import android.net.LocalServerSocket
import android.net.LocalSocket
import android.os.Process
import android.util.Log
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeout
import org.json.JSONArray
import org.json.JSONObject
import java.io.BufferedWriter
import java.io.OutputStreamWriter
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CopyOnWriteArrayList

/**
 * Host RPC：Node 内核调用 Kotlin 宿主能力的通道。
 *
 * 传输：抽象命名空间 Unix 域套接字（不开 TCP 端口），每行一个 JSON。
 * 鉴权：校验对端 UID 必须等于本应用 UID（内核由本应用拉起，与其它 App 的 UID 不同）。
 *   请求 {"id":1,"method":"clipboard.writeText","params":{...}}
 *   响应 {"id":1,"result":...} 或 {"id":1,"error":{"message":"..."}}
 *   宿主推送 {"event":"notification.action","data":{...}}
 */
object HostRpcServer {
    private const val TAG = "PromaHostRpc"
    fun interface Handler { suspend fun handle(params: JSONObject): Any? }

    private val handlers = ConcurrentHashMap<String, Handler>()
    private val clients = CopyOnWriteArrayList<Client>()
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    @Volatile private var server: LocalServerSocket? = null

    private class Client(val socket: LocalSocket) {
        val writer = BufferedWriter(OutputStreamWriter(socket.outputStream, Charsets.UTF_8))
        @Synchronized fun send(obj: JSONObject) {
            try { writer.write(obj.toString()); writer.write("\n"); writer.flush() } catch (e: Exception) { Log.w(TAG, "发送失败: ${e.message}") }
        }
    }

    fun register(method: String, handler: Handler) { handlers[method] = handler }
    fun methods(): Set<String> = handlers.keys.toSortedSet()

    fun start(name: String) {
        if (server != null) return
        val s = try { LocalServerSocket(name) } catch (e: Exception) { Log.e(TAG, "无法监听 $name", e); return }
        server = s
        Thread({
            while (true) {
                val sock = try { s.accept() } catch (e: Exception) { Log.w(TAG, "accept 结束: ${e.message}"); break }
                val cred = try { sock.peerCredentials } catch (_: Exception) { null }
                if (cred == null || cred.uid != Process.myUid()) {
                    Log.w(TAG, "拒绝来自 uid=${cred?.uid} 的连接")
                    try { sock.close() } catch (_: Exception) {}
                    continue
                }
                val client = Client(sock)
                clients.add(client)
                Thread({ readLoop(client) }, "proma-hostrpc-client").start()
            }
        }, "proma-hostrpc-accept").start()
        Log.i(TAG, "Host RPC 已监听 @$name，方法 ${handlers.size} 个")
    }

    private fun readLoop(client: Client) {
        try {
            client.socket.inputStream.bufferedReader(Charsets.UTF_8).useLines { lines ->
                for (line in lines) {
                    if (line.isBlank()) continue
                    val msg = try { JSONObject(line) } catch (_: Exception) { continue }
                    val id = msg.opt("id")
                    val method = msg.optString("method")
                    val params = msg.optJSONObject("params") ?: JSONObject()
                    scope.launch {
                        val resp = JSONObject().put("id", id)
                        val h = handlers[method]
                        if (h == null) {
                            resp.put("error", JSONObject().put("message", "宿主不支持方法 $method").put("code", "ENOSYS"))
                        } else {
                            try {
                                val timeoutMs = params.optLong("__timeoutMs", 10 * 60_000L)
                                val r = withTimeout(timeoutMs) { h.handle(params) }
                                resp.put("result", toJson(r))
                            } catch (e: Throwable) {
                                Log.w(TAG, "$method 失败: ${e.message}")
                                resp.put("error", JSONObject().put("message", e.message ?: e.javaClass.simpleName))
                            }
                        }
                        client.send(resp)
                    }
                }
            }
        } catch (e: Exception) {
            Log.i(TAG, "客户端断开: ${e.message}")
        } finally {
            clients.remove(client)
            try { client.socket.close() } catch (_: Exception) {}
        }
    }

    /** 向所有已连接的内核推送事件 */
    fun emit(event: String, data: Any?) {
        val obj = JSONObject().put("event", event).put("data", toJson(data))
        clients.forEach { it.send(obj) }
    }

    fun connected(): Boolean = clients.isNotEmpty()

    fun toJson(v: Any?): Any = when (v) {
        null, Unit -> JSONObject.NULL
        is JSONObject, is JSONArray, is String, is Number, is Boolean -> v
        is Map<*, *> -> JSONObject().also { o -> v.forEach { (k, x) -> o.put(k.toString(), toJson(x)) } }
        is Collection<*> -> JSONArray().also { a -> v.forEach { a.put(toJson(it)) } }
        is Array<*> -> JSONArray().also { a -> v.forEach { a.put(toJson(it)) } }
        is ByteArray -> android.util.Base64.encodeToString(v, android.util.Base64.NO_WRAP)
        else -> v.toString()
    }
}
