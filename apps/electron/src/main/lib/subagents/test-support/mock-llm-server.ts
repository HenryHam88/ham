/**
 * 子代理测试用 mock 模型 / 搜索服务（Bun.serve，OpenAI Chat Completions 流式 + 工具调用 + usage）。
 *
 * 任务说明里的指令（每个子代理按 <task id> 独立计数）：
 *   [[429:N]]      前 N 次请求返回 429（Retry-After: 0）
 *   [[slow:MS]]    每次请求先等 MS 毫秒
 *   [[fail]]       返回 400（不可重试）→ 子代理失败
 *   [[flaky:N]]    前 N 次请求直接断开连接（网络错误）
 *   [[loop]]       一直用相同参数调用 WebSearch（看门狗应停止）
 *   [[hang]]       第一次请求只发首包后挂起（看门狗应判定卡住并重新分配），之后正常
 *   [[search]]     先调用一次 WebSearch 再提交
 *   [[write:路径]] 先调用 Write 写文件再提交（完整子代理）
 *   [[badqa]]      第一次提交的结果被质检打回（结论含 BADQA），收到 qa_feedback 后修正
 *   [[vote:A,B,C]] 投票任务：第 k 个投票者回答第 k 个答案
 * 质检请求（system 含 strict quality reviewer）：结果含 BADQA → fail，否则 pass。
 * 汇总请求：map 阶段返回 JSON，final 阶段返回文本。
 * /search：DeepSeek 搜索接口格式；SEARCH_429=N 时前 N 次返回 429。
 */

interface Msg { role: string; content?: unknown; tool_calls?: Array<{ function: { name: string } }> }
export interface MockStats {
  requests: number
  byTask: Map<string, number>
  rateLimited: number
  qaRequests: number
  aggregateRequests: number
  searchRequests: number
  searchRateLimited: number
  maxConcurrent: number
  active: number
}

function textOf(c: unknown): string {
  if (typeof c === 'string') return c
  if (Array.isArray(c)) return c.map((x) => (typeof x === 'string' ? x : (x as { text?: string })?.text ?? '')).join('\n')
  return ''
}

export function startMockLlm(opts: { search429?: number; tokensPerReply?: number } = {}): { url: string; stats: MockStats; close: () => void } {
  const stats: MockStats = { requests: 0, byTask: new Map(), rateLimited: 0, qaRequests: 0, aggregateRequests: 0, searchRequests: 0, searchRateLimited: 0, maxConcurrent: 0, active: 0 }
  let seq = 0
  const enc = new TextEncoder()

  const sse = (gen: (send: (o: unknown) => void) => Promise<void>, hangAfterFirst = false, signal?: AbortSignal): Response => {
    const stream = new ReadableStream({
      async start(ctrl) {
        const send = (o: unknown): void => { try { ctrl.enqueue(enc.encode(`data: ${JSON.stringify(o)}\n\n`)) } catch { /* 已关闭 */ } }
        if (hangAfterFirst) {
          send({ id: 'h', choices: [{ index: 0, delta: { role: 'assistant', content: '' } }] })
          await new Promise<void>((r) => signal?.addEventListener('abort', () => r(), { once: true }))
          try { ctrl.close() } catch { /* */ }
          return
        }
        await gen(send)
        try { ctrl.enqueue(enc.encode('data: [DONE]\n\n')); ctrl.close() } catch { /* */ }
      },
    })
    return new Response(stream, { headers: { 'content-type': 'text/event-stream' } })
  }

  const reply = (body: { model: string }, d: { text?: string; tool?: string; args?: unknown }, signal?: AbortSignal, hang = false): Response => {
    const id = `chatcmpl-${++seq}`
    const base = { id, object: 'chat.completion.chunk', created: 1, model: body.model }
    return sse(async (send) => {
      send({ ...base, choices: [{ index: 0, delta: { role: 'assistant', content: '' } }] })
      if (d.tool) {
        send({ ...base, choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: `call_${seq}`, type: 'function', function: { name: d.tool, arguments: JSON.stringify(d.args ?? {}) } }] } }] })
        send({ ...base, choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] })
      } else {
        send({ ...base, choices: [{ index: 0, delta: { content: d.text ?? '' } }] })
        send({ ...base, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })
      }
      const t = opts.tokensPerReply ?? 100
      send({ ...base, choices: [], usage: { prompt_tokens: t, completion_tokens: Math.round(t / 4), total_tokens: t + Math.round(t / 4), prompt_cache_hit_tokens: Math.round(t / 2) } })
    }, hang, signal)
  }

  const server = Bun.serve({
    port: 0,
    idleTimeout: 120,
    async fetch(req) {
      const url = new URL(req.url)
      if (url.pathname.endsWith('/search')) {
        stats.searchRequests++
        if (stats.searchRequests <= (opts.search429 ?? 0)) { stats.searchRateLimited++; return new Response('{"error":"rate"}', { status: 429, headers: { 'retry-after': '0' } }) }
        const q = ((await req.json().catch(() => ({}))) as { query?: string }).query ?? ''
        return Response.json({ results: [{ title: `结果：${q}`, url: `https://example.com/${encodeURIComponent(q)}`, snippet: 'mock snippet' }] })
      }
      if (!url.pathname.endsWith('/chat/completions')) return new Response('not found', { status: 404 })
      const body = (await req.json()) as { model: string; messages: Msg[]; tools?: Array<{ function: { name: string } }> }
      stats.requests++
      stats.active++
      stats.maxConcurrent = Math.max(stats.maxConcurrent, stats.active)
      try {
        const system = textOf(body.messages.find((m) => m.role === 'system')?.content)
        const users = body.messages.filter((m) => m.role === 'user')
        const userText = textOf(users[users.length - 1]?.content)
        if (/strict quality reviewer/.test(system)) {
          stats.qaRequests++
          const bad = userText.includes('BADQA')
          return reply(body, { text: JSON.stringify(bad
            ? { verdict: 'fail', checks: { on_task: true, no_fabrication: false, sources_cited: true, format: true }, reasons: ['结论里的数字没有来源支撑'] }
            : { verdict: 'pass', checks: { on_task: true, no_fabrication: true, sources_cited: true, format: true }, reasons: [] }) })
        }
        if (/merge several subagent results/.test(system)) { stats.aggregateRequests++; return reply(body, { text: JSON.stringify({ summary: '部分汇总', key_findings: ['发现'], sources: ['https://example.com/a'], conflicts: [], gaps: [] }) }) }
        if (/final consolidated report/.test(system)) { stats.aggregateRequests++; return reply(body, { text: '最终汇总报告：mock' }) }

        const task = textOf(users[0]?.content)
        const taskId = task.match(/<task id="([^"]+)">/)?.[1] ?? 'unknown'
        const n = (stats.byTask.get(taskId) ?? 0) + 1
        stats.byTask.set(taskId, n)
        const num = (re: RegExp): number => Number(task.match(re)?.[1] ?? 0)
        const slow = num(/\[\[slow:(\d+)\]\]/)
        if (slow) await Bun.sleep(slow)
        if (n <= num(/\[\[429:(\d+)\]\]/)) { stats.rateLimited++; return new Response('{"error":{"message":"rate limited"}}', { status: 429, headers: { 'retry-after': '0', 'content-type': 'application/json' } }) }
        if (n <= num(/\[\[flaky:(\d+)\]\]/)) return new Response('{"error":{"message":"bad gateway"}}', { status: 502 })
        if (task.includes('[[fail]]')) return new Response('{"error":{"message":"invalid request: mock fatal"}}', { status: 400, headers: { 'content-type': 'application/json' } })
        if (task.includes('[[hang]]') && n === 1) return reply(body, {}, req.signal, true)

        const toolResults = body.messages.filter((m) => m.role === 'tool').length
        const tools = (body.tools ?? []).map((t) => t.function.name)
        if (task.includes('[[loop]]') && tools.includes('WebSearch')) return reply(body, { tool: 'WebSearch', args: { query: 'same query' } })
        if (task.includes('[[search]]') && toolResults === 0 && tools.includes('WebSearch')) return reply(body, { tool: 'WebSearch', args: { query: `q ${taskId}` } })
        const w = task.match(/\[\[write:([^\]]+)\]\]/)?.[1]
        if (w && toolResults === 0 && tools.includes('Write')) return reply(body, { tool: 'Write', args: { path: w, content: `written by ${taskId}` } })
        if (!tools.includes('submit_result')) return reply(body, { text: JSON.stringify({ conclusion: `结论 ${taskId}`, evidence: [], sources: [], confidence: 0.6 }) })

        const votes = task.match(/\[\[vote:([^\]]+)\]\]/)?.[1]?.split(',')
        const k = Number(taskId.match(/\.v(\d+)$/)?.[1] ?? 1)
        const badqa = task.includes('[[badqa]]') && !userText.includes('<qa_feedback>')
        return reply(body, {
          tool: 'submit_result',
          args: {
            conclusion: `${badqa ? 'BADQA ' : ''}结论 ${taskId}`,
            evidence: [`证据 ${taskId}`],
            sources: [`https://example.com/${taskId}`],
            confidence: 0.8,
            ...(votes ? { answer: votes[(k - 1) % votes.length] } : {}),
          },
        })
      } finally {
        stats.active--
      }
    },
  })
  return { url: `http://127.0.0.1:${server.port}`, stats, close: () => server.stop(true) }
}
