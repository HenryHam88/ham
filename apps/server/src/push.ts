/**
 * 离线推送：当没有设备在前台时，把"任务完成 / 需要你确认"推送到手机。
 *
 * 不依赖 Google Firebase（需要自建 Firebase 项目、国内不可用），
 * 而是支持：
 *   - ntfy（开源推送，手机装 ntfy App 订阅主题即可；可用 ntfy.sh 或自建）
 *   - 通用 Webhook（可接 Bark、Server 酱、企业微信机器人等）
 * 另外 Proma 自带的飞书/钉钉/微信/Slack Bridge 本身也能把结果发回聊天软件。
 */
import type { ServerConfig } from './config'
import { log } from './log'

interface PushMessage { title: string; body: string; tags?: string; priority?: number }

const recent = new Map<string, number>()

export function createPusher(config: ServerConfig) {
  const enabled = Boolean(config.push.ntfyUrl || config.push.webhookUrl)

  async function push(msg: PushMessage, dedupeKey?: string): Promise<void> {
    if (!enabled) return
    if (dedupeKey) {
      const last = recent.get(dedupeKey) ?? 0
      if (Date.now() - last < 30_000) return
      recent.set(dedupeKey, Date.now())
      if (recent.size > 500) recent.clear()
    }
    const tasks: Promise<unknown>[] = []
    if (config.push.ntfyUrl) {
      const headers: Record<string, string> = {
        Title: encodeHeader(msg.title),
        Tags: msg.tags ?? 'robot',
        Priority: String(msg.priority ?? 3),
      }
      if (config.push.ntfyToken) headers.Authorization = `Bearer ${config.push.ntfyToken}`
      tasks.push(fetch(config.push.ntfyUrl, { method: 'POST', body: msg.body || msg.title, headers }))
    }
    if (config.push.webhookUrl) {
      tasks.push(fetch(config.push.webhookUrl, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ title: msg.title, body: msg.body, text: `${msg.title}\n${msg.body}` }) }))
    }
    const results = await Promise.allSettled(tasks)
    for (const r of results) if (r.status === 'rejected') log.warn('[推送] 发送失败:', r.reason)
  }

  function findType(value: unknown, depth = 0): string | undefined {
    if (!value || typeof value !== 'object' || depth > 3) return undefined
    const t = (value as { type?: unknown }).type
    if (typeof t === 'string' && /^(permission_request|ask_user_request|exit_plan_mode_request)$/.test(t)) return t
    for (const v of Object.values(value as Record<string, unknown>)) {
      const found = findType(v, depth + 1)
      if (found) return found
    }
    return undefined
  }

  return {
    enabled,
    push,
    onEvent(channel: string, args: unknown[], anyVisible: boolean): void {
      if (!enabled || (config.push.onlyWhenAway && anyVisible)) return
      const payload = args[0] as { sessionId?: string; stoppedByUser?: boolean; error?: string; triggeredBy?: unknown } | undefined
      if (channel === 'agent:stream:complete') {
        if (payload?.stoppedByUser) return
        void push({ title: 'Proma：任务已完成', body: '你的 Agent 任务已运行结束，打开 App 查看结果。', tags: 'white_check_mark' }, `done:${payload?.sessionId}`)
      } else if (channel === 'agent:stream:error') {
        void push({ title: 'Proma：任务出错', body: String(payload?.error ?? '').slice(0, 200), tags: 'warning', priority: 4 }, `err:${payload?.sessionId}`)
      } else if (channel === 'agent:stream:event') {
        const t = findType(payload)
        if (t) {
          const label = t === 'permission_request' ? 'Agent 请求执行权限' : t === 'ask_user_request' ? 'Agent 有问题需要你回答' : 'Agent 计划待你确认'
          void push({ title: `Proma：${label}`, body: '打开 App 处理，任务正在等待你。', tags: 'raising_hand', priority: 4 }, `${t}:${payload?.sessionId}`)
        }
      }
    },
    onNotice(kind: string, payload: unknown, anyVisible: boolean): void {
      if (!enabled || kind !== 'notification' || (config.push.onlyWhenAway && anyVisible)) return
      const p = payload as { title?: string; body?: string }
      void push({ title: p.title ?? 'Proma', body: p.body ?? '' })
    },
  }
}

function encodeHeader(value: string): string {
  // HTTP 头只能是 ASCII；ntfy 支持 RFC 2047 编码
  return /^[\x20-\x7e]*$/.test(value) ? value : `=?UTF-8?B?${Buffer.from(value).toString('base64')}?=`
}
