package ai.proma.android

import android.app.Application
import android.webkit.WebView
import ai.proma.android.browser.BrowserHandlers
import ai.proma.android.core.NodeCore
import ai.proma.android.host.HostRpcServer
import ai.proma.android.host.SystemHandlers
import ai.proma.android.system.CalendarHandlers
import ai.proma.android.system.CoreService
import ai.proma.android.system.Notifications
import ai.proma.android.system.SchedulerHandlers

class PromaApplication : Application() {
    override fun onCreate() {
        super.onCreate()
        Notifications.createChannels(this)
        if (BuildConfig.DEBUG) WebView.setWebContentsDebuggingEnabled(true)
        SystemHandlers.register(this)
        CalendarHandlers.register(this)
        SchedulerHandlers.register(this)
        BrowserHandlers.register(this)
        HostRpcServer.register("core.setActiveTasks") { p -> CoreService.setActiveTasks(this, p.optInt("count")); true }
        HostRpcServer.start(NodeCore.HOST_SOCKET_NAME)
    }
}
