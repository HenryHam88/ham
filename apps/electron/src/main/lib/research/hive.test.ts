import { describe, expect, test } from 'bun:test'
import { LocalHive, Watchdog, type HiveTask } from './hive'
import { extractJson } from './llm'

const llm = { complete: async (r: { prompt: string }) => ({ text: r.prompt.includes('qa') ? '{"items":[]}' : `ok:${r.prompt}`, tokens: 10 }) }

describe('LocalHive 并发池', () => {
  test('并发不超过上限，全部完成，进度事件单调', async () => {
    let active = 0, peak = 0
    const runs: number[] = []
    const hive = new LocalHive(llm, new Watchdog(0))
    const tasks: HiveTask<string>[] = Array.from({ length: 30 }, (_, i) => ({ id: `t${i}`, title: `任务 ${i}`, kind: 'light', run: async (ctx) => { active++; peak = Math.max(peak, active); await new Promise((r) => setTimeout(r, 5)); const r = await ctx.llm.complete({ prompt: `p${i}`, stage: 'literature' }); active--; return r.text } }))
    const res = await hive.map(tasks, { stage: 'literature', label: 'x', concurrency: 8, signal: new AbortController().signal, onUpdate: (r) => runs.push(r.done) })
    expect(res.every((r) => r.ok)).toBe(true)
    expect(peak).toBeLessThanOrEqual(8)
    expect(runs[runs.length - 1]).toBe(30)
  })
  test('失败重试一次；仍失败标记 failed', async () => {
    let n = 0
    const hive = new LocalHive(llm, new Watchdog(0))
    const res = await hive.map([{ id: 'a', title: 'a', kind: 'light', run: async () => { if (n++ === 0) throw new Error('boom'); return 1 } }, { id: 'b', title: 'b', kind: 'light', run: async () => { throw new Error('always') } }], { stage: 'literature', label: 'x', concurrency: 2, signal: new AbortController().signal })
    expect(res[0]!.ok).toBe(true)
    expect(res[1]!.ok).toBe(false)
  })
  test('预算用完后剩余任务取消', async () => {
    const wd = new Watchdog(25)
    const hive = new LocalHive(llm, wd)
    const tasks: HiveTask<string>[] = Array.from({ length: 6 }, (_, i) => ({ id: `t${i}`, title: '', kind: 'light', run: async (ctx) => (await ctx.llm.complete({ prompt: `p${i}`, stage: 'literature' })).text }))
    const res = await hive.map(tasks, { stage: 'literature', label: 'x', concurrency: 1, signal: new AbortController().signal, retries: 0 })
    expect(res.filter((r) => r.ok).length).toBe(3)
    expect(wd.overBudget()).toBe(true)
  })
  test('停止：中止信号让排队的任务取消', async () => {
    const ac = new AbortController()
    const hive = new LocalHive(llm, new Watchdog(0))
    const tasks: HiveTask<number>[] = Array.from({ length: 5 }, (_, i) => ({ id: `t${i}`, title: '', kind: 'light', run: async () => { if (i === 0) ac.abort(); await new Promise((r) => setTimeout(r, 5)); return i } }))
    const res = await hive.map(tasks, { stage: 'literature', label: 'x', concurrency: 1, signal: ac.signal })
    expect(res.slice(1).every((r) => !r.ok)).toBe(true)
  })
  test('监督：同一请求第 3 次判定打转；跑偏检测', () => {
    const wd = new Watchdog(0)
    expect(wd.observeCall('synthesis', 'same', 1)).toBe('ok')
    wd.observeCall('synthesis', 'same', 1)
    expect(wd.observeCall('synthesis', 'same', 1)).toBe('loop')
    expect(wd.checkDrift('synthesis', ['crop yield', 'deep learning'], 'The history of medieval poetry and its rhyme schemes. '.repeat(10))).toBe(true)
    expect(wd.checkDrift('synthesis', ['crop yield'], 'crop yield models '.repeat(20))).toBe(false)
    expect(wd.list().map((f) => f.kind)).toEqual(['loop', 'drift'])
  })
})

describe('JSON 提取', () => {
  test('代码块 / 前后有文字 / 尾逗号', () => {
    expect(extractJson('好的\n```json\n{"a":1}\n```')).toEqual({ a: 1 })
    expect(extractJson('结果如下：{"a":[1,2,],"b":"x}"} 完毕')).toEqual({ a: [1, 2], b: 'x}' })
    expect(() => extractJson('没有 JSON')).toThrow()
  })
})
