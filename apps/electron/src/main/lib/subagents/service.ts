/**
 * 子代理服务（主进程单例）：把运行管理器接到真实的渠道、联网、Pi 工具、检查点与界面广播上。
 */
import { BrowserWindow } from 'electron'
import { getAdapter } from '@proma/core'
import { SUBAGENT_IPC, type SubagentModelRef, type SubagentRunUpdate } from '@proma/shared'
import { getChannelById, listChannels, resolveChannelRuntimeApiKey } from '../channel-manager'
import { buildAgentRuntimeEnv } from '../agent-runtime-env'
import { getEffectiveProxyUrl } from '../proxy-settings-service'
import { getRuntimeStatus } from '../runtime-init'
import { getSettings } from '../settings-service'
import { isOfficialDeepSeekUrl, resolveDeepSeekToolsKey } from '../web-tools/config'
import { DEEPSEEK_SERVER_TOOLS } from '../web-tools/deepseek-native'
import { getWebFetchFn } from '../web-tools/service'
import { resolveSearchChain } from '../web-tools/config'
import { createCoreLlmCaller, type LlmTarget } from './llm'
import { SubagentManager, type ModelCandidate } from './manager'
import { readSubagentSettings } from './settings'
import { listRunFiles, loadRun, pruneRuns, saveRun } from './store'
import type { PiToolFactory } from './tools'

function adapterSupported(provider: string): boolean {
  try { getAdapter(provider as never); return true } catch { return false }
}

export function listSubagentModelCandidates(): ModelCandidate[] {
  const out: ModelCandidate[] = []
  for (const ch of listChannels()) {
    if (!ch.enabled || !adapterSupported(ch.provider)) continue
    for (const m of ch.models ?? []) {
      if (m.enabled === false) continue
      out.push({ channelId: ch.id, modelId: m.id, label: `${ch.name} · ${m.name || m.id}`, provider: ch.provider })
    }
  }
  return out
}

async function resolveTarget(ref: SubagentModelRef): Promise<LlmTarget> {
  const ch = getChannelById(ref.channelId)
  if (!ch) throw new Error('子代理使用的模型渠道已被删除，请在「设置 → 子代理」重新选择模型')
  if (!adapterSupported(ch.provider)) {
    throw new Error(`渠道「${ch.name}」（${ch.provider}）暂不支持作为子代理模型。请在「设置 → 子代理」里指定一个 API Key 类渠道的模型（如 DeepSeek、通义千问、OpenAI 兼容）。`)
  }
  const apiKey = await resolveChannelRuntimeApiKey(ch.id)
  return { channelId: ch.id, channelName: ch.name, provider: ch.provider, baseUrl: ch.baseUrl, apiKey, modelId: ref.modelId }
}

function broadcast(update: SubagentRunUpdate): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) win.webContents.send(SUBAGENT_IPC.UPDATE, update)
  }
}

let manager: SubagentManager | null = null

export function getSubagentManager(): SubagentManager {
  if (manager) return manager
  manager = new SubagentManager({
    settings: readSubagentSettings,
    createCaller: (gate) => createCoreLlmCaller({ gate, fetchFn: getWebFetchFn }),
    resolveTarget,
    listCandidates: listSubagentModelCandidates,
    webDeps: {
      resolveProvider: resolveSearchChain,
      fetchFn: getWebFetchFn,
      deepseekFetchKey: () => resolveDeepSeekToolsKey() || undefined,
    },
    piTools: async () => (await import('@earendil-works/pi-coding-agent')) as unknown as PiToolFactory,
    runtimeEnv: async () => {
      const env = buildAgentRuntimeEnv({ proxyUrl: await getEffectiveProxyUrl(), runtimeStatus: getRuntimeStatus(), windowsShellPreference: getSettings().windowsShellPreference })
      return { env: env.env, shellPath: env.shellPath }
    },
    isNativeDeepSeek: (t) => t.provider === 'deepseek' && isOfficialDeepSeekUrl(t.baseUrl),
    nativeServerTools: DEEPSEEK_SERVER_TOOLS,
    persistence: { save: saveRun, load: loadRun, list: listRunFiles },
    broadcast,
  })
  try {
    const n = manager.recoverInterrupted()
    if (n > 0) console.log(`[子代理] ${n} 个运行在上次退出时未完成，已标记为「已中断」`)
    pruneRuns()
  } catch (error) {
    console.error('[子代理] 恢复检查点失败:', error)
  }
  return manager
}
