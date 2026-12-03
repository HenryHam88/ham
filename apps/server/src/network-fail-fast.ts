/**
 * 网络切换快速失败（运行在 Agent 运行时子进程内）：
 * 手机从 Wi-Fi 切到 5G、VPN 重连后，旧 TCP 连接往往静默失效，进行中的模型流式请求会一直等到 5 分钟空闲超时。
 * 收到宿主的“网络已切换”通知后，让进行中的 POST 请求（模型调用）立即以可重试的网络错误失败，
 * Pi 的原生重试会用新连接重新请求本轮。
 */
const NETWORK_ERROR = (reason: string): TypeError =>
  new TypeError(`fetch failed: network connection lost（网络已切换：${reason}），正在用新连接重试`)

interface InFlight { abort: (err: Error) => void }
const inFlight = new Set<InFlight>()
let installed = false

export function inFlightCount(): number { return inFlight.size }

export function failInFlightRequests(reason = 'changed'): number {
  const list = [...inFlight]
  inFlight.clear()
  for (const r of list) { try { r.abort(NETWORK_ERROR(reason)) } catch { /* 忽略 */ } }
  if (list.length) console.warn(`[网络] 网络已切换（${reason}），中断 ${list.length} 个进行中的模型请求以便重试`)
  return list.length
}

export function installNetworkFailFast(): void {
  if (installed || typeof globalThis.fetch !== 'function') return
  installed = true
  const original = globalThis.fetch
  globalThis.fetch = (async (input: Parameters<typeof fetch>[0], init?: RequestInit): Promise<Response> => {
    const method = (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase()
    if (method !== 'POST') return original(input, init)
    const ctl = new AbortController()
    let bodyCtl: ReadableStreamDefaultController<Uint8Array> | null = null
    let upstream: ReadableStreamDefaultReader<Uint8Array> | null = null
    const entry: InFlight = {
      abort: (err) => {
        if (bodyCtl) { try { bodyCtl.error(err) } catch { /* 已结束 */ } void upstream?.cancel(err).catch(() => {}) }
        else ctl.abort(err)
      },
    }
    inFlight.add(entry)
    const signal = init?.signal ? AbortSignal.any([init.signal, ctl.signal]) : ctl.signal
    let res: Response
    try {
      res = await original(input, { ...init, signal })
    } catch (e) { inFlight.delete(entry); throw e }
    if (!res.body) { inFlight.delete(entry); return res }
    upstream = res.body.getReader()
    const reader = upstream
    const body = new ReadableStream<Uint8Array>({
      start(c) { bodyCtl = c },
      async pull(c) {
        try {
          const { done, value } = await reader.read()
          if (done) { inFlight.delete(entry); c.close() } else c.enqueue(value)
        } catch (e) { inFlight.delete(entry); try { c.error(e) } catch { /* 已出错 */ } }
      },
      cancel(reason) { inFlight.delete(entry); return reader.cancel(reason) },
    })
    return new Response(body, { status: res.status, statusText: res.statusText, headers: res.headers })
  }) as typeof fetch
}
