/**
 * 网络切换通知：宿主（ConnectivityManager 默认网络变化）→ 内核 → 所有 Agent 运行时子进程，
 * 子进程让进行中的模型请求快速失败并由 Pi 重试（见 network-fail-fast.ts）。
 */
import { ipcMain } from 'electron'
import { broadcastToUtilityChildren } from './shim/electron-main'
import { log } from './log'

export function notifyNetworkChanged(reason: string): number {
  const n = broadcastToUtilityChildren({ __promaNetworkChanged: reason || 'changed' })
  log.info(`[网络] 网络已切换（${reason}），已通知 ${n} 个运行时子进程`)
  return n
}

export function registerNetworkChangeIpc(): void {
  // 宿主事件之外的入口：设置页/诊断与宿主侧测试可手动触发
  ipcMain.handle('proma-server:network-changed', (_e, reason?: string) => notifyNetworkChanged(String(reason ?? 'manual')))
}
