package ai.proma.android.browser

import android.content.Context

/** Agent 浏览器（WebView 自动化）宿主能力，M4 实现；见 BrowserManager.kt */
object BrowserHandlers {
    fun register(ctx: Context) {
        BrowserManager.registerRpc(ctx.applicationContext)
    }
}
