package ai.proma.android.system

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class BackgroundGuardTest {
    @Test fun promptsOnlyForFirstBackgroundRunWithoutWhitelist() {
        assertTrue(BackgroundGuard.shouldPrompt(activeTasks = 1, visible = false, ignoringBatteryOpt = false, alreadyPrompted = false))
        assertFalse(BackgroundGuard.shouldPrompt(0, false, false, false))
        assertFalse(BackgroundGuard.shouldPrompt(1, true, false, false))
        assertFalse(BackgroundGuard.shouldPrompt(1, false, true, false))
        assertFalse(BackgroundGuard.shouldPrompt(2, false, false, true))
    }
}
