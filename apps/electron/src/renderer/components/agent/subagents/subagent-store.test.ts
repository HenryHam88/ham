import { beforeEach, describe, expect, test } from 'bun:test'
import type { SubagentRunSummary, SubagentTaskView } from '@proma/shared'
import { __getRun, __resetSubagentStore, applySubagentUpdate } from './subagent-store'
import { formatTokens } from './SubagentRunPanel'

const summary = (over: Partial<SubagentRunSummary> = {}): SubagentRunSummary => ({
  runId: 'sa-1-abcdef', sessionId: 's', toolUseIds: ['call_1'], status: 'running', goal: 'g',
  counts: { total: 2, queued: 0, running: 2, done: 0, failed: 0, stopped: 0 }, kinds: { light: 2, full: 0 },
  tokens: { input: 0, output: 0, cached: 0, qa: 0, aggregate: 0 }, model: 'm',
  concurrency: { light: 8, full: 4, effective: 4, adaptive: true, fullPower: false },
  qaStats: { reviewed: 0, passed: 0, failed: 0, redos: 0 }, warnings: [], createdAt: 1, ...over,
})
const task = (id: string, over: Partial<SubagentTaskView> = {}): SubagentTaskView => ({
  id, title: id, brief: `brief ${id}`, kind: 'light', status: 'running', attempts: 1, qaRedos: 0, toolCalls: 0, inputTokens: 0, outputTokens: 0, cachedTokens: 0, ...over,
})

beforeEach(() => __resetSubagentStore())

describe('subagent store', () => {
  test('完整快照后按增量合并，保留已取到的说明与结果', () => {
    applySubagentUpdate({ summary: summary(), changed: [task('T1'), task('T2')], full: true })
    applySubagentUpdate({ summary: summary(), changed: [task('T1', { status: 'done', light: true, brief: '', confidence: 0.8, result: undefined })] })
    const r = __getRun('sa-1-abcdef')!
    expect(r.order).toEqual(['T1', 'T2'])
    expect(r.tasks.get('T1')!.status).toBe('done')
    expect(r.tasks.get('T1')!.brief).toBe('brief T1')
    expect(r.tasks.get('T1')!.confidence).toBe(0.8)
  })
  test('任务被重置（重跑）时丢弃旧结果', () => {
    const result = { conclusion: 'c', evidence: [], sources: [], confidence: 0.9 }
    applySubagentUpdate({ summary: summary(), changed: [task('T1', { status: 'done', result })], full: true })
    applySubagentUpdate({ summary: summary(), changed: [task('T1', { status: 'queued', light: true, brief: '' })] })
    expect(__getRun('sa-1-abcdef')!.tasks.get('T1')!.result).toBeUndefined()
  })
  test('formatTokens', () => {
    expect(formatTokens(999)).toBe('999')
    expect(formatTokens(123456)).toBe('12.3万')
    expect(formatTokens(250_000_000)).toBe('2.5亿')
  })
})
