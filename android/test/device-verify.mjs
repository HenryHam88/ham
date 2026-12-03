#!/usr/bin/env node
/**
 * 设备端功能验证（经 adb forward 连接模拟器里的 Proma 内核网关）。
 * 用法：node device-verify.mjs <suite...>   suite: m0 m1 m2 m4 m5 all
 * 结果：控制台 ✅/❌，并写 JSON 到 /workspace/proma-android-shots/results-<suite>.json
 */
import { execFileSync } from 'node:child_process'
import { writeFileSync, mkdirSync, readFileSync } from 'node:fs'
const require_ = (p) => readFileSync(p, 'utf8')
import WebSocket from '/workspace/proma-android/node_modules/ws/index.js'

const ADB = '/workspace/tools/android-sdk/platform-tools/adb'
const adb = (...a) => execFileSync(ADB, a, { encoding: 'utf8' })
const sh = (cmd) => adb('shell', cmd)
const prefs = sh('run-as ai.proma.android cat shared_prefs/proma-core.xml')
const port = Number(prefs.match(/name="port" value="(\d+)"/)?.[1])
const token = prefs.match(/name="token">([^<]+)</)?.[1]
const LOCAL = 28787
adb('forward', `tcp:${LOCAL}`, `tcp:${port}`)
const base = `http://127.0.0.1:${LOCAL}`
const results = []
const ok = (name, cond, extra = '') => { results.push({ name, pass: !!cond, extra: String(extra).slice(0, 500) }); console.log(`${cond ? '✅' : '❌'} ${name} ${String(extra).slice(0, 300)}`) }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

function connect(tok) {
  return new Promise((resolve) => {
    const ws = new WebSocket(base.replace(/^http/, 'ws') + '/api/ws')
    const pending = new Map(); const events = []; let n = 0
    ws.on('open', () => ws.send(JSON.stringify({ t: 'hello', token: tok, clientId: 'device-verify', protocol: 1, device: { platform: 'verify' } })))
    ws.on('message', (raw) => {
      const m = JSON.parse(raw.toString())
      if (m.t === 'welcome') resolve({ ws, welcome: m, events, inv: (c, ...a) => new Promise((res) => { const i = ++n; pending.set(i, res); ws.send(JSON.stringify({ t: 'inv', i, c, a })) }) })
      else if (m.t === 'auth-failed') resolve({ failed: true })
      else if (m.t === 'res') { pending.get(m.i)?.(m); pending.delete(m.i) }
      else if (m.t === 'ev') {
        events.push(m)
        // 终端输出流控：与界面一样逐块确认，否则运行时只发第一块
        const p = m.a?.[0]
        if (m.c === 'terminal:output' && p?.terminalId && Number.isSafeInteger(p.sequence)) ws.send(JSON.stringify({ t: 'send', c: 'terminal:ack-output', a: [{ terminalId: p.terminalId, sequence: p.sequence }] }))
      }
    })
    ws.on('error', () => resolve({ failed: true }))
    ws.on('close', () => resolve({ failed: true }))
  })
}

async function termRun(c, sessionId, id, cmd, waitMs = 4000, marker) {
  const t = await c.inv('terminal:create', { terminalId: id, sessionId, cols: 120, rows: 40 })
  if (!t.ok) return { ok: false, out: t.e?.message }
  await sleep(1500)
  const start = c.events.length
  await c.inv('terminal:input', { terminalId: id, data: cmd + '\r' })
  const deadline = Date.now() + waitMs
  let out = ''
  while (Date.now() < deadline) {
    await sleep(300)
    out = c.events.slice(start).filter((e) => e.c === 'terminal:output' && e.a?.[0]?.terminalId === id).map((e) => e.a[0].data).join('')
    if (marker && out.includes(marker)) break
  }
  await c.inv('terminal:kill', id)
  return { ok: true, out }
}

const suites = new Set(process.argv.slice(2).length ? process.argv.slice(2) : ['m0'])
const all = suites.has('all')
const h = await (await fetch(`${base}/api/health`)).json().catch(() => ({}))
ok('内核 health', h.ok, JSON.stringify(h))
ok('无令牌访问 API 被拒绝', (await fetch(`${base}/api/devices`)).status === 401)
ok('WS 错误令牌被拒绝', (await connect('bad-token-xxxxxxxxxxxxxxxx')).failed)
const c = await connect(token)
ok('WS 令牌登录', !!c.welcome)
const wsl = await c.inv('agent:list-workspaces')
ok('IPC agent:list-workspaces', wsl.ok && Array.isArray(wsl.v), `${wsl.v?.length} 个工作区`)
const workspace = wsl.v?.[0]
let session
if (all || suites.has('m0') || suites.has('m4')) {
  const s = await c.inv('agent:create-session', 'verify', undefined, workspace?.id)
  ok('IPC agent:create-session', s.ok, s.ok ? s.v?.id : s.e?.message)
  session = s.v
  if (s.ok) {
    const r1 = await termRun(c, s.v.id, 'v-t1', 'echo PROMA_TERM_$((40+2)); uname -m; node -v; git --version; rg --version | head -1; echo DONE_$((1+1))', 8000, 'DONE_2')
    ok('终端（node-pty + bash 经 linker64）', r1.out.includes('PROMA_TERM_42'), r1.out.slice(0, 200))
    ok('前缀工具：node -v', /v24\.\d+/.test(r1.out))
    ok('前缀工具：git --version', /git version/.test(r1.out))
    ok('前缀工具：ripgrep', /ripgrep \d/.test(r1.out))
    const r2 = await termRun(c, s.v.id, 'v-t2', 'npm -v && npx --version && echo NPM_OK; curl -sI https://example.com | head -1; echo NET_DONE', 25000, 'NET_DONE')
    ok('前缀工具：npm / npx（shebang 经 termux-exec）', r2.out.includes('NPM_OK'), r2.out.slice(-200))
    ok('网络 + CA 证书（curl https）', /HTTP\/[\d.]+ \d{3}/.test(r2.out), r2.out.slice(-200))
    const r3 = await termRun(c, s.v.id, 'v-t3', 'printf "中文测试 %s\\n" OK_CN', 5000, 'OK_CN')
    ok('终端 UTF-8 中文输出', r3.out.includes('中文测试') || r3.out.includes('\\u4e2d'), r3.out.slice(-120))
  }
}
if (all || suites.has('m1') || suites.has('m2') || suites.has('m2p')) {
  const mockBase = process.env.MOCK_BASE || 'http://10.0.2.2:18080'
  const list = await c.inv('channel:list')
  let channel = list.v?.find?.((x) => x.name === 'Mock OpenAI')
  if (!channel) {
    const cr = await c.inv('channel:create', { name: 'Mock OpenAI', provider: 'openai', baseUrl: `${mockBase}/v1`, apiKey: 'sk-mock-key-123', models: [{ id: 'mock-gpt', name: 'Mock GPT', enabled: true }], enabled: true })
    ok('IPC channel:create（API Key 经 Keystore 主密钥加密）', cr.ok, cr.ok ? cr.v?.id : cr.e?.message)
    channel = cr.v
  }
  const dec = await c.inv('channel:decrypt-key', channel?.id)
  ok('渠道密钥可解密（safeStorage ↔ Keystore）', dec.ok && dec.v === 'sk-mock-key-123', dec.ok ? 'ok' : dec.e?.message)
  writeFileSync('/tmp/verify-channel.json', JSON.stringify(channel))
}

const waitEv = async (pred, ms) => { const end = Date.now() + ms; while (Date.now() < end) { const e = c.events.find(pred); if (e) return e; await sleep(500) } return null }
const evText = (from, pred) => c.events.slice(from).filter(pred).map((e) => JSON.stringify(e.a)).join('')
if (all || suites.has('m1')) {
  const channel = JSON.parse(require_('/tmp/verify-channel.json'))
  const conv = await c.inv('chat:create-conversation', 'verify-chat', 'mock-gpt', channel.id)
  ok('IPC chat:create-conversation', conv.ok, conv.ok ? conv.v?.id : conv.e?.message)
  if (conv.ok) {
    const cid = conv.v.id
    const from = c.events.length
    const send = await c.inv('chat:send-message', { conversationId: cid, userMessage: '你好 Android M1', messageHistory: [], channelId: channel.id, modelId: 'mock-gpt' })
    ok('IPC chat:send-message 受理', send.ok, send.ok ? '' : send.e?.message)
    const done = await waitEv((e) => (e.c === 'chat:stream:complete' || e.c === 'chat:stream:error') && e.a?.[0]?.conversationId === cid, 180000)
    ok('Chat 流式完成（mock 模型，经 10.0.2.2）', done?.c === 'chat:stream:complete', done ? JSON.stringify(done.a).slice(0, 200) : '超时')
    const chunks = evText(from, (e) => e.c === 'chat:stream:chunk' && e.a?.[0]?.conversationId === cid)
    ok('Chat 收到流式分块', chunks.includes('Mock'), chunks.slice(0, 200))
    const msgs = await c.inv('chat:get-messages', cid)
    const txt = JSON.stringify(msgs.v ?? '')
    ok('Chat 消息持久化（用户+助手）', msgs.ok && txt.includes('你好 Android M1') && txt.includes('Mock 回复'), txt.slice(0, 200))
    // 边界：不存在的渠道 → 明确错误（而不是挂起）
    const bad = await c.inv('chat:send-message', { conversationId: cid, userMessage: 'x', messageHistory: [], channelId: 'no-such-channel', modelId: 'mock-gpt' })
    const badEv = bad.ok ? await waitEv((e) => e.c === 'chat:stream:error' && e.a?.[0]?.conversationId === cid, 60000) : null
    ok('边界：无效渠道给出错误', !bad.ok || !!badEv, bad.ok ? JSON.stringify(badEv?.a ?? '').slice(0, 160) : bad.e?.message)
  }
}
if (all || suites.has('m2')) {
  const channel = JSON.parse(require_('/tmp/verify-channel.json'))
  const s = await c.inv('agent:create-session', 'verify-agent', channel.id, workspace?.id)
  ok('IPC agent:create-session（M2）', s.ok, s.ok ? s.v?.id : s.e?.message)
  if (s.ok) {
    const sid = s.v.id
    const run = async (label, msg, marker, ms = 400000) => {
      const from = c.events.length
      const r = await c.inv('agent:send-message', { sessionId: sid, userMessage: msg, channelId: channel.id, modelId: 'mock-gpt', workspaceId: workspace?.id, startedAt: Date.now() })
      if (!r.ok) return ok(label, false, r.e?.message)
      const done = await waitEv((e, i) => (e.c === 'agent:stream:complete' || e.c === 'agent:stream:error') && JSON.stringify(e.a).includes(sid) && c.events.indexOf(e) >= from, ms)
      const txt = evText(from, (e) => JSON.stringify(e.a).includes(sid))
      ok(label, done?.c === 'agent:stream:complete' && txt.includes(marker), done ? `${done.c} ${txt.length}B 含标记=${txt.includes(marker)}` : '超时')
      return txt
    }
    await run('Agent bash 工具调用（mock，[[bash]]）', '[[bash:echo AGENT_$((6*7)); uname -m; git --version]]', 'AGENT_42')
    await run('Agent write 工具（中文内容）', '[[write:verify-m2.txt|你好 Android Agent]]', '工具完成')
    await run('Agent read 工具读回', '[[read:verify-m2.txt]]', '你好 Android Agent')
    const sdk = await c.inv('agent:get-sdk-messages', sid)
    ok('Agent 消息持久化（agent:get-sdk-messages）', sdk.ok && JSON.stringify(sdk.v ?? '').includes('AGENT_42'), sdk.ok ? `${JSON.stringify(sdk.v).length}B` : sdk.e?.message)
  }
}
if (all || suites.has('m2p')) {
  // 审批流：计划模式拦截写操作 → ExitPlanMode 计划审批（拒绝 / 批准）→ AskUserQuestion 问答
  const channel = JSON.parse(require_('/tmp/verify-channel.json'))
  const s = await c.inv('agent:create-session', 'verify-approval', channel.id, workspace?.id)
  ok('M2P 建会话', s.ok, s.ok ? s.v.id : s.e?.message)
  const sid = s.v?.id
  // 与上游渲染进程一致：每次发送都带当前权限模式（permissionModeOverride），见 agent-orchestrator.ts:1154
  let permMode
  const sendA = async (msg) => { const from = c.events.length; const r = await c.inv('agent:send-message', { sessionId: sid, userMessage: msg, channelId: channel.id, modelId: 'mock-gpt', workspaceId: workspace?.id, startedAt: Date.now(), ...(permMode ? { permissionModeOverride: permMode } : {}) }); return { r, from } }
  const sessText = (from) => c.events.slice(from).filter((e) => JSON.stringify(e.a).includes(sid)).map((e) => JSON.stringify(e.a)).join('\n')
  const waitDone = (from, ms = 400000) => waitEv((e) => (e.c === 'agent:stream:complete' || e.c === 'agent:stream:error') && c.events.indexOf(e) >= from && JSON.stringify(e.a).includes(sid), ms)
  const waitText = async (from, re, ms) => { const end = Date.now() + ms; while (Date.now() < end) { const m = sessText(from).match(re); if (m) return m; await sleep(1000) } return null }
  if (sid) {
    let x = await sendA('[[bash:pwd]]'); await waitDone(x.from)
    const cwd = sessText(x.from).match(/(\/data\/data\/ai\.proma\.android\/home\/[^"\\]+?)(?:\\\\n|\\n|")/)?.[1]
    ok('M2P 会话工作目录', !!cwd, cwd)
    const pm = await c.inv('agent:update-session-permission-mode', sid, 'plan')
    ok('切换到计划模式（plan）', pm.ok, pm.ok ? '' : pm.e?.message)
    if (pm.ok) permMode = 'plan'
    x = await sendA('[[write:blocked-in-plan.txt|不应写入]]'); await waitDone(x.from)
    const t1 = sessText(x.from)
    ok('计划模式拦截写操作（Write 被拒绝）', /计划模式|plan mode|不允许|禁止|denied|blocked/i.test(t1) && !/工具完成：(Successfully|已写入|Wrote)/i.test(t1), (t1.match(/tool_result[^}]{0,200}/) || [''])[0].slice(0, 200))
    const planFile = `${cwd}/plan/verify-plan.md`
    x = await sendA(`[[write:${planFile}|# 计划\n1. 写入 approved.txt]]`); await waitDone(x.from)
    x = await sendA(`[[tool:ExitPlanMode|${JSON.stringify({ plan: '写入 approved.txt', planFile })}]]`)
    let m = await waitText(x.from, /exit_plan_mode_request[\s\S]*?"requestId":"([^"]+)"/, 300000)
    ok('ExitPlanMode 产生审批请求', !!m, m ? m[1] : sessText(x.from).slice(-300))
    if (m) {
      const deny = await c.inv('agent:exit-plan-mode:respond', { requestId: m[1], action: 'deny' })
      ok('审批：拒绝（deny）被受理', deny.ok, deny.ok ? '' : deny.e?.message)
      await waitDone(x.from)
      x = await sendA('[[write:after-deny.txt|x]]'); await waitDone(x.from)
      ok('拒绝后仍在计划模式（写操作仍被拦截）', !/工具完成：(Successfully|已写入|Wrote)/i.test(sessText(x.from)) && /计划模式|plan mode|不允许|禁止|denied|blocked/i.test(sessText(x.from)), (sessText(x.from).match(/tool_result[^}]{0,160}/) || [''])[0])
      x = await sendA(`[[tool:ExitPlanMode|${JSON.stringify({ plan: '写入 approved.txt', planFile })}]]`)
      m = await waitText(x.from, /exit_plan_mode_request[\s\S]*?"requestId":"([^"]+)"/, 300000)
      if (m) {
        const ap = await c.inv('agent:exit-plan-mode:respond', { requestId: m[1], action: 'approve_bypass' })
        if (ap.ok) permMode = 'bypassPermissions'
        ok('审批：批准（approve_bypass）被受理', ap.ok, ap.ok ? '' : ap.e?.message)
        await waitDone(x.from)
        ok('批准后退出计划模式（plan_mode_changed active=false）', /plan_mode_changed[\s\S]{0,200}"active":false/.test(sessText(x.from)), '')
        x = await sendA('[[write:approved.txt|批准后写入]]'); await waitDone(x.from)
        x = await sendA('[[read:approved.txt]]'); await waitDone(x.from)
        ok('批准后写操作成功并可读回', sessText(x.from).includes('批准后写入'), '')
      } else ok('第二次 ExitPlanMode 审批请求', false, '超时')
    }
    x = await sendA(`[[tool:AskUserQuestion|${JSON.stringify({ questions: [{ question: '选择部署目标', header: '目标', options: [{ label: '手机' }, { label: '平板' }] }] })}]]`)
    m = await waitText(x.from, /ask_user_request[\s\S]*?"requestId":"([^"]+)"/, 300000)
    ok('AskUserQuestion 产生问答请求', !!m, m ? m[1] : sessText(x.from).slice(-200))
    if (m) {
      const ans = await c.inv('agent:ask-user:respond', { requestId: m[1], answers: { '选择部署目标': '平板' } })
      ok('问答：提交答案被受理', ans.ok, ans.ok ? '' : ans.e?.message)
      await waitDone(x.from)
      ok('答案回到 Agent（工具结果含“平板”）', /工具完成：[^"]*平板/.test(sessText(x.from)), (sessText(x.from).match(/工具完成：[^"]{0,120}/) || [''])[0])
    }
  }
}
c.ws.close()
mkdirSync('/workspace/proma-android-shots', { recursive: true })
writeFileSync(`/workspace/proma-android-shots/results-${[...suites].join('-')}.json`, JSON.stringify({ at: new Date().toISOString(), results }, null, 1))
const failed = results.filter((r) => !r.pass).length
console.log(failed ? `\n${failed}/${results.length} 项失败` : `\n全部 ${results.length} 项通过`)
process.exit(failed ? 1 : 0)
