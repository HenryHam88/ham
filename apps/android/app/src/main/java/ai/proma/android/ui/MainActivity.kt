package ai.proma.android.ui

import ai.proma.android.core.UiLang
import android.Manifest
import android.annotation.SuppressLint
import android.content.Intent
import android.content.res.Configuration
import android.graphics.Color
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.util.Log
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager
import android.webkit.ConsoleMessage
import android.webkit.JavascriptInterface
import android.webkit.PermissionRequest
import android.webkit.RenderProcessGoneDetail
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Button
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.ProgressBar
import android.widget.ScrollView
import android.widget.TextView
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import androidx.lifecycle.lifecycleScope
import ai.proma.android.BuildConfig
import ai.proma.android.R
import ai.proma.android.browser.BrowserManager
import ai.proma.android.core.NodeCore
import ai.proma.android.core.Paths
import ai.proma.android.host.ActivityBridge
import ai.proma.android.host.HostRpcServer
import ai.proma.android.host.SystemHandlers
import ai.proma.android.system.CoreService
import ai.proma.android.system.Notifications
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.io.File

/**
 * 主界面：系统 WebView 加载 HAM 渲染层（由本机内核在 127.0.0.1 提供），
 * 内核未就绪时显示原生启动页（安装进度、错误与修复入口）。
 */
class MainActivity : ComponentActivity() {
    private lateinit var root: FrameLayout
    private var webView: WebView? = null
    fun uiWebView(): WebView? = webView
    lateinit var browserLayer: FrameLayout
        private set
    private lateinit var splash: LinearLayout
    private lateinit var statusText: TextView
    private lateinit var detailText: TextView
    private lateinit var progress: ProgressBar
    private lateinit var actions: LinearLayout
    private var loadedPort = 0
    private var pendingRoute: String? = null
    private var fileCallback: ValueCallback<Array<Uri>>? = null

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        ActivityBridge.attach(this)
        window.setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE)
        // Android 12+：封面与系统启动画面同几何，系统画面一结束就直接移除（不再叠加系统自带的淡出/缩放动画），
        // 封面计时从本 Activity 第一帧开始，不被系统启动画面吃掉
        if (Build.VERSION.SDK_INT >= 31) splashScreen.setOnExitAnimationListener { it.remove() }
        buildViews()
        pendingRoute = intent?.getStringExtra("route")
        if (!ai.proma.android.core.Paths.isSupportedUser(this)) { showUnsupportedUser(); return }
        CoreService.ensureRunning(this)
        if (Build.VERSION.SDK_INT >= 33) lifecycleScope.launch {
            try { ActivityBridge.requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS)) } catch (_: Exception) {}
        }
        lifecycleScope.launch {
            CoreService.core(this@MainActivity).state.collect { render(it) }
        }
        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                val wv = webView
                if (wv == null || loadedPort == 0) { moveTaskToBack(true); return }
                wv.evaluateJavascript("(function(){try{return !!(window.__promaBack&&window.__promaBack())}catch(e){return false}})()") { r ->
                    if (r != "true") moveTaskToBack(true)
                }
            }
        })
    }

    private fun dp(v: Int) = (v * resources.displayMetrics.density).toInt()

    private fun isDark() = (resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES

    /**
     * 封面「真正可见」的时刻：窗口第一帧绘制完成时记录（系统启动画面在此之前，不计入）。
     * 封面至少停留 [COVER_MIN_MS]；状态文字在 [STATUS_FADE_DELAY_MS] 后淡入；界面就绪且停满后交叉淡出。
     * 0 表示第一帧尚未绘制（此时按「从现在起」估算，避免提前放行）。
     */
    private var coverShownAt = 0L
    private var coverVisible = true
    private var statusFadeScheduled = false

    private fun coverRemaining(minMs: Long): Long = CoverTiming.remaining(minMs, coverShownAt, android.os.SystemClock.uptimeMillis())

    private fun buildViews() {
        root = FrameLayout(this)
        browserLayer = FrameLayout(this).apply { visibility = View.GONE }
        val bg = if (isDark()) Color.parseColor("#101412") else Color.parseColor("#FAF9F7")
        val fg = if (isDark()) Color.parseColor("#E8EAE8") else Color.parseColor("#1F2420")
        // 封面 = 窗口背景（drawable/cover_background：底色 + 窗口正中 96dp 图标，API 31+ 系统启动画面同一几何）。
        // 这里的 splash 是透明叠加层，只在图标下方放状态文字 / 进度 / 修复按钮，因此图标从系统启动画面到内核就绪全程不动。
        splash = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER_HORIZONTAL
            setPadding(dp(32), 0, dp(32), dp(24))
            alpha = 0f
        }
        splash.addView(TextView(this).apply { text = "HAM"; textSize = 24f; setTextColor(fg); gravity = Gravity.CENTER; setPadding(0, 0, 0, dp(4)) })
        statusText = TextView(this).apply { text = UiLang.tr("正在启动…", "Starting…"); textSize = 15f; setTextColor(fg); gravity = Gravity.CENTER }
        splash.addView(statusText)
        progress = ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal).apply { isIndeterminate = true; max = 100 }
        splash.addView(progress, LinearLayout.LayoutParams(dp(240), dp(16)).apply { topMargin = dp(16) })
        detailText = TextView(this).apply { textSize = 12f; setTextColor(Color.GRAY); gravity = Gravity.CENTER; setPadding(0, dp(8), 0, 0); setTextIsSelectable(true) }
        splash.addView(ScrollView(this).apply { addView(detailText) }, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0).apply { weight = 1f })
        actions = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL; gravity = Gravity.CENTER; visibility = View.GONE }
        actions.addView(Button(this).apply { text = UiLang.tr("重试", "Retry"); setOnClickListener { CoreService.restart(this@MainActivity) } })
        actions.addView(Button(this).apply { text = UiLang.tr("修复运行时", "Repair Runtime"); setOnClickListener { repairRuntime() } })
        actions.addView(Button(this).apply { text = UiLang.tr("分享日志", "Share Log"); setOnClickListener { shareLog() } })
        splash.addView(actions)
        root.addView(splash, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
        root.addView(browserLayer, FrameLayout.LayoutParams(0, 0))
        setContentView(root)
        // 记录封面第一帧：之后的最短停留从这一刻起算
        root.viewTreeObserver.addOnPreDrawListener(object : android.view.ViewTreeObserver.OnPreDrawListener {
            override fun onPreDraw(): Boolean {
                if (root.viewTreeObserver.isAlive) root.viewTreeObserver.removeOnPreDrawListener(this)
                if (coverShownAt == 0L) coverShownAt = android.os.SystemClock.uptimeMillis()
                return true
            }
        })
        // 文字列的顶部 = 窗口中心（图标中心）+ 图标半高 + 间距，换算到 root 坐标（root 不含状态栏）
        root.addOnLayoutChangeListener { v, _, _, _, _, _, _, _, _ ->
            val loc = IntArray(2); v.getLocationInWindow(loc)
            val winH = window.decorView.height.takeIf { it > 0 } ?: return@addOnLayoutChangeListener
            val top = (winH / 2 - loc[1] + dp(48) + dp(20)).coerceAtLeast(0)
            if (splash.paddingTop != top) splash.setPadding(dp(32), top, dp(32), dp(24))
        }
        // 安全区与输入法：把界面 WebView 与系统栏 / 挖孔 / 手势条的真实重叠量（CSS px）及软键盘状态推给渲染层
        ViewCompat.setOnApplyWindowInsetsListener(root) { v, insets ->
            lastInsetsJson = computeInsetsJson(v, insets)
            pushInsets()
            insets
        }
        applySystemBars(String.format("#%06X", 0xFFFFFF and bg), isDark())
        BrowserManager.attachLayer(this, browserLayer)
    }

    /** 封面状态列在最短停留时间后淡入（快速启动时用户只看到一个静止的图标封面，不闪字） */
    private fun scheduleStatusFadeIn() {
        if (statusFadeScheduled) return
        statusFadeScheduled = true
        // 图标是窗口背景（与系统启动画面同一像素），全程静止不闪；状态文字与进度条在此后平滑淡入
        val wait = coverRemaining(STATUS_FADE_DELAY_MS)
        root.postDelayed({ if (coverVisible) splash.animate().alpha(1f).setDuration(STATUS_FADE_MS).start() }, wait)
    }

    /** 重新显示封面（首次、渲染进程崩溃恢复、内核重启） */
    private fun showCover() {
        if (!coverVisible) {
            coverVisible = true
            coverShownAt = android.os.SystemClock.uptimeMillis()
            statusFadeScheduled = false
            window.setBackgroundDrawableResource(R.drawable.cover_background)
            webView?.alpha = 0f
        }
        splash.visibility = View.VISIBLE
        scheduleStatusFadeIn()
    }

    /** 界面首屏就绪：等满最短停留时间后，WebView 淡入、状态列淡出，然后窗口背景换回纯色（避免键盘收放时露出图标） */
    private fun revealUi() {
        val wv = webView ?: return
        // 内核早于 2 秒就绪：封面停满 2 秒再交叉淡出；晚于 2 秒：封面（含启动进度）一直在，就绪后立即淡出
        val wait = coverRemaining(COVER_MIN_MS)
        root.postDelayed({
            if (webView !== wv || loadedPort == 0) return@postDelayed
            coverVisible = false
            splash.animate().cancel()
            splash.animate().alpha(0f).setDuration(CROSSFADE_MS).start()
            wv.animate().alpha(1f).setDuration(CROSSFADE_MS).withEndAction {
                if (!coverVisible) {
                    splash.visibility = View.GONE
                    window.setBackgroundDrawable(android.graphics.drawable.ColorDrawable(if (isDark()) Color.parseColor("#101412") else Color.parseColor("#FAF9F7")))
                }
            }.start()
        }, wait)
    }

    private fun render(s: NodeCore.State) {
        when (s) {
            is NodeCore.State.Installing -> showSplash("${s.stage}…", s.detail, s.percent)
            NodeCore.State.Starting, NodeCore.State.Idle -> if (loadedPort == 0) showSplash(UiLang.tr("正在启动 HAM 内核…", "Starting HAM core…"), "", -1)
            is NodeCore.State.Restarting -> if (loadedPort == 0) showSplash(UiLang.tr("内核正在恢复…", "Recovering HAM core…"), s.reason, -1)
            is NodeCore.State.Failed -> { showSplash(UiLang.tr("HAM 无法启动", "HAM can't start"), s.message + "\n\n" + s.logTail.takeLast(1500), -1); actions.visibility = View.VISIBLE; progress.visibility = View.GONE; splash.animate().cancel(); splash.alpha = 1f }
            is NodeCore.State.Ready -> loadUi(s.port)
        }
    }

    /** 次用户 / 工作资料（含“应用分身”“双开”）：内置运行时的路径写死在主用户数据目录，无法运行 */
    private fun showUnsupportedUser() {
        val info = ai.proma.android.system.AndroidSettingsHandlers.userInfo(this)
        val kind = if (info["isManagedProfile"] == true) "工作资料（Work Profile）" else "第 ${info["userId"]} 号用户（次用户 / 应用分身 / 双开空间）"
        showSplash("暂不支持在此用户下运行",
            "当前 HAM 运行在$kind。\n\n" +
                "HAM 安卓版内置的命令行工具与 Node.js 运行时只能在手机的主用户（机主空间）中使用，" +
                "在次用户、工作资料、应用分身或双开环境下无法启动。\n\n" +
                "请切换到手机主用户（机主）后安装 HAM；如手机开启了“应用分身”，请打开主应用图标而不是分身图标。", -1)
        progress.visibility = View.GONE
        actions.visibility = View.GONE
        splash.alpha = 1f
    }

    private fun showSplash(title: String, detail: String, pct: Int) {
        showCover()
        actions.visibility = View.GONE
        progress.visibility = View.VISIBLE
        statusText.text = title
        detailText.text = detail
        if (pct >= 0) { progress.isIndeterminate = false; progress.progress = pct } else progress.isIndeterminate = true
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun createWebView(): WebView {
        if (ai.proma.android.BuildConfig.DEBUG) WebView.setWebContentsDebuggingEnabled(true)
        val wv = WebView(this)
        wv.setBackgroundColor(if (isDark()) Color.parseColor("#101412") else Color.parseColor("#FAF9F7"))
        with(wv.settings) {
            javaScriptEnabled = true
            domStorageEnabled = true
            databaseEnabled = true
            mediaPlaybackRequiresUserGesture = false
            allowFileAccess = false
            allowContentAccess = false
            textZoom = 100
            cacheMode = WebSettings.LOAD_DEFAULT
            userAgentString = "$userAgentString PromaAndroid/${BuildConfig.VERSION_NAME}"
        }
        wv.addJavascriptInterface(JsBridge(), "PromaAndroid")
        wv.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                val u = request.url
                if (u.host == "127.0.0.1" && u.port == loadedPort) return false
                SystemHandlers.openExternal(this@MainActivity, u.toString())
                return true
            }
            override fun onPageFinished(view: WebView, url: String) {
                revealUi()
                ViewCompat.requestApplyInsets(root)
                pushInsets()
                pendingRoute?.let { openRoute(it); pendingRoute = null }
            }
            override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
                Log.w(TAG, "界面渲染进程退出（crash=${detail.didCrash()}），正在恢复")
                showCover()
                (view.parent as? ViewGroup)?.removeView(view)
                view.destroy()
                webView = null
                val port = loadedPort
                loadedPort = 0
                if (port > 0) loadUi(port)
                return true
            }
        }
        wv.webChromeClient = object : WebChromeClient() {
            override fun onConsoleMessage(m: ConsoleMessage): Boolean {
                if (m.messageLevel() == ConsoleMessage.MessageLevel.ERROR) Log.w("PromaWeb", "${m.message()} @${m.sourceId()}:${m.lineNumber()}")
                return true
            }
            override fun onShowFileChooser(view: WebView, cb: ValueCallback<Array<Uri>>, params: FileChooserParams): Boolean {
                fileCallback?.onReceiveValue(null)
                fileCallback = cb
                lifecycleScope.launch {
                    val intent = params.createIntent().apply { if (params.mode == FileChooserParams.MODE_OPEN_MULTIPLE) putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true) }
                    val (code, data) = try { ActivityBridge.startForResult(intent) } catch (_: Exception) { 0 to null }
                    val uris = if (ActivityBridge.isOk(code) && data != null) {
                        data.clipData?.let { c -> Array(c.itemCount) { c.getItemAt(it).uri } } ?: data.data?.let { arrayOf(it) }
                    } else null
                    fileCallback?.onReceiveValue(uris); fileCallback = null
                }
                return true
            }
            override fun onPermissionRequest(request: PermissionRequest) {
                lifecycleScope.launch {
                    val perms = ArrayList<String>()
                    if (request.resources.contains(PermissionRequest.RESOURCE_AUDIO_CAPTURE)) perms.add(Manifest.permission.RECORD_AUDIO)
                    if (request.resources.contains(PermissionRequest.RESOURCE_VIDEO_CAPTURE)) perms.add(Manifest.permission.CAMERA)
                    val ok = perms.isEmpty() || ActivityBridge.requestPermissions(perms.toTypedArray())
                    if (ok) request.grant(request.resources) else request.deny()
                }
            }
        }
        return wv
    }

    /** 界面要求的最低系统 WebView（Chromium 主版本）；与 apps/mobile vite build.target 及 polyfills.ts 一致 */
    private val minWebViewMajor = 83

    private fun webViewMajor(): Pair<String, Int> {
        val pkg = try { WebView.getCurrentWebViewPackage() } catch (_: Exception) { null }
        val ver = pkg?.versionName ?: ""
        return (pkg?.packageName ?: "") to (ver.substringBefore('.').toIntOrNull() ?: 0)
    }

    private fun loadUi(port: Int) {
        if (port == loadedPort && webView != null) return
        val (wvPkg, major) = webViewMajor()
        if (major in 1 until minWebViewMajor) {
            statusText.text = UiLang.tr("系统 WebView 版本过低（$major），需要 $minWebViewMajor 或更高", "System WebView is too old ($major); version $minWebViewMajor or later is required")
            detailText.text = UiLang.tr("请在应用商店更新「Android System WebView」或「Chrome」后重新打开 HAM。\n当前：$wvPkg", "Update \"Android System WebView\" or \"Chrome\" from the app store, then reopen HAM.\nCurrent: $wvPkg")
            progress.visibility = View.GONE
            actions.visibility = View.VISIBLE
            showCover(); splash.animate().cancel(); splash.alpha = 1f
            if (actions.findViewWithTag<View>("wv-update") == null) actions.addView(Button(this).apply {
                tag = "wv-update"; text = UiLang.tr("更新 WebView", "Update WebView")
                setOnClickListener {
                    val target = wvPkg.ifEmpty { "com.google.android.webview" }
                    try { startActivity(Intent(Intent.ACTION_VIEW, android.net.Uri.parse("market://details?id=$target"))) }
                    catch (_: Exception) { try { startActivity(Intent(android.provider.Settings.ACTION_APPLICATION_DETAILS_SETTINGS, android.net.Uri.parse("package:$target"))) } catch (_: Exception) {} }
                }
            })
            return
        }
        val wv = webView ?: createWebView().also {
            webView = it
            it.alpha = 0f
            root.addView(it, 0, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
        }
        loadedPort = port
        wv.loadUrl("http://127.0.0.1:$port/")
    }

    @Volatile private var lastInsetsJson: String = "{}"

    /** 计算 WebView 区域与系统栏的重叠（非沉浸布局下通常为 0）以及输入法高度，单位 CSS px */
    private fun computeInsetsJson(v: View, insets: WindowInsetsCompat): String {
        val d = resources.displayMetrics.density
        val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
        val ime = insets.getInsets(WindowInsetsCompat.Type.ime())
        val loc = IntArray(2); v.getLocationInWindow(loc)
        val winH = window.decorView.height.takeIf { it > 0 } ?: resources.displayMetrics.heightPixels
        val winW = window.decorView.width.takeIf { it > 0 } ?: resources.displayMetrics.widthPixels
        val top = (bars.top - loc[1]).coerceAtLeast(0)
        val bottom = (bars.bottom - (winH - loc[1] - v.height)).coerceAtLeast(0)
        val left = (bars.left - loc[0]).coerceAtLeast(0)
        val right = (bars.right - (winW - loc[0] - v.width)).coerceAtLeast(0)
        val imeVisible = insets.isVisible(WindowInsetsCompat.Type.ime())
        return JSONObject().put("top", top / d).put("bottom", bottom / d).put("left", left / d).put("right", right / d)
            .put("ime", ime.bottom / d).put("imeVisible", imeVisible).toString()
    }

    private fun pushInsets() {
        val wv = webView ?: return
        if (loadedPort == 0) return
        wv.evaluateJavascript("window.__promaSetInsets && window.__promaSetInsets($lastInsetsJson)", null)
    }

    private fun openRoute(route: String) {
        webView?.evaluateJavascript("window.__promaOpenRoute && window.__promaOpenRoute(${JSONObject.quote(route)})", null)
    }

    fun applySystemBars(color: String, dark: Boolean) {
        try {
            val c = Color.parseColor(color)
            window.statusBarColor = c
            window.navigationBarColor = c
            val ctl = WindowInsetsControllerCompat(window, window.decorView)
            ctl.isAppearanceLightStatusBars = !dark
            ctl.isAppearanceLightNavigationBars = !dark
        } catch (_: Exception) {}
    }

    private fun repairRuntime() {
        lifecycleScope.launch(Dispatchers.IO) {
            CoreService.core(this@MainActivity).stop()
            File(Paths.prefix(this@MainActivity), ".proma-version").delete()
            File(Paths.core(this@MainActivity), ".proma-version").delete()
            withContext(Dispatchers.Main) { CoreService.restart(this@MainActivity) }
        }
    }

    private fun shareLog() {
        lifecycleScope.launch {
            try {
                val f = withContext(Dispatchers.IO) { ai.proma.android.system.AndroidSettingsHandlers.buildDiagnostics(this@MainActivity) }
                SystemHandlerShare.share(this@MainActivity, f)
            } catch (e: Exception) { android.widget.Toast.makeText(this@MainActivity, UiLang.tr("导出日志失败：${e.message}", "Failed to export log: ${e.message}"), android.widget.Toast.LENGTH_LONG).show() }
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        intent.getStringExtra("route")?.let { if (loadedPort > 0) openRoute(it) else pendingRoute = it }
        ShareIntake.handle(this, intent)
    }

    override fun onStart() { super.onStart(); HostRpcServer.emit("app.visibility", mapOf("visible" to true)) }
    override fun onStop() { super.onStop(); HostRpcServer.emit("app.visibility", mapOf("visible" to false)) }

    override fun onConfigurationChanged(newConfig: Configuration) {
        super.onConfigurationChanged(newConfig)
        HostRpcServer.emit("theme.changed", mapOf("dark" to isDark()))
    }

    @Deprecated("Deprecated in Java")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        if (!ActivityBridge.onActivityResult(requestCode, resultCode, data)) super.onActivityResult(requestCode, resultCode, data)
    }

    @Deprecated("Deprecated in Java")
    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<String>, grantResults: IntArray) {
        if (!ActivityBridge.onRequestPermissionsResult(requestCode, grantResults)) super.onRequestPermissionsResult(requestCode, permissions, grantResults)
    }

    override fun onDestroy() {
        ActivityBridge.detach(this)
        BrowserManager.detachLayer(this)
        webView?.destroy()
        super.onDestroy()
    }

    /** 注入到渲染层的 window.PromaAndroid（仅本机界面页面可见；外部网页一律交给系统浏览器打开） */
    inner class JsBridge {
        @JavascriptInterface fun getConnection(): String {
            val s = CoreService.core(this@MainActivity).state.value as? NodeCore.State.Ready ?: return "{}"
            return JSONObject().put("serverUrl", "http://127.0.0.1:${s.port}").put("token", s.token).toString()
        }
        @JavascriptInterface fun openExternal(url: String) { runOnUiThread { SystemHandlers.openExternal(this@MainActivity, url) } }
        @JavascriptInterface fun notify(title: String, body: String) {
            Notifications.show(this@MainActivity, JSONObject().put("title", title).put("body", body).put("channel", Notifications.CH_AGENT))
        }
        @JavascriptInterface fun getInsets(): String = lastInsetsJson
        @JavascriptInterface fun exitApp() { runOnUiThread { moveTaskToBack(true) } }
        @JavascriptInterface fun setSystemBars(background: String, dark: Boolean) { runOnUiThread { applySystemBars(background, dark) } }
        @JavascriptInterface fun haptic(kind: String) { runOnUiThread { root.performHapticFeedback(if (kind == "long") android.view.HapticFeedbackConstants.LONG_PRESS else android.view.HapticFeedbackConstants.KEYBOARD_TAP) } }
        @JavascriptInterface fun setVisible(visible: Boolean) { HostRpcServer.emit("app.visibility", mapOf("visible" to visible)) }
        @JavascriptInterface fun restartCore() { runOnUiThread { CoreService.restart(this@MainActivity) } }
        @JavascriptInterface fun getInfo(): String = JSONObject()
            .put("version", BuildConfig.VERSION_NAME).put("promaVersion", BuildConfig.PROMA_VERSION)
            .put("sdk", Build.VERSION.SDK_INT).put("device", "${Build.MANUFACTURER} ${Build.MODEL}")
            .put("abi", Build.SUPPORTED_ABIS.firstOrNull()).toString()
    }

    companion object { private const val TAG = "PromaMain"; private const val COVER_MIN_MS = 2000L; private const val STATUS_FADE_DELAY_MS = 600L; private const val STATUS_FADE_MS = 500L; private const val CROSSFADE_MS = 350L }
}
