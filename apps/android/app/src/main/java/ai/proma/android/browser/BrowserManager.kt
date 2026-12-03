package ai.proma.android.browser

import android.annotation.SuppressLint
import android.app.DownloadManager
import android.content.Context
import android.content.MutableContextWrapper
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.net.Uri
import android.net.http.SslError
import android.os.Environment
import android.os.Handler
import android.os.Looper
import android.os.Message
import android.os.Process
import android.util.Log
import android.view.View
import android.view.ViewGroup
import android.webkit.CookieManager
import android.webkit.PermissionRequest
import android.webkit.SslErrorHandler
import android.webkit.URLUtil
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import ai.proma.android.core.NodeCore
import ai.proma.android.host.HostRpcServer
import ai.proma.android.ui.MainActivity
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.ConcurrentHashMap
import kotlin.coroutines.resume

/**
 * Agent 受管浏览器的宿主侧：每个标签一个 WebView，叠加在界面 WebView 上（位置来自 renderer 的 BrowserSlot）。
 * Node 侧实现见 apps/server/src/android/browser-view.ts；页面自动化走 WebView 的 CDP（devtools 抽象套接字）。
 * 所有 WebView 操作都在主线程执行。
 */
@SuppressLint("SetJavaScriptEnabled")
object BrowserManager {
    private const val TAG = "PromaBrowser"
    private val main = Handler(Looper.getMainLooper())
    private var layer: FrameLayout? = null
    private var activity: MainActivity? = null
    private lateinit var app: Context

    private class Tab(val id: String, val web: WebView, val ctx: MutableContextWrapper) {
        var visible = false
        var x = 0; var y = 0; var w = 0; var h = 0
        var pendingLoad: CompletableDeferred<JSONObject>? = null
        var lastMainError: JSONObject? = null
        var popupReported = false
        var openerId: String? = null
    }
    private val tabs = ConcurrentHashMap<String, Tab>()

    fun registerRpc(ctx: Context) {
        app = ctx.applicationContext
        val r = HostRpcServer::register
        r("browser.devtoolsSocket") { _ ->
            ai.proma.android.system.AndroidSettingsHandlers.enableWebViewDebugging(app)
            mapOf("name" to "webview_devtools_remote_${Process.myPid()}")
        }
        r("browser.list") { _ -> mapOf("viewIds" to tabs.keys.toList()) }
        r("browser.create") { p -> create(p.getString("viewId"), p.optString("marker"), p.optString("userAgent")); true }
        r("browser.loadUrl") { p -> loadUrl(p.getString("viewId"), p.getString("url")) }
        r("browser.goBack") { p -> withTab(p) { if (it.web.canGoBack()) it.web.goBack() }; true }
        r("browser.goForward") { p -> withTab(p) { if (it.web.canGoForward()) it.web.goForward() }; true }
        r("browser.reload") { p -> withTab(p) { it.web.reload() }; true }
        r("browser.stop") { p -> withTab(p) { it.web.stopLoading() }; true }
        r("browser.focus") { p -> withTab(p) { it.web.requestFocus() }; true }
        r("browser.destroy") { p -> onMain { destroy(p.getString("viewId")) }; true }
        r("browser.setBounds") { p ->
            withTab(p) { t -> t.x = p.optInt("x"); t.y = p.optInt("y"); t.w = p.optInt("width"); t.h = p.optInt("height"); applyLayout(t) }; true
        }
        r("browser.setVisible") { p -> withTab(p) { t -> t.visible = p.optBoolean("visible"); applyLayout(t) }; true }
        r("browser.capture") { p -> mapOf("base64" to capture(p.getString("viewId"))) }
        r("browser.download") { p -> download(p) }
    }

    fun attachLayer(a: MainActivity, l: FrameLayout) {
        activity = a; layer = l
        // 叠加层铺满且不拦截触摸（无子 View 处直接透传给下方界面 WebView）
        l.layoutParams = FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT)
        l.visibility = View.VISIBLE
        l.isClickable = false
        for (t in tabs.values) { t.ctx.baseContext = a; (t.web.parent as? ViewGroup)?.removeView(t.web); applyLayout(t) }
    }

    fun detachLayer(a: MainActivity) {
        if (activity !== a) return
        for (t in tabs.values) { (t.web.parent as? ViewGroup)?.removeView(t.web); t.ctx.baseContext = app }
        activity = null; layer = null
    }

    private suspend fun <T> onMain(block: () -> T): T = withContext(Dispatchers.Main) { block() }
    private suspend fun withTab(p: JSONObject, block: (Tab) -> Unit) = onMain {
        val t = tabs[p.getString("viewId")] ?: throw IllegalStateException("浏览器标签不存在")
        block(t)
    }

    private fun emit(t: Tab, type: String, extra: Map<String, Any?> = emptyMap()) {
        val data = JSONObject().put("viewId", t.id).put("type", type)
            .put("canGoBack", t.web.canGoBack()).put("canGoForward", t.web.canGoForward())
        extra.forEach { (k, v) -> data.put(k, HostRpcServer.toJson(v)) }
        HostRpcServer.emit("browser.event", data)
    }

    private fun applyLayout(t: Tab) {
        val l = layer
        val show = t.visible && t.w > 4 && t.h > 4 && l != null
        if (!show) { t.web.visibility = View.INVISIBLE; return }
        val d = app.resources.displayMetrics.density
        // renderer 上报的是界面 WebView 内的 CSS 像素；叠加层与界面 WebView 同在根布局，需加上两者的偏移
        val ui = activity?.uiWebView()
        var ox = 0; var oy = 0
        if (ui != null) {
            val a = IntArray(2); val b = IntArray(2)
            ui.getLocationInWindow(a); l!!.getLocationInWindow(b)
            ox = a[0] - b[0]; oy = a[1] - b[1]
        }
        val lp = FrameLayout.LayoutParams((t.w * d).toInt(), (t.h * d).toInt()).apply {
            leftMargin = ox + (t.x * d).toInt(); topMargin = oy + (t.y * d).toInt()
        }
        if (t.web.parent !== l) { (t.web.parent as? ViewGroup)?.removeView(t.web); l!!.addView(t.web, lp) } else t.web.layoutParams = lp
        t.web.visibility = View.VISIBLE
        t.web.onResume()
    }

    private fun isAllowedScheme(url: String): Boolean {
        val s = Uri.parse(url).scheme?.lowercase() ?: return false
        return s in setOf("http", "https", "about", "data", "blob", "proma-file")
    }

    private fun newWebView(id: String, userAgent: String): Tab {
        val ctx = MutableContextWrapper(activity ?: app)
        val web = WebView(ctx)
        val t = Tab(id, web, ctx)
        web.setBackgroundColor(Color.WHITE)
        web.visibility = View.INVISIBLE
        with(web.settings) {
            javaScriptEnabled = true
            domStorageEnabled = true
            databaseEnabled = true
            setSupportMultipleWindows(true)
            javaScriptCanOpenWindowsAutomatically = true
            allowFileAccess = false
            allowContentAccess = false
            mixedContentMode = WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE
            loadWithOverviewMode = true
            useWideViewPort = true
            builtInZoomControls = true
            displayZoomControls = false
            mediaPlaybackRequiresUserGesture = true
            // 去掉 WebView 专有标记，让站点按普通 Chromium 提供页面；保留 Chrome token，并诚实追加 Proma 标识
            val base = userAgentString.replace("; wv)", ")").replace(Regex("\\s*Version/\\d+\\.\\d+"), "")
            userAgentString = if (userAgent.isBlank()) base else "$base ${userAgent.trim().substringAfterLast(' ')}".trim()
        }
        CookieManager.getInstance().setAcceptThirdPartyCookies(web, true)
        web.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView, req: WebResourceRequest): Boolean {
                val url = req.url.toString()
                if (!t.popupReported && t.openerId != null) { reportPopup(t, url) }
                if (!req.isForMainFrame) return false
                emit(t, "will-navigate", mapOf("url" to url))
                if (!isAllowedScheme(url)) { emit(t, "did-fail-load", mapOf("url" to url, "errorCode" to -3, "description" to "已阻止非网页协议")); return true }
                return false
            }
            override fun onPageStarted(view: WebView, url: String, favicon: Bitmap?) {
                if (!t.popupReported && t.openerId != null) reportPopup(t, url)
                t.lastMainError = null
                emit(t, "did-start-loading", mapOf("url" to url))
            }
            override fun doUpdateVisitedHistory(view: WebView, url: String, isReload: Boolean) {
                emit(t, "did-navigate", mapOf("url" to url))
            }
            override fun onPageFinished(view: WebView, url: String) {
                emit(t, "did-stop-loading", mapOf("url" to url))
                view.title?.let { emit(t, "page-title-updated", mapOf("title" to it)) }
                view.evaluateJavascript("(function(){try{var a=[].slice.call(document.querySelectorAll('link[rel~=\"icon\"]')).map(function(l){return l.href});if(!a.length)a=[location.origin+'/favicon.ico'];return a}catch(e){return []}})()") { v ->
                    val urls = try { JSONArray(v) } catch (_: Exception) { JSONArray() }
                    emit(t, "page-favicon-updated", mapOf("urls" to urls))
                }
                t.pendingLoad?.let { d -> t.pendingLoad = null; d.complete(t.lastMainError ?: JSONObject().put("ok", true)) }
            }
            override fun onReceivedError(view: WebView, req: WebResourceRequest, err: WebResourceError) {
                if (!req.isForMainFrame) return
                val e = JSONObject().put("ok", false).put("errorCode", err.errorCode).put("description", err.description?.toString() ?: "")
                t.lastMainError = e
                emit(t, "did-fail-load", mapOf("url" to req.url.toString(), "errorCode" to err.errorCode, "description" to (err.description?.toString() ?: "")))
            }
            @SuppressLint("WebViewClientOnReceivedSslError")
            override fun onReceivedSslError(view: WebView, handler: SslErrorHandler, error: SslError) {
                // 与桌面受管浏览器一致：仅此浏览器内放行（自签名/企业 CA 由用户负责），不影响主界面
                handler.proceed()
            }
            override fun shouldInterceptRequest(view: WebView, req: WebResourceRequest): WebResourceResponse? {
                val url = req.url
                if (url.scheme != "proma-file") return null
                return servePromaFile(url)
            }
            override fun onRenderProcessGone(view: WebView, detail: android.webkit.RenderProcessGoneDetail): Boolean {
                emit(t, "render-process-gone", mapOf("reason" to if (detail.didCrash()) "crashed" else "killed"))
                main.post { destroy(t.id, notify = false) }
                return true
            }
        }
        web.webChromeClient = object : WebChromeClient() {
            override fun onReceivedTitle(view: WebView, title: String?) { emit(t, "page-title-updated", mapOf("title" to (title ?: ""))) }
            override fun onPermissionRequest(request: PermissionRequest) { request.deny() }
            override fun onCreateWindow(view: WebView, isDialog: Boolean, isUserGesture: Boolean, resultMsg: Message): Boolean {
                val pid = "p-" + java.util.UUID.randomUUID().toString()
                val child = newWebView(pid, userAgent)
                child.openerId = t.id
                tabs[pid] = child
                (resultMsg.obj as WebView.WebViewTransport).webView = child.web
                resultMsg.sendToTarget()
                // URL 在子 WebView 首次导航时才知道；兜底 1.5s 后以 about:blank 上报
                main.postDelayed({ if (!child.popupReported) reportPopup(child, child.web.url ?: "about:blank") }, 1500)
                return true
            }
            override fun onCloseWindow(window: WebView) { main.post { destroy(t.id) } }
        }
        web.setDownloadListener { url, ua, contentDisposition, mimeType, contentLength ->
            emit(t, "download", mapOf(
                "url" to url, "userAgent" to ua, "contentDisposition" to contentDisposition, "mimeType" to mimeType,
                "contentLength" to contentLength, "filename" to URLUtil.guessFileName(url, contentDisposition, mimeType),
            ))
        }
        web.setOnFocusChangeListener { _, has -> if (has) emit(t, "focus") }
        return t
    }

    private fun reportPopup(child: Tab, url: String) {
        if (child.popupReported) return
        child.popupReported = true
        val opener = child.openerId?.let { tabs[it] }
        if (opener == null) { main.post { destroy(child.id) }; return }
        emit(opener, "popup", mapOf("popupViewId" to child.id, "url" to url))
    }

    private suspend fun create(id: String, marker: String, userAgent: String) {
        val ready = CompletableDeferred<Unit>()
        onMain {
            val t = newWebView(id, userAgent)
            tabs[id] = t
            t.pendingLoad = CompletableDeferred<JSONObject>().also { d ->
                d.invokeOnCompletion {
                    // 只在 about:blank 上写入一次性标记，供 Node 侧认领对应的 CDP 目标；第三方页面永远看不到
                    t.web.evaluateJavascript("window.__promaViewMarker=${JSONObject.quote(marker)};1") { ready.complete(Unit) }
                }
            }
            if (layer != null) applyLayout(t)
            t.web.loadUrl("about:blank")
        }
        withTimeoutOrNull(20_000) { ready.await() } ?: throw IllegalStateException("WebView 初始化超时")
    }

    private suspend fun loadUrl(id: String, url: String): JSONObject {
        val d = CompletableDeferred<JSONObject>()
        onMain {
            val t = tabs[id] ?: throw IllegalStateException("浏览器标签不存在")
            if (!isAllowedScheme(url)) throw IllegalArgumentException("不支持的地址协议")
            t.pendingLoad?.complete(JSONObject().put("ok", false).put("errorCode", -3).put("description", "被新的导航取代"))
            t.pendingLoad = d
            t.web.loadUrl(url)
        }
        return withTimeoutOrNull(55_000) { d.await() } ?: JSONObject().put("ok", true).put("timedOut", true)
    }

    private fun destroy(id: String, notify: Boolean = true) {
        val t = tabs.remove(id) ?: return
        t.pendingLoad?.complete(JSONObject().put("ok", false).put("errorCode", -3).put("description", "标签已关闭"))
        (t.web.parent as? ViewGroup)?.removeView(t.web)
        try { t.web.stopLoading(); t.web.destroy() } catch (_: Exception) {}
        if (notify) HostRpcServer.emit("browser.event", JSONObject().put("viewId", id).put("type", "destroyed"))
        // 关闭由其打开、尚未被接管的弹窗
        tabs.values.filter { it.openerId == id && !it.popupReported }.forEach { destroy(it.id) }
    }

    private suspend fun capture(id: String): String = onMain {
        val t = tabs[id] ?: throw IllegalStateException("浏览器标签不存在")
        val w = if (t.web.width > 0) t.web.width else (t.w * app.resources.displayMetrics.density).toInt().coerceAtLeast(1)
        val h = if (t.web.height > 0) t.web.height else (t.h * app.resources.displayMetrics.density).toInt().coerceAtLeast(1)
        if (t.web.width == 0) { t.web.measure(View.MeasureSpec.makeMeasureSpec(w, View.MeasureSpec.EXACTLY), View.MeasureSpec.makeMeasureSpec(h, View.MeasureSpec.EXACTLY)); t.web.layout(0, 0, w, h) }
        val bmp = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888)
        t.web.draw(Canvas(bmp))
        val out = ByteArrayOutputStream()
        bmp.compress(Bitmap.CompressFormat.PNG, 100, out)
        bmp.recycle()
        android.util.Base64.encodeToString(out.toByteArray(), android.util.Base64.NO_WRAP)
    }

    private fun servePromaFile(uri: Uri): WebResourceResponse? {
        val s = ai.proma.android.system.CoreService.core(app).state.value as? NodeCore.State.Ready ?: return null
        return try {
            val rest = uri.toString().removePrefix("proma-file://")
            val c = URL("http://127.0.0.1:${s.port}/proma-file/$rest").openConnection() as HttpURLConnection
            c.connectTimeout = 5000; c.readTimeout = 60_000
            val type = c.contentType ?: "application/octet-stream"
            val mime = type.substringBefore(';').trim()
            val charset = Regex("charset=([^;]+)").find(type)?.groupValues?.get(1)
            val stream = if (c.responseCode in 200..299) c.inputStream else c.errorStream
            WebResourceResponse(mime, charset, c.responseCode, c.responseMessage ?: "OK",
                c.headerFields.filterKeys { it != null }.mapValues { it.value.joinToString(",") }, stream)
        } catch (e: Exception) { Log.w(TAG, "proma-file 失败: ${e.message}"); null }
    }

    private suspend fun download(p: JSONObject): Map<String, Any?> {
        val url = p.getString("url")
        val scheme = Uri.parse(url).scheme?.lowercase()
        if (scheme != "http" && scheme != "https") {
            // blob:/data: 需页面内读取，WebView DownloadListener 无法交给系统下载器
            throw IllegalArgumentException("暂不支持下载 $scheme: 地址")
        }
        val name = p.optString("fileName").ifBlank { URLUtil.guessFileName(url, p.optString("contentDisposition"), p.optString("mimeType")) }
        val dm = app.getSystemService(Context.DOWNLOAD_SERVICE) as DownloadManager
        val req = DownloadManager.Request(Uri.parse(url)).apply {
            setTitle(name)
            setMimeType(p.optString("mimeType").ifBlank { null })
            addRequestHeader("User-Agent", p.optString("userAgent"))
            CookieManager.getInstance().getCookie(url)?.let { addRequestHeader("Cookie", it) }
            setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED)
            setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, name)
        }
        val id = dm.enqueue(req)
        // 等待完成（最长 30 分钟）
        return withContext(Dispatchers.IO) {
            val deadline = System.currentTimeMillis() + 30 * 60_000
            while (System.currentTimeMillis() < deadline) {
                dm.query(DownloadManager.Query().setFilterById(id))?.use { c ->
                    if (c.moveToFirst()) {
                        val st = c.getInt(c.getColumnIndexOrThrow(DownloadManager.COLUMN_STATUS))
                        if (st == DownloadManager.STATUS_SUCCESSFUL) return@withContext mapOf("ok" to true, "path" to "${Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS)}/$name")
                        if (st == DownloadManager.STATUS_FAILED) return@withContext mapOf("ok" to false)
                    } else return@withContext mapOf("ok" to false)
                }
                kotlinx.coroutines.delay(1000)
            }
            mapOf("ok" to false)
        }
    }
}
