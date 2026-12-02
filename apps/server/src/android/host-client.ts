/**
 * 安卓宿主 Host RPC 客户端：通过抽象命名空间 Unix 套接字调用 Kotlin 宿主能力。
 * 协议见 apps/android/.../HostRpcServer.kt（每行一个 JSON）。断线自动重连，未连接时请求排队等待。
 */
import { connect, type Socket } from 'node:net'
import { EventEmitter } from 'node:events'

export const isAndroid = process.env.PROMA_ANDROID === '1'

interface Pending { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }

class HostClient extends EventEmitter {
  private socket: Socket | null = null
  private connected = false
  private buffer = ''
  private seq = 0
  private pending = new Map<number, Pending>()
  private queue: string[] = []
  private retry = 0

  start(): void {
    if (!isAndroid || this.socket) return
    const name = process.env.PROMA_HOST_SOCKET || 'ai.proma.android.host'
    const s = connect({ path: `\0${name}` })
    this.socket = s
    s.setEncoding('utf8')
    s.on('connect', () => {
      this.connected = true
      this.retry = 0
      for (const line of this.queue.splice(0)) s.write(line)
      this.emit('connected')
    })
    s.on('data', (chunk: string) => {
      this.buffer += chunk
      let idx: number
      while ((idx = this.buffer.indexOf('\n')) >= 0) {
        const line = this.buffer.slice(0, idx)
        this.buffer = this.buffer.slice(idx + 1)
        if (line.trim()) this.onLine(line)
      }
    })
    const onClose = (): void => {
      this.connected = false
      this.socket = null
      const delay = Math.min(5000, 200 * 2 ** this.retry++)
      setTimeout(() => this.start(), delay).unref()
    }
    s.on('error', () => { /* close 会随后触发 */ })
    s.on('close', onClose)
  }

  private onLine(line: string): void {
    let msg: { id?: number; result?: unknown; error?: { message?: string; code?: string }; event?: string; data?: unknown }
    try { msg = JSON.parse(line) } catch { return }
    if (msg.event) { this.emit('event', msg.event, msg.data); this.emit(`event:${msg.event}`, msg.data); return }
    if (typeof msg.id !== 'number') return
    const p = this.pending.get(msg.id)
    if (!p) return
    this.pending.delete(msg.id)
    clearTimeout(p.timer)
    if (msg.error) {
      const err = new Error(msg.error.message || '宿主调用失败') as Error & { code?: string }
      err.code = msg.error.code
      p.reject(err)
    } else p.resolve(msg.result)
  }

  call<T = unknown>(method: string, params: Record<string, unknown> = {}, timeoutMs = 10 * 60_000): Promise<T> {
    if (!isAndroid) return Promise.reject(new Error(`非安卓环境无法调用宿主方法 ${method}`))
    this.start()
    const id = ++this.seq
    const line = JSON.stringify({ id, method, params: { ...params, __timeoutMs: timeoutMs } }) + '\n'
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error(`宿主方法 ${method} 超时`))
      }, timeoutMs + 2000)
      timer.unref?.()
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject, timer })
      if (this.connected && this.socket) this.socket.write(line)
      else this.queue.push(line)
    })
  }

  isConnected(): boolean { return this.connected }
}

export const host = new HostClient()
