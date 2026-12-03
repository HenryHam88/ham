#!/usr/bin/env node
/**
 * 后台韧性测试（宿主内核 + mock-llm，不需要模拟器）：
 *   catchup   运行中断开 WebSocket，几秒后带 lastSeq 重连 → 补发断线期间的事件，最终收到 complete
 *   stall     模型流静默挂起（mock /__control?stall=1）→ 内核看门狗在限定时间内结束本轮并标记中断；新消息能得到回复
 *   steer     挂起期间用户发送“继续”（submit-or-enqueue，interrupt）→ 不会石沉大海：要么中断挂起并回复，要么报错
 *   force     同 stall，但用户以 interrupt=false 发“继续”（界面以为没在运行）→ 看门狗强制打断并回复
 *   netchange 模型流挂起后触发“网络已切换”→ 进行中的请求快速失败并由 Pi 重试完成
 *   runtime   运行中杀掉 Agent 运行时子进程 → 本轮以错误结束，会话不再“运行中”，新消息能得到回复
 *   restart   运行中杀掉内核（由外部脚本完成），重启后 → 会话不在运行中、历史可读、末尾有中断提示，新消息能得到回复
 * 用法：node bg-resilience.mjs <base> <token> <mockBase> <case...>
 * 输出：每项 PASS/FAIL 与细节；全部通过退出码 0。
 */
import WebSocket from '/workspace/proma-android/node_modules/ws/index.js'
import { execSync } from 'node:child_process'
import { writeFileSync, readFileSync, existsSync } from 'node:fs'

const [base = 'http://127.0.0.1:28951', token = 'bgfix-token-0123456789abcdef0123', mock = 'http://127.0.0.1:18091', ...cases] = process.argv.slice(2)
const STATE = '/tmp/bgfix/state.json'
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const results = []
const check = (name, ok, detail = '') => { results.push({ name, ok }); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ' — ' + detail : ''}`) }

class Client {
  constructor(clientId) { this.clientId = clientId; this.events = []; this.pending = new Map(); this.n = 0; this.lastSeq = undefined; this.welcome = null }
  connect(lastSeq) {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(base.replace(/^http/, 'ws') + '/api/ws')
      this.ws = ws
      const t = setTimeout(() => reject(new Error('connect timeout')), 15000)
      ws.on('open', () => ws.send(JSON.stringify({ t: 'hello', token, clientId: this.clientId, lastSeq, protocol: 1, device: { platform: 'bg-test' } })))
      ws.on('message', (raw) => {
        const m = JSON.parse(raw.toString())
        if (m.t === 'welcome') { clearTimeout(t); this.welcome = m; if (this.lastSeq === undefined) this.lastSeq = m.seq; resolve(m) }
        else if (m.t === 'res') { this.pending.get(m.i)?.(m); this.pending.delete(m.i) }
        else if (m.t === 'ev') { this.lastSeq = m.s; this.events.push(m) }
      })
      ws.on('error', (e) => { clearTimeout(t); reject(e) })
    })
  }
  inv(c, ...a) { return new Promise((res) => { const i = ++this.n; this.pending.set(i, res); this.ws.send(JSON.stringify({ t: 'inv', i, c, a })) }) }
  async val(c, ...a) { const r = await this.inv(c, ...a); if (!r.ok) throw new Error(`${c}: ${r.e?.message}`); return r.v }
  async waitEv(pred, ms, from = 0) { const end = Date.now() + ms; while (Date.now() < end) { const e = this.events.slice(from).find(pred); if (e) return e; await sleep(200) } return null }
  close() { try { this.ws.terminate() } catch {} }
}

const sid = (e) => e.a?.[0]?.sessionId
async function setup(c) {
  await c.val('settings:update', { onboardingCompleted: true, onboardingVersion: 2 })
  let ch = (await c.val('channel:list')).find((x) => x.name === 'Mock OpenAI BG')
  if (!ch) ch = await c.val('channel:create', { name: 'Mock OpenAI BG', provider: 'openai', baseUrl: `${mock}/v1`, apiKey: 'sk-mock', models: [{ id: 'mock-gpt', name: 'Mock GPT', enabled: true }], enabled: true })
  const ws0 = (await c.val('agent:list-workspaces'))[0]
  return { ch, ws0 }
}
async function newSession(c, env, title) { return (await c.val('agent:create-session', title, env.ch.id, env.ws0.id)).id }
function sendInput(env, sessionId, text) { return { sessionId, userMessage: text, channelId: env.ch.id, modelId: 'mock-gpt', workspaceId: env.ws0.id, startedAt: Date.now(), permissionModeOverride: 'bypassPermissions' } }
async function isActive(c, sessionId) { const snap = await c.val('agent:active-sessions-snapshot'); return snap.some((s) => s.sessionId === sessionId) }
async function messages(c, sessionId) { return await c.val('agent:get-sdk-messages', sessionId) }
const textOfMsgs = (ms) => JSON.stringify(ms)
async function control(q) { return (await fetch(`${mock}/__control?${q}`)).json() }
/** 指定 uuid 的用户消息之后是否出现了 mock 的回复 */
function repliedAfter(msgs, uuid, text) {
  const i = msgs.findIndex((m) => m.type === 'user' && (m.uuid === uuid || JSON.stringify(m.message?.content ?? '').includes(text)) && (!uuid || m.uuid === uuid))
  if (i < 0) return false
  return msgs.slice(i + 1).some((m) => m.type === 'assistant' && JSON.stringify(m.message?.content ?? '').includes('Mock 回复') && JSON.stringify(m.message?.content ?? '').includes(text))
}
async function askAndExpectReply(c, env, sessionId, text, ms = 60000) {
  const from = c.events.length
  const qid = `q-${Date.now()}`
  const r = await c.inv('agent:submit-or-enqueue-message', { queueMessageId: qid, sessionId, userMessage: text, rawUserMessage: text, channelId: env.ch.id, modelId: 'mock-gpt', workspaceId: env.ws0.id, permissionModeOverride: 'bypassPermissions', dispatch: 'now', interrupt: false })
  if (!r.ok) return { ok: false, detail: `提交失败：${r.e?.message}` }
  const done = await c.waitEv((e) => e.c === 'agent:stream:complete' && sid(e) === sessionId, ms, from)
  const msgs = await messages(c, sessionId)
  const replied = repliedAfter(msgs, qid, text)
  if (!replied && process.env.DEBUG_BG) console.log(JSON.stringify(msgs.slice(-4)).slice(0, 3000))
  return { ok: !!done && replied, detail: `disposition=${r.v?.disposition} complete=${!!done} replied=${replied}` }
}

async function caseCatchup(env) {
  const a = new Client('bgtest-catchup-' + Date.now()); await a.connect()
  const s = await newSession(a, env, '断线补发')
  void a.inv('agent:send-message', sendInput(env, s, '[[loop:6|1]]'))
  await a.waitEv((e) => e.c === 'agent:stream:event' && sid(e) === s, 15000)
  await sleep(1500)
  const seqAtDrop = a.lastSeq; const before = a.events.length
  a.close()                                   // 模拟 WebView 进入后台、连接被系统掐断
  await sleep(6000)                           // 断线期间运行继续
  const b = new Client(a.clientId); b.lastSeq = seqAtDrop
  const w = await b.connect(seqAtDrop)
  const replayed = w.replayed
  const done = await b.waitEv((e) => e.c === 'agent:stream:complete' && sid(e) === s, 60000)
  const msgs = await messages(b, s)
  check('catchup: 重连带 lastSeq 不触发整页重载', w.resync === false, `resync=${w.resync}`)
  check('catchup: 断线期间的事件被补发', replayed > 0, `replayed=${replayed}，断线前已收 ${before} 条`)
  check('catchup: 服务端运行未随连接断开而停止，收到 complete', !!done)
  check('catchup: 结果已持久化（6 步 + 完成语）', textOfMsgs(msgs).includes('循环完成：6 步'))
  b.close()
}

async function caseStall(env) {
  const c = new Client('bgtest-stall-' + Date.now()); await c.connect()
  const s = await newSession(c, env, '模型流挂起')
  await control('stall=1')
  const from = c.events.length
  const t0 = Date.now()
  void c.inv('agent:send-message', sendInput(env, s, '你好，挂起测试'))
  await sleep(3000)
  check('stall: 挂起后会话处于运行中', await isActive(c, s))
  const limit = Number(process.env.STALL_WAIT_MS || 150000)
  const end = await c.waitEv((e) => (e.c === 'agent:stream:complete' || e.c === 'agent:stream:error') && sid(e) === s, limit, from)
  await control('stall=0')
  check(`stall: ${Math.round(limit / 1000)} 秒内本轮被结束（不会永远卡在运行中）`, !!end, end ? `${end.c} 用时 ${Math.round((Date.now() - t0) / 1000)}s：${JSON.stringify(end.a?.[0]?.error ?? '').slice(0, 160)}` : '')
  await sleep(1500)
  check('stall: 结束后会话不再运行中', !(await isActive(c, s)))
  const r = await askAndExpectReply(c, env, s, '继续')
  check('stall: 之后发“继续”能得到回复', r.ok, r.detail)
  await control('reset=1')
  c.close()
}

async function caseSteer(env) {
  const c = new Client('bgtest-steer-' + Date.now()); await c.connect()
  const s = await newSession(c, env, '挂起时插话')
  await control('stall=1')
  void c.inv('agent:send-message', sendInput(env, s, '你好，插话测试'))
  await sleep(3000)
  await control('stall=0')                    // 网络恢复，但旧连接仍是死的
  const from = c.events.length
  const qid = `q-${Date.now()}`
  const r = await c.inv('agent:submit-or-enqueue-message', { queueMessageId: qid, sessionId: s, userMessage: '?', rawUserMessage: '?', channelId: env.ch.id, modelId: 'mock-gpt', workspaceId: env.ws0.id, permissionModeOverride: 'bypassPermissions', dispatch: 'now', interrupt: true })
  const reply = await c.waitEv((e) => e.c === 'agent:stream:complete' && sid(e) === s, 60000, from)
  const msgs = await messages(c, s)
  check('steer: 挂起中插话“?”被接收', r.ok, r.ok ? `disposition=${r.v?.disposition}` : r.e?.message)
  check('steer: 插话后 60 秒内得到回复（中断挂起的模型请求）', !!reply && repliedAfter(msgs, qid, '?'), `complete=${!!reply}`)
  await control('reset=1')
  c.close()
}

/** 只挑本测试内核（HOME=TEST_HOME）的运行时子进程，绝不碰同机其他内核 */
async function caseForce(env) {
  // 用户界面以为没在运行（interrupt=false）时发“继续”：看门狗在等模型静默超过阈值后强制打断
  const c = new Client('bgtest-force-' + Date.now()); await c.connect()
  const s = await newSession(c, env, '静默后发继续')
  await control('stall=1')
  void c.inv('agent:send-message', sendInput(env, s, '你好，强制打断测试'))
  await sleep(Number(process.env.FORCE_WAIT_MS || 10000))
  await control('stall=0')
  check('force: 发“继续”前会话仍在运行（模型流挂起）', await isActive(c, s))
  const r = await askAndExpectReply(c, env, s, '继续', 40000)
  check('force: interrupt=false 的“继续”也能得到回复', r.ok, r.detail)
  await control('reset=1')
  c.close()
}

async function caseNetchange(env) {
  // 模型流挂起（死连接）→ 宿主报告网络切换 → 进行中的请求立即以网络错误失败 → Pi 自动重试并完成本轮
  const c = new Client('bgtest-net-' + Date.now()); await c.connect()
  const s = await newSession(c, env, '网络切换')
  await control('stall=1')
  const from = c.events.length
  void c.inv('agent:send-message', sendInput(env, s, '你好，网络切换测试'))
  await sleep(4000)
  await control('stall=0')
  const t0 = Date.now()
  const n = await c.inv('proma-server:network-changed', 'switched')
  const done = await c.waitEv((e) => e.c === 'agent:stream:complete' && sid(e) === s, 30000, from)
  const msgs = await messages(c, s)
  check('netchange: 通知到运行时子进程', n.ok && n.v >= 1, JSON.stringify(n.v ?? n.e))
  check('netchange: 30 秒内自动重试并完成本轮（不等 5 分钟空闲超时）', !!done && textOfMsgs(msgs).includes('Mock 回复'), `用时 ${Math.round((Date.now() - t0) / 1000)}s`)
  await control('reset=1')
  c.close()
}

function runtimePids() {
  const home = process.env.TEST_HOME || '/tmp/bgfix/home'
  let pids = []
  try { pids = execSync(`pgrep -f 'agent-runtime.cjs' || true`).toString().split(/\s+/).filter(Boolean).map(Number) } catch { return [] }
  return pids.filter((p) => {
    try { return readFileSync(`/proc/${p}/environ`, 'utf8').split('\0').includes(`HOME=${home}`) } catch { return false }
  })
}
async function caseRuntime(env) {
  const c = new Client('bgtest-runtime-' + Date.now()); await c.connect()
  const s = await newSession(c, env, '运行时被杀')
  const beforePids = new Set(runtimePids())
  const from = c.events.length
  void c.inv('agent:send-message', sendInput(env, s, '[[loop:8|1]]'))
  await c.waitEv((e) => e.c === 'agent:stream:event' && sid(e) === s, 20000, from)
  await sleep(2500)
  const fresh = runtimePids().filter((p) => !beforePids.has(p))
  for (const p of fresh) { try { process.kill(p, 'SIGKILL') } catch {} }
  const end = await c.waitEv((e) => (e.c === 'agent:stream:complete' || e.c === 'agent:stream:error') && sid(e) === s, 30000, from)
  check('runtime: 杀掉运行时子进程后本轮结束', !!end && fresh.length > 0, `killed=${fresh.join(',')} end=${end?.c} ${JSON.stringify(end?.a?.[0]?.error ?? '').slice(0, 120)}`)
  await sleep(1500)
  check('runtime: 会话不再运行中', !(await isActive(c, s)))
  const r = await askAndExpectReply(c, env, s, '继续')
  check('runtime: 新消息能得到回复', r.ok, r.detail)
  c.close()
}

async function caseRestartBefore(env) {
  const c = new Client('bgtest-restart-' + Date.now()); await c.connect()
  const s = await newSession(c, env, '内核被杀')
  void c.inv('agent:send-message', sendInput(env, s, '[[loop:20|1]]'))
  await c.waitEv((e) => e.c === 'agent:stream:event' && sid(e) === s, 20000)
  await sleep(4000)
  writeFileSync(STATE, JSON.stringify({ session: s, bootId: c.welcome.bootId, lastSeq: c.lastSeq, clientId: c.clientId }))
  console.log('READY_TO_KILL', s)
  c.close()
}
async function caseRestartAfter(env) {
  const st = JSON.parse(readFileSync(STATE, 'utf8'))
  const c = new Client(st.clientId); const w = await c.connect(st.lastSeq)
  check('restart: 重连后识别为内核重启（bootId 变化 → 客户端整页重新同步）', w.bootId !== st.bootId)
  check('restart: 会话不在运行中', !(await isActive(c, st.session)))
  const sessions = await c.val('agent:list-sessions')
  const meta = sessions.find((x) => x.id === st.session)
  const msgs = await messages(c, st.session)
  const txt = textOfMsgs(msgs)
  // 上游 Proma 在本轮结束时才把消息写入会话 JSONL；被杀时已完成的步骤保存在 Pi 会话文件（模型上下文）中，“继续”时模型能看到
  const home = process.env.TEST_HOME || '/tmp/bgfix/home'
  let piHas = false
  try { piHas = execSync(`grep -rl "step-1" ${home}/.proma/sdk-config/sessions || true`).toString().trim().length > 0 } catch {}
  check('restart: 已完成的工具步骤保存在模型上下文（Pi 会话文件）中', piHas)
  check('restart: 会话末尾有“任务被中断”提示', /任务在后台被中断|内核重启/.test(txt), `meta.lastRunInterrupted=${JSON.stringify(meta?.lastRunInterrupted ?? null)}`)
  const r = await askAndExpectReply(c, env, st.session, '继续')
  check('restart: 新消息能得到回复', r.ok, r.detail)
  c.close()
}

const c0 = new Client('bgtest-setup'); await c0.connect(); const env = await setup(c0); c0.close()
for (const k of cases) {
  console.log(`\n== ${k}`)
  try {
    if (k === 'catchup') await caseCatchup(env)
    else if (k === 'stall') await caseStall(env)
    else if (k === 'steer') await caseSteer(env)
    else if (k === 'force') await caseForce(env)
    else if (k === 'netchange') await caseNetchange(env)
    else if (k === 'runtime') await caseRuntime(env)
    else if (k === 'restart-before') await caseRestartBefore(env)
    else if (k === 'restart-after') await caseRestartAfter(env)
  } catch (e) { check(`${k}: 未抛异常`, false, String(e?.stack ?? e)) }
}
const failed = results.filter((r) => !r.ok).length
console.log(`\n${results.length - failed}/${results.length} 通过`)
process.exit(failed ? 1 : 0)
