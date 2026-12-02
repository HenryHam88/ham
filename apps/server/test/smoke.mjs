// 网关冒烟测试：node test/smoke.mjs http://127.0.0.1:8787 <token>
import WebSocket from 'ws'
const base = process.argv[2] ?? 'http://127.0.0.1:8787'
const token = process.argv[3]
const results = []
const ok = (name, cond, extra = '') => { results.push([name, !!cond]); console.log(`${cond ? '✅' : '❌'} ${name} ${extra}`) }

const h = await (await fetch(`${base}/api/health`)).json()
ok('health', h.ok, JSON.stringify(h))
ok('无令牌访问 API 被拒绝', (await fetch(`${base}/api/devices`)).status === 401)
ok('错误令牌被拒绝', (await fetch(`${base}/api/devices`, { headers: { authorization: 'Bearer wrong' } })).status === 401)
ok('正确令牌通过', (await fetch(`${base}/api/auth/check`, { headers: { authorization: `Bearer ${token}` } })).status === 200)

function connect(tok) {
  return new Promise((resolve) => {
    const ws = new WebSocket(base.replace(/^http/, 'ws') + '/api/ws')
    const pending = new Map(); const events = []; let n = 0
    ws.on('open', () => ws.send(JSON.stringify({ t: 'hello', token: tok, clientId: 'smoke-test-client', protocol: 1, device: { platform: 'smoke' } })))
    ws.on('message', (raw) => {
      const m = JSON.parse(raw.toString())
      if (m.t === 'welcome') resolve({ ws, welcome: m, events, inv: (c, ...a) => new Promise((res) => { const i = ++n; pending.set(i, res); ws.send(JSON.stringify({ t: 'inv', i, c, a })) }) })
      else if (m.t === 'auth-failed') resolve({ failed: true })
      else if (m.t === 'res') { pending.get(m.i)?.(m); pending.delete(m.i) }
      else if (m.t === 'ev') events.push(m)
    })
    ws.on('close', () => resolve({ failed: true }))
  })
}
ok('WS 错误令牌被拒绝', (await connect('bad-token')).failed)
const c = await connect(token)
ok('WS 登录', c.welcome, JSON.stringify(c.welcome))
const ws1 = await c.inv('agent:list-workspaces')
ok('IPC: 列出工作区', ws1.ok && Array.isArray(ws1.v), `${ws1.v?.length} 个`)
const ch = await c.inv('channel:list')
ok('IPC: 列出渠道', ch.ok, ch.ok ? '' : ch.e.message)
const s = await c.inv('settings:get')
ok('IPC: 读取设置', s.ok, s.ok ? '' : s.e?.message)
const bad = await c.inv('no:such:channel')
ok('未知通道返回错误', !bad.ok)
// 终端：创建会话 → 输入命令 → 收到输出
const ws0 = ws1.v?.[0]
const sess = await c.inv('agent:create-session', 'smoke', undefined, ws0?.id)
ok('IPC: 创建 Agent 会话', sess.ok, sess.ok ? sess.v?.id : sess.e?.message)
if (sess.ok) {
  const t = await c.inv('terminal:create', { terminalId: 'smoke-term-1', sessionId: sess.v.id, cols: 80, rows: 24 })
  ok('终端创建', t.ok, t.ok ? JSON.stringify(t.v).slice(0, 120) : t.e?.message)
  if (t.ok) {
    const id = 'smoke-term-1'
    await c.inv('terminal:input', { terminalId: id, data: 'echo PROMA_TERM_OK_$((40+2))\r' })
    await new Promise((r) => setTimeout(r, 2500))
    const out = c.events.filter((e) => e.c.startsWith('terminal')).map((e) => JSON.stringify(e.a)).join('')
    ok('终端输出', out.includes('PROMA_TERM_OK_42'))
    await c.inv('terminal:kill', id)
  }
}
c.ws.close()
const failed = results.filter(([, v]) => !v).length
console.log(failed ? `\n${failed} 项失败` : '\n全部通过')
process.exit(failed ? 1 : 0)
