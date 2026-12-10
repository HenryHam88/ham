/**
 * 桌面版传输层：把 preload 暴露的 __hamDesktopTransport 包装成与安卓版相同的 window.__promaTransport
 * （invoke / on / off），让联网搜索、生图、子代理、科研界面在桌面版直接复用。
 * 安卓 / 远程网页版已有自己的 __promaTransport，此处不覆盖。
 */
type Listener = (...args: unknown[]) => void

interface DesktopBridge {
  invoke(channel: string, args: unknown[]): Promise<unknown>
  subscribe(channel: string, callback: Listener): () => void
}

export interface PromaTransportLike {
  invoke(channel: string, args: unknown[]): Promise<unknown>
  on(channel: string, listener: Listener): void
  off(channel: string, listener: Listener): void
}

export function createDesktopTransport(bridge: DesktopBridge): PromaTransportLike {
  const subs = new Map<string, Map<Listener, () => void>>()
  return {
    invoke: (channel, args) => bridge.invoke(channel, args ?? []),
    on(channel, listener) {
      let m = subs.get(channel)
      if (!m) { m = new Map(); subs.set(channel, m) }
      if (m.has(listener)) return
      m.set(listener, bridge.subscribe(channel, listener))
    },
    off(channel, listener) {
      const m = subs.get(channel)
      const unsubscribe = m?.get(listener)
      if (!unsubscribe) return
      unsubscribe()
      m!.delete(listener)
    },
  }
}

export function installDesktopTransport(): void {
  if (typeof window === 'undefined') return
  const w = window as unknown as { __promaTransport?: PromaTransportLike; __hamDesktopTransport?: DesktopBridge }
  if (w.__promaTransport || !w.__hamDesktopTransport) return
  w.__promaTransport = createDesktopTransport(w.__hamDesktopTransport)
}
