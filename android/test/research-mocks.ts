#!/usr/bin/env bun
/**
 * 科研模式宿主测试用 mock 服务（**全部是 mock**，报告中注明）：
 *  - 学术接口：/openalex /s2 /arxiv /crossref /datacite（mock-scholar.ts 语料，含编造引用场景）
 *  - 模型：OpenAI 兼容 /v1/chat/completions（流式），按提示词返回 mock-research-llm.ts 的脚本化回复
 *    （会故意写入一个不存在的引用键、一条编造 DOI 的参考文献、一个没有出处的数字，供核查环节抓）
 * 控制：GET /__down?svc=arxiv&on=1 让某个源返回 503；GET /__stats 查看调用次数。
 * 用法：bun research-mocks.ts [port=18093]；MOCK_DELAY_MS 控制每次模型回复的延迟（默认 150）。
 */
import { createMockState, mockScholarResponse } from '../../apps/electron/src/main/lib/research/__mocks__/mock-scholar'
import { mockResearchReply } from '../../apps/electron/src/main/lib/research/__mocks__/mock-research-llm'

const port = Number(process.argv[2] || 18093)
const delay = Number(process.env.MOCK_DELAY_MS ?? 150)
const state = createMockState()
let llmCalls = 0

Bun.serve({
  port,
  idleTimeout: 120,
  async fetch(req) {
    const u = new URL(req.url)
    if (u.pathname === '/__down') { const s = u.searchParams.get('svc')!; if (u.searchParams.get('on') === '1') state.down.add(s); else state.down.delete(s); return Response.json([...state.down]) }
    if (u.pathname === '/__stats') return Response.json({ scholar: state.calls, llm: llmCalls })
    if (u.pathname.endsWith('/chat/completions')) {
      llmCalls++
      const body = await req.json() as { messages: { role: string; content: string | { type: string; text?: string }[] }[]; stream?: boolean; model: string }
      const text = (m?: { content: string | { type: string; text?: string }[] }): string => (typeof m?.content === 'string' ? m.content : (m?.content ?? []).map((c) => c.text ?? '').join(''))
      const sys = text(body.messages.find((m) => m.role === 'system'))
      const prompt = text([...body.messages].reverse().find((m) => m.role === 'user'))
      const reply = mockResearchReply(sys, prompt)
      await new Promise((r) => setTimeout(r, delay))
      if (!body.stream) return Response.json({ id: `m${llmCalls}`, object: 'chat.completion', model: body.model, choices: [{ index: 0, message: { role: 'assistant', content: reply }, finish_reason: 'stop' }], usage: { prompt_tokens: prompt.length, completion_tokens: reply.length } })
      const enc = new TextEncoder()
      const stream = new ReadableStream({
        start(c) {
          for (let i = 0; i < reply.length; i += 400) c.enqueue(enc.encode(`data: ${JSON.stringify({ id: `m${llmCalls}`, object: 'chat.completion.chunk', model: body.model, choices: [{ index: 0, delta: { content: reply.slice(i, i + 400) } }] })}\n\n`))
          c.enqueue(enc.encode(`data: ${JSON.stringify({ id: `m${llmCalls}`, object: 'chat.completion.chunk', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`))
          c.close()
        },
      })
      return new Response(stream, { headers: { 'Content-Type': 'text/event-stream' } })
    }
    if (u.pathname.endsWith('/models')) return Response.json({ data: [{ id: 'mock-research' }] })
    try { return mockScholarResponse(req.url, state) } catch (e) { return new Response(String(e), { status: 500 }) }
  },
})
console.log(`research mocks on :${port}`)
