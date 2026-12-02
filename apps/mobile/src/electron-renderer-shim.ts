/**
 * 浏览器/App 端的 `electron` 模块替身：让桌面版 preload（apps/electron/src/preload/index.ts）
 * 原样运行，ipcRenderer 调用全部经由 WebSocket 发往 Proma Server。
 */
import type { Transport } from './transport'

let transport: Transport | null = null
export function bindTransport(t: Transport): void { transport = t }
function t(): Transport {
  if (!transport) throw new Error('尚未连接服务器')
  return transport
}

type Listener = (...args: unknown[]) => void
const wrapped = new WeakMap<Listener, Map<string, Listener>>()

export const ipcRenderer = {
  invoke: (channel: string, ...args: unknown[]): Promise<unknown> => t().invoke(channel, args),
  send: (channel: string, ...args: unknown[]): void => t().send(channel, args),
  sendSync: (channel: string, ...args: unknown[]): unknown => t().sendSync(channel, args),
  on(channel: string, listener: Listener) { t().on(channel, listener); return ipcRenderer },
  once(channel: string, listener: Listener) {
    const w: Listener = (...a) => { t().off(channel, w); listener(...a) }
    let m = wrapped.get(listener)
    if (!m) { m = new Map(); wrapped.set(listener, m) }
    m.set(channel, w)
    t().on(channel, w)
    return ipcRenderer
  },
  removeListener(channel: string, listener: Listener) {
    t().off(channel, listener)
    const w = wrapped.get(listener)?.get(channel)
    if (w) t().off(channel, w)
    return ipcRenderer
  },
  off(channel: string, listener: Listener) { return ipcRenderer.removeListener(channel, listener) },
  removeAllListeners(channel?: string) { t().removeAll(channel); return ipcRenderer },
  postMessage: (): void => {},
}

export const contextBridge = {
  exposeInMainWorld(key: string, api: unknown): void {
    (window as unknown as Record<string, unknown>)[key] = api
  },
}

/** 手机/浏览器拿不到本地文件的真实路径：返回空串，界面会自动走"上传附件"分支 */
export const webUtils = { getPathForFile: (): string => '' }

export default { ipcRenderer, contextBridge, webUtils }
