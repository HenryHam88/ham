/**
 * 分层汇总（map-reduce）：结果很多时，先每批（默认 10 份）汇总成一份中间摘要，
 * 中间摘要仍多就再汇总一层，最后合成一份总摘要。主 Agent 只看总摘要 + 精简索引，
 * 不会被几百份长结果撑爆上下文；需要细节时用 subagent_results 工具按需取原文。
 */
import type { SubagentResult } from '@proma/shared'
import { extractJsonObject } from './result-schema'
import type { LlmCaller, LlmTarget, LlmUsage } from './llm'

export interface AggregateItem {
  id: string
  title: string
  status: string
  result?: SubagentResult
  qa?: string
  error?: string
}

export interface AggregateOptions {
  goal: string
  call?: LlmCaller
  target?: LlmTarget
  batchSize?: number
  /** 低于此字数直接把结果交给主 Agent，不调用模型 */
  directMaxChars?: number
  concurrency?: number
  signal?: AbortSignal
  onProgress?: (text: string) => void
}

export interface AggregateOutput {
  mode: 'direct' | 'map-reduce' | 'fallback'
  text: string
  levels: number
  usage: { input: number; output: number }
}

export function formatItem(it: AggregateItem, maxConclusion = 1500): string {
  if (!it.result) return `### ${it.id} ${it.title}\n状态：${it.status}${it.error ? `（${it.error}）` : ''}`
  const r = it.result
  return [
    `### ${it.id} ${it.title}`,
    `结论：${r.conclusion.slice(0, maxConclusion)}`,
    r.answer ? `答案：${r.answer}` : '',
    r.evidence.length ? `证据：\n${r.evidence.slice(0, 8).map((e) => `- ${e}`).join('\n')}` : '',
    r.sources.length ? `来源：${r.sources.slice(0, 8).join(' ')}` : '',
    `置信度：${r.confidence}${it.qa ? ` · 质检：${it.qa}` : ''}`,
  ].filter(Boolean).join('\n')
}

const MAP_SYSTEM = [
  'You merge several subagent results into one intermediate summary for a coordinator.',
  'Keep every distinct, decision-relevant finding; merge duplicates; keep numbers exact; keep the source URLs/paths that support each finding.',
  'Flag conflicts between results explicitly. Never add facts that are not in the results.',
  'Reply with ONLY JSON: {"summary":"...","key_findings":["finding (source)"],"conflicts":["..."],"gaps":["what is missing or failed"],"sources":["..."]}',
].join('\n')

const FINAL_SYSTEM = [
  'You write the final consolidated report of a multi-subagent run for the coordinating agent.',
  'Answer the overall goal using only the provided summaries. Structure: key conclusions first, then supporting findings with sources, then conflicts/uncertainties and gaps.',
  'Keep exact numbers and cite sources inline as URLs/paths. Be complete but concise (under ~1200 words). Write in the language of the goal.',
].join('\n')

interface PartialSummary { summary: string; key_findings: string[]; conflicts: string[]; gaps: string[]; sources: string[] }

function toPartial(text: string): PartialSummary {
  const o = extractJsonObject(text) as Record<string, unknown> | undefined
  const arr = (v: unknown): string[] => (Array.isArray(v) ? v.map(String).filter(Boolean) : [])
  if (!o) return { summary: text.slice(0, 4000), key_findings: [], conflicts: [], gaps: [], sources: [] }
  return { summary: String(o.summary ?? ''), key_findings: arr(o.key_findings), conflicts: arr(o.conflicts), gaps: arr(o.gaps), sources: arr(o.sources) }
}

function formatPartial(p: PartialSummary, i: number): string {
  return [`## 摘要 ${i + 1}`, p.summary, p.key_findings.length ? `要点：\n${p.key_findings.map((x) => `- ${x}`).join('\n')}` : '', p.conflicts.length ? `冲突：${p.conflicts.join('；')}` : '', p.gaps.length ? `缺口：${p.gaps.join('；')}` : '', p.sources.length ? `来源：${p.sources.slice(0, 20).join(' ')}` : ''].filter(Boolean).join('\n')
}

async function mapLimit<T, R>(items: T[], limit: number, fn: (t: T, i: number) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length)
  let next = 0
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) { const i = next++; out[i] = await fn(items[i] as T, i) }
  }))
  return out
}

export function chunk<T>(arr: T[], size: number): T[][] {
  const out: T[][] = []
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size))
  return out
}

export async function aggregateResults(items: AggregateItem[], opts: AggregateOptions): Promise<AggregateOutput> {
  const batchSize = Math.max(2, opts.batchSize ?? 10)
  const direct = items.map((it) => formatItem(it)).join('\n\n')
  const usage = { input: 0, output: 0 }
  if (direct.length <= (opts.directMaxChars ?? 14_000) || !opts.call || !opts.target) {
    if (direct.length <= (opts.directMaxChars ?? 14_000)) return { mode: 'direct', text: direct, levels: 0, usage }
    // 没有可用模型：截断兜底
    return { mode: 'fallback', text: items.map((it) => formatItem(it, 300)).join('\n\n').slice(0, 30_000), levels: 0, usage }
  }
  const call = opts.call
  const target = opts.target
  const add = (u: LlmUsage): void => { usage.input += u.input; usage.output += u.output }
  try {
    // 第一层：每批原始结果 → 中间摘要
    let level = 1
    let texts = chunk(items, batchSize).map((b) => b.map((it) => formatItem(it, 1200)).join('\n\n'))
    let partials: string[] = []
    for (;;) {
      const total = texts.length
      let done = 0
      opts.onProgress?.(`分层汇总：第 ${level} 层，${total} 批`)
      const parts = await mapLimit(texts, opts.concurrency ?? 4, async (t) => {
        const out = await call(target, { system: MAP_SYSTEM, userMessage: `<goal>\n${opts.goal}\n</goal>\n\n<results>\n${t.slice(0, 60_000)}\n</results>`, signal: opts.signal })
        add(out.usage)
        done++
        opts.onProgress?.(`分层汇总：第 ${level} 层 ${done}/${total}`)
        return toPartial(out.content)
      })
      partials = parts.map(formatPartial)
      if (partials.length <= batchSize) break
      texts = chunk(partials, batchSize).map((b) => b.join('\n\n'))
      level++
    }
    opts.onProgress?.('分层汇总：生成总摘要')
    const final = await call(target, { system: FINAL_SYSTEM, userMessage: `<goal>\n${opts.goal}\n</goal>\n\n<summaries>\n${partials.join('\n\n').slice(0, 80_000)}\n</summaries>`, signal: opts.signal })
    add(final.usage)
    return { mode: 'map-reduce', text: final.content.trim(), levels: level + 1, usage }
  } catch (error) {
    if (opts.signal?.aborted) throw error
    console.warn('[子代理] 分层汇总失败，改为截断拼接:', error)
    return { mode: 'fallback', text: items.map((it) => formatItem(it, 300)).join('\n\n').slice(0, 30_000), levels: 0, usage }
  }
}
