/**
 * 服务器版 Proma 主进程启动流程。
 *
 * 对应桌面版 apps/electron/src/main/index.ts 的 bootstrap()，
 * 去掉了窗口、托盘、菜单、全局快捷键、灵动岛、自动更新等桌面专属部分，
 * 保留：运行时初始化、默认 Skills、全部 IPC 处理器、工作区监听、
 * 远程 Bridge（飞书/钉钉/Slack/微信）、定时任务与提醒调度器。
 */
import { app, createServerMainWindow, protocol } from 'electron'
import { handlePromaFileRequest } from '../../electron/src/main/lib/local-file-protocol'
import { setPromaVersion } from '@proma/core'
import { registerIpcHandlers } from '../../electron/src/main/ipc'
import { initializeRuntime } from '../../electron/src/main/lib/runtime-init'
import { seedDefaultSkills } from '../../electron/src/main/lib/config-paths'
import { upgradeDefaultSkillsInWorkspaces } from '../../electron/src/main/lib/agent-workspace-manager'
import { stopAllAgents } from '../../electron/src/main/lib/agent-service'
import { stopAllTerminals } from '../../electron/src/main/lib/terminal-service'
import { disposePiMcpConnections } from '../../electron/src/main/lib/adapters/pi-mcp-tools'
import { markRunningDelegationsAsInterrupted } from '../../electron/src/main/lib/agent-session-manager'
import { stopAllGenerations } from '../../electron/src/main/lib/chat-service'
import { startWorkspaceWatcher, stopWorkspaceWatcher } from '../../electron/src/main/lib/workspace-watcher'
import { startChatToolsWatcher, stopChatToolsWatcher } from '../../electron/src/main/lib/chat-tools-watcher'
import { setQuitting } from '../../electron/src/main/lib/app-lifecycle'
import { setMainWindow } from '../../electron/src/main/lib/main-window-store'
import { browserController } from '../../electron/src/main/lib/browser-controller'
import {
  registerBridge,
  startAllBridges,
  startBridgeSelfHealing,
  stopAllBridges,
  stopBridgeSelfHealing,
} from '../../electron/src/main/lib/bridge-registry'
import { startScheduler, stopScheduler } from '../../electron/src/main/lib/automation-scheduler'
import { startPlanningReminderScheduler, stopPlanningReminderScheduler } from '../../electron/src/main/lib/planning-reminder-scheduler'
import { feishuBridgeManager } from '../../electron/src/main/lib/feishu-bridge-manager'
import { getFeishuMultiBotConfig } from '../../electron/src/main/lib/feishu-config'
import { dingtalkBridgeManager } from '../../electron/src/main/lib/dingtalk-bridge-manager'
import { getDingTalkMultiBotConfig } from '../../electron/src/main/lib/dingtalk-config'
import { slackBridgeManager } from '../../electron/src/main/lib/slack-bridge-manager'
import { getSlackConfig } from '../../electron/src/main/lib/slack-config'
import { wechatBridge } from '../../electron/src/main/lib/wechat-bridge'
import { getWeChatConfig } from '../../electron/src/main/lib/wechat-config'
import { log } from './log'

function safeRun(name: string, fn: () => void): void {
  try { fn() } catch (err) { log.error(`[启动] ${name} 失败（已隔离）:`, err) }
}
async function safeAwait(name: string, fn: () => Promise<unknown>): Promise<void> {
  try { await fn() } catch (err) { log.error(`[启动] ${name} 失败（已隔离）:`, err) }
}

async function restartEnabled(
  label: string,
  bots: Array<{ id: string; name?: string; enabled?: boolean }>,
  usable: (bot: never) => boolean,
  restart: (id: string) => Promise<unknown>,
): Promise<void> {
  let failed = 0
  for (const bot of bots) {
    if (!bot.enabled || !usable(bot as never)) continue
    try { await restart(bot.id) } catch (error) { failed++; log.error(`[${label}] Bot "${bot.name}" 自愈恢复失败:`, error) }
  }
  if (failed > 0) throw new Error(`${failed} 个 ${label} Bot 自愈恢复失败`)
}

function registerBridges(): void {
  registerBridge({
    name: '飞书 BridgeManager',
    shouldAutoStart: () => getFeishuMultiBotConfig().bots.some((b) => b.enabled && b.appId && b.appSecret),
    needsRecovery: () => {
      const states = feishuBridgeManager.getStates()
      return getFeishuMultiBotConfig().bots.some((b) => b.enabled && !!b.appId && !!b.appSecret && states.bots[b.id]?.status === 'error')
    },
    start: () => feishuBridgeManager.startAll(),
    stop: () => feishuBridgeManager.stopAll(),
    recover: () => restartEnabled('飞书', getFeishuMultiBotConfig().bots, (b: { appId?: string; appSecret?: string }) => !!b.appId && !!b.appSecret, (id) => feishuBridgeManager.restartBot(id)),
  })
  registerBridge({
    name: '钉钉 BridgeManager',
    shouldAutoStart: () => getDingTalkMultiBotConfig().bots.some((b) => b.enabled && b.clientId && b.clientSecret),
    needsRecovery: () => {
      const states = dingtalkBridgeManager.getStates()
      return getDingTalkMultiBotConfig().bots.some((b) => b.enabled && !!b.clientId && !!b.clientSecret && states.bots[b.id]?.status === 'error')
    },
    start: () => dingtalkBridgeManager.startAll(),
    stop: () => dingtalkBridgeManager.stopAll(),
    recover: () => restartEnabled('钉钉', getDingTalkMultiBotConfig().bots, (b: { clientId?: string; clientSecret?: string }) => !!b.clientId && !!b.clientSecret, (id) => dingtalkBridgeManager.restartBot(id)),
  })
  registerBridge({
    name: 'Slack BridgeManager',
    shouldAutoStart: () => getSlackConfig().bots.some((b) => b.enabled && b.botToken && b.appToken),
    needsRecovery: () => {
      const states = slackBridgeManager.getStates()
      return getSlackConfig().bots.some((b) => b.enabled && !!b.botToken && !!b.appToken && states.bots[b.id]?.status === 'error')
    },
    start: () => slackBridgeManager.startAll(),
    stop: () => slackBridgeManager.stopAll(),
    recover: () => restartEnabled('Slack', getSlackConfig().bots, (b: { botToken?: string; appToken?: string }) => !!b.botToken && !!b.appToken, (id) => slackBridgeManager.restartBot(id)),
  })
  registerBridge({
    name: '微信 Bridge',
    shouldAutoStart: () => {
      const config = getWeChatConfig()
      return !!(config.enabled && config.credentials)
    },
    needsRecovery: () => wechatBridge.getStatus().status === 'error',
    start: () => wechatBridge.start(),
    stop: () => wechatBridge.stop(),
  })
}

export async function bootstrapProma(): Promise<void> {
  // 与桌面版一致：清理 ANTHROPIC_* 环境变量，API Key 统一由"渠道"管理
  for (const key of Object.keys(process.env)) {
    if (key.startsWith('ANTHROPIC_')) delete process.env[key]
  }

  setPromaVersion(app.getVersion())
  await safeAwait('initializeRuntime', () => initializeRuntime({ skipNodeDetection: true }))
  safeRun('seedDefaultSkills', seedDefaultSkills)
  safeRun('upgradeDefaultSkillsInWorkspaces', upgradeDefaultSkillsInWorkspaces)

  // 主窗口 = 所有客户端共享的虚拟 webContents（事件广播到每台已连接设备）
  const win = createServerMainWindow()
  setMainWindow(win as never)
  safeRun('browserController.setOwnerWindow', () => browserController.setOwnerWindow(win as never))

  // proma-file:// 预览协议（桌面在 main/index.ts 的 bootstrap 里注册；服务端不跑那段，必须在这里注册，
  // 否则 /proma-file/<token> 全部 404：图片内联预览、PDF 预览、HTML 预览都会失败）
  protocol.handle('proma-file', handlePromaFileRequest)
  registerIpcHandlers()
  safeRun('markRunningDelegationsAsInterrupted', markRunningDelegationsAsInterrupted)

  safeRun('startWorkspaceWatcher', () => startWorkspaceWatcher(win as never))
  safeRun('startChatToolsWatcher', startChatToolsWatcher)

  registerBridges()
  await safeAwait('startAllBridges', () => startAllBridges())
  safeRun('startBridgeSelfHealing', startBridgeSelfHealing)

  safeRun('startScheduler', startScheduler)
  safeRun('startPlanningReminderScheduler', startPlanningReminderScheduler)
}

let shuttingDown = false
export async function shutdownProma(): Promise<void> {
  if (shuttingDown) return
  shuttingDown = true
  setQuitting()
  safeRun('stopAllAgents', stopAllAgents)
  await safeAwait('stopAllTerminals', async () => stopAllTerminals())
  safeRun('browserController.dispose', () => browserController.dispose())
  safeRun('stopAllGenerations', stopAllGenerations)
  safeRun('stopWorkspaceWatcher', stopWorkspaceWatcher)
  safeRun('stopChatToolsWatcher', stopChatToolsWatcher)
  safeRun('stopBridgeSelfHealing', stopBridgeSelfHealing)
  await safeAwait('stopAllBridges', async () => stopAllBridges())
  safeRun('stopScheduler', stopScheduler)
  safeRun('stopPlanningReminderScheduler', stopPlanningReminderScheduler)
  await safeAwait('disposePiMcpConnections', () => disposePiMcpConnections())
}
