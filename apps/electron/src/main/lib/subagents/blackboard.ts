/**
 * 共享笔记板：同一次运行的子代理互相可见的发现（避免重复劳动）。
 *
 * 只存短条目（主题 + 内容 + 来源），按主题去重合并；读取时可按关键词过滤、只看某条之后的新条目。
 * 内容随运行检查点持久化，应用被杀后继续运行时仍在。
 */

export interface BlackboardEntry {
  seq: number
  taskId: string
  topic: string
  note: string
  sources?: string[]
  at: number
}

const MAX_ENTRIES = 2000
const MAX_NOTE = 1200
const MAX_TOPIC = 120

export class Blackboard {
  private entries: BlackboardEntry[] = []
  private seq = 0

  constructor(initial?: BlackboardEntry[]) {
    if (initial?.length) {
      this.entries = initial.slice(-MAX_ENTRIES)
      this.seq = Math.max(0, ...this.entries.map((e) => e.seq))
    }
  }

  get size(): number { return this.entries.length }

  write(taskId: string, topic: string, note: string, sources?: string[]): BlackboardEntry {
    const t = topic.trim().slice(0, MAX_TOPIC) || '未分类'
    const n = note.trim().slice(0, MAX_NOTE)
    if (!n) throw new Error('note 不能为空')
    // 同一子代理对同一主题重复写：覆盖旧条目
    const existing = this.entries.findIndex((e) => e.taskId === taskId && e.topic === t)
    const entry: BlackboardEntry = { seq: ++this.seq, taskId, topic: t, note: n, ...(sources?.length ? { sources: sources.slice(0, 10) } : {}), at: Date.now() }
    if (existing >= 0) this.entries.splice(existing, 1)
    this.entries.push(entry)
    if (this.entries.length > MAX_ENTRIES) this.entries.splice(0, this.entries.length - MAX_ENTRIES)
    return entry
  }

  /** 读取：query 为空返回最新 limit 条；有 query 时按主题/内容包含任一关键词过滤 */
  read(opts: { query?: string; sinceSeq?: number; limit?: number; excludeTask?: string } = {}): BlackboardEntry[] {
    const limit = Math.min(Math.max(opts.limit ?? 30, 1), 100)
    const terms = (opts.query ?? '').toLowerCase().split(/[\s,，、]+/).filter((x) => x.length > 0)
    const out = this.entries.filter((e) => {
      if (opts.sinceSeq != null && e.seq <= opts.sinceSeq) return false
      if (opts.excludeTask && e.taskId === opts.excludeTask) return false
      if (terms.length === 0) return true
      const hay = `${e.topic}\n${e.note}`.toLowerCase()
      return terms.some((t) => hay.includes(t))
    })
    return out.slice(-limit)
  }

  /** 给子代理看的文本 */
  format(entries: BlackboardEntry[]): string {
    if (entries.length === 0) return '（笔记板上还没有相关条目）'
    return entries.map((e) => `#${e.seq} [${e.topic}] (by ${e.taskId}) ${e.note}${e.sources?.length ? `\n  来源: ${e.sources.join(' ')}` : ''}`).join('\n')
  }

  toJSON(): BlackboardEntry[] { return this.entries }
}
