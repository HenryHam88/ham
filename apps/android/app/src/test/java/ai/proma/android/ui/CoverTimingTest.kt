package ai.proma.android.ui

import org.junit.Assert.assertEquals
import org.junit.Test

class CoverTimingTest {
    @Test fun waitsFullTimeBeforeFirstFrame() = assertEquals(2000L, CoverTiming.remaining(2000, 0, 123456))
    @Test fun fastCoreStillHoldsUntil2s() = assertEquals(1500L, CoverTiming.remaining(2000, 10_000, 10_500))
    @Test fun slowCoreReleasesImmediately() = assertEquals(0L, CoverTiming.remaining(2000, 10_000, 15_000))
    @Test fun exactBoundary() = assertEquals(0L, CoverTiming.remaining(2000, 10_000, 12_000))
    @Test fun statusFadeDelay() = assertEquals(100L, CoverTiming.remaining(600, 1000, 1500))
}
