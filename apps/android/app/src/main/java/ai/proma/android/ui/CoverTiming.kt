package ai.proma.android.ui

/** 启动封面计时（纯函数，便于单测）：从封面第一帧起算，最短停留与状态淡入延迟 */
object CoverTiming {
    /** 距离「封面已显示 [minMs]」还差多少毫秒；第一帧还没画出（[shownAt] = 0）时按整段计，避免提前放行 */
    fun remaining(minMs: Long, shownAt: Long, now: Long): Long =
        if (shownAt == 0L) minMs else (minMs - (now - shownAt)).coerceAtLeast(0L)
}
