/**
 * 服务器端 Electron 兼容层与网络层之间的"枢纽"。
 *
 * shim（模拟的 electron 模块）不直接依赖 WebSocket 服务器，
 * 而是通过这里注册的 ShimHub 把事件广播给客户端、向客户端发起交互请求
 * （例如远程文件选择框、确认框），从而避免循环依赖。
 */
import { AsyncLocalStorage } from 'node:async_hooks'

export interface ClientContext {
  /** 发起当前 IPC 调用的客户端 ID（同一设备重连后保持不变） */
  clientId: string
}

/** 记录"当前 IPC 调用是哪个客户端发起的"，用于把对话框定向发给该客户端 */
export const clientContext = new AsyncLocalStorage<ClientContext>()

export type ClientRequestKind = 'open-dialog' | 'save-dialog' | 'message-box'
export type ClientNoticeKind =
  | 'open-external'
  | 'open-file'
  | 'show-item'
  | 'clipboard-write'
  | 'notification'
  | 'download'
  | 'error-box'
  | 'unsupported'

export interface ShimHub {
  /** 把主进程 webContents.send 的事件广播给所有已连接客户端 */
  broadcast(channel: string, args: unknown[]): void
  /** 向指定客户端（缺省为任意在线客户端）发起需要用户响应的请求 */
  requestClient(clientId: string | undefined, kind: ClientRequestKind, payload: unknown): Promise<unknown>
  /** 向指定客户端（缺省为全部客户端）发送一次性通知 */
  notifyClient(clientId: string | undefined, kind: ClientNoticeKind, payload: unknown): void
  /** 为服务器上的文件签发一个带令牌的下载链接（相对路径，如 /api/download/<token>/name） */
  registerDownload(filePath: string, fileName?: string): string
}

let hub: ShimHub = {
  broadcast: () => {},
  requestClient: async () => undefined,
  notifyClient: () => {},
  registerDownload: () => '',
}

export function setShimHub(next: ShimHub): void {
  hub = next
}

export function getShimHub(): ShimHub {
  return hub
}

export function currentClientId(): string | undefined {
  return clientContext.getStore()?.clientId
}
