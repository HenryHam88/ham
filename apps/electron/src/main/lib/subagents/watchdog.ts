/**
 * 运行看门狗（纯逻辑）：只看进度、工具调用签名和用量这类轻量数据，不读完整对话，几乎不花 token。
 *
 * 检测：
 *  - stuck     长时间没有任何进展（流式数据 / 工具结果）→ 重新分配（中止本次尝试，从头再跑）；多次卡住 → 停止
 *  - timeout   单个子代理运行超过时限 → 停止（可重跑）
 *  - loop      同一个工具调用（同名同参）反复出现 → 先提醒子代理换思路，仍重复 → 停止
 *  - drift     最近几次搜索词与任务说明几乎无关 → 提醒子代理回到任务
 *  - burn_rate 每分钟 token 消耗超过阈值 → 降并发（全力模式只告警）
 *  - budget    单个子代理 / 整次运行 token 超预算 → 停止
 *  - duplicate 任务说明高度重复、或大量相同搜索 → 告诉主 Agent
 */
import type { WatchdogWarning } from '@proma/shared'

export interface ToolSignature { name: string; key: string; text?: string; at: number }

export interface WatchedTask {
  id: string
  status: string
  brief: string
  voteGroup?: string
  startedAt?: number
  lastProgressAt?: number
  attemptsStuck: number
  tokens: number
  tools: ToolSignature[]
}

export interface WatchdogConfig {
  stuckMs: number
  timeoutMs: number
  perTaskTokenBudget: number
  burnRatePerMinute: number
  runTokenBudget: number
  fullPower: boolean
}

export interface WatchdogAction extends WatchdogWarning {
  /** loop / drift 提醒：注入给子代理的话 */
  nudge?: string
}

/** 字符二元组 Jaccard 相似度（中英文都适用） */
export function similarity(a: string, b: string): number {
  const grams = (s: string): Set<string> => {
    const t = s.toLowerCase().replace(/[\s\p{P}]+/gu, '')
    const out = new Set<string>()
    for (let i = 0; i < t.length - 1; i++) out.add(t.slice(i, i + 2))
    if (t.length === 1) out.add(t)
    return out
  }
  const A = grams(a)
  const B = grams(b)
  if (A.size === 0 || B.size === 0) return 0
  let inter = 0
  for (const g of A) if (B.has(g)) inter++
  return inter / (A.size + B.size - inter)
}

/** 关键词覆盖度：搜索词中有多少二元组出现在任务说明里（对短搜索词比 Jaccard 更稳） */
export function coverage(query: string, brief: string): number {
  const t = query.toLowerCase().replace(/[\s\p{P}]+/gu, '')
  const b = brief.toLowerCase().replace(/[\s\p{P}]+/gu, '')
  if (t.length < 2) return 1
  let hit = 0
  let total = 0
  for (let i = 0; i < t.length - 1; i++) { total++; if (b.includes(t.slice(i, i + 2))) hit++ }
  return total === 0 ? 1 : hit / total
}

export function findDuplicateBriefs(tasks: Array<{ id: string; brief: string; voteGroup?: string }>, threshold = 0.9): Array<[string, string]> {
  const out: Array<[string, string]> = []
  // 任务很多时只比较前 200 个，避免 O(n²) 卡顿
  const list = tasks.slice(0, 200)
  for (let i = 0; i < list.length; i++) {
    for (let j = i + 1; j < list.length; j++) {
      const x = list[i]!
      const y = list[j]!
      if (x.voteGroup && x.voteGroup === y.voteGroup) continue
      if (similarity(x.brief, y.brief) >= threshold) out.push([x.id, y.id])
    }
  }
  return out
}

export class Watchdog {
  private issued = new Set<string>()
  private tokenSamples: Array<{ at: number; total: number }> = []
  private lastBurnWarnAt = -Infinity

  constructor(private cfg: WatchdogConfig) {}

  updateConfig(cfg: Partial<WatchdogConfig>): void { this.cfg = { ...this.cfg, ...cfg } }

  private once(key: string): boolean {
    if (this.issued.has(key)) return false
    this.issued.add(key)
    return true
  }

  /** 每 2 秒左右调用一次 */
  check(tasks: WatchedTask[], runTokens: number, now = Date.now(), webStats?: { searches: number; duplicates: number }): WatchdogAction[] {
    const actions: WatchdogAction[] = []
    const c = this.cfg

    for (const t of tasks) {
      if (t.status !== 'running' && t.status !== 'retrying') continue
      // 超时
      if (t.startedAt && c.timeoutMs > 0 && now - t.startedAt > c.timeoutMs) {
        actions.push({ kind: 'timeout', taskId: t.id, action: 'stop', message: `子代理 ${t.id} 运行超过 ${Math.round(c.timeoutMs / 60000)} 分钟，已停止（可重跑）`, at: now })
        continue
      }
      // token 预算
      if (c.perTaskTokenBudget > 0 && t.tokens > c.perTaskTokenBudget) {
        actions.push({ kind: 'budget', taskId: t.id, action: 'stop', message: `子代理 ${t.id} 已用 ${t.tokens} token，超过单个上限 ${c.perTaskTokenBudget}，已停止`, at: now })
        continue
      }
      // 卡住（退避等待中的不算）
      if (t.status === 'running' && t.lastProgressAt && now - t.lastProgressAt > c.stuckMs) {
        if (t.attemptsStuck >= 2) {
          actions.push({ kind: 'stuck', taskId: t.id, action: 'stop', message: `子代理 ${t.id} 多次卡住无进展，已停止`, at: now })
        } else {
          actions.push({ kind: 'stuck', taskId: t.id, action: 'reassign', message: `子代理 ${t.id} 超过 ${Math.round(c.stuckMs / 1000)} 秒无进展，已重新分配`, at: now })
        }
        continue
      }
      // 原地打转：同名同参工具调用
      const recent = t.tools.slice(-8)
      const counts = new Map<string, number>()
      for (const s of recent) counts.set(`${s.name}|${s.key}`, (counts.get(`${s.name}|${s.key}`) ?? 0) + 1)
      const worst = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]
      if (worst && worst[1] >= 5) {
        actions.push({ kind: 'loop', taskId: t.id, action: 'stop', message: `子代理 ${t.id} 反复调用同一个工具（${worst[0].split('|')[0]} ×${worst[1]}），已停止`, at: now })
        continue
      }
      if (worst && worst[1] >= 3 && this.once(`loop:${t.id}:${worst[0]}`)) {
        actions.push({
          kind: 'loop', taskId: t.id, action: 'warn', at: now,
          message: `子代理 ${t.id} 在重复调用 ${worst[0].split('|')[0]}，已提醒换思路`,
          nudge: `[看门狗] 你已经用相同参数调用 ${worst[0].split('|')[0]} ${worst[1]} 次，结果不会变。换一个思路或参数；如果信息已经够了，立刻调用 submit_result 交付。`,
        })
      }
      // 跑偏：最近 4 次搜索词与任务说明几乎无关
      const searches = t.tools.filter((s) => s.name === 'WebSearch' && s.text).slice(-4)
      if (searches.length >= 4 && searches.every((s) => coverage(s.text!, t.brief) < 0.15) && this.once(`drift:${t.id}:${t.tools.length >> 3}`)) {
        actions.push({
          kind: 'drift', taskId: t.id, action: 'warn', at: now,
          message: `子代理 ${t.id} 最近的搜索与任务说明关系不大，已提醒回到任务`,
          nudge: `[看门狗] 你最近的搜索（${searches.map((s) => s.text).join('；').slice(0, 200)}）似乎偏离了任务说明。重新阅读你的任务，只做任务要求的部分。`,
        })
      }
    }

    // 运行级：预算
    if (c.runTokenBudget > 0 && runTokens >= c.runTokenBudget && this.once('run-budget')) {
      actions.push({ kind: 'budget', action: 'stop', message: `本次运行 token 已达预算 ${c.runTokenBudget}，停止剩余子代理`, at: now })
    }
    // 运行级：消耗速度
    this.tokenSamples.push({ at: now, total: runTokens })
    while (this.tokenSamples.length > 0 && now - this.tokenSamples[0]!.at > 60_000) this.tokenSamples.shift()
    if (c.burnRatePerMinute > 0 && this.tokenSamples.length > 1) {
      const first = this.tokenSamples[0]!
      const span = Math.max(10_000, now - first.at)
      const perMin = ((runTokens - first.total) / span) * 60_000
      if (perMin > c.burnRatePerMinute && now - this.lastBurnWarnAt > 60_000) {
        this.lastBurnWarnAt = now
        actions.push({
          kind: 'burn_rate', action: c.fullPower ? 'warn' : 'throttle', at: now,
          message: `token 消耗约 ${Math.round(perMin)} / 分钟，超过设置的 ${c.burnRatePerMinute}${c.fullPower ? '（全力模式，只提醒）' : '，已降低并发'}`,
        })
      }
    }
    // 运行级：大量重复搜索
    if (webStats && webStats.duplicates >= 5 && webStats.duplicates > webStats.searches * 0.25 && this.once(`dup-search:${Math.floor(webStats.duplicates / 20)}`)) {
      actions.push({ kind: 'duplicate', action: 'warn', at: now, message: `子代理之间有 ${webStats.duplicates} 次相同的搜索（已复用结果，未重复计费）。任务拆分可能有重叠。` })
    }
    return actions
  }
}
