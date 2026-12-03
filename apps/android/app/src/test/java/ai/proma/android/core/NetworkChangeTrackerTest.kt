package ai.proma.android.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class NetworkChangeTrackerTest {
    @Test fun firstNetworkIsNotAChange() {
        val t = NetworkConfig.ChangeTracker()
        assertNull(t.onAvailable("100"))
        assertNull(t.onAvailable("100"))
    }
    @Test fun switchLossAndReconnect() {
        val t = NetworkConfig.ChangeTracker()
        t.onAvailable("100")
        assertEquals("switched", t.onAvailable("101"))   // Wi-Fi → 5G / VPN 重建
        assertNull(t.onLost("100"))                       // 旧网络的迟到 onLost 不算
        assertEquals("lost", t.onLost("101"))
        assertEquals("reconnected", t.onAvailable("102"))
    }
}
