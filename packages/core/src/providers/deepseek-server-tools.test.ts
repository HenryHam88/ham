import { describe, expect, test } from 'bun:test'
import { AnthropicAdapter } from './anthropic-adapter.ts'
import { streamSSE } from './sse-reader.ts'
import type { StreamRequestInput } from './types.ts'

const base: StreamRequestInput = {
  baseUrl: 'https://api.deepseek.com/anthropic',
  apiKey: 'k',
  modelId: 'deepseek-chat',
  history: [],
  userMessage: 'hi',
  attachments: [],
  readImageAttachments: () => [],
} as unknown as StreamRequestInput

const SERVER_TOOLS = [{ type: 'deepseek_web_search', name: 'deepseek_web_search' }]

function sse(events: unknown[]): Response {
  const body = events.map((e) => `event: x\ndata: ${JSON.stringify(e)}\n\n`).join('')
  return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } })
}

describe('DeepSeek server tools', () => {
  test('serverTools are appended to tools and history blocks replayed', () => {
    const adapter = new AnthropicAdapter('deepseek')
    const blocks = [{ type: 'server_tool_use', id: 's1', name: 'deepseek_web_search', input: { query: 'x' } }, { type: 'web_search_tool_result', tool_use_id: 's1', content: [] }]
    const input = {
      ...base,
      tools: [{ name: 'Memory', description: 'm', parameters: { type: 'object', properties: {} } }],
      serverTools: SERVER_TOOLS,
      history: [{ id: 'a', role: 'assistant', content: 'answer', createdAt: 0, serverToolBlocks: blocks }],
    } as unknown as StreamRequestInput
    const body = JSON.parse(adapter.buildStreamRequest(input).body)
    expect(body.tools).toHaveLength(2)
    expect(body.tools[1]).toEqual(SERVER_TOOLS[0])
    expect(body.messages[0].content).toEqual([...blocks, { type: 'text', text: 'answer' }])
    expect(body.tool_choice).toBeUndefined()

    const noReplay = JSON.parse(adapter.buildStreamRequest({ ...input, replayServerBlocks: false }).body)
    expect(noReplay.messages[0].content).toBe('answer')
    const noServer = JSON.parse(adapter.buildStreamRequest({ ...input, serverTools: undefined }).body)
    expect(noServer.messages[0].content).toBe('answer')
    expect(noServer.tools).toHaveLength(1)
  })

  test('continuation sends server blocks back unchanged before text', () => {
    const adapter = new AnthropicAdapter('deepseek')
    const blk = { type: 'server_tool_use', id: 's2', name: 'deepseek_read_url', input: { url: 'https://a.com' }, signature: 'sig' }
    const body = JSON.parse(adapter.buildStreamRequest({
      ...base,
      serverTools: SERVER_TOOLS,
      continuationMessages: [{ role: 'assistant', content: 'partial', toolCalls: [], serverBlocks: [blk] }],
    }).body)
    const last = body.messages[body.messages.length - 1]
    expect(last.role).toBe('assistant')
    expect(last.content).toEqual([blk, { type: 'text', text: 'partial' }])
  })

  test('streamSSE collects server blocks, streamed input and text', async () => {
    const adapter = new AnthropicAdapter('deepseek')
    const events = [
      { type: 'message_start', message: {} },
      { type: 'content_block_start', index: 0, content_block: { type: 'server_tool_use', id: 's1', name: 'deepseek_web_search', input: {} } },
      { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: '{"query":' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: '"proma"}' } },
      { type: 'content_block_stop', index: 0 },
      { type: 'content_block_start', index: 1, content_block: { type: 'web_search_tool_result', tool_use_id: 's1', content: [{ type: 'web_search_result', title: 'T', url: 'https://t.com' }] } },
      { type: 'content_block_stop', index: 1 },
      { type: 'content_block_start', index: 2, content_block: { type: 'text', text: '' } },
      { type: 'content_block_delta', index: 2, delta: { type: 'citations_delta', citation: { url: 'https://t.com' } } },
      { type: 'content_block_delta', index: 2, delta: { type: 'text_delta', text: 'Done' } },
      { type: 'content_block_stop', index: 2 },
      { type: 'message_delta', delta: { stop_reason: 'end_turn' } },
    ]
    const seen: string[] = []
    const r = await streamSSE({
      request: adapter.buildStreamRequest({ ...base, serverTools: SERVER_TOOLS }),
      adapter,
      onEvent: (e) => seen.push(e.type),
      fetchFn: (async () => sse(events)) as unknown as typeof fetch,
    })
    expect(r.content).toBe('Done')
    expect(r.toolCalls).toHaveLength(0)
    expect(r.serverBlocks).toHaveLength(2)
    expect(r.serverBlocks[0].input).toEqual({ query: 'proma' })
    expect(r.stopReason).toBe('end_turn')
    expect(seen.filter((t) => t === 'server_tool_block')).toHaveLength(2)
  })

  test('error event after HTTP 200 throws', async () => {
    const adapter = new AnthropicAdapter('deepseek')
    const p = streamSSE({
      request: adapter.buildStreamRequest(base),
      adapter,
      onEvent: () => {},
      fetchFn: (async () => sse([{ type: 'error', error: { type: 'overloaded_error', message: 'search failed' } }])) as unknown as typeof fetch,
    })
    await expect(p).rejects.toThrow('search failed')
  })

  test('HTTP 400 carries status for fallback', async () => {
    const adapter = new AnthropicAdapter('deepseek')
    const p = streamSSE({
      request: adapter.buildStreamRequest(base),
      adapter,
      onEvent: () => {},
      fetchFn: (async () => new Response('{"error":{"message":"other tools cannot be used together"}}', { status: 400 })) as unknown as typeof fetch,
    })
    await expect(p).rejects.toMatchObject({ status: 400 })
  })
})
