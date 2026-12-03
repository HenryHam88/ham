/**
 * 安卓系统集成（内核侧）：
 *  - 运行中的 Agent 数量同步给宿主 → 前台通知文案 + 部分唤醒锁（熄屏不中断）
 *  - 应用在后台时，Agent 完成 / 出错发系统通知（点击直达会话，通知内可“停止”）
 *  - 宿主事件：通知操作按钮、应用前后台切换
 */
import { host, isAndroid } from './host-client'
import { listActiveAgentSessionSnapshots, stopAgent } from '../../../electron/src/main/lib/agent-service'
import { getShimHub, setShimHub } from '../shim/hub'
import { getSubagentManager } from '../../../electron/src/main/lib/subagents/service'

let foreground = true
let lastActive = new Map<string, string>()

function sessionTitle(s: unknown): string {
  const o = s as { title?: string; sessionTitle?: string; sessionId?: string }
  return o.title || o.sessionTitle || '会话'
}

export function startAndroidIntegration(): void {
  if (!isAndroid) return

  host.on('event:app.visibility', (d: { visible?: boolean }) => { foreground = !!d?.visible })
  host.on('event:notification.action', (d: { actionId?: string; payload?: string }) => {
    if (d?.actionId === 'stop' && d.payload) {
      try { stopAgent(JSON.parse(d.payload).sessionId) } catch { /* 忽略 */ }
    }
    // 常驻通知上的「停止任务」：停止全部运行中的 Agent
    if (d?.actionId === 'stop-all') {
      try { for (const s of listActiveAgentSessionSnapshots()) stopAgent(s.sessionId) } catch { /* 忽略 */ }
      try { getSubagentManager().stopAll() } catch { /* 忽略 */ }
    }
  })

  // 观察流式事件中的错误，后台时提醒
  const base = getShimHub()
  setShimHub({
    ...base,
    broadcast(channel, args) {
      base.broadcast(channel, args)
      if (!foreground && channel === 'agent:stream:error') {
        const payload = args[0] as { sessionId?: string; error?: string } | undefined
        void host.call('notification.show', { tag: `agent-${payload?.sessionId ?? ''}`, title: 'Agent 任务出错', body: String(payload?.error ?? '请打开 Proma 查看详情').slice(0, 200), route: payload?.sessionId ? `session:${payload.sessionId}` : undefined }).catch(() => {})
      }
    },
  })

  // 子代理进度 → 常驻通知（运行中 / 完成数与进度条）；有子代理在跑时宿主保持唤醒锁
  try {
    getSubagentManager().onProgress((p) => {
      void host.call('core.setSubagentProgress', { runs: p.runs, running: p.running, done: p.done, total: p.total, queued: p.queued }).catch(() => {})
    })
  } catch (error) {
    console.warn('[安卓] 子代理进度通知不可用:', error)
  }

  const timer = setInterval(() => {
    let snapshots: unknown[] = []
    try { snapshots = listActiveAgentSessionSnapshots() as unknown[] } catch { return }
    const now = new Map<string, string>()
    for (const s of snapshots) {
      const id = (s as { sessionId?: string }).sessionId
      if (id) now.set(id, sessionTitle(s))
    }
    if (now.size !== lastActive.size) void host.call('core.setActiveTasks', { count: now.size }).catch(() => {})
    for (const [id, title] of lastActive) {
      if (!now.has(id) && !foreground) {
        void host.call('notification.show', { tag: `agent-${id}`, title: 'Agent 任务已完成', body: title, route: `session:${id}` }).catch(() => {})
      }
    }
    for (const [id, title] of now) {
      if (!lastActive.has(id) && !foreground) {
        void host.call('notification.show', { tag: `agent-run-${id}`, title: 'Agent 正在后台运行', body: title, silent: true, route: `session:${id}`, actions: [{ id: 'stop', title: '停止' }], payload: { sessionId: id } }).catch(() => {})
      }
    }
    lastActive = now
  }, 2000)
  timer.unref()
}
