package ai.proma.android.browser

import android.content.Context
import android.widget.FrameLayout
import ai.proma.android.ui.MainActivity

/** M4：每个标签页一个 WebView 叠加在界面上；当前阶段只登记叠加层 */
object BrowserManager {
    private var layer: FrameLayout? = null
    fun registerRpc(ctx: Context) { /* M4 */ }
    fun attachLayer(a: MainActivity, l: FrameLayout) { layer = l }
    fun detachLayer(a: MainActivity) { layer = null }
}
