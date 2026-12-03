/**
 * 子进程（Agent 运行时 / 终端运行时）前置脚本。
 *
 * Electron utilityProcess 内可使用 process.parentPort 与 MessagePort 通信。
 * 服务器版用 child_process.fork + IPC（advanced 序列化）模拟同样的接口，
 * 让 apps/electron/src/utility/*.ts 无需修改即可运行。
 */
import { EventEmitter } from 'node:events'
import '../android/native-addon'
import { installNetworkFailFast, failInFlightRequests } from '../network-fail-fast'

installNetworkFailFast()

interface PortEvent { data: unknown; ports: unknown[] }

class ChildPort extends EventEmitter {
  private started = false
  private queue: PortEvent[] = []
  postMessage(data: unknown): void {
    if (process.connected) process.send?.({ __promaPort: true, data })
  }
  deliver(event: PortEvent): void {
    if (!this.started) { this.queue.push(event); return }
    this.emit('message', event)
  }
  start(): void {
    if (this.started) return
    this.started = true
    for (const e of this.queue.splice(0)) this.emit('message', e)
  }
  close(): void {
    if (process.connected) process.send?.({ __promaPortClose: true })
    this.emit('close')
  }
}

class ParentPort extends ChildPort {
  override postMessage(data: unknown): void {
    if (process.connected) process.send?.({ __promaParent: true, data })
  }
}

const parentPort = new ParentPort()
let transferredPort: ChildPort | null = null

process.on('message', (raw: unknown) => {
  const msg = raw as { __promaTransfer?: boolean; __promaPort?: boolean; __promaParent?: boolean; __promaPortClose?: boolean; data?: unknown }
  if (msg?.__promaTransfer) {
    transferredPort = new ChildPort()
    parentPort.deliver({ data: msg.data, ports: [transferredPort] })
  } else if (msg?.__promaPort) {
    transferredPort?.deliver({ data: msg.data, ports: [] })
  } else if (msg?.__promaPortClose) {
    transferredPort?.emit('close')
  } else if ((msg as { __promaNetworkChanged?: string })?.__promaNetworkChanged) {
    failInFlightRequests((msg as { __promaNetworkChanged: string }).__promaNetworkChanged)
  } else if (msg?.__promaParent) {
    parentPort.deliver({ data: msg.data, ports: [] })
  }
})

// 父进程断开（服务器重启/崩溃）时退出，避免遗留孤儿进程
process.on('disconnect', () => process.exit(0))

;(process as typeof process & { parentPort?: ParentPort }).parentPort = parentPort
