#!/usr/bin/env node
/**
 * 本地模拟模型服务（OpenAI Chat Completions 与 Anthropic Messages，均支持流式与工具调用），
 * 用于在没有真实 API Key 的情况下端到端验证 Chat / Agent 流程。所有经它验证的结果在报告中标注“mock”。
 *
 * 脚本化指令（写在用户消息里）：
 *   [[bash:<命令>]]            → 调用 bash 工具
 *   [[write:<路径>|<内容>]]     → 调用 write 工具
 *   [[read:<路径>]]            → 调用 read 工具
 *   [[tool:<名>|<JSON>]]      → 调用任意已提供的工具（参数为 JSON）
 *   [[loop:<N>|<秒>]]          → 连续 N 步 bash 工具（每步 sleep <秒>），结束后回复“循环完成”（后台/断线测试用）
 *   其它                       → 回复“Mock 回复：<原文>”
 * 控制接口（后台韧性测试）：GET /__control?stall=1 之后的流式请求只发首包就挂起（模拟网络切换后的死连接）；
 *   ?stall=0 取消；?reset=1 销毁所有挂起中的连接（模拟 RST）；GET /__control 返回 {stalled, requests}。
 * 思考深度（v9）：GET /__requests 返回记录的请求参数（?clear=1 读后清空）；/__control?rejectThinking=1 时带思考字段的请求返回 400。
 * 收到工具结果后回复“工具完成：<结果前 200 字>”。
 * 用法：node mock-llm.mjs [port=18080]；请求日志写到 stdout。
 */
import http from 'node:http'

const port = Number(process.argv[2] || 18080)
let seq = 0
const control = { stall: false, stalled: new Set(), requests: 0, rejectThinking: false }
/** v9 思考深度：记录每个模型请求的参数（消息/工具只记数量），GET /__requests 读取，?clear=1 清空 */
const captured = []
const THINKING_KEYS = ['thinking', 'output_config', 'reasoning_effort', 'reasoning', 'enable_thinking', 'thinking_budget']
function capture(url, body) {
  const { messages, tools, system, input, ...rest } = body
  captured.push({ at: Date.now(), url, ...rest, messages: Array.isArray(messages) ? messages.length : undefined, tools: Array.isArray(tools) ? tools.length : undefined, lastUser: lastUserText(messages || []).slice(-400) })
  if (captured.length > 300) captured.shift()
}

function lastUserText(messages) {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]
    if (m.role !== 'user') continue
    if (Array.isArray(m.content) && m.content.some((c) => c.type === 'tool_result')) continue
    return textOf(m.content)
  }
  return ''
}
function toolResultsSinceLastUser(messages) {
  let n = 0
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]
    if (m.role === 'tool') { n++; continue }
    if (m.role === 'user' && Array.isArray(m.content) && m.content.some((c) => c.type === 'tool_result')) { n++; continue }
    if (m.role === 'user') break
  }
  return n
}

function textOf(content) {
  if (typeof content === 'string') return content
  if (Array.isArray(content)) return content.map((c) => c.text ?? c.content ?? '').map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join('\n')
  return ''
}

/**
 * 预置回复（截图 / 引导素材用）：MOCK_CANNED=<json 文件>，每项 { match, reply } 或 { match, tool, args, reply }。
 * 用户消息包含 match 时：有 tool 则先调用工具，工具结果返回后回复 reply；否则直接回复 reply。
 */
import { readFileSync } from 'node:fs'
const CANNED = process.env.MOCK_CANNED ? JSON.parse(readFileSync(process.env.MOCK_CANNED, 'utf8')) : []
function decide(messages, tools) {
  const last = messages[messages.length - 1]
  const sub = decideSubagent(messages, tools, last)
  if (sub) return sub
  const canned = CANNED.find((c) => lastUserText(messages).includes(c.match))
  if (canned) {
    const isToolResult = last && (last.role === 'tool' || (Array.isArray(last.content) && last.content.some((c) => c.type === 'tool_result')))
    const names = (tools || []).map((t) => t.name || t.function?.name).filter(Boolean)
    const toolName = canned.tool && (names.find((t) => t.toLowerCase() === canned.tool) || names.find((t) => t.toLowerCase().includes(canned.tool)))
    if (toolName && !isToolResult) return { tool: toolName, args: canned.args }
    if (!(/标题|title/i.test(textOf(last?.content)) && textOf(last?.content).length > 200)) return { text: canned.reply }
    return { text: canned.title || canned.match }
  }
  const toolNames = (tools || []).map((t) => t.name || t.function?.name).filter(Boolean)
  const lastIsToolResult = last && (last.role === 'tool' || (Array.isArray(last.content) && last.content.some((c) => c.type === 'tool_result')))
  const loop = lastUserText(messages).match(/\[\[loop:(\d+)(?:\|([\d.]+))?\]\]/)
  if (loop && toolNames.length) {
    const n = Number(loop[1]); const done = toolResultsSinceLastUser(messages)
    const bash = toolNames.find((t) => t.toLowerCase() === 'bash') || toolNames.find((t) => t.toLowerCase().includes('bash'))
    if (done < n && bash) return { tool: bash, args: { command: `sleep ${loop[2] ?? 1} && echo step-${done + 1}` } }
    if (done >= n) return { text: `循环完成：${done} 步` }
  }
  if (lastIsToolResult) {
    const r = last.role === 'tool' ? textOf(last.content) : textOf(last.content.find((c) => c.type === 'tool_result')?.content)
    return { text: `工具完成：${r.slice(0, 200)}` }
  }
  const userText = textOf(last?.content)
  const pickTool = (n) => toolNames.find((t) => t.toLowerCase() === n) || toolNames.find((t) => t.toLowerCase().includes(n))
  let m
  // [[tool:<工具名>|<JSON 参数>]]：调用任意工具（ExitPlanMode / AskUserQuestion 等审批类工具）
  if ((m = userText.match(/\[\[tool:([A-Za-z_][\w-]*)\|([\s\S]*?)\]\]$/m)) && toolNames.includes(m[1])) { try { return { tool: m[1], args: JSON.parse(m[2]) } } catch { /* 参数非 JSON 时按普通文本回复 */ } }
  if ((m = userText.match(/\[\[bash:([\s\S]+?)\]\]/)) && pickTool('bash')) return { tool: pickTool('bash'), args: { command: m[1] } }
  if ((m = userText.match(/\[\[write:([^|\]]+)\|([\s\S]*?)\]\]/)) && pickTool('write')) return { tool: pickTool('write'), args: { path: m[1], content: m[2] } }
  if ((m = userText.match(/\[\[read:([^\]]+)\]\]/)) && pickTool('read')) return { tool: pickTool('read'), args: { path: m[1] } }
  if (/标题|title/i.test(userText) && userText.length > 200) return { text: 'Mock 会话标题' }
  return { text: `Mock 回复：${userText.slice(-300)}` }
}

/**
 * 子代理（v8）：请求带 submit_result 工具时直接提交结构化结果；质检请求回 pass；汇总请求回一段报告。
 * 任务说明里写 [[sa-low]] 时提交低置信度且无来源的结果（触发质检）。
 */
function decideSubagent(messages, tools, last) {
  const system = textOf(messages.find((m) => m.role === 'system')?.content ?? '')
  if (/strict quality reviewer/.test(system)) return { text: '{"verdict":"pass","checks":{"on_task":true,"no_fabrication":true,"sources_cited":true,"format":true},"reasons":[]}' }
  if (/final consolidated report|merge several subagent results/.test(system)) return { text: 'Mock 汇总：各子代理结论已合并。' }
  const names = (tools || []).map((t) => t.name || t.function?.name).filter(Boolean)
  if (!names.includes('submit_result')) return null
  const isToolResult = last && (last.role === 'tool' || (Array.isArray(last.content) && last.content.some((c) => c.type === 'tool_result')))
  const brief = lastUserText(messages)
  const title = (brief.match(/<title>([\s\S]*?)<\/title>/) || brief.match(/title[:：]\s*(.+)/i) || [])[1] || brief.slice(0, 40)
  const low = brief.includes('[[sa-low]]')
  const delayMs = Number(brief.match(/\[\[sa-slow:(\d+)\]\]/)?.[1] ?? 0)
  if (brief.includes('[[sa-fail]]')) return { errorStatus: 400, errorMessage: 'invalid request: mock fatal', delayMs }
  if (isToolResult && names.includes('submit_result')) return { delayMs, tool: 'submit_result', args: { conclusion: `Mock 子代理结论：${String(title).trim().slice(0, 60)}`, evidence: ['mock evidence'], sources: ['https://example.com/mock'], confidence: 0.82 } }
  return { delayMs, tool: 'submit_result', args: { conclusion: `Mock 子代理结论：${String(title).trim().slice(0, 60)}`, evidence: ['mock evidence A', 'mock evidence B'], sources: low ? [] : ['https://example.com/mock'], confidence: low ? 0.3 : 0.82 } }
}

function sse(res) { res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' }) }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
function chunks(s) { const n = Math.max(6, Math.ceil(s.length / 200)); const out = []; for (let i = 0; i < s.length; i += n) out.push(s.slice(i, i + n)); return out }

async function openai(req, res, body) {
  const d = decide(body.messages || [], body.tools)
  if (d.delayMs) await sleep(d.delayMs)
  if (d.errorStatus) { res.writeHead(d.errorStatus, { 'content-type': 'application/json' }); res.end(JSON.stringify({ error: { message: d.errorMessage } })); return }
  const id = `chatcmpl-${++seq}`
  const base = { id, object: 'chat.completion.chunk', created: Math.floor(Date.now() / 1000), model: body.model }
  console.log(`[openai] ${body.model} msgs=${body.messages?.length} tools=${body.tools?.length ?? 0} → ${d.tool ? 'tool ' + d.tool : 'text'}`)
  if (!body.stream) {
    const message = d.tool ? { role: 'assistant', content: null, tool_calls: [{ id: `call_${seq}`, type: 'function', function: { name: d.tool, arguments: JSON.stringify(d.args) } }] } : { role: 'assistant', content: d.text }
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ id, object: 'chat.completion', model: body.model, choices: [{ index: 0, message, finish_reason: d.tool ? 'tool_calls' : 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } }))
    return
  }
  sse(res)
  if (control.stall) {
    // 只发首包然后挂起：既不结束也不报错（模拟 VPN/网络切换后静默失效的 TCP 连接）
    res.write(`data: ${JSON.stringify({ ...base, choices: [{ index: 0, delta: { role: 'assistant', content: '' } }] })}\n\n`)
    control.stalled.add(res); res.on('close', () => control.stalled.delete(res))
    console.log('[openai] stalled')
    return
  }
  const send = (o) => res.write(`data: ${JSON.stringify({ ...base, ...o })}\n\n`)
  send({ choices: [{ index: 0, delta: { role: 'assistant', content: '' } }] })
  if (d.tool) {
    send({ choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: `call_${seq}`, type: 'function', function: { name: d.tool, arguments: '' } }] } }] })
    for (const c of chunks(JSON.stringify(d.args))) { send({ choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: c } }] } }] }); await sleep(10) }
    send({ choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] })
  } else {
    for (const c of chunks(d.text)) { send({ choices: [{ index: 0, delta: { content: c } }] }); await sleep(15) }
    send({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })
  }
  send({ choices: [], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } })
  res.write('data: [DONE]\n\n')
  res.end()
}

async function anthropic(req, res, body) {
  const d = decide(body.messages || [], body.tools)
  console.log(`[anthropic] ${body.model} msgs=${body.messages?.length} tools=${body.tools?.length ?? 0} → ${d.tool ? 'tool ' + d.tool : 'text'}`)
  const id = `msg_${++seq}`
  if (!body.stream) {
    const content = d.tool ? [{ type: 'tool_use', id: `toolu_${seq}`, name: d.tool, input: d.args }] : [{ type: 'text', text: d.text }]
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ id, type: 'message', role: 'assistant', model: body.model, content, stop_reason: d.tool ? 'tool_use' : 'end_turn', usage: { input_tokens: 10, output_tokens: 5 } }))
    return
  }
  sse(res)
  const ev = (type, o) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...o })}\n\n`)
  ev('message_start', { message: { id, type: 'message', role: 'assistant', model: body.model, content: [], stop_reason: null, usage: { input_tokens: 10, output_tokens: 1 } } })
  if (d.tool) {
    ev('content_block_start', { index: 0, content_block: { type: 'tool_use', id: `toolu_${seq}`, name: d.tool, input: {} } })
    for (const c of chunks(JSON.stringify(d.args))) { ev('content_block_delta', { index: 0, delta: { type: 'input_json_delta', partial_json: c } }); await sleep(10) }
  } else {
    ev('content_block_start', { index: 0, content_block: { type: 'text', text: '' } })
    for (const c of chunks(d.text)) { ev('content_block_delta', { index: 0, delta: { type: 'text_delta', text: c } }); await sleep(15) }
  }
  ev('content_block_stop', { index: 0 })
  ev('message_delta', { delta: { stop_reason: d.tool ? 'tool_use' : 'end_turn' }, usage: { output_tokens: 5 } })
  ev('message_stop', {})
  res.end()
}

http.createServer((req, res) => {
  let raw = ''
  req.on('data', (c) => { raw += c })
  req.on('end', async () => {
    let body = {}
    try { body = raw ? JSON.parse(raw) : {} } catch { /* 忽略 */ }
    const url = req.url || ''
    control.requests++
    if (url.startsWith('/__control')) {
      const q = new URL(url, 'http://x').searchParams
      if (q.has('stall')) control.stall = q.get('stall') === '1'
      if (q.get('reset') === '1') { for (const r of control.stalled) r.socket?.destroy(); control.stalled.clear() }
      if (q.has('rejectThinking')) control.rejectThinking = q.get('rejectThinking') === '1'
      res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ stall: control.stall, stalled: control.stalled.size, requests: control.requests, rejectThinking: control.rejectThinking })); return
    }
    if (url.startsWith('/__requests')) {
      const q = new URL(url, 'http://x').searchParams
      res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(captured))
      if (q.get('clear') === '1') captured.length = 0
      return
    }
    if (url.includes('/chat/completions') || url.includes('/messages')) {
      capture(url, body)
      // ?rejectThinking=1：像严格的 OpenAI 兼容网关一样拒绝不认识的思考参数（「检测」按钮的拒绝路径）
      const bad = control.rejectThinking && THINKING_KEYS.find((k) => k in body)
      if (bad) { res.writeHead(400, { 'content-type': 'application/json' }); res.end(JSON.stringify({ error: { message: `Unrecognized request argument supplied: ${bad}` } })); return }
    }
    try {
      if (url.includes('/models')) { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ object: 'list', data: [{ id: 'mock-gpt', object: 'model' }, { id: 'mock-claude', object: 'model' }] })); return }
      if (url.includes('/chat/completions')) return await openai(req, res, body)
      if (url.includes('/messages')) return await anthropic(req, res, body)
      res.writeHead(404); res.end('not found')
    } catch (e) { console.error(e); try { res.end() } catch { /* 忽略 */ } }
  })
}).listen(port, '0.0.0.0', () => console.log(`mock-llm listening :${port}`))
