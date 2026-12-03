/** 质检代理（评审模型）：逐条核对「这句话有没有依据」，不合格给出原因与改写 */
import type { ResearchStageId } from '@proma/shared'
import type { QaItem, QaVerdict } from './hive'
import { arr, completeJson, obj, str, type ResearchLlm } from './llm'

export const QA_SYSTEM = `你是严格的科研质检员。你只根据给出的证据判断，不使用你自己的记忆。
对每一条：如果证据明确支持这句话（包括其中的每个数字），pass=true；否则 pass=false，并在 reason 里说明缺什么，
在 fixed 里给出改写：删除或改为定性表述没有依据的数字与结论，保持原语言、保留原有引用标记 [@key]。`

export async function reviewBatch(llm: ResearchLlm, items: QaItem[], stage: ResearchStageId, signal?: AbortSignal): Promise<{ verdicts: QaVerdict[]; tokens: number }> {
  const prompt = `请逐条质检，输出 JSON：{"items":[{"id":"…","pass":true|false,"reason":"…","fixed":"…(仅不通过时)"}]}\n\n${items.map((it) => `### ${it.id}\n标准：${it.criteria}\n句子：${it.text}\n证据：\n${it.evidence.slice(0, 2400) || '（无）'}`).join('\n\n')}`
  const { value, tokens } = await completeJson(llm, { system: QA_SYSTEM, prompt, stage, role: 'reviewer', signal }, (v) => {
    const list = arr(obj(v).items ?? v)
    return list.map((x) => { const o = obj(x); return { id: str(o.id), pass: o.pass === true || o.pass === 'true', reason: str(o.reason), fixed: str(o.fixed) || undefined } })
  })
  const byId = new Map(value.map((v) => [v.id, v]))
  // 模型漏掉的条目视为未通过（保守）
  return { verdicts: items.map((it) => byId.get(it.id) ?? { id: it.id, pass: false, reason: '质检没有给出结论' }), tokens }
}
