package ai.proma.android.core

import android.content.Context
import android.net.ConnectivityManager
import android.net.LinkProperties
import android.net.Network
import android.util.Log
import java.io.File
import java.net.Inet6Address
import java.net.InetAddress

/**
 * 网络配置同步到工具前缀：
 *  - `$PREFIX/etc/resolv.conf`：按手机当前网络的真实 DNS 生成（网络切换时自动更新），后面追加国内外公共 DNS 兜底。
 *    前缀里的 bionic 程序（curl/git/node）走系统 netd 解析，不依赖此文件；但 c-ares/dig/nslookup、Node 的 dns.resolve*
 *    以及 Ubuntu（proot，glibc）都读 resolv.conf，所以必须与系统一致（Termux 自带的只有 8.8.8.8，国内网络常不可用）。
 *  - `$HOME/.curlrc`：默认连接超时（避免网络不通时 curl 无限等待）；用户已有的 .curlrc 不覆盖。
 */
object NetworkConfig {
    private const val TAG = "PromaNet"
    /** 兜底：阿里 / 腾讯 DNSPod（国内可用）→ Cloudflare / Google（海外） */
    val FALLBACK_DNS = listOf("223.5.5.5", "119.29.29.29", "1.1.1.1", "8.8.8.8")
    private const val MAX_NAMESERVERS = 6
    @Volatile private var registered = false

    /** 生成 resolv.conf 内容（纯函数，单测覆盖） */
    fun renderResolvConf(system: List<String>, searchDomains: String? = null): String {
        val servers = LinkedHashSet<String>()
        for (s in system) {
            val v = s.trim()
            // 链路本地 IPv6（fe80::/10，带 %接口）在 proot/glibc 下不可用；空/回环也跳过
            if (v.isEmpty() || v.startsWith("127.") || v == "::1" || v.lowercase().startsWith("fe80") || v.contains('%')) continue
            servers.add(v)
        }
        val sys = servers.size
        servers.addAll(FALLBACK_DNS)
        val sb = StringBuilder()
        sb.append("# 由 Proma 根据手机当前网络自动生成（系统 DNS ").append(sys).append(" 个 + 公共 DNS 兜底），网络变化时会覆盖\n")
        if (!searchDomains.isNullOrBlank()) sb.append("search ").append(searchDomains.trim().replace(',', ' ')).append('\n')
        servers.take(MAX_NAMESERVERS).forEach { sb.append("nameserver ").append(it).append('\n') }
        sb.append("options timeout:2 attempts:2 rotate\n")
        return sb.toString()
    }

    private fun systemDns(ctx: Context): Pair<List<String>, String?> = try {
        val cm = ctx.getSystemService(ConnectivityManager::class.java)
        val lp: LinkProperties? = cm?.activeNetwork?.let { cm.getLinkProperties(it) }
        Pair(lp?.dnsServers?.map { addr(it) } ?: emptyList(), lp?.domains)
    } catch (e: Exception) {
        Log.w(TAG, "读取系统 DNS 失败", e); Pair(emptyList(), null)
    }

    private fun addr(a: InetAddress): String = if (a is Inet6Address && a.scopeId != 0) a.hostAddress ?: "" else (a.hostAddress ?: "")

    /** 写入前缀与（已安装时）Ubuntu 的 resolv.conf；原子替换 */
    @Synchronized
    fun apply(ctx: Context) {
        val (dns, domains) = systemDns(ctx)
        val text = renderResolvConf(dns, domains)
        val prefix = Paths.prefix(ctx)
        if (File(prefix, "etc").isDirectory) writeAtomic(File(prefix, "etc/resolv.conf"), text)
        val ubuntu = File(Paths.dataDir(ctx), "ubuntu")
        if (File(ubuntu, ".proma-installed").exists()) {
            val etc = File(ubuntu, "etc")
            // Ubuntu 的 /etc/resolv.conf 可能是指向 systemd-resolved 的符号链接，先删除再写普通文件
            val f = File(etc, "resolv.conf")
            try { if (java.nio.file.Files.isSymbolicLink(f.toPath())) f.delete() } catch (_: Exception) {}
            if (etc.isDirectory) writeAtomic(f, text)
        }
        val home = Paths.home(ctx)
        val curlrc = File(home, ".curlrc")
        if (home.isDirectory && !curlrc.exists()) {
            writeAtomic(curlrc, "# Proma 默认：连接超时 20 秒；30 秒内速度低于 1 B/s 视为卡死（可自行修改，本文件存在时不再覆盖）\nconnect-timeout = 20\nspeed-limit = 1\nspeed-time = 30\n")
        }
    }

    private fun writeAtomic(f: File, text: String) {
        try {
            val tmp = File(f.parentFile, ".${f.name}.tmp")
            tmp.writeText(text)
            if (!tmp.renameTo(f)) { f.writeText(text); tmp.delete() }
        } catch (e: Exception) { Log.w(TAG, "写入 ${f.absolutePath} 失败", e) }
    }

    /**
     * 默认网络切换判定（纯逻辑，单测覆盖）：从一个网络换到另一个（Wi-Fi ↔ 5G、VPN 重建）或默认网络丢失时
     * 返回原因；首次获得网络、同一网络重复回调返回 null。
     */
    class ChangeTracker {
        private var current: String? = null
        private var seen = false
        @Synchronized fun onAvailable(id: String): String? {
            val prev = current
            current = id
            val first = !seen
            seen = true
            return if (!first && prev != id) (if (prev == null) "reconnected" else "switched") else null
        }
        @Synchronized fun onLost(id: String): String? {
            if (current != id) return null
            current = null
            return "lost"
        }
    }

    private val tracker = ChangeTracker()

    private fun notifyCore(reason: String) {
        Log.i(TAG, "默认网络变化：$reason，通知内核让进行中的模型请求重试")
        try { ai.proma.android.host.HostRpcServer.emit("network.changed", mapOf("reason" to reason)) } catch (_: Exception) {}
    }

    /** 注册网络变化回调（进程内一次）；DNS 变化时重写；默认网络切换/丢失时通知内核 */
    fun watch(ctx: Context) {
        if (registered) return
        val app = ctx.applicationContext
        try {
            val cm = app.getSystemService(ConnectivityManager::class.java) ?: return
            cm.registerDefaultNetworkCallback(object : ConnectivityManager.NetworkCallback() {
                override fun onLinkPropertiesChanged(network: Network, linkProperties: LinkProperties) { apply(app) }
                override fun onAvailable(network: Network) {
                    apply(app)
                    tracker.onAvailable(network.toString())?.let { notifyCore(it) }
                }
                override fun onLost(network: Network) { tracker.onLost(network.toString())?.let { notifyCore(it) } }
            })
            registered = true
        } catch (e: Exception) { Log.w(TAG, "注册网络回调失败", e) }
    }
}
