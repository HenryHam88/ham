/**
 * 自洽性投票（纯逻辑）：同一问题 3–5 个独立子代理，答案归一化后按多数决；
 * 没有严格多数时交给质检裁决，仍判断不了且开启了辩论时再走辩论。
 */
import { normalizeAnswer } from './result-schema'

export interface Ballot { taskId: string; answer: string }

export interface Tally {
  agreed: boolean
  winner?: string
  /** 归一化答案 → 票数 */
  counts: Array<{ key: string; display: string; votes: number; taskIds: string[] }>
  valid: number
}

export function tallyVotes(ballots: Ballot[]): Tally {
  const map = new Map<string, { display: string; taskIds: string[] }>()
  for (const b of ballots) {
    if (!b.answer?.trim()) continue
    const key = normalizeAnswer(b.answer)
    if (!key) continue
    const e = map.get(key) ?? { display: b.answer.trim(), taskIds: [] }
    e.taskIds.push(b.taskId)
    map.set(key, e)
  }
  const counts = [...map.entries()].map(([key, v]) => ({ key, display: v.display, votes: v.taskIds.length, taskIds: v.taskIds })).sort((a, b) => b.votes - a.votes)
  const valid = counts.reduce((s, c) => s + c.votes, 0)
  const top = counts[0]
  // 严格多数，且至少 2 票
  const agreed = !!top && top.votes >= 2 && top.votes > valid / 2
  return { agreed, winner: agreed ? top.display : undefined, counts, valid }
}

/** 辩论提示：把其他人的答案与理由给每个投票者，请其重新考虑 */
export function buildDebateMessage(own: { answer: string; conclusion: string }, others: Array<{ answer: string; conclusion: string }>): string {
  return [
    '[辩论] 其他独立子代理对同一问题给出了不同答案。认真检查他们的理由与你的证据，必要时再查证，然后重新提交结果（可以坚持，也可以改变答案）。',
    `你之前的答案：${own.answer}`,
    ...others.map((o, i) => `其他答案 ${i + 1}：${o.answer}\n理由：${o.conclusion.slice(0, 800)}`),
  ].join('\n\n')
}
