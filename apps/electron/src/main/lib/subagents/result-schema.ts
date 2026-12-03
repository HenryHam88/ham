/**
 * 子代理结构化结果：JSON 校验与从文本中兜底提取（纯逻辑）。
 *
 * 子代理通过 submit_result 工具交付 {conclusion, evidence[], sources[], confidence, answer?}；
 * 参数不合格时把具体问题回给子代理修正。模型没调用工具、只回了一段文字时，
 * 尝试从文字里解析 JSON；仍失败则把原文作为结论，置信度降为 0.3 并标记格式问题，交给质检。
 */
import type { SubagentResult } from '@proma/shared'

export const RESULT_JSON_SCHEMA = {
  type: 'object' as const,
  properties: {
    conclusion: { type: 'string', description: 'Direct answer to your brief. Self-contained, specific, no filler. Max ~1500 characters.' },
    evidence: { type: 'array', items: { type: 'string' }, description: 'Key supporting facts or steps (1-10 short items). Each item should be checkable.' },
    sources: { type: 'array', items: { type: 'string' }, description: 'URLs, file paths or "reasoning" for each piece of evidence. Never invent URLs.' },
    confidence: { type: 'number', description: 'Your confidence in the conclusion, 0 to 1.' },
    answer: { type: 'string', description: 'Only for answer-type briefs: the bare final answer (a number, name, yes/no, or one short phrase) for voting.' },
  },
  required: ['conclusion', 'evidence', 'sources', 'confidence'],
}

export interface ResultValidation {
  ok: boolean
  result?: SubagentResult
  errors: string[]
}

const MAX_CONCLUSION = 4000
const MAX_ITEMS = 20
const MAX_ITEM = 800

function strArray(v: unknown): string[] | null {
  if (typeof v === 'string') return v.trim() ? [v.trim()] : []
  if (!Array.isArray(v)) return null
  return v
    .map((x) => (typeof x === 'string' ? x : x && typeof x === 'object' ? JSON.stringify(x) : String(x ?? '')))
    .map((x) => x.trim())
    .filter(Boolean)
}

/** 校验 submit_result 参数；宽松接受可修正的小问题（字符串转数组、百分数置信度） */
export function validateResult(input: unknown, opts: { requireAnswer?: boolean; requireSources?: boolean } = {}): ResultValidation {
  const errors: string[] = []
  if (!input || typeof input !== 'object' || Array.isArray(input)) return { ok: false, errors: ['result must be a JSON object'] }
  const o = input as Record<string, unknown>
  const conclusion = typeof o.conclusion === 'string' ? o.conclusion.trim() : ''
  if (!conclusion) errors.push('"conclusion" must be a non-empty string')
  const evidence = strArray(o.evidence)
  if (evidence === null) errors.push('"evidence" must be an array of strings')
  const sources = strArray(o.sources)
  if (sources === null) errors.push('"sources" must be an array of strings')
  let confidence = typeof o.confidence === 'number' ? o.confidence : typeof o.confidence === 'string' ? Number(String(o.confidence).replace('%', '')) : NaN
  if (Number.isFinite(confidence) && confidence > 1 && confidence <= 100) confidence = confidence / 100
  if (!Number.isFinite(confidence) || confidence < 0 || confidence > 1) errors.push('"confidence" must be a number between 0 and 1')
  const answer = typeof o.answer === 'string' ? o.answer.trim() : typeof o.answer === 'number' ? String(o.answer) : undefined
  if (opts.requireAnswer && !answer) errors.push('this is a voting task: "answer" (the bare final answer) is required')
  if (opts.requireSources && sources && sources.length === 0) errors.push('"sources" must list at least one URL, file path, or "reasoning"')
  if (errors.length > 0) return { ok: false, errors }
  const extra = o.extra && typeof o.extra === 'object' && !Array.isArray(o.extra) ? o.extra as Record<string, unknown> : undefined
  return {
    ok: true,
    errors: [],
    result: {
      conclusion: conclusion.slice(0, MAX_CONCLUSION),
      evidence: evidence!.slice(0, MAX_ITEMS).map((x) => x.slice(0, MAX_ITEM)),
      sources: [...new Set(sources!)].slice(0, MAX_ITEMS).map((x) => x.slice(0, MAX_ITEM)),
      confidence: Math.round(confidence * 100) / 100,
      ...(answer ? { answer: answer.slice(0, 300) } : {}),
      ...(extra ? { extra } : {}),
    },
  }
}

/** 从模型文本里找 JSON 对象（```json 代码块或最外层花括号） */
export function extractJsonObject(text: string): unknown {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(text)
  const candidates = [fenced?.[1], text]
  for (const c of candidates) {
    if (!c) continue
    const start = c.indexOf('{')
    const end = c.lastIndexOf('}')
    if (start < 0 || end <= start) continue
    try { return JSON.parse(c.slice(start, end + 1)) } catch { /* 继续 */ }
  }
  return undefined
}

/** 兜底：模型没调用 submit_result 时从最终文本生成结果 */
export function resultFromText(text: string, opts: { requireAnswer?: boolean } = {}): { result: SubagentResult; formatOk: boolean } {
  const parsed = extractJsonObject(text)
  if (parsed) {
    const v = validateResult(parsed, opts)
    if (v.ok && v.result) return { result: v.result, formatOk: true }
  }
  const urls = [...new Set(text.match(/https?:\/\/[^\s)\]>"'，。]+/g) ?? [])].slice(0, MAX_ITEMS)
  return {
    result: { conclusion: text.trim().slice(0, MAX_CONCLUSION) || '（子代理没有给出结论）', evidence: [], sources: urls, confidence: 0.3 },
    formatOk: false,
  }
}

/** 投票比对用的答案归一化：去标点空白、统一大小写、数字规范化 */
export function normalizeAnswer(answer: string): string {
  let a = answer.normalize('NFKC').toLowerCase().trim()
  a = a.replace(/^(答案|answer|结论)\s*[:：是为]?\s*/i, '')
  a = a.replace(/[\s"'`“”‘’。．.,，、!！?？;；:：()（）\[\]【】]+/g, '')
  if (/^(是|对|正确|yes|true|y)$/.test(a)) return 'yes'
  if (/^(否|不是|错|错误|no|false|n)$/.test(a)) return 'no'
  const n = Number(a.replace(/,/g, ''))
  if (a && Number.isFinite(n)) return String(n)
  return a
}
