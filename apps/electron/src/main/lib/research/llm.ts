/** 科研流水线使用的模型调用接口（纯接口 + JSON 解析工具；具体实现见 llm-provider.ts） */
import type { ResearchModelRef, ResearchStageId } from '@proma/shared'

export interface LlmRequest {
  system?: string
  prompt: string
  stage: ResearchStageId
  /** 质检 / 评审调用（可用单独的模型） */
  role?: 'worker' | 'reviewer'
  model?: ResearchModelRef
  signal?: AbortSignal
}

export interface LlmResponse { text: string; tokens: number }

export interface ResearchLlm { complete(req: LlmRequest): Promise<LlmResponse> }

/** 从模型回复里取出 JSON：```json 代码块 → 第一个配平的 {…} / […] */
export function extractJson(text: string): unknown {
  const fence = text.match(/```(?:json)?\s*([\s\S]*?)```/i)
  const candidates = [fence?.[1], text]
  for (const c of candidates) {
    if (!c) continue
    const t = c.trim()
    try { return JSON.parse(t) } catch { /* 继续 */ }
    for (const open of ['{', '[']) {
      const start = t.indexOf(open)
      if (start < 0) continue
      const close = open === '{' ? '}' : ']'
      let depth = 0, inStr = false, esc = false
      for (let i = start; i < t.length; i++) {
        const ch = t[i]!
        if (inStr) { if (esc) esc = false; else if (ch === '\\') esc = true; else if (ch === '"') inStr = false; continue }
        if (ch === '"') inStr = true
        else if (ch === open) depth++
        else if (ch === close && --depth === 0) {
          const slice = t.slice(start, i + 1)
          try { return JSON.parse(slice) } catch {
            try { return JSON.parse(slice.replace(/,\s*([}\]])/g, '$1')) } catch { break }
          }
        }
      }
    }
  }
  throw new Error('模型没有返回可解析的 JSON')
}

/** 调用模型并解析 JSON；解析失败时带上错误提示重试一次 */
export async function completeJson<T>(llm: ResearchLlm, req: LlmRequest, validate: (v: unknown) => T): Promise<{ value: T; tokens: number }> {
  const first = await llm.complete(req)
  try { return { value: validate(extractJson(first.text)), tokens: first.tokens } } catch (e) {
    if (req.signal?.aborted) throw e
    const retry = await llm.complete({ ...req, prompt: `${req.prompt}\n\n（上一次的回复无法解析：${e instanceof Error ? e.message : String(e)}。请只输出符合要求的 JSON，不要任何其它文字。）` })
    return { value: validate(extractJson(retry.text)), tokens: first.tokens + retry.tokens }
  }
}

export const str = (v: unknown, d = ''): string => (typeof v === 'string' ? v.trim() : typeof v === 'number' ? String(v) : d)
export const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : [])
export const strs = (v: unknown): string[] => arr(v).map((x) => str(x)).filter(Boolean)
export const num = (v: unknown, d: number, min = -Infinity, max = Infinity): number => { const n = typeof v === 'number' ? v : Number(v); return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : d }
export const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {})
