package ai.proma.android.system

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class SubagentProgressTest {
    @Test fun activeOnlyWhileUnfinished() {
        assertFalse(SubagentProgress(0, 0, 0).active)
        assertTrue(SubagentProgress(3, 2, 10).active)
        assertFalse(SubagentProgress(0, 10, 10).active)
    }

    @Test fun describesRunningAndQueued() {
        assertEquals("子代理运行中：完成 2/10，进行中 3 个", SubagentProgress.describe(SubagentProgress(3, 2, 10)))
        assertEquals("子代理排队中：完成 2/10", SubagentProgress.describe(SubagentProgress(0, 2, 10)))
    }
}
