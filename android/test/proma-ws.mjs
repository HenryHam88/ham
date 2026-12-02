/** 极简 Proma 网关 WS 客户端（inv 调用 / ev 事件 / 终端输出自动 ack），供验证脚本复用 */
import WebSocket from '/workspace/proma-android/node_modules/ws/index.js'
export function connectProma(base, token, clientId = 'verify') {
  return new Promise((resolve) => {
    const ws = new WebSocket(base.replace(/^http/, 'ws') + '/api/ws')
    const pending = new Map(); const events = []; let n = 0
    const api = {
      ws, events,
      inv: (c, ...a) => new Promise((res) => { const i = ++n; pending.set(i, res); ws.send(JSON.stringify({ t: 'inv', i, c, a })) }),
      send: (c, ...a) => ws.send(JSON.stringify({ t: 'send', c, a })),
      waitEv: async (pred, ms, from = 0) => { const end = Date.now() + ms; while (Date.now() < end) { const e = events.slice(from).find(pred); if (e) return e; await new Promise((r) => setTimeout(r, 300)) } return null },
      close: () => ws.close(),
    }
    ws.on('open', () => ws.send(JSON.stringify({ t: 'hello', token, clientId, protocol: 1, device: { platform: 'verify' } })))
    ws.on('message', (raw) => {
      const m = JSON.parse(raw.toString())
      if (m.t === 'welcome') resolve(api)
      else if (m.t === 'auth-failed') resolve(null)
      else if (m.t === 'res') { pending.get(m.i)?.(m); pending.delete(m.i) }
      else if (m.t === 'ev') {
        events.push(m)
        const p = m.a?.[0]
        if (m.c === 'terminal:output' && p?.terminalId && Number.isSafeInteger(p.sequence)) api.send('terminal:ack-output', { terminalId: p.terminalId, sequence: p.sequence })
      } else events.push({ c: '__' + m.t, a: [m] })
    })
    ws.on('error', () => resolve(null)); ws.on('close', () => resolve(null))
  })
}
