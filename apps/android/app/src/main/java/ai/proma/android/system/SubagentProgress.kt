package ai.proma.android.system

/**
 * 子代理运行进度（来自内核 core.setSubagentProgress）。
 * running 含排队中以外的进行中数量；done 为已结束（完成 / 失败 / 停止）数量。
 */
data class SubagentProgress(val running: Int, val done: Int, val total: Int) {
    /** 还有子代理没结束 */
    val active: Boolean get() = total > 0 && done < total

    companion object {
        fun describe(p: SubagentProgress): String =
            if (p.running > 0) "子代理运行中：完成 ${p.done}/${p.total}，进行中 ${p.running} 个"
            else "子代理排队中：完成 ${p.done}/${p.total}"
    }
}
