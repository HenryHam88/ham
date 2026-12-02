package ai.proma.android.system

import android.app.PendingIntent
import android.content.Intent
import android.os.Build
import android.service.quicksettings.TileService
import ai.proma.android.ui.MainActivity

/** 快捷设置磁贴：一键打开 Proma 并新建 Agent 会话（替代桌面版快速任务窗口） */
class QuickTaskTileService : TileService() {
    override fun onClick() {
        val i = Intent(this, MainActivity::class.java).putExtra("route", "new:agent").addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        if (Build.VERSION.SDK_INT >= 34) {
            startActivityAndCollapse(PendingIntent.getActivity(this, 0, i, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT))
        } else {
            @Suppress("DEPRECATION", "StartActivityAndCollapseDeprecated")
            startActivityAndCollapse(i)
        }
    }
}
