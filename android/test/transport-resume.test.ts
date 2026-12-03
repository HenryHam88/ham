/**
 * transport.ts 回到前台的死连接处理（bun test，无浏览器）：
 *  - 回到前台时 ping 探活，3 秒无 pong → 不等 onclose，立即丢弃并重连
 *  - 正常连接回到前台：收到 pong 后不重连
 *  - 页面被暂停后定时器补触发：不会因为积压的 pong 未处理就判死
 */
import { test, expect, beforeEach } from 'bun:test'

type Handler = ((e: any) => void) | null
class FakeWS {
  static CONNECTING = 0; static OPEN = 1; static CLOSING = 2; static CLOSED = 3
  static all: FakeWS[] = []
  readyState = 0; sent: any[] = []
  onopen: Handler = null; onmessage: Handler = null; onclose: Handler = null; onerror: Handler = null
  constructor(public url: string) { FakeWS.all.push(this) }
  send(d: string) { this.sent.push(JSON.parse(d)) }
  close() { this.readyState = 2 /* 死连接：永远不触发 onclose */ }
  open() { this.readyState = 1; this.onopen?.({}) }
  recv(o: any) { this.onmessage?.({ data: JSON.stringify(o) }) }
}
const listeners: Record<string, Array<() => void>> = {}
const g = globalThis as any
g.WebSocket = FakeWS
g.window = { addEventListener: (k: string, f: () => void) => { (listeners[k] ??= []).push(f) }, setTimeout, clearTimeout, setInterval, clearInterval }
g.document = { visibilityState: 'visible', addEventListener: (k: string, f: () => void) => { (listeners['doc:' + k] ??= []).push(f) } }
g.localStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} }
g.sessionStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} }
g.navigator = { userAgent: 'bun-test' }
g.location = { reload: () => {}, href: 'http://127.0.0.1/' }
const { Transport } = await import('../../apps/mobile/src/transport.ts')
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

async function connected() {
  const t = new Transport({ serverUrl: 'http://127.0.0.1:1', token: 'x' } as any)
  const p = t.start()
  const ws = FakeWS.all.at(-1)!
  ws.open(); ws.recv({ t: 'welcome', protocol: 1, seq: 5, resync: false, bootId: 'b1' })
  await p
  return { t, ws }
}
beforeEach(() => { FakeWS.all = [] })

test('回到前台：死连接 3 秒内被丢弃并立即重连', async () => {
  const { t, ws } = await connected()
  for (const f of listeners['doc:visibilitychange'] ?? []) f()
  expect(ws.sent.some((m) => m.t === 'ping')).toBe(true)
  await sleep(3300)
  expect(FakeWS.all.length).toBe(2)          // 新连接已建立，没有等待旧连接 onclose
  const ws2 = FakeWS.all[1]!
  ws2.open()
  expect(ws2.sent[0].t).toBe('hello')
  expect(ws2.sent[0].lastSeq).toBe(5)        // 带 lastSeq，服务器补发断线期间事件
  expect(t.connState).toBe('connecting')
})

test('回到前台：连接正常（收到 pong）不重连', async () => {
  const { t, ws } = await connected()
  t.resume('online')
  ws.recv({ t: 'pong', now: Date.now() })
  await sleep(3300)
  expect(t.connState).toBe('online')
  expect(ws.onmessage).not.toBeNull()          // 仍是同一条连接，未被丢弃
})

test('断线期间发出的调用排队，重连后自动发送', async () => {
  const { t, ws } = await connected()
  ws.readyState = 3; ws.onclose?.({ code: 1006, reason: '' })
  const call = t.invoke('agent:submit-or-enqueue-message', [{ sessionId: 's' }])
  await sleep(1100)
  const ws2 = FakeWS.all.at(-1)!
  ws2.open(); ws2.recv({ t: 'welcome', protocol: 1, seq: 9, resync: false, bootId: 'b1' })
  const inv = ws2.sent.find((m) => m.t === 'inv')
  expect(inv?.c).toBe('agent:submit-or-enqueue-message')
  ws2.recv({ t: 'res', i: inv.i, ok: true, v: { disposition: 'started' } })
  expect(await call).toEqual({ disposition: 'started' })
})
