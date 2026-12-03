/**
 * 规模测试：500 个轻量子代理（全力模式，并发 500）跑 mock 模型服务，
 * 测量耗时、内存、事件循环延迟、广播次数与体积、落盘次数，并把广播喂给界面 store 测量处理耗时。
 * 结果写到 SUBAGENT_SCALE_OUT（默认 /tmp/subagents-scale.json）。所有结论为 mock 验证。
 */
import { afterAll, beforeAll, expect, test } from 'bun:test'
import { writeFileSync } from 'node:fs'
import { startMockLlm } from './test-support/mock-llm-server'
import { makeHarness } from './test-support/harness'
import { __getRun, __resetSubagentStore, applySubagentUpdate } from '../../../renderer/components/agent/subagents/subagent-store'

let mock: ReturnType<typeof startMockLlm>
beforeAll(() => { mock = startMockLlm({ tokensPerReply: 800 }) })
afterAll(() => mock.close())

test('500 个轻量子代理：全部完成，内存 / 事件循环 / 广播量在预算内', async () => {
  const h = makeHarness(mock.url, { settings: { fullPower: true, lightConcurrency: 500, qa: { enabled: true, model: null, sampleRate: 0.1, maxRedo: 1 } } })
  const tasks = Array.from({ length: 500 }, (_, i) => ({
    id: `T${i + 1}`,
    brief: `调研第 ${i + 1} 个主题 [[slow:${150 + (i % 7) * 40}]]${i % 10 === 0 ? ' [[429:1]]' : ''}${i % 5 === 0 ? ' [[search]]' : ''}`,
  }))
  global.gc?.()
  const heap0 = process.memoryUsage().heapUsed
  let maxLag = 0; let lagSamples = 0; let lagSum = 0
  let last = performance.now()
  const timer = setInterval(() => {
    const now = performance.now()
    const lag = Math.max(0, now - last - 20)
    maxLag = Math.max(maxLag, lag); lagSum += lag; lagSamples++
    last = now
  }, 20)
  let peakHeap = heap0
  const memTimer = setInterval(() => { peakHeap = Math.max(peakHeap, process.memoryUsage().heapUsed) }, 100)
  const t0 = performance.now()
  const { record } = await h.manager.startRun(h.spec(tasks, { goal: '500 个子代理规模测试' }), { toolUseId: 'scale-1' })
  const elapsed = performance.now() - t0
  clearInterval(timer); clearInterval(memTimer)

  const bytes = h.updates.reduce((s, u) => s + JSON.stringify(u).length, 0)
  __resetSubagentStore()
  const u0 = performance.now()
  for (const u of h.updates) applySubagentUpdate(u)
  const storeMs = performance.now() - u0
  const st = __getRun(record.runId)!
  const metrics = {
    subagents: record.tasks.length,
    done: record.tasks.filter((t) => t.status === 'done').length,
    elapsedMs: Math.round(elapsed),
    peakConcurrentRequests: mock.stats.maxConcurrent,
    llmRequests: mock.stats.requests,
    rateLimited: mock.stats.rateLimited,
    qaReviewed: record.qaStats.reviewed,
    tokens: record.tokens,
    heapStartMB: +(heap0 / 1048576).toFixed(1),
    heapPeakMB: +(peakHeap / 1048576).toFixed(1),
    eventLoopLagMaxMs: Math.round(maxLag),
    eventLoopLagAvgMs: +(lagSum / Math.max(1, lagSamples)).toFixed(1),
    broadcasts: h.updates.length,
    broadcastKB: Math.round(bytes / 1024),
    saves: h.persistence.saves,
    checkpointKB: Math.round((h.persistence.files.get(record.runId)?.data.length ?? 0) / 1024),
    storeApplyMs: +storeMs.toFixed(1),
    storeTasks: st.tasks.size,
    aggregateMode: record.finalReport?.includes('分层汇总') ? 'map-reduce' : 'other',
  }
  console.log(JSON.stringify(metrics, null, 2))
  writeFileSync(process.env.SUBAGENT_SCALE_OUT ?? '/tmp/subagents-scale.json', JSON.stringify(metrics, null, 2))
  expect(metrics.done).toBe(500)
  expect(metrics.rateLimited).toBe(50)
  expect(metrics.peakConcurrentRequests).toBeGreaterThan(100)
  expect(metrics.eventLoopLagMaxMs).toBeLessThan(250)
  expect(metrics.broadcasts).toBeLessThan(400)
  expect(metrics.broadcastKB).toBeLessThan(8 * 1024)
  expect(metrics.heapPeakMB - metrics.heapStartMB).toBeLessThan(300)
  expect(metrics.storeTasks).toBe(500)
  expect(metrics.storeApplyMs).toBeLessThan(500)
  expect(metrics.aggregateMode).toBe('map-reduce')
}, 120_000)
