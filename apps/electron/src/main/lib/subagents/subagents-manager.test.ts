/**
 * 子代理管理器集成测试：真实 HTTP mock 模型服务（429、慢、失败、断线、原地打转、卡住、质检打回、投票、杀进程续跑、共享搜索限流）。
 * 所有结论均为 mock 验证。
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { startMockLlm } from './test-support/mock-llm-server'
import { makeHarness } from './test-support/harness'

let mock: ReturnType<typeof startMockLlm>
beforeAll(() => { mock = startMockLlm() })
afterAll(() => mock.close())

const statusOf = (r: { tasks: Array<{ id: string; status: string }> }, id: string) => r.tasks.find((t) => t.id === id)?.status

describe('SubagentManager × mock 模型服务', () => {
  test('正常运行：结构化结果、质检、usage 计数、广播（完整快照 + 增量）', async () => {
    const h = makeHarness(mock.url)
    const { record, report } = await h.manager.startRun(h.spec([{ brief: '调研 A' }, { brief: '调研 B [[search]]' }, { brief: '调研 C', important: true }]), { toolUseId: 'tu-1' })
    expect(record.status).toBe('done')
    if (!record.tasks.every((t) => t.status === 'done' && t.result?.sources.length)) console.log(JSON.stringify(record.tasks, null, 1))
    expect(record.tasks.every((t) => t.status === 'done' && t.result?.sources.length)).toBe(true)
    expect(record.tasks.find((t) => t.id === 'T2')!.toolCalls).toBeGreaterThanOrEqual(1)
    expect(record.qaStats.reviewed).toBe(3)
    expect(record.qaModel?.modelId).toBe('mock-b')
    expect(record.tokens.input).toBeGreaterThan(0)
    expect(record.tokens.cached).toBeGreaterThan(0)
    expect(report).toContain(record.runId)
    expect(h.updates[0]!.full).toBe(true)
    expect(h.updates.filter((u) => !u.full).every((u) => u.changed.every((t) => t.light && t.brief === ''))).toBe(true)
    expect(h.updates[h.updates.length - 1]!.summary.status).toBe('done')
    expect(h.manager.findRunByToolUseId('tu-1')?.runId).toBe(record.runId)
  }, 30_000)

  test('429：子代理退避重试后完成，AIMD 记录限流', async () => {
    const h = makeHarness(mock.url)
    const before = mock.stats.rateLimited
    const { record } = await h.manager.startRun(h.spec([{ id: 'R1', brief: '限流 [[429:3]]' }, { id: 'R2', brief: '限流 [[429:2]]' }]))
    expect(record.tasks.map((t) => t.status)).toEqual(['done', 'done'])
    expect(mock.stats.rateLimited - before).toBe(5)
    expect(record.tasks[0]!.attempts).toBeGreaterThanOrEqual(1)
  }, 30_000)

  test('网络 / 5xx 错误重试；400 不重试直接标记失败；失败可重跑', async () => {
    const h = makeHarness(mock.url)
    const { record } = await h.manager.startRun(h.spec([{ id: 'N1', brief: '断线 [[flaky:2]]' }, { id: 'F1', brief: '致命 [[fail]]' }]))
    expect(statusOf(record, 'N1')).toBe('done')
    expect(statusOf(record, 'F1')).toBe('failed')
    expect(record.status).toBe('partial')
    expect(record.tasks.find((t) => t.id === 'F1')!.error).toBeTruthy()
    const n = await h.manager.rerunFailed(record.runId)
    expect(n).toBe(1)
  }, 30_000)

  test('看门狗：原地打转被停止；卡住被重新分配后完成', async () => {
    const h = makeHarness(mock.url, { settings: { watchdog: { ...makeHarness(mock.url).settings.watchdog, stuckSeconds: 1 } } })
    const { record } = await h.manager.startRun(h.spec([{ id: 'L1', brief: '打转 [[loop]] [[slow:120]]' }, { id: 'H1', brief: '卡住 [[hang]]' }]))
    expect(statusOf(record, 'L1')).toBe('stopped')
    expect(record.warnings.some((w) => w.kind === 'loop' && w.taskId === 'L1')).toBe(true)
    expect(statusOf(record, 'H1')).toBe('done')
    expect(record.warnings.some((w) => w.kind === 'stuck' && w.action === 'reassign' && w.taskId === 'H1')).toBe(true)
  }, 40_000)

  test('质检打回 → 带原因重做 → 通过', async () => {
    const h = makeHarness(mock.url)
    const { record } = await h.manager.startRun(h.spec([{ id: 'Q1', brief: '质检 [[badqa]]', important: true }]))
    const t = record.tasks[0]!
    expect(t.status).toBe('done')
    expect(t.qaRedos).toBe(1)
    expect(t.qa?.verdict).toBe('pass')
    expect(t.result?.conclusion).not.toContain('BADQA')
    expect(record.qaStats.redos).toBe(1)
  }, 30_000)

  test('自洽性投票：3 票 2:1 取多数', async () => {
    const h = makeHarness(mock.url)
    const { record, report } = await h.manager.startRun(h.spec([{ id: 'V', brief: '答案是多少 [[vote:42,42,41]]', votes: 3 }]))
    expect(record.tasks.map((t) => t.id)).toEqual(['V.v1', 'V.v2', 'V.v3'])
    expect(record.votes?.[0]).toMatchObject({ group: 'V', agreed: true, winner: '42' })
    expect(report).toContain('一致 → 42')
  }, 30_000)

  test('完整子代理：在工作目录写文件；越界写入被拒；计划模式不能派完整子代理', async () => {
    const h = makeHarness(mock.url)
    const { record } = await h.manager.startRun(h.spec([{ id: 'W1', kind: 'full', brief: '写文件 [[write:out/w1.txt]]' }, { id: 'W2', kind: 'full', brief: '越界 [[write:/etc/proma-evil.txt]]' }]))
    expect(record.tasks.map((t) => t.status)).toEqual(['done', 'done'])
    expect(readFileSync(join(h.cwd, 'out/w1.txt'), 'utf8')).toBe('written by W1')
    expect(existsSync('/etc/proma-evil.txt')).toBe(false)
    await expect(h.manager.startRun(h.spec([{ kind: 'full', brief: 'x' }], { permissionMode: 'plan', goal: '计划模式' }))).rejects.toThrow()
  }, 30_000)

  test('超过 50 个需要确认；取消后不运行；全力模式不需要确认', async () => {
    const h = makeHarness(mock.url)
    const tasks = Array.from({ length: 51 }, (_, i) => ({ brief: `任务 ${i}` }))
    const p = h.manager.startRun(h.spec(tasks, { goal: '确认测试' }))
    await Bun.sleep(200)
    const awaiting = h.updates.find((u) => u.summary.status === 'awaiting_confirmation')
    expect(awaiting?.summary.confirmation?.count).toBe(51)
    h.manager.confirm(awaiting!.summary.runId, false)
    const { record } = await p
    expect(record.status).toBe('cancelled')
    expect(record.tasks.every((t) => t.status === 'stopped')).toBe(true)

    const h2 = makeHarness(mock.url, { settings: { fullPower: true, lightConcurrency: 500 } })
    const r2 = await h2.manager.startRun(h2.spec(tasks, { goal: '全力模式' }))
    expect(h2.updates.some((u) => u.summary.status === 'awaiting_confirmation')).toBe(false)
    expect(r2.record.counts ?? r2.record.tasks.filter((t) => t.status === 'done').length).toBe(51)
  }, 60_000)

  test('全部停止 / 停止单个', async () => {
    const h = makeHarness(mock.url, { settings: { lightConcurrency: 2 } })
    const p = h.manager.startRun(h.spec(Array.from({ length: 6 }, (_, i) => ({ id: `S${i}`, brief: `慢 [[slow:400]] ${i}` })), { goal: '停止测试' }))
    await Bun.sleep(150)
    const runId = h.updates[0]!.summary.runId
    expect(h.manager.stopTask(runId, 'S0')).toBe(true)
    h.manager.stopRun(runId)
    const { record } = await p
    expect(record.status).toBe('stopped')
    expect(statusOf(record, 'S0')).toBe('stopped')
    expect(record.tasks.filter((t) => t.status === 'stopped').length).toBeGreaterThanOrEqual(5)
  }, 30_000)

  test('杀进程 → 重启恢复为「已中断」→ 同一调用自动续跑，已完成的不重复执行', async () => {
    const h = makeHarness(mock.url, { settings: { lightConcurrency: 3 } })
    const spec = h.spec(Array.from({ length: 12 }, (_, i) => ({ id: `K${i}`, brief: `续跑 [[slow:300]] ${i}` })), { goal: '续跑测试', sessionId: 'resume-session' })
    const p = h.manager.startRun(spec)
    await Bun.sleep(700)
    // 进程被杀：只剩此刻落盘的检查点
    const disk = h.persistence.snapshot()
    h.manager.stopAll()
    await p.catch(() => undefined)
    const crashed = disk.load(disk.list()[0]!.runId)!
    const doneBefore = crashed.tasks.filter((t) => t.status === 'done').map((t) => t.id)
    expect(doneBefore.length).toBeGreaterThan(0)
    expect(doneBefore.length).toBeLessThan(12)
    const callsBefore = new Map(doneBefore.map((id) => [id, mock.stats.byTask.get(id) ?? 0]))

    const h2 = makeHarness(mock.url, { persistence: disk, settings: { lightConcurrency: 3 } })
    expect(h2.manager.recoverInterrupted()).toBe(1)
    expect(disk.load(crashed.runId)!.status).toBe('interrupted')
    const { record } = await h2.manager.startRun({ ...spec, agentCwd: h2.cwd })
    expect(record.runId).toBe(crashed.runId)
    expect(record.tasks.every((t) => t.status === 'done')).toBe(true)
    for (const [id, n] of callsBefore) expect(mock.stats.byTask.get(id)).toBe(n)
  }, 40_000)

  test('搜索服务 429：所有子代理共享一个队列，退避后全部成功', async () => {
    const m2 = startMockLlm({ search429: 4 })
    try {
      const h = makeHarness(m2.url)
      const { record } = await h.manager.startRun(h.spec(Array.from({ length: 6 }, (_, i) => ({ brief: `搜索 [[search]] ${i}` })), { goal: '搜索限流' }))
      expect(record.tasks.every((t) => t.status === 'done')).toBe(true)
      expect(m2.stats.searchRateLimited).toBe(4)
      expect(m2.stats.searchRequests).toBe(10)
    } finally { m2.close() }
  }, 30_000)
})
