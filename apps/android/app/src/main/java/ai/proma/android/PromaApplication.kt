package ai.proma.android

import android.app.Application
import ai.proma.android.browser.BrowserHandlers
import ai.proma.android.core.NodeCore
import ai.proma.android.host.HostRpcServer
import ai.proma.android.host.SystemHandlers
import ai.proma.android.system.CalendarHandlers
import ai.proma.android.system.PlanningSyncHandlers
import ai.proma.android.system.CoreService
import ai.proma.android.system.Notifications
import ai.proma.android.system.SchedulerHandlers

class PromaApplication : Application() {
    override fun onCreate() {
        super.onCreate()
        Notifications.createChannels(this)
        ai.proma.android.system.BackgroundGuard.install(this)
        // 注意：不要在这里触碰 WebView（会同步加载 WebView 提供者，慢设备上导致启动 ANR）；
        // 调试开关由 Agent 浏览器首次使用时（browser.devtoolsSocket）或 Debug 包的 MainActivity 打开。
        SystemHandlers.register(this)
        ai.proma.android.host.MediaHandlers.register(this)
        ai.proma.android.host.PdfExportHandlers.register(this)
        CalendarHandlers.register(this)
        PlanningSyncHandlers.register(this)
        SchedulerHandlers.register(this)
        BrowserHandlers.register(this)
        ai.proma.android.system.AndroidSettingsHandlers.register(this)
        HostRpcServer.register("core.setActiveTasks") { p -> CoreService.setActiveTasks(this, p.optInt("count")); true }
        HostRpcServer.register("core.setSubagentProgress") { p ->
            CoreService.setSubagentProgress(this, ai.proma.android.system.SubagentProgress(p.optInt("running"), p.optInt("done"), p.optInt("total"))); true
        }
        HostRpcServer.start(NodeCore.HOST_SOCKET_NAME)
    }
}
